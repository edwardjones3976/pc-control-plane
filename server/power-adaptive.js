// power-adaptive.js — intelligent power-plan resolution.
//
// Replaces the old behavior where each mode pinned ONE static power plan and
// self-heal yanked the system back to it. Instead, every mode declares a band
// (a floor and a ceiling on the power ladder) and the effective desired plan
// floats inside that band based on three signals:
//
//   1. Load      — sustained CPU/GPU demand (smoothed) escalates the plan.
//   2. Thermals  — CPU/GPU/VRAM/storage hierarchy, near-power-limit, crash,
//                  and strained health hold below ceiling or step to the floor.
//   3. Learning  — per-mode session-outcome history biases how eagerly we climb,
//                  and an armed learned guardrail caps escalation to the floor.
//
// The resolver is the single source of truth for "what power plan should be
// active right now", consumed by self-heal (convergence.js), drift detection,
// mode apply, and the planner. The resolver may jump directly between allowed
// tiers inside a mode band when the current evidence supports it.
import { classifyThermalState } from "./thermal-hierarchy.js";
// Competitive power profile:
// hold Ultra (05) during active play; sleep to Endurance (02) + GPU relief on a sustained lull.
import { classifyCompetitiveActivity, evaluateSustainedLull } from "./gaming-profile.js";

// Ordered low -> high. Tier = index. All five Windows plans (01-05) are part
// of the ladder and therefore reachable across the modes' bands.
export const POWER_LADDER = Object.freeze([
  "01 - Power Saver (Emergency)",
  "02 - Endurance Mode",
  "03 - Balanced Mode (Daily Driver)",
  "04 - High Power Mode",
  "05 - Ultra Performance"
]);

const TIER = Object.freeze({ POWER_SAVER: 0, ENDURANCE: 1, BALANCED: 2, HIGH: 3, ULTRA: 4 });

export function normalizePowerControl(value = {}) {
  const lockedMode = Object.hasOwn(MODE_BANDS, value?.lockedMode) ? value.lockedMode : null;
  const selectedTiers = {};
  for (const [mode, band] of Object.entries(MODE_BANDS)) {
    const tier = value?.selectedTiers?.[mode];
    if (Number.isInteger(tier) && tier >= band.floor && tier <= band.ceiling) selectedTiers[mode] = tier;
  }
  return { lockedMode, selectedTiers };
}

export function editPowerControl(current, change, activeMode) {
  if (!change || change.modeId !== activeMode || !Object.hasOwn(MODE_BANDS, activeMode)) {
    throw new Error("The mode changed. Refresh before selecting its controls.");
  }
  if (!Object.hasOwn(change, "locked") && !Object.hasOwn(change, "tier")) {
    throw new Error("Choose a mode lock or power level.");
  }
  const next = normalizePowerControl(current);
  if (Object.hasOwn(change, "locked")) {
    if (typeof change.locked !== "boolean") throw new Error("Mode lock must be on or off.");
    next.lockedMode = change.locked ? activeMode : null;
  }
  if (Object.hasOwn(change, "tier")) {
    const { floor, ceiling } = MODE_BANDS[activeMode];
    if (change.tier === null) delete next.selectedTiers[activeMode];
    else if (Number.isInteger(change.tier) && change.tier >= floor && change.tier <= ceiling) {
      next.selectedTiers[activeMode] = change.tier;
    } else throw new Error("Choose an available power level for this mode.");
  }
  return next;
}

// Per-mode floor/ceiling tiers (the allowed band for each mode). The adaptive
// target floats within [floor, ceiling]:
//   Conservative   01-03
//   Balanced       01-04
//   100% Performance 02-04
//   Competitive    02-05
//   Agentic Work   02-04
//   Overdrive      04-05
export const MODE_BANDS = Object.freeze({
  conservative: { floor: TIER.POWER_SAVER, ceiling: TIER.BALANCED },
  balanced: { floor: TIER.POWER_SAVER, ceiling: TIER.HIGH },
  performance: { floor: TIER.ENDURANCE, ceiling: TIER.HIGH },
  competitive: { floor: TIER.ENDURANCE, ceiling: TIER.ULTRA },
  // Agentic is intentionally bounded to Endurance through High Power. It can
  // cool/rest at 02, holds Balanced as its normal home base, and may climb to 04
  // under sustained agent/model/container demand without reaching Ultra.
  agentic: { floor: TIER.ENDURANCE, ceiling: TIER.HIGH },
  overdrive: { floor: TIER.HIGH, ceiling: TIER.ULTRA }
});

