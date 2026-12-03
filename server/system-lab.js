import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { appRoot, dataDir, scripts } from "./config.js";
import { createComfortController } from "./desktop-comfort.js";
import { gameLibrarySnapshot } from "./game-library.js";
import { applyIrqShepherd, readFocusSteals, revertIrqShepherd, applyEcoCage, auditIrqShepherd } from "./competitive-tuning.js";
import { captureFrameStats } from "./presentmon.js";
import { runPowerShell, runPowerShellScript, readJson, writeJson } from "./system-io.js";

let captureTelemetry = async () => ({});
let appendAudit = async () => null;
let runNetworkDiagnosis = async () => null;
let captureGpu3dByPid = async () => null;
let rawForegroundIdentity = () => null;
let getLastConfirmedGame = () => null;
let parseJsonOutput = (output, fallback) => {
  try {
    return JSON.parse(output);
  } catch {
    return fallback;
  }
};

export function wireLabRuntime(deps = {}) {
  if (deps.captureTelemetry) captureTelemetry = deps.captureTelemetry;
  if (deps.appendAudit) appendAudit = deps.appendAudit;
  if (deps.runNetworkDiagnosis) runNetworkDiagnosis = deps.runNetworkDiagnosis;
  if (deps.captureGpu3dByPid) captureGpu3dByPid = deps.captureGpu3dByPid;
  if (deps.rawForegroundIdentity) rawForegroundIdentity = deps.rawForegroundIdentity;
  if (deps.getLastConfirmedGame) getLastConfirmedGame = deps.getLastConfirmedGame;
  if (deps.parseJsonOutput) parseJsonOutput = deps.parseJsonOutput;
}

export async function labIrqAudit() {
  return auditIrqShepherd();
}

const labConsoleGuard = `
$ErrorActionPreference = 'Stop'
Add-Type 'using System.Runtime.InteropServices; public static class LabConsole { [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId(); }'
$session = (Get-Process -Id $PID).SessionId
if ($session -eq 0 -or $session -ne [LabConsole]::WTSGetActiveConsoleSessionId()) {
  throw 'Use Performance Lab from the local Windows desktop.'
}
`;
const labAdapters = `
function Get-LabAdapter {
  Get-NetAdapter -Physical | Where-Object {
    $_.HardwareInterface -and ($_.MediaType -in @('802.3', 'Native 802.11') -or $_.NdisPhysicalMedium -in @(9, 14))
  }
}
`;
let adapterRestartPending = false;
let adapterReadbackRequired = null;

export async function labNetworkAdapters() {
  if (adapterRestartPending) return { ok: false, message: "An adapter restart is in progress." };
  const result = await runPowerShell(labConsoleGuard + labAdapters + `
ConvertTo-Json -Compress -InputObject @(Get-LabAdapter | ForEach-Object {
  @{ id = [string]$_.InterfaceGuid; name = $_.Name; status = [string]$_.Status }
})
`);
  if (!result.ok) return { ok: false, message: "Adapter list unavailable. Use the local Windows desktop." };
  const adapters = JSON.parse(result.stdout);
  if (adapters.some((adapter) => adapter.id.replace(/[{}]/g, "").toLowerCase() === adapterReadbackRequired
      && ["Up", "Disconnected"].includes(adapter.status))) adapterReadbackRequired = null;
  return { ok: true, adapters };
}

