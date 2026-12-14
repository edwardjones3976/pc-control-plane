import { escapeHtml as esc } from "./app-dom.js";

const GiB = 2 ** 30;
const size = bytes => !Number.isFinite(bytes) ? "—" :
  bytes >= 1024 * GiB ? (bytes / (1024 * GiB)).toFixed(2) + " TiB" :
  (bytes / GiB).toFixed(1) + " GiB";
const stamp = t => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric",
  year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
const key = name => String(name || "").toLowerCase().replace(/^wd /, "").trim();

function meter(label, used, total) {
  if (!(Number.isFinite(used) && used >= 0 && Number.isFinite(total) && total > 0)) {
    return '<span class="device-missing">Usage unavailable</span>';
  }
  const pct = Math.min(100, Math.max(0, used * 100 / total));
  return `<div class="device-meter ${pct >= 90 ? "near-full" : ""}">
    <progress max="100" value="${pct}" aria-label="${esc(label)}"></progress>
    <b>${pct.toFixed(1)}% used</b></div>`;
}

function graphics(card, devices, telemetry, source, live) {
  const unique = devices.gpus.filter(g => g.pci === card.pci).length === 1;
  const gpu = telemetry?.gpu;
  const matched = unique && gpu && key(gpu.name) === key(card.name);
  const fromSensor = live && matched && Number.isFinite(gpu.memoryUsedMB) && gpu.memoryTotalMB > 0;
  const total = fromSensor ? gpu.memoryTotalMB * 2 ** 20 : card.vram;
  const used = fromSensor ? gpu.memoryUsedMB * 2 ** 20 : card.used;
  const temp = live && matched && Number.isFinite(gpu.temperatureC) ? " · " + Math.round(gpu.temperatureC) + " °C" : "";
  const load = fromSensor && Number.isFinite(gpu.utilizationPct) ? gpu.utilizationPct + "% GPU load" :
    Number.isFinite(card.load) ? card.load + "% busiest engine" : "Load unavailable";
  const memory = total > 0 ? Math.round(total / GiB) + " GB" : "Unknown";
  return `<article class="device-gpu ${card.vendor === "0x1002" ? "radeon" : card.vendor === "0x10de" ? "geforce" : ""}">
    <div class="device-line"><h4>${esc(card.name)}</h4><strong>${memory} VRAM</strong></div>
    <div class="device-line"><span>${esc(card.pci || "")}</span>
      <span>${esc(load + temp)}</span></div>
    ${meter(card.name + " dedicated memory", used, total)}
    <div class="device-line"><span>${size(used)} / ${size(total)} dedicated</span>
      <small>${fromSensor ? "Windows sample" : source}</small></div>
  </article>`;
}

function storageRow(volume, devices, telemetry, live) {
  const disks = volume.disks.map(n => devices.disks.find(d => d.number === n)).filter(Boolean);
  const disk = disks.length === 1 ? disks[0] : null;
  const names = disks.map(d => d.name).join(" + ") || volume.type;
  const matches = (telemetry?.temperatures?.drives || []).filter(d => disk && key(d.name) === key(disk.name));
  const sensor = matches.length === 1 && devices.disks.filter(d => key(d.name) === key(disk.name)).length === 1 ? matches[0] : null;
  const temp = Number.isFinite(sensor?.tempC) ? `${live ? "" : "Last "}${Math.round(sensor.tempC)} °C` : "";
  const total = volume.size, free = volume.free;
  const available = Number.isFinite(free) && total > 0 && free <= total && free >= 0;
  const warning = available && free / total < .1;
  const type = [disk?.bus, sensor?.mediaType].filter(Boolean).join(" · ");
  const capacity = disk?.size ? (disk.size >= 1e12 ? Math.round(disk.size / 1e12) + " TB" : Math.round(disk.size / 1e9) + " GB") : "";
  return `<article class="device-drive">
    <div class="device-line"><h4>${esc(volume.root)}</h4><span>${esc([type, capacity].filter(Boolean).join(" · "))}</span></div>
    <strong>${esc(names)}</strong>
    ${meter(volume.root + " storage", available ? total - free : null, total)}
    <div>${available ? size(free) + " free of " + size(total) : "Free space unavailable"}</div>
    <div class="device-line"><small>${esc(temp)}</small>${warning ? '<b class="near-full">Low space</b>' : ""}</div>
  </article>`;
}

