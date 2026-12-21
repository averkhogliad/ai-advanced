# Workflow: Batch Loop

## Metadata

- id: `batch-loop`
- name: Batch Loop
- purpose: sequential execution of a queue of prepared changes as full cycles, each integrated into the base branch before the next starts
- version: 3
- scope: batch execution from status RUNNING to a terminal state
- owner: Orchestrator
- participants: Orchestrator (item cycles run the standard cycle roles per `dev-loop.md`)
- required: `dev-loop.md`, `../references/batch-schema.md`, `../references/state-schema.md`, `../references/state-machine.md`, `../references/git-lifecycle.md`, `../commands/index.md`
- references: `../commands/exec.md`, `../roles/orchestrator.md`
- related: none
- loading: Orchestrator loads this Workflow after `/dev-loop batch` step 7. Follow `../SKILL.md`, section 4.

## Preconditions

- `.execution/batch.yaml` exists, status RUNNING, batch Approval recorded in
  `loop-log.md` (`BATCH_STARTED` by `batch-apply --op start`).
- `dev-loop-stall.mjs` was started right after `BATCH_STARTED` (tracked background,
  `batch.stall_timeout_min`; `stall.stop` on pause/terminal).
- No cycle of dev-lane origin outside the batch: the batch holds the dev lane and
  dispatches its item cycles one at a time (invariant, `batch-schema.md`, section 3).
  Parked `PLANNED` cycles do not conflict; their exec continuation waits until the
  batch releases the dev lane (`state-machine.md`, section 1a).
- The auto-continuation invariant is machine-checked: after every item result,
  `dev-loop-batch.mjs continue-check` decides the next step; a `continue` state is
  not a user decision point (`batch-schema.md`, section 4).

## Outputs

| Output | Format | Correctness criterion |
|---|---|---|
| Item cycles | one full cycle per item per `dev-loop.md` | Completion Criteria of the cycle Workflow |
| `batch.yaml` | consistent with `loop-log.md` | `batch-schema.md`, section 3 |
| Base-branch integration | per-item finalization per strategy | `git-lifecycle.md`, section 8 |
| User notifications | per `../commands/index.md` | every decision point accompanied by Action required |
| Archive | `.execution/batch-history/<batch-id>.yaml` | `batch-schema.md`, section 9 |

## Execution Algorithm

The dispatch loop is explicit: BSTEP_01 → BSTEP_02 repeat until an exit condition
(BSTEP_04) holds. Transitions only by the step tables.

### BSTEP_01 — Item dispatch

- Actor: Orchestrator
- Input: `batch.yaml`; `dev-loop-batch.mjs item-select --batch <id>`
- Actions:
  1. Select the next item: `item-select` returns the first PENDING item whose
     `requires` are DONE; `item: null` → BSTEP_04. `blocked_dependencies` lists
     PENDING items held by a BLOCKED dependency. The replay block is read-only
     diagnostics; a mutating command refuses `batch_divergent`.
  2. No executable PENDING item remains → BSTEP_04.
  3. Start the item's cycle per `/dev-loop exec` steps 2–9 with the batch exceptions
     (`batch-schema.md`, section 7): no per-item Approval (the APPROVAL event
     references the batch); the statement comes from the queue snapshot; the cycle's
     `integration` strategy and `git_templates` resolve as usual at cycle creation.
     The cycle structure is created by the Orchestrator through the standard exec
     path, not by a batch command. A refusal of the cycle-start path with
     `dev_lane_busy` that names a batch item's cycle means the lane release of the
     failure routing (`batch-schema.md`, section 5, rule 5) was missed: run the
     cancel protocol on that cycle and retry the dispatch once; a refusal that
     names no batch item is a blocker.
  4. Bind the item and dispatch: `item-apply --batch <id> --item <id> --op start
     --plan <plan-id>`. It runs the tooling preflight; on `tooling_changed` the item
     does not start: classify it as systemic and `batch-apply --op block` → BSTEP_03.
     On success it writes `ITEM_STARTED`, sets PENDING → RUNNING + `plan_id`, and
     synchronizes the backlog (`batch-schema.md`, section 6). A `blocked` item is
     produced by `item-apply --op blocked`; the cascade of PENDING items whose
     `requires` transitively reach it is part of the same command.
- Check: the cycle structure exists; the item transition, the event and the backlog
  are consistent.
- Transitions: → BSTEP_02.

### BSTEP_02 — Wait and route the item result

