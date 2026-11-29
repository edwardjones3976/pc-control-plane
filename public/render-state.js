// Keep stable DOM when a live sample does not change the displayed value.
const markup = new WeakMap();

export function monitoringState({ receivedAt = 0, failed = false, cached = false, observerRunning, superseded = false }, now = Date.now()) {
  if (superseded) return { kind: "inactive", label: "Inactive", readings: "Paused", message: "Another window has control.", retry: false };
  if (!receivedAt) return failed
    ? { kind: "offline", label: "Unavailable", readings: "No data", message: "Cannot reach PC Control Plane on this host. No readings yet — use Retry when the service is up.", retry: true }
    : { kind: "connecting", label: "Connecting", readings: "No data", message: "Connecting to PC Control Plane. First readings will appear here.", retry: false };
  if (failed) return { kind: "offline", label: "Reconnecting", readings: "Last readings", message: "Updates interrupted. Showing last readings only — current conditions are not confirmed. Retry to resume.", retry: true };
  if (now - receivedAt > 20000) return { kind: "stale", label: "Updates delayed", readings: "Last readings", message: "No recent updates. Showing last readings only — current conditions are not confirmed.", retry: true };
  if (cached) return { kind: "cached", label: "Connected", readings: "Cached", message: "Cached readings from the engine. Some sensors may lag current hardware state.", retry: true };
  if (observerRunning === false) return { kind: "paused", label: "Monitor paused", readings: "Received", message: "Connected, but the autonomous observer is paused.", retry: false };
  return { kind: "live", label: "Connected", readings: "Live", message: "", retry: false };
}

export function setMarkup(element, html) {
  if (!element || markup.get(element) === html) return false;
  element.innerHTML = html;
  markup.set(element, html);
  return true;
}

// A forced read queues behind a normal read, but concurrent callers share it.
export function createRefreshGate(read) {
  let active = null;
  let activeFresh = false;
  let queuedFresh = null;
  return function refresh({ requireFresh = false } = {}) {
    if (active) {
      if (!requireFresh || activeFresh) return active;
      if (!queuedFresh) {
        queuedFresh = active.catch(() => {}).then(() => {
          queuedFresh = null;
          return refresh({ requireFresh: true });
        });
      }
      return queuedFresh;
    }
    activeFresh = requireFresh;
    active = Promise.resolve().then(() => read({ requireFresh })).finally(() => {
      active = null;
      activeFresh = false;
    });
    return active;
  };
}
