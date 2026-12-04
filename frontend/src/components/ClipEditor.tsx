// 1.2.82 (phase 11): clip boundaries, by hand.
//   edit  ("Lengthen / shorten"): a simple timeline with a start and an end handle; the clip may grow
//         past its found cut, anywhere in the full video. The 9:16 preview shows the new range at once
//         (the same drawing as Pro's live preview: layout, facecam, captions, bleeps); the clip is
//         made again only when you save.
//   new   ("Make your own clip"): pick any part of the full video; the clip then goes through the same
//         steps as the found ones (titles, captions, bleeps, layout).
// Both stop at the platforms' length limit (one place on the server: shortsfmt.clip_limits, sent in
// /api/meta) with a short note; the server checks it again.
import "../clipedit.css";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ApiError, api, easyApi, urls, type Candidate, type ClipEdit, type ClipOptions, type HypeCurve, type ProjectDetail } from "../api";
import { clock, moveRange, newRange, viewAround, type Handle } from "../clipRange";
import { useLiveBleeps, usePlan } from "../editing";
import { useI18n } from "../i18n";
import { useMeta } from "../meta";
import { TARGET_NAME, type Target } from "../multipost";
import type { PreviewFx } from "../previewMath";
import { shareChanged } from "../share";
import { useToast } from "../toast";
import { useUiMode } from "../uimode";
import { Icon } from "./Icons";
import { Modal } from "./ui";
import VerticalPreview from "./VerticalPreview";

const FALLBACK = { max_s: 180, min_s: 3, by: { youtube: 180, tiktok: 600, reels: 900 }, limited_by: "youtube" };
const NEW_LEN = 30; // a clip made by hand starts this long

const DEFAULT_OPTIONS = {
  layout: "auto", subtitles: "bold", hook: true, hook_flash: false, subtitle_lang: "", profanity: "auto",
  profanity_captions: true, bleep_sound: "classic", swear_strict: "auto", bleep_visual: true, bleep_icon: true,
  speaker_colors: true, speaker_names: false, cuts: "off", zoom: "off", music: false, brand: false, loop: false,
  replay: "off", chat_bubbles: false, memes: "off",
} as unknown as ClipOptions;

type Props = {
  pid: string;
  /** the clip to change; null = make a new clip from the full video */
  cid: string | null;
  onClose: () => void;
  onDone?: (cid: string) => void;
  /** above another open dialog (the share sheet) */
  top?: boolean;
};

