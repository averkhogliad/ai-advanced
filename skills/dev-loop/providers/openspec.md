# Planning Provider: openspec

## Metadata

- id: `dev-loop-provider-openspec`
- version: 5
- owner: Planner
- scope: the openspec planning provider — change artifacts via the openspec CLI,
  compiled into `plan.md`
- required: `index.md`
- references: `../roles/planner.md`, `../commands/plan.md`
- related: none
- status: implemented

## Input

The approved task statement plus project context.

## Preconditions

- The openspec CLI (~2.x, pin recorded in `dev-loop/config.yaml`,
  `providers.openspec.version`) is installed and runnable.
- `openspec/` is initialized in the project (`openspec init`). A missing
  initialization is a provider refusal with category EXTERNAL, not a reason to
  initialize it autonomously.
- The workflow schema is resolved from `dev-loop/config.yaml`
  (`providers.openspec.schema`; `../references/state-schema.md`, section 3a).
  Key absent → the default of the key from `../references/config.defaults.yaml`.
  Checks at start:
  - the schema exists in the project (`openspec schemas`) — otherwise a refusal
    with category EXTERNAL;
  - the schema defines the `design` and `tasks` artifacts
    (`openspec templates --schema <name> --json`). The Loop compiles `plan.md`
    from `design` and `tasks`; a schema without them cannot express the plan —
    a refusal with category PLAN.

The provider uses the CLI directly; openspec-related skills are not loaded.

## Flow

1. Create an OpenSpec change for the task statement:
   `openspec new change --schema <name>` (or the equivalent CLI path) — the
   schema name is passed explicitly from the resolved schema and overrides the
   project default in openspec's own configuration; follow
   `openspec instructions` for the artifacts. The created (or, for a pre-referenced
   statement, referenced) change id is the cycle's `planning_ref`
   (`../references/state-schema.md`, section 3) — Orchestrator fixes it in
   `state.yaml`; it is the binding between the cycle and the change.
2. Produce the change artifacts per the schema's artifact graph. `design` and
   `tasks` are mandatory (preconditions); the remaining artifacts, for example
   `proposal` and `specs`, follow the schema.
3. Gate: `openspec validate` on the change. The gate is blocking
   (`index.md`, rule 5): failed → Planner reworks the artifacts; after 2 failed
   attempts the cycle is BLOCKED with the category per the cause.
4. Compile `design` and `tasks` into the Loop's `plan.md`: atomic tasks with ID,
   requirement, expected result, acceptance criteria, dependencies, `areas`,
   complexity estimate; traceability to the change's
   requirements. Compilation preserves the artifact texts as the source; `plan.md`
   is the Loop-internal projection, artifacts remain in the change directory.
5. Gate (second, blocking together with step 3): the compiled `plan.md` passes the
   plan quality checklist (`../references/agent-contracts.md`, section 13). The CLI
   gate validates the artifacts; the checklist validates the projection — neither
   replaces the other.

## Output

`plan.md` per the Loop's plan format (`index.md`, rule 2). PLAN_READY after the plan
is written and the gate is green.

## Status correspondence

The CLI carries no per-change status field: an unarchived change in
`openspec/changes/` is by itself not evidence of execution. The authority for "what
is a plan and what is work" is the cycle status in `.execution/` plus the
`planning_ref` binding; the observable correspondence:

| Cycle status | Observable openspec-side fact | Meaning |
|---|---|---|
| `PLANNING` | the change is created, artifacts authored | planning output |
| `PLANNED` | the change exists, tasks not started | parked plan, not work |
| `RUNNING` / `GATE` | implementation per `plan.md` | work in progress |
| `COMPLETED` | implementation done, change not archived | done; awaiting the archive decision (`commands/index.md`) |
| `CANCELLED` / terminal `BLOCKED` | the change per the terminal disposition (Boundaries) | closed |

Task checkboxes inside the change artifacts are openspec-side semantics: the Loop
does not update them and does not infer execution state from them.

## Batch input

A batch item sourced from openspec (`../references/batch-schema.md`, section 2)
references an existing change. For such an item the provider compiles `plan.md` from
the existing change's artifacts: `openspec new change` is skipped; the `design` and
`tasks` artifacts are read as created; the `planning_ref` of the cycle is the item's
change id; the validation gate (`openspec validate`)
applies unchanged. A missing or unreadable change id is a refusal with category
EXTERNAL. Artifact gaps (no `design` or `tasks` yet) — the provider completes them
per the schema before the gate, same as in the standard Flow.

## Refusals

- CLI unavailable, wrong version, `openspec/` not initialized → EXTERNAL.
- Configured schema not found in the project → EXTERNAL.
- Statement cannot be expressed as a change with specs → PLAN.
- Schema lacks the `design` or `tasks` artifact → PLAN.

## Boundaries

- `openspec/config.yaml` and the schema settings are owned by the openspec tooling;
  the Loop does not read or modify them. The schema name from `dev-loop/config.yaml`
  is passed to the CLI as a flag on each change; the provider does not edit
  openspec's files.
- Archive: the change is archived (`openspec archive`) by the user after the cycle is
  COMPLETED. The COMPLETED notification carries the decision point
  (`../commands/index.md`): mark the change tasks done (openspec-side) and archive,
  or keep the change unarchived. The Loop does not run `openspec archive` and does
  not edit the change artifacts after the planning gates pass.
- Terminal disposition: a cycle CANCELLED or terminal BLOCKED leaves its change in
  one of two dispositions — kept (stays in `openspec/changes/` as a record) or
  removed (deleted through the CLI). The disposition is a user decision, recorded in
  the final notification and in `loop-log.md` through `dev-loop-wal.mjs append`;
  without a decision the change stays kept.
