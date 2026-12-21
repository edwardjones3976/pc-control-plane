import assert from "node:assert/strict";
import { test } from "node:test";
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
