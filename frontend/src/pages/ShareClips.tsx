// 1.2.66 "Share clips" board, 1.2.68 "share now" (the same board in Easy and Pro mode), 1.2.79 the calm
// share sheet (components/ShareSheet.tsx): every clip in one big grid -> pick -> Share opens ONE screen
// (preview, title, platform tiles, one button, 10 s Undo) for one clip or many. Everything goes now,
// up to what YouTube really allows today; for more, a choice: by hand now, or tomorrow / a day you
// pick. Every card can also be uploaded by hand. Already-shared warning, video language and
// "Free up space" live on the same screen.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, urls } from "../api";
import { fmtTime } from "../format";
import { useI18n } from "../i18n";
import { TARGET_NAME, type Target } from "../multipost";
import { href } from "../router";
import { gb, shareApi, shareChanged, whenText, type Batch, type ShareBoard, type ShareCard, type ShareKind } from "../share";
import { useToast } from "../toast";
import { useMeta } from "../meta";
import { Icon } from "../components/Icons";
import { PlatformIcon } from "../components/PlatformIcons";
import { Modal, ProgressBar } from "../components/ui";
import { ShareSheet } from "../components/ShareSheet";
import { ClipEditor } from "../components/ClipEditor";
import "../clipedit.css";
import { ManualUpload } from "../components/ManualUpload";
import { assistApi, assistKey, type AssistAction } from "../assist";
import { AlreadyShared } from "../components/SharedBefore";
import { TitleOptions } from "../components/TitleOptions";
import SwipeDeck from "../components/SwipeDeck";
import LiveClip from "../components/LiveClip";
import { ScoreBadge } from "../components/ScoreWhy";
import { deckApi } from "../share";

type Filter = "all" | "not_shared" | "shared" | "skipped";
const ORDER: Target[] = ["youtube", "reels", "tiktok"];
const UNDO_MS = 8000;

/** Cards that count as "shared" for the filter and the dimming: out on at least one platform. */
const isShared = (c: ShareCard) => c.status.shared.length > 0;
/** 1.2.90: skipped in Swipe to pick (only a mark: the "Skipped" filter lists them, Bring back undoes it) */
const isSkipped = (c: ShareCard) => c.deck === "skip" && !isShared(c);
const OFFER_KEY = (pid: string) => `sc-swipe-offer-${pid}`;

export default function ShareClips({ id }: { id: string }) {
  const { t } = useI18n();
  return (
    <main className="page share-page">
      <a className="crumbs" href={href.project(id)}>
        <Icon name="chevron-left" className="icon flip-rtl" />
        <span>{t("share.back_project")}</span>
      </a>
      <ShareBoardView id={id} />
    </main>
  );
}