// Modes whose autonomous home base is Balanced (03): they never rest or get
// down-throttled below Balanced except for a CRITICAL thermal emergency.
// Conservative (deliberate cooling) and Overdrive (user-only) keep their own
// band floors. Competitive is intentionally different: ordinary low load and
// normal cooling use Endurance (02) before a mode switch is considered.

// Demand thresholds (percent of the busier of CPU/GPU).
const DEMAND_HIGH = 80;
const DEMAND_MODERATE = 55;
// Very high sustained load: the mode may climb to its CEILING by demand alone
// (applies to every mode, so each band's top tier is reachable without learning).
const DEMAND_VERY_HIGH = 90;
const DEMAND_HYSTERESIS = 5;
const TARGET_DWELL_MS = 90 * 1000;
const BAND_FIRST_RECOVERY_DWELL_MS = Number(process.env.PC_CONTROL_BAND_FIRST_RECOVERY_DWELL_MS || 30 * 1000);
const MODE_TARGET_DWELL_MS = Object.freeze({
  conservative: 150 * 1000,
  balanced: 150 * 1000,
  agentic: 150 * 1000,
  performance: 75 * 1000,
  competitive: 45 * 1000,
  overdrive: 45 * 1000
});
const GPU_POWER_RATIO_HOT = 0.97;
// Learning bias (bounded, requires a minimum session count).
const LEARN_MIN_SESSIONS = 3;
const LEARN_STRONG_AVG = 85;
const LEARN_WEAK_AVG = 70;
// Smoothing for the live (observer) path.
const EMA_ALPHA = 0.55;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function isCompetitiveGamingSession(modeId, telemetry) {
  return modeId === "competitive" && Boolean(telemetry?.priorityApp?.running);
}

// Raw instantaneous demand 0..100 from telemetry. A detected foreground
// workload (priorityApp) floors demand at "moderate" so gaming/agentic sessions
// escalate even when a single CPU sample dips.
export function demandFromTelemetry(telemetry = {}) {
  const cpu = Number(telemetry?.system?.cpuLoadPct);
  const gpu = Number(telemetry?.gpu?.utilizationPct);
  let demand = Math.max(
    Number.isFinite(cpu) ? cpu : 0,
    Number.isFinite(gpu) ? gpu : 0
  );
  if (telemetry?.priorityApp?.running) {
    demand = Math.max(demand, DEMAND_MODERATE);
  }
  return clamp(Math.round(demand), 0, 100);
}

// Distill the learning summary into a per-mode signal the resolver can use.
export function learningSignalFromSummary(learning = null, modeId = "balanced") {
  if (!learning) {
    return { guardrailActive: false, avgScore: null, sessions: 0 };
  }
  const profile = learning.profiles?.[modeId] || null;
  const guardrailActive = Array.isArray(learning.guardrails)
    ? learning.guardrails.some((entry) => entry.profileId === modeId)
    : Boolean(profile?.guardrail);
  const thermal = profile?.thermal || { state: "unknown" };
  return {
    guardrailActive,
    avgScore: profile && Number.isFinite(Number(profile.avgScore)) ? Number(profile.avgScore) : null,
    sessions: profile ? Number(profile.sessions) || 0 : 0,
    thermal
  };
}

