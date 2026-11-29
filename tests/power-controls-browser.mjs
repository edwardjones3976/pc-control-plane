// Isolated browser test: no real API, stream, or Windows mutation.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = path.resolve("public"), output = path.resolve("output/playwright/power-controls");
await fs.mkdir(output, { recursive: true });
const modes = ["conservative", "balanced", "performance", "competitive", "agentic", "overdrive"].map(id => ({ id, label: id }));
const status = {
  modes, state: { modeId: "agentic", autonomy: "auto-safe", powerControl: { lockedMode: null, selectedTiers: {} } },
  policy: { mode: modes[4], health: { state: "Stable", reasons: [] }, priority: { label: "Agentic Work" }, offenders: [], actions: [], networkHealth: {} },
  telemetry: { capturedAt: new Date().toISOString(), system: { cpuLoadPct: 20, ramUsedPct: 30 },
    power: { activeLine: "Power Scheme GUID: 00000000-0000-0000-0000-000000000003 (03 - Balanced Mode)" } },
  v2: { adaptivePower: { modeId: "agentic", tier: 2, floor: 1, ceiling: 3, automaticFloor: 2 } },
  observer: { running: true }, audit: [], learning: {}
};
const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  const file = path.resolve(root, pathname === "/" ? "index.html" : "." + pathname);
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  try {
    res.setHeader("Content-Type", ({ ".html": "text/html", ".css": "text/css", ".js": "text/javascript" })[path.extname(file)] || "application/octet-stream");
    res.end(await fs.readFile(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || "msedge" });
const report = { writes: [], layouts: [], errors: [] };
try {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  page.on("pageerror", error => report.errors.push(error.message));
  await context.route("**/api/**", async route => {
    const request = route.request();
    let response = { ok: true };
    if (request.method() === "POST" && request.url().endsWith("/api/power/control")) {
      const change = request.postDataJSON();
      report.writes.push(change);
      assert.equal(change.modeId, status.state.modeId);
      if (Object.hasOwn(change, "locked")) status.state.powerControl.lockedMode = change.locked ? change.modeId : null;
      if (Object.hasOwn(change, "tier")) {
        if (change.tier === null) delete status.state.powerControl.selectedTiers[change.modeId];
        else status.state.powerControl.selectedTiers[change.modeId] = change.tier;
      }
      response = { ok: true, pending: true, message: "Selection saved; waiting for Windows readback.", powerControl: status.state.powerControl };
    } else if (request.url().includes("/api/status")) response = status;
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(response) });
  });
  await context.route("https://**", route => route.abort());
  await page.addInitScript(() => { window.EventSource = class { addEventListener() {} close() {} }; });
  await page.goto("http://127.0.0.1:" + server.address().port);
  const rung = tier => page.locator('[data-power-tier="' + tier + '"]');
  await rung(3).waitFor();
  assert.equal(await rung(0).isDisabled(), true);
  assert.equal(await rung(4).isDisabled(), true);
  await page.locator("#lockModeControl").click();
  await page.waitForFunction(() => document.querySelector("#lockModeControl").checked && !document.querySelector("#lockModeControl").disabled);
  await rung(3).click();
  await page.waitForFunction(() => document.querySelector('[data-power-tier="3"]').getAttribute("aria-pressed") === "true");
  assert.match(await page.locator(".pl-caption").innerText(), /Windows actual 03/);
  assert.match(await page.locator(".pl-selection").innerText(), /Requested 04/);
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#lockModeControl")?.checked);
  assert.equal(await rung(3).getAttribute("aria-pressed"), "true");
  await page.locator("#automaticPowerControl").click();
  await page.waitForFunction(() => document.querySelector("#automaticPowerControl").getAttribute("aria-pressed") === "true");
  await page.locator("#lockModeControl").click();
  await page.waitForFunction(() => !document.querySelector("#lockModeControl").checked && !document.querySelector("#lockModeControl").disabled);
  assert.deepEqual(report.writes, [
    { modeId: "agentic", locked: true }, { modeId: "agentic", tier: 3 },
    { modeId: "agentic", tier: null }, { modeId: "agentic", locked: false }
  ]);
  for (const [width, zoom] of [[1920, 1], [1280, 1], [960, 1.5], [960, 2], [390, 1]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(zoom => { document.body.style.zoom = zoom; }, zoom);
    await page.screenshot({ path: path.join(output, width + "-" + zoom + ".png"), fullPage: true });
    if (width === 1920) await page.screenshot({ path: path.join(output, "desktop.jpg"), type: "jpeg", quality: 45 });
    const layout = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth,
      controls: document.querySelectorAll("[data-power-tier], #lockModeControl, #automaticPowerControl").length }));
    assert.equal(layout.overflow, false);
    assert.equal(layout.controls, 7);
    report.layouts.push({ width, zoom, ...layout });
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
