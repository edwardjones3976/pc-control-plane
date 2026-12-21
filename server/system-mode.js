import { getMode, modeBandCeiling } from "./policy.js";
import { MODE_BANDS, isCompetitiveGamingSession, normalizePowerControl } from "./power-adaptive.js";
import { defaultAutomations } from "./system-automations.js";

export const OVERDRIVE_LOCK_MS = Number(process.env.PC_CONTROL_OVERDRIVE_LOCK_MS || 20 * 60 * 1000);
const OVERDRIVE_LOCK_SAFETY_SOURCES = new Set([
  "safety", "crash", "thermal", "failure", "panic", "restore", "recovery", "observer-safety"
]);
const OVERDRIVE_AGENT_SOURCES = new Set([
  "observer", "auto", "autonomous", "governor", "ml", "ml-executor", "ml-governor", "convergence", "self-heal"
]);
const MODE_SWITCH_STABILITY_DWELL_MS = Number(process.env.PC_CONTROL_MODE_SWITCH_STABILITY_DWELL_MS || 30 * 1000);
const MODE_SWITCH_STABILITY_CONFIRMATIONS = Math.max(1, Number(process.env.PC_CONTROL_MODE_SWITCH_STABILITY_CONFIRMATIONS || 2));
const REST_MODE_RETURN_DWELL_MS = Number(process.env.PC_CONTROL_REST_MODE_RETURN_DWELL_MS || 2 * 60 * 1000);
const REST_MODE_RETURN_CONFIRMATIONS = Math.max(2, Number(process.env.PC_CONTROL_REST_MODE_RETURN_CONFIRMATIONS || 3));

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function formatDurationSummary(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  if (value < 60_000) {
    return `${Math.max(1, Math.round(value / 1000))}s`;
  }
  if (value < 60 * 60_000) {
    return `${Math.round(value / 60_000)}m`;
  }
  return `${Math.round(value / (60 * 60_000))}h`;
}

export function overdriveLockDecision({
  currentModeId = null,
  armedAtIso = null,
  targetModeId = null,
  source = "user",
  nowMs = Date.now()
} = {}) {
  if (currentModeId !== "overdrive" || targetModeId === "overdrive") {
    return { blocked: false, remainingSeconds: 0, reason: "not leaving Overdrive" };
  }
  if (OVERDRIVE_LOCK_SAFETY_SOURCES.has(String(source))) {
    return { blocked: false, remainingSeconds: 0, safetyBypass: true, reason: "safety source bypasses the Overdrive hold" };
  }
  // The user is never blocked. Only autonomous actors are held.
  if (!OVERDRIVE_AGENT_SOURCES.has(String(source))) {
    return { blocked: false, remainingSeconds: 0, userChoice: true, reason: "user-initiated change is always allowed" };
  }
  const armedMs = Date.parse(armedAtIso || "");
  if (!Number.isFinite(armedMs)) {
    return { blocked: false, remainingSeconds: 0, reason: "no Overdrive arm timestamp" };
  }
  const elapsedMs = nowMs - armedMs;
  if (elapsedMs >= OVERDRIVE_LOCK_MS) {
    return { blocked: false, remainingSeconds: 0, reason: "Overdrive hold has expired" };
  }
  const remainingSeconds = Math.max(1, Math.ceil((OVERDRIVE_LOCK_MS - elapsedMs) / 1000));
  return {
    blocked: true,
    remainingSeconds,
    reason: `the autonomous system leaves user-selected Overdrive alone for ${Math.ceil(OVERDRIVE_LOCK_MS / 60000)} minutes`
  };
}

export function overdriveLockStatus(state = {}, nowMs = Date.now()) {
  if (state.modeId !== "overdrive" || !state.overdriveArmedAt) {
    return { active: false, remainingSeconds: 0 };
  }
  const armedMs = Date.parse(state.overdriveArmedAt);
  if (!Number.isFinite(armedMs)) {
    return { active: false, remainingSeconds: 0 };
  }
  const remainingMs = OVERDRIVE_LOCK_MS - (nowMs - armedMs);
  if (remainingMs <= 0) {
    return { active: false, remainingSeconds: 0, armedAt: state.overdriveArmedAt };
  }
  return {
    active: true,
    remainingSeconds: Math.ceil(remainingMs / 1000),
    armedAt: state.overdriveArmedAt,
    note: "Holds the autonomous system only — you can change mode at any time. Safety downshifts (crash, critical thermal, Strained) still override."
  };
}

