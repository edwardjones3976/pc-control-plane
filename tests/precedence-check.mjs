// precedence-check.mjs — verifies the precedence/structure registry agrees with
// the live code. Standalone (run: `node tests/precedence-check.mjs`) so it never
// collides with the main suite. Exits non-zero on any mismatch.

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  MASTER_PRECEDENCE, SAFETY_TARGET_PRECEDENCE, OBSERVER_GATE_CHAIN,
  RESOLVER_GUARD_ORDER, ML_EXECUTION_GATE_CHAIN, AUTONOMY_LEVELS,
  MODULE_LAYERS, POWER_LADDER, MODE_BANDS, TIER_NAMES,
  THERMAL_THRESHOLDS, GAMING_CPU_THERMAL, ARCHITECTURE_SCHEMA,
  buildArchitectureSnapshot, layerOf, outranks, tierName, bandOf, allLayeredModules
} from "../server/precedence.js";
import { MODE_BANDS as DIRECT_MODE_BANDS, POWER_LADDER as DIRECT_POWER_LADDER } from "../server/power-adaptive.js";
import { THERMAL_THRESHOLDS as DIRECT_THERMAL_THRESHOLDS, GAMING_CPU_THERMAL as DIRECT_GAMING_CPU_THERMAL } from "../server/thermal-hierarchy.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const serverDir = join(root, "server");

let passed = 0;
const failures = [];
function check(name, cond) {
  if (cond) { passed++; } else { failures.push(name); }
}
function read(rel) {
  return readFileSync(join(root, rel), "utf8");
}

// 1) Ladder integrity — 5 tiers, "01".."05" prefixes, names line up.
check("ladder has 5 tiers", POWER_LADDER.length === 5);
check("ladder prefixes 01..05", POWER_LADDER.every((p, i) => p.startsWith(String(i + 1).padStart(2, "0"))));
check("TIER_NAMES align with ladder length", TIER_NAMES.length === POWER_LADDER.length);
check("tierName(0) is POWER_SAVER", tierName(0) === "POWER_SAVER");
check("tierName(4) is ULTRA", tierName(4) === "ULTRA");
check("tierName out of range is null", tierName(9) === null);

// 2) Master precedence — ranks are 0..N-1, unique, ascending.
const ranks = MASTER_PRECEDENCE.map((p) => p.rank);
check("master ranks unique", new Set(ranks).size === ranks.length);
check("master ranks contiguous from 0", ranks.every((r, i) => r === i));
check("crash-failure outranks workload", outranks("crash-failure", "workload") === true);
check("workload does not outrank gaming", outranks("workload", "gaming-supremacy") === false);

// 3) Each ordered chain is correctly step-numbered (1..N).
for (const [label, chain] of [
  ["SAFETY_TARGET_PRECEDENCE", SAFETY_TARGET_PRECEDENCE],
  ["OBSERVER_GATE_CHAIN", OBSERVER_GATE_CHAIN],
  ["RESOLVER_GUARD_ORDER", RESOLVER_GUARD_ORDER],
  ["ML_EXECUTION_GATE_CHAIN", ML_EXECUTION_GATE_CHAIN]
]) {
  check(`${label} steps are 1..N`, chain.every((s, i) => s.step === i + 1));
}

// 4) Autonomy levels present and ordered 2..6.
check("autonomy levels are 2..6", AUTONOMY_LEVELS.map((l) => l.level).join(",") === "2,3,4,5,6");

// 5) Every band mode is real, and every MODE_BANDS key is reachable via bandOf.
for (const mode of Object.keys(MODE_BANDS)) {
  check(`bandOf(${mode}) returns a band`, bandOf(mode) && Number.isInteger(bandOf(mode).floor));
}

// 6) Every module named in MODULE_LAYERS exists on disk.
for (const mod of allLayeredModules()) {
  const path = mod.startsWith("public/") ? join(root, mod) : join(serverDir, mod);
  check(`module exists: ${mod}`, existsSync(path));
}

// 7) layerOf maps known modules to the expected layer.
check("layerOf(policy.js) is L2", layerOf("policy.js") === "L2_classification_policy");
check("layerOf(power-adaptive.js) is L3", layerOf("power-adaptive.js") === "L3_power_resolution");
check("layerOf(system.js) is L7", layerOf("system.js") === "L7_orchestrator");
check("layerOf(unknown) is null", layerOf("nope.js") === null);