/** The board itself: the Share page (Pro) and the Easy project page both show this. */
export function ShareBoardView({
  id,
  easy = false,
  onMissing,
  offer = true,
}: {
  id: string;
  easy?: boolean;
  onMissing?: () => void;
  /** 1.2.90: offer Swipe to pick (Easy: once the video is done) */
  offer?: boolean;
}) {
  const { t, num } = useI18n();
  const toast = useToast();
  const [board, setBoard] = useState<ShareBoard | null>(null);
  const [missing, setMissing] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [sel, setSel] = useState<string[]>([]);
  const [sheet, setSheet] = useState<string[] | null>(null);
  const [manual, setManual] = useState<{ cid: string; title: string; platform: Target } | null>(null);
  const [freeOpen, setFreeOpen] = useState(false);
  // 1.2.82: the trim timeline: a clip id, or "" = make a new clip from the full video
  const [editing, setEditing] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [swiping, setSwiping] = useState(false);
  const [offerHidden, setOfferHidden] = useState(() => {
    try {
      return localStorage.getItem(OFFER_KEY(id)) === "1";
    } catch {
      return false;
    }
  });
  const [pending, setPending] = useState<Record<string, number>>({}); // cid -> undo timer
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  const load = useCallback(() => {
    shareApi
      .board(id)
      .then(setBoard)
      .catch((e) => {
        if (e instanceof ApiError && e.status === 404) {
          setMissing(true);
          onMissing?.();
        }
      });
  }, [id, onMissing]);
  useEffect(() => load(), [load]);
  useEffect(() => {
    window.addEventListener("sc-share-changed", load);
    return () => window.removeEventListener("sc-share-changed", load);
  }, [load]);

  const moving =
    !!board &&
    (board.batch?.state === "running" ||
      board.clips.some((c) => c.status.kind === "working" || c.status.waits.length > 0));
  useEffect(() => {
    const iv = window.setInterval(() => document.visibilityState === "visible" && load(), moving ? 2000 : 15000);
    return () => window.clearInterval(iv);
  }, [load, moving]);

  // unschedule waits UNDO_MS with Undo; leaving the page sends it at once
  const commitUnschedule = useCallback(
    (cids: string[]) => {
      shareApi
        .unschedule(id, cids)
        .then((r) => {
          if (r.errors.length) toast({ kind: "err", text: r.errors[0].message });
          shareChanged();
          load();
        })
        .catch((e) => toast({ kind: "err", text: e.message, hint: e.hint }));
    },
    [id, load, toast],
  );
  useEffect(
    () => () => {
      const left = Object.keys(pendingRef.current);
      for (const tm of Object.values(pendingRef.current)) window.clearTimeout(tm);
      if (left.length) shareApi.unschedule(id, left).then(shareChanged).catch(() => {});
    },
    [id],
  );
  const unschedule = (cids: string[]) => {
    const tm = window.setTimeout(() => {
      setPending((p) => {
        const n = { ...p };
        for (const c of cids) delete n[c];
        return n;
      });
      commitUnschedule(cids);
    }, UNDO_MS);
    setPending((p) => ({ ...p, ...Object.fromEntries(cids.map((c) => [c, tm])) }));
    toast({
      kind: "info",
      text: t("share.unscheduled", { n: cids.length }),
      hint: t("share.undo_hint"),
      ms: UNDO_MS,
      action: {
        label: t("share.undo"),
        run: () => {
          window.clearTimeout(tm);
          setPending((p) => {
            const n = { ...p };
            for (const c of cids) delete n[c];
            return n;
          });
        },
      },
    });
  };

  const retry = (cids: string[]) =>
    shareApi
      .retry(id, cids)
      .then((r) => {
        if (r.errors.length) toast({ kind: "err", text: r.errors[0].message, hint: r.errors[0].hint });
        else toast({ kind: "ok", text: t("share.retrying", { n: cids.length }) });
        load();
      })
      .catch((e) => toast({ kind: "err", text: e.message, hint: e.hint }));

  const clips = useMemo(() => board?.clips ?? [], [board]);
  const counts = useMemo(
    () => ({
      all: clips.length,
      not_shared: clips.filter((c) => !isShared(c) && !isSkipped(c)).length,
      shared: clips.filter(isShared).length,
      skipped: clips.filter(isSkipped).length,
    }),
    [clips],
  );
  const shown = clips.filter((c) =>
    filter === "all" ? true : filter === "shared" ? isShared(c) : filter === "skipped" ? isSkipped(c) : !isShared(c) && !isSkipped(c),
  );
  useEffect(() => {
    if (filter === "skipped" && counts.skipped === 0) setFilter("all");
  }, [filter, counts.skipped]);
  // 1.2.90 Swipe to pick: the clips not shared anywhere yet; "to go" = not swiped yet
  const deckCount = clips.filter((c) => c.status.kind === "not_shared").length;
  const toSwipe = clips.filter((c) => c.status.kind === "not_shared" && !c.deck).length;
  const showOffer = offer && !offerHidden && !swiping && toSwipe >= 2 && toSwipe === deckCount;
  const hideOffer = () => {
    setOfferHidden(true);
    try {
      localStorage.setItem(OFFER_KEY(id), "1");
    } catch {
      /* private mode */
    }
  };
  const openDeck = () => {
    hideOffer();
    setPlaying(null);
    setSwiping(true);
  };
  const restore = (cids: string[]) =>
    deckApi
      .restore(id, cids)
      .then(() => {
        toast({ kind: "ok", text: t("swipe.restored", { n: cids.length }) });
        load();
      })
      .catch((e) => toast({ kind: "err", text: e.message, hint: e.hint }));
  const toggle = (cid: string) => setSel((s) => (s.includes(cid) ? s.filter((x) => x !== cid) : [...s, cid]));
  const notShared = clips.filter((c) => c.status.kind === "not_shared").map((c) => c.id);

  // keyboard: Esc clears the selection, Ctrl+A picks every clip shown
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (sheet || manual || swiping || editing !== null || document.querySelector('[aria-modal="true"]')) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable || el.tagName === "SELECT")) {
        if (!(el.tagName === "INPUT" && (el as HTMLInputElement).type === "checkbox")) return;
      }
      if (e.key === "Escape" && sel.length) {
        e.preventDefault();
        setSel([]);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSel(shown.map((c) => c.id));
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });

  if (missing) {
    return (
      <div className="empty">
        <h1 className="display">{t("project.not_found")}</h1>
        <a className="btn" href={href.library}>
          {t("nav.library")}
        </a>
      </div>
    );
  }
  if (!board) {
    return (
      <div className="empty">
        <span className="spinner" />
      </div>
    );
  }

  const batch = board.batch && !board.batch.dismissed ? board.batch : null;
  const goIds = sel.length ? sel : notShared;
  const firstUsable = ORDER.find((p) => board.platforms[p].usable) ?? "youtube";

  return (
    <div className={`share-board${easy ? " is-easy" : ""}`}>
      <div className="share-head">
        <div style={{ minWidth: 0 }}>
          <h1 className="display" dir="auto">
            {easy ? board.title : t("share.title")}
          </h1>
          <p className="muted share-lede">{t("ss.board_lede")}</p>
        </div>
        {deckCount > 0 && (
          <button type="button" className="btn btn-lg share-pick" onClick={openDeck} data-testid="swipe-open" title={t("swipe.open_title")}>
            <Icon name="layers" /> {t("swipe.open")}
            {toSwipe > 0 && <span className="share-pick-n mono">{num(toSwipe)}</span>}
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary btn-lg share-go"
          onClick={() => setSheet(goIds)}
          disabled={!goIds.length}
        >
          <Icon name="upload" /> {sel.length ? t("share.share_selected", { n: num(sel.length) }) : t("share.share_all", { n: num(goIds.length) })}
        </button>
      </div>

      {board.history?.before && <AlreadyShared h={board.history.before} />}
      {batch && <BatchPanel pid={id} batch={batch} clips={clips} onChanged={load} onUnschedule={unschedule} />}
      {showOffer && (
        <section className="swp-offer" aria-label={t("swipe.offer_title")} data-testid="swipe-offer">
          <span className="swp-offer-icon" aria-hidden="true">
            <Icon name="layers" size={22} />
          </span>
          <div className="swp-offer-text">
            <b>{t("swipe.offer_title")}</b>
            <span className="muted">{t("swipe.offer_body", { n: num(toSwipe) })}</span>
          </div>
          <button type="button" className="btn btn-primary" onClick={openDeck} data-testid="swipe-offer-go">
            {t("swipe.open")}
          </button>
          <button type="button" className="btn btn-ghost icon-btn" onClick={hideOffer} aria-label={t("swipe.offer_hide")} title={t("swipe.offer_hide")}>
            <Icon name="x" />
          </button>
        </section>
      )}

      <div className="share-toolbar">
        <div className="share-tabs" role="group" aria-label={t("share.filter")}>
          {(["all", "not_shared", "shared", "skipped"] as Filter[]).filter((f) => f !== "skipped" || counts.skipped > 0).map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} data-testid={`share-filter-${f}`}>
              {t(`share.filter_${f}`)} <span className="share-count mono">{num(counts[f])}</span>
            </button>
          ))}
        </div>
        <div className="share-selbtns">
          {board.kind !== "slideshow" && (
            // 1.2.85: always there; without the full video the editor says why instead of opening
            <button type="button" className="btn ce-new-btn" data-testid="ce-new" onClick={() => setEditing("")}>
              <Icon name="scissors" /> {t("ce.new_btn")}
            </button>
          )}
          <button type="button" className="btn" data-testid="share-select-all" onClick={() => setSel(shown.map((c) => c.id))} disabled={!shown.length}>
            <Icon name="check" /> {t("share.select_all")}
          </button>
          {sel.length > 0 && (
            <button type="button" className="btn btn-ghost" onClick={() => setSel([])}>
              <Icon name="x" /> {t("share.clear")} <span className="mono">({num(sel.length)})</span>
            </button>
          )}
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="empty share-empty">
          <Icon name="film" size={28} />
          <p style={{ margin: 0 }}>{clips.length ? t("share.none_here") : t("share.no_clips")}</p>
        </div>
      ) : (
        <ul className="share-grid" aria-label={t("share.title")}>
          {shown.map((c) => (
            <Tile
              key={c.id}
              pid={id}
              c={c}
              selected={sel.includes(c.id)}
              onSelect={() => toggle(c.id)}
              playing={playing === c.id}
              onPlay={(on) => setPlaying((p) => (on ? c.id : p === c.id ? null : p))}
              pending={c.id in pending}
              onShare={() => setSheet([c.id])}
              onManual={() => setManual({ cid: c.id, title: c.title, platform: firstUsable })}
              onEdit={board.has_source && board.kind !== "slideshow" ? () => setEditing(c.id) : null}
              onRetry={() => retry([c.id])}
              onUnschedule={() => unschedule([c.id])}
              onRestore={isSkipped(c) ? () => restore([c.id]) : null}
              onScoreChanged={load}
            />
          ))}
        </ul>
      )}

      <FreeSpacePanel board={board} onOpen={() => setFreeOpen(true)} />

      {sheet && (
        <ShareSheet
          pid={id}
          clipIds={sheet}
          onClose={() => {
            setSheet(null);
            setSel([]);
            load();
          }}
          onChanged={load}
        />
      )}
      {manual && (
        <ManualUpload
          pid={id}
          cid={manual.cid}
          title={manual.title}
          platform={manual.platform}
          onClose={() => {
            setManual(null);
            load();
          }}
        />
      )}
      {swiping && (
        <SwipeDeck
          pid={id}
          onClose={() => {
            setSwiping(false);
            load();
          }}
          onShare={(cids) => {
            setSwiping(false);
            setSheet(cids);
          }}
        />
      )}
      {freeOpen && <FreeSpaceDialog pid={id} onClose={() => setFreeOpen(false)} onDone={load} />}
      {editing !== null && <ClipEditor pid={id} cid={editing || null} onClose={() => setEditing(null)} onDone={load} onShare={(cid) => setSheet([cid])} />}
    </div>
  );
}

