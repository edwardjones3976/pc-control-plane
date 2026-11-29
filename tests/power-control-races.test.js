import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import { editPowerControl, normalizePowerControl } from "../server/power-adaptive.js";

const source = [
  "system.js",
  "system-mode.js",
  "system-automations.js",
  "system-io.js",
  "system-telemetry.js",
  "system-lab.js"
].map((name) => readFileSync(new URL(`../server/${name}`, import.meta.url), "utf8")).join("\n");
function extract(name) {
  const match = new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, "m").exec(source);
  assert.ok(match, `Missing production function ${name}`);
  const end = source.indexOf("\n}", match.index);
  assert.ok(end > match.index);
  return source.slice(match.index, end + 2).replace(/^export /, "");
}
const names = [
  "serializeModeControl", "setPowerControl", "setAutomationSetting", "setAutomationSettingSerialized",
  "setLearningInfluence", "setLearningInfluenceSerialized", "setAutonomy", "setAutonomySerialized",
  "applyPlannedActions", "applyPlannedActionsSerialized", "applyMode", "applyModeSerialized",
  "panicRestore", "panicRestoreSerialized", "startPriorityAppSession", "startPriorityAppSessionSerialized",
  "sessionQualifiedTarget", "isSafetyAutoTarget"
];
const settings = [
  ["learning", c => c.setLearningInfluence(false)],
  ["automation", c => c.setAutomationSetting("cooldownSeconds", 60)],
  ["autonomy", c => c.setAutonomy("auto-safe")]
];
const plain = value => JSON.parse(JSON.stringify(value));
const immediate = () => new Promise(resolve => setImmediate(resolve));

test("only leaving unselected Conservative bypasses the band-first hold", async () => {
  const h = harness();
  let calls = 0;
  h.context.getLastResolvedPlan = () => ({ modeId: "conservative", tier: 0, floor: 0, ceiling: 2 });
  h.context.preferBandBeforeModeSwitch = () => { calls += 1; return { switchMode: false, reason: "test hold" }; };
  const start = source.indexOf("        const leavingEmergencyMode =");
  const end = source.indexOf("        if (target && !isSafetyAutoTarget", start);
  assert.ok(start >= 0 && end > start, "locate the real observer band-first filter");
  vm.runInContext(`async function observerBandFilter(target, policy, state) {
    ${source.slice(start, end)}
    return target;
  }`, h.context);
  const policy = { ...stable, priority: { posture: "desktop" } };
  for (const lockedMode of [null, "agentic", "overdrive"]) {
    const state = { modeId: "conservative", powerControl: { lockedMode }, automations };
    assert.equal(await h.context.observerBandFilter("balanced", policy, state), "balanced");
  }
  assert.equal(calls, 0);
  const selected = { modeId: "conservative", powerControl: { lockedMode: "conservative" }, automations };
  assert.equal(await h.context.observerBandFilter("balanced", policy, selected), null);
  assert.equal(calls, 1);
  const ordinary = { modeId: "balanced", powerControl: { lockedMode: null }, automations };
  assert.equal(await h.context.observerBandFilter("agentic", policy, ordinary), null);
  assert.equal(calls, 2);
});
const stable = { health: { state: "Stable" }, thermalState: { severity: "ok", recommendedAction: "none" } };
const automations = { thermalProtection: true, crashRecovery: true, failureRemediation: true };

