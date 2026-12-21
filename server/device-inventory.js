import { existsSync, readdirSync } from "node:fs";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const collector = fileURLToPath(new URL("./device-inventory.py", import.meta.url));

function installedPython() {
  const local = process.env.LOCALAPPDATA;
  if (!local || !path.isAbsolute(local)) return;
  for (const base of ["Python", "Programs/Python"]) {
    const folder = path.join(local, base);
    try {
      const files = readdirSync(folder).filter(n => /^python(?:core-)?3[.0-9-]+$/i.test(n))
        .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      const found = files.map(n => path.join(folder, n, "python.exe")).find(existsSync);
      if (found) return found;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

export async function collectDevices() {
  if (process.platform !== "win32") throw new Error("Local inventory unavailable");
  const python = process.env.PCP_PYTHON || installedPython() || (process.env.PATH || "").split(path.delimiter)
    .filter(dir => path.isAbsolute(dir) && !/^\\\\/.test(dir))
    .map(dir => path.join(dir, "python.exe")).find(existsSync);
  if (!python || !/^[a-z]:[\\/]/i.test(python) || path.basename(python).toLowerCase() !== "python.exe") {
    throw new Error("Set PCP_PYTHON to the full path of python.exe.");
  }
  const { stdout } = await run(python, ["-I", "-B", "-S", collector], {
    timeout: 6000, windowsHide: true, maxBuffer: 256 * 1024, shell: false
  });
  return JSON.parse(stdout);
}

// Share one bounded read between tabs. A failed read cannot masquerade as
// a fresh response or trigger a burst of retries from the telemetry stream.
export function createInventoryReader(collect = collectDevices, clock = Date.now) {
  let pending;
  let expires = 0;
  return function readDevices() {
    if (pending && clock() < expires) return pending;
    expires = Infinity;
    pending = Promise.resolve().then(collect).then(data => {
      if (!Number.isFinite(Date.parse(data?.capturedAt)) ||
          !["gpus", "disks", "volumes", "warnings"].every(key => Array.isArray(data[key])) ||
          !(data.gpus.length || data.disks.length || data.volumes.length)) {
        throw new Error("Incomplete local inventory");
      }
      return data;
    }).finally(() => { expires = clock() + 25000; });
    return pending;
  };
}

export const readDevices = createInventoryReader();
