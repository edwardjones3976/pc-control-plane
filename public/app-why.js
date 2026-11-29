import { state } from "./app-state.js";
import { api } from "./app-session.js";
import { $, escapeHtml } from "./app-dom.js";

export function renderWhy() {
  const explain = state.status?.explain;
  const headline = $("whyHeadline");
  const summary = $("whySummary");
  const holdsRoot = $("whyHolds");
  const triggersRoot = $("whyTriggers");
  if (!headline || !summary || !holdsRoot || !triggersRoot) return;

  if (!explain) {
    headline.textContent = "--";
    summary.textContent = "Waiting for the first decision.";
    holdsRoot.innerHTML = "";
    triggersRoot.innerHTML = "";
    return;
  }

  headline.textContent = explain.headline || "--";
  summary.textContent = explain.summary || "";

  const holds = Array.isArray(explain.holds) ? explain.holds : [];
  holdsRoot.innerHTML = holds.length
    ? holds
        .map(
          (hold) => `
        <div class="why-row ${hold.severity === "warn" ? "warn" : ""}">
          <span class="why-dot"></span>
          <span><strong>${escapeHtml(hold.label)}</strong><small>${escapeHtml(hold.detail)}</small></span>
          <span class="why-clears">${escapeHtml(hold.clearsBy || "")}</span>
        </div>`
        )
        .join("")
    : '<div class="why-row"><span class="why-dot ok"></span><span><strong>Nothing holding it</strong><small>Free to follow the evidence.</small></span></div>';

  const triggers = Array.isArray(explain.triggers) ? explain.triggers : [];
  const arrow = { up: "▲", down: "▼", mode: "⇄" };
  triggersRoot.innerHTML = triggers
    .map(
      (trigger) => `
      <div class="why-row">
        <span class="why-arrow ${trigger.direction}">${arrow[trigger.direction] || "•"}</span>
        <span><strong>${escapeHtml(trigger.what)}</strong><small>${escapeHtml(trigger.effect)}</small></span>
        <span class="why-clears">${escapeHtml(trigger.current || "")}</span>
      </div>`
    )
    .join("");

  // Overdrive 20-minute hold countdown.
  const countdown = $("overdriveCountdown");
  if (countdown) {
    const hold = holds.find((entry) => entry.id === "overdrive-hold");
    if (hold) {
      const match = /(\d+)m\s*(\d+)s/.exec(hold.detail || "");
      countdown.textContent = match ? `Overdrive held ${match[1]}m ${match[2]}s` : "Overdrive held";
      countdown.hidden = false;
    } else {
      countdown.hidden = true;
    }
  }
}

// Read-only what-if: ask the server to run the pure resolvers over hypothetical
// telemetry and show what the governor WOULD do. Nothing on the PC changes.
export async function renderSimulation() {
  const root = $("whySimulation");
  if (!root) return;
  if (!root.hidden) {
    root.hidden = true;
    return;
  }
  root.innerHTML = '<div class="why-row"><span class="why-dot"></span><span><strong>Simulating…</strong></span></div>';
  root.hidden = false;
  try {
    const result = await api("/api/simulate");
    const rows = (result.scenarios || [])
      .map(
        (entry) => `
        <div class="why-row sim">
          <span class="why-arrow mode">⇢</span>
          <span><strong>${escapeHtml(entry.label)}</strong><small>${escapeHtml(entry.mode.label)} · ${escapeHtml(entry.band.plan || "--")}</small></span>
        </div>`
      )
      .join("");
    root.innerHTML = `<div class="why-sim-note">${escapeHtml(result.note || "")}</div>${rows}`;
  } catch (error) {
    root.innerHTML = `<div class="why-row warn"><span class="why-dot"></span><span><strong>Simulation failed</strong><small>${escapeHtml(error.message)}</small></span></div>`;
  }
}
