import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { comfortDefaults, normalizeComfortSettings, desktopComfortPreset, comfortSettingsForAction, createComfortController } from "../server/desktop-comfort.js";
import { nextComfortChange, scheduleFor, clockMinutes, timelineWarmth } from "../public/comfort-model.js";

test("timeline warmth ramps to the saved evening strength and returns to neutral", () => {
  const schedule = { day: "08:00", evening: "20:00" };
  const at = (time) => timelineWarmth(schedule, clockMinutes(time), 500);
  assert.deepEqual(["12:00", "20:00", "20:30", "21:00", "00:00", "07:30", "08:00"].map(at),
    [0, 0, 250, 500, 500, 250, 0]);
  const shortNight = { day: "00:15", evening: "23:45" };
  assert.deepEqual([1430, 0, 10, 15].map((minute) => timelineWarmth(shortNight, minute, 85)),
    [28, 85, 28, 0]);
});

test("solar schedule uses selected zone, seasonal daylight, offsets and polar fallback", () => {
  const s = { ...comfortDefaults, enabled: true, zone: "America/Los_Angeles", scheduleMode: "solar", latitude: 34.05, longitude: -118.24, dayOffset: 0, eveningOffset: 0 };
  const summer = new Date("2026-06-21T19:00:00Z"), winter = new Date("2026-12-21T20:00:00Z");
  const june = scheduleFor(s, summer), december = scheduleFor(s, winter);
  assert.equal(june.minute, 720);
  assert.equal(december.minute, 720);
  assert.ok(clockMinutes(june.day) < 370 && clockMinutes(june.evening) > 1190);
  assert.ok(clockMinutes(december.evening) < 1030);
  assert.equal(clockMinutes(scheduleFor({ ...s, dayOffset: 30 }, summer).day), clockMinutes(june.day) + 30);
  assert.equal(scheduleFor({ ...s, latitude: 89 }, summer).fallback, true);
  assert.equal(desktopComfortPreset(s, summer), "light");
  assert.equal(desktopComfortPreset({ ...s, override: "dark" }, summer), "dark");
  for (const invalid of [{ zone: "Invalid/Zone" }, { latitude: 91 }, { eveningOffset: 121 }]) {
    assert.throws(() => comfortSettingsForAction(s, { action: "save", day: s.day, evening: s.evening, schedule: { ...s, ...invalid } }));
  }
});

const at = (h, m = 0) => new Date(2026, 10, 12, h, m);
function fixture(settings = {}) {
  let stored = { ...comfortDefaults, ...settings }, warm = { active: false, strength: null };
  const calls = [], audits = [];
  const deps = {
    now: () => at(21), read: async () => stored, write: async (value) => { stored = value; },
    capture: async () => ({ foreground: { pid: 42 }, game: { detected: false } }),
    warmth: () => warm,
    setWarmth: async (strength) => { calls.push(["warmth", strength]); warm = { active: strength > 0, strength }; },
    setTheme: async (theme) => { calls.push(["theme", theme]); }, audit: async (entry) => audits.push(entry)
  };
  return { deps, calls, audits, controller: createComfortController(deps), settings: () => stored };
}

test("Automatic rechecks the schedule after desktop detection crosses a boundary", async () => {
  for (const [before, after, theme] of [[at(6, 59), at(7), "light"], [at(19, 59), at(20), "dark"]]) {
    const f = fixture({ enabled: true, override: "dark", strength: 150 });
    let time = before;
    f.deps.now = () => time;
    f.deps.capture = async () => {
      time = after;
      return { foreground: { pid: 42 }, game: { detected: false } };
    };
    const controller = createComfortController(f.deps);
    const result = await controller.set({ action: "resume" });
    assert.equal(result.applied.theme, theme);
    assert.equal(result.applied.strength, theme === "dark" ? 150 : 0);
    assert.deepEqual(f.calls.filter(([op]) => op === "theme"), [["theme", theme]]);
  }
});

