# Planning Provider: openspec

## Metadata

- id: `dev-loop-provider-openspec`
- version: 1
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

The provider uses the CLI directly; openspec-related skills are not loaded. The
provider uses only the base `spec-driven` schema flow; custom schemas are out of
scope.

## Flow

1. Create an OpenSpec change for the task statement: `openspec new change` (or the
   equivalent CLI path); follow `openspec instructions` for the artifacts.
2. Produce the change artifacts per the schema: `proposal`, `specs`, `design`,
   `tasks`.
3. Gate: `openspec validate` on the change. The gate is blocking
   (`index.md`, rule 5): failed → Planner reworks the artifacts; after 2 failed
   attempts the cycle is BLOCKED with the category per the cause.
4. Compile `design` and `tasks` into the Loop's `plan.md`: atomic tasks with ID,
   requirement, expected result, acceptance criteria, dependencies, `areas`,
   complexity estimate, executor specialization; traceability to the change's
   requirements. Compilation preserves the artifact texts as the source; `plan.md`
   is the Loop-internal projection, artifacts remain in the change directory.

## Output

`plan.md` per the Loop's plan format (`index.md`, rule 2). PLAN_READY after the plan
is written and the gate is green.

## Refusals

- CLI unavailable, wrong version, `openspec/` not initialized → EXTERNAL.
- Statement cannot be expressed as a change with specs → PLAN.

## Boundaries

- `openspec/config.yaml` and the schema settings are owned by the openspec tooling;
  the Loop does not read or modify them.
- Archiving the change (`openspec archive`) happens after the cycle is COMPLETED, on
  the user's decision, outside the Loop's mechanics.