- Actor: Orchestrator
- Actions: the item's cycle runs to a terminal state by its own workflow
  (`dev-loop.md`) — Orchestrator follows the standard cycle mechanics inside it.
  Classify the outcome:
  1. Cycle COMPLETED, finalization green → `item-apply --op done --result <base
     commit|PR ref>`; item DONE, backlog sync, `ITEM_COMPLETED`.
  2. Zero-diff replay: the review passed and the integration ref used
     `nothing_staged` (the base already satisfies the plan) → release the lane
     (`batch-schema.md`, section 5, rule 5), then
     `item-apply --op satisfied --commit <plan-base> --result <essence> --plan
     <plan-id>`; item SATISFIED, `ITEM_SATISFIED`, like `done` for continuation.
     A replay whose review did not pass routes as an item failure per this list.
  3. Item-scoped failure (`batch-schema.md`, section 5): cycle COMPLETED with a
     failed finalization by the item's cause, cycle BLOCKED, or RECOVERY_FAILED on
     the item's own state → `item-apply --op blocked --kind item-scoped --result
     <essence> --plan <plan-id>`:
     - `on_item_failure: continue` → item BLOCKED + cascade, `ITEM_BLOCKED`
       (Action required per notifications), → BSTEP_01;
     - `on_item_failure: stop` → item BLOCKED, batch BLOCKED, `BATCH_BLOCKED
       by=stop-policy`, → BSTEP_03.
  4. Systemic failure → `item-apply --op blocked --kind systemic` (or
     `batch-apply --op block` for a manual environment stop): batch BLOCKED
     regardless of the policy, `BATCH_BLOCKED` with the cause (Action required).
     The current item keeps its status; the item cycle state is preserved. →
     BSTEP_03.
  5. The deterministic pair rule is enforced by the command: `--kind item-scoped
     --plan <plan-id>` runs `systemic-scan`; two pairs refuse `systemic_rule` and
     route the failure to systemic. Other systemic signs (environment, repository,
     tooling) remain an agent judgment; `tooling_changed` is the machine-detected
     one.
- Continuation: after a `done`/`blocked` result, run `continue-check` (or read the
  returned `continuation`) and perform the next dispatch or terminal transition in
  the **same turn**. `continue` is not a decision point; a user question on this
  route is prohibited. A stall wake-up (`batch_stall`) is handled the same way:
  `continue-check` → dispatch, never a user question.
- Control commands (`/dev-loop pause`, `/dev-loop cancel`) act from any step; their
  batch behavior is defined in their command files and creates `stall.stop` for the
  guard.

### BSTEP_03 — Batch BLOCKED

- Actor: Orchestrator
- Actions: the batch is already BLOCKED by the command; notification with the cause
  and the queue position (Action required). Start the pause protocol:
  `dev-loop-note.mjs stop-file --exec-dir <execution_dir> --op create --file stall.stop`.
- Exit: `/dev-loop resume` after the cause is resolved (`../commands/resume.md`):
  `batch-apply --batch <id> --op resume [--requeue <item>]`; a requeued item returns
  to PENDING with `result: null`, the batch is RUNNING and `BATCH_RESUMED` is
  recorded. A tooling cause additionally needs `batch-apply --op refreeze-tools
  --reason <text>`. Before the resume, every BLOCKED item cycle of the batch that
  will not keep its BLOCKED item is cancelled (section 5, rule 5); a requeued item's
  cycle is always cancelled first — the re-run starts a fresh cycle. → BSTEP_01.

### BSTEP_04 — Batch COMPLETED

- Actor: Orchestrator
- Entry condition: all items are terminal (DONE, SATISFIED or BLOCKED).
- Actions: `batch-apply --batch <id> --op complete` (status COMPLETED,
  `BATCH_COMPLETED` with done/blocked totals and the strategy); create `stall.stop`
  for the guard; final notification: per-item results (base commit / PR reference /
  blocker essence), totals, the integration strategy used; then
  `dev-loop-batch.mjs archive --batch <id>` (move + byte verification,
  `batch-schema.md`, section 9). Terminal state.

## Completion Criteria

COMPLETED is set only when all hold simultaneously:

1. Every queue item has status DONE or BLOCKED in `batch.yaml`.
2. Every DONE item has a recorded green finalization: the base-branch commit, or the
   PR reference for the `pr` strategy.
3. Batch events are recorded continuously in `loop-log.md`; `batch.yaml` is
   consistent with them.
4. The archive file exists in `.execution/batch-history/`; `.execution/batch.yaml` no
   longer exists.

## Error Handling and Escalation

Inside an item cycle — the cycle's own table (`dev-loop.md`). Batch-level
escalations are owned by `batch-schema.md`, section 5: an item-scoped failure routes
by `on_item_failure`, a systemic failure always halts the batch. General rules: no
continuation after a halt-requiring error; every escalation is recorded in
`loop-log.md` with the actual cause.
