# Dev Loop Batch Schema

## Metadata

- id: `dev-loop-batch-schema`
- version: 3
- owner: Orchestrator
- scope: the batch layer — backlog format, queue sources and snapshot, batch.yaml schema, batch states and transitions, failure policy, backlog synchronization
- required: none
- references: `state-schema.md`, `state-machine.md`, `git-lifecycle.md`, `../commands/index.md`, `../commands/exec.md`
- related: none
- status: approved

Loading: this document is a canonical source. Cross-references are informational;
mandatory loading follows `../SKILL.md`, section 4.

## 1. Backlog — `dev-loop/backlog.yaml`

The builtin planning provider has no own registry of prepared statements; the backlog
is that registry. Location: `<repo-root>/dev-loop/backlog.yaml`, next to
`config.yaml`. A versioned project file: the user owns it like any project file. It is
prepared-specification input, not runtime state — runtime state lives in
`.execution/`.

```yaml
- id: CH-101
  title: <short title>
  statement: <inline text | relative path to a file with the statement>
  status: queued          # backlog | queued | running | done | blocked
  requires: [CH-100]      # optional: ids that must be done before this item
  plan_id: ~              # set by Orchestrator when the item's cycle starts
```

Rules:

1. `id` — unique within the file, stable. `requires` — ids of entries of the same
   file; a reference to a missing id is a validation failure of the batch start.
2. `statement` — a prepared task statement per the Substantive Readiness Check
   standard (`../commands/exec.md`, step 3). The backlog does not hold raw ideas;
   an unfit statement is returned to the user by the item cycle's Substantive
   Readiness Check as an item failure, not fixed autonomously.
3. Statuses:
   - `backlog` — parked; the auto source does not take it.
   - `queued` — selected for the next batch; the auto source takes all `queued`
     entries in file order.
   - `running` — the item's cycle is active; set by Orchestrator together with
     `plan_id`.
   - `done` — the item's cycle COMPLETED and finalization into the base branch is
     green; set by Orchestrator.
   - `blocked` — the item ended BLOCKED, RECOVERY_FAILED, or with a failed
     finalization; set by Orchestrator; `plan_id` points to the evidence in
     `.execution/<plan-id>/`.
4. Ownership: entry texts, statuses `backlog|queued`, and the entry set — the user.
   Statuses `running|done|blocked` and `plan_id` — Orchestrator, only for entries of
   the active batch, only those two fields, by targeted edits. A full-file rewrite by
   Orchestrator is prohibited.
5. The user does not edit entries in status `running`: the authoritative state of a
   running batch is `batch.yaml` (section 3); on divergence the snapshot wins.

## 2. Queue sources and resolution

A batch takes its queue from exactly one source, resolved in this priority:

1. `/dev-loop batch <path>` — a file list. Two accepted forms:
   - a queue file: the entry format of section 1 (a yaml list with `id`, `title`,
     `statement`, optional `requires`) — the backlog format without the backlog's
     status semantics;
   - an openspec selection file: one openspec change-id per line; the ids select
     pending openspec changes, the change artifacts are the statement source.
2. `/dev-loop batch openspec` — all pending openspec changes (`openspec list`), in
   CLI order.
3. `/dev-loop batch` without an argument — auto by the resolved planning provider:
   `openspec` → rule 2 of this section; `builtin` → all backlog entries in status
   `queued`, in file order. For `builtin`: no `dev-loop/backlog.yaml`, or no `queued`
   entries → reject with the reason; no queue is guessed.

The resolved queue is snapshotted into `batch.yaml` (section 3) before the batch
Approval request. After the snapshot the source does not affect the running batch:
user edits of the backlog and new openspec changes apply to the next batch, not to
the running one. The snapshot is the only source of truth of the queue.

## 3. `batch.yaml` schema

At most one active batch at a time — the batch holds the dev lane for its item
cycles (`state-machine.md`, section 1a, Lanes). Parked `PLANNED` cycles and planning
during a batch are allowed; their exec continuation waits until the batch releases
the dev lane. Location: `.execution/batch.yaml`.

```yaml
version: 1
batch_id: <batch-id>
status: RUNNING            # READY|RUNNING|PAUSED|BLOCKED|COMPLETED|CANCELLED
paused_from: null          # RUNNING|null; applies only to PAUSED
source: builtin-backlog | file:<path> | openspec[:<path>]
integration_strategy: squash  # squash | merge-no-ff | pr; noop is rejected at start
on_item_failure: continue    # continue | stop
updated: <ISO-8601>

items:
  - id: CH-101              # queue id: backlog id, queue-file id, or openspec change id
    title: <short title>
    statement: <statement text or reference>
    status: PENDING        # PENDING|RUNNING|DONE|BLOCKED
    requires: []           # item ids that must be DONE before this item starts
    plan_id: ~             # set when the item's cycle is created
    result: ~              # terminal note: base commit / PR reference / blocker essence
```

Rules:

- `batch_id` — unique within `.execution/batch-history/`; default form
  `<YYYYMMDD>-<short-slug>`, or a user-provided name.
