# Architecture — Macro System Map

> **Tier 1 of 3 — the macro view.** This document is the top-level "system of
> systems" map: the layers, the master precedence order, the data flow, and the
> autonomy levels. For the gate-by-gate ordering see [`PRECEDENCE.md`](./PRECEDENCE.md);
> for the file-by-file structure see [`MODULE_MANIFEST.md`](./MODULE_MANIFEST.md).
> The machine-readable counterpart of everything here lives in
> [`server/precedence.js`](../server/precedence.js).

The PC Control Plane is a local Node.js service (`http://127.0.0.1:8792`) that
watches whole-PC health and autonomously manages Windows power plans within safe,
reversible bounds. It is organized as a layered pipeline with one orchestrator,
governed top-to-bottom by a fixed safety contract.

V3 keeps that shape and expands it into a **unified autonomous control plane**:
GPU, fans, RAM, network, power, RGB, updates, and future domains are not separate
utility clones. They are thin sensor/actuator adapters feeding one governor. The
heavy part of the system is the cross-domain reasoning loop; each domain stays
small, bounded, reversible where it mutates, and audited. Vendor tools such as
Afterburner, iCUE, Ryzen Master, and Speedtest are capability references, not
architecture references.

V3 explicitly includes an **Afterburner-class GPU tuning adapter** as a planned
domain tool. It should start as read-mostly observability for GPU clocks, power,
limits, performance-cap reasons, memory clocks, utilization, and profile history.
Owner-commanded write tools can follow one capability at a time, such as power
limit, clock offset, memory offset, voltage/frequency curve, or fan behavior.
Each write capability needs its own deterministic safe-action registry entry,
snapshot/restore path, verification, audit trail, and kill switch before any
autonomous use. This is a thin adapter under the governor, not a heavyweight
Afterburner clone and not unrestricted autonomous overclocking.

---

## 1. The apex: the safety contract

Everything below is subordinate to the safety contract documented in
[`LEARNING_SAFETY_RULES.md`](../LEARNING_SAFETY_RULES.md). The non-negotiables that
shape every layer:

- Never suspend, kill, or deprioritize the user's or protected/agentic processes.
- No BIOS / firmware / voltage / RAM-timing / driver-branch changes; no silent updates.
- Every autonomous action is reversible and audited; a deterministic safety floor
  always runs underneath the learning/ML layer.
- Prevention is **suppress-only** (it can hold a discretionary action, never invent one).
- Manual mode selection always bypasses learned guardrails.
- Low-level controls such as fan curves, GPU tuning, RGB buses, BIOS, voltage,
  firmware, and driver changes stay out of autonomous execution unless a future
  deterministic safe-action registry entry is explicitly designed, approved,
  bounded, reversible, and audited.

These are not enforced by one module; they are invariants the whole hierarchy is
designed around. The precedence order in §3 is how they are realized at runtime.

---

## 2. The layered architecture (structural macro view)

Modules are grouped into layers L0 (closest to the OS / entry) through L8
(frontend). Data flows **up** the stack as telemetry and **down** as decisions;
`system.js` (L7) is the deliberate wide-fan-in orchestrator that wires the layers
together. The canonical membership is `MODULE_LAYERS` in `server/precedence.js`.

```
                ┌─────────────────────────────────────────────────────────┐
   L8 Frontend  │ public/  app.js · index.html · lab.html · styles.css    │
                └───────────────▲───────────────────────┬─────────────────┘
                          status/SSE (read)        commands (POST)
                ┌───────────────┴───────────────────────▼─────────────────┐
   L7 Orchestr. │ system.js  — telemetry capture · observer loop · state · │
                │             relief actions · persistence · applyMode     │
                └─▲────▲────▲────────▲────────▲────────▲────────▲──────────┘
                  │    │    │        │        │        │        │
   L6 Persist./   │ ledger lock snapshots audit-archive audit-export       │
      Audit/Sess. │ sessions context-sessions diagnostic-traps             │
                  │ convergence offenders            (← upward cycles, §5)  │
                  │    │    │        │        │        │        │
   L5 Autonomy/ML │ ml-governor ml-decision-ledger ml-executor             │
                  │ ml-optimizer ml-action-registry      (Levels 2–5, §6)   │
                  │    │    │        │        │
   L4 Learning/   │ learning efficacy relief attribution self-health       │
      Efficacy    │ self-treatment external-performance-knowledge          │
                  │    │    │        │
   L3 Power Res.  │ adapters · power-adaptive (the resolver) · planner      │
                  │    │    │
   L2 Classify/   │ thermal-hierarchy thermal-trend policy invariants       │
      Policy      │ failures failure-prevention/-proactive/-remediation     │
                  │    │
   L1 Telemetry   │ live · presentmon · updates · hardware-profile           │
                  │    │
   L0 Entry/Cfg   │ index.js (HTTP/routes) · config.js (constants/modes)    │
                  └─────────────────────────────────────────────────────────┘
```

Each layer has a single responsibility:

- **L0 Entry/Config** — process entry, HTTP routing, and the immutable constants
  (paths, mode definitions, protected-app rules, default state).
- **L1 Telemetry & Capture** — turns the live machine into samples (SSE hub, tiered
  sampling cadence, frame timing, update inventory) and compares existing live
  telemetry with the read-only expected hardware profile. The profile reports
  drift but grants no mutation authority.
- **L2 Classification & Policy** — the "what is happening" layer: thermal severity,
  predictive trend, failure catalog, and `policy.js` (workload classification +
  health + the band-first gate).
- **L3 Power Resolution** — the "what plan should be active" layer: `power-adaptive.js`
  resolves an adaptive target tier inside the mode's band; `planner.js` turns policy
  into dry-run/live action plans; `adapters.js` declares trust levels.
