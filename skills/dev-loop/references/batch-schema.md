# Dev Loop Batch Schema

## Metadata

- id: `dev-loop-batch-schema`
- version: 6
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
   file; for the builtin source the **resolved batch is the scope**: a required id
   must be in the queue resolved for this batch. A reference to a `done`/`backlog`
   entry outside the queue is `missing_requires`; backlog-wide done prerequisites are
   a separate feature, not part of the batch resolver. A reference to a missing id is
   a validation failure of the batch start.
2. `statement` — a prepared task statement per the Substantive Readiness Check
   standard (`../commands/exec.md`, step 3). The backlog does not hold raw ideas;
   an unfit statement is returned to the user by the item cycle's Substantive
   Readiness Check as an item failure, not fixed autonomously.
3. Statuses:
   - `backlog` — parked; the auto source does not take it.
   - `queued` — selected for the next batch; the auto source takes all `queued`
     entries in file order.
   - `running` — the item's cycle is active; set by `item-apply --op start`
     together with `plan_id`.
   - `done` — the item's cycle COMPLETED and finalization into the base branch is
     green; set by `item-apply --op done`.
   - `blocked` — the item ended BLOCKED, RECOVERY_FAILED, or with a failed
     finalization; set by `item-apply --op blocked`; `plan_id` points to the
     evidence in `.execution/<plan-id>/`.
4. Ownership: entry texts, statuses `backlog|queued`, and the entry set — the user.
   Statuses `running|done|blocked` and `plan_id` — `dev-loop-batch.mjs item-apply`,
   only for entries of the active batch, only those two fields, by targeted edits.
   A changed value loses its own comment; neighbouring lines and the user's comments
   stay byte-for-byte (`state-io` verbatim). A full-file rewrite by Orchestrator is
   prohibited and has no command: the CLI accepts no flag for any other backlog
   field, and the sync guard rejects an edit outside
   `entry[id=<item>].status|plan_id`.
5. The user does not edit entries in status `running`: the authoritative state of a
   running batch is `batch.yaml` (section 3); on divergence the snapshot wins.

## 2. Queue sources and resolution

A batch takes its queue from exactly one source. `dev-loop-batch.mjs queue-resolve`
performs the resolution and the itemized validation; `snapshot` reuses the same
resolution before writing `batch.yaml`.

1. `--source <path>` — a file list. The form is discriminated by the first non-empty,
   non-comment line: it starts with `- ` → a queue file; otherwise → an openspec
   selection (one change-id per line). `--format queue|selection` overrides the
   discriminator. A queue file uses the entry format of section 1 (`id`, `title`,
   `statement`, optional `requires`); its `status` has no backlog semantics and is
   ignored. A selection entry gets `title = id`, `requires: []` and
   `statement = openspec:<change-id>`; the reference is expanded by the cycle's
   Readiness Check through the selected adapter, not by the batch script.
2. `--source openspec` — the optional openspec adapter: all pending changes via
   `openspec list --json`, in CLI order. The adapter reads `id` or `name` (the
   openspec CLI 2.x emits `name`; `id` wins when both are present) and optional
   `title` (`title` absent → id) and writes the bare `openspec:<change-id>`
   reference as the statement. A missing CLI, a non-zero exit, non-JSON output or
   an entry with neither `id` nor `name` is an explicit refusal (`openspec_failed`);
   openspec is not a dependency of the script.
3. No `--source` — auto by the resolved planning provider (`state-schema.md`,
   section 3a): `builtin` → all backlog entries in status `queued`, in file order;
   `openspec` → rule 2. No `dev-loop/backlog.yaml`, no `queued` entries, or any other
   provider → reject with the reason; no queue is guessed.

