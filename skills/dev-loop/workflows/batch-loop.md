# Workflow: Batch Loop

## Metadata

- id: `batch-loop`
- name: Batch Loop
- purpose: sequential execution of a queue of prepared changes as full cycles, each integrated into the base branch before the next starts
- version: 2
- scope: batch execution from status RUNNING to a terminal state
- owner: Orchestrator
- participants: Orchestrator (item cycles run the standard cycle roles per `dev-loop.md`)
- required: `dev-loop.md`, `../references/batch-schema.md`, `../references/state-schema.md`, `../references/state-machine.md`, `../references/git-lifecycle.md`, `../commands/index.md`
- references: `../commands/exec.md`, `../roles/orchestrator.md`
- related: none
- loading: Orchestrator loads this Workflow after `/dev-loop batch` step 7. Follow `../SKILL.md`, section 4.

## Preconditions

- `.execution/batch.yaml` exists, status RUNNING, batch Approval recorded in
  `loop-log.md` (`BATCH_STARTED`).
- No cycle of dev-lane origin outside the batch: the batch holds the dev lane and
  dispatches its item cycles one at a time (invariant, `batch-schema.md`, section 3).
  Parked `PLANNED` cycles do not conflict; their exec continuation waits until the
  batch releases the dev lane (`state-machine.md`, section 1a).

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
- Input: `batch.yaml`
- Actions:
  1. Select the next item: status PENDING, all `requires` are DONE. Items whose
     `requires` includes a BLOCKED item → BLOCKED (dependency blocked;
     `batch-schema.md`, section 5), loop-log `ITEM_BLOCKED` with the dependency.
  2. No PENDING item with satisfied `requires` remains → BSTEP_04.
  3. Start the item's cycle per `/dev-loop exec` steps 2–9 with the batch exceptions
     (`batch-schema.md`, section 7): no per-item Approval (the APPROVAL event
     references the batch); the statement comes from the queue snapshot; the cycle's
     `integration` strategy and `git_templates` resolve as usual at cycle creation.
  4. Item PENDING → RUNNING, `plan_id` bound; backlog synchronization
     (`batch-schema.md`, section 6); loop-log `ITEM_STARTED` (item id, plan id).
- Check: the cycle structure exists; the item transition is recorded.
- Transitions: → BSTEP_02.

### BSTEP_02 — Wait and route the item result

- Actor: Orchestrator
- Actions: the item's cycle runs to a terminal state by its own workflow
  (`dev-loop.md`) — Orchestrator follows the standard cycle mechanics inside it.
  Classify the outcome:
  1. Cycle COMPLETED, finalization green → item DONE; `result`: base commit (or PR
     reference for `integration.strategy: pr`); backlog sync; loop-log
     `ITEM_COMPLETED`. → BSTEP_01.
  2. Item-scoped failure (`batch-schema.md`, section 5): cycle COMPLETED with a
     failed finalization by the item's cause, or cycle BLOCKED, or RECOVERY_FAILED on
     the item's own state →
     - `on_item_failure: continue` → item BLOCKED, loop-log `ITEM_BLOCKED` (Action
       required per notifications), → BSTEP_01;
     - `on_item_failure: stop` → item BLOCKED, batch BLOCKED, loop-log
       `BATCH_BLOCKED`, → BSTEP_03.
  3. Systemic failure → batch BLOCKED regardless of the policy, loop-log
     `BATCH_BLOCKED` with the cause (Action required). The current item keeps its
     status; the item cycle state is preserved. → BSTEP_03.
- Control commands (`/dev-loop pause`, `/dev-loop cancel`) act from any step; their
  batch behavior is defined in their command files.

### BSTEP_03 — Batch BLOCKED

- Actor: Orchestrator
- Actions: `batch.yaml` status BLOCKED; notification with the cause and the queue
  position (Action required).
- Exit: `/dev-loop resume` after the cause is resolved (`../commands/resume.md`): the
  failed item re-runs (status PENDING again) or is marked BLOCKED by the user's
  decision; batch RUNNING, loop-log `BATCH_RESUMED`. → BSTEP_01.

### BSTEP_04 — Batch COMPLETED

- Actor: Orchestrator
- Entry condition: all items are terminal (DONE or BLOCKED).
- Actions: `batch.yaml` status COMPLETED; loop-log `BATCH_COMPLETED`; final
  notification: per-item results (base commit / PR reference / blocker essence),
  totals (done/blocked counts), the integration strategy used; archive
  `.execution/batch.yaml` to `.execution/batch-history/<batch-id>.yaml`
  (`batch-schema.md`, section 9). Terminal state.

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