- **L4 Learning & Efficacy** — bounded, advisory memory: per-mode session outcomes,
  action-efficacy, relief gates/backoff, root-cause attribution, internal self-care,
  and hardware-scoped external performance lessons. The 5800X-era lessons are
  currently historical/inactive and cannot inform hypotheses until revalidated
  on the installed 5950X.
- **L5 Autonomy & ML** — the governor/optimizer rank safe actions; the decision ledger
  verifies them; the executor dispatches evidence-gated, kill-switchable executions
  through the action registry.
- **L6 Persistence/Audit/Sessions** — durable record-keeping and session history.
- **L7 Orchestrator** — `system.js` runs the observer loop and owns all I/O.
- **L8 Frontend** — the cockpit UI that reads status and issues commands.

---

## 3. The master precedence order (decision macro view)

When multiple concerns are live at once, they are resolved in this fixed order
(rank 0 = highest precedence). This is the single most important hierarchy in the
project; the per-gate detail is in [`PRECEDENCE.md`](./PRECEDENCE.md) and the data
is `MASTER_PRECEDENCE` in `server/precedence.js`.

| Rank | Concern | Wins because… |
| --- | --- | --- |
| 0 | **Crash / failure remediation** | Stability beats everything; bypasses all discretionary gates. |
| 1 | **Critical thermal** | Hardware protection; floors power now, may switch modes. |
| 2 | **Hot thermal / Strained health** | Settles at the home base; blocks climbing. |
| 3 | **Gaming supremacy** | An active game is never interrupted for discretionary reasons. |
| 4 | **Band-first ordering** | Use the in-mode power band before switching modes. |
| 5 | **Manual-transition hold** | A recent human choice is respected for its window. |
| 6 | **Stability dwell** | A candidate must persist before it is applied. |
| 7 | **Auto-apply cooldown** | Rate-limit on autonomous switches. |
| 8 | **Workload classification** | The normal driver — only once all the above clear. |
| 9 | **Comfort / idle / guardrail cap** | Power-saving and learned caution operate last. |

Read it as a sentence: **crash/failure → thermal-critical → thermal-hot/strained →
gaming-hold → band-first → manual-hold → stability-dwell → cooldown → workload →
comfort/idle.**

---

## 4. Data flow & the control loop

**Per-tick data flow (bottom-up then top-down):**

```
 sensors/telemetry (L1)  ──►  classify: thermal + policy + health (L2)
        ──►  resolve adaptive power target inside the band (L3)
        ──►  learning/efficacy bias + ML governor ranking (L4/L5)
        ──►  observer gate chain decides target mode (L7)
        ──►  applyMode / converge power plan ──►  audit + ledger (L6)
        ──►  status broadcast over SSE ──►  cockpit (L8)
```

**The health control loop** (the order Codex established; see PLAN.md): the observer
runs **detect → remediate → verify → learn → prevent** each cycle. Detection comes
from L1/L2, remediation from L3/L7, verification + learning from L4/L5, and prevention
is the suppress-only recurrence-control step. The deterministic safety floor (thermal
convergence, crash downshift) runs **independently underneath** the learning/ML layer
so it can never be gated away.

---

## 5. Cross-cutting structure notes

- **The orchestrator hub.** `system.js` (L7) imports from every layer; this is
  intentional, not accidental coupling. Two modules import *back* into it, forming
  documented upward cycles: `convergence.js ⇄ system.js` and `offenders.js ⇄ system.js`
  (`KNOWN_DEPENDENCY_CYCLES`). They are safe (function-level, not load-time) but are
  the natural seams if the orchestrator is ever split.
- **Pure vs effectful.** L2–L5 are mostly pure functions (testable in isolation);
  all I/O, persistence, and Windows calls are concentrated in L7. The resolver
  (`computeAdaptiveTarget`) is deliberately pure and is the single source of truth
  for "what power plan should be active right now."

---

## 6. Autonomy levels (learning/ML macro view)

The learning/ML stack is described by a maturity ladder (`AUTONOMY_LEVELS`):

| Level | Name | Status | Meaning |
| --- | --- | --- | --- |
| 2 | Baseline learner | implemented | Session scores, guardrails, efficacy, app reputation — advisory only. |
| 3 | Governor ranking | implemented | Ranks safe actions from evidence; shadow/observe. |
| 4 | Verified shadow loop | implemented | Ledger records → verifies (~45 s) → promotes prevention candidates. |
| 5 | Constrained execution | implemented | Evidence-gated live dispatch via the action registry; kill switch; deterministic floor. |
| 6 | (prohibited) | out of scope | Process control, driver/BIOS/firmware automation, self-promoting policies. |

The boundary between Level 5 and Level 6 is the heart of the safety contract:
**unconstrained reasoning, constrained execution.** The governor may reason across
every PC domain, but it may only ever call a whitelisted, reversible handler — and
only after verified evidence, with a kill switch, above an always-on deterministic
floor. Unregistered ideas remain recommendations, report entries, or future design
work; they do not become live authority by implication.

---

## 7. How to navigate this doc set

| You want to know… | Read |
| --- | --- |
| The big picture, layers, master order | this file (`ARCHITECTURE.md`) |
| Exactly what wins over what, gate by gate | [`PRECEDENCE.md`](./PRECEDENCE.md) |
| What each file does and how they depend | [`MODULE_MANIFEST.md`](./MODULE_MANIFEST.md) |
| The same data, machine-readable | [`server/precedence.js`](../server/precedence.js) |
| The behavioral plan & history | [`../PLAN.md`](../PLAN.md) |
| The learning/ML safety rules | [`../LEARNING_SAFETY_RULES.md`](../LEARNING_SAFETY_RULES.md) |