export async function labRestartAdapter(body, deps = {
  run: runPowerShell, capture: captureTelemetry, audit: appendAudit, diagnose: runNetworkDiagnosis
}) {
  const id = typeof body?.id === "string" ? body.id.replace(/^\{|\}$/g, "") : "";
  if (body?.confirmed !== true || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
    return { ok: false, message: "Select an adapter and confirm the disconnect." };
  }
  if (adapterRestartPending || adapterReadbackRequired) {
    return { ok: false, message: "Wait for the current action or refresh adapter status before retrying." };
  }
  adapterRestartPending = true;
  try {
    const telemetry = await deps.capture({ force: true, skipNetwork: true });
    if (!telemetry?.foreground?.pid || telemetry?.game?.detected) {
      return { ok: false, message: "End gameplay and verify the foreground session before restarting an adapter." };
    }
    await deps.audit({ level: "info", action: "lab.adapter-restart", message: "Local adapter restart requested.", details: { id } });
    adapterReadbackRequired = id.toLowerCase();
    const result = await deps.run(labConsoleGuard + labAdapters + `
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Output 'ADMIN_REQUIRED'; exit 1
}
$adapter = @(Get-LabAdapter | Where-Object { [guid]$_.InterfaceGuid -eq [guid]'${id}' })
if ($adapter.Count -ne 1 -or $adapter[0].Status -eq 'Disabled') {
  Write-Output 'ADAPTER_UNAVAILABLE'; exit 1
}
Restart-NetAdapter -InputObject $adapter[0] -Confirm:$false
Write-Output 'RESTARTED'
for ($i = 0; $i -lt 10; $i++) {
  $current = Get-LabAdapter | Where-Object { [guid]$_.InterfaceGuid -eq [guid]'${id}' }
  if ($current.Status -eq 'Up') { Write-Output 'LINK_UP'; break }
  Start-Sleep -Seconds 1
}
`, { timeoutMs: 30000 });
    const lines = result.stdout.split(/\r?\n/);
    const restarted = lines.includes("RESTARTED");
    const linkUp = lines.includes("LINK_UP");
    const refused = lines.includes("ADMIN_REQUIRED") || lines.includes("ADAPTER_UNAVAILABLE");
    if (result.ok || refused) adapterReadbackRequired = null;
    const diagnosis = restarted ? await deps.diagnose({ dryRun: true }).catch(() => null) : null;
    const message = lines.includes("ADMIN_REQUIRED") ? "Start PC Control Plane as administrator to restart an adapter."
      : lines.includes("ADAPTER_UNAVAILABLE") ? "The selected adapter is no longer available for restart."
      : !restarted ? "Restart not verified. Refresh adapter status before trying again."
      : linkUp ? "Adapter restarted and link restored. " + (diagnosis?.message || "Internet recovery unverified.")
      : "Adapter restarted; connection recovery unverified. " + (diagnosis?.message || "");
    await deps.audit({ level: restarted && linkUp ? "action" : "warn", action: "lab.adapter-restart", message, details: { id, restarted, linkUp } });
    return { ok: restarted, restarted, linkUp, message };
  } finally {
    adapterRestartPending = false;
  }
}

const comfortScript = path.join(appRoot, "scripts", "desktop-comfort.ps1");
const comfortPath = path.join(dataDir, "desktop-comfort.json");
let comfortWarm = null;

async function requireComfortAdapter() {
  try {
    await fs.access(comfortScript);
  } catch {
    const error = new Error("Desktop Comfort's display adapter is not included in this source preview.");
    error.code = "adapter-withheld";
    throw error;
  }
}

async function stopComfortWarmth() {
  const state = comfortWarm;
  if (!state) return;
  if (!state.child.stdin.writableEnded) state.child.stdin.end("stop\n");
  let timer;
  try {
    await Promise.race([state.closed, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Warmth is still releasing. Wait before trying again.")), 6000);
    })]);
    if (!state.released) throw new Error("Windows could not confirm warmth restoration. Check other screen filters.");
  } finally { clearTimeout(timer); }
}

function requestComfortWarmth(state, strength, initial = false) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      state.child.stdin.end("stop\n");
      state.finish("Warmth timed out. Waiting for the previous colors to be restored.");
    }, 15000);
    state.requested = strength;
    state.finish = (warning) => {
      clearTimeout(timer);
      state.finish = () => {};
      resolve(warning);
    };
    if (!initial) state.child.stdin.write("strength:" + strength + "\n");
  });
}