Validation is itemized (`issues[]`), not first-failure: duplicate `id`, `requires` to
an absent id, empty/whitespace `statement`, missing `id`/`title`, an `id` outside
`ITEM_RE`, and an empty file queue are separate entries; any issue rejects the
resolution (`queue_invalid`). `requires` is batch-scoped for the builtin source: an
entry in the backlog that is not in the resolved queue (including a `done` entry) is
`missing_requires`; backlog-wide done prerequisites are a separate feature.
`statement` passes verbatim (path vs inline is decided by the cycle's Readiness Check).

The resolved queue is snapshotted into `batch.yaml` (section 3) before the batch
Approval request. `snapshot` requires a clean resolution and a non-`noop`
`integration.strategy`. The batch id is `<YYYYMMDD>-batch<n>` (n — the minimal free
number in `batch-history/`) or an explicit `--batch-id`; it must satisfy `ITEM_RE` and
be unique in `batch-history/`. After the
snapshot the source does not affect the running batch: user edits of the backlog and
new openspec changes apply to the next batch, not to the running one. The snapshot
is the only source of truth of the queue.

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

tooling:                   # optional; absent in a legacy snapshot
  freeze:
    frozen_at: <ISO-8601>
    root: <absolute skill root>
    files:
      - path: SKILL.md     # relative to the skill root
        sha256: <hex>

items:
  - id: CH-101              # queue id: backlog id, queue-file id, or openspec change id
    title: <short title>
    statement: <statement text or reference>
    status: PENDING        # PENDING|RUNNING|DONE|SATISFIED|BLOCKED
    requires: []           # item ids that must be DONE or SATISFIED before this item starts
    plan_id: null          # set when the item's cycle is created
    result: null           # terminal note: base commit / PR reference / blocker essence / already-integrated essence
```

Rules:

- `batch_id` — unique within `.execution/batch-history/`; `ITEM_RE`
  (`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`); default form `<YYYYMMDD>-batch<n>` (n — the
  minimal free number), override `--batch-id`. The loop-log append passes it as
  `--subject <batch-id> --subject-kind batch`.
- All fields are mandatory; not applicable — `null` with a comment. Fresh snapshots
  spell null as `null`; a legacy `~` keeps its spelling until an edit touches it.
- `tooling.freeze` is the snapshot's manifest of the whole skill directory: every
  regular file (relative path + sha256), the absolute root, and the freeze stamp.
  The mandatory core is `SKILL.md`, `scripts/dev-loop-fs.mjs`,
  `scripts/utc-now.mjs`; a missing core rejects the snapshot (`tooling_missing`).
  An absent `tooling` block is a legacy snapshot: the preflight is skipped and the
  command reports `tooling_frozen: false`.
- Item statuses are the batch-level projection of a cycle: `PENDING` — in queue;
  `RUNNING` — the item's cycle is active; `DONE` — cycle COMPLETED and finalization
  green; `SATISFIED` — the change is already integrated in the base line: recorded by
  `item-apply --op satisfied` (`--commit` is machine-verified reachable from HEAD),
  no new work produced (section 7, rule 6); `BLOCKED` — the item ended without
  integration (evidence in the item cycle's `.execution/<plan-id>/log.md`).
- `snapshot`, `item-apply` and `batch-apply` are the only writers. `batch.yaml` is not
  a WAL: the batch history is the event sequence in `loop-log.md` (section 8); the
  consistency idea of the cycle WAL (`state-schema.md`, section 6) applies to the
  pair `batch.yaml` + `loop-log.md`. Every mutating command starts with a full
  replay; a discrepancy is `batch_divergent`, resolved from the events, an
  unresolvable one is RECOVERY_FAILED with a user decision.
- `source` is `builtin-backlog`, `file:<path>` (queue file) or `openspec[:<path>]`
  (adapter, or a selection file). Only the builtin backlog has a synchronization
  target (section 6).
- A completed (or cancelled) batch: `dev-loop-batch.mjs archive --batch <id>` moves
  the file to `.execution/batch-history/<batch-id>.yaml` and verifies the bytes;
  `.execution/batch.yaml` no longer exists (no active batch).

## 4. Batch states and transitions

States: `READY` (snapshot created, awaiting batch Approval), `RUNNING`, `PAUSED`,
`BLOCKED`, `COMPLETED`, `CANCELLED`.

| Transition | Command | Guard |
|---|---|---|
| `READY → RUNNING` | `batch-apply --op start` | batch Approval received; `BATCH_STARTED` recorded |
| `RUNNING → RUNNING` | `item-apply --op start\|done\|satisfied\|blocked` | item states per section 3 |
| `RUNNING → PAUSED` | `batch-apply --op pause` | the active item cycle pauses first, then the batch; `paused_from` recorded |
| `PAUSED → RUNNING` | `batch-apply --op resume` | the paused item cycle resumes, or the queue continues |
| `RUNNING → BLOCKED` | `batch-apply --op block` (manual) or `item-apply --op blocked` | a systemic failure, or an item failure under `on_item_failure: stop` |
| `BLOCKED → RUNNING` | `batch-apply --op resume [--requeue <item>]` | the cause is resolved; a BLOCKED item re-runs as PENDING (result cleared) or stays BLOCKED by the user's decision; its BLOCKED item cycle is cancelled first (section 5, rule 1) |
| `RUNNING → COMPLETED` | `batch-apply --op complete` | all items are terminal (DONE, SATISFIED or BLOCKED) |
| any → `CANCELLED` | `batch-apply --op cancel` | the active item cycle cancels first, then the batch |

### Auto-continuation invariant (`continue-check`)

After every item result the Orchestrator calls
`dev-loop-batch.mjs continue-check [--batch-id <id>]` (read-only, exit 0 for any
state). The machine states are:

| state | Condition | reason |
|---|---|---|
| `continue` | a PENDING item has every `requires` DONE or SATISFIED | `next=<item-id>` |
| `complete` | all items terminal | `all_terminal` (or `batch_terminal` for a cancelled batch) |
| `blocked_stop` | nothing executable; the remainder is blocked | `no_executable` |
| `paused` | the batch is PAUSED (or still READY) | `batch_paused` / `batch_ready` |
| `systemic_blocked` | the batch is BLOCKED | `batch_blocked_systemic` (also `batch_blocked_stop_policy` / `batch_blocked` for a manual stop) |

`continue` is not a decision point: the next dispatch/terminal transition happens in
the same turn, without a user question. `item-apply --op done|blocked` and
`batch-apply --op block|complete` return the same check as
`continuation: { required: bool, next: <item-id>|<reason> }`.

### Stall guard

`dev-loop-stall.mjs` is a tracked background process started right after
`batch-apply --op start`. A stall is: batch RUNNING, a non-empty PENDING remainder,
the last item event in `loop-log.md` is `ITEM_COMPLETED` or `ITEM_SATISFIED` (no
`ITEM_STARTED` after it), silence longer than `batch.stall_timeout_min` (`state-schema.md`, section 3a),
and no fresh item-cycle session state. It prints nothing while healthy; on a stall it
exits 2 with `{reason: "batch_stall", batch, item, idle_ms}`. The wake-up is handled
as `continue-check` → dispatch, never as a user question. Exit 0 is a silent stop
(`batch_paused|batch_terminal|stopped|max_lifetime`), exit 3 is an operating error
(`stall_error`). Pause/terminal transitions create `<execution_dir>/stall.stop`
through `dev-loop-note.mjs stop-file --file stall.stop`; the guard consumes it.

## 5. Failure policy

An item failure is classified:

- **Item-scoped**: the item's cycle ended BLOCKED (PLAN / iteration limit /
  unresolvable technical blocker), or RECOVERY_FAILED on the cycle's own state, or
  the finalization into the base branch failed by the item's own cause (conflict, red
  tests of the item's integration).
- **Systemic**: the environment broke — repository unavailable, `.execution/` not
  writable, planning-provider tooling dead, repeated infra failures across items, or
  a skill drift detected by the tooling preflight (`tooling_changed`, section 7).
  A systemic failure does not belong to any single item.
- **Deterministic pair rule**: two consecutive interruptions with Infra-retries
  inside one item's cycle are treated as systemic. `dev-loop-batch.mjs systemic-scan
  --plan <plan-id>` formalises it greedily over the event sequence: a maximal run of
  only `SESSION_INTERRUPTED`/`INFRA_RETRY` events is counted left-to-right, a pair is
  adjacent `SESSION_INTERRUPTED, INFRA_RETRY`; `systemic = max pairs >= 2`. A damaged
  line is listed in `damaged[]` and the parseable remainder is counted. The judgment
  of the other systemic signs stays with the agent; the script never classifies a
  failure on its own.

Routing (`item-apply --op blocked --kind <item-scoped|systemic>`):

1. Item-scoped + `on_item_failure: continue` (default): the item gets BLOCKED in
   `batch.yaml`, the batch continues with the next executable item. Items whose
   `requires` transitively includes the blocked item also get BLOCKED — the
   item-level mirror of the task-level rule (`state-machine.md`, section 7.1: an
   independent executable remainder does not halt). Each cascaded item gets its own
   `ITEM_BLOCKED` with `dependency=<direct-blocker>` and a backlog sync.
2. Item-scoped + `on_item_failure: stop`: the item BLOCKED, batch BLOCKED,
   `BATCH_BLOCKED by=stop-policy`, Action required; `/dev-loop resume` continues
   from it, no cascade is applied.
3. Systemic: batch BLOCKED always, regardless of the setting; the item keeps its
   status; `BATCH_BLOCKED by=systemic`, Action required.
4. Contradiction guard: `--kind item-scoped` with `--plan <plan-id>` runs
   `systemic-scan` for that plan; `systemic: true` refuses the mutation with
   `systemic_rule` and routes the classification to systemic. The Orchestrator passes
   `--plan` whenever the item has a cycle.
5. Lane release: a BLOCKED item cycle keeps the dev lane (`state-machine.md`,
   section 1a) and refuses the next item's cycle start with `dev_lane_busy`. Before
   the next dispatch — under the `continue` policy, and on
   `batch-apply --op resume` with or without `--requeue` — the Orchestrator runs the
   cancel protocol on the BLOCKED item's cycle (`../commands/cancel.md`, steps 1-7
   only; the batch itself is not cancelled). Evidence stays in
   `.execution/<plan-id>/` and the item's `result`. A `dev_lane_busy` refusal naming
   the item cycle during batch dispatch is this step missed, not a new failure:
   cancel the cycle and retry the dispatch once. A refusal that names no batch item
   is a real blocker.

No automatic retry of a BLOCKED item inside the same batch: the item ended after its
own caps. Re-run: `batch-apply --op resume --requeue <item>` (result cleared), a new
batch, or a single `/dev-loop exec` cycle.

## 6. Backlog synchronization

Synchronization is event-driven by `item-apply`, on item transitions only; no periodic
refresh. Only `source: builtin-backlog` has a target; other sources skip it.

1. `item-apply --op start` → the backlog entry gets `status: running`, `plan_id` set.
2. `item-apply --op done` → `status: done`; `plan_id` kept as the evidence pointer.
3. `item-apply --op satisfied` → `status: done` (the change is already implemented);
   `plan_id` untouched — the completed prior cycle when the item ran, absent when it
   never started.
4. `item-apply --op blocked` (item-scoped, policy `continue`) → `status: blocked` for
   the item and every cascaded item.
5. The sync is a targeted edit of exactly `status` and `plan_id`; a changed value
   loses its own comment, neighbouring entries and untouched fields stay verbatim.
   A full-file rewrite is prohibited and has no command.
6. Divergence: the backlog entry is gone or its text changed when the sync runs — the
   batch does not stop. `batch.yaml` wins; the edit is still applied when possible;
   the divergence is recorded in the item's `result` (` | backlog-divergence` for a
   changed text, `backlog-missing` for an absent entry) and in the event detail
   (`sync=stale` / `sync=missing`). The entry is not resurrected and the queue is not
   rewritten. An absent `backlog.yaml` makes every change `missing` (one divergence
   fact per call).

## 7. Item cycle mechanics

Each item runs as a full cycle per `../commands/exec.md` and
`../workflows/dev-loop.md`, with batch-driven differences:

1. No per-item Approval: the batch Approval covers the whole queue (the queue was
   shown in full before consent). The item cycle's APPROVAL event references the
   batch: detail `batch <batch-id> item <item-id>`.
2. The item statement comes from the queue snapshot; the cycle's Readiness Checks
   run as usual. A material gap in an item statement is an item failure (BLOCKED
   with clarifications reported to the user), not a batch stop.
3. The plan bundle is `item-apply --op start --plan <plan-id>`: the item goes RUNNING,
   `plan_id` is bound, `ITEM_STARTED` is recorded, and the backlog is synchronized.
   The batch script never creates the cycle structure; the Orchestrator starts the
   cycle through the standard exec path.
4. Auto-continuation is the default route (section 4): after `ITEM_COMPLETED` the
   Orchestrator runs `continue-check` and dispatches in the same turn. A user question
   on that route is prohibited; questions remain for a material statement/scope
   change, an EXTERNAL blocker, and `on_item_failure: stop`.
5. Tooling preflight: before `ITEM_STARTED`, `item-apply --op start` recomputes the
   `tooling.freeze` manifest. A changed, missing or added file, or a different skill
   root, refuses the start with `tooling_changed` (a systemic class, section 5) and
   the item does not start. Continuation after the change is an explicit
   `batch-apply --op refreeze-tools --reason <text>`: it recomputes the manifest,
   writes the new freeze, records `BATCH_REFROZEN` (reason + discrepancy paths), and
   returns the batch to RUNNING. A legacy snapshot without `tooling.freeze` skips the
   preflight (`tooling_frozen: false`).

A material change to an item's statement mid-batch is a PLAN blocker routed per the
cycle rules; the queue snapshot is never rewritten autonomously. The batch is
rejected at start when `integration.strategy` is `noop` (section 3): sequential
integration assumes each next item starts from a base containing the previous one.
6. Already integrated in the base: when a queue item's change is factually already
   implemented and integrated (a COMPLETED cycle with the same `planning_ref` in
   `.execution/index.md`, or a DONE item of an archived batch), the Orchestrator
   shows the fact in the batch Approval (step 6 of `../commands/batch.md`) and the
   user decides — exclude the item, or keep it. A kept item never runs as a work
   cycle when the fact is known before dispatch: it is recorded through
   `item-apply --op satisfied --commit <sha> --result <text>` (PENDING route; no
   cycle is created, `plan_id` stays null; the result names the completed cycle and
   the integrated commit). When the replay cycle has already run — the review passed,
   `integration-merge` refused `nothing_staged` at zero diff — the Orchestrator first
   releases the lane (section 5, rule 5), then records `satisfied` with the cycle's
   `plan_id` named in the result. A replay whose review did not pass routes like any
   other item failure (section 5).

## 8. loop-log.md batch events

Batch lifecycle events go to `loop-log.md` (`state-schema.md`, section 8a) through
`dev-loop-wal.mjs append --journal loop-log --subject <batch-id> --subject-kind batch
--event <EVENT> --detail <text>`. The subject field carries the batch id; ITEM events
carry the item id in the detail.

Events (closed list): `BATCH_STARTED`, `ITEM_STARTED`, `ITEM_COMPLETED`,
`ITEM_SATISFIED`, `ITEM_BLOCKED`, `BATCH_BLOCKED`, `BATCH_PAUSED`, `BATCH_RESUMED`,
`BATCH_COMPLETED`, `BATCH_CANCELLED`, `BATCH_REFROZEN`.

Detail grammar: ` | `-separated segments; the leading machine segments are
`k=<v>` (`item=`, `plan=`, `dependency=`, `requeue=`, `by=`, `sync=`, `result=`,
`reason=`, `items=`, `strategy=`, `on_item_failure=`, `paused_from=`, `done=`,
`blocked=`, `changes=`, `paths=`), the tail is free prose. Replay reads only the
machine segments; an event without a recognised prefix is `unchecked` (a warning, not
a refusal). `BATCH_REFROZEN` is the deliberate extension of the closed event list
for the tooling refreeze: its detail carries the reason and the discrepancy paths.
`BATCH_COMPLETED` carries `done=`, `blocked=` and, when non-zero, `satisfied=`.


## 9. Archive

On COMPLETED or CANCELLED: `dev-loop-batch.mjs archive --batch <id>` moves
`.execution/batch.yaml` to `.execution/batch-history/<batch-id>.yaml`, re-reads the
destination and verifies byte identity and parseability; the source must be absent.
A refusal leaves the source intact (`batch_not_terminal`, `archive_exists`,
`no_active_batch`). A repeated call after a completed move reports
`already_moved: true` with exit 0. The archive file is read-only: batch settings and
per-item results stay there; per-item evidence stays in each cycle's
`.execution/<plan-id>/`. No command writes into `batch-history/` except this move.
An archived file that the parser cannot read (for example one with YAML block scalars)
is not an error of the Loop: `dev-loop-report.mjs status` lists it as
`(<batch-id> (unreadable: <reason>))`, nothing is blocked by it, and batch-id
uniqueness is judged by file names.
