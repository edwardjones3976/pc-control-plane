import { defaultState, modes } from "./config.js";
import { normalizePowerControl } from "./power-adaptive.js";

export const defaultAutomations = Object.freeze({
  thermalProtection: true,
  crashRecovery: true,
  failureProactivePrevention: true,
  failureRemediation: true,
  failurePrevention: true,
  selfHeal: true,
  networkGuard: true,
  networkDiagnosis: true,
  powerGuard: true,
  memoryRelief: true,
  cpuRelief: true,
  gpuRelief: true,
  // Level 5 autonomous executor: the governor actively owns and records its safe
  mlExecution: true,
  offenderHandling: "observe-only",
  cooldownSeconds: 20,
  profileOnLaunch: "competitive"
});

export const fullTimeAutomationLocks = Object.freeze({
  thermalProtection: true,
  crashRecovery: true,
  failureProactivePrevention: true,
  failureRemediation: true,
  failurePrevention: true,
  selfHeal: true,
  networkGuard: true,
  networkDiagnosis: true,
  memoryRelief: true,
  cpuRelief: true,
  gpuRelief: true,
  powerGuard: true,
  offenderHandling: "observe-only",
  profileOnLaunch: "competitive"
});

export const automationValidators = {
  thermalProtection: (v) => typeof v === "boolean",
  crashRecovery: (v) => typeof v === "boolean",
  failureProactivePrevention: (v) => typeof v === "boolean",
  failureRemediation: (v) => typeof v === "boolean",
  failurePrevention: (v) => typeof v === "boolean",
  selfHeal: (v) => typeof v === "boolean",
  networkGuard: (v) => typeof v === "boolean",
  networkDiagnosis: (v) => typeof v === "boolean",
  powerGuard: (v) => typeof v === "boolean",
  memoryRelief: (v) => typeof v === "boolean",
  cpuRelief: (v) => typeof v === "boolean",
  gpuRelief: (v) => typeof v === "boolean",
  mlExecution: (v) => typeof v === "boolean",
  offenderHandling: (v) => v === "observe-only",
  cooldownSeconds: (v) => Number.isFinite(Number(v)) && Number(v) >= 10 && Number(v) <= 3600,
  profileOnLaunch: (v) => v === "none" || modes.some((mode) => mode.id === v)
};

export function normalizeAutomations(saved = {}) {
  const cooldown = Number(saved.cooldownSeconds);
  return {
    ...defaultAutomations,
    ...(Number.isFinite(cooldown) && cooldown >= 10 && cooldown <= 3600 ? { cooldownSeconds: cooldown } : {}),
    ...fullTimeAutomationLocks,
    // mlExecution is the one operator-toggleable automation: the autonomous
    // executor kill switch. A saved boolean overrides the default-on posture so
    // the executor can be disabled without touching the always-on safety guards.
    ...(typeof saved.mlExecution === "boolean" ? { mlExecution: saved.mlExecution } : {})
  };
}

export function normalizeRuntimeState(saved = {}) {
  return {
    ...defaultState,
    ...saved,
    learningInfluence: saved.learningInfluence !== false,
    powerControl: normalizePowerControl(saved.powerControl),
    pinned: false,
    autonomy: "auto-safe",
    automations: normalizeAutomations(saved.automations || {})
  };
}