export function safeAutoTarget(policy, currentModeId, automations = defaultAutomations) {
  // Safety downshifts come first. These may pull the user out of ANY mode,
  // including Overdrive, because crash/thermal pressure overrides user intent.
  if (automations.crashRecovery !== false && policy.crashRecovery?.nextMode) {
    return policy.crashRecovery.nextMode;
  }

  if (automations.thermalProtection !== false && policy.thermalState?.severity === "critical") {
    return currentModeId === "conservative" ? null : "conservative";
  }

  if (
    automations.failureRemediation !== false &&
    policy.failureRemediation?.safetyTargetMode &&
    policy.failureRemediation.safetyTargetMode !== currentModeId
  ) {
    return policy.failureRemediation.safetyTargetMode;
  }

  if (
    automations.crashRecovery !== false &&
    policy.failureWatchlist?.autoDownshift &&
    ["overdrive", "performance", "competitive"].includes(currentModeId)
  ) {
    return "balanced";
  }

  if (automations.thermalProtection !== false && policy.thermalState?.recommendedAction === "conservative-cooldown") {
    const foregroundPerformance = ["competitive", "performance"].includes(policy.priority?.modeHint);
    if (foregroundPerformance && ["overdrive", "performance", "competitive"].includes(currentModeId)) {
      return "balanced";
    }
    return "conservative";
  }

  if (policy.health.state === "Strained") {
    if (!automations.thermalProtection) {
      return null;
    }
    if (["overdrive", "performance", "competitive"].includes(currentModeId)) {
      return "balanced";
    }
    return null;
  }

  const lockedMode = normalizePowerControl(policy.powerControl).lockedMode;
  if (lockedMode) {
    // Emergency exit never automatically re-enters user-only Overdrive.
    return lockedMode === currentModeId ? null : lockedMode === "overdrive" ? "balanced" : lockedMode;
  }

  // Overdrive is user-only: once the user selects it, the autonomous system never
  // switches AWAY from it for workload reasons (only the safety downshifts above).
  if (currentModeId === "overdrive") {
    return null;
  }

  // Extended inactivity may enter Conservative (owner recover 2026-11-28). A mode
  // lock already returned above, so locked modes are never idle-switched.
  // Owner KEEP 2026-11-28: a selected power tier alone does not block idle enter.
  const posture = typeof policy.priority === "string" ? policy.priority : policy.priority?.posture;
  if (posture === "inactivity" && policy.suggestedMode === "conservative") {
    if (currentModeId === "conservative") {
      return null;
    }
    return "conservative";
  }

  // Ordinary workload selection never enters emergency-only Conservative.
  // Overdrive is user-only; an explicitly locked Conservative mode was handled above.
  const target = policy.suggestedMode === "conservative" ? "balanced" : policy.suggestedMode;
  if (policy.suggestedMode === "conservative" && target === currentModeId) return null;
  if (
    target &&
    target !== "overdrive" &&
    ["conservative", "balanced", "performance", "competitive", "agentic"].includes(target)
  ) {
    // Mode stickiness (rule 7c): stay in-band unless leaving is justified.
    if (target !== currentModeId && modeStaySuppressesSwitch(target, currentModeId, policy.priority)) {
      return null;
    }
    return target;
  }
  return null;
}

// Observer post-filter for non-safety targets. Emergency-only Conservative is
// rewritten to Balanced unless this tick is an extended-inactivity enter.
// Mode lock still nulls a conflicting target (including idle enters).
export function refineObserverAutoTarget(target, {
  modeId = null,
  powerControl = null,
  priority = null,
  safety = false
} = {}) {
  if (!target || safety) {
    return target;
  }
  const lockedMode = powerControl?.lockedMode ?? null;
  const lockTarget = lockedMode === "overdrive" && modeId !== "overdrive" ? "balanced" : lockedMode;
  if (lockTarget && target !== lockTarget) {
    return null;
  }
  if (target === "conservative" && lockedMode !== "conservative") {
    const inactivityEnter = priority?.posture === "inactivity";
    if (!inactivityEnter) {
      return "balanced";
    }
  }
  return target;
}

// Rest/homeostasis modes: their useful range is often inside every active workload
// mode's band, so leaving an active mode for one of these should be deliberate.
const REST_MODES = new Set(["balanced", "conservative"]);
const ACTIVE_WORKLOAD_MODES = new Set(["performance", "competitive", "agentic"]);