// Pure target computation. No I/O, no module state — unit-test this.
export function computeAdaptiveTarget({
  modeId = "balanced",
  demand = 0,
  gpuTempC = null,
  cpuTempC = null,
  vramTempC = null,
  storageTempC = null,
  thermalState = null,
  gpuPowerRatio = 0,
  crashSignals = 0,
  health = "Stable",
  predictiveWarm = false,
  gpuReliefActive = false,
  activeCompetitiveSession = false,
  competitiveLull = false,
  competitivePlay = false,
  extendedIdle = false,
  learningSignal = null,
  // Silent per-title band
  trialTier = null,
  // Per-title thermal fingerprint bias — DOWNWARD ONLY: a warm-titled game eases
  // one extra tier when a warm reading is actually present. Never boosts.
  titleThermal = null,
  manualTier = null
} = {}) {
  const band = MODE_BANDS[modeId] || MODE_BANDS.balanced;
  const { ceiling } = band;
  // bandFloor: the absolute band minimum — what the ladder shows and the deepest
  // tier reachable on critical-thermal cooling or genuine extended idle.
  // loadFloor: where the demand-driven climb is calibrated from. For most modes
  // these are equal; a mode may climb from a higher floor than it can sleep to
  // (all current modes climb from their declared band floor).
  const bandFloor = band.floor;
  const loadFloorBase = Number.isFinite(Number(band.loadFloor)) ? Number(band.loadFloor) : band.floor;
  const loadFloor = loadFloorBase;
  const reasons = [];

  // Autonomous home base: most working modes never rest below Balanced (03).
  // Competitive is intentionally different: its low/cooling tier remains
  // Endurance (02), even during active gameplay, and demand climbs it to 04/05.
  const restFloor = modeId !== "conservative" && modeId !== "overdrive"
    ? Math.min(ceiling, Math.max(loadFloor, TIER.BALANCED))
    : loadFloor;
  // Deepest tier a critical overheat may pull to. Most modes shed to their band
  // floor; the observer safety target can still move modes for deeper cooling.
  const criticalFloor = bandFloor;

  // 1) Load-driven target selection from the floor. Every mode can use its full
  //    declared band by demand alone; high or very-high demand may jump directly
  //    to the appropriate in-band tier. The learner then lets a mode select the
  //    higher target SOONER (at lower load), and the thermal/crash/strain guards
  //    below still pull it back.
  let bump = 0;
  const bandSpan = Math.max(0, ceiling - loadFloor);
  if (demand >= DEMAND_VERY_HIGH) {
    bump = bandSpan;
    reasons.push(`very high sustained load ${demand}% — full band to ${POWER_LADDER[ceiling]}`);
  } else if (demand >= DEMAND_HIGH) {
    bump = Math.min(bandSpan, 2);
    reasons.push(`sustained load ${demand}%`);
  } else if (modeId === "competitive" ? demand > DEMAND_MODERATE : demand >= DEMAND_MODERATE) {
    bump = Math.min(bandSpan, 1);
    reasons.push(`moderate load ${demand}%`);
  } else {
    reasons.push(`low load ${demand}%`);
  }

  // Thermal picture computed
  const normalizedThermalState = thermalState || classifyThermalState({
    system: { cpuTempC, storageTempC },
    gpu: { temperatureC: gpuTempC },
    temperatures: { gpuMemoryC: vramTempC, storageC: storageTempC }
  });
  const thermalAction = normalizedThermalState.recommendedAction || "none";
  const nearPowerLimit = Number(gpuPowerRatio) >= GPU_POWER_RATIO_HOT;
  const strained = health === "Strained";
  const crashed = Number(crashSignals) > 0;

  // 2) Learning bias (bounded to +/-1 tier; guardrail handled separately below).
  // Positive history can only make a real workload climb sooner. It must not
  // wake an idle machine into a higher plan on history alone.
  let learnBump = 0;
  let learningEffect = "none";
  if (learningSignal && !learningSignal.guardrailActive && learningSignal.sessions >= LEARN_MIN_SESSIONS && learningSignal.avgScore != null) {
    const workloadDemand = modeId === "competitive" ? demand > DEMAND_MODERATE : demand >= DEMAND_MODERATE;
    if (learningSignal.avgScore >= LEARN_STRONG_AVG && workloadDemand) {
      learnBump = 1;
      learningEffect = "strong";
      reasons.push(`learning: strong history (avg ${learningSignal.avgScore})`);
    } else if (learningSignal.avgScore < LEARN_WEAK_AVG) {
      learnBump = -1;
      learningEffect = "weak";
      reasons.push(`learning: weak history (avg ${learningSignal.avgScore})`);
    }
  }
  // Owner directive: in
  if (
    learningSignal?.thermal?.state === "hot-prone" &&
    modeId !== "competitive" &&
    demand >= DEMAND_MODERATE &&
    !learningSignal.guardrailActive
  ) {
    learnBump = Math.min(learnBump, -1);
    learningEffect = "thermal-caution";
    reasons.push("learning: profile is heat-prone");
  } else if (
    learningSignal?.thermal?.state === "warm-prone" &&
    demand >= DEMAND_HIGH &&
    !learningSignal.guardrailActive
  ) {
    learnBump = Math.min(learnBump, 0);
    if (learningEffect === "strong") {
      learningEffect = "thermal-neutral";
      reasons.push("learning: warm-prone profile cancels upward bias");
    }
  }

  // Owner request — thermal
  const acceleratorLoad = modeId === "competitive" ? demand > DEMAND_MODERATE : demand >= DEMAND_MODERATE;
  if (
    acceleratorLoad &&
    !learningSignal?.guardrailActive &&
    !crashed &&
    !strained &&
    !nearPowerLimit &&
    normalizedThermalState.severity === "ok" &&
    thermalAction === "none"
  ) {
    const cleanRep = learningSignal?.thermal?.state === "clean";
    // Competitive also arms on live headroom (the severity-ok gate above); every other mode
    // requires the earned clean thermal reputation.
    const armed = modeId === "competitive" ? true : cleanRep;
    if (armed) {
      learnBump = Math.min(1, learnBump + 1);
      if (learningEffect === "none" || learningEffect === "weak" || learningEffect === "thermal-caution") {
        learningEffect = cleanRep ? "headroom-clean" : "headroom";
      }
      reasons.push(
        cleanRep
          ? "headroom: clean thermal reputation + cool under load — climb one tier sooner"
          : "headroom: live thermal room under load — climb one tier sooner"
      );
    }
  }

  let tier = clamp(loadFloor + bump + learnBump, restFloor, ceiling);

  // Competitive power profile (owner rule): during an active session, hold the
  // band ceiling (05) for performance during real play, and sleep to the band
  if (modeId === "competitive" && activeCompetitiveSession) {
    if (competitiveLull) {
      // Lull (low GPU AND low CPU, sustained): lean DOWN toward the efficient
      // Endurance floor (02). Soft — only ever lowers, and permits the stable 03.
      tier = Math.min(tier, bandFloor + 1);
      reasons.push(`competitive lull — leaning to ${POWER_LADDER[bandFloor]} for efficiency`);
    } else if (competitivePlay) {
      // Active play: lean the climb UP one tier so heavy play reaches Ultra (05)
      // readily — a strong suggestion, not a pin. Lighter or more cautious play is
      // free to settle at 04 or the balanced, stable 03; thermal guards still cut in.
      tier = clamp(loadFloor + Math.min(bandSpan, bump + 1) + learnBump, restFloor, ceiling);
      reasons.push(`competitive play — leaning toward ${POWER_LADDER[ceiling]} (free to settle lower)`);
    }
  }

  // Silent band trial: cap active play at the trial arm's tier. Only ever lowers
  // (min), only during real play, and the guards below still take precedence.
  if (modeId === "competitive" && activeCompetitiveSession && competitivePlay
    && Number(trialTier) === 3 && tier > 3) {
    tier = 3;
    reasons.push("band trial: this session runs 04 High (1% lows will judge)");
  }

  const manualSelection = Number.isInteger(manualTier) && manualTier >= bandFloor && manualTier <= ceiling;
  if (manualSelection) {
    tier = manualTier;
    reasons.push("User-selected power level; thermal and emergency protection remain active");
  } else if (modeId !== "conservative") {
    tier = Math.max(restFloor, tier);
  }

  // 3) Thermal / crash / strain guards override upward escalation. The thermal picture
  //    (normalizedThermalState / thermalAction / nearPowerLimit / strained / crashed) was
  //    computed once above so the headroom accelerator and these guards read the same state.
  const hotWhy = thermalAction !== "none"
    ? normalizedThermalState.summary
    : crashed ? "crash signals" : "strained";
  const warmWhy = thermalAction === "hold-below-ceiling"
    ? normalizedThermalState.summary
    : "near GPU power limit";
  // Critical thermal can pull to the band floor immediately; the observer may
  // also switch modes for further safety cooling. Hot/crash/strain settle at
  // this mode's rest floor (Endurance for Competitive, Balanced for most
  // working modes).
  const criticalThermal = normalizedThermalState.severity === "critical"
    || thermalAction === "conservative-cooldown";
  const hotThermal = thermalAction === "floor" || thermalAction === "balanced-downshift";
  // Learner thermal reputation modulates HOW HARD a thermal event leans the tier
  // down. A heat-prone profile (this box runs hot here) leans harder; a clean
  // (well-behaved) profile barely eases; an unknown profile uses the base lean.
  const learnerThermalState = learningSignal?.thermal?.state;
  let guard = null;

  if (modeId === "overdrive" && (criticalThermal || hotThermal || crashed || strained)) {
    // Overdrive invariant: downgrade to Balanced under any thermal/crash pressure.
    tier = TIER.BALANCED;
    guard = `overdrive safety downshift to Balanced (${hotWhy})`;
  } else if (criticalThermal) {
    // Critical is a STRONG
    const criticalLean = learnerThermalState === "hot-prone" ? bandSpan + 1 : learnerThermalState === "clean" ? Math.max(1, bandSpan - 1) : bandSpan;
    tier = clamp(tier - criticalLean, criticalFloor, ceiling);
    guard = `critical thermal -> strong ease toward ${POWER_LADDER[tier]} (${hotWhy})`;
  } else if (hotThermal && !crashed && !strained) {
    // Crucial-but-not-critical heat is a graduated downward SUGGESTION, not a fixed step,
    // and the EASING AMOUNT is learner-modulated: a heat-prone profile leans harder (eases
    // more), a clean one barely. The system blends demand + learning and CHOOSES the tier;
    // the hybrid step/jump engine picks the path. Crash/Strained still settle at the rest floor.
    const hotLean = learnerThermalState === "hot-prone" ? 3 : learnerThermalState === "clean" ? 1 : 2;
    tier = clamp(tier - hotLean, restFloor, ceiling);
    guard = `hot (crucial, not critical) -> ease toward ${POWER_LADDER[tier]} (${hotWhy})`;
  } else if (crashed || strained) {
    tier = restFloor;
    guard = `crash/strain guard -> ${POWER_LADDER[restFloor]} (${hotWhy})`;
  } else if ((thermalAction === "hold-below-ceiling" || nearPowerLimit) && ceiling > restFloor) {
    // Warm-title fingerprint (downward only): a title that historically runs its
    // CPU near the gaming warm line eases one EXTRA tier the moment warm appears.
    const warmTitleExtra = titleThermal?.state === "warm-title" ? 1 : 0;
    tier = clamp(Math.min(tier, ceiling - 1 - warmTitleExtra), restFloor, ceiling);
    guard = warmTitleExtra
      ? `${warmWhy} -> hold below ceiling (+1 extra: this title runs warm historically)`
      : `${warmWhy} -> hold below ceiling`;
  } else if (predictiveWarm && ceiling > restFloor) {
    // Pre-emptive: temperature is rising fast toward the hot line, so ease one
    // tier before the fixed thermal guard would fire. Never drops below the
    // mode rest floor and never relaxes the fixed thresholds.
    tier = clamp(Math.min(tier, ceiling - 1), restFloor, ceiling);
    guard = "predictive cooling (rising temperature trend) -> hold below ceiling";
  } else if (gpuReliefActive && ceiling > restFloor) {
    // GPU relief is a bounded power-band request, not a GPU driver/clock/fan
    // mutation. It eases the current adaptive tier by one step inside the
    // current mode's band, then the observer's hold expires and normal demand
    // recovery resumes.
    tier = clamp(tier - 1, restFloor, ceiling);
    guard = "GPU relief request -> ease one tier inside current mode";
  }

  // Inactivity is informational, not permission to select emergency power saving.
  if (manualSelection && manualTier < restFloor && !criticalThermal) {
    tier = Math.min(tier, manualTier);
  }

  // 4) Learned guardrail: never AUTO-escalate above the home base for this mode.
  if (learningSignal?.guardrailActive && !manualSelection) {
    tier = Math.min(tier, restFloor);
    guard = guard ? `${guard}; learned guardrail caps to home base` : "learned guardrail caps to home base";
    learningEffect = "guardrail";
  }

  if (guard) {
    reasons.push(guard);
  }
  tier = clamp(tier, 0, POWER_LADDER.length - 1);

  return {
    plan: POWER_LADDER[tier],
    tier,
    floor: bandFloor,
    loadFloor,
    ceiling,
    demand,
    manualSelection,
    requestedTier: manualSelection ? manualTier : null,
    automaticFloor: restFloor,
    guard,
    // Competitive power-profile signals (owner rule): exposed so status/observer
    // can show the lull and trigger GPU relief during a confirmed lull.
    competitiveLull: Boolean(competitiveLull),
    competitivePlay: Boolean(competitivePlay),
    gpuReliefRequested: Boolean(competitiveLull),
    learning: {
      biasTier: learnBump,
      effect: learningEffect,
      guardrailActive: Boolean(learningSignal?.guardrailActive),
      avgScore: learningSignal?.avgScore ?? null,
      sessions: learningSignal?.sessions ?? 0,
      thermal: learningSignal?.thermal || { state: "unknown" }
    },
    thermalState: normalizedThermalState,
    reason: reasons.join("; ")
  };
}

