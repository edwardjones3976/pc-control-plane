# Module Manifest — Structural Inventory

> **Tier 3 of 3 — the structural view.** Every module, its layer, its purpose,
> and its dependencies; the endpoint surface; the frontend inventory; and the
> naming/header conventions. Macro context is in [`ARCHITECTURE.md`](./ARCHITECTURE.md);
> decision ordering is in [`PRECEDENCE.md`](./PRECEDENCE.md). Layer membership is
> mirrored as data in [`server/precedence.js`](../server/precedence.js) (`MODULE_LAYERS`).

 The backend is 47
ES-module files under `server/`, including one orchestrator (`system.js`) and one
cross-cutting registry (`precedence.js`); the frontend has 4 files under `public/`,
and tests have two entrypoints. Most policy/resolver modules are pure; `system.js`
is the I/O hub and the persistence modules own bounded file I/O.

---

## 1. Module manifest (by layer)

Paths are relative to `server/`. "Depends on" lists **internal** imports only.

### L0 — Entry / Config
| Module | Purpose | Key exports | Depends on |
| --- | --- | --- | --- |
| `index.js` | HTTP entry: route dispatch, static serving, single-instance lock | `createServer` | config, audit-export, live, lock |
| `config.js` | Path constants, mode definitions, protected-app rules, default state | `modes`, `protectedAppRules`, `defaultState`, `dataDir`, … | — |

### Cross-cutting registry
| Module | Purpose | Key exports | Depends on |
| --- | --- | --- | --- |
| `precedence.js` | Canonical precedence, layer, and architecture registry; intentionally outside the hot-path layers it describes | `MODULE_LAYERS`, `MASTER_PRECEDENCE`, `buildArchitectureSnapshot` | power-adaptive, thermal-hierarchy |

### L1 — Telemetry & Capture
| Module | Purpose | Key exports | Depends on |
| --- | --- | --- | --- |
| `live.js` | SSE hub + tiered sampling (fast core / slow network) | `handleStream`, `getLiveState`, `isActiveSession`, `notifyChange` | system |
| `presentmon.js` | Intel PresentMon frame-timing capture → 1% lows / stutter | `captureFrameStats`, `summarizeFrames`, `presentMonStatus` | — |
| `updates.js` | Read-only winget upgrade parser (never installs) | `parseWingetUpgrades`, `summarizeUpdates` | — |
| `hardware-profile.js` | Read-only expected-vs-observed host identity and drift summary | `summarizeHardwareProfile`, `HARDWARE_PROFILE_SCHEMA` | — |

### L2 — Classification & Policy
| Module | Purpose | Key exports | Depends on |
| --- | --- | --- | --- |
| `thermal-hierarchy.js` | Pure thermal classifier (CPU/GPU/VRAM/storage → worst-component health) | `THERMAL_THRESHOLDS`, `GAMING_CPU_THERMAL`, `classifyThermalState` | — |
| `thermal-trend.js` | Predictive cooling: temp history → slope → pre-emptive ease | `evaluatePredictiveCooling`, `pushThermalSample` | — |
| `failures.js` | Failure-profile catalog (bugcheck decoder, watchlist, diagnostics) | `failureProfiles`, `buildFailureWatchlist`, `buildFailureDiagnostics` | — |
| `failure-prevention.js` | Failure-prevention policy from learning profiles/guardrails | `buildFailurePrevention` | — |
| `failure-proactive-prevention.js` | Proactive prevention rules keyed to thermal rank | `buildFailureProactivePrevention` | — |
| `failure-remediation.js` | Remediation handler map + status labels | `buildFailureRemediation`, `remediationStatusLabel` | — |
| `policy.js` | Core engine: classify priority, health, offenders, events, network/power, **band-first gate** | `classifyPriority`, `evaluateHealth`, `evaluatePolicy`, `preferBandBeforeModeSwitch`, `getMode` | config, failures, failure-\*, learning, power-adaptive, thermal-hierarchy |
| `invariants.js` | Per-mode power-plan invariants; desired-state + drift | `modeInvariants`, `desiredStateForMode`, `summarizeInvariantStatus` | policy |
| `game-identity.js` | Evidence-based game identity (install provenance, Game Bar, anti-cheat, measured 3D work) | `classifyGameCandidate`, `shouldProbe3dEngine` | — |

### L3 — Power Resolution
| Module | Purpose | Key exports | Depends on |
| --- | --- | --- | --- |
| `adapters.js` | Trust-level taxonomy + per-action adapter manifests | `trustLevels`, `adapterManifests`, `automationAllowed` | — |
| `power-adaptive.js` | **The resolver**: mode bands + demand + thermal + learning → adaptive tier | `POWER_LADDER`, `MODE_BANDS`, `computeAdaptiveTarget`, `resolveAdaptivePlan` | thermal-hierarchy, gaming-profile |
| `gaming-profile.js` | Competitive activity & lull detection (low GPU AND low CPU + hysteresis) for the 05-in-play / 02-in-lull profile | `classifyCompetitiveActivity`, `evaluateSustainedLull`, `competitiveTargetBias` | — |
| `planner.js` | Dry-run/live action plans from policy + adapter manifests | `planPolicy`, `executableActions`, `createCorrelationId` | adapters, config, invariants, policy, power-adaptive |

