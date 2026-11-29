# Precedence — Micro Decision Spec

> **Tier 2 of 3 — the micro view.** Every decision gate in the system, in
> execution order, in one place. This is the single reference for "what wins over
> what." The macro summary is in [`ARCHITECTURE.md`](./ARCHITECTURE.md); the
> machine-readable form is [`server/precedence.js`](../server/precedence.js).
> Line numbers are approximate (`~`) because the files are actively maintained;
> the gate *names* and *order* are the contract.

The system has **five ordered decision chains**. They compose top-down: the
safety-target chain (§1) produces a candidate, the observer chain (§2) decides
whether/when to apply it, and the resolver chain (§3) decides the power tier once
in a mode. Thermal severity (§4) and the ML execution chain (§5) are cross-cutting.

---

## 1. Safety-target precedence — `safeAutoTarget()`

`server/system.js:~3858`. Returns the **first** matching target; later steps run
only if earlier ones miss. (`SAFETY_TARGET_PRECEDENCE` in `precedence.js`.)

| # | Condition | Result | Where |
| --- | --- | --- | --- |
| 1 | `crashRecovery.nextMode` set | that mode (overrides everything, incl. Overdrive) | `~3861` |
| 2 | thermal severity `critical` | `conservative` (or null if already there) | `~3865` |
| 3 | `failureRemediation.safetyTargetMode` set & ≠ current | that safety target | `~3869` |
| 4 | `failureWatchlist.autoDownshift` & in a high mode | `balanced` | `~3877` |
| 5 | thermal `conservative-cooldown` | foreground high mode → `balanced`, else `conservative` | `~3885` |
| 6 | health `Strained` | `balanced` from a high mode, else `null` | `~3893` |
| 7 | current mode is `overdrive` (no safety fired) | `null` — never auto-leave Overdrive for workload | `~3905` |
| 8 | `policy.suggestedMode` valid | the workload target (`conservative`…`agentic`), then **mode stickiness** (rule 7c) | `~3911` |

Steps 1–6 are **safety targets** (`isSafetyAutoTarget`); they bypass the discretionary
observer gates in §2. Steps 7–8 are discretionary.

**Mode stickiness (rule 7c, step 8 — `modeStaySuppressesSwitch`).** The classified
workload target is held to `null` (stay in the current mode) when it would only drift the
current mode *down* to a REST mode (Balanced/Conservative) whose band ceiling the current
mode already covers — "Balanced won't do anything Competitive can't." The system stays and
rides its in-mode bands. Switches that still proceed: climbing to a higher-ceiling mode
(Balanced → Competitive when a game starts), moving between distinct active workload modes
(Competitive / Performance / Agentic), extended-idle sleep to Conservative (rule 7b), and
every safety target in steps 1–6 (which bypass this entirely).

---

## 2. Observer auto-apply gate chain

`server/system.js:~5307–5528`, only when `state.autonomy === "auto-safe"` and not
pinned. Each gate may set `target = null`, which aborts the switch this tick.
(`OBSERVER_GATE_CHAIN` in `precedence.js`.)

| # | Gate | What it does | Where |
| --- | --- | --- | --- |
| 1 | **safeAutoTarget** | Produce the candidate (safety or workload). | `~5308` |
| 2 | **idle-return** | Input resumed from idle-Conservative → restore prior mode (unless a safety target is live; Overdrive restores as Balanced). | `~5311` |
| 3 | **gaming-supremacy** | Active competitive session → null out discretionary switches; the in-mode band absorbs heat. Safety + sustained-critical still pass. | `~5346` |
| 4 | **guardrail-capped** | A guardrailed candidate **activates immediately** (target is *not* nulled); the resolver caps its power to the home base. Audited `learning.guardrail-capped`. | `~5380` |
| 5 | **band-first** | Defer a *cooling* switch while the band can still lower, and a *recovery* switch while it can still raise (recovery is env-gated off by default). Context/workload + safety switch immediately. | `~5401` |
| 6 | **manual-transition hold** | A recent manual mode choice pauses discretionary auto-switches until the hold expires. | `~5437` |
| 7 | **stability dwell** | Candidate must persist for `MODE_SWITCH_STABILITY_DWELL_MS` + a confirmation count. Safety bypasses. | `~5456` |
| 8 | **cooldown** | Skip if within the auto-apply cooldown window. | `~5504` |
| 9 | **applyMode** | All gates passed → `applyMode(target, false, { source: "observer" })`. | `~5528` |

> **Note on gate 4 (changed behavior).** A learned guardrail no longer *blocks* a
> mode from auto-activating; it activates the candidate and the resolver (§3, step 10)
> caps the in-mode power to the home base until clean sessions rebuild trust.
> Entering at the capped home base is strictly safer than a manual selection (which
> runs the full band). Safety downshifts and manual bypass are unchanged.

---

## 3. Resolver guard order — `computeAdaptiveTarget()`

`server/power-adaptive.js:~240–379`. Each step may overwrite the working `tier`;
**later guards dominate earlier ones**. (`RESOLVER_GUARD_ORDER` in `precedence.js`.)