async function setComfortWarmth(strength) {
  if (!strength) return stopComfortWarmth();
  await requireComfortAdapter();
  if (comfortWarm) {
    if (!comfortWarm.active || comfortWarm.child.stdin.writableEnded) {
      throw new Error("The warmth helper is recovering. Wait before trying again.");
    }
    if (comfortWarm.strength === strength) return;
    const warning = await requestComfortWarmth(comfortWarm, strength);
    if (warning) throw new Error(warning);
    return;
  }
  const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", comfortScript,
    "-Action", "warm", "-Strength", String(strength), "-OwnerPid", String(process.pid)], { windowsHide: true });
  const state = { child, active: false, strength: null, released: false, finish: () => {} };
  comfortWarm = state;
  child.stdin.on("error", () => state.finish("The warmth helper disconnected. Please try again."));
  child.stderr.resume();
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
    const lines = output.split(/\r?\n/);
    output = lines.pop();
    for (const line of lines) {
      const match = /^WARM_ACTIVE:(\d+)$/.exec(line);
      if (match) {
        state.active = true;
        state.strength = Number(match[1]);
        if (state.strength === state.requested) state.finish(null);
      } else if (["WARM_RESTORED", "WARM_RELEASED"].includes(line)) {
        state.released = true;
        state.active = false;
      } else if (line === "COLOR_CONFLICT") {
        state.active = false;
        state.finish("Another screen filter is active. Pause it before using warmth.");
      }
    }
  });
  state.closed = new Promise((resolve) => {
    child.once("error", () => state.finish("The Windows warmth helper could not start."));
    child.once("close", (code) => {
      state.active = false;
      state.finish("Windows did not confirm warmth. Check the desktop session and other screen filters.");
      if (comfortWarm === state) comfortWarm = null;
      resolve(code);
    });
  });
  const warning = await requestComfortWarmth(state, strength, true);
  if (warning) throw new Error(warning);
}

const comfortController = createComfortController({
  read: () => readJson(comfortPath, null),
  write: async (settings) => {
    await writeJson(comfortPath + ".tmp", settings);
    await fs.rename(comfortPath + ".tmp", comfortPath);
  },
  capture: () => captureTelemetry({ maxAgeMs: 3000, skipNetwork: true }),
  warmth: () => ({ active: Boolean(comfortWarm?.active), strength: comfortWarm?.strength ?? null }),
  setWarmth: setComfortWarmth,
  setTheme: async (theme) => {
    await requireComfortAdapter();
    const result = await runPowerShellScript(comfortScript, ["-Action", theme || "restore"], { timeoutMs: 12000 });
    if (!result.ok || !["THEME_APPLIED", "THEME_RESTORED"].includes(result.stdout?.trim())) {
      throw new Error(result.stdout?.trim() === "THEME_CONFLICT"
        ? "Exit Auto Dark Mode before changing the theme. Only one app should manage appearance."
        : "Windows did not confirm the theme change. Open PC Control Plane as the signed-in desktop user.");
    }
  },
  audit: appendAudit
});
export const getDesktopComfort = () => comfortController.get();
export const setDesktopComfort = (body) => comfortController.set(body);
const tickDesktopComfort = (telemetry) => comfortController.tick(telemetry);

export async function labIrqApply() {
  const telemetry = await captureTelemetry({ maxAgeMs: 15000 });
  if (telemetry?.game?.detected) {
    return { ok: false, error: `${telemetry.game.confirmed?.title || "A game"} is running — applying restarts the NIC and would drop you mid-session. Try again after the session.` };
  }
  const result = await applyIrqShepherd();
  await appendAudit({
    level: result.ok ? "action" : "warn",
    action: "lab.irq-shepherd",
    message: result.ok
      ? `Interrupt shepherding applied: ${result.adapterName} interrupts steered to cores ${result.steeredToCores.join("+")} (${result.maskHex}); adapter ${result.adapterStatus}, internet ${result.internetOk ? "verified" : "NOT verified"}. Owner-authorized 2026-08-13.`
      : `Interrupt shepherding apply refused/failed: ${result.error}`,
    details: result
  });
  return result;
}

export async function labIrqRevert() {
  const telemetry = await captureTelemetry({ maxAgeMs: 15000 });
  if (telemetry?.game?.detected) {
    return { ok: false, error: "A game is running — reverting restarts the NIC. Try again after the session." };
  }
  const result = await revertIrqShepherd();
  await appendAudit({
    level: result.ok ? "action" : "warn",
    action: "lab.irq-shepherd",
    message: result.ok ? `Interrupt shepherding reverted on ${result.adapterName}; prior affinity restored.` : `Revert failed: ${result.error}`,
    details: result
  });
  return result;
}

