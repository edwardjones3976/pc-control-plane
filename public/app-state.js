export const state = {
  status: null,
  selectedModeId: null,
  modeSelectionDirty: false,
  workloadDiscovery: null,
  architecture: null,
  dryRunPlan: null,
  restorePreviewUntil: 0,
  restorePreviewTimer: null,
  stressReport: null,
  busy: false,
  powerControlUncertain: false,
  lastUpdateAt: 0,
  connectionFailed: false,
  refreshing: false,
  modeStartedAt: Date.now(),
  visualTelemetry: null,
  telemetryAnimation: null,
  auditOpenGroups: new Set(),
  auditGroupsInitialized: false,
  viewMode: localStorage.getItem("pcControlPlaneViewMode") || "cockpit",
  telemetryHistory: {
    cpu: [],
    ram: [],
    gpu: [],
    vram: [],
    power: []
  }
};

export const RESTORE_PREVIEW_WINDOW_MS = 60 * 1000;
export const AUDIT_VISIBLE_PER_DAY = 8;
export const TELEMETRY_STABLE_PAINT_DELAY_MS = 120;

export const modeMeta = {
  conservative: { icon: "shield", color: "#dce5ea", subtitle: "Quiet • Cool • Stable" },
  balanced: { icon: "box", color: "#5ab9ff", subtitle: "Daily Driver" },
  performance: { icon: "bolt", color: "#f2bf24", subtitle: "High Power • Low Latency" },
  competitive: { icon: "gauge", color: "#59d34f", subtitle: "Competitive • Low Latency" },
  agentic: { icon: "agents", color: "#5ab9ff", subtitle: "Dev • Docker • Agents" },
  overdrive: { icon: "flame", color: "#ff684c", subtitle: "Exceeds Typical Limits" }
};

export const protectedRows = [
  ["HyperX NGENUITY.exe", "Peripheral", "Headset / Audio", "Allowed"],
  ["phoneexperiencehost.exe", "System", "Phone Link", "Allowed"],
  ["explorer.exe", "System", "Shell", "Allowed"],
  ["Web.exe", "Platform", "Launcher", "Allowed"],
  ["audiodg.exe", "System", "Audio Engine", "Allowed"]
];