| # | Step | Effect | Where |
| --- | --- | --- | --- |
| 1 | load bump | Demand climbs the tier from `loadFloor` toward `ceiling` (moderate +1, high +2, very-high → full band). | `~248` |
| 2 | learning bias | ±1 tier from per-mode history; hot/warm-prone cancels upward bias. | `~273` |
| 3 | overdrive downshift | Overdrive under any thermal/crash/strain → Balanced. | `~320` |
| 4 | **critical thermal** | Learner-modulated **strong suggestion**, not a hard pin: heavy downward bias the system blends (clean → ~03, default → `criticalFloor` band floor, heat-prone hardest). Only the hardware throttle is firm. | `~288` |
| 5 | hot / crash / strained | HOT = graduated **learner-modulated** ease (clean ~1 tier, default ~2, heat-prone ~3); crash/Strained → `restFloor` (home base). | `~297` |
| 6 | hold-below-ceiling | Warm or near GPU power limit → one tier below ceiling. | `~349` |
| 7 | predictive-warm | Rising-temp trend eases one tier early (suppressed during gaming). | `~352` |
| 8 | gpu-relief | Bounded GPU relief eases one tier inside the band. | `~358` |
| 9 | extended-idle | Genuine extended idle + low load → sleep to `bandFloor` (pulls **down** only). | `~362` |
| 10 | guardrail cap | Learned guardrail caps the tier to `restFloor`. | `~369` |
| 11 | final clamp | Clamp to `[0, ladder length-1]`. | `~379` |

**The four floor concepts** (the key to reading this chain):

- `bandFloor` — the absolute band minimum (what the ladder shows; the deepest tier
  reached by a critical overheat or genuine extended idle).
- `loadFloor` — where the demand climb is calibrated from (may sit above `bandFloor`).
- `restFloor` — the autonomous home base (`BALANCED_DEFAULT_MODES` clamp it up to Balanced).
- `criticalFloor` — the deepest tier a critical-overheat *bias* may pull to (a strong, learner-modulated suggestion, not a hard pin; only the hardware throttle is firm).

---

## 4. Thermal severity precedence

Worst component wins; ties resolve **cpu > gpu > vram > storage**
(`THERMAL_TIE_BREAK`). Severity maps to a recommended action that the resolver
(§3) consumes. Thresholds live in `server/thermal-hierarchy.js` (`THERMAL_THRESHOLDS`).

| Severity | Action | Resolver effect |
| --- | --- | --- |
| critical | `conservative-cooldown` | strong learner-modulated ease (clean ~03 / default band floor); may switch modes (§1.2) |
| hot | `floor` | graduated learner-modulated ease (clean ~1 / default ~2 / heat-prone ~3 tiers) |
| warm | `hold-below-ceiling` | cap one tier below ceiling |
| ok | `none` | load free to climb |

| Component | warm | hot | critical |
| --- | --- | --- | --- |
| CPU (Ryzen 9 5950X) | 80 | 85 | 90 |
| GPU | 82 | 88 | 92 |
| VRAM | 88 | 96 | 102 |
| Storage | 62 | 72 | 80 |
| **CPU during active game** | **85** | **88** | **90** |

 During an active
Competitive session, only the CPU swaps to the 5950X-specific 85/88/90 °C
graduated curve. GPU/VRAM/storage keep their normal lines. A 90 °C CPU remains
critical and can invoke the normal safety target; gaming does not disable Tjmax.

---

## 5. ML execution gate chain (Level 5)

The governor may *reason* freely but may only *execute* through this chain
(`ML_EXECUTION_GATE_CHAIN`). Every gate must pass; if any blocks, the deterministic
safety handler runs unconditionally.

| # | Gate | Requirement |
| --- | --- | --- |
| 1 | evidence threshold | A verified `helped`/stable ledger outcome, or a prevention candidate. |
| 2 | safe-action registry | Action is whitelisted **and** `executable: true`. |
| 3 | relief gate open | For relief actions, the relief module's own gate is already open. |
| 4 | autonomy auto-safe | `state.autonomy === "auto-safe"`. |
| 5 | plan execution | Kill switch (`mlExecution`) + executor cooldown + suppress-only prevention hold. |
| 6 | dispatch | Delegate to the existing safe handler; audit `ml.execute`. |
| 7 | deterministic floor | If anything above blocks, `if (!delegated)` runs the deterministic handler. |

Only `power.adaptive-tier`, `relief.ram`, `relief.cpu`, `diagnose.network`, and
`relief.gpu` are `executable`. `mode.switch`, `mode.safety-downshift`,
`mode.band-first-hold`, and `observe.verify` are **never** owned by ML.

---

## 6. Workload classification order — `classifyPriority()`

`server/policy.js:~85` produces `suggestedMode` (the §1.8 / §2 input). Order:

1. extended idle → away/idle power posture
2. heavy foreground → competitive game vs heavy compute (Performance)
3. thermal / memory cooling → "cooling" posture
4. agentic → 2+ agent/model/container processes → Agentic Work
5. foreground context → focused app
6. baseline → idle desktop → Balanced

---

## 7. Cross-reference to the safety rules

| This spec | Safety rule (`LEARNING_SAFETY_RULES.md`) |
| --- | --- |
| §3 step 1 (load reaches ceiling) | rule 6a (every mode reaches its ceiling by load) |
| §3 steps 4/9 (critical strong-ease & idle → floor) | rule 6b (idle/critical sleep to band floor) |
| §3 step 10 (guardrail cap) | rules 6, 18 (bands are hard; guardrail caps to home base) |
| §2 gate 4 (activate-capped) | rule 18a (guardrail caps power, not mode entry) |
| §2 gate 5 (band-first) | rules 7a (band tried before a mode switch) |
| §1 step 8 (mode stickiness) | rule 7c (pick a mode, stay in it, ride the bands) |
| §2 gate 3 / §4 gaming line | rule 11 (gaming regulates heat at the power tier) |
| §5 (ML execution) | rule 22a + the Level 5/6 boundary |

