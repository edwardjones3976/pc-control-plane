// ml-executor.js - autonomous execution layer for the Level 5 governor.
//
// Promotes the governor from a verified SHADOW loop into a live EXECUTOR. Each
// cycle it decides whether to actually own and dispatch the governor's selected
// safe action through its registered deterministic handler, records the live
// execution for outcome verification, and applies SUPPRESS-ONLY prevention from
// verified evidence.
//
// Hard boundaries (do not relax — safety contract + LEARNING_SAFETY_RULES):
//   * It NEVER invents actions; it only owns actions the governor already ranked
//     and the deterministic action registry already maps to an existing handler.
//   * It gains NO new authority. The handlers keep every one of their own gates
//     (band/thermal/pressure/cooldown/backoff); this layer cannot loosen them.
//   * The deterministic SAFETY FLOOR (thermal/band power convergence, crash and
//     critical-thermal downshifts) always runs underneath, independent of this
//     layer, and is never gated, delayed, or owned by it.
//   * Prevention is suppress-only: verified evidence may make the executor MORE
//     cautious (hold a discretionary action that repeatedly worsened), never more
//     aggressive, and never on the safety floor.
//   * A kill switch (the `mlExecution` automation) and Panic Restore disable it
//     instantly, reverting to the pure deterministic self-heal.

export const ML_EXECUTOR_SCHEMA = "pc-control-plane-ml-executor/v1";

// Minimum gap between recorded autonomous executions. This is ON TOP of each
// handler's own cooldown, never instead of it.
export const ML_EXECUTOR_COOLDOWN_MS = 8000;

// A verified prevention candidate is strong enough to SUPPRESS its action only
// when the shadow/verify loop saw it repeatedly worsen outcomes (medium+
// confidence "delay-or-require-stronger-evidence"). Suppress-only by construction.
function suppressingCandidate(decisionLedger = {}, actionId) {
  const list = Array.isArray(decisionLedger?.preventionCandidates) ? decisionLedger.preventionCandidates : [];
  return list.find((c) =>
    c &&
    c.actionId === actionId &&
    c.treatment === "delay-or-require-stronger-evidence" &&
    (c.confidence === "medium" || c.confidence === "high")
  ) || null;
}

export function mlPreventionSuppressed(decisionLedger, actionId) {
  return Boolean(suppressingCandidate(decisionLedger, actionId));
}

// Pure decision: should the executor act this cycle, and how? No I/O, no module
// state — unit-testable.
export function planMlExecution({
  gate = {},
  automations = {},
  state = {},
  decisionLedger = {},
  nowMs = Date.now(),
  lastExecMs = 0
} = {}) {
  const enabled = automations?.mlExecution !== false;          // default ON
  const autoSafe = state?.autonomy === "auto-safe";
  const active = enabled && autoSafe;
  const actionId = String(gate?.actionId || "observe.verify");
  const handler = gate?.handler || null;
  const eligible = Boolean(gate?.eligible);
  const cooldownMs = Math.max(0, Number(automations?.mlExecutionCooldownMs) || ML_EXECUTOR_COOLDOWN_MS);
  const cooldownPassed = nowMs - Number(lastExecMs || 0) >= cooldownMs;
  const selectedSuppressed = active && mlPreventionSuppressed(decisionLedger, actionId);

  // The executor RECORDS a live execution for an eligible, evidence-backed,
  // non-suppressed selected action once off cooldown. The handler still runs its
  // own gates; this is the governor explicitly OWNING the decision, not new power.
  const executeSelected = active && eligible && cooldownPassed && !selectedSuppressed;

  // Discretionary relief may be held by verified prevention while the executor is
  // active (suppress-only). The deterministic safety floor is never suppressed.
  const suppressRamRelief = active && mlPreventionSuppressed(decisionLedger, "relief.ram");
  const suppressCpuRelief = active && mlPreventionSuppressed(decisionLedger, "relief.cpu");
  const suppressNetworkDiagnosis = active && mlPreventionSuppressed(decisionLedger, "diagnose.network");
  const suppressGpuRelief = active && mlPreventionSuppressed(decisionLedger, "relief.gpu");

  let status;
  if (!enabled) status = "disabled";
  else if (!autoSafe) status = "idle";
  else if (selectedSuppressed) status = "prevention-hold";
  else if (executeSelected) status = "executing";
  else if (eligible && !cooldownPassed) status = "cooldown";
  else status = "monitoring";

  const reason = !enabled
    ? "Autonomous executor is turned off (kill switch); deterministic self-heal still runs."
    : !autoSafe
      ? "Autonomy is not auto-safe; executor idle."
      : selectedSuppressed
        ? `Holding ${actionId}: verified prevention flagged it as recently worsening.`
        : executeSelected
          ? `Executing ${actionId} via ${handler || "existing handler"} on verified evidence.`
          : eligible && !cooldownPassed
            ? "Within executor cooldown."
            : (gate?.evidence?.reason || "Waiting for verified evidence before autonomous execution.");

  return {
    schema: ML_EXECUTOR_SCHEMA,
    level: 5,
    enabled,
    active,
    status,
    actionId,
    handler,
    eligible,
    executeSelected,
    suppressRamRelief,
    suppressCpuRelief,
    suppressNetworkDiagnosis,
    suppressGpuRelief,
    evidence: gate?.evidence?.reason || null,
    reason
  };
}
