import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { computeAdaptiveTarget, editPowerControl, normalizePowerControl, MODE_BANDS,
  resolveAdaptivePlan, __resetAdaptiveState } from "../server/power-adaptive.js";
import { classifyPriority } from "../server/policy.js";
import { safeAutoTarget, normalizeRuntimeState, serializeModeControl, sessionQualifiedTarget } from "../server/system.js";

const cool = { severity: "ok", recommendedAction: "none" };
const stable = { health: { state: "Stable" }, thermalState: cool, suggestedMode: "balanced" };

test("ordinary and extended idle never select emergency saving in normal modes", () => {
  for (const modeId of ["balanced", "performance", "competitive", "agentic"]) {
    for (const demand of [0, 20, 55, 90]) {
      const target = computeAdaptiveTarget({ modeId, demand, extendedIdle: true,
        thermalState: cool, learningSignal: { guardrailActive: true } });
      assert.ok(target.tier >= 2, modeId);
      assert.ok(target.tier <= MODE_BANDS[modeId].ceiling);
    }
  }
  assert.notEqual(safeAutoTarget({ ...stable, suggestedMode: "conservative" }, "agentic"), "conservative");
});

test("inactivity and routine memory pressure do not classify as Conservative", () => {
  const result = classifyPriority({ system: { cpuLoadPct: 20, ramUsedPct: 86 },
    input: { isExtendedIdle: true, idleMinutes: 120 }, gpu: { utilizationPct: 0 },
    processes: [] }, { modeId: "balanced" });
  assert.notEqual(result.modeHint, "conservative");
});

test("locks persist and block ordinary suggestions, but emergency safety wins", () => {
  const state = normalizeRuntimeState({ powerControl: { lockedMode: "agentic", selectedTiers: { agentic: 3 } } });
  assert.equal(state.powerControl.lockedMode, "agentic");
  assert.equal(safeAutoTarget({ ...stable, powerControl: state.powerControl }, "agentic"), null);
  assert.equal(safeAutoTarget({ ...stable, powerControl: state.powerControl,
    thermalState: { severity: "critical", recommendedAction: "conservative-cooldown" } }, "agentic"), "conservative");
  assert.equal(safeAutoTarget({ ...stable, powerControl: state.powerControl }, "conservative"), "agentic");
  assert.notEqual(safeAutoTarget({ ...stable, powerControl: { lockedMode: "overdrive" } }, "conservative"), "overdrive");
});

test("controls validate type, mode, allowed band and Automatic selection", () => {
  assert.throws(() => editPowerControl({}, { modeId: "agentic", tier: 4 }, "agentic"));
  assert.throws(() => editPowerControl({}, { modeId: "agentic", tier: "3" }, "agentic"));
  assert.throws(() => editPowerControl({}, { modeId: "agentic", tier: 3 }, "balanced"));
  assert.throws(() => editPowerControl({}, { modeId: "agentic", locked: "yes" }, "agentic"));
  assert.throws(() => editPowerControl({}, { modeId: "agentic" }, "agentic"));
  const selected = editPowerControl({}, { modeId: "agentic", tier: 3, locked: true }, "agentic");
  assert.deepEqual(selected, { lockedMode: "agentic", selectedTiers: { agentic: 3 } });
  assert.deepEqual(editPowerControl(selected, { modeId: "agentic", tier: null, locked: false }, "agentic"),
    { lockedMode: null, selectedTiers: {} });
  assert.deepEqual(normalizePowerControl({ selectedTiers: { agentic: 9, competitive: 4, balanced: null } }),
    { lockedMode: null, selectedTiers: { competitive: 4 } });
});

test("manual power level bypasses learning and dwell, not actual heat", () => {
  __resetAdaptiveState();
  const args = { modeId: "agentic", telemetry: { system: { cpuLoadPct: 0 }, gpu: {} },
    policy: { ...stable, powerControl: { selectedTiers: { agentic: 3 } } } };
  assert.equal(resolveAdaptivePlan({ ...args, nowMs: 1000 }).tier, 3);
  args.policy.powerControl.selectedTiers.agentic = 1;
  assert.equal(resolveAdaptivePlan({ ...args, nowMs: 1001 }).tier, 1);
  const critical = computeAdaptiveTarget({ modeId: "competitive", demand: 100, manualTier: 4,
    thermalState: { severity: "critical", recommendedAction: "conservative-cooldown" } });
  assert.ok(critical.tier < 4);
  assert.equal(computeAdaptiveTarget({ modeId: "agentic", manualTier: 3,
    thermalState: cool, learningSignal: { guardrailActive: true } }).tier, 3);
  __resetAdaptiveState();
});

test("runtime exposes authenticated control route and verifies Windows readback", async () => {
  const system = await readFile(new URL("../server/system.js", import.meta.url), "utf8");
  const index = await readFile(new URL("../server/index.js", import.meta.url), "utf8");
  assert.match(index, /\/api\/power\/control/);
  assert.match(system, /powercfg.exe", \["\/getactivescheme"\]/);
  assert.match(system, /planResult\?\.ok !== true/);
  assert.match(system, /serializeModeControl\(\(\) => applyModeSerialized/);
});

test("mode and power operations serialize and a rejected operation does not poison the queue", async () => {
  const order = [];
  let release;
  const first = serializeModeControl(async () => {
    order.push("first");
    await new Promise((resolve) => { release = resolve; });
    throw new Error("readback failed");
  });
  const failure = assert.rejects(first, /readback failed/);
  const second = serializeModeControl(() => order.push("second"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["first"]);
  release();
  await failure;
  await second;
  assert.deepEqual(order, ["first", "second"]);
});

test("failure-watch emergency remains safety qualified despite a mode lock", () => {
  const policy = { ...stable, powerControl: { lockedMode: "competitive" },
    failureWatchlist: { autoDownshift: true } };
  const automations = { crashRecovery: true, thermalProtection: true };
  assert.equal(safeAutoTarget(policy, "competitive", automations), "balanced");
  assert.equal(sessionQualifiedTarget(false, policy, "competitive", automations, "balanced"), "balanced");
});
