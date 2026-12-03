import { state } from "./app-state.js";
import { api, superseded } from "./app-session.js";
import { $, showToast } from "./app-dom.js";
import { refresh } from "./app-status.js";
import { renderSimulation } from "./app-why.js";
import {
  render,
  setBusy,
  applyControlAvailability,
  savePowerControl,
  previewOrApplyPanicRestore,
  renderPolicySurface,
  renderDryRunDiff,
  renderMlLearnerPanel,
  openSystemMap,
  closeSystemMap,
  markGame,
  renderV2Panels,
  hasStoppableActions,
  renderAudit,
  renderAuditChips,
  applyViewMode,
  renderTables
} from "./app-shell.js";

export async function doAction(label, callback) {
  try {
    setBusy(true);
    const result = await callback();
    showToast(result.message || `${label} complete.`);
    try {
      await refresh({ requireFresh: true });
    } catch {
      showToast(`${result.message || `${label} complete.`} Monitoring could not refresh. Check status before repeating the action.`);
    }
  } catch (error) {
    showToast(`${label} failed: ${error.message}`);
  } finally {
    setBusy(false);
  }
}

export function mergeDiagnosticTrapResult(result) {
  if (!state.status || !result?.status) {
    return;
  }
  state.status.v2 = {
    ...(state.status.v2 || {}),
    diagnosticTraps: result.status
  };
  render();
}

export function selectedOrSuggestedMode() {
  if (state.modeSelectionDirty && state.selectedModeId) {
    return state.selectedModeId;
  }
  return state.status?.policy?.suggestedMode || state.status?.state?.modeId || "balanced";
}

export function executablePlanActions(plan) {
  return (plan?.plannedActions || []).filter((action) => action.mutation && action.status === "planned");
}

export function planCanApply(plan) {
  return Boolean(plan?.correlationId && !plan.refusalReasons?.length && executablePlanActions(plan).length > 0);
}

export function planMatchesMode(plan, modeId) {
  return Boolean(plan?.targetMode?.id && plan.targetMode.id === modeId);
}

export function summarizePlanReadiness(plan) {
  if (plan?.refusalReasons?.length) {
    return `Plan refused: ${plan.refusalReasons[0]?.message || "resolve refusal reasons and re-run dry run."}`;
  }
  const executableCount = executablePlanActions(plan).length;
  if (!executableCount) {
    return "No executable changes; advisory items only.";
  }
  return `Plan ready: ${executableCount} executable change${executableCount === 1 ? "" : "s"}. Apply within 5 minutes.`;
}