function harness({ lockedMode = "balanced", modeId = "balanced", failPowerAt = 0, holdRead = false } = {}) {
  let saved = { modeId, powerControl: { lockedMode, selectedTiers: {} }, automations: {} };
  let reads = 0, powerCalls = 0, release;
  const writes = [], effects = [], ledger = [];
  const actions = [{ id: "mode", type: "state.setMode" }, { id: "power", type: "power.setPlan", desired: "Agentic plan" }];
  const plan = { correlationId: "memory-only", targetMode: { id: "agentic", label: "Agentic" }, refusalReasons: [] };
  const modes = ["balanced", "agentic", "competitive", "conservative", "overdrive"]
    .map(id => ({ id, label: id, powerPlanName: id + " plan" }));
  const context = vm.createContext({
    editPowerControl, normalizePowerControl, modes, defaultAutomations: automations,
    automationValidators: { cooldownSeconds: value => Number.isFinite(value) }, fullTimeAutomationLocks: {},
    __resetAdaptiveState: () => {}, observerState: {},
    readState: async () => {
      reads += 1;
      const snapshot = structuredClone(saved);
      if (holdRead && reads === 1) await new Promise(resolve => { release = resolve; });
      return snapshot;
    },
    writeState: async next => {
      saved = plain(next); writes.push(structuredClone(saved)); effects.push("state:" + saved.modeId);
      return saved;
    },
    appendAudit: async () => {}, appendLedgerEvent: async event => { ledger.push(plain(event)); },
    captureTelemetry: async () => ({}), createSnapshot: async () => ({ filePath: "memory-only" }),
    holdManualTransition: () => {}, createCorrelationId: label => label + "-memory",
    evaluateOverdriveLock: async () => ({ blocked: false }),
    getMode: id => modes.find(mode => mode.id === id),
    learningStore: { summary: async () => ({}) }, stateWithLearningInfluence: state => state,
    effectiveLearningForDecisions: () => ({}), evaluatePolicy: () => stable,
    resolveAdaptivePlanStateless: ({ modeId }) => ({ plan: modeId + " plan" }),
    setPowerPlanByName: async name => {
      effects.push("power:" + name);
      const ok = ++powerCalls !== failPowerAt;
      return { ok, message: ok ? "Mock readback confirmed" : "Mock readback failed" };
    },
    readPlan: async () => plan, planAgeMs: () => 0, PLAN_APPLY_MAX_AGE_MS: 1000,
    detectDrift: () => [], executableActions: () => actions.slice(),
    applyPriorityAppConfig: async () => ({ ok: true }), restoreSessionApps: async () => ({ ok: true }),
    discoverPriorityAppInstallations: async () => ({ candidates: [] }),
    startPriorityAppSessionRecord: async () => { effects.push("session"); return { id: "memory-session" }; }
  });
  // Execute the current production functions, replacing only I/O and unrelated collaborators.
  vm.runInContext("let modeControlQueue = Promise.resolve();\n" + names.map(extract).join("\n"), context);
  return { context, writes, effects, ledger, state: () => structuredClone(saved),
    reads: () => reads, release: () => release(), powerCalls: () => powerCalls };
}

for (const [label, setting] of settings) {
  for (const powerFirst of [false, true]) {
    test(`${label}: queued settings preserve power control (power first: ${powerFirst})`, { timeout: 2000 }, async () => {
      const h = harness({ lockedMode: null, holdRead: true });
      const power = () => h.context.setPowerControl({ modeId: "balanced", locked: true, tier: 3 });
      const first = powerFirst ? power() : setting(h.context);
      await immediate();
      assert.equal(h.reads(), 1);
      const second = powerFirst ? setting(h.context) : power();
      await immediate();
      const readsBeforeRelease = h.reads();
      h.release();
      await Promise.all([first, second]);
      assert.equal(readsBeforeRelease, 1, "second mutation must not read before the first finishes");
      assert.deepEqual(h.state().powerControl, { lockedMode: "balanced", selectedTiers: { balanced: 3 } });
      assert.equal(h.state().modeId, "balanced");
    });
  }
}

test("signed-out Conservative recovery restores a non-Overdrive lock or Balanced", () => {
  const c = harness().context;
  for (const [lockedMode, expected] of [[null, "balanced"], ["agentic", "agentic"], ["overdrive", "balanced"]]) {
    const policy = { ...stable, powerControl: { lockedMode } };
    assert.equal(c.sessionQualifiedTarget(false, policy, "conservative", automations, "competitive"), expected);
  }
  const locked = { ...stable, powerControl: { lockedMode: "conservative" } };
  assert.equal(c.sessionQualifiedTarget(false, locked, "conservative", automations, "competitive"), null);
  assert.equal(c.sessionQualifiedTarget(false, stable, "balanced", automations, "competitive"), null);
});

