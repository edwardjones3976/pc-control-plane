import { escapeHtml } from "./app-dom.js";

export function isStaleSample(telemetry, now) {
  const captured = Date.parse(telemetry?.capturedAt);
  return Boolean(telemetry?.stale || !Number.isFinite(captured) || Math.abs(now - captured) > 20_000);
}

export function profileFor(status) {
  return { ...status?.telemetry?.system, stale: isStaleSample(status?.telemetry, Date.now()) };
}

export function inventoryMarkup(profile, live) {
  const gb = n => Number.isFinite(n) ? n + " GB" : "Unavailable";
  const specs = [
    ["Processor", profile.cpuName || "Unavailable", profile.logicalProcessors ? profile.logicalProcessors + " logical processors" : ""],
    ["Memory", gb(profile.ramTotalGB), Number.isFinite(profile.ramFreeGB) ? gb(profile.ramFreeGB) + " free" : ""]
  ];
  return `<div class="hardware-profile-head"><h3>Local hardware</h3>
    <strong class="hardware-profile-badge">${live && !profile.stale ? "Current" : "Last sample"}</strong></div>
    <div class="hardware-profile-grid">${specs.map(([label, value, detail]) =>
      `<article class="hardware-profile-item"><small>${label}</small><strong>${escapeHtml(value)}</strong>
      <span>${escapeHtml(detail)}</span></article>`).join("")}</div>`;
}