export function bindActions() {
  $("lockModeControl")?.addEventListener("change", (event) => {
    const { checked, dataset } = event.currentTarget;
    savePowerControl({ locked: checked }, dataset.modeId);
  });
  $("automaticPowerControl")?.addEventListener("click", (event) => {
    savePowerControl({ tier: null }, event.currentTarget.dataset.modeId);
  });
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-power-tier]");
    if (button && !button.disabled) savePowerControl({ tier: Number(button.dataset.powerTier) }, button.dataset.modeId);
  });
  // What-if simulator toggle.
  $("simulateButton")?.addEventListener("click", () => { renderSimulation(); });
  $("gameMarkNot")?.addEventListener("click", () => { markGame("not-game"); });
  $("gameMarkIs")?.addEventListener("click", () => { markGame("game"); });
  $("applySuggestedModeButton").addEventListener("click", () =>
    doAction("Apply mode", async () => {
      const modeId = selectedOrSuggestedMode();
      const result = await api("/api/mode", {
        method: "POST",
        body: JSON.stringify({ modeId, dryRun: false })
      });
      state.dryRunPlan = null;
      state.selectedModeId = modeId;
      state.modeSelectionDirty = false;
      renderV2Panels();
      return result;
    })
  );
  $("defaultModeButton").addEventListener("click", () =>
    doAction("Default mode", () =>
      api("/api/mode", { method: "POST", body: JSON.stringify({ modeId: "balanced", dryRun: false }) })
        .then((result) => {
          state.dryRunPlan = null;
          state.selectedModeId = "balanced";
          state.modeSelectionDirty = false;
          renderV2Panels();
          return result;
        })
    )
  );
  $("restoreButton").addEventListener("click", () =>
    doAction("Restore all", () => previewOrApplyPanicRestore("Confirm Restore"))
  );
  $("stopActionsButton").addEventListener("click", () =>
    doAction("Stop active actions", async () => {
      if (!hasStoppableActions(state.status)) {
        return Promise.resolve({ ok: true, message: "No active reversible actions to stop." });
      }
      return previewOrApplyPanicRestore("Stop Active Actions again");
    })
  );
  $("releaseRamButton")?.addEventListener("click", () =>
    doAction("Release RAM", () =>
      api("/api/memory/release", { method: "POST", body: JSON.stringify({ dryRun: false }) })
        .then((result) => ({
          ok: result.ok !== false,
          message: result.summary || (result.error ? `RAM release failed: ${result.error}` : "RAM release complete.")
        }))
    )
  );
  $("relieveCpuButton")?.addEventListener("click", () =>
    doAction("Soft CPU relief", () =>
      api("/api/cpu/relieve", { method: "POST", body: JSON.stringify({ dryRun: false }) })
        .then((result) => ({
          ok: result.ok !== false,
          message: result.summary || (result.error ? `CPU relief failed: ${result.error}` : "CPU relief complete.")
        }))
    )
  );
  $("networkDiagnoseButton")?.addEventListener("click", () =>
    doAction("Network diagnose", () =>
      api("/api/network/diagnose", { method: "POST", body: JSON.stringify({ dryRun: false }) })
        .then((result) => ({
          ok: result.ok !== false,
          message: result.message || "Network diagnosis complete."
        }))
    )
  );
  $("relieveGpuButton")?.addEventListener("click", () =>
    doAction("GPU relief", () =>
      api("/api/gpu/relieve", { method: "POST", body: JSON.stringify({ dryRun: false }) })
        .then((result) => ({
          ok: result.ok !== false,
          message: result.message || "GPU relief requested."
        }))
    )
  );
  $("applyPlanButton").addEventListener("click", () =>
    doAction("Apply plan", () => {
      if (!state.dryRunPlan?.correlationId) {
        return Promise.resolve({ ok: false, message: "Create a fresh plan preview before applying a plan." });
      }
      if (!planCanApply(state.dryRunPlan)) {
        return Promise.resolve({ ok: true, message: summarizePlanReadiness(state.dryRunPlan) });
      }
      return api("/api/actions/apply", {
        method: "POST",
        body: JSON.stringify({ correlationId: state.dryRunPlan.correlationId })
      }).then((result) => {
        state.dryRunPlan = null;
        renderV2Panels();
        return result;
      });
    })
  );
  $("stressButton").addEventListener("click", () =>
    doAction("Stress investigation", () =>
      api("/api/diagnostics/stress-investigation", {
        method: "POST",
        body: JSON.stringify({ seconds: 6 })
      }).then((result) => {
        state.stressReport = result;
        showToast(`Stress check: ${result.health?.state || "complete"} / ${result.priority?.label || "unknown"}`);
        return { ok: true, message: "Stress investigation complete." };
      })
    )
  );
  $("exportLogButton").addEventListener("click", () => {
    window.open("/api/audit?days=6&format=readable", "_blank", "noopener");
  });
  $("systemMapButton")?.addEventListener("click", () => {
    openSystemMap();
  });
  $("systemMapClose")?.addEventListener("click", () => {
    closeSystemMap();
  });
  $("systemMapOverlay")?.addEventListener("click", (event) => {
    if (event.target === $("systemMapOverlay")) {
      closeSystemMap();
    }
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("systemMapOverlay")?.hidden) {
      closeSystemMap();
    }
  });
  $("clearAuditButton").addEventListener("click", () => {
    localStorage.setItem("auditClearedBefore", String(Date.now()));
    state.expandedAudit = null;
    state.auditOpenGroups = new Set();
    state.auditGroupsInitialized = false;
    renderAudit();
    showToast("Audit view cleared. The on-disk ledger stays intact; new entries will appear as they happen.");
  });
  $("auditFilter").addEventListener("change", () => {
    state.expandedAudit = null;
    state.auditOpenGroups = new Set();
    state.auditGroupsInitialized = false;
    renderAudit();
  });
  $("viewModeToggle")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-view-mode]");
    if (!button) return;
    state.viewMode = button.dataset.viewMode === "summary" ? "summary" : "cockpit";
    localStorage.setItem("pcControlPlaneViewMode", state.viewMode);
    applyViewMode();
  });
  renderAuditChips();
  $("auditGroups").addEventListener("click", (event) => {
    const groupButton = event.target.closest("[data-audit-group]");
    if (groupButton) {
      const label = groupButton.getAttribute("data-audit-group");
      if (state.auditOpenGroups.has(label)) {
        state.auditOpenGroups = new Set();
      } else {
        state.auditOpenGroups = new Set([label]);
      }
      state.expandedAudit = null;
      renderAudit();
      return;
    }
    const row = event.target.closest("[data-audit-index]");
    if (!row) {
      return;
    }
    const index = Number(row.getAttribute("data-audit-index"));
    state.expandedAudit = state.expandedAudit === index ? null : index;
    renderAudit();
  });
  $("offenderFooter").addEventListener("click", (event) => {
    if (!event.target.closest("#showAllOffenders")) {
      return;
    }
    state.showAllOffenders = !state.showAllOffenders;
    renderTables();
  });
  $("protectedRows").addEventListener("click", (event) => {
    const control = event.target.closest("[data-learning-decision]");
    if (!control) {
      return;
    }
    const action = control.getAttribute("data-learning-decision");
    const key = control.getAttribute("data-learning-key");
    doAction("Set learned app decision", () =>
      api("/api/learning/apps/decision", {
        method: "POST",
        body: JSON.stringify({ action, key, reason: "cockpit-ui" })
      })
    );
  });
  $("activeActions").addEventListener("click", (event) => {
    const elevatedControl = event.target.closest("[data-elevated-action]");
    if (elevatedControl) {
      const actionId = elevatedControl.getAttribute("data-elevated-action");
      doAction("Preview elevated action", () =>
        api("/api/action/elevated", {
          method: "POST",
          body: JSON.stringify({ actionId, dryRun: true })
        }).then((result) => ({
          ok: true,
          message: result.action?.script
            ? `Manual launcher: ${result.action.script}`
            : result.message
        }))
      );
      return;
    }
    if (!event.target.closest("[data-toggle-actions]")) {
      return;
    }
    state.showAllActions = !state.showAllActions;
    renderPolicySurface();
  });
}