function buildTarget(modeId, telemetry, policy, learning, demand, gamingOverride = null) {
  const signal = learningSignalFromSummary(learning, modeId);
  // Competitive activity: the live path supplies a hysteresis-resolved lull via
  // gamingOverride; the stateless/dry-run path falls back to the instantaneous read.
  const activity = classifyCompetitiveActivity(modeId, telemetry);
  const lull = activity.active && (gamingOverride ? Boolean(gamingOverride.lull) : activity.lullInstant);
  const play = activity.active && !lull;
  const gpu = telemetry?.gpu || {};
  const powerRatio = Number(gpu.powerDrawW) > 0 && Number(gpu.powerLimitW) > 0
    ? Number(gpu.powerDrawW) / Number(gpu.powerLimitW)
    : 0;
  const system = telemetry?.system || {};
  const cpuTempC = Number.isFinite(Number(system.cpuTempC))
    ? Number(system.cpuTempC)
    : (Number.isFinite(Number(system.systemTempC)) ? Number(system.systemTempC) : null);
  // Competitive uses live,
  const activeCompetitiveSession = isCompetitiveGamingSession(modeId, telemetry);
  const actionableCrashSignals = policy?.eventAnalysis?.recentActionableCrashSignals?.length || 0;
  const ramUsedPct = Number.isFinite(Number(system.ramUsedRealPct))
    ? Number(system.ramUsedRealPct)
    : Number(system.ramUsedPct) || 0;
  const hardGamingPressure =
    actionableCrashSignals > 0 ||
    Boolean(policy?.crashRecovery?.nextMode) ||
    Boolean(policy?.failureRemediation?.safetyTargetMode) ||
    Boolean(policy?.failureWatchlist?.autoDownshift) ||
    policy?.thermalState?.severity === "critical" ||
    ramUsedPct >= 95;
  const adaptiveHealth = activeCompetitiveSession && policy?.health?.state === "Strained" && !hardGamingPressure
    ? "Warm"
    : (policy?.health?.state || "Stable");
  return computeAdaptiveTarget({
    modeId,
    demand,
    gpuTempC: gpu.temperatureC ?? telemetry?.temperatures?.gpuC ?? null,
    cpuTempC,
    vramTempC: telemetry?.temperatures?.gpuMemoryC ?? null,
    storageTempC: system.storageTempC ?? telemetry?.temperatures?.storageC ?? null,
    thermalState: policy?.thermalState || classifyThermalState(telemetry, {
      modeId,
      foregroundActive: Boolean(telemetry?.priorityApp?.running),
      gamingSession: activeCompetitiveSession
    }),
    gpuPowerRatio: powerRatio,
    crashSignals: actionableCrashSignals,
    health: adaptiveHealth,
    // Gaming supremacy: pre-emptive (predictive) easing is a discretionary
    // interruption, so it never fires during an active competitive session.
    predictiveWarm: activeCompetitiveSession
      ? false
      : Boolean(telemetry?.thermalTrend?.predictiveWarm),
    gpuReliefActive: Boolean(telemetry?.gpuReliefActive) || lull,
    activeCompetitiveSession,
    competitiveLull: lull,
    competitivePlay: play,
    extendedIdle: Boolean(telemetry?.input?.isExtendedIdle),
    learningSignal: signal,
    // Threaded by the observer (policy carries them so the stateless status path
    // and the live path resolve identically).
    trialTier: policy?.competitiveTrial?.tier ?? null,
    titleThermal: policy?.gameTitleThermal ?? null,
    manualTier: policy?.powerControl?.selectedTiers?.[modeId] ?? null
  });
}