- All fields are mandatory; not applicable — `null` with a comment.
- Item statuses are the batch-level projection of a cycle: `PENDING` — in queue;
  `RUNNING` — the item's cycle is active; `DONE` — cycle COMPLETED and finalization
  green; `BLOCKED` — the item ended without integration (evidence in the item
  cycle's `.execution/<plan-id>/log.md`).
- `batch.yaml` is written by Orchestrator only. It is not a WAL: the batch history is
  the event sequence in `loop-log.md` (section 8); the consistency idea of the cycle
  WAL (`state-schema.md`, section 6) applies to the pair `batch.yaml` + `loop-log.md`:
  a discrepancy is resolved from the events, an unresolvable one is RECOVERY_FAILED
  with a user decision.
- A completed (or cancelled) batch: the file moves to
  `.execution/batch-history/<batch-id>.yaml`; `.execution/batch.yaml` no longer
  exists (no active batch).

## 4. Batch states and transitions

States: `READY` (snapshot created, awaiting batch Approval), `RUNNING`, `PAUSED`,
`BLOCKED`, `COMPLETED`, `CANCELLED`.

| Transition | Guard |
|---|---|
| `READY → RUNNING` | batch Approval received; recorded in `loop-log.md` |
| `RUNNING → RUNNING` | the next item dispatched (item states per section 3) |
| `RUNNING → PAUSED` | `/dev-loop pause`: the active item cycle pauses first, then the batch |
| `PAUSED → RUNNING` | `/dev-loop resume`: the paused item cycle resumes, or the queue continues |
| `RUNNING → BLOCKED` | a systemic failure, or an item failure under `on_item_failure: stop` |
| `BLOCKED → RUNNING` | `/dev-loop resume` after the cause is resolved; the failed item re-runs (status PENDING again) or is marked BLOCKED by the user's decision |
| `RUNNING → COMPLETED` | all items are terminal (DONE or BLOCKED) |
| any → `CANCELLED` | `/dev-loop cancel`: the active item cycle cancels first, then the batch |

## 5. Failure policy

An item failure is classified:

- **Item-scoped**: the item's cycle ended BLOCKED (PLAN / iteration limit /
  unresolvable technical blocker), or RECOVERY_FAILED on the cycle's own state, or
  the finalization into the base branch failed by the item's own cause (conflict, red
  tests of the item's integration).
- **Systemic**: the environment broke — repository unavailable, `.execution/` not
  writable, planning-provider tooling dead, repeated infra failures across items. Two
  consecutive interruptions with Infra-retries inside one item's cycle (≥ 2
  `SESSION_INTERRUPTED` + `INFRA_RETRY` pairs in a row in its `log.md`) are treated as
  systemic too: the harness session layer is unreliable for this item.
  A systemic failure does not belong to any single item.

Routing:

1. Item-scoped + `on_item_failure: continue` (default): the item gets BLOCKED in
   `batch.yaml`, the batch continues with the next executable item. Items whose
   `requires` includes the blocked item also get BLOCKED — the item-level mirror of
   the task-level rule (`state-machine.md`, section 7.1: an independent executable
   remainder does not halt).
2. Item-scoped + `on_item_failure: stop`: the item BLOCKED, batch BLOCKED, Action
   required; `/dev-loop resume` continues from it.
3. Systemic: batch BLOCKED always, regardless of the setting; Action required.

No automatic retry of a BLOCKED item inside the same batch: the item ended after its
own caps. Re-run: resolve the cause, re-queue the item (backlog status `queued`
again, or a new batch with a queue file), or run it as a single `/dev-loop exec`
cycle.

## 6. Backlog synchronization

Synchronization is event-driven, on item transitions only; no periodic refresh:

1. Item cycle created → the backlog entry gets `status: running`, `plan_id` set.
2. Item DONE → `status: done`; `plan_id` kept as the evidence pointer.
3. Item BLOCKED → `status: blocked`.
4. Divergence: the backlog entry is gone or its text changed when Orchestrator
   writes — the batch does not stop. `batch.yaml` wins; the miss is recorded in the
   item's `result` and in the `loop-log.md` event detail; the entry is not
   resurrected and the queue is not rewritten.

Sources other than the builtin backlog have no synchronization target; steps 1–3
simply do not apply to them.

## 7. Item cycle mechanics

Each item runs as a full cycle per `../commands/exec.md` and
`../workflows/dev-loop.md`, with two batch-driven differences:

1. No per-item Approval: the batch Approval covers the whole queue (the queue was
   shown in full before consent). The item cycle's APPROVAL event references the
   batch: detail `batch <batch-id> item <item-id>`.
2. The item statement comes from the queue snapshot; the cycle's Readiness Checks
   run as usual. A material gap in an item statement is an item failure (BLOCKED
   with clarifications reported to the user), not a batch stop.

A material change to an item's statement mid-batch is a PLAN blocker routed per the
cycle rules; the queue snapshot is never rewritten autonomously. The batch is
rejected at start when `integration.strategy` is `noop` (section 3): sequential
integration assumes each next item starts from a base containing the previous one.

## 8. loop-log.md batch events

Batch lifecycle events go to `loop-log.md` (`state-schema.md`, section 8a). The
subject field carries the batch id; ITEM events carry the item id in the detail.

Events (closed list): `BATCH_STARTED`, `ITEM_STARTED`, `ITEM_COMPLETED`,
`ITEM_BLOCKED`, `BATCH_BLOCKED`, `BATCH_PAUSED`, `BATCH_RESUMED`, `BATCH_COMPLETED`,
`BATCH_CANCELLED`.

## 9. Archive

On COMPLETED or CANCELLED: `.execution/batch.yaml` moves to
`.execution/batch-history/<batch-id>.yaml`. The archive file is read-only: batch
settings and per-item results stay there; per-item evidence stays in each cycle's
`.execution/<plan-id>/`.
