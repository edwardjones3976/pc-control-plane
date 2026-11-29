// gaming-profile.js — competitive activity and sustained-lull detection.
// Lull requires low GPU AND low CPU so CPU-bound esports are not misclassified.
export const GAMING_PROFILE_TUNING = Object.freeze({
  // GPU utilization (%) below this counts as "not rendering hard".
  gpuLullPct: 25,
  // CPU load (%) below this counts as "low". REQUIRED together with gpuLow so a
  // CPU-bound game is never classified as a lull.
  cpuLullPct: 25,
  // Optional: frame production (fps) below this strengthens lull confidence
  // (loading screens stall frames). Never REQUIRED — menus can render high fps.
  fpsLullThreshold: 14,
  // A lull must persist at least this long before we actually drop power. Snap
  // back to active play is instant (no sustain needed on the way up).
  lullSustainMs: 5000
});

// Best-effort frame rate from whichever PresentMon field is populated. Optional.
export function readFrameRate(telemetry = {}) {
  const candidates = [
    telemetry?.frames?.fps,
    telemetry?.frames?.fpsAvg,
    telemetry?.presentMon?.fps,
    telemetry?.priorityApp?.frameStats?.fps,
    telemetry?.frameStats?.fps
  ];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

// Instantaneous activity classification for a (possibly) competitive session.
export function classifyCompetitiveActivity(modeId, telemetry = {}, tuning = GAMING_PROFILE_TUNING) {
  const active = modeId === "competitive" && Boolean(telemetry?.priorityApp?.running);
  const gpu = Number(telemetry?.gpu?.utilizationPct);
  const cpu = Number(telemetry?.system?.cpuLoadPct);
  const fps = readFrameRate(telemetry);
  const gpuLow = Number.isFinite(gpu) && gpu < tuning.gpuLullPct;
  const cpuLow = Number.isFinite(cpu) && cpu < tuning.cpuLullPct;
  const fpsLow = Number.isFinite(fps) && fps < tuning.fpsLullThreshold;
  // The AND of gpuLow + cpuLow is the esports safeguard. fps only reported for
  // observability/confidence; it is intentionally NOT part of the gate.
  const lullInstant = active && gpuLow && cpuLow;
  return {
    active,
    gpu: Number.isFinite(gpu) ? gpu : null,
    cpu: Number.isFinite(cpu) ? cpu : null,
    fps,
    gpuLow,
    cpuLow,
    fpsLow,
    lullInstant
  };
}

// Hysteresis: a lull is only "real" once it has persisted lullSustainMs. The
// caller threads lullSinceMs across ticks (null when not currently in a lull).
// Any activity (lullInstant false) resets immediately — instant snap-back.
export function evaluateSustainedLull({ activity, lullSinceMs = null, nowMs = Date.now(), tuning = GAMING_PROFILE_TUNING } = {}) {
  if (!activity?.active || !activity.lullInstant) {
    return { lull: false, lullSinceMs: null, sustainedMs: 0 };
  }
  const since = Number.isFinite(Number(lullSinceMs)) ? Number(lullSinceMs) : nowMs;
  const sustainedMs = Math.max(0, nowMs - since);
  return { lull: sustainedMs >= tuning.lullSustainMs, lullSinceMs: since, sustainedMs };
}

// Translate activity + sustained-lull into a competitive power bias the resolver
// applies: "ceiling" (hold 05 during play), "floor" (sleep to 02 in a lull, with
// GPU relief), or null (not an active competitive session — normal demand rules).
export function competitiveTargetBias({ activity, lull } = {}) {
  if (!activity?.active) {
    return { target: null, gpuRelief: false, reason: null };
  }
  if (lull) {
    return {
      target: "floor",
      gpuRelief: true,
      reason: "competitive lull (low GPU+CPU sustained) — Endurance + GPU relief for efficiency"
    };
  }
  return {
    target: "ceiling",
    gpuRelief: false,
    reason: "competitive active play — holding Ultra Performance"
  };
}
// 