// 8) Documented gate / audit names actually appear in the source they cite.
const systemSrc = read("server/system.js");
const systemModeSrc = read("server/system-mode.js");
const indexSrc = read("server/index.js");
const resolverSrc = read("server/power-adaptive.js");
const policySrc = read("server/policy.js");
check("system-mode.js defines safeAutoTarget", /export function safeAutoTarget/.test(systemModeSrc));
check("system.js has guardrail-capped audit", systemSrc.includes("learning.guardrail-capped"));
check("system.js calls applyMode", systemSrc.includes("applyMode("));
check("resolver has extendedIdle", resolverSrc.includes("extendedIdle"));
check("resolver has criticalFloor", resolverSrc.includes("criticalFloor"));
check("resolver has guardrail cap", resolverSrc.includes("guardrail"));
check("policy.js defines classifyPriority", systemSrc.length > 0 && /classifyPriority/.test(policySrc));
check("policy.js defines preferBandBeforeModeSwitch", /preferBandBeforeModeSwitch/.test(policySrc));

// 9) Architecture docs and read-only API surface exist.
for (const doc of ["docs/ARCHITECTURE.md", "docs/PRECEDENCE.md", "docs/MODULE_MANIFEST.md", "docs/README.md"]) {
  check(`architecture doc exists: ${doc}`, existsSync(join(root, doc)));
}
check("architecture API route exists", indexSrc.includes('url.pathname === "/api/architecture"') && indexSrc.includes("getArchitecture("));
check("status exposes v2.architecture", /v2:\s*\{[\s\S]*architecture:/.test(systemSrc));

// 10) Registry constants are live imports from the owning modules.
check("registry POWER_LADDER matches live resolver export", POWER_LADDER === DIRECT_POWER_LADDER);
check("registry MODE_BANDS matches live resolver export", MODE_BANDS === DIRECT_MODE_BANDS);
check("registry THERMAL_THRESHOLDS matches live thermal export", THERMAL_THRESHOLDS === DIRECT_THERMAL_THRESHOLDS);
check("registry GAMING_CPU_THERMAL matches live thermal export", GAMING_CPU_THERMAL === DIRECT_GAMING_CPU_THERMAL);

// 11) Every real server module except the cross-cutting registry itself is layered exactly once.
const serverFiles = readdirSync(serverDir).filter((name) => name.endsWith(".js") && name !== "precedence.js");
const layeredServerModules = allLayeredModules().filter((name) => !name.startsWith("public/"));
for (const file of serverFiles) {
  const count = layeredServerModules.filter((name) => name === file).length;
  check(`server module layered once: ${file}`, count === 1);
}
for (const file of layeredServerModules) {
  check(`layered server module exists: ${file}`, existsSync(join(serverDir, file)));
}

// 12) Full architecture snapshot is shaped for API/status consumers.
const snapshot = buildArchitectureSnapshot({
  state: { modeId: "competitive" },
  policy: { mode: { id: "competitive", label: "Competitive Gaming" }, priority: { label: "Competitive Gaming", modeHint: "competitive" } },
  adaptivePower: { modeId: "competitive", plan: "02 - Endurance Mode", tier: 1, floor: 1, ceiling: 4, guard: "normal" },
  mlGovernor: { level: 5, status: "safe-handler-gated" },
  mlExecutionGate: { status: "eligible-existing-handler", eligible: true }
});
check("architecture snapshot schema", snapshot.schema === ARCHITECTURE_SCHEMA);
check("architecture snapshot has compact runtime summary", snapshot.runtime?.registry?.modules > 0 && snapshot.runtime?.activeSignals?.length > 0);
check("architecture snapshot includes live chains", snapshot.decisionChains?.observerGates?.length === OBSERVER_GATE_CHAIN.length);

// Report
const total = passed + failures.length;
if (failures.length === 0) {
  console.log(`precedence-check: ${passed}/${total} checks passed.`);
  process.exit(0);
} else {
  console.error(`precedence-check: ${failures.length}/${total} FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
