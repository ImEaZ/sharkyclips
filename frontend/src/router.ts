import { useEffect, useState } from "react";

// Hash routes: works from any server path and survives reloads without server config.
export type StudioTab = "music" | "brand" | "words" | "games";
export type Route =
  | { name: "library" }
  | { name: "project"; id: string; from?: "library" }
  | { name: "bestof"; id: string }
  | { name: "stories"; id: string }
  | { name: "share"; id: string }
  | { name: "settings" }
  | { name: "studio"; tab: StudioTab }
  | { name: "queue" }
  | { name: "stats" }
  | { name: "publish"; view: "list" | "calendar" }
  | { name: "approve" }
  | { name: "trash" }
  | { name: "updates" }
  | { name: "history" }
  | { name: "slideshows" }
  | { name: "slideshow"; id: string };

function parse(): Route {
  // 1.2.82: "?from=library" = opened from the Library (the top bar keeps Library lit, Back goes there)
  const [path, query = ""] = window.location.hash.replace(/^#\/?/, "").split("?");
  const from = new URLSearchParams(query).get("from") === "library" ? "library" : undefined;
  const h = path;
  const [a, b, c] = h.split("/");
  if (a === "p" && b && c === "bestof") return { name: "bestof", id: decodeURIComponent(b) };
  if (a === "p" && b && c === "stories") return { name: "stories", id: decodeURIComponent(b) };
  if (a === "p" && b && c === "share") return { name: "share", id: decodeURIComponent(b) };
  if (a === "p" && b) return { name: "project", id: decodeURIComponent(b), ...(from ? { from } : {}) };
  if (a === "settings") return { name: "settings" };
  if (a === "approve") return { name: "approve" };
  if (a === "studio") return { name: "studio", tab: b === "brand" || b === "words" || b === "games" ? b : "music" };
  if (a === "queue") return { name: "queue" };
  if (a === "stats") return { name: "stats" };
  if (a === "trash") return { name: "trash" };
  if (a === "updates") return { name: "updates" };
  if (a === "history") return { name: "history" };
  if (a === "slideshow" && b) return { name: "slideshow", id: decodeURIComponent(b) };
  if (a === "slideshow") return { name: "slideshows" };
  if (a === "library") return { name: "publish", view: b === "calendar" ? "calendar" : "list" };
  return { name: "library" };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => {
      setRoute(parse());
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const href = {
  library: "#/",
  settings: "#/settings",
  studio: (tab: StudioTab = "music") => `#/studio/${tab}`,
  queue: "#/queue",
  stats: "#/stats",
  approve: "#/approve",
  trash: "#/trash",
  updates: "#/updates",
  history: "#/history",
  slideshows: "#/slideshow",
  slideshow: (id: string) => `#/slideshow/${encodeURIComponent(id)}`,
  publish: (view: "list" | "calendar" = "list") => (view === "calendar" ? "#/library/calendar" : "#/library"),
  // 1.2.72: a slideshow's id starts with "slideshow_" (stream ids never have an underscore)
  project: (id: string) => (id.startsWith("slideshow_") ? `#/slideshow/${encodeURIComponent(id)}` : `#/p/${encodeURIComponent(id)}`),
  /** 1.2.82: a project opened from the Library */
  projectFromLibrary: (id: string) => (id.startsWith("slideshow_") ? href.project(id) : `#/p/${encodeURIComponent(id)}?from=library`),
  bestof: (id: string) => `#/p/${encodeURIComponent(id)}/bestof`,
  stories: (id: string) => `#/p/${encodeURIComponent(id)}/stories`,
  share: (id: string) => `#/p/${encodeURIComponent(id)}/share`,
};

export function go(to: string) {
  window.location.hash = to.replace(/^#/, "");
}
