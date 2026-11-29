// convergence.js — invariant re-convergence (the "self-healing" half of the loop).
// Each observer tick compares the active mode's declared invariants against
// reality. If an external actor (Windows, vendor utility, manual powercfg)
// changed something, we re-apply it silently — bounded by a rate limit and a
// losing-fight backoff so we never enter a tug-of-war with another tool.
//
// Gates, in order: autonomy must be auto-safe, state must not be pinned, and
// the selfHeal automation toggle must be on. Every heal is audited and
// ledgered with a correlation id; repeated failure disables the invariant for
// a cooling-off period and warns instead of retrying forever.
import { appendLedgerEvent } from "./ledger.js";
import { currentPowerPlanName } from "./invariants.js";
import { resolveAdaptivePlan } from "./power-adaptive.js";
import { getMode } from "./policy.js";
import { appendAudit, setPowerPlanByName, readState, serializeModeControl } from "./system.js";

const MAX_HEALS_PER_HOUR = 4;
const LOSING_FIGHT_THRESHOLD = 3;
const POWER_PLAN_SETTLE_MS = 45 * 1000;
const DISABLE_MS_RATE_LIMIT = 60 * 60 * 1000;
const DISABLE_MS_LOSING_FIGHT = 2 * 60 * 60 * 1000;

const healState = {
  attempts: {}, // invariantId -> [timestamps]
  consecutiveFailures: {}, // invariantId -> count
  disabledUntil: {}, // invariantId -> timestamp
  lastDisableReason: {},
  lastExpected: null, // last adaptive target we converged toward
  lastPowerPlanHealAt: 0,
  lastPowerPlanHealExpected: null
};

function recentAttempts(id) {
  const cutoff = Date.now() - 60 * 60 * 1000;
  healState.attempts[id] = (healState.attempts[id] || []).filter((ts) => ts > cutoff);
  return healState.attempts[id];
}

function disableInvariant(id, ms, reason) {
  healState.disabledUntil[id] = Date.now() + ms;
  healState.lastDisableReason[id] = reason;
}

export function getConvergenceState() {
  return {
    attempts: Object.fromEntries(
      Object.entries(healState.attempts).map(([id, list]) => [id, list.length])
    ),
    consecutiveFailures: { ...healState.consecutiveFailures },
    disabledUntil: { ...healState.disabledUntil },
    lastDisableReason: { ...healState.lastDisableReason },
    lastPowerPlanHealAt: healState.lastPowerPlanHealAt,
    lastPowerPlanHealExpected: healState.lastPowerPlanHealExpected
  };
}

async function healPowerPlan({ expected, actual, modeLabel, reason = null }) {
  const id = "power-plan";
  const correlationId = `selfheal-${Date.now().toString(36)}`;

  // Intentional adaptation is not a tug-of-war: when the adaptive target itself
  // moves (load/thermals/learning changed), reset the anti-flap counters so a
  // normal 03 -> 04 -> 05 climb never trips the rate limit. The rate limit and
  // losing-fight backoff still apply when we keep re-applying the SAME target
  // because some external actor keeps reverting it.
  if (healState.lastExpected !== expected) {
    healState.attempts[id] = [];
    healState.consecutiveFailures[id] = 0;
    delete healState.disabledUntil[id];
    delete healState.lastDisableReason[id];
    healState.lastExpected = expected;
  }

  if ((healState.disabledUntil[id] || 0) > Date.now()) {
    return { id, healed: false, skipped: "cooling-off" };
  }

  if (
    healState.lastPowerPlanHealExpected === expected &&
    Date.now() - healState.lastPowerPlanHealAt < POWER_PLAN_SETTLE_MS
  ) {
    return { id, healed: false, skipped: "settling" };
  }

  const attempts = recentAttempts(id);
  if (attempts.length >= MAX_HEALS_PER_HOUR) {
    disableInvariant(id, DISABLE_MS_RATE_LIMIT, "rate-limit");
    await appendAudit({
      level: "warn",
      action: "selfheal.rate-limited",
      message: `Power plan drifted ${attempts.length + 1}x in an hour; something keeps changing it. Pausing self-heal for 60m.`,
      details: { expected, actual, attempts: attempts.length }
    });
    return { id, healed: false, skipped: "rate-limit" };
  }

  attempts.push(Date.now());
  const result = await setPowerPlanByName(expected, false);
  const healed = Boolean(result.ok);

  if (healed) {
    healState.consecutiveFailures[id] = 0;
    healState.lastPowerPlanHealAt = Date.now();
    healState.lastPowerPlanHealExpected = expected;
  } else {
    healState.consecutiveFailures[id] = (healState.consecutiveFailures[id] || 0) + 1;
    if (healState.consecutiveFailures[id] >= LOSING_FIGHT_THRESHOLD) {
      disableInvariant(id, DISABLE_MS_LOSING_FIGHT, "losing-fight");
      await appendAudit({
        level: "warn",
        action: "selfheal.losing-fight",
        message: `Re-applying the power plan failed ${LOSING_FIGHT_THRESHOLD}x in a row. Backing off for 2h — check for a conflicting tool.`,
        details: { expected, actual }
      });
    }
  }

  await appendAudit({
    level: healed ? "action" : "warn",
    action: "selfheal.power-plan",
    message: healed
      ? `Adaptive power: set "${expected}" for ${modeLabel} (was "${actual}")${reason ? ` — ${reason}` : ""}.`
      : `Adaptive power attempt failed: could not set "${expected}".`,
    details: { expected, actual, mode: modeLabel, reason, correlationId, result: result.message }
  });
  await appendLedgerEvent({
    correlationId,
    action: "selfheal.power-plan",
    status: healed ? "completed" : "failed",
    adapterId: "power-plan",
    adapterVersion: "2.0.0",
    message: `Converged power plan from "${actual}" to "${expected}".`,
    details: { expected, actual, mode: modeLabel, reason }
  });

  return { id, healed };
}

export function convergeInvariants(context) {
  return serializeModeControl(() => convergeCurrentInvariants(context));
}

async function convergeCurrentInvariants({ state, telemetry, policy = null, learning = null }) {
  const results = { healed: [], skipped: [] };
  const currentState = await readState();
  if (currentState.modeId !== state.modeId ||
      JSON.stringify(currentState.powerControl) !== JSON.stringify(state.powerControl)) {
    results.skipped.push({ id: "power-plan", skipped: "user-control-changed" });
    return results;
  }
  if (state.autonomy !== "auto-safe" || state.pinned) {
    return results;
  }
  if (state.automations?.selfHeal === false) {
    return results;
  }

  const mode = getMode(state.modeId);
  // The desired plan is the adaptive target (load + thermals + learning),
  // bounded by the mode's band — not a static per-mode constant. Self-heal
  // converges to THIS, which is also what makes intelligent escalation /
  // de-escalation happen autonomously.
  const resolved = resolveAdaptivePlan({ modeId: mode.id, telemetry, policy, learning });
  const expectedPower = resolved?.plan || mode.powerPlanName;
  const actualPower = currentPowerPlanName(telemetry);

  if (expectedPower && actualPower && expectedPower !== actualPower) {
    const outcome = await healPowerPlan({
      expected: expectedPower,
      actual: actualPower,
      modeLabel: mode.label,
      reason: resolved?.reason || null
    });
    (outcome.healed ? results.healed : results.skipped).push(outcome);
  }

  return results;
}
