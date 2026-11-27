# Planning Provider Index

## Metadata

- id: `dev-loop-planning-providers`
- version: 3
- owner: Orchestrator
- scope: registry and resolution rules of planning providers
- required: none
- references: `../commands/plan.md`, `../references/state-schema.md`
- related: `../roles/planner.md`
- status: approved

Single source of provider identifiers and files. Validate a provider identifier
against this table before using a provider file.

| Provider | File | Status | External dependencies |
|---|---|---|---|
| `builtin` | `builtin.md` | implemented | none |
| `openspec` | `openspec.md` | implemented | openspec CLI ~2.x, `openspec/` initialized in the project |
| `tracker` | — | planned | — |
| `custom` | — | planned | — |

## Rules

1. Do not use a provider whose file is not listed here; `planned` rows have no
   contract yet.
2. Every provider produces the same output: `plan.md` in the format owned by
   `../references/agent-contracts.md` and `../roles/planner.md` — atomic tasks with
   ID, requirement, expected result, acceptance criteria, dependencies, `areas`,
   complexity estimate, executor specialization, traceability to the original
   requirements. The Loop does not know the source format of the plan. Every
   `plan.md` passes the quality checklist (`../references/agent-contracts.md`,
   section 13) before PLAN_READY.
3. Resolution: `planning.provider` from `dev-loop/config.yaml`
   (`../references/state-schema.md`, section 3a). File or key absent → the default
   of the key from `../references/config.defaults.yaml`. Unknown id → reject the
   planning operation with the reason.
4. The provider's own tooling settings live with the provider (for example
   `openspec/config.yaml` for the openspec CLI); the Loop does not read or duplicate
   them.
5. Gates are blocking: the provider's own validation gate and the plan quality
   checklist (`../references/agent-contracts.md`, section 13) — each independently:
   a failed gate → Planner rework within PLANNING; after 2 failed attempts (per
   gate) the cycle is BLOCKED with the category per the cause
   (`../commands/plan.md`).
6. A new provider: add a row, create the file with the contract sections
   (Input / Preconditions / Flow / Output / Refusals), set status `implemented`.