test("opt-in default and complete warmth bounds at the action boundary", () => {
  assert.equal(normalizeComfortSettings(null).enabled, false);
  assert.equal(comfortDefaults.strength, 85);
  for (const value of [0, 70, 85, 100, 150, 300, 500]) assert.equal(comfortSettingsForAction(comfortDefaults, { action: "strength", strength: value }).strength, value);
  for (const value of [-1, 501, 1.1, "85", null, NaN, Infinity]) {
    assert.throws(() => comfortSettingsForAction(comfortDefaults, { action: "strength", strength: value }));
    assert.throws(() => comfortSettingsForAction(comfortDefaults, { action: "save", day: "07:00", evening: "20:00", strength: value }));
  }
  assert.throws(() => comfortSettingsForAction(comfortDefaults, { action: "save", day: "07:00", evening: "07:00" }));
  assert.throws(() => comfortSettingsForAction(comfortDefaults, { action: "save", day: "25:00", evening: "20:00" }));
  assert.throws(() => comfortSettingsForAction(comfortDefaults, { action: "dark" }));
});

test("schedule and midnight boundaries, manual persistence, and next change", () => {
  const s = { ...comfortDefaults, enabled: true };
  for (const [hour, minute, expected] of [[6, 59, "dark"], [7, 0, "light"], [19, 59, "light"], [20, 0, "dark"], [0, 0, "dark"]]) {
    assert.equal(desktopComfortPreset(s, at(hour, minute)), expected);
  }
  assert.equal(desktopComfortPreset({ ...s, day: "20:00", evening: "07:00" }, at(0)), "light");
  assert.equal(desktopComfortPreset({ ...s, override: "light" }, at(22)), "light");
  assert.match(nextComfortChange(s, at(21)), /Day tomorrow/);
  assert.match(nextComfortChange(s, at(7)), /Evening at/);
  assert.match(nextComfortChange({ ...s, override: "dark" }, at(7)), /Paused/);
});

test("warmth and schedule saves never enable a disabled integration or touch Windows", async () => {
  const f = fixture();
  assert.equal((await f.controller.set({ action: "strength", strength: 100 })).ok, true);
  await f.controller.set({ action: "save", day: "08:00", evening: "21:00" });
  assert.equal(f.settings().enabled, false);
  assert.equal(f.settings().strength, 100);
  assert.deepEqual(f.calls, []);
});

test("Day stays neutral while an Evening strength is saved", async () => {
  const f = fixture({ enabled: true, override: "light" });
  await f.controller.tick();
  f.calls.length = 0;
  const result = await f.controller.set({ action: "strength", strength: 100 });
  assert.equal(result.applied.theme, "light");
  assert.equal(result.applied.strength, 0);
  assert.equal(result.settings.override, "light");
  assert.deepEqual(f.calls, []);
});

test("manual preset survives saves, resume uses saved schedule, Off restores ownership", async () => {
  const f = fixture({ enabled: true });
  await f.controller.set({ action: "light" });
  await f.controller.set({ action: "save", day: "06:00", evening: "19:00" });
  assert.equal(f.settings().override, "light");
  const resumed = await f.controller.set({ action: "resume" });
  assert.equal(resumed.applied.theme, "dark");
  assert.equal(resumed.applied.strength, 85);
  const off = await f.controller.set({ action: "off" });
  assert.equal(off.settings.enabled, false);
  assert.equal(off.settings.strength, 85);
  assert.equal(off.settings.day, "06:00");
  assert.equal(off.applied.theme, null);
  assert.deepEqual(f.calls.slice(-2), [["warmth", 0], ["theme", null]]);
  assert.equal((await f.controller.set({ action: "enable" })).applied.theme, "dark");
});

test("gameplay and missing desktop defer changes without claiming success", async () => {
  const f = fixture();
  f.deps.capture = async () => ({ foreground: { pid: 42 }, game: { detected: true } });
  const pending = await f.controller.set({ action: "enable" });
  assert.equal(pending.pendingReason, "gameplay");
  assert.equal(pending.applied.verifiedAt, null);
  assert.equal(pending.settings.enabled, true);
  assert.deepEqual(f.calls, []);
  await f.controller.tick({ foreground: {} });
  assert.equal((await f.controller.get()).pendingReason, "desktop-unavailable");
  await f.controller.tick({ foreground: { pid: 42 } });
  assert.equal((await f.controller.get()).applied.strength, 85);
});

