import { useEffect, useRef } from "react";
import { clientLog, fileInfo, handOverDrop, hasFiles } from "../importFlow";
import { useI18n } from "../i18n";
import { useJobs } from "../jobs";
import { go, href, useRoute } from "../router";
import { useToast } from "../toast";

/** Steps of "video in -> clips out": when one fails, the user sees it wherever they are. */
const CORE_KINDS = new Set(["import", "transcribe", "highlights", "analyze"]);

/**
 * 1.2.80 core-flow fix (docs/core-flow-fix.md), mounted once for the whole app:
 * - A video dropped anywhere is never opened by the browser itself (that replaced the app with
 *   the video, so the drop "disappeared"). A drop no zone took goes to the create screen.
 * - A failed import / transcription / analysis always shows a message, on every page.
 * - Script errors in the page go to the app log.
 */
export function CoreFlowGuard() {
  const { t } = useI18n();
  const toast = useToast();
  const route = useRoute();
  const { lastFinished } = useJobs();
  const routeRef = useRef(route.name);
  routeRef.current = route.name;

  useEffect(() => {
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault(); // allows the drop here, so the browser never navigates to the file
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (e.defaultPrevented) return; // a drop zone took it
      e.preventDefault();
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      clientLog("import.dropped_outside_zone", { ...fileInfo(f), page: routeRef.current });
      handOverDrop(f);
      if (routeRef.current !== "library") go(href.library);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  useEffect(() => {
    const err = (e: ErrorEvent) => clientLog("page.error", { message: e.message, at: `${e.filename}:${e.lineno}` }, "error");
    const rej = (e: PromiseRejectionEvent) =>
      clientLog("page.unhandled", { message: String((e.reason as Error)?.message ?? e.reason).slice(0, 300) }, "error");
    window.addEventListener("error", err);
    window.addEventListener("unhandledrejection", rej);
    return () => {
      window.removeEventListener("error", err);
      window.removeEventListener("unhandledrejection", rej);
    };
  }, []);

  const shown = useRef(new Set<string>());
  useEffect(() => {
    const j = lastFinished;
    if (!j || j.status !== "error" || !CORE_KINDS.has(j.kind) || shown.current.has(j.id)) return;
    shown.current.add(j.id);
    // Easy's create screen shows its own import's error inline (no second message)
    if (j.kind === "import" && j.params?.easy && routeRef.current === "library") return;
    const title = (j.params?.title as string | undefined) ?? j.project_id ?? "";
    toast({
      kind: "err",
      text: t("coreflow.step_failed", { step: t(`coreflow.kind_${j.kind}`), title }),
      hint: j.error?.message ?? null,
      action: j.project_id ? { label: t("coreflow.open"), run: () => go(href.project(j.project_id!)) } : undefined,
    });
  }, [lastFinished, toast, t]);

  return null;
}