// Stateless resolution (instantaneous demand). Used by the planner / dry-run so
// results are deterministic and do not mutate shared smoothing state.
export function resolveAdaptivePlanStateless({ modeId, telemetry, policy = null, learning = null }) {
  return buildTarget(modeId, telemetry, policy, learning, demandFromTelemetry(telemetry));
}

// Live, smoothed resolution. Used by the observer self-heal loop. Keeps an EMA
// of demand so brief spikes/dips don't flap the power plan, and caches the last
// result so status/drift can report the same target self-heal acts on.
let demandEma = null;
let lastResolved = null;
// Competitive lull hysteresis (live path only): timestamp the current lull began,
// so a real lull (sustained) is separated from a momentary dip. null = not in a lull.
let competitiveLullSince = null;

function isSoftHoldGuard(guard) {
  return guard === "hysteresis hold" || guard === "dwell hold";
}

function demandBoundaryForTier(floor, tier) {
  if (tier >= floor + 2) {
    return DEMAND_HIGH;
  }
  if (tier >= floor + 1) {
    return DEMAND_MODERATE;
  }
  return 0;
}

function activePlanNameFromTelemetry(telemetry = {}) {
  const line = String(telemetry?.power?.activeLine || "");
  const first = line.indexOf("(");
  const last = line.lastIndexOf(")");
  if (first >= 0 && last > first) {
    return line.slice(first + 1, last);
  }
  return null;
}

