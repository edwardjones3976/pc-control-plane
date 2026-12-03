import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { test } from "node:test";
import { comfortDefaults, createComfortController } from "../server/desktop-comfort.js";
import { normalizeFanTelemetry, summarizeFanTelemetry } from "../server/system-telemetry.js";

test("one unwrapped fan sensor stays visible to readiness and the gauges", async () => {
  const raw = {
    rpm: { name: "CPU Fan", rpm: 1180, hardware: "Nuvoton", source: "LibreHardwareMonitorLib" },
    controls: { name: "CPU Fan", pct: 42, hardware: "Nuvoton" }
  };
  const fans = normalizeFanTelemetry(raw);
  assert.equal(fans.rpm.length, 1);
  assert.equal(fans.controls.length, 1);
  assert.equal(fans.count, 1);
  assert.equal(fans.controlCount, 1);
  assert.equal(fans.maxRpm, 1180);
  assert.equal(fans.averageRpm, 1180);
  assert.equal(fans.available, true);
  assert.equal(fans.status, "available");
  const summary = summarizeFanTelemetry(raw, { elevated: true });
  assert.equal(summary.state, "ok");
  assert.match(summary.summary, /^1 fan/);
  assert.match(summary.summary, /1180 RPM/);

  globalThis.window = { crypto: { randomUUID: () => "00000000-0000-4000-8000-000000000001" } };
  globalThis.localStorage = { getItem() { return null; }, setItem() {} };
  globalThis.document = {
    getElementById() { return null; },
    body: { classList: { add() {} } },
    querySelectorAll() { return []; }
  };
  const { fanTelemetryItems } = await import("../public/app-shell.js");
  const { mergeLiveSensorSample } = await import("../public/app-status.js");
  const gauges = fanTelemetryItems(raw);
  assert.deepEqual(gauges.map((item) => item.value), ["1180 RPM", "42%"]);

  const telemetry = {
    fans: { rpm: [{ name: "Case", rpm: 700, hardware: "board" }], controls: [], count: 1 }
  };
  mergeLiveSensorSample(telemetry, {
    capturedAt: "2026-12-02T00:00:00.000Z",
    fans: { rpm: [], controls: [], available: false, status: "unavailable" }
  });
  assert.equal(telemetry.fans.rpm[0].name, "Case");
  mergeLiveSensorSample(telemetry, {
    capturedAt: "2026-12-02T00:00:01.000Z",
    fans: { rpm: { name: "CPU Fan", rpm: 1400, hardware: "Nuvoton" } }
  });
  assert.equal(telemetry.fans.rpm.length, 1);
  assert.equal(telemetry.fans.rpm[0].rpm, 1400);
  assert.equal(fanTelemetryItems(telemetry.fans)[0].value, "1400 RPM");

  const mixed = {
    fans: {
      rpm: [{ name: "Case", rpm: 700, hardware: "board" }],
      controls: [{ name: "Case", pct: 40, hardware: "board" }],
      count: 1,
      controlCount: 1,
      maxRpm: 700,
      averageRpm: 700
    }
  };
  mergeLiveSensorSample(mixed, {
    capturedAt: "2026-12-02T00:00:02.000Z",
    fans: { rpm: [], controls: [{ name: "CPU Fan", pct: 0, hardware: "Nuvoton" }] }
  });
  assert.deepEqual(mixed.fans.rpm, []);
  assert.equal(mixed.fans.controls[0].name, "CPU Fan");
  assert.equal(mixed.fans.count, 0);
  assert.equal(mixed.fans.maxRpm, null);
  assert.deepEqual(fanTelemetryItems(mixed.fans).map((item) => item.value), []);
  mergeLiveSensorSample(mixed, {
    capturedAt: "2026-12-02T00:00:03.000Z",
    fans: { rpm: { name: "CPU Fan", rpm: 900, hardware: "Nuvoton" } }
  });
  assert.equal(mixed.fans.rpm[0].rpm, 900);
  assert.deepEqual(mixed.fans.controls, []);
  assert.equal(mixed.fans.controlCount, 0);
  assert.deepEqual(fanTelemetryItems(mixed.fans).map((item) => item.value), ["900 RPM"]);
});

test("a missing display adapter saves Desktop Comfort without claiming Windows changed", async () => {
  let stored = { ...comfortDefaults };
  const withheld = new Error("Desktop Comfort's display adapter is not included in this source preview.");
  withheld.code = "adapter-withheld";
  const controller = createComfortController({
    now: () => new Date(2026, 10, 12, 21, 0),
    read: async () => stored,
    write: async (value) => { stored = value; },
    capture: async () => ({ foreground: { pid: 7 }, game: { detected: false } }),
    warmth: () => ({ active: false, strength: null }),
    setWarmth: async () => { throw withheld; },
    setTheme: async () => { throw withheld; },
    audit: async () => {}
  });
  const result = await controller.set({ action: "enable" });
  assert.equal(result.ok, true);
  assert.equal(result.saved, true);
  assert.equal(result.settings.enabled, true);
  assert.equal(result.pendingReason, "adapter-withheld");
  assert.equal(result.problem, null);
  assert.equal(result.applied.verifiedAt, null);
  assert.equal(stored.enabled, true);
  await controller.tick({ foreground: { pid: 7 }, game: { detected: false } });
  const after = await controller.get();
  assert.equal(after.pendingReason, "adapter-withheld");
  assert.equal(after.applied.verifiedAt, null);
  assert.equal(after.problem, null);
  const page = await fs.readFile(new URL("../public/comfort.js", import.meta.url), "utf8");
  assert.match(page, /adapter-withheld/);
  assert.match(page, /Windows appearance was not changed/);
  assert.match(page, /acceptProblem: true/);
});

test("a display problem still returns the saved Desktop Comfort status", async () => {
  let stored = { ...comfortDefaults, enabled: true };
  const controller = createComfortController({
    now: () => new Date(2026, 10, 12, 21, 0),
    read: async () => stored,
    write: async (value) => { stored = value; },
    capture: async () => ({ foreground: { pid: 7 }, game: { detected: false } }),
    warmth: () => ({ active: false, strength: null }),
    setWarmth: async () => {},
    setTheme: async () => { throw new Error("Windows did not confirm the theme change."); },
    audit: async () => {}
  });
  const failed = await controller.set({ action: "enable" });
  assert.equal(failed.ok, false);
  assert.match(failed.message, /confirm the theme/);
  const status = await controller.get();
  assert.equal(status.ok, true);
  assert.equal(status.settings.day, "07:00");
  assert.equal(status.settings.evening, "20:00");
  assert.match(status.problem, /confirm the theme/);
});