export async function labFrameCheck({ seconds = 6 } = {}) {
  const telemetry = await captureTelemetry({ maxAgeMs: 15000 });
  const target = telemetry?.game?.confirmed?.name
    || telemetry?.foreground?.name
    || telemetry?.priorityApp?.process?.name
    || null;
  if (!target) return { ok: false, error: "No foreground workload to measure." };
  // `target` above is the
  // DISPLAY name (sanitized for shipping-build titles) and is what the response
  // returns/shows. PresentMon needs the actual executable name to find the process —
  // passing it the sanitized "Foreground workload" placeholder guaranteed capture
  // failure for every Unreal Engine title. Use the real name from the raw-identity
  // side channel for the capture call only; falls back to `target` if unavailable
  // (e.g. a library-matched game.confirmed.name, which is already real).
  const captureTarget = telemetry?.game?.confirmed?.name || rawForegroundIdentity()?.name || target;
  const stats = await captureFrameStats({ processName: captureTarget, seconds: Math.max(3, Math.min(15, Number(seconds) || 6)) });
  return {
    ok: stats.available !== false,
    target,
    stats,
    delivery: stats.delivery || null,
    note: stats.available === false
      ? (stats.reason || "capture unavailable")
      : (stats.delivery?.flipAdvice || "No delivery details in this capture (older PresentMon builds omit PresentMode).")
  };
}

export async function labGpuThieves() {
  const byPid = await captureGpu3dByPid({ timeoutMs: 12000 });
  if (!byPid) return { ok: false, error: "Per-process GPU counters unavailable." };
  const telemetry = await captureTelemetry({ maxAgeMs: 30000 });
  const processes = Array.isArray(telemetry?.processes) ? telemetry.processes : [];
  const gameName = telemetry?.game?.confirmed?.name || null;
  // A shipping-build game
  // with no library match has its process-list name sanitized to the generic display
  // label, so name-matching alone silently failed to recognize it as "the game" and it
  // fell into the thieves list instead. pid is untouched by sanitization, so match on
  // pid too (still shown with the sanitized name — this only fixes classification, not
  // display).
  const gamePid = rawForegroundIdentity()?.pid ?? null;
  const rows = Object.entries(byPid)
    .map(([pid, pct]) => {
      const proc = processes.find((p) => Number(p.pid) === Number(pid));
      return { pid: Number(pid), name: proc?.name || null, path: proc?.path || null, gpu3dPct: pct };
    })
    .filter((row) => row.gpu3dPct >= 1)
    .sort((a, b) => b.gpu3dPct - a.gpu3dPct);
  const game = rows.find((row) =>
    (gameName && row.name && row.name.toLowerCase() === gameName.toLowerCase())
    || (gamePid !== null && row.pid === Number(gamePid))
  ) || null;
  const thieves = rows.filter((row) => row !== game);
  return { ok: true, game, thieves, sampledAt: new Date().toISOString() };
}

export async function labInterruptions({ limit = 50 } = {}) {
  const steals = await readFocusSteals(limit);
  const telemetry = await captureTelemetry({ maxAgeMs: 30000 });
  const gameName = telemetry?.game?.confirmed?.name || getLastConfirmedGame()?.name || null;
  return {
    ok: true,
    gameName,
    steals: steals.map((entry) => ({
      ...entry,
      isGame: Boolean(gameName && entry.name && entry.name.toLowerCase() === String(gameName).toLowerCase())
    })),
    note: steals.length
      ? "Every foreground change logged during competitive sessions. Anything that isn't the game stole your focus."
      : "No focus changes logged yet — the watcher runs during competitive sessions."
  };
}

export async function labEcoCageAction(body = {}) {
  const result = await applyEcoCage({
    pid: body.pid,
    name: body.name,
    enable: body.enable !== false,
    gameName: getLastConfirmedGame()?.name || null
  });
  await appendAudit({
    level: result.ok ? "action" : "warn",
    action: "lab.eco-cage",
    message: result.ok
      ? `Eco-cage ${result.enabled ? "applied to" : "removed from"} ${result.name || result.pid} — throttled via EcoQoS, not killed.`
      : `Eco-cage refused for ${body.name || body.pid}: ${result.error}`,
    details: result
  });
  return result;
}

