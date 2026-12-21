import { isStaleSample } from "./inventory.js";
import { createRefreshGate, monitoringState, setMarkup } from "./render-state.js";
import { state, TELEMETRY_STABLE_PAINT_DELAY_MS } from "./app-state.js";
import { SESSION_ID, superseded, api, handleSuperseded } from "./app-session.js";
import { $, showToast, isRendered } from "./app-dom.js";
import { renderNetworkQuality } from "./network-quality.js";
import { render, renderHardwareProfileRow, renderTelemetry, updateHistory, healthToneClass } from "./app-shell.js";

export { isRendered };

export function renderConnectionStatus() {
  const connection = monitoringState({
    receivedAt: state.lastUpdateAt,
    failed: state.connectionFailed,
    cached: Boolean(state.status && isStaleSample(state.status.telemetry, Date.now())),
    observerRunning: state.status?.observer?.running,
    superseded
  });
  const monitorOnly = Boolean(state.status?.app?.monitorOnly);
  $("modePanel").inert = monitorOnly;
  if (monitorOnly && connection.kind === "paused") {
    connection.label = "Monitoring only";
    connection.readings = "Live";
    connection.message = "Controls, automation and advanced diagnostics paused.";
  }
  const service = $("serviceStatus");
  const previousKind = service.dataset.state;
  service.dataset.state = connection.kind;
  setMarkup(service, `<i aria-hidden="true"></i>${connection.label}`);
  const badge = $("telemetryFreshness");
  badge.dataset.state = connection.kind;
  setMarkup(badge, `<i aria-hidden="true"></i>${connection.readings}`);
  const notice = $("connectionNotice");
  notice.hidden = !connection.message;
  if ($("connectionMessage").textContent !== connection.message) $("connectionMessage").textContent = connection.message;
  const retry = $("connectionRetry");
  retry.hidden = !connection.retry;
  retry.disabled = state.refreshing || state.busy || superseded;
  const retryLabel = state.refreshing ? "Checking..." : "Retry connection";
  if (retry.textContent !== retryLabel) retry.textContent = retryLabel;
  const health = state.status?.policy?.health;
  if (health) {
    const current = connection.kind === "live" || connection.kind === "paused";
    const label = monitorOnly && health.reasons?.[0] === "No active network adapter was detected." ? "Limited" : current ? health.state : `Last: ${health.state}`;
    if ($("healthText").textContent !== label) $("healthText").textContent = label;
    $("healthText").style.color = current ? healthToneClass(health.tone) : "var(--muted)";
    $("healthIcon").style.color = current ? healthToneClass(health.tone) : "var(--muted)";
  }
  if (state.status && previousKind !== connection.kind) {
    renderHardwareProfileRow(state.status);
    renderNetworkQuality($("networkMeter"), state.status, { monitoringAvailable: connection.kind === "live" || connection.kind === "paused" });
  }
}

export function ingestStatus(status) {
  if (!status?.policy?.mode || !status.policy.health || !status.policy.priority || !status.telemetry) {
    throw new Error("Monitoring returned an incomplete update. Last readings were retained.");
  }
  const previousMode = state.status?.state?.modeId;
  const activeMode = status.state?.modeId || "balanced";
  cancelTelemetryAnimation();
  state.status = status;
  state.powerControlUncertain = false;
  state.visualTelemetry = cloneData(status.telemetry || null);
  state.lastUpdateAt = Date.now();
  state.connectionFailed = false;
  if (previousMode && previousMode !== activeMode) {
    state.modeStartedAt = Date.now();
  }
  const knownModeIds = new Set((status.modes || []).map((mode) => mode.id));
  if (!state.modeSelectionDirty || state.selectedModeId === activeMode || !knownModeIds.has(state.selectedModeId)) {
    state.selectedModeId = activeMode;
    state.modeSelectionDirty = false;
  }
  updateHistory(status);
  render();
}

const refresh = createRefreshGate(async (options = {}) => {
  state.refreshing = true;
  renderConnectionStatus();
  try {
    ingestStatus(await api(options.requireFresh ? "/api/status?fresh=1" : "/api/status"));
  } catch (error) {
    state.connectionFailed = true;
    throw error;
  } finally {
    state.refreshing = false;
    renderConnectionStatus();
  }
});

export function liveSensorValue(value) {
  return value !== null && value !== undefined && value !== "" ? value : undefined;
}

export function cloneData(value) {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // Fall through to JSON clone for plain telemetry objects.
    }
  }
  return JSON.parse(JSON.stringify(value));
}

export function visualStatusFromTelemetry(telemetry) {
  return state.status ? { ...state.status, telemetry: telemetry || state.status.telemetry || {} } : null;
}

export function cancelTelemetryAnimation() {
  window.clearTimeout(state.telemetryAnimation?.timer);
  if (state.telemetryAnimation?.frame) {
    window.cancelAnimationFrame(state.telemetryAnimation.frame);
  }
  state.telemetryAnimation = null;
}

export function animateTelemetryTo(targetTelemetry) {
  if (!targetTelemetry || typeof window.requestAnimationFrame !== "function") {
    state.visualTelemetry = cloneData(targetTelemetry);
    renderTelemetry();
    return;
  }
  const target = cloneData(targetTelemetry);
  cancelTelemetryAnimation();
  const animation = {
    target,
    timer: null,
    frame: null
  };
  state.telemetryAnimation = animation;
  const step = () => {
    if (state.telemetryAnimation !== animation) {
      return;
    }
    state.visualTelemetry = animation.target;
    renderTelemetry(visualStatusFromTelemetry(state.visualTelemetry));
    state.telemetryAnimation = null;
  };
  animation.timer = window.setTimeout(() => {
    animation.frame = window.requestAnimationFrame(step);
  }, TELEMETRY_STABLE_PAINT_DELAY_MS);
}