// Mode stickiness predicate (rule 7c). Returns true when an autonomous workload switch
// to `target` should be SUPPRESSED so the system stays in `currentModeId` and rides its
// bands. Safety/crash targets never reach here (they return earlier in safeAutoTarget).
function modeStaySuppressesSwitch(target, currentModeId, priority = {}) {
  const posture = typeof priority === "string" ? priority : priority?.posture;
  // Extended-inactivity sleep to Conservative is a legitimate "leave the mode" reason
  // (rule 7b) and is never suppressed.
  if (posture === "inactivity") {
    return false;
  }
  // Cooling targets must reach the band-first gate so the system can audit/use
  // the current mode's power band before escalating modes.
  if (posture === "cooling" || posture === "recovery") {
    return false;
  }
  // Only a drop toward a REST mode is a candidate for suppression. Switching INTO an
  // active workload mode (Performance / Competitive / Agentic), or climbing to a higher
  // ceiling, reflects a genuinely different/again-more-demanding workload and is allowed.
  if (!REST_MODES.has(target)) {
    return false;
  }
  // A stable Balanced/Desktop/Focal-work suggestion means the active workload is
  // gone. Let it pass into the mode-stability governor, which applies a longer
  // rest-return dwell to prevent quick flicker between modes.
  if (isRestModeReturnTarget({ priority, currentModeId, target })) {
    return false;
  }
  const currentCeiling = modeBandCeiling(currentModeId);
  const targetCeiling = modeBandCeiling(target);
  if (!Number.isFinite(currentCeiling) || !Number.isFinite(targetCeiling)) {
    return false;
  }
  // Suppress only when the current mode already reaches at least as high as the rest
  // target — so recovering UP out of Conservative to Balanced (a real capability gain)
  // is still permitted.
  return targetCeiling <= currentCeiling;
}

function isRestModeReturnTarget({ priority = {}, currentModeId = null, target = null } = {}) {
  if (target !== "balanced" || !ACTIVE_WORKLOAD_MODES.has(currentModeId)) {
    return false;
  }
  const modeHint = typeof priority === "string" ? null : priority?.modeHint;
  const posture = typeof priority === "string" ? priority : priority?.posture;
  if (posture === "cooling" || posture === "inactivity") {
    return false;
  }
  return modeHint === "balanced";
}

export function evaluateIdleReturnTarget({
  input = {},
  currentModeId = null,
  storedMode = null,
  policy = {}
} = {}) {
  if (!storedMode) {
    return { target: null, clear: false, overdriveBlocked: false, reason: "no idle return mode stored" };
  }
  if (input?.isExtendedIdle === true) {
    return { target: null, clear: false, overdriveBlocked: false, reason: "extended inactivity is still active" };
  }
  if (currentModeId !== "conservative") {
    return { target: null, clear: true, overdriveBlocked: false, reason: "system already left Conservative" };
  }
  const thermalAction = policy.thermalState?.recommendedAction || "none";
  const thermalSeverity = policy.thermalState?.severity || "ok";
  const thermalSafetyPressure =
    ["floor", "balanced-downshift", "conservative-cooldown"].includes(thermalAction) ||
    ["hot", "critical"].includes(thermalSeverity);
  if (
    policy.health?.state === "Strained" ||
    thermalSafetyPressure ||
    policy.priority?.posture === "cooling" ||
    policy.failureRemediation?.safetyTargetMode ||
    policy.failureWatchlist?.autoDownshift
  ) {
    return { target: null, clear: false, overdriveBlocked: false, reason: "safety or cooling pressure still owns the mode" };
  }
  if (storedMode === "overdrive") {
    return {
      target: "balanced",
      clear: true,
      overdriveBlocked: true,
      reason: "Overdrive is user-only; restoring Balanced instead"
    };
  }
  if (storedMode === "conservative") {
    return { target: null, clear: true, overdriveBlocked: false, reason: "stored mode is already Conservative" };
  }
  if (!["balanced", "performance", "competitive", "agentic"].includes(storedMode)) {
    return { target: null, clear: true, overdriveBlocked: false, reason: "stored mode is not auto-restorable" };
  }
  return { target: storedMode, clear: true, overdriveBlocked: false, reason: `input resumed; restoring ${getMode(storedMode).label}` };
}

