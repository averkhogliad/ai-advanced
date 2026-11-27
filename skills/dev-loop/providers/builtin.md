# Planning Provider: builtin

## Metadata

- id: `dev-loop-provider-builtin`
- version: 2
- owner: Planner
- scope: the builtin planning provider — direct `plan.md` authoring
- required: `../roles/planner.md`
- references: `../references/agent-contracts.md`, `index.md`
- related: none
- status: implemented

## Input

The approved task statement plus project context.

## Preconditions

None. Default provider: used when `dev-loop/config.yaml` is absent or does not set
`planning.provider`.

## Flow

The Planner performs the `PLANNING`-stage responsibilities of its role contract
directly: analyze the project context, decompose into atomic tasks, plan into
`plan.md`. No intermediate artifact format, no external tools.

Gate: the plan quality checklist (`../references/agent-contracts.md`, section 13) —
blocking (`index.md`, rule 5): a failed check → Planner reworks the plan; after 2
failed attempts the cycle is BLOCKED with the category per the cause.

## Output

`plan.md` per the Loop's plan format (`index.md`, rule 2). PLAN_READY after the plan
is written.

## Refusals

None specific to the provider; planning problems route per `../commands/plan.md`.
