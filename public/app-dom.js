export function $(id) {
  return document.getElementById(id);
}

export function isRendered(id) {
  return Boolean($(id)?.getClientRects().length);
}

export function icon(name) {
  const icons = {
    shield: '<svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-5"/></svg>',
    box: '<svg viewBox="0 0 24 24"><path d="m21 8-9-5-9 5 9 5 9-5Z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/></svg>',
    bolt: '<svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/></svg>',
    gauge: '<svg viewBox="0 0 24 24"><path d="M4 14a8 8 0 1 1 16 0"/><path d="M12 14l4-5"/><path d="M6 18h12"/><path d="M8 14h.01M16 14h.01"/></svg>',
    agents: '<svg viewBox="0 0 24 24"><path d="M12 3v4"/><path d="M6 8h12v8H6z"/><path d="M8 20h8"/><path d="M9 12h.01M15 12h.01"/><path d="M4 12H2M22 12h-2"/></svg>',
    flame: '<svg viewBox="0 0 24 24"><path d="M8 14c0 4 3 7 4 7s4-3 4-7c0-2-1-4-3-6 .2 2-.5 3.3-1.3 4C11.4 9 10 6.5 8 4c.2 3-2 5-2 8 0 5 4 9 6 9"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    gear: '<svg viewBox="0 0 24 24"><path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"/><path d="M19 12a7 7 0 0 0-.1-1.1l2-1.5-2-3.4-2.4 1a7.4 7.4 0 0 0-1.9-1.1L14.2 3h-4.4l-.4 2.9A7.4 7.4 0 0 0 7.5 7l-2.4-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.1l-2 1.5 2 3.4 2.4-1a7.4 7.4 0 0 0 1.9 1.1l.4 2.9h4.4l.4-2.9a7.4 7.4 0 0 0 1.9-1.1l2.4 1 2-3.4-2-1.5c.1-.3.1-.7.1-1.1Z"/></svg>',
    file: '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/></svg>'
  };
  return icons[name] || icons.file;
}

export function fmt(value, suffix = "") {
  if (value === null || value === undefined || value === "" || Number.isNaN(value)) {
    return "--";
  }
  const number = Number(value);
  if (Number.isFinite(number)) {
    return `${Math.floor(number)}${suffix}`;
  }
  return `${value}${suffix}`;
}

export function fmtDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  if (value < 60_000) {
    return `${Math.max(1, Math.round(value / 1000))}s`;
  }
  if (value < 60 * 60_000) {
    return `${Math.round(value / 60_000)}m`;
  }
  return `${Math.round(value / (60 * 60_000))}h`;
}

export function fmtClock(timestamp) {
  const ms = timestamp ? Date.parse(timestamp) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
}

export function percent(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${Math.floor(n)}%` : "--";
}

export function clampNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function extractPowerName(line) {
  const text = String(line || "");
  const first = text.indexOf("(");
  const last = text.lastIndexOf(")");
  if (first >= 0 && last > first) {
    return text.slice(first + 1, last);
  }
  return "Unavailable";
}

export function powerShort(name) {
  return String(name || "")
    .replace(/^\d+\s*-\s*/, "")
    .replace(/\s*\(Daily Driver\)/, "")
    .replace(/\s+Mode$/, "");
}

export function powerTierFromPlanName(name) {
  const text = String(name || "").trim().toLowerCase();
  const prefix = text.match(/^0?([1-5])\s*-/);
  if (prefix) return Number(prefix[1]) - 1;
  if (text.includes("power saver")) return 0;
  if (text.includes("endurance")) return 1;
  if (text.includes("balanced")) return 2;
  if (text.includes("high power")) return 3;
  if (text.includes("ultra")) return 4;
  return null;
}

export function titleSettingLabel(label) {
  const value = String(label || "").trim();
  if (!value || value === "unknown") return "";
  return value
    .split("-")
    .map((part) => part ? `${part[0].toUpperCase()}${part.slice(1)}` : part)
    .join(" ");
}

export function processorBoostLabel(boost) {
  const mode = titleSettingLabel(boost?.acLabel);
  const policy = Number(boost?.acPolicyPct);
  if (mode && Number.isFinite(policy)) return `${mode} / ${policy}%`;
  if (mode) return mode;
  if (Number.isFinite(policy)) return `Policy ${policy}%`;
  return boost?.available === false ? "Unavailable" : "--";
}

export function sensorSourceLabel(value) {
  return String(value || "")
    .replace(/LibreHardwareMonitorLib/g, "LHM")
    .replace(/LibreHardwareMonitor/g, "LHM")
    .replace(/OpenHardwareMonitor/g, "OHM");
}

export function fanHardwareLabel(value) {
  const raw = String(value || "").trim();
  if (!raw) return "Hardware sensor";
  if (/nuvoton|nct\d|super\s*i\/o|motherboard|mainboard|asus|msi|gigabyte|asrock/i.test(raw)) {
    return "Motherboard sensor";
  }
  if (/nvidia|geforce|radeon|gpu|graphics/i.test(raw)) {
    return "Graphics card sensor";
  }
  if (/cpu/i.test(raw)) {
    return "CPU sensor";
  }
  if (/pump|aio/i.test(raw)) {
    return "Cooling pump sensor";
  }
  return raw.replace(/LibreHardwareMonitorLib|LibreHardwareMonitor|OpenHardwareMonitor/g, "hardware sensor");
}

export function elapsedSince(timestamp) {
  const ms = Math.max(0, Date.now() - timestamp);
  const total = Math.floor(ms / 1000);
  const h = String(Math.floor(total / 3600)).padStart(2, "0");
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

export function showToast(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.add("show");
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.remove("show"), 4200);
}
export function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
