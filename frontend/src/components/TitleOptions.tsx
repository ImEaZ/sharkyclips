// 1.2.89: the clip's 3 title options (the best-scored AI titles, safe titles fill up). One tap makes
// an option the clip's title: the card, the share preview and every share use it. "Write again" asks
// for 3 new ones. Typing your own title is always possible (then no option is marked).
import { useEffect, useState } from "react";
import { ApiError, api, easyApi } from "../api";
import { useI18n } from "../i18n";
import type { TitleChoice } from "../multipost";
import { shareChanged } from "../share";
import { useToast } from "../toast";
import { Icon } from "./Icons";

export function TitleOptions({
  pid,
  cid,
  choice,
  onChanged,
  compact,
}: {
  pid: string;
  cid: string;
  choice: TitleChoice | undefined;
  onChanged: () => void;
  compact?: boolean;
}) {
  const { t, num } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const [pick, setPick] = useState<number | null>(choice?.pick ?? null);
  const [job, setJob] = useState<string | null>(null);
  const opts = choice?.options ?? [];

  useEffect(() => setPick(choice?.pick ?? null), [choice?.pick, opts.map((o) => o.text).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Write again": follow the job, then the new options show
  useEffect(() => {
    if (!job) return;
    let stop = false;
    const iv = window.setInterval(() => {
      api
        .job(job)
        .then((j) => {
          if (stop) return;
          if (j.status === "done" || j.status === "error" || j.status === "cancelled") {
            setJob(null);
            if (j.status !== "done") toast({ kind: "err", text: j.error?.message || t("topt.again_failed") });
            onChanged();
            shareChanged();
          }
        })
        .catch(() => {});
    }, 1500);
    return () => {
      stop = true;
      window.clearInterval(iv);
    };
  }, [job]); // eslint-disable-line react-hooks/exhaustive-deps

  if (opts.length < 2) return null;

  const choose = async (i: number) => {
    if (i === pick || busy !== null) return;
    setBusy(i);
    try {
      const r = await easyApi.pickTitle(pid, cid, i);
      setPick(r.title_choice.pick ?? i);
      onChanged();
      shareChanged();
    } catch (e) {
      if (e instanceof ApiError) toast({ kind: "err", text: e.message, hint: e.hint });
    } finally {
      setBusy(null);
    }
  };
  const again = async () => {
    try {
      const r = await easyApi.titlesAgain(pid, cid);
      if (r.job) setJob(r.job.id);
      else if (r.ai.message) toast({ kind: "info", text: r.ai.message, hint: r.ai.hint });
    } catch (e) {
      if (e instanceof ApiError) toast({ kind: "err", text: e.message, hint: e.hint });
    }
  };

  return (
    <div className={`topt${compact ? " is-compact" : ""}`} data-testid="title-options">
      <div className="topt-head">
        <span className="topt-label" id={`topt-${cid}`}>
          {t("topt.label")}
        </span>
        <button type="button" className="btn btn-sm btn-ghost topt-again" onClick={again} disabled={!!job} data-testid="title-again">
          {job ? <span className="spinner" /> : <Icon name="sparkles" size={13} />} {job ? t("topt.writing") : t("topt.again")}
        </button>
      </div>
      <div className="topt-list" role="radiogroup" aria-labelledby={`topt-${cid}`}>
        {opts.map((o, i) => (
          <button
            key={`${i}-${o.text}`}
            type="button"
            role="radio"
            aria-checked={pick === i}
            className={`topt-opt${pick === i ? " is-on" : ""}`}
            onClick={() => choose(i)}
            disabled={!!job}
            dir="auto"
            data-testid={`title-option-${i}`}
          >
            <span className="topt-n mono" aria-hidden="true">
              {pick === i ? <Icon name="check" size={12} /> : num(i + 1)}
            </span>
            <span className="topt-text">{o.text}</span>
            {busy === i && <span className="spinner" />}
          </button>
        ))}
      </div>
      {pick === null && <p className="field-hint topt-own">{t("topt.own")}</p>}
    </div>
  );
}
