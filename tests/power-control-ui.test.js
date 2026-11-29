import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { createControlClient } from "../public/control-client.js";

test("saved response updates requested state even when follow-up monitoring fails", async () => {
  const powerControl = { lockedMode: "balanced", selectedTiers: { balanced: 3 } };
  const h = harness(fixture(), async () => ({
    ok: true, status: 200, json: async () => ({ ok: true, pending: true, powerControl })
  }));
  h.context.refresh = async () => { throw new Error("unavailable"); };
  await h.context.savePowerControl({ tier: 3, locked: true }, "balanced");
  assert.equal(h.element("lockModeControl").checked, true);
  assert.equal(h.rungs[3].attributes["aria-pressed"], "true");
  assert.match(h.messages.at(-1), /saved; Windows application pending/);
  assert.match(h.messages.at(-1), /Monitoring could not refresh/);
  const reloaded = harness({ ...fixture(), state: { modeId: "balanced", powerControl } });
  assert.equal(reloaded.element("lockModeControl").checked, true);
  assert.equal(reloaded.rungs[3].attributes["aria-pressed"], "true");
});

test("emergency actual 01 remains separate from saved requested level", () => {
  const status = fixture();
  status.v2.adaptivePower.tier = 0;
  status.v2.adaptivePower.guard = "Emergency thermal protection";
  const h = harness(status);
  const markup = h.context.renderPowerLadder(status.v2.adaptivePower, {}, "01 - Power Saver (Emergency)");
  assert.match(markup, /Windows actual 01 Saver/);
  assert.match(markup, /Requested 02 Endurance/);
  assert.match(markup, /data-power-tier="1"[^>]*aria-pressed="true"/);
  assert.match(markup, /data-power-tier="0"[^>]*aria-pressed="false"[^>]*disabled/);
});

test("telemetry cards retain containment and a vertical overflow escape path", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const card = css.match(/\.telemetry-card\s*\{([^}]+)\}/)?.[1] || "";
  assert.match(card, /min-width:\s*0/);
  assert.match(card, /overflow-x:\s*hidden/);
  assert.match(card, /overflow-y:\s*auto/);
  assert.match(card, /contain:\s*content/);
  assert.match(css, /\.control-button\.automatic-power\s*\{[^}]*white-space:\s*normal/);
});

test("POST uses active mode and existing session headers, not selected mode", async () => {
  const h = harness();
  await h.context.savePowerControl({ tier: 3 }, "balanced");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].path, "/api/power/control");
  assert.deepEqual(h.calls[0].body, { modeId: "balanced", tier: 3 });
  assert.equal(h.calls[0].options.headers["x-pc-session"], "ui-test");
  assert.equal(h.calls[0].options.credentials, "same-origin");
  assert.match(h.messages[0], /saved; Windows application pending/);
  assert.equal(h.context.state.busy, false);
});

test("automatic clears tier; lock/unlock sends only the requested change", async () => {
  const h = harness();
  await h.context.savePowerControl({ tier: null }, "balanced");
  await h.context.savePowerControl({ locked: true }, "balanced");
  await h.context.savePowerControl({ locked: false }, "balanced");
  assert.deepEqual(h.calls.map(({ body }) => body), [
    { modeId: "balanced", tier: null }, { modeId: "balanced", locked: true }, { modeId: "balanced", locked: false }
  ]);
});

test("out-of-band, fractional and stale-mode requests do not reach API", async () => {
  const h = harness();
  for (const tier of [0, 4, -1, 2.5, NaN]) await h.context.savePowerControl({ tier }, "balanced");
  await h.context.savePowerControl({ locked: true }, "performance");
  assert.equal(h.calls.length, 0);
  assert.match(h.messages.at(-1), /active mode changed/);
});

test("duplicate requests and all new controls stay disabled until completion", async () => {
  let finish;
  const h = harness(fixture(), () => new Promise(resolve => { finish = resolve; }));
  const first = h.context.savePowerControl({ tier: 3 }, "balanced");
  assert.equal(h.element("lockModeControl").disabled, true);
  assert.equal(h.element("automaticPowerControl").disabled, true);
  assert.ok(h.rungs.every(button => button.disabled));
  await h.context.savePowerControl({ locked: true }, "balanced");
  finish({ ok: true, status: 200, json: async () => ({ ok: true, pending: true }) });
  await first;
  assert.equal(h.calls.length, 1);
  assert.equal(h.rungs[0].disabled, true);
  assert.equal(h.rungs[1].disabled, false);
});

test("API refusal is friendly and uncertain delivery blocks another request", async () => {
  const denied = harness(fixture(), async () => ({
    ok: false, status: 409, json: async () => ({ ok: false, message: "The mode changed. Refresh first." })
  }));
  await denied.context.savePowerControl({ tier: 2 }, "balanced");
  assert.match(denied.messages.at(-1), /Power control failed: The mode changed/);
  const unknown = harness(fixture(), async () => { throw new Error("offline"); });
  await unknown.context.savePowerControl({ tier: 2 }, "balanced");
  await unknown.context.savePowerControl({ tier: 3 }, "balanced");
  assert.equal(unknown.calls.length, 1);
  assert.equal(unknown.element("lockModeControl").disabled, true);
  assert.match(unknown.messages.at(-1), /Connection interrupted/);
});