export function deviceMarkup(report, telemetry, live, now = Date.now(), baseline = report, failed = false) {
  if (!report) return '<p class="device-warning">Waiting for local device readings.</p>';
  const current = !failed && report && Math.abs(now - Date.parse(report.capturedAt)) < 60_000;
  const gpuRead = report?.gpus?.length > 0;
  const volumeRead = report?.volumes?.length > 0 || report?.disks?.length > 0;
  const graphicsData = report;
  const storage = report;
  const gpuSource = current && gpuRead ? "Windows sample" : "Recorded";
  const mapped = new Set(storage.volumes.flatMap(v => v.disks));
  const rows = [...storage.volumes, ...storage.disks.filter(d => !mapped.has(d.number)).map(d => ({
    root: "Disk " + d.number, type: "No mount", disks: [d.number], size: d.size, free: null
  }))];
  const differences = failed ? ["Refresh failed. Showing the last local reading."] : [];
  if (baseline) {
    const remaining = [...report.gpus];
    for (const expected of baseline.gpus) {
      const index = remaining.findIndex(g => g.pci === expected.pci);
      if (index >= 0) remaining.splice(index, 1);
      else differences.push(expected.name + " missing from sample");
    }
    for (const v of baseline.volumes) {
      if (!report.volumes.some(item => item.root === v.root)) differences.push(v.root + " unavailable");
    }
  }
  const recorded = (data, fresh) => (fresh ? "Windows · " : "Recorded · ") + stamp(data.capturedAt);
  return `<div class="device-heading"><h3>Graphics · ${graphicsData.gpus.length} GPUs</h3>
    <span>${esc(recorded(graphicsData, current && gpuRead))}</span></div>
    <div class="device-graphics">${graphicsData.gpus.map(g => graphics(g, graphicsData, telemetry, gpuSource, live)).join("")}</div>
    <div class="device-heading"><h3>Storage · ${storage.disks.length} disks</h3>
    <span>Space · ${esc(recorded(storage, current && volumeRead))}</span></div>
    <div class="device-volumes">${rows.map(v => storageRow(v, storage, telemetry, live)).join("")}</div>
    ${[...differences, ...(report?.warnings || [])].map(msg => `<div class="device-warning">${esc(msg)}</div>`).join("")}`;
}

// Refresh alongside existing status updates. No independent timer or worker.
export function createDeviceView(request, paint, now = Date.now) {
  let report, baseline, active, due = 0, sample, live, failed = false;
  const draw = () => paint(failed && !report
    ? '<p class="device-warning">Device readings unavailable. Check the Python installation.</p>'
    : deviceMarkup(report, sample, live && !failed, now(), baseline, failed));
  return function update(status, connected, sensorsCurrent = connected) {
    sample = status?.telemetry;
    live = sensorsCurrent;
    draw();
    const profile = status?.hardwareProfile || status?.v2?.hardwareProfile;
    if (active || !connected || !profile?.deviceInventory || now() < due) return active;
    active = Promise.resolve().then(() => request("/api/devices")).then(({ inventory }) => {
      if (!Number.isFinite(Date.parse(inventory?.capturedAt)) ||
          !["gpus", "disks", "volumes", "warnings"].every(k => Array.isArray(inventory[k]))) {
        throw new Error("Device sample unavailable");
      }
      failed = false;
      baseline ??= inventory;
      report = inventory;
      draw();
    }).catch(() => { failed = true; draw(); }).finally(() => {
      due = now() + 30000;
      active = null;
    });
    return active;
  };
}