test("failed tint retains verified theme but not a false verified warmth", async () => {
  const f = fixture({ enabled: true });
  f.deps.setWarmth = async () => { throw new Error("Another screen filter is active."); };
  const result = await f.controller.set({ action: "dark" });
  assert.equal(result.ok, false);
  assert.equal(result.saved, true);
  assert.equal(result.applied.theme, "dark");
  assert.equal(result.applied.strength, null);
  assert.equal(result.pendingReason, "recovery");
  assert.match(result.problem, /filter/);
  assert.equal(f.audits.at(-1).level, "warn");
});

test("one operation in flight, failures back off and no duplicate effects", async () => {
  const f = fixture();
  let release;
  f.deps.setTheme = () => new Promise((resolve) => { release = resolve; });
  const first = f.controller.set({ action: "enable" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await f.controller.set({ action: "strength", strength: 70 })).ok, false);
  assert.equal(f.settings().strength, 85);
  release();
  await first;
  f.calls.length = 0;
  await f.controller.tick();
  assert.deepEqual(f.calls, []);
  f.deps.setWarmth = async () => { f.calls.push("failed"); throw new Error("Timeout"); };
  await f.controller.set({ action: "strength", strength: 70 });
  await f.controller.tick();
  assert.equal(f.calls.length, 1);
});

test("Windows color mapping retains 0-70, strengthens 85/100, and rejects invalid input", { skip: process.platform !== "win32" || process.env.PC_CONTROL_TEST_WINDOWS_INTEGRATION !== "1" }, () => {
  const script = String.raw`$tokens=$null; $errors=$null; $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path (Get-Location) 'scripts/desktop-comfort.ps1'), [ref]$tokens, [ref]$errors); if ($errors.Count) { throw $errors[0] }; $fn=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-ComfortMatrix'}, $true); Invoke-Expression $fn.Extent.Text; $items=@(); foreach($n in @(0,70,85,100,150,300,400,500)) { $m=Get-ComfortMatrix $n; $items+=@{strength=$n; r=$m[0]; g=$m[6]; b=$m[12]; length=$m.Length} }; foreach($n in @(-1,501)) { try { Get-ComfortMatrix $n | Out-Null; throw 'accepted invalid value' } catch { if($_.Exception.Message -eq 'accepted invalid value') { throw } } }; ConvertTo-Json -Compress -InputObject $items`;
  const rows = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8", windowsHide: true }));
  for (const invalid of ["-1", "501", "1.1", "abc"]) {
    assert.throws(() => execFileSync("powershell.exe", ["-NoProfile", "-File", "scripts/desktop-comfort.ps1", "-Action", "warm", "-Strength", invalid], { stdio: "pipe", windowsHide: true }));
  }
  for (const [i, expected] of [[0, [1, 1]], [1, [.79, .58]], [2, [.67, .39]], [3, [.55, .20]], [4, [.30, .05]], [5, [.10, .01]], [6, [.05, .005]], [7, [0, 0]]]) {
    assert.equal(rows[i].length, 25);
    assert.equal(rows[i].r, 1);
    assert.ok(Math.abs(rows[i].g - expected[0]) < .001);
    assert.ok(Math.abs(rows[i].b - expected[1]) < .001);
  }
});

test("page and adapters retain recovery, accessibility and bounded work", async () => {
  const html = await fs.readFile(new URL("../public/comfort.html", import.meta.url), "utf8");
  const js = await fs.readFile(new URL("../public/comfort.js", import.meta.url), "utf8");
  const ps = await fs.readFile(new URL("../scripts/desktop-comfort.ps1", import.meta.url), "utf8");
  assert.match(html, /role="switch"/);
  assert.match(html, /id="comfort-strength"[^>]*max="100"/);
  assert.match(html, /id="comfort-amplifier"[^>]*max="400"/);
  assert.match(html, /Illustrative desktop preview/);
  assert.match(js, /pendingStrength/);
  assert.match(js, /setTimeout\(submitWarmth, 167\)/);
  assert.doesNotMatch(js, /setInterval|innerHTML|JSON.stringify\(result/);
  assert.match(ps, /Test-ComfortMatrix \$readback \$matrix/);
  assert.match(ps, /Theme restoration readback failed/);
});