export function sessionQualifiedTarget(interactiveDesktop, policy, currentModeId, automations, target) {
  if (interactiveDesktop || isSafetyAutoTarget(policy, currentModeId, automations, target)) return target;
  const lockedMode = normalizePowerControl(policy.powerControl).lockedMode;
  const emergency = policy.thermalState?.severity === "critical" ||
    policy.thermalState?.recommendedAction === "conservative-cooldown" ||
    policy.health?.state === "Strained" || policy.crashRecovery?.nextMode ||
    policy.failureRemediation?.safetyTargetMode || policy.failureWatchlist?.autoDownshift;
  // A signed-out worker may exit emergency saving without inferring a foreground workload.
  if (currentModeId === "conservative" && lockedMode !== "conservative" && !emergency) {
    return lockedMode && lockedMode !== "overdrive" ? lockedMode : "balanced";
  }
  return null;
}

export function isSafetyAutoTarget(policy, currentModeId, automations = defaultAutomations, target = null) {
  if (!target) {
    return false;
  }
  if (automations.crashRecovery !== false && policy.crashRecovery?.nextMode === target) {
    return true;
  }
  if (
    automations.crashRecovery !== false &&
    policy.failureWatchlist?.autoDownshift &&
    ["overdrive", "performance", "competitive"].includes(currentModeId) &&
    target === "balanced"
  ) {
    return true;
  }
  if (
    automations.failureRemediation !== false &&
    policy.failureRemediation?.safetyTargetMode === target
  ) {
    return true;
  }
  if (
    automations.thermalProtection !== false &&
    policy.thermalState?.severity === "critical" &&
    ["balanced", "conservative"].includes(target)
  ) {
    return true;
  }
  if (
    automations.thermalProtection !== false &&
    policy.thermalState?.recommendedAction === "conservative-cooldown" &&
    ["balanced", "conservative"].includes(target)
  ) {
    return true;
  }
  return (
    automations.thermalProtection !== false &&
    policy.health.state === "Strained" &&
    ["overdrive", "performance", "competitive"].includes(currentModeId) &&
    target === "balanced"
  );
}

export function evaluateModeSwitchStability(previous = {}, {
  target = null,
  currentModeId = null,
  isSafety = false,
  nowMs = Date.now(),
  dwellMs = MODE_SWITCH_STABILITY_DWELL_MS,
  minConfirmations = MODE_SWITCH_STABILITY_CONFIRMATIONS
} = {}) {
  if (!target || target === currentModeId) {
    return { allow: false, reason: "no mode change needed", pending: null };
  }
  if (isSafety) {
    return { allow: true, reason: "safety target bypasses stability dwell", pending: null };
  }
  const priorTarget = previous?.target || null;
  const priorSince = Date.parse(previous?.since || "");
  const startedAtMs = priorTarget === target && Number.isFinite(priorSince) ? priorSince : nowMs;
  const confirmations = priorTarget === target ? Math.max(1, Number(previous?.confirmations || 0)) + 1 : 1;
  const pending = {
    target,
    since: new Date(startedAtMs).toISOString(),
    confirmations
  };
  const elapsedMs = Math.max(0, nowMs - startedAtMs);
  const dwellComplete = elapsedMs >= Math.max(0, Number(dwellMs) || 0);
  const confirmationsComplete = confirmations >= Math.max(1, Number(minConfirmations) || 1);
  if (dwellComplete && confirmationsComplete) {
    return {
      allow: true,
      reason: "target remained stable",
      pending,
      elapsedMs,
      confirmations
    };
  }
  const waitReason = !dwellComplete
    ? `waiting ${formatDurationSummary(Math.max(0, (Number(dwellMs) || 0) - elapsedMs)) || "briefly"} for a stable target`
    : `waiting for ${Math.max(0, (Number(minConfirmations) || 1) - confirmations)} more confirmation(s)`;
  return {
    allow: false,
    reason: waitReason,
    pending,
    elapsedMs,
    confirmations
  };
}

export function modeSwitchStabilityConfig({
  policy = {},
  currentModeId = null,
  target = null,
  isSafety = false
} = {}) {
  const restReturn = !isSafety && isRestModeReturnTarget({
    priority: policy.priority,
    currentModeId,
    target
  });
  return {
    restReturn,
    dwellMs: restReturn ? REST_MODE_RETURN_DWELL_MS : MODE_SWITCH_STABILITY_DWELL_MS,
    minConfirmations: restReturn ? REST_MODE_RETURN_CONFIRMATIONS : MODE_SWITCH_STABILITY_CONFIRMATIONS
  };
}