function activePlanSeedFromTelemetry(modeId, telemetry, candidate, nowMs) {
  if (lastResolved || candidate.guard) {
    return;
  }
  const activePlan = activePlanNameFromTelemetry(telemetry);
  const activeTier = POWER_LADDER.indexOf(activePlan);
  if (activeTier < candidate.floor || activeTier > candidate.ceiling || activeTier <= candidate.tier) {
    return;
  }
  lastResolved = {
    ...candidate,
    plan: activePlan,
    tier: activeTier,
    guard: null,
    reason: `seeded from active Windows plan ${activePlan}`,
    modeId,
    at: new Date(nowMs).toISOString(),
    changedAtMs: nowMs
  };
}

function currentTierForRecovery(modeId, telemetry, candidate) {
  if (lastResolved?.modeId === modeId && Number.isFinite(Number(lastResolved.tier))) {
    return Number(lastResolved.tier);
  }
  const activePlan = activePlanNameFromTelemetry(telemetry);
  const activeTier = POWER_LADDER.indexOf(activePlan);
  if (activeTier >= candidate.floor && activeTier <= candidate.ceiling) {
    return activeTier;
  }
  return candidate.tier;
}

function applyBandFirstRecoveryJump(modeId, telemetry, candidate, policy = null) {
  const recovery = policy?.bandFirstRecovery;
  if (!recovery?.active || recovery.currentMode !== modeId || candidate.guard) {
    return candidate;
  }
  const currentTier = currentTierForRecovery(modeId, telemetry, candidate);
  if (!Number.isFinite(currentTier) || currentTier >= candidate.ceiling) {
    return candidate;
  }
  if (currentTier >= candidate.tier) {
    return candidate;
  }
  return {
    ...candidate,
    recoveryJump: true,
    reason: `${candidate.reason}; band-first recovery: select ${candidate.plan} within ${modeId} before switching to ${recovery.targetMode}`
  };
}