test("tier zero is selectable when in band and unknown actual is not fabricated", async () => {
  const status = fixture();
  status.v2.adaptivePower = { floor: 0, ceiling: 2, tier: null };
  status.state.powerControl.selectedTiers.balanced = 0;
  const h = harness(status);
  await h.context.savePowerControl({ tier: 0 }, "balanced");
  assert.equal(h.calls[0].body.tier, 0);
  const markup = h.context.renderPowerLadder(status.v2.adaptivePower);
  assert.match(markup, /Windows actual Unknown/);
  assert.match(markup, /target No target/);
  assert.match(markup, /Requested 01 Saver/);
  assert.doesNotMatch(markup, /pl-rung[^"]* actual/);
});

test("missing, mismatched, disconnected and superseded status disables controls", () => {
  for (const modify of [
    h => { delete h.context.state.status.state.powerControl; },
    h => { h.context.state.status.v2.adaptivePower.modeId = "performance"; },
    h => { h.context.state.connectionFailed = true; },
    h => { h.context.superseded = true; },
    h => { h.context.state.status.v2.adaptivePower.floor = null; }
  ]) {
    const h = harness(); modify(h); h.context.renderPowerControls();
    assert.equal(h.element("lockModeControl").disabled, true);
    assert.ok(h.rungs.every(button => button.disabled));
  }
  assert.match(html, /id="lockModeControl" type="checkbox" disabled aria-describedby="powerControlHint"/);
});

const source = [
  "app.js",
  "app-state.js",
  "app-dom.js",
  "app-session.js",
  "app-shell.js",
  "app-status.js",
  "app-controls.js",
  "app-why.js"
].map((name) => readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8")).join("\n");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
function functionSource(name) {
  const start = source.search(new RegExp(`(?:export )?(?:async )?function ${name}\\(`));
  assert.notEqual(start, -1);
  return source
    .slice(start, source.indexOf("\n}", start) + 2)
    .replace(/^export\s+/m, "");
}
function fixture() {
  return {
    state: { modeId: "balanced", powerControl: { lockedMode: null, selectedTiers: { balanced: 1 } } },
    v2: { adaptivePower: { modeId: "balanced", floor: 1, ceiling: 3, tier: 2, automaticFloor: 2 } }
  };
}
function harness(status = fixture(), respond) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      dataset: {}, attributes: {}, disabled: false, checked: false, textContent: "",
      setAttribute(key, value) { this.attributes[key] = value; }
    });
    return elements.get(id);
  };
  const rungs = Array.from({ length: 5 }, (_, tier) => {
    const button = element("tier" + tier);
    button.dataset = { powerTier: String(tier), modeId: status.state.modeId };
    return button;
  });
  const calls = [], messages = [];
  const context = vm.createContext({
    state: { status, busy: false, selectedModeId: "overdrive", connectionFailed: false, powerControlUncertain: false },
    superseded: false, $: element, document: { querySelectorAll: () => rungs },
    showToast: (message) => messages.push(message),
    refresh: async () => {},
    api: createControlClient({ session: () => "ui-test", fetcher: async (path, options) => {
      calls.push({ path, options, body: JSON.parse(options.body) });
      if (respond) return respond(path, options);
      return { ok: true, status: 200, json: async () => ({
        ok: true, pending: true, powerControl: status.state.powerControl
      }) };
    } })
  });
  const helpers = ["powerTierFromPlanName", "powerShort", "escapeHtml", "doAction"].map(functionSource).join("\n");
  const powerCode = source
    .slice(source.indexOf("const POWER_TIER_SHORT"), source.indexOf("function autonomyTone"))
    .replace(/^export\s+/gm, "");
  vm.runInContext(helpers + "\n" + powerCode + `
    function setBusy(value) { state.busy = value; renderPowerControls(); }
    function render() { renderPowerControls(); }
  `, context);
  context.renderPowerControls();
  return { context, calls, messages, element, rungs };
}

test("ladder uses native buttons, saved selection and strict mode band", () => {
  const h = harness(), c = h.context;
  const markup = c.renderPowerLadder(c.state.status.v2.adaptivePower, {}, "03 - Balanced Mode");
  assert.equal((markup.match(/<button /g) || []).length, 5);
  assert.match(markup, /data-power-tier="1"[^>]*aria-pressed="true"/);
  assert.match(markup, /data-power-tier="0"[^>]*disabled/);
  assert.match(markup, /data-power-tier="4"[^>]*disabled/);
  assert.match(markup, /Windows actual 03 Balanced/);
  assert.match(markup, /Requested 02 Endurance; saved preference, not Windows readback/);
  assert.match(markup, /automatic floor 3/);
  assert.equal(h.rungs[1].disabled, false);
  assert.equal(h.rungs[0].disabled, true);
});

test("lock rehydrates, follows server mode changes and explains emergency override", () => {
  const status = fixture();
  status.state.powerControl.lockedMode = "performance";
  const h = harness(status);
  assert.equal(h.element("lockModeControl").checked, true);
  assert.match(h.element("powerControlHint").textContent, /locked to performance until unlocked/);
  assert.match(h.element("powerControlHint").textContent, /Applying a different mode moves the lock/);
  assert.match(h.element("powerControlHint").textContent, /Emergency protection can temporarily override/);
  status.state.modeId = "performance";
  status.v2.adaptivePower.modeId = "performance";
  h.context.renderPowerControls();
  assert.equal(h.element("lockModeControl").dataset.modeId, "performance");
});