export function ClipEditor({ pid, cid, onClose, onDone, top }: Props) {
  const { t, num } = useI18n();
  const toast = useToast();
  const meta = useMeta();
  const { mode } = useUiMode();
  const lim = meta?.clip_limits ?? FALLBACK;
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  const [opened, setOpened] = useState<{ start: number; end: number } | null>(null);
  const [view, setView] = useState<[number, number] | null>(null);
  const [srcErr, setSrcErr] = useState(false);
  const [hype, setHype] = useState<HypeCurve | null>(null);
  const [note, setNote] = useState<{ kind: "max" | "min"; at: number } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const [busy, setBusy] = useState(false);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    api
      .project(pid)
      .then(setProject)
      .catch((e) => setFailed(e instanceof ApiError ? e.message : String(e)));
    api
      .hype(pid)
      .then(setHype)
      .catch(() => setHype(null));
  }, [pid]);

  const duration = project?.duration ?? 0;
  const cands = project?.highlights?.candidates ?? [];
  const cand = cid ? cands.find((c) => c.id === cid) ?? null : null;
  const rendered = cid ? project?.clips?.[cid] : undefined;
  const edit: ClipEdit | undefined = cid ? project?.review.edits?.[cid] : undefined;
  const limits = useMemo(() => ({ max: lim.max_s, min: lim.min_s, duration }), [lim.max_s, lim.min_s, duration]);

  // the first range: the clip as it is now (edit), or a short piece of the video (new)
  useEffect(() => {
    if (!project || range) return;
    if (cid) {
      if (!cand) return;
      const s = edit?.start ?? cand.start;
      const e = edit?.end ?? cand.end;
      const r = e - s >= 1 ? { start: s, end: e } : { start: cand.start, end: cand.end };
      setRange(r);
      setOpened(r);
      setView(viewAround(Math.min(r.start, cand.start), Math.max(r.end, cand.end), duration));
    } else {
      const r = newRange(0, NEW_LEN, limits);
      setRange(r);
      setOpened(r);
      setView([0, Math.min(duration, 600)]);
    }
  }, [project, cand, cid]); // eslint-disable-line react-hooks/exhaustive-deps

  // the preview draws what the render makes: the rendered clip's own look (else the project's)
  const anyRendered = project ? Object.values(project.clips ?? {})[0] : undefined;
  const options: ClipOptions = (rendered?.options as ClipOptions | undefined) ?? (anyRendered?.options as ClipOptions | undefined) ?? project?.review.options ?? DEFAULT_OPTIONS;
  const facecam = project?.review.facecam ?? null;
  const carrier = cand ?? cands[0] ?? null; // a new clip borrows any clip's plan (only the range differs)
  const planEdit = useMemo<ClipEdit | undefined>(
    () => (range ? { ...(cid ? edit : {}), start: range.start, end: range.end } : undefined),
    [range?.start, range?.end, cid, edit], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const plan = usePlan(pid, carrier?.id ?? null, { options, edit: planEdit, rev: 0 });
  useLiveBleeps(video, plan);
  const fx = useMemo<PreviewFx | null>(
    () =>
      plan
        ? { level: plan.zoom_level, pulses: plan.pulses, keep: plan.keep, loop: false, shakes: plan.fx?.shakes ?? [], punches: plan.fx?.punches ?? [], fps: plan.fps || 30, gfx: plan.graphics ?? null }
        : null,
    [plan],
  );
  // the caption text the render burns in (swears masked by the server's own function); none until it is there
  const previewWords = useMemo(
    () => (plan ? plan.words.filter((w) => !w.removed).map((w) => (w.shown != null ? { ...w, word: w.shown } : w)) : []),
    [plan],
  );
  const hookText = cid ? (rendered?.options?.hook_text ?? project?.review.hooks?.[cid] ?? cand?.default_hook ?? "") : "";
  const clip = useMemo<Candidate | null>(() => (carrier && range ? { ...carrier, start: range.start, end: range.end } : null), [carrier, range]);

  // playback: from the start to the end, again and again
  useEffect(() => {
    const v = video.current;
    if (!v || !range) return;
    let raf = 0;
    const tick = () => {
      if (!v.paused && v.currentTime >= range.end - 0.02) v.currentTime = range.start;
      setNow(v.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [range]);
  const seek = useCallback((tt: number) => {
    const v = video.current;
    if (v && Number.isFinite(tt)) v.currentTime = Math.max(0, tt);
  }, []);
  const toggle = () => {
    const v = video.current;
    if (!v || !range) return;
    if (v.paused) {
      if (v.currentTime < range.start - 0.05 || v.currentTime >= range.end - 0.1) v.currentTime = range.start;
      v.play().then(() => setPlaying(true)).catch(() => {});
    } else {
      v.pause();
      setPlaying(false);
    }
  };
  useEffect(() => {
    if (range && video.current && video.current.readyState < 1) seek(range.start);
  }, [range?.start]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (h: Handle, tt: number) => {
    if (!range) return;
    const r = moveRange(h, range.start, range.end, tt, limits);
    setRange({ start: r.start, end: r.end });
    if (r.hit) setNote({ kind: r.hit, at: Date.now() });
    if (h === "start" || h === "move") seek(r.start);
    else if (video.current?.paused) seek(Math.max(r.start, r.end - 0.15));
  };
  useEffect(() => {
    if (!note) return;
    const id = window.setTimeout(() => setNote(null), 3500);
    return () => window.clearTimeout(id);
  }, [note]);

  const changed = !!range && !!opened && (Math.abs(range.start - opened.start) > 0.04 || Math.abs(range.end - opened.end) > 0.04);
  const save = async () => {
    if (!range) return;
    setBusy(true);
    try {
      if (cid) {
        if (mode === "easy") await easyApi.edit(pid, cid, { start: range.start, end: range.end });
        else {
          const rv = project!.review;
          await api.saveReview(pid, { edits: { ...rv.edits, [cid]: { ...(rv.edits[cid] ?? {}), start: range.start, end: range.end } } });
          await api.render(pid, [cid], rv.options, rv.hooks);
        }
        toast({ kind: "ok", text: t("ce.saved") });
        onDone?.(cid);
      } else {
        const id = mode === "easy" ? (await easyApi.newClip(pid, range.start, range.end)).clip_id : (await api.addManualClip(pid, range.start, range.end)).candidate.id;
        toast({ kind: "ok", text: t("ce.created") });
        onDone?.(id);
      }
      shareChanged();
      onClose();
    } catch (e) {
      if (e instanceof ApiError) toast({ kind: "err", text: e.message, hint: e.hint });
    } finally {
      setBusy(false);
    }
  };

  const names = (Object.keys(lim.by) as Target[]).map((p) => TARGET_NAME[p] ?? p);
  const limitName = TARGET_NAME[lim.limited_by as Target] ?? lim.limited_by;
  const maxText = lim.max_s >= 120 && lim.max_s % 60 === 0 ? t("ce.minutes", { n: num(lim.max_s / 60) }) : t("ce.seconds", { n: num(lim.max_s) });
  const len = range ? range.end - range.start : 0;
  const hasSource = !!project && !!project.duration && !srcErr;

  return (
    <Modal
      title={cid ? t("ce.title_edit") : t("ce.title_new")}
      onClose={onClose}
      wide
      top={top}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="button" className="btn btn-primary" data-testid="ce-save" onClick={save} disabled={busy || !range || (cid ? !changed : false) || !hasSource}>
            {busy ? <span className="spinner" /> : <Icon name={cid ? "check" : "plus"} />} {cid ? t("ce.save") : t("ce.create")}
          </button>
        </>
      }
    >
      {failed ? (
        <p className="danger">{failed}</p>
      ) : !project || !range || !view ? (
        <div className="empty" style={{ padding: 32 }}>
          <span className="spinner" />
        </div>
      ) : (
        <div className="ce-wrap">
          <p className="muted ce-lede">{cid ? t("ce.lede_edit") : t("ce.lede_new")}</p>
          <div className="ce-top">
            <div className="ce-phone">
              <video
                ref={video}
                className="ce-src"
                src={urls.source(pid)}
                preload="auto"
                playsInline
                muted={false}
                onLoadedMetadata={() => seek(range.start)}
                onPause={() => setPlaying(false)}
                onError={() => setSrcErr(true)}
                aria-hidden="true"
                tabIndex={-1}
              />
              {clip && (
                <VerticalPreview video={video} clip={clip} range={range} options={options} facecam={facecam} words={previewWords} lang={project.language} hookText={hookText} fx={fx} brand={null} />
              )}
              <button type="button" className="ce-play" onClick={toggle} aria-pressed={playing} aria-label={playing ? t("ce.pause") : t("ce.play")}>
                <Icon name={playing ? "pause" : "play"} size={22} />
              </button>
            </div>
            <div className="ce-side">
              <dl className="ce-nums">
                <div>
                  <dt>{t("ce.start")}</dt>
                  <dd className="mono" data-testid="ce-start">{clock(range.start)}</dd>
                </div>
                <div>
                  <dt>{t("ce.end")}</dt>
                  <dd className="mono" data-testid="ce-end">{clock(range.end)}</dd>
                </div>
                <div>
                  <dt>{t("ce.length")}</dt>
                  <dd className="mono" data-testid="ce-length">{clock(len)}</dd>
                </div>
              </dl>
              <p className="ce-limit muted">
                <Icon name="clock" size={14} /> {t("ce.limit_note", { max: maxText, names: names.join(", ") })}
              </p>
              <div className="ce-note" role="status" aria-live="polite">
                {note && (
                  <span className={`ce-note-in ${note.kind === "max" ? "is-max" : ""}`} data-testid="ce-note">
                    <Icon name="alert" size={14} />{" "}
                    {note.kind === "max" ? t("ce.limit_hit", { max: maxText, name: limitName }) : t("ce.min_hit", { min: num(lim.min_s) })}
                  </span>
                )}
              </div>
              {!hasSource && <p className="danger">{t("ce.no_source")}</p>}
              {cid && changed && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => opened && (setRange(opened), seek(opened.start))}>
                  <Icon name="refresh" /> {t("ce.undo")}
                </button>
              )}
            </div>
          </div>
          <Timeline
            duration={duration}
            range={range}
            found={cand ? { start: cand.start, end: cand.end } : null}
            view={view}
            setView={setView}
            now={now}
            hype={hype}
            onMove={move}
            onSeek={seek}
            limitMax={lim.max_s}
          />
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- the timeline

function Timeline({
  duration,
  range,
  found,
  view,
  setView,
  now,
  hype,
  onMove,
  onSeek,
  limitMax,
}: {
  duration: number;
  range: { start: number; end: number };
  found: { start: number; end: number } | null;
  view: [number, number];
  setView: (v: [number, number]) => void;
  now: number;
  hype: HypeCurve | null;
  onMove: (h: Handle, t: number) => void;
  onSeek: (t: number) => void;
  limitMax: number;
}) {
  const { t } = useI18n();
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ h: Handle | "seek"; grab: number } | null>(null);
  const [v0, v1] = view;
  const span = Math.max(1, v1 - v0);
  const pct = (x: number) => `${((x - v0) / span) * 100}%`;
  const at = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    return v0 + ((clientX - r.left) / Math.max(1, r.width)) * span;
  };
  // a handle near the edge of the view: the view moves on (the clip may grow anywhere in the video)
  const follow = (tt: number) => {
    const edge = span * 0.04;
    if (tt < v0 + edge && v0 > 0) {
      const d = Math.min(v0, span * 0.15);
      setView([v0 - d, v1 - d]);
    } else if (tt > v1 - edge && v1 < duration) {
      const d = Math.min(duration - v1, span * 0.15);
      setView([v0 + d, v1 + d]);
    }
  };
  const down = (h: Handle | "seek") => (e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const tt = at(e.clientX);
    drag.current = { h, grab: h === "move" ? tt - range.start : 0 };
    if (h === "seek") onSeek(tt);
  };
  const moveP = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const tt = Math.max(0, Math.min(duration, at(e.clientX)));
    if (d.h === "seek") onSeek(tt);
    else {
      onMove(d.h, d.h === "move" ? tt - d.grab : tt);
      follow(tt);
    }
  };
  const up = () => {
    drag.current = null;
  };
  const key = (h: Handle) => (e: ReactKeyboardEvent) => {
    const step = e.shiftKey ? 5 : 0.5;
    const cur = h === "start" ? range.start : range.end;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") onMove(h, cur - step);
    else if (e.key === "ArrowRight" || e.key === "ArrowUp") onMove(h, cur + step);
    else return;
    e.preventDefault();
    follow(cur + (e.key === "ArrowLeft" || e.key === "ArrowDown" ? -step : step));
  };
  const zoom = (k: number) => {
    const mid = (range.start + range.end) / 2;
    const w = Math.max(Math.min(duration, (range.end - range.start) * 1.3, 20), Math.min(duration, span * k));
    const a = Math.max(0, Math.min(mid - w / 2, duration - w));
    setView([a, Math.min(duration, a + w)]);
  };
  // the hype curve in view (where the action is), drawn as a soft area
  const area = useMemo(() => {
    if (!hype?.combined?.length) return null;
    const res = hype.resolution_s || 1;
    const i0 = Math.max(0, Math.floor(v0 / res));
    const i1 = Math.min(hype.combined.length - 1, Math.ceil(v1 / res));
    const peak = Math.max(1, ...hype.combined.slice(i0, i1 + 1));
    const pts = [];
    for (let i = i0; i <= i1; i++) pts.push(`${(((i * res - v0) / span) * 1000).toFixed(1)},${(40 - (hype.combined[i] / peak) * 36).toFixed(1)}`);
    return `0,40 ${pts.join(" ")} 1000,40`;
  }, [hype, v0, v1, span]);
  const ticks = useMemo(() => {
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
    const st = steps.find((s) => span / s <= 8) ?? 3600;
    const out = [];
    for (let x = Math.ceil(v0 / st) * st; x <= v1; x += st) out.push(x);
    return out;
  }, [v0, v1, span]);

  return (
    <div className="ce-tl">
      <div className="ce-tl-head">
        <span className="ce-h">{t("ce.track")}</span>
        <span className="ce-tl-zoom">
          <button type="button" className="btn btn-sm btn-ghost icon-btn" onClick={() => zoom(0.5)} aria-label={t("ce.zoom_in")} title={t("ce.zoom_in")}>
            <Icon name="plus" />
          </button>
          <button type="button" className="btn btn-sm btn-ghost icon-btn" onClick={() => zoom(2)} aria-label={t("ce.zoom_out")} title={t("ce.zoom_out")}>
            <Icon name="minus" />
          </button>
        </span>
      </div>
      {/* the whole video: where the view and the clip are; a click moves the view there */}
      <div
        className="ce-over"
        role="presentation"
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const c = ((e.clientX - r.left) / Math.max(1, r.width)) * duration;
          const a = Math.max(0, Math.min(c - span / 2, duration - span));
          setView([a, a + span]);
        }}
        title={t("ce.overview")}
      >
        <span className="ce-over-view" style={{ left: `${(v0 / Math.max(1, duration)) * 100}%`, width: `${(span / Math.max(1, duration)) * 100}%` }} />
        <span className="ce-over-sel" style={{ left: `${(range.start / Math.max(1, duration)) * 100}%`, width: `${Math.max(0.4, ((range.end - range.start) / Math.max(1, duration)) * 100)}%` }} />
      </div>
      <div className="ce-track" ref={track} onPointerDown={down("seek")} onPointerMove={moveP} onPointerUp={up} onPointerCancel={up} data-testid="ce-track">
        {area && (
          <svg className="ce-hype" viewBox="0 0 1000 40" preserveAspectRatio="none" aria-hidden="true">
            <polygon points={area} />
          </svg>
        )}
        {ticks.map((x) => (
          <span key={x} className="ce-tick" style={{ left: pct(x) }}>
            <span className="mono">{clock(x).replace(/\.\d$/, "")}</span>
          </span>
        ))}
        {found && (
          <span className="ce-found" style={{ left: pct(found.start), width: `${((found.end - found.start) / span) * 100}%` }} title={t("ce.found_cut")} />
        )}
        <span
          className={`ce-sel${range.end - range.start >= limitMax - 0.05 ? " at-limit" : ""}`}
          style={{ left: pct(range.start), width: `${((range.end - range.start) / span) * 100}%` }}
          onPointerDown={down("move")}
          onPointerMove={moveP}
          onPointerUp={up}
          onPointerCancel={up}
        />
        {(["start", "end"] as const).map((h) => (
          <span
            key={h}
            className={`ce-handle ce-handle-${h}`}
            style={{ left: pct(h === "start" ? range.start : range.end) }}
            role="slider"
            tabIndex={0}
            aria-label={t(h === "start" ? "ce.handle_start" : "ce.handle_end")}
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(h === "start" ? range.start : range.end)}
            aria-valuetext={clock(h === "start" ? range.start : range.end)}
            data-testid={`ce-handle-${h}`}
            onPointerDown={down(h)}
            onPointerMove={moveP}
            onPointerUp={up}
            onPointerCancel={up}
            onKeyDown={key(h)}
          />
        ))}
        {now >= v0 && now <= v1 && <span className="ce-now" style={{ left: pct(now) }} aria-hidden="true" />}
      </div>
    </div>
  );
}