const HZ_CHECK_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$sig = @'
using System; using System.Runtime.InteropServices;
public class Disp {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)]
  public struct DEVMODE { public string dmDeviceName_pad; }
}
'@
Add-Type -AssemblyName System.Windows.Forms
$out = @()
foreach ($screen in [System.Windows.Forms.Screen]::AllScreens) {
  $name = $screen.DeviceName
  $dm = New-Object -TypeName PSObject
  $current = $null; $best = 0
  $code = @'
using System; using System.Runtime.InteropServices;
public class DM {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)]
  public struct DEVMODE { [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmDeviceName; public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra; public int dmFields; public int dmPositionX; public int dmPositionY; public int dmDisplayOrientation; public int dmDisplayFixedOutput; public short dmColor; public short dmDuplex; public short dmYResolution; public short dmTTOption; public short dmCollate; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmFormName; public short dmLogPixels; public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight; public int dmDisplayFlags; public int dmDisplayFrequency; public int dmICMMethod; public int dmICMIntent; public int dmMediaType; public int dmDitherType; public int dmReserved1; public int dmReserved2; public int dmPanningWidth; public int dmPanningHeight; }
  [DllImport("user32.dll", CharSet=CharSet.Ansi)] public static extern bool EnumDisplaySettings(string device, int mode, ref DEVMODE dm);
}
'@
  if (-not ([System.Management.Automation.PSTypeName]'DM').Type) { Add-Type -TypeDefinition $code }
  $d = New-Object DM+DEVMODE
  $d.dmSize = [short][System.Runtime.InteropServices.Marshal]::SizeOf($d)
  if ([DM]::EnumDisplaySettings($name, -1, [ref]$d)) {
    $curHz = $d.dmDisplayFrequency; $w = $d.dmPelsWidth; $h = $d.dmPelsHeight
    $i = 0
    $m = New-Object DM+DEVMODE
    $m.dmSize = $d.dmSize
    while ([DM]::EnumDisplaySettings($name, $i, [ref]$m)) {
      if ($m.dmPelsWidth -eq $w -and $m.dmPelsHeight -eq $h -and $m.dmDisplayFrequency -gt $best) { $best = $m.dmDisplayFrequency }
      $i++
    }
    $out += @{ device = $name; primary = $screen.Primary; width = $w; height = $h; currentHz = $curHz; maxHz = $best; mismatch = ($best -gt $curHz) }
  }
}
$out | ConvertTo-Json -Depth 3 -Compress
`;

export async function labHzCheck() {
  const result = await runPowerShell(HZ_CHECK_SCRIPT, { timeoutMs: 25000 });
  const parsed = parseJsonOutput(result.stdout, null);
  const displays = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  const gamingMaxHz = displays.reduce((best, d) => Math.max(best, Number(d.maxHz) || 0), 0);
  const annotated = displays.map((d) => ({
    ...d,
    gamingDisplay: Number(d.maxHz) === gamingMaxHz && gamingMaxHz > 0,
    concern: Boolean(d.mismatch) && Number(d.maxHz) === gamingMaxHz
  }));
  const gamingMismatch = annotated.filter((d) => d.concern);
  const secondaryBelowMax = annotated.filter((d) => d.mismatch && !d.concern);
  if (gamingMismatch.length) {
    await appendAudit({
      level: "warn",
      action: "lab.hz-mismatch",
      message: `GAMING display below panel maximum: ${gamingMismatch.map((d) => `${d.device} at ${d.currentHz}Hz (panel supports ${d.maxHz}Hz)`).join("; ")}.`,
      details: { displays: annotated }
    });
  }
  return {
    ok: displays.length > 0,
    displays: annotated,
    summary: displays.length === 0
      ? "Could not read display modes."
      : gamingMismatch.length
        ? `Your GAMING display is below its panel maximum — fix in Settings > Display > Advanced.`
        : secondaryBelowMax.length
          ? `Gaming display at panel maximum. ${secondaryBelowMax.length} secondary display(s) below max — fine if deliberate (saves idle GPU power).`
          : "Every display is at its panel maximum refresh rate."
  };
}

const VRAM_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$rows = @{}
foreach ($s in (Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage').CounterSamples) {
  if ($s.InstanceName -match 'pid_(\\d+)' -and $s.CookedValue -gt 0) {
    $p = $matches[1]
    $rows[$p] = [double]$rows[$p] + $s.CookedValue
  }
}
$out = @()
foreach ($k in $rows.Keys) {
  $proc = Get-Process -Id ([int]$k) -ErrorAction SilentlyContinue
  $out += @{ pid = [int]$k; name = $proc.ProcessName; vramMB = [math]::Round($rows[$k] / 1MB, 0) }
}
$out | Sort-Object { -$_.vramMB } | Select-Object -First 15 | ConvertTo-Json -Depth 3 -Compress
`;

