// 1.2.94: every browser check sets up the fixture state it needs and puts it back when it ends, so the
// checks give the same result in any order (axe used to leave the shared fixture server in Pro mode and
// manual-clip-check only passed when browser-check ran in between: it sent "ui_mode", which the server
// ignores). `run-shuffled.mjs` runs the checks in a random order to prove it.
//
//   const fx = await isolate(base, H, { mode: "easy", project: pid });
//   ...
//   await fx.done(failures.length ? 1 : 0);   // restores, then exits with that code
//
// Saved and restored (server side; the browser side, localStorage, is per context and set by each check):
//   * the UI mode (Easy / Pro), the UI language, the content language, the Personalization settings
//   * with `project`: the review (render options, trims, accepted / rejected, music) and the clips made by
//     hand during the check (removed again through the app's own API)
// A wanted mode is checked after it is set: a request the server ignores fails loudly instead of the
// check silently running in whatever mode the previous check left.

const SETTINGS_KEYS = ["ui_language", "output_language", "ui_personal"];
const REVIEW_KEYS = ["options", "edits", "accepted", "rejected", "music"];

async function json(res, what) {
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

export async function setMode(base, H, mode) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(`${base}/api/easy/settings`, {
        method: "PUT",
        headers: { ...H, "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
        signal: AbortSignal.timeout(60000),
      });
      const got = await json(r, "set the UI mode");
      if (got.mode !== mode) throw new Error(`the UI mode is ${got.mode}, wanted ${mode}`);
      return got;
    } catch (e) {
      if (i >= 3) throw e;
    }
  }
}

export async function isolate(base, H, { mode, project } = {}) {
  base = base.replace(/\/$/, "");
  const P = project ? encodeURIComponent(project) : null;
  const easy = await json(await fetch(`${base}/api/easy/settings`), "read the Easy settings");
  const settings = await json(await fetch(`${base}/api/settings`), "read the settings");
  let review = null;
  let clipIds = null;
  if (P) {
    const pj = await json(await fetch(`${base}/api/projects/${P}`), "read the project");
    review = Object.fromEntries(REVIEW_KEYS.filter((k) => pj.review && k in pj.review).map((k) => [k, pj.review[k]]));
    clipIds = new Set((pj.highlights?.candidates || []).map((c) => c.id));
  }
  const saved = { mode: easy.mode, settings: Object.fromEntries(SETTINGS_KEYS.filter((k) => settings[k] != null).map((k) => [k, settings[k]])) };
  if (mode) await setMode(base, H, mode);

  let restored = false;
  async function restore() {
    if (restored) return;
    restored = true;
    const put = (url, data) =>
      fetch(url, { method: "PUT", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify(data) });
    const errors = [];
    try {
      await setMode(base, H, saved.mode);
    } catch (e) {
      errors.push(`mode: ${e.message}`);
    }
    // a setting that was not set before goes back to "not set" (ui_personal: null = the default look)
    const back = { ...saved.settings };
    if (!("ui_personal" in back)) back.ui_personal = null;
    const r = await put(`${base}/api/settings`, back).catch((e) => ({ ok: false, status: e.message }));
    if (!r.ok) errors.push(`settings: ${r.status}`);
    if (P) {
      const pj = await fetch(`${base}/api/projects/${P}`).then((x) => x.json()).catch(() => null);
      for (const c of pj?.highlights?.candidates || []) {
        if (c.manual && !clipIds.has(c.id)) {
          const d = await fetch(`${base}/api/projects/${P}/candidates/${encodeURIComponent(c.id)}`, { method: "DELETE", headers: H });
          if (!d.ok) errors.push(`remove ${c.id}: ${d.status}`);
        }
      }
      const rv = await put(`${base}/api/projects/${P}/review`, review).catch((e) => ({ ok: false, status: e.message }));
      if (!rv.ok) errors.push(`review: ${rv.status}`);
    }
    if (errors.length) console.error(`[fixture-state] could not restore everything: ${errors.join("; ")}`);
    return errors;
  }

  // a check that crashes still puts the fixture back
  const crash = async (e) => {
    console.error(e);
    await restore().catch(() => {});
    process.exit(1);
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
  process.on("SIGINT", () => crash(new Error("interrupted")));

  return {
    saved,
    restore,
    async done(code = 0) {
      const errors = await restore();
      process.exit(code || (errors && errors.length ? 1 : 0));
    },
  };
}