export function mergeLiveSensorSample(telemetry, sensors) {
  if (!telemetry || !sensors || typeof sensors !== "object") {
    return;
  }
  if (sensors.temperatures && typeof sensors.temperatures === "object") {
    const incoming = {};
    [
      "cpuC", "cpuSource", "systemC", "systemSource",
      "memoryC", "memorySource", "memoryName",
      "gpuMemoryC", "gpuMemorySource",
      "librarySource", "libraryError"
    ].forEach((key) => {
      const value = liveSensorValue(sensors.temperatures[key]);
      if (value !== undefined) incoming[key] = value;
    });
    telemetry.temperatures = { ...(telemetry.temperatures || {}), ...incoming };
  }
  if (sensors.fans && typeof sensors.fans === "object" && !Array.isArray(sensors.fans)) {
    const current = telemetry.fans && typeof telemetry.fans === "object" && !Array.isArray(telemetry.fans)
      ? telemetry.fans
      : {};
    const rpm = fanRows(sensors.fans.rpm);
    const controls = fanRows(sensors.fans.controls);
    const currentRows = fanRows(current.rpm).length + fanRows(current.controls).length;
    // An empty fast sample keeps the last capture. Any speed or control row replaces both lists.
    if (rpm.length + controls.length === 0 && currentRows > 0) {
      telemetry.fans = {
        ...current,
        liveSampledAt: sensors.capturedAt || sensors.at || current.liveSampledAt || null
      };
      return;
    }
    const speeds = rpm
      .map((row) => Number(row.rpm))
      .filter((value) => Number.isFinite(value) && value > 0);
    telemetry.fans = {
      ...current,
      ...sensors.fans,
      rpm,
      controls,
      count: rpm.length,
      controlCount: controls.length,
      maxRpm: speeds.length ? Math.max(...speeds) : null,
      averageRpm: speeds.length
        ? Math.round(speeds.reduce((sum, value) => sum + value, 0) / speeds.length)
        : null,
      available: rpm.length + controls.length > 0,
      status: rpm.length + controls.length > 0 ? "available" : "unavailable",
      liveSampledAt: sensors.capturedAt || sensors.at || null
    };
  }
}

function fanRows(value) {
  if (Array.isArray(value)) return value.filter((row) => row && typeof row === "object");
  if (value && typeof value === "object") return [value];
  return [];
}

// Fast-tier SSE samples: cheap CPU/RAM/GPU readings merged into the cached
// status so telemetry tiles track near-live without a full status payload.
export function ingestFastSample(sample) {
  if (!state.status?.telemetry) {
    return;
  }
  const telemetry = state.status.telemetry;
  telemetry.capturedAt = sample.at || telemetry.capturedAt;
  telemetry.system = telemetry.system || {};
  if (sample.cpuLoadPct !== null && sample.cpuLoadPct !== undefined) {
    telemetry.system.cpuLoadPct = sample.cpuLoadPct;
  }
  if (sample.ramUsedPct !== null && sample.ramUsedPct !== undefined) {
    telemetry.system.ramUsedPct = sample.ramUsedPct;
    telemetry.system.ramFreeGB = sample.ramFreeGB;
    telemetry.system.ramTotalGB = sample.ramTotalGB;
  }
  if (sample.gpu) {
    telemetry.gpu = { ...(telemetry.gpu || {}), ...sample.gpu };
  }
  mergeLiveSensorSample(telemetry, sample.sensors);
  state.lastUpdateAt = Date.now();
  state.connectionFailed = false;
  renderConnectionStatus();
  updateHistory(state.status);
  animateTelemetryTo(telemetry);
  $("captureTime").textContent = `Last Updated: ${new Date(telemetry.capturedAt).toLocaleTimeString()}`;
}

export async function discoverWorkloadSilently() {
  if (state.status?.app?.monitorOnly || state.workloadDiscovery) return;
  try {
    state.workloadDiscovery = await api("/api/workload/discover");
    render();
  } catch {
    // Discovery is noncritical for the cockpit render.
  }
}
// Live transport: SSE first (push, near-live, cheap), with a stale-data
// watchdog that falls back to a one-shot poll. The stream is closed while the
// tab is hidden so a background dashboard costs the machine nothing.
let stream = null;

export function openStream() {
  if (superseded || stream || document.hidden || typeof EventSource === "undefined") {
    return;
  }
  stream = new EventSource(`/api/stream?sid=${encodeURIComponent(SESSION_ID)}`);
  stream.addEventListener("status", (event) => {
    try {
      ingestStatus(JSON.parse(event.data));
    } catch {
      // Ignore malformed frames; the watchdog will recover.
    }
  });
  stream.addEventListener("fast", (event) => {
    try {
      ingestFastSample(JSON.parse(event.data));
    } catch {
      // Ignore malformed frames.
    }
  });
  stream.addEventListener("superseded", () => {
    handleSuperseded("A newer window opened and took control. This window is now inactive.");
  });
  stream.addEventListener("error", () => {
    state.connectionFailed = true;
    renderConnectionStatus();
  });
}

export function closeStream() {
  if (stream) {
    stream.close();
    stream = null;
  }
}

export { refresh };