### L4 — Learning & Efficacy
| Module | Purpose | Key exports | Depends on |
| --- | --- | --- | --- |
| `learning.js` | Session-scoped per-mode learner + app reputation; arms/clears guardrails | `createLearningStore`, `appIdentityForProcess` | config, thermal-hierarchy |
| `efficacy.js` | Action-efficacy ledger (before/after health score) | `recordEfficacy`, `summarizeEfficacy`, `efficacyAllows` | — |
| `relief.js` | RAM/CPU/GPU relief gates, cooldown, ineffective-streak backoff | `evaluateReliefGate`, `recordReliefSample`, `RELIEF_TUNING` | — |
| `attribution.js` | Root-cause RAM/CPU attribution (leak/runaway); advisory only | `attributeResourcePressure` | — |
| `self-health.js` | Records/collapses internal control-plane exceptions | `recordSelfError`, `summarizeSelfHealth` | — |
| `self-treatment.js` | Registry of safe reversible internal cures (no self-modification) | `SELF_TREATMENT_CURES`, `buildSelfTreatmentPlan` | — |
| `external-performance-knowledge.js` | Hardware-scoped performance history; only revalidated active facts may reach optimizer hypotheses | `summarizeExternalPerformanceKnowledge`, `PERFORMANCE_KNOWLEDGE_SCHEMA` | — |
| `incident-learning.js` | Quiet normalized incident evidence and advisory recurrence reporting | `observeIncidentLearning`, `summarizeIncidentLearning` | — |

### L5 — Autonomy & ML
| Module | Purpose | Key exports | Depends on |
| --- | --- | --- | --- |
| `ml-governor.js` | Safety-shielded decision governor: telemetry+evidence → ranked safe actions | `buildAutonomousMlGovernor`, `ML_AUTONOMY_LEVELS`, `ML_SAFETY_INVARIANTS` | — |
| `ml-decision-ledger.js` | Verified shadow loop: record → verify → prevention candidates | `recordGovernorDecision`, `verifyGovernorDecisions`, `summarizeGovernorDecisionLedger` | — |
| `ml-executor.js` | Pure planner for live dispatch; kill switch + suppress-only prevention | `planMlExecution`, `mlPreventionSuppressed` | — |
| `ml-optimizer.js` | North-star Level-5 optimizer: hypotheses → bounded registry-backed experiments | `buildNorthStarOptimizer`, `NORTH_STAR_LEVEL5_IDEOLOGY` | ml-action-registry |
| `ml-action-registry.js` | Deterministic execution shield: whitelist + `buildMlExecutionGate` | `ML_SAFE_ACTION_REGISTRY`, `buildMlExecutionGate` | — |

### L6 — Persistence / Audit / Sessions
| Module | Purpose | Key exports | Depends on |
| --- | --- | --- | --- |
| `ledger.js` | Append-only JSONL action ledger w/ checksums | `appendLedgerEvent`, `readLedger`, `findIncompleteChains` | config |
| `lock.js` | Single-instance file lock | `acquireSingleInstanceLock`, `readSingleInstanceLock` | config |
| `snapshots.js` | Timestamped state/telemetry/plan snapshots | `createSnapshot`, `listSnapshots` | adapters, config |
| `audit-archive.js` | Rolling JSONL audit archiver + time-windowed read | `maybeArchiveOldAuditRecords`, `readAuditWindow` | config |
| `audit-export.js` | Human-readable HTML/text audit export + friendly labels | `renderReadableAuditExport` | — |
| `explain.js` | Read-only plain-English decision explanation and what-if simulation | `explainDecision`, `simulateScenario` | policy, power-adaptive, thermal-hierarchy |
| `game-library.js` | Persisted game index, owner verdicts, per-title session learning | `scanGameLibrary`, `decideLaunchStance` | config |
| `competitive-tuning.js` | Session-scoped latency latches, DPC sampling, and verified restore state | `competitiveTuningStatus`, `restoreOrphanedLatches` | config |
| `sessions.js` | Priority-app (gaming) session records + thermal outcome scoring | `startPriorityAppSessionRecord`, `scorePriorityAppSession` | config, thermal-hierarchy |
| `context-sessions.js` | Non-intensive context sessions so every mode accrues history | `startContextSession`, `scoreContextSession` | config, thermal-hierarchy |
| `diagnostic-traps.js` | Armed/disarmed diagnostic traps + top-CPU evidence | `armDiagnosticTraps`, `getDiagnosticTrapStatus` | config |
| `convergence.js` | Invariant re-convergence (self-heal) w/ rate-limit backoff | `convergeInvariants`, `getConvergenceState` | ledger, invariants, power-adaptive, policy, **system** |
| `offenders.js` | Advisory offender tracking (observe-only; no auto-kill) | `handleOffenders`, `resumeAllSuspended` | config, **system** |