test("signed-out recovery does not bypass active emergency guards", () => {
  const c = harness().context;
  for (const emergency of [
    { thermalState: { severity: "critical" } },
    { thermalState: { severity: "hot", recommendedAction: "conservative-cooldown" } },
    { health: { state: "Strained" } },
    { failureWatchlist: { autoDownshift: true } }
  ]) {
    assert.equal(c.sessionQualifiedTarget(false, { ...stable, ...emergency }, "conservative", automations, "agentic"), null);
  }
  const critical = { ...stable, thermalState: { severity: "critical" } };
  assert.equal(c.sessionQualifiedTarget(false, critical, "competitive", automations, "conservative"), "conservative");
});

test("planned apply commits mode last and transfers lock only after verified readback", { timeout: 2000 }, async () => {
  const h = harness();
  const result = await h.context.applyPlannedActions("memory-only");
  assert.equal(result.ok, true);
  assert.equal(h.state().modeId, "agentic");
  assert.equal(h.state().powerControl.lockedMode, "agentic");
  assert.equal(h.state().lastPlanCorrelationId, "memory-only");
  assert.deepEqual(h.effects.slice(0, 3), ["power:Agentic plan", "power:agentic plan", "state:agentic"]);
});

for (const failPowerAt of [1, 2]) {
  test(`planned apply failure at readback ${failPowerAt} preserves prior mode and lock`, { timeout: 2000 }, async () => {
    const h = harness({ failPowerAt });
    const result = await h.context.applyPlannedActions("memory-only");
    assert.equal(result.ok, false);
    assert.equal(h.state().modeId, "balanced");
    assert.equal(h.state().powerControl.lockedMode, "balanced");
    assert.equal(h.state().lastPlanCorrelationId, undefined);
    assert.equal(h.writes.length, 0);
    assert.equal(h.ledger.some(event => event.action === "plan.apply" && event.status === "completed"), false);
    assert.equal(h.powerCalls(), failPowerAt);
  });
}

for (const failPowerAt of [0, 1]) {
  test(`session start respects verified mode/lock (readback fails: ${Boolean(failPowerAt)})`, { timeout: 2000 }, async () => {
    const h = harness({ failPowerAt });
    const result = await h.context.startPriorityAppSession(false);
    assert.equal(result.ok, !failPowerAt);
    assert.equal(h.state().modeId, failPowerAt ? "balanced" : "competitive");
    assert.equal(h.state().powerControl.lockedMode, failPowerAt ? "balanced" : "competitive");
    assert.equal(h.effects.includes("session"), !failPowerAt);
  });
}

test("signed-out Overdrive-lock recovery survives observer and final apply guards", { timeout: 2000 }, async () => {
  const h = harness({ modeId: "conservative", lockedMode: "overdrive" });
  const policy = { ...stable, powerControl: h.state().powerControl };
  const start = source.indexOf("        if (target && !isSafetyAutoTarget");
  const end = source.indexOf("        const hold = manualTransitionHold();", start);
  assert.ok(start >= 0 && end > start, "locate the real observer lock filter");
  vm.runInContext(`function observerLockFilter(target, policy, state) {
    ${source.slice(start, end)}
    return target;
  }`, h.context);
  const selected = h.context.sessionQualifiedTarget(false, policy, "conservative", automations, null);
  const filtered = h.context.observerLockFilter(selected, policy, { ...h.state(), automations });
  assert.equal(filtered, "balanced");
  const result = await h.context.applyMode(filtered, false, { source: "observer" });
  assert.equal(result.ok, true);
  assert.equal(h.state().modeId, "balanced");
  assert.equal(h.state().powerControl.lockedMode, "overdrive", "emergency recovery preserves user-only lock");
  const reentry = await h.context.applyMode("overdrive", false, { source: "observer" });
  assert.equal(reentry.ok, false, "never automatically re-enter Overdrive");
});

test("panic failure preserves mode/lock and must not persist a success claim", { timeout: 2000 }, async () => {
  const h = harness({ modeId: "competitive", lockedMode: "competitive", failPowerAt: 1 });
  const result = await h.context.panicRestore(false);
  assert.equal(result.ok, false);
  assert.equal(h.state().modeId, "competitive");
  assert.equal(h.state().powerControl.lockedMode, "competitive");
  assert.equal(h.state().automations.mlExecution, false);
  assert.doesNotMatch(h.state().lastAction, /returned.*to Balanced/i);
});

