import { createControlClient } from "./control-client.js";
import { $ } from "./app-dom.js";

export const SESSION_ID = (window.crypto && window.crypto.randomUUID)
  ? window.crypto.randomUUID()
  : `s-${Date.now()}-${Math.random().toString(36).slice(2)}`;
localStorage.setItem("pcControlPlaneSessionId", SESSION_ID);

export let superseded = false;
export let api = null;
export let onCloseStream = null;
export let onRenderConnection = null;

export function setOnCloseStream(fn) {
  onCloseStream = typeof fn === "function" ? fn : null;
}

export function setOnRenderConnection(fn) {
  onRenderConnection = typeof fn === "function" ? fn : null;
}

export function handleSuperseded(message) {
  if (superseded) return;
  superseded = true;
  onCloseStream?.();
  onRenderConnection?.();
  const overlay = $("supersededOverlay");
  if (overlay) {
    const msg = overlay.querySelector(".superseded-msg");
    if (msg && message) msg.textContent = message;
    overlay.hidden = false;
  }
  document.body.classList.add("is-superseded");
  document.querySelectorAll("button, select, input").forEach((control) => {
    if (!control.closest("#supersededOverlay")) control.disabled = true;
  });
}

export function initControlClient() {
  api = createControlClient({ session: () => SESSION_ID, onSuperseded: handleSuperseded });
}