### L7 — Orchestrator
| Module | Purpose | Key exports | Depends on |
| --- | --- | --- | --- |
| `system.js` | Telemetry capture, observer loop, state, relief actions, all I/O | `getStatus`, `applyMode`, `startObserverLoop`, `safeAutoTarget`, `releaseMemory`, … (many) | nearly all of L1–L6 |

### L8 — Frontend
| File | Purpose |
| --- | --- |
| `public/app.js` | Cockpit render pipeline (`render()` dispatcher + ~35 render/build functions) |
| `public/index.html` | Page shell + section anchors |
| `public/styles.css` | Cockpit styling + responsive breakpoints |
| `public/lab.html` | Local Performance Lab shell for explicit owner-invoked tuning tools |

---

## 2. Dependency graph & cycles

Most edges are an acyclic DAG feeding into `system.js`. Two **intentional upward
cycles** exist (function-level, not load-time; documented as `KNOWN_DEPENDENCY_CYCLES`):

```
convergence.js  ⇄  system.js     (convergeInvariants ↔ appendAudit/setPowerPlanByName)
offenders.js    ⇄  system.js     (handleOffenders ↔ appendAudit/runPowerShell)
```

One cross-layer pull-up worth noting: `policy.js` (L2) imports `learning.js` (L4)
for the learning signal. This is the only L2→L4 edge and is the natural place to
watch if layering is ever enforced mechanically.

---

## 3. HTTP endpoint surface (`server/index.js:~172–348`)

**GET (24 explicit routes):** `/api/stream`, `/api/live`, `/api/status`, `/api/why`,
`/api/simulate`, `/api/architecture`, `/api/modes`, `/api/audit`, `/api/games`,
`/api/lab/interruptions`, `/api/lab/mouse`, `/api/lab/irq`, `/api/workload/discover`,
`/api/sessions/health/history`, `/api/diagnostics/failures`, `/api/learning/apps`,
`/api/learning/history`, `/api/learning/incidents`, `/api/self-health`,
`/api/self-treatment`, `/api/attribution`, `/api/efficacy`, `/api/updates`, and
`/lab`, plus the static cockpit at `/`.

**POST (32):** `/api/mode`, `/api/plan/dry-run`, `/api/actions/apply`,
`/api/restore/panic`, `/api/diagnostics/stress-investigation`, `/api/network/action`,
`/api/network/diagnose`, `/api/memory/release`, `/api/cpu/relieve`, `/api/gpu/relieve`,
`/api/diagnostics/traps/arm`, `/api/diagnostics/traps/disarm`, `/api/autonomy`,
`/api/automations`, `/api/learning/apps/decision`, `/api/learning/influence`,
`/api/session/health/start`, `/api/session/restore`, `/api/session/prep`,
`/api/action/elevated`, `/api/games/scan`, `/api/games/mark`, `/api/lab/frames`,
`/api/lab/gpu-thieves`, `/api/lab/eco-cage`, `/api/lab/hz-check`, `/api/lab/vram`,
`/api/lab/drive-bench`, `/api/lab/mouse/apply`, `/api/lab/mouse/restore`,
`/api/lab/irq/apply`, and `/api/lab/irq/revert`.

All POSTs are gated by the `x-pc-session` header (newest-window-wins).

---

## 4. Frontend inventory (`public/`)

`app.js` is a single render pipeline dispatched by `render()` (`~2810`). Major
builders: `renderModes` (~442), `buildTelemetryCards` (~491), `renderNetworkMeter`
(~843), `renderPowerLadder` (~925), `renderMlLearnerPanel` (~1035),
`renderSummary` (~1311), `renderAudit` (~2454), `renderEssentialBoxes` (~2695).
`styles.css` is organized by labeled comment groups (network meter ~918, power-band
ladder ~1422, responsive breakpoints ~2320–2527).

---

## 5. Conventions

These are the documented conventions for keeping the structure legible. They are
**descriptive** (how the codebase is organized today) and **prescriptive** for new
work; they are not retrofitted en masse (that would collide with concurrent edits).

**Module header.** New modules open with a header block (see `server/precedence.js`
as the exemplar):

```js
// <filename> — <one-line title>.
//
// PURPOSE   what this module is responsible for (2–4 lines).
// LAYER     which MODULE_LAYERS layer it belongs to, and why.
// NOTES     cross-cutting concerns, cycles, or safety-contract ties.
```

**Naming.**
- Files: `kebab-case.js`, grouped by domain prefix where a family exists
  (`failure-*`, `ml-*`, `audit-*`, `*-sessions`).
- Exported builders/evaluators: `buildX` (assembles a structure), `evaluateX`
  (returns a decision), `summarizeX` (read model for the UI), `recordX` (appends
  to a store). Pure helpers stay unexported.
- Constants: `SCREAMING_SNAKE_CASE`, frozen with `Object.freeze`.

**Purity.** Keep L2–L5 modules pure (no I/O); concentrate side effects in
`system.js`. A pure resolver/classifier is unit-testable and is why the precedence
chains above can be specified deterministically.

**Single source of truth.** Cross-cutting structure (layers, precedence, levels)
is encoded once in `server/precedence.js` and referenced from docs and tests,
rather than duplicated. The bands/ladder/thresholds are imported live so the
registry can never drift from the owning modules.