test("panic confirmed readback transfers an existing lock to Balanced", { timeout: 2000 }, async () => {
  const h = harness({ modeId: "competitive", lockedMode: "competitive" });
  assert.equal((await h.context.panicRestore(false)).ok, true);
  assert.equal(h.state().modeId, "balanced");
  assert.equal(h.state().powerControl.lockedMode, "balanced");
});

test("settings read fails closed except for a genuinely absent file", async () => {
  for (const value of ["{broken", "null", "[]", '"text"', 42]) {
    const c = vm.createContext({
      statePath: "memory-state", fs: { readFile: async () => String(value) },
      normalizeRuntimeState: value => value
    });
    vm.runInContext(extract("readState"), c);
    await assert.rejects(c.readState(), /settings could not be read/);
  }
  for (const code of ["ENOENT", "EACCES", "EIO"]) {
    const c = vm.createContext({
      statePath: "memory-state",
      fs: { readFile: async () => { throw Object.assign(new Error(code), { code }); } },
      normalizeRuntimeState: value => ({ defaulted: true, ...value })
    });
    vm.runInContext(extract("readState"), c);
    if (code === "ENOENT") assert.equal((await c.readState()).defaulted, true);
    else await assert.rejects(c.readState(), error => error.cause?.code === code);
  }
  const saved = { modeId: "agentic", powerControl: { lockedMode: "agentic", selectedTiers: { agentic: 3 } } };
  const c = vm.createContext({
    statePath: "memory-state", fs: { readFile: async () => JSON.stringify(saved) },
    normalizeRuntimeState: value => value
  });
  vm.runInContext(extract("readState"), c);
  assert.deepEqual(plain(await c.readState()), saved);
});

function storageHarness(failAt) {
  const files = new Map([["memory-state", JSON.stringify({ modeId: "balanced" })]]);
  const events = [], observed = [];
  let sequence = 0;
  const fs = {
    open: async (name, flags) => {
      events.push(["open", name, flags]); files.set(name, "");
      return {
        writeFile: async text => { events.push(["write"]); files.set(name, text); observed.push(files.get("memory-state")); },
        sync: async () => { events.push(["sync"]); if (failAt === "sync") throw new Error("sync failed"); },
        close: async () => { events.push(["close"]); }
      };
    },
    rename: async (from, to) => {
      events.push(["rename"]);
      if (failAt === "rename") throw new Error("rename failed");
      files.set(to, files.get(from)); files.delete(from);
    },
    unlink: async name => {
      events.push(["unlink"]);
      if (!files.delete(name)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    }
  };
  const c = vm.createContext({
    fs, statePath: "memory-state", randomUUID: () => "unique-" + ++sequence,
    normalizeRuntimeState: value => value, ensureDataDir: async () => {}
  });
  vm.runInContext(extract("writeState"), c);
  return { c, files, events, observed };
}

test("settings writes flush and close unique temp files before publishing", async () => {
  const h = storageHarness();
  const old = h.files.get("memory-state");
  await h.c.writeState({ modeId: "agentic", powerControl: { lockedMode: "agentic" } });
  assert.equal(h.observed[0], old, "destination must remain intact before rename");
  assert.deepEqual(h.events.map(event => event[0]), ["open", "write", "sync", "close", "rename", "unlink"]);
  assert.equal(h.events[0][2], "wx");
  assert.equal(JSON.parse(h.files.get("memory-state")).powerControl.lockedMode, "agentic");
  await h.c.writeState({ modeId: "competitive" });
  const names = h.events.filter(event => event[0] === "open").map(event => event[1]);
  assert.equal(new Set(names).size, 2);
  assert.deepEqual([...h.files.keys()], ["memory-state"]);
});

for (const failure of ["sync", "rename"]) {
  test(`settings ${failure} failure leaves old preferences intact and removes temp`, async () => {
    const h = storageHarness(failure);
    const old = h.files.get("memory-state");
    await assert.rejects(h.c.writeState({ modeId: "agentic" }), new RegExp(failure + " failed"));
    assert.equal(h.files.get("memory-state"), old);
    assert.deepEqual([...h.files.keys()], ["memory-state"]);
    assert.ok(h.events.some(event => event[0] === "close"));
    if (failure === "sync") assert.equal(h.events.some(event => event[0] === "rename"), false);
  });
}