// ---------------------------------------------------------------- free up space

function FreeSpacePanel({ board, onOpen }: { board: ShareBoard; onOpen: () => void }) {
  const { t, num } = useI18n();
  const s = board.space;
  if (s.bytes <= 0 && !s.freed_at) return null;
  if (s.bytes <= 0)
    return (
      <p className="muted share-freed">
        <Icon name="check" size={14} /> {t("space.freed_note", { size: gb(s.freed_bytes ?? 0, num) })}
      </p>
    );
  return (
    <section className={`share-space${s.all_shared ? " is-ready" : ""}`} aria-label={t("space.title")}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2 className="share-space-title">{s.all_shared ? t("space.all_shared") : t("space.title")}</h2>
        <p className="muted" style={{ margin: 0 }}>
          {t("space.body", { size: gb(s.bytes, num) })}
        </p>
      </div>
      <button type="button" className={`btn${s.all_shared ? " btn-primary" : ""}`} onClick={onOpen}>
        <Icon name="trash" /> {t("space.button", { size: gb(s.bytes, num) })}
      </button>
    </section>
  );
}

function FreeSpaceDialog({ pid, onClose, onDone }: { pid: string; onClose: () => void; onDone: () => void }) {
  const { t, num } = useI18n();
  const toast = useToast();
  const meta = useMeta();
  const [s, setS] = useState<ShareBoard["space"] | null>(null);
  const [orig, setOrig] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    shareApi.space(pid).then(setS).catch((e) => toast({ kind: "err", text: e.message, hint: e.hint }));
  }, [pid, toast]);
  const total = s ? s.bytes + (orig && s.original ? s.original.bytes : 0) : 0;
  const go = () => {
    setBusy(true);
    shareApi
      .freeSpace(pid, orig)
      .then((r) => {
        toast({ kind: "ok", text: t("space.done", { size: gb(r.freed, num) }) });
        onDone();
        onClose();
      })
      .catch((e) => toast({ kind: "err", text: e.message, hint: e.hint }))
      .finally(() => setBusy(false));
  };
  return (
    <Modal
      title={t("space.confirm_title")}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </button>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn btn-danger" onClick={go} disabled={!s || busy || s.waiting.length > 0 || total <= 0}>
            {busy ? <span className="spinner" /> : <Icon name="trash" />} {t("space.confirm", { size: gb(total, num) })}
          </button>
        </>
      }
    >
      {!s ? (
        <span className="spinner" />
      ) : (
        <>
          <p style={{ marginTop: 0 }}>{t("space.confirm_body", { size: gb(total, num) })}</p>
          <ul className="space-list">
            {s.source_bytes > 0 && <li>{t("space.part_source", { size: gb(s.source_bytes, num) })}</li>}
            {s.render_bytes > 0 && <li>{t("space.part_render", { size: gb(s.render_bytes, num) })}</li>}
          </ul>
          {s.original && meta?.is_local && (
            <label className="share-consent">
              <input type="checkbox" checked={orig} onChange={(e) => setOrig(e.target.checked)} />
              <span>
                {t("space.original", { size: gb(s.original.bytes, num) })}
                <span className="field-hint mono" style={{ display: "block", wordBreak: "break-all" }}>
                  {s.original.path}
                </span>
              </span>
            </label>
          )}
          <p className="field-hint">{t("space.keeps")}</p>
          {!s.all_shared && <p className="field-hint warn-text">{t("space.not_all", { n: num(s.clips - s.shared) })}</p>}
          {s.waiting.length > 0 && (
            <div className="notice notice-warn" role="alert">
              <Icon name="alert" />
              <div>{t("space.waiting", { n: num(s.waiting.length) })}</div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- one card

const KIND_ICON: Record<ShareKind, string> = {
  not_shared: "upload",
  scheduled: "calendar",
  working: "refresh",
  shared: "check",
  failed: "alert",
};

function Tile({
  pid,
  c,
  selected,
  onSelect,
  playing,
  onPlay,
  pending,
  onShare,
  onManual,
  onEdit,
  onRetry,
  onUnschedule,
  onRestore,
  onScoreChanged,
}: {
  pid: string;
  c: ShareCard;
  selected: boolean;
  onSelect: () => void;
  playing: boolean;
  onPlay: (on: boolean) => void;
  pending: boolean;
  onShare: () => void;
  onManual: () => void;
  onEdit: (() => void) | null;
  onRetry: () => void;
  onUnschedule: () => void;
  onRestore: (() => void) | null;
  onScoreChanged: () => void;
}) {
  const { t, lang, num } = useI18n();
  const vid = useRef<HTMLVideoElement>(null);
  const hover = useRef<number | null>(null);
  const [sound, setSound] = useState(false);
  const s = c.status;
  const kind: ShareKind = pending ? "not_shared" : s.kind;
  const shared = isShared(c);
  const hasVideo = c.video.kind !== "none";
  // 1.2.93: a clip without a video plays as the live preview (LiveClip), never the raw wide video
  const live = c.video.kind === "source";
  const src = c.video.kind === "clip" ? urls.clip(pid, c.id, c.video.stamp) : "";
  const titleId = `sh-t-${c.id}`;
  // 1.2.70: "Did you post it? Yes / No" right on the card
  const onAssist = (id: string, a: AssistAction) => assistApi.act(id, a).then(() => shareChanged()).catch(() => {});

  useEffect(() => {
    const v = vid.current;
    if (!v) return;
    if (playing) {
      v.muted = !sound;
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, [playing, sound, c.start, c.end, c.video.kind]);

  const enter = () => {
    if (!hasVideo || window.matchMedia("(hover: none)").matches) return;
    hover.current = window.setTimeout(() => onPlay(true), 350);
  };
  const leave = () => {
    if (hover.current) window.clearTimeout(hover.current);
    if (!sound) onPlay(false);
  };

  let label: string;
  if (kind === "shared") label = t("share.kind_shared");
  else if (kind === "scheduled")
    label = s.next_at
      ? t("share.kind_scheduled_at", { when: whenText(s.next_at, lang) })
      : s.planned.some((x) => x.by_hand)
        ? t("share.kind_by_hand")
        : t("share.kind_scheduled");
  else if (kind === "working") label = t("share.kind_working");
  else if (kind === "failed") label = t("share.kind_failed");
  else label = t("share.kind_not_shared");

  return (
    <li
      className={`sh-card kind-${kind}${selected ? " is-selected" : ""}${shared ? " is-shared" : ""}${onRestore ? " is-skipped" : ""}`}
      aria-labelledby={titleId}
      data-clip={c.id}
    >
      <div className="sh-media" onMouseEnter={enter} onMouseLeave={leave}>
        {playing && live ? (
          <LiveClip pid={pid} cid={c.id} start={c.start} end={c.end} playing muted={!sound} title={c.title} testid="sh-live" />
        ) : playing && hasVideo ? (
          <video
            ref={vid}
            src={src}
            className="sh-video"
            playsInline
            loop
            muted={!sound}
            preload="metadata"
            aria-label={c.title}
          />
        ) : hasVideo ? (
          // 1.2.82: the real first frame of the video that will be shared (not the wide game picture)
          <img className="sh-thumb" src={urls.clipPoster(pid, c.id, c.video.kind === "clip" ? c.video.stamp : `${c.start}-${c.end}`)} alt="" loading="lazy" decoding="async" />
        ) : (
          <div className="sh-thumb sh-nofile">
            <Icon name="film" size={26} />
            <span>{t("space.files_freed")}</span>
          </div>
        )}
        <label className="sh-check">
          <input type="checkbox" checked={selected} onChange={onSelect} aria-label={t("share.select_clip", { title: c.title })} />
          <span aria-hidden="true" />
        </label>
        {/* 1.2.85: made by hand: "Manual" (no score until "Score it"); 1.2.94: the badge opens "Why this score?" */}
        <ScoreBadge
          pid={pid}
          cid={c.id}
          score={c.viral_score}
          manual={c.manual}
          scored={c.scored}
          className={c.manual && !c.scored ? "sh-score sh-manual mono" : "sh-score mono"}
          testid={c.manual && !c.scored ? "sh-manual-badge" : "sh-score"}
          onChanged={onScoreChanged}
        />
        {hasVideo && (
          <button
            type="button"
            className="sh-play"
            onClick={() => {
              if (playing && sound) {
                setSound(false);
                onPlay(false);
              } else {
                setSound(true);
                onPlay(true);
              }
            }}
            aria-label={playing && sound ? t("share.pause") : t("share.play", { title: c.title })}
            aria-pressed={playing && sound}
          >
            <Icon name={playing && sound ? "pause" : "play"} size={22} />
          </button>
        )}
        <span className="sh-dur mono">{fmtTime(c.duration)}</span>
      </div>

      <div className="sh-body">
        <h2 className={`sh-title${c.title ? "" : " is-untitled"}`} id={titleId} dir="auto" title={c.title}>
          {c.title || t("mc.untitled", { from: fmtTime(c.start), to: fmtTime(c.end) })}
        </h2>
        {kind === "not_shared" && !pending && <TitleOptions pid={pid} cid={c.id} choice={c.title_choice} onChanged={() => {}} compact />}
        {onRestore && (
          <div className="sh-skipped" data-testid="sh-skipped">
            <span className="chip">{t("swipe.skipped_badge")}</span>
            <button type="button" className="btn btn-sm" onClick={onRestore} data-testid="sh-restore">
              <Icon name="refresh" className="icon flip-x" size={13} /> {t("swipe.restore")}
            </button>
          </div>
        )}
        <div className={`sh-badge badge-${kind}`}>
          <Icon name={KIND_ICON[kind]} size={13} />
          <span>{label}</span>
          {kind === "working" && s.progress != null && <span className="mono">{num(Math.round(s.progress * 100))}%</span>}
        </div>
        {(s.shared.length > 0 || s.planned.length > 0 || s.failed.length > 0 || s.busy.length > 0) && !pending && (
          <ul className="sh-plats" aria-label={t("share.where_now")}>
            {ORDER.map((p) => {
              const out = s.shared.find((x) => x.platform === p);
              const plan = s.planned.find((x) => x.platform === p);
              const bad = s.failed.find((x) => x.platform === p);
              const busyP = s.busy.includes(p);
              if (!out && !plan && !bad && !busyP) return null;
              const what = out
                ? t("share.p_out")
                : bad
                  ? t("share.p_failed")
                  : busyP
                    ? t("share.p_busy")
                    : plan?.at
                      ? whenText(plan.at, lang)
                      : t("share.p_by_hand");
              return (
                <li key={p} className={out ? "is-out" : bad ? "is-bad" : ""}>
                  <PlatformIcon p={p} size={15} />
                  {out?.url ? (
                    <a href={out.url} target="_blank" rel="noreferrer" title={t("share.open_post", { name: TARGET_NAME[p] })}>
                      {TARGET_NAME[p]} <Icon name="link" size={11} />
                    </a>
                  ) : (
                    <span>{TARGET_NAME[p]}</span>
                  )}
                  <span className="muted">{what}</span>
                </li>
              );
            })}
          </ul>
        )}
        {s.private.map((x) => (
          <div key={`pv-${x.platform}`} className="sh-private" role="note">
            <Icon name="lock" size={13} />
            <span>{t("share.private_note")}</span>
            {x.studio_url && (
              <a className="btn btn-sm" href={x.studio_url} target="_blank" rel="noreferrer">
                {t("notice.open_studio")}
              </a>
            )}
          </div>
        ))}
        {!pending &&
          s.waits.map((w) => (
            <p key={`w-${w.platform}`} className="sh-wait" dir="auto">
              <Icon name="clock" size={13} /> <b>{TARGET_NAME[w.platform]}:</b> {w.code === "queued" ? t("share.wait_queued") : w.message}
              {w.hint && <span className="muted"> {w.hint}</span>}
            </p>
          ))}
        {!pending &&
          (s.assist ?? []).map((a) => (
            <div key={`a-${a.platform}`} className={`sh-assist${a.state === "ready" ? " is-ready" : ""}`} dir="auto">
              <Icon name={a.state === "ready" ? "check" : a.state === "confirm" ? "bell" : a.state === "fallback" ? "copy" : "upload"} size={13} />{" "}
              <span>
                <b>{TARGET_NAME[a.platform]}:</b>{" "}
                {a.state === "fallback" && a.message
                  ? a.message
                  : t(assistKey(a, a.platform), { p: TARGET_NAME[a.platform], s: 0, pct: 0, browser: a.browser_name ?? "" })}
              </span>
              {a.state === "confirm" && (
                <span className="sh-assist-btns">
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => onAssist(a.id, "posted")}>
                    {t("assist.yes")}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => onAssist(a.id, "not_posted")}>
                    {t("assist.no")}
                  </button>
                </span>
              )}
            </div>
          ))}
        {kind === "failed" &&
          s.failed.map((f) => (
            <p key={`f-${f.platform}`} className="sh-error" dir="auto">
              <b>{TARGET_NAME[f.platform]}:</b> {f.message}
              {f.hint && <span className="muted"> {f.hint}</span>}
            </p>
          ))}
        {kind === "working" && <ProgressBar value={s.progress} label={label} />}
        <div className="sh-actions">
          {kind === "failed" && (
            <button type="button" className="btn btn-primary" onClick={onRetry}>
              <Icon name="refresh" /> {t("share.retry")}
            </button>
          )}
          {kind === "scheduled" && (
            <button type="button" className="btn" onClick={onUnschedule}>
              <Icon name="x" /> {t("share.unschedule")}
            </button>
          )}
          {kind === "working" && (
            <button type="button" className="btn" onClick={onUnschedule} aria-describedby={titleId}>
              <Icon name="stop" /> {t("share.stop")}
            </button>
          )}
          {kind !== "working" && kind !== "failed" && hasVideo && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={onShare}
              aria-describedby={titleId}
            >
              <Icon name="upload" /> {shared || kind === "scheduled" ? t("share.share_more") : t("share.share")}
            </button>
          )}
          {/* 1.2.82: ONE clear Share; "Upload manually" and "Lengthen / shorten" live in the "..." menu */}
          {hasVideo && <CardMenu title={c.title} onManual={onManual} onEdit={onEdit} />}
        </div>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- the card's "..." menu (1.2.82)

function CardMenu({ title, onManual, onEdit }: { title: string; onManual: () => void; onEdit: (() => void) | null }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
      box.current?.querySelector<HTMLButtonElement>(".sh-more-btn")?.focus();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <div className="sh-more" ref={box}>
      <button
        type="button"
        className="btn btn-ghost icon-btn sh-more-btn"
        aria-expanded={open}
        aria-label={t("ce.more", { title })}
        title={t("ce.more", { title })}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="more" />
      </button>
      {open && (
        <div className="sh-more-pop">
          {onEdit && (
            <button type="button" data-testid="sh-edit" onClick={pick(onEdit)}>
              <Icon name="scissors" size={15} /> {t("ce.edit_btn")}
            </button>
          )}
          <button type="button" data-testid="sh-manual" onClick={pick(onManual)}>
            <Icon name="download" size={15} /> {t("share.manual")}
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- the batch progress panel

function BatchPanel({
  pid,
  batch,
  clips,
  onChanged,
  onUnschedule,
}: {
  pid: string;
  batch: Batch;
  clips: ShareCard[];
  onChanged: () => void;
  onUnschedule: (cids: string[]) => void;
}) {
  const { t, lang, num } = useI18n();
  const [open, setOpen] = useState(true);
  const by = new Map(clips.map((c) => [c.id, c]));
  const rows = batch.rows;
  const done = rows.filter((r) => r.state === "done" || r.state === "failed").length;
  const running = batch.state === "running" || batch.state === "waiting";
  const cancelable = rows.filter((r) => {
    const k = by.get(r.clip_id)?.status.kind;
    return k === "scheduled" || k === "working";
  });
  return (
    <section className={`share-batch${running ? " is-running" : ""}`} aria-label={t("share.batch_title")}>
      <div className="share-batch-head">
        <div style={{ minWidth: 0, flex: 1 }}>
          <h2 className="share-batch-title">
            {running ? t("share.batch_running") : batch.state === "stopped" ? t("share.batch_stopped") : t("share.batch_done")}
          </h2>
          <span className="muted mono">{t("share.batch_count", { done: num(done), n: num(rows.length) })}</span>
        </div>
        {cancelable.length > 0 && (
          <button type="button" className="btn" onClick={() => onUnschedule(cancelable.map((r) => r.clip_id))}>
            <Icon name="x" /> {t("share.batch_cancel")}
          </button>
        )}
        <button type="button" className="btn btn-ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Icon name={open ? "chevron-up" : "chevron-down"} /> {open ? t("share.hide") : t("share.show")}
        </button>
        {!running && (
          <button
            type="button"
            className="btn btn-ghost icon-btn"
            aria-label={t("common.close")}
            onClick={() => shareApi.dismiss(pid).then(onChanged).catch(() => {})}
          >
            <Icon name="x" />
          </button>
        )}
      </div>
      <ProgressBar value={rows.length ? done / rows.length : null} label={t("share.batch_title")} />
      {open && (
        <ol className="share-batch-rows">
          {rows.map((r) => {
            const card = by.get(r.clip_id);
            const posts = card?.posts;
            return (
              <li key={r.clip_id} className={`br-${r.state}`}>
                <span className="br-state" aria-hidden="true">
                  {r.state === "done" ? (
                    <Icon name="check" size={14} />
                  ) : r.state === "failed" ? (
                    <Icon name="alert" size={14} />
                  ) : r.state === "starting" ? (
                    <span className="spinner" style={{ width: 12, height: 12 }} />
                  ) : (
                    <Icon name="clock" size={14} />
                  )}
                </span>
                <span className="br-title" dir="auto">
                  {r.title}
                </span>
                <span className="br-plats">
                  {r.platforms.map((p) => {
                    const st = posts?.[p];
                    const status = st?.status ?? "idle";
                    const txt =
                      status === "published"
                        ? t("share.p_out")
                        : status === "failed"
                          ? t("share.p_failed")
                          : ["preparing", "uploading", "processing"].includes(status)
                            ? t("share.p_busy")
                            : status === "ready"
                              ? t("share.p_by_hand")
                              : st?.publish_at
                                ? whenText(st.publish_at, lang)
                                : r.state === "queued"
                                  ? t("share.p_waiting")
                                  : r.when === "now"
                                    ? t("share.now")
                                    : whenText(r.when, lang);
                    return (
                      <span key={p} className={`br-plat st-${status}`}>
                        <PlatformIcon p={p} size={14} />
                        <span className="visually-hidden">{TARGET_NAME[p]}: </span>
                        {txt}
                      </span>
                    );
                  })}
                </span>
                {r.state === "failed" && r.error?.message && (
                  <span className="br-error" dir="auto">
                    {r.error.message}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
