// Golden path, browser part (1.2.80, docs/core-flow-fix.md). Run by backend/tests/e2e/golden_path.py.
//   node frontend/scripts/golden-path.mjs <app-url> <video-file> <screenshot-dir> [budget-seconds]
// Easy mode: drop the video on the drop zone -> the project page opens at once with progress ->
// the steps move on -> clip cards with titles are on the page -> one clip is lengthened on its
// timeline and made again (1.2.82). Fails on any page error, on a
// drop that "disappears", or on a failed step. Last stdout line: {"project_id": ..., "clips": n}.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

const req = createRequire(import.meta.url);
const { chromium } = req("playwright");
const [app, video, shots, budgetArg] = process.argv.slice(2);
const budget = Number(budgetArg || 1200) * 1000;
mkdirSync(shots, { recursive: true });
const t0 = Date.now();
const say = (m) => console.log(`[page ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const fail = (m) => {
  throw new Error(m);
};

const browser = await chromium.launch({ channel: process.env.LAYOUT_CHANNEL || "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
page.on("console", (m) => m.type() === "error" && !/favicon|ERR_ABORTED|net::/.test(m.text()) && pageErrors.push(m.text()));
let n = 0;
const shot = (name) => page.screenshot({ path: `${shots}/${String(++n).padStart(2, "0")}-${name}.png` });

try {
  await page.goto(app + "/", { waitUntil: "networkidle" });
  await page.waitForSelector(".ez-drop", { timeout: 30000 });
  await shot("easy-home");

  // 1. drop the video (a real File, dropped on the zone like a user does), or GOLDEN_HOW=picker: the file picker
  if (process.env.GOLDEN_HOW === "picker") {
    await page.locator(".ez-create input[type=file]").setInputFiles(video);
  } else {
  await page.evaluate(() => {
    const i = document.createElement("input");
    i.type = "file";
    i.id = "__golden";
    i.hidden = true;
    document.body.append(i);
  });
  await page.locator("#__golden").setInputFiles(video);
  await page.evaluate(() => {
    const f = document.getElementById("__golden").files[0];
    const dt = new DataTransfer();
    dt.items.add(f);
    const zone = document.querySelector(".ez-drop");
    for (const type of ["dragenter", "dragover", "drop"]) zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  }
  say((process.env.GOLDEN_HOW === "picker" ? "picked " : "dropped ") + video.split(/[\\/]/).pop());
  // a developer's "update in progress" flag asks before heavy jobs (CLAUDE.md rule 2): say yes
  const ask = page.getByRole("dialog");
  if (await ask.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
    say("confirmed: " + ((await ask.textContent()) || "").slice(0, 60));
    await ask.getByRole("button").last().click();
  }

  // 2. the project page opens at once and shows progress (the 1.2.16-1.2.79 bug: nothing did)
  await page.waitForURL(/#\/p\/[^/]+$/, { timeout: 60000 }).catch(() => fail("the drop did not open a project (the video 'disappeared')"));
  const pid = decodeURIComponent(page.url().split("#/p/")[1]);
  say("project opened: " + pid);
  await page.waitForSelector(".ez-progress, .sh-card, .ez-error", { timeout: 20000 }).catch(() => fail("the project page shows neither progress nor an error"));
  await shot("project-progress");
  if (process.env.GOLDEN_OPEN_ONLY === "1") { // the rest is followed through the API by the caller
    console.log(JSON.stringify({ project_id: pid, clips: null }));
    await browser.close();
    process.exit(0);
  }

  // 3. follow the steps until the clips are there (or a step fails, shown on the page)
  const view = () => page.evaluate(async (id) => (await fetch(`/api/easy/projects/${encodeURIComponent(id)}`)).json(), pid);
  let last = "";
  let v;
  for (;;) {
    if (Date.now() - t0 > budget) fail(`clips not ready in ${budget / 1000} s (last steps: ${last})`);
    v = await view();
    const steps = (v.steps || []).map((s) => `${s.key}:${s.status}`).join(" ");
    const ready = (v.clips || []).filter((c) => c.render?.has_video).length;
    const now = `${v.state} | ${steps} | rendered ${ready}/${(v.clips || []).length}`;
    if (now !== last) {
      say(now);
      last = now;
    }
    if (v.state === "error") {
      await shot("error");
      const shown = await page.locator(".ez-error").count();
      fail(`a step failed: ${JSON.stringify(v.error)} (shown on the page: ${shown ? "yes" : "NO"})`);
    }
    if (v.state === "empty" && !(v.steps || []).some((s) => s.status === "active")) fail("no clips were found in the sample");
    if (v.state === "ready" && ready > 0 && !(v.steps || []).some((s) => s.status === "active")) break;
    await page.waitForTimeout(3000);
  }

  // 4. the clips are on the page, with titles
  await page.waitForSelector(".sh-card", { timeout: 30000 }).catch(() => fail("clips are ready but the page shows none"));
  const cards = await page.locator(".sh-card").count();
  const titles = await page.locator(".sh-card").evaluateAll((els) => els.map((e) => (e.getAttribute("aria-labelledby") && document.getElementById(e.getAttribute("aria-labelledby"))?.textContent?.trim()) || ""));
  if (!titles.some((x) => x.length > 3)) fail("clip cards have no titles");
  say(`${cards} clip cards on the page, e.g. "${titles[0]}"`);
  await shot("clips");

  // 5. (1.2.82) edit: the first card's "..." -> Lengthen / shorten -> the end handle 5 s later on the
  // timeline (past the found cut) -> Save -> the clip is made again with the new end
  const card = page.locator(".sh-card").first();
  const cid = await card.getAttribute("data-clip");
  const before = (await view()).clips.find((c) => c.id === cid);
  await card.locator(".sh-more-btn").click();
  await page.locator('[data-testid="sh-edit"]').click();
  const handle = page.locator('[data-testid="ce-handle-end"]');
  await handle.waitFor({ timeout: 20000 }).catch(() => fail("the clip timeline did not open"));
  await shot("timeline");
  await handle.focus();
  await page.keyboard.press("Shift+ArrowRight");
  const save = page.locator('[data-testid="ce-save"]');
  await page.waitForFunction(() => !document.querySelector('[data-testid="ce-save"]')?.disabled, null, { timeout: 30000 })
    .catch(() => fail("Save stays disabled after moving the end handle (no source video?)"));
  await save.click();
  await handle.waitFor({ state: "detached", timeout: 20000 }).catch(() => fail("the timeline did not close after Save"));
  let edited;
  for (;;) {
    if (Date.now() - t0 > budget) fail("the edited clip was not made again in time");
    edited = (await view()).clips.find((c) => c.id === cid);
    if (edited && edited.end > before.end + 1 && edited.render?.has_video && edited.render?.status === "ready") break;
    if (edited?.render?.status === "error") fail("the edited clip failed to render: " + JSON.stringify(edited.render));
    await page.waitForTimeout(2000);
  }
  say(`edited ${cid}: end ${before.end.toFixed(2)} -> ${edited.end.toFixed(2)} s, made again`);
  await shot("edited");

  if (pageErrors.length) fail("page errors: " + pageErrors.slice(0, 5).join(" | "));
  console.log(JSON.stringify({ project_id: pid, clips: cards, edited: { id: cid, start: edited.start, end: edited.end, before: before.end } }));
  await browser.close();
} catch (e) {
  say("FAIL " + e.message);
  await shot("failure").catch(() => {});
  await browser.close();
  process.exit(1);
}
