# Planning Provider: openspec

## Metadata

- id: `dev-loop-provider-openspec`
- version: 4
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
   `openspec instructions` for the artifacts.
2. Produce the change artifacts per the schema's artifact graph. `design` and
   `tasks` are mandatory (preconditions); the remaining artifacts, for example
   `proposal` and `specs`, follow the schema.
3. Gate: `openspec validate` on the change. The gate is blocking
   (`index.md`, rule 5): failed → Planner reworks the artifacts; after 2 failed
   attempts the cycle is BLOCKED with the category per the cause.
4. Compile `design` and `tasks` into the Loop's `plan.md`: atomic tasks with ID,
   requirement, expected result, acceptance criteria, dependencies, `areas`,
   complexity estimate, executor specialization; traceability to the change's
   requirements. Compilation preserves the artifact texts as the source; `plan.md`
   is the Loop-internal projection, artifacts remain in the change directory.
5. Gate (second, blocking together with step 3): the compiled `plan.md` passes the
   plan quality checklist (`../references/agent-contracts.md`, section 13). The CLI
   gate validates the artifacts; the checklist validates the projection — neither
   replaces the other.

## Output

`plan.md` per the Loop's plan format (`index.md`, rule 2). PLAN_READY after the plan
is written and the gate is green.

## Batch input

A batch item sourced from openspec (`../references/batch-schema.md`, section 2)
references an existing change. For such an item the provider compiles `plan.md` from
the existing change's artifacts: `openspec new change` is skipped; the `design` and
`tasks` artifacts are read as created; the validation gate (`openspec validate`)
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
- Archiving the change (`openspec archive`) happens after the cycle is COMPLETED, on
  the user's decision, outside the Loop's mechanics.
