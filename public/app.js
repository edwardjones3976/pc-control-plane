import { createControlClient } from "./control-client.js";
import { state } from "./app-state.js";
import { SESSION_ID, superseded, initControlClient, setOnCloseStream, setOnRenderConnection } from "./app-session.js";
import { $, showToast, elapsedSince } from "./app-dom.js";
import { refresh, discoverWorkloadSilently, openStream, closeStream, renderConnectionStatus, cancelTelemetryAnimation } from "./app-status.js";
import { bindActions } from "./app-controls.js";

void createControlClient;
initControlClient();
setOnCloseStream(closeStream);
setOnRenderConnection(renderConnectionStatus);

bindActions();

document.addEventListener("visibilitychange", () => {
  if (superseded) return;
  if (document.hidden) {
    closeStream();
    cancelTelemetryAnimation();
  } else {
    refresh().catch(() => {});
    openStream();
  }
});

$("connectionRetry").addEventListener("click", () => refresh().catch(() => {}));
$("supersededRefresh")?.addEventListener("click", () => window.location.reload());

refresh()
  .then(() => discoverWorkloadSilently())
  .catch((error) => showToast(error.message));
openStream();

window.setInterval(() => {
  if (document.hidden || superseded) return;
  $("modeSince").textContent = elapsedSince(state.modeStartedAt);
  renderConnectionStatus();
}, 1000);

window.setInterval(() => {
  if (superseded) return;
  const stale = !state.lastUpdateAt || Date.now() - state.lastUpdateAt > 20000;
  if (!document.hidden && !state.busy && stale) refresh().catch(() => {});
}, 10000);
