import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { monitorOnly, dataDir, diagnosticTrapsDir, plansDir, workspaceRoot } from "./config.js";

const MAX_BUFFER = 1024 * 1024 * 8;

export function runFile(file, args, options = {}) {
  if (monitorOnly) throw new Error("External controls disabled in monitor mode.");
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        cwd: options.cwd || workspaceRoot,
        timeout: options.timeoutMs || 20000,
        maxBuffer: options.maxBuffer || MAX_BUFFER,
        windowsHide: true,
        env: options.env ? { ...process.env, ...options.env } : process.env
      },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error?.code ?? 0,
          signal: error?.signal ?? null,
          stdout: String(stdout || "").trim(),
          stderr: String(stderr || "").trim(),
          error: error ? String(error.message || error) : null
        });
      }
    );
  });
}

export async function runPowerShell(command, options = {}) {
  if (monitorOnly) throw new Error("External controls disabled in monitor mode.");
  const script = String(command || "");
  if (script.length < 6000) {
    return runFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
      options
    );
  }
  const scriptPath = path.join(os.tmpdir(), `pc-control-plane-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.ps1`);
  await fs.writeFile(scriptPath, script, "utf8");
  try {
    return await runPowerShellScript(scriptPath, [], options);
  } finally {
    await fs.unlink(scriptPath).catch(() => {});
  }
}

export function runPowerShellScript(scriptPath, args = [], options = {}) {
  return runFile(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args],
    options
  );
}

export function spawnPowerShellScript(scriptPath, args = []) {
  if (monitorOnly) throw new Error("External controls disabled in monitor mode.");
  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args],
    {
      cwd: workspaceRoot,
      detached: true,
      stdio: "ignore",
      windowsHide: true
    }
  );
  child.unref();
  return child.pid;
}

export async function ensureDataDir() {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(plansDir, { recursive: true });
  await fs.mkdir(diagnosticTrapsDir, { recursive: true });
}

export async function readJson(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export async function writeJson(filePath, value) {
  await ensureDataDir();
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}