// A narrower predicate: targets driven by a genuine crash / failure / hardware-
// danger signal (NOT thermal/Strained). Gaming supremacy supersedes the thermal
// mode switch (the power floor sheds heat inside Competitive instead), but it
// never suppresses a crash/failure downshift — those still move the mode.
function isCrashOrFailureTarget(policy, currentModeId, automations = defaultAutomations, target = null) {
  if (!target) {
    return false;
  }
  if (automations.crashRecovery !== false && policy.crashRecovery?.nextMode === target) {
    return true;
  }
  if (automations.failureRemediation !== false && policy.failureRemediation?.safetyTargetMode === target) {
    return true;
  }
  return (
    automations.crashRecovery !== false &&
    policy.failureWatchlist?.autoDownshift &&
    ["overdrive", "performance", "competitive"].includes(currentModeId) &&
    target === "balanced"
  );
}

// Competitive mode authority:
// confirmed play owns the mode while the in-mode 02-05 band handles ordinary load,
// hot readings, and unrelated advisories. Safety still exits for a correlated crash,
// a real remediation downshift, or critical heat confirmed across three observer
// samples after the Competitive band has reached its cooling floor.
const GAMING_CRITICAL_SUSTAINED_TICKS = 3;

export function evaluateCompetitiveModeAuthority({
  currentModeId = null,
  target = null,
  telemetry = {},
  policy = {},
  automations = defaultAutomations,
  criticalStreak = 0,
  resolvedPlan = null
} = {}) {
  const priorityConfirmsGame = policy?.priority?.modeHint === "competitive";
  const identifiedForegroundGame = Boolean(
    policy?.priority?.game ||
    telemetry?.game?.confirmed?.foreground === true
  );
  const activeGame =
    priorityConfirmsGame ||
    identifiedForegroundGame ||
    isCompetitiveGamingSession(currentModeId, telemetry);

  if (!activeGame) {
    return { target, activeGame: false, held: false, recovering: false, reason: "no active competitive game" };
  }

  const crashOrFailurePressure =
    isCrashOrFailureTarget(policy, currentModeId, automations, target) ||
    (automations.crashRecovery !== false && Boolean(policy?.crashRecovery?.nextMode)) ||
    (automations.failureRemediation !== false && Boolean(policy?.failureRemediation?.safetyTargetMode)) ||
    (automations.crashRecovery !== false && Boolean(policy?.failureWatchlist?.autoDownshift));
  if (crashOrFailurePressure) {
    return {
      target,
      activeGame: true,
      held: false,
      recovering: false,
      safetyRelease: true,
      reason: "correlated crash or failure remediation owns the mode"
    };
  }

  const critical = automations.thermalProtection !== false && policy?.thermalState?.severity === "critical";
  if (critical) {
    // Never climb back into Competitive while the current reading is critical.
    if (currentModeId !== "competitive") {
      return { target, activeGame: true, held: false, recovering: false, reason: "critical heat blocks Competitive recovery" };
    }
    const sustained = Number(criticalStreak) >= GAMING_CRITICAL_SUSTAINED_TICKS;
    const floor = MODE_BANDS.competitive.floor;
    const planAvailable = resolvedPlan?.modeId === "competitive" && Number.isFinite(Number(resolvedPlan?.tier));
    const bandAtFloor = !planAvailable || Number(resolvedPlan.tier) <= floor;
    if (sustained && bandAtFloor) {
      return {
        target,
        activeGame: true,
        held: false,
        recovering: false,
        safetyRelease: true,
        reason: "critical heat persisted at the Competitive cooling floor"
      };
    }
    return {
      target: null,
      activeGame: true,
      held: Boolean(target && target !== currentModeId),
      recovering: false,
      reason: sustained
        ? "critical heat is confirmed; waiting for the Competitive band to reach its cooling floor"
        : `confirming critical heat (${Math.max(0, Number(criticalStreak) || 0)}/${GAMING_CRITICAL_SUSTAINED_TICKS}) while the Competitive band cools first`
    };
  }

  if (currentModeId === "competitive") {
    return {
      target: target && target !== currentModeId ? null : target,
      activeGame: true,
      held: Boolean(target && target !== currentModeId),
      recovering: false,
      reason: "active game owns Competitive; ordinary pressure stays inside its power band"
    };
  }

  if (priorityConfirmsGame || identifiedForegroundGame) {
    return {
      target: "competitive",
      activeGame: true,
      held: false,
      recovering: currentModeId !== "competitive",
      reason: "confirmed active game restores Competitive through the normal stability gate"
    };
  }

  return { target, activeGame: true, held: false, recovering: false, reason: "game context is not strong enough to restore Competitive" };
}
