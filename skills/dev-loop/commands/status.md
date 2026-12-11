# Dev Loop Command: /dev-loop status

## Metadata

- id: `dev-loop-command-status`
- version: 4
- owner: Orchestrator
- scope: behavior of the read-only command `/dev-loop status`
- required: `../references/state-schema.md`
- references: `index.md`, `../roles/orchestrator.md`, `../references/state-machine.md`, `../references/git-lifecycle.md`
- related: none
- status: approved

Read command, always available, no mutations. Shared command rules and notification
formats — `index.md`.

Output:

- cycle status, `plan_version`, `gate_rounds_used`;
- task table: ID, status, iteration, session, agent, `current_step`, `last_heartbeat`
  (from `state.yaml` and the active session's `*-rN-s<seq>.state.yaml`);
- active agents; blockers from state.yaml;
- last 10 events of log.md;
- git: working branch, active worktrees and task branches;
- filesystem boundary: result of `fs-check` (`scripts/dev-loop-fs.mjs`) for the
  active or named cycle. Violations are reported, never repaired.

The output is assembled by
`node <skill-dir>/scripts/dev-loop-report.mjs status [--plan <plan-id>]` (markdown to
stdout; the sections and their order are the list above). The command is read-only:
success prints the rendered report and exits 0; a refusal prints exactly one JSON line
with exit 2/3/4 and is a blocker, never a reason to assemble the report by hand. The
`fs-check` block is a spawn of
`scripts/dev-loop-fs.mjs fs-check`: violations are rendered as facts; a spawn refusal
is rendered as a fact line and does not turn the report into a failure. Without
`--plan`, more than one dev-lane holder in `.execution/index.md` is refused as
`lane_ambiguous` (a dev-lane holder is RUNNING/GATE/PAUSED or a BLOCKED cycle whose
origin is RUNNING/GATE; PLANNING-origin BLOCKED belongs to the planning lane and
PLANNED-origin BLOCKED holds no lane).

With an active batch (`.execution/batch.yaml` exists) the batch block is shown first:
batch id, status, source, queue position, per-item table (id, title, status,
`plan_id`, `result`), `on_item_failure` policy, `integration_strategy`; then the
active item cycle's data.

No dev-lane cycle and no active batch — parked PLANNED cycles from
`.execution/index.md` (each: plan-id, plan_version, `planning_ref`,
`precondition_cycles`) plus completed cycles and archived batches from
`.execution/index.md` and `.execution/batch-history/`. In this parked mode the cycle
sections (Tasks, Active agents, Blockers, Last 10 events, Git, fs-check) are not
rendered: there is no subject cycle.
