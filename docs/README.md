# Documentation Hub

The organizing systems for the PC Control Plane, in three tiers. Start here.

## The three-tier organization system

| Tier | Document | Answers |
| --- | --- | --- |
| **Macro** | [`ARCHITECTURE.md`](./ARCHITECTURE.md) | The system-of-systems map: layers (L0–L8), the master precedence order, data flow, autonomy levels. |
| **Micro** | [`PRECEDENCE.md`](./PRECEDENCE.md) | Every decision gate, in execution order — the single "what wins over what" reference. |
| **Structural** | [`MODULE_MANIFEST.md`](./MODULE_MANIFEST.md) | Every module, its layer, purpose, dependencies; endpoints; frontend; conventions. |

All three are mirrored, machine-readable, in [`../server/precedence.js`](../server/precedence.js)
— the canonical registry. It imports the live bands/ladder/thresholds from their
owning modules, so the docs and code can never silently disagree. A self-check,
[`../tests/precedence-check.mjs`](../tests/precedence-check.mjs), asserts the registry
matches the real code.

## The wider doc set

| Document | Purpose |
| --- | --- |
| [`../PLAN.md`](../PLAN.md) | The behavioral plan, architecture narrative, and change history. |
| [`../LEARNING_SAFETY_RULES.md`](../LEARNING_SAFETY_RULES.md) | The numbered safety contract for the learning/ML layer. |
| [`../README.md`](../README.md) | Project overview and run instructions. |

## How to keep this current

- **Structure changed?** (a new module, a moved layer) → update `MODULE_LAYERS` in
  `precedence.js`; the manifest table in `MODULE_MANIFEST.md` follows.
- **A new decision gate or reordering?** → update the relevant chain in `precedence.js`
  and the matching section in `PRECEDENCE.md`.
- **A band/threshold changed?** → nothing to do here; the registry imports them live.
- Run `npm run check:architecture` after any of the above to confirm the registry
  still agrees with the code. The same self-check also runs before the main suite
  through `npm test`.