function dwellMsForMode(modeId) {
  return MODE_TARGET_DWELL_MS[modeId] || TARGET_DWELL_MS;
}

function stabilizeLiveTarget(modeId, candidate, demand, nowMs) {
  if (candidate.manualSelection || (modeId !== "conservative" && lastResolved?.tier < candidate.automaticFloor)) {
    return candidate;
  }
  const candidateSafetyGuard = Boolean(candidate.guard) && !isSoftHoldGuard(candidate.guard);

  const previousSafetyGuard = lastResolved?.guard && !isSoftHoldGuard(lastResolved.guard);
  if (!lastResolved || lastResolved.modeId !== modeId || candidateSafetyGuard || previousSafetyGuard) {
    return candidate;
  }
  if (candidate.tier === lastResolved.tier) {
    return candidate;
  }

  const movingUp = candidate.tier > lastResolved.tier;
  const boundary = movingUp
    ? demandBoundaryForTier(candidate.floor, candidate.tier)
    : demandBoundaryForTier(candidate.floor, lastResolved.tier);
  const recoveryJump = Boolean(candidate.recoveryJump && movingUp);
  const confirmed = recoveryJump
    ? true
    : movingUp
      ? demand >= boundary + DEMAND_HYSTERESIS
      : demand <= boundary - DEMAND_HYSTERESIS;

  if (confirmed) {
    const changedAtMs = Number(lastResolved.changedAtMs) || Date.parse(lastResolved.at || "");
    const dwellMs = recoveryJump ? BAND_FIRST_RECOVERY_DWELL_MS : dwellMsForMode(modeId);
    if (Number.isFinite(changedAtMs) && nowMs - changedAtMs < dwellMs) {
      const remainingSeconds = Math.ceil((dwellMs - (nowMs - changedAtMs)) / 1000);
      return {
        ...candidate,
        plan: lastResolved.plan,
        tier: lastResolved.tier,
        guard: "dwell hold",
        reason: `${candidate.reason}; ${recoveryJump ? "band-first recovery" : "dwell"} hold at ${lastResolved.plan} for ${remainingSeconds}s`
      };
    }
    return candidate;
  }

  return {
    ...candidate,
    plan: lastResolved.plan,
    tier: lastResolved.tier,
    guard: "hysteresis hold",
    reason: `${candidate.reason}; hysteresis hold at ${lastResolved.plan} near ${boundary}% threshold`
  };
}

