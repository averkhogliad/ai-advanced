# Dev Loop Command: /dev-loop status

## Metadata

- id: `dev-loop-command-status`
- version: 2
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
- git: working branch, active worktrees and task branches.

With an active batch (`.execution/batch.yaml` exists) the batch block is shown first:
batch id, status, source, queue position, per-item table (id, title, status,
`plan_id`, `result`), `on_item_failure` policy, `integration_strategy`; then the
active item cycle's data.

No active batch and no active cycle — a list of completed ones from
`.execution/index.md` and archived batches from `.execution/batch-history/`.
