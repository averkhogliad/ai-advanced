# Dev Loop Command: /dev-loop batch

## Metadata

- id: `dev-loop-command-batch`
- version: 2
- owner: Orchestrator
- scope: behavior of the batch command `/dev-loop batch` — the outer loop over a queue of changes
- required: `../references/state-schema.md`, `../references/batch-schema.md`, `../references/state-machine.md`, `../references/git-lifecycle.md`
- references: `index.md`, `../roles/orchestrator.md`, `../workflows/batch-loop.md`, `../providers/index.md`, `exec.md`
- related: none
- status: approved

## Semantics

`/dev-loop batch [<source>]` runs the outer loop: a queue of prepared changes is
executed as sequential full cycles — one item = one cycle with its own `plan-id` —
each integrated into the base branch before the next item starts. Queue sources, the
snapshot, and the failure policy are owned by `../references/batch-schema.md`; the
batch algorithm — by `../workflows/batch-loop.md`. This file owns the start command
only.

## Argument

- a file path — a queue file (yaml entry list) or an openspec selection file
  (`../references/batch-schema.md`, section 2);
- the literal `openspec` — all pending openspec changes;
- absent — auto by the resolved planning provider (`batch-schema.md`, section 2).

For a path — verify the file exists and is accessible before the Readiness Check.
Missing/inaccessible → reject with a reason; step 2 is not performed.

## Steps

| # | Step | Actor | Outcome |
|---|---|---|---|
| 1 | Registry, per the lanes (`../references/state-machine.md`, section 1a): a dev-lane cycle (RUNNING/GATE/PAUSED or dev-origin BLOCKED) → reject: plan_id + link to `/dev-loop status`. A cycle in PLANNING → reject: the interactive planning session is single. A PLANNED cycle (PENDING) → allowed: it stays parked, its exec continuation waits until the batch releases the dev lane. An active batch (`.execution/batch.yaml` exists) → reject: batch_id + link to `/dev-loop status`. A PAUSED/BLOCKED batch → reject: resume or cancel it first | Orchestrator | — |
| 2 | Resolve the source per `batch-schema.md`, section 2; build the queue (ids, titles, statements, `requires`) | Orchestrator | Empty queue or invalid entries (duplicate ids, `requires` to missing ids, empty statement) → reject with the itemized list; batch is not created |
| 3 | Resolve `integration.strategy` from `dev-loop/config.yaml` (`../references/state-schema.md`, section 3a); `noop` → reject with the reason: the batch requires an integrating strategy (`batch-schema.md`, section 7) | Orchestrator | — |
| 4 | Organizational Readiness Check, same as `/dev-loop exec` step 2 (`exec.md`) | Orchestrator | Failure → report with the list of unresolved items; batch is not created |
| 5 | Create `.execution/batch.yaml` (status READY) with the queue snapshot; fix `integration_strategy` and `on_item_failure` (resolved from config, defaults per `../references/state-schema.md`, section 3a) in it | Orchestrator | — |
| 6 | Approval request: the full queue — per item: id, title, statement essence, `requires`; plus the failure policy and the integration strategy. Wait for explicit consent | Orchestrator | Refusal → delete `.execution/batch.yaml`, notification. Batch is not created |
| 7 | Approval received → status RUNNING; `loop-log.md`: `BATCH_STARTED` | Orchestrator | Then — Workflow `../workflows/batch-loop.md` |

Per-item Approval is not requested: the batch Approval covers the whole queue
(`batch-schema.md`, section 7). A material change to an item's statement mid-batch is
a PLAN blocker, never an autonomous edit of the queue snapshot.

## Out of scope of this command

The batch algorithm (item dispatch, waiting, failure routing, completion) is owned
by `../workflows/batch-loop.md`. Control over a running batch: `/dev-loop status`,
`/dev-loop pause`, `/dev-loop resume`, `/dev-loop cancel` — extended with their
batch behavior.