export function resolveAdaptivePlan({ modeId, telemetry, policy = null, learning = null, nowMs = Date.now() }) {
  const raw = demandFromTelemetry(telemetry);
  demandEma = demandEma == null ? raw : demandEma * (1 - EMA_ALPHA) + raw * EMA_ALPHA;
  const smoothed = clamp(Math.round(demandEma), 0, 100);
  // Competitive lull hysteresis: classify activity, advance/reset the lull timer,
  // and feed the hysteresis-resolved lull into the resolver (live path only).
  const gamingActivity = classifyCompetitiveActivity(modeId, telemetry);
  const lullEval = evaluateSustainedLull({ activity: gamingActivity, lullSinceMs: competitiveLullSince, nowMs });
  competitiveLullSince = lullEval.lullSinceMs;
  let candidate = buildTarget(modeId, telemetry, policy, learning, smoothed, { lull: lullEval.lull });
  candidate = applyBandFirstRecoveryJump(modeId, telemetry, candidate, policy);
  activePlanSeedFromTelemetry(modeId, telemetry, candidate, nowMs);
  const result = stabilizeLiveTarget(modeId, candidate, smoothed, nowMs);
  const changedAtMs = lastResolved && lastResolved.modeId === modeId && lastResolved.tier === result.tier
    ? lastResolved.changedAtMs
    : nowMs;
  lastResolved = { ...result, modeId, at: new Date(nowMs).toISOString(), changedAtMs };
  return lastResolved;
}

export function getLastResolvedPlan() {
  return lastResolved;
}

// Test/diagnostic hook.
export function __resetAdaptiveState() {
  demandEma = null;
  lastResolved = null;
  competitiveLullSince = null;
}