export async function labVramGuard() {
  const result = await runPowerShell(VRAM_SCRIPT, { timeoutMs: 25000 });
  const parsed = parseJsonOutput(result.stdout, null);
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  const telemetry = await captureTelemetry({ maxAgeMs: 30000 });
  const totalMB = Number(telemetry?.gpu?.memoryTotalMB) || null;
  const usedMB = Number(telemetry?.gpu?.memoryUsedMB) || null;
  const gameName = telemetry?.game?.confirmed?.name || null;
  return {
    ok: rows.length > 0,
    totalMB,
    usedMB,
    headroomMB: totalMB && usedMB ? totalMB - usedMB : null,
    consumers: rows.map((row) => ({ ...row, isGame: Boolean(gameName && row.name && row.name.toLowerCase() === gameName.toLowerCase()) })),
    warning: totalMB && usedMB && usedMB / totalMB > 0.9
      ? "VRAM over 90% — eviction stutter territory. Closing the biggest non-game consumer buys back headroom."
      : null
  };
}

const DRIVE_BENCH_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$out = @()
foreach ($d in (Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Free -ne $null -and $_.Name.Length -eq 1 })) {
  $root = $d.Root
  $target = Get-ChildItem $root -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 64MB } | Select-Object -First 1
  if (-not $target) {
    $target = Get-ChildItem (Join-Path $root 'SteamLibrary\\steamapps\\common'),(Join-Path $root 'Program Files (x86)\\Steam\\steamapps\\common') -Recurse -File -Depth 3 -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 64MB } | Select-Object -First 1
  }
  if (-not $target) { $out += @{ drive = $d.Name; ok = $false; note = 'no large file to read' }; continue }
  try {
    $fs = [System.IO.File]::Open($target.FullName, 'Open', 'Read', 'ReadWrite')
    $buf = New-Object byte[] (1MB)
    $bytes = 0
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($bytes -lt 128MB) {
      $r = $fs.Read($buf, 0, $buf.Length)
      if ($r -le 0) { break }
      $bytes += $r
    }
    $sw.Stop()
    $seqMBps = if ($sw.Elapsed.TotalSeconds -gt 0) { [math]::Round(($bytes / 1MB) / $sw.Elapsed.TotalSeconds, 0) } else { 0 }
    $rand = 0
    $len = $fs.Length
    $sw.Restart()
    for ($i = 0; $i -lt 120; $i++) {
      $pos = Get-Random -Maximum ([math]::Max(1, $len - 4096))
      [void]$fs.Seek($pos, 'Begin')
      [void]$fs.Read($buf, 0, 4096)
      $rand++
    }
    $sw.Stop()
    $iops = if ($sw.Elapsed.TotalSeconds -gt 0) { [math]::Round($rand / $sw.Elapsed.TotalSeconds, 0) } else { 0 }
    $fs.Close()
    $out += @{ drive = $d.Name; ok = $true; seqReadMBps = $seqMBps; randReadIOPS = $iops; testedFile = $target.FullName }
  } catch { $out += @{ drive = $d.Name; ok = $false; note = $_.Exception.Message } }
}
$out | ConvertTo-Json -Depth 3 -Compress
`;

export async function labDriveBench() {
  const result = await runPowerShell(DRIVE_BENCH_SCRIPT, { timeoutMs: 120000 });
  const parsed = parseJsonOutput(result.stdout, null);
  const drives = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  const snapshot = await gameLibrarySnapshot();
  const titlesByDrive = {};
  for (const title of snapshot.titles || []) {
    const drive = String(title.path || "").charAt(0).toUpperCase();
    if (drive) {
      titlesByDrive[drive] = titlesByDrive[drive] || [];
      titlesByDrive[drive].push(title.title || title.key);
    }
  }
  const ranked = drives.filter((d) => d.ok).sort((a, b) => b.seqReadMBps - a.seqReadMBps);
  const fastest = ranked[0] || null;
  const advice = [];
  if (fastest) {
    for (const drive of ranked.slice(1)) {
      const titles = titlesByDrive[String(drive.drive).toUpperCase()] || [];
      if (titles.length && fastest.seqReadMBps > drive.seqReadMBps * 2) {
        // Was a literal
        // "sit(s)" placeholder instead of real subject-verb agreement.
        const verb = titles.length > 1 ? "sit" : "sits";
        advice.push(`${titles.slice(0, 4).join(", ")} ${verb} on ${drive.drive}: (${drive.seqReadMBps} MB/s) — ${fastest.drive}: is ${Math.round(fastest.seqReadMBps / Math.max(1, drive.seqReadMBps))}x faster for load times.`);
      }
    }
  }
  return { ok: drives.length > 0, drives, titlesByDrive, advice, benchedAt: new Date().toISOString() };
}

// Performance Lab mouse
// tuning is owner-click-only and one-shot. It never runs from the observer or ML
// loop, and the helper process exits after every status/apply request.
const MOUSE_CONTROL_BACKUP_PATH = path.join(dataDir, "mouse-control-backup.json");
const MOUSE_POLLING_RATES = Object.freeze([125, 250, 500, 1000]);

export function normalizeMouseControlRequest(input = {}) {
  const body = input && typeof input === "object" ? input : {};
  const pointerSpeed = Number(body.pointerSpeed);
  const pollingHz = Number(body.pollingHz);
  const dpi = Number(body.dpi);
  const acceleration = body.acceleration;
  const normalized = {};

  if (body.pointerSpeed !== undefined) {
    if (!Number.isInteger(pointerSpeed) || pointerSpeed < 1 || pointerSpeed > 20) {
      throw new Error("Pointer speed must be a whole number from 1 through 20.");
    }
    normalized.pointerSpeed = pointerSpeed;
  }
  if (body.pollingHz !== undefined) {
    if (!MOUSE_POLLING_RATES.includes(pollingHz)) {
      throw new Error("Polling rate must be 125, 250, 500, or 1000 Hz.");
    }
    normalized.pollingHz = pollingHz;
  }
  if (body.dpi !== undefined) {
    if (!Number.isInteger(dpi) || dpi < 100 || dpi > 25600 || dpi % 50 !== 0) {
      throw new Error("DPI must be from 100 through 25600 in steps of 50.");
    }
    normalized.dpi = dpi;
  }
  if (body.acceleration !== undefined) {
    if (typeof acceleration !== "boolean") {
      throw new Error("Pointer acceleration must be true or false.");
    }
    normalized.acceleration = acceleration;
  }
  if (body.liveControl !== undefined) {
    if (typeof body.liveControl !== "boolean") {
      throw new Error("Live hardware control must be true or false.");
    }
    normalized.liveControl = body.liveControl;
  }
  const settingKeys = ["pointerSpeed", "pollingHz", "dpi", "acceleration"];
  if (!settingKeys.some((key) => Object.hasOwn(normalized, key))) {
    throw new Error("Choose at least one mouse setting to apply.");
  }
  return normalized;
}

async function runMouseControl(action, settings = {}) {
  const args = ["-Action", action];
  if (settings.pointerSpeed !== undefined) args.push("-PointerSpeed", String(settings.pointerSpeed));
  if (settings.acceleration !== undefined) args.push("-Acceleration", settings.acceleration ? "1" : "0");
  if (settings.pollingHz !== undefined) args.push("-PollingHz", String(settings.pollingHz));
  if (settings.dpi !== undefined) args.push("-Dpi", String(settings.dpi));
  if (settings.liveControl !== undefined) args.push("-EnableLiveControl", settings.liveControl ? "1" : "0");
  if (settings.profileMode !== undefined) args.push("-ProfileMode", String(settings.profileMode));
  const result = await runPowerShellScript(scripts.mouseControl, args, { timeoutMs: 15000, cwd: path.dirname(scripts.mouseControl) });
  const parsed = parseJsonOutput(result.stdout, null);
  if (!result.ok || !parsed) {
    return {
      ok: false,
      message: result.stderr || result.error || "Mouse control did not return a readable result."
    };
  }
  return parsed;
}

async function mouseControlRestoreState() {
  try {
    const baseline = JSON.parse(await fs.readFile(MOUSE_CONTROL_BACKUP_PATH, "utf8"));
    return { available: true, capturedAt: baseline.capturedAt || null };
  } catch {
    return { available: false, capturedAt: null };
  }
}

async function withMouseRestoreState(result) {
  return { ...result, restore: await mouseControlRestoreState() };
}

export async function labMouseStatus() {
  return withMouseRestoreState(await runMouseControl("status"));
}

async function saveMouseControlBaseline(status) {
  try {
    await fs.access(MOUSE_CONTROL_BACKUP_PATH);
    return;
  } catch {
    // First owner change captures the durable restore point.
  }
  const baseline = {
    schema: "pc-control-plane-mouse-baseline/v1",
    capturedAt: new Date().toISOString(),
    device: status?.device || null,
    settings: {
      pointerSpeed: status?.movement?.pointerSpeed ?? 10,
      acceleration: status?.movement?.acceleration === true,
      pollingHz: status?.polling?.currentHz ?? null,
      dpi: status?.dpi?.current ?? null,
      profileMode: status?.polling?.profileMode ?? null
    }
  };
  await fs.writeFile(MOUSE_CONTROL_BACKUP_PATH, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
}

export async function labMouseApply(input = {}) {
  let settings;
  try {
    settings = normalizeMouseControlRequest(input);
  } catch (error) {
    return { ok: false, message: error.message };
  }
  const before = await labMouseStatus();
  if (!before.ok) return before;
  await saveMouseControlBaseline(before);
  const result = await runMouseControl("apply", settings);
  await appendAudit({
    level: result.ok ? "action" : "warn",
    action: "lab.mouse-control",
    message: result.ok
      ? `Mouse tuning applied: ${(result.changes || []).join(", ")}.`
      : `Mouse tuning failed: ${result.message}`,
    details: {
      ownerInvoked: true,
      residentHelper: false,
      requested: settings,
      before: {
        pointerSpeed: before?.movement?.pointerSpeed ?? null,
        acceleration: before?.movement?.acceleration ?? null,
        pollingHz: before?.polling?.currentHz ?? null,
        dpi: before?.dpi?.current ?? null
      },
      after: result.ok ? {
        pointerSpeed: result?.movement?.pointerSpeed ?? null,
        acceleration: result?.movement?.acceleration ?? null,
        pollingHz: result?.polling?.currentHz ?? null,
        dpi: result?.dpi?.current ?? null
      } : null
    }
  });
  return withMouseRestoreState(result);
}

export async function labMouseRestore() {
  let baseline;
  try {
    baseline = JSON.parse(await fs.readFile(MOUSE_CONTROL_BACKUP_PATH, "utf8"));
  } catch {
    return { ok: false, message: "No saved mouse baseline exists yet." };
  }
  let settings;
  try {
    const saved = Object.fromEntries(
      Object.entries(baseline.settings || {}).filter(([, value]) => value !== null && value !== undefined)
    );
    const profileMode = saved.profileMode;
    delete saved.profileMode;
    settings = normalizeMouseControlRequest({ ...saved, liveControl: true });
    if (profileMode === "onboard" || profileMode === "host") settings.profileMode = profileMode;
  } catch (error) {
    return { ok: false, message: `Saved mouse baseline is invalid: ${error.message}` };
  }
  const result = await runMouseControl("apply", settings);
  await appendAudit({
    level: result.ok ? "action" : "warn",
    action: "lab.mouse-control.restore",
    message: result.ok ? "Mouse tuning restored to the saved baseline." : `Mouse baseline restore failed: ${result.message}`,
    details: { ownerInvoked: true, residentHelper: false, baselineCapturedAt: baseline.capturedAt || null, restored: settings }
  });
  return withMouseRestoreState(result.ok ? { ...result, message: "Restored the saved mouse baseline." } : result);
}
export { tickDesktopComfort };
