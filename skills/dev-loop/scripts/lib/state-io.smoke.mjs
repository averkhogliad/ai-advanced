#!/usr/bin/env node
/**
 * Smoke test for scripts/lib/state-io.mjs.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-0.md, section 7.1 (and the
 * arg-surface cases of section 7.3). Fixtures are synthetic per the accepted
 * decision 2; the schemas are state-schema.md section 3, batch-schema.md
 * section 3 and agent-contracts.md section 11.
 *
 * Run: node scripts/lib/state-io.smoke.mjs
 */

import {
  ScriptError, KINDS, EXIT, exitCodeOf, isScriptError,
} from './errors.mjs';
import {
  KIND, parseDoc, readData, getPath, editDoc, serializeDoc,
} from './state-io.mjs';
import { check, finish, refusal } from './smoke-harness.mjs';

function errorOf(fn) {
  return refusal(fn);
}

function malformedWith(name, fn, reason) {
  const err = errorOf(fn);
  const ok = err instanceof ScriptError && err.kind === KINDS.MALFORMED && err.reason === reason;
  check(name, ok, err ? `${err.kind}/${err.reason}: ${err.detail}` : 'no error thrown');
  if (err) check(`${name}: maps to exit 4`, exitCodeOf(err) === EXIT.MALFORMED);
  return err;
}

function refusedWith(name, fn, reason) {
  const err = errorOf(fn);
  const ok = err instanceof ScriptError && err.kind === KINDS.REFUSED && err.reason === reason;
  check(name, ok, err ? `${err.kind}/${err.reason}: ${err.detail}` : 'no error thrown');
  if (err) check(`${name}: maps to exit 2`, exitCodeOf(err) === EXIT.REFUSED);
  return err;
}

// --- fixtures ------------------------------------------------------------------

const FULL_STATE = String.raw`version: 1
plan_id: p1
status: REVIEW            # READY|PLANNING|PLANNED|RUNNING|GATE|PAUSED|BLOCKED|COMPLETED|CANCELLED
paused_from: null          # RUNNING|GATE|null
plan_version: 2
planning_provider: builtin # resolved from dev-loop/config.yaml at cycle creation
planning_ref: null         # provider's planning-artifact id
plan_base: null            # base commit the plan was validated against
                           # fixed after the planning-artifacts commit
precondition_cycles: []
integration:
  strategy: squash
  remote: null
git_templates:
  task_branch: exec/<task-id>-r<N>
  integration_subject: "[<task-id>] <title>"
  finalization_subject: "[<plan-id>] Final integration of execution cycle"
working_branch: exec/p1
base_branch: main
worktrees_root: D:\work\p1
execution_dir: C:\repo\.execution\p1
last_applied_event_id: 42
updated: 2026-12-10T10:00:00Z

budget:
  max_parallel: 3
  max_iterations_per_task: 15
  max_gate_rounds: 3
  gate_rounds_used: 0
  heartbeat_timeout_min: 7

tasks:
  - id: T1
    title: Auth flow
    status: REVIEW
    iteration: 2
    session: 1
    infra_retries: 0
    branch: exec/T1-r2
    worktree: D:\work\p1\T1-r2
    depends_on: [T3]
    areas: [src/auth]
    resets: []
    agent: backend/developer

blockers:
  - id: B1
    task: T2
    category: EXTERNAL
    description: upstream API is unavailable
    reported_by: reviewer
    event_id: 40
    since: 2026-12-10T09:00:00Z
`;

const FULL_BATCH = String.raw`version: 1
batch_id: 20261210-demo
status: RUNNING
paused_from: ~
source: builtin-backlog
integration_strategy: squash
on_item_failure: continue
updated: 2026-12-10T10:00:00Z

items:
  - id: CH-101
    title: Demo change
    statement: dev-loop/backlog/CH-101.md
    status: PENDING
    requires: []
    plan_id: ~
    result: ~
`;

const BATCH_RESULT = String.raw`version: 1
batch_id: b1
status: RUNNING
paused_from: ~
source: builtin-backlog
integration_strategy: squash
on_item_failure: continue
updated: 2026-12-10T10:00:00Z

items:
  - id: CH-101
    title: Demo
    statement: statement.md
    status: PENDING
    requires: []
    plan_id: ~
    result: ~
`;

const MICRO_FULL = String.raw`role: coder
attempt: r2
session: 1
status: running        # running | done | failed | blocked
current_step: implementing
last_heartbeat: 2026-12-10T10:00:00Z
iteration: 2
branch: exec/T1-r2
worktree: D:\work\p1\T1-r2
`;

const MICRO_PLANNER = String.raw`role: planner
session: 3
status: running
current_step: drafting plan
last_heartbeat: 2026-12-10T10:05:00Z
`;

const COMMENTED = String.raw`version: 1
plan_id: p4
status: RUNNING
paused_from: null  # не на паузе
`;

const NON_NULL_COMMENTED = String.raw`version: 1
plan_id: p7
status: RUNNING
paused_from: RUNNING  # was paused
`;

const MISSING_FIELDS = String.raw`version: 1
plan_id: p2
status: PLANNING
`;

const UNKNOWN_KEYS = String.raw`version: 1
plan_id: p3
status: RUNNING
custom_note: привет
custom_block:
  nested:
    deeper: 1
just an unknown top-level line
`;

const CRLF_STATE = 'version: 1\r\nplan_id: p5\r\nstatus: RUNNING\r\n';
const BOM_STATE = '\uFEFF' + 'version: 1\nplan_id: p6\nstatus: RUNNING\n';

function roundTrip(name, text, kind) {
  const doc = parseDoc(text, kind);
  check(`${name}: round-trip is byte-for-byte`, serializeDoc(doc) === text);
  return doc;
}

// --- errors.mjs ----------------------------------------------------------------

check('errors: refused maps to exit 2',
  exitCodeOf(new ScriptError(KINDS.REFUSED, 'x', 'y')) === EXIT.REFUSED);
check('errors: failure maps to exit 3',
  exitCodeOf(new ScriptError(KINDS.FAILURE, 'x', 'y')) === EXIT.FAILURE);
check('errors: malformed maps to exit 4',
  exitCodeOf(new ScriptError(KINDS.MALFORMED, 'x', 'y')) === EXIT.MALFORMED);
check('errors: an unknown kind maps to exit 3', exitCodeOf('weird') === EXIT.FAILURE);
check('errors: isScriptError distinguishes the hierarchy',
  isScriptError(new ScriptError(KINDS.FAILURE, 'x', 'y')) && !isScriptError(new Error('x')));

// --- state.yaml: full canonical fixture ----------------------------------------

const stateDoc = roundTrip('state: full canonical fixture', FULL_STATE, KIND.STATE);
const state = readData(KIND.STATE, FULL_STATE);
check('state: version/plan_id/status', state.version === 1 && state.plan_id === 'p1' && state.status === 'REVIEW');
check('state: paused_from and plan_version', state.paused_from === null && state.plan_version === 2);
check('state: provider fields and plan_base',
  state.planning_provider === 'builtin' && state.planning_ref === null && state.plan_base === null);
check('state: precondition_cycles is an empty array',
  Array.isArray(state.precondition_cycles) && state.precondition_cycles.length === 0);
check('state: integration map',
  state.integration.strategy === 'squash' && state.integration.remote === null);
check('state: git_templates map',
  state.git_templates.task_branch === 'exec/<task-id>-r<N>'
  && state.git_templates.integration_subject === '[<task-id>] <title>'
  && state.git_templates.finalization_subject === '[<plan-id>] Final integration of execution cycle');
check('state: branches and paths',
  state.working_branch === 'exec/p1' && state.base_branch === 'main'
  && state.worktrees_root === 'D:\\work\\p1' && state.execution_dir === 'C:\\repo\\.execution\\p1');
check('state: last_applied_event_id and updated',
  state.last_applied_event_id === 42 && state.updated === '2026-12-10T10:00:00Z');
check('state: budget map',
  state.budget.max_parallel === 3 && state.budget.max_iterations_per_task === 15
  && state.budget.max_gate_rounds === 3 && state.budget.gate_rounds_used === 0
  && state.budget.heartbeat_timeout_min === 7);
check('state: task fields',
  state.tasks.length === 1 && state.tasks[0].id === 'T1' && state.tasks[0].title === 'Auth flow'
  && state.tasks[0].status === 'REVIEW' && state.tasks[0].iteration === 2
  && state.tasks[0].session === 1 && state.tasks[0].infra_retries === 0
  && state.tasks[0].branch === 'exec/T1-r2' && state.tasks[0].worktree === 'D:\\work\\p1\\T1-r2'
  && state.tasks[0].agent === 'backend/developer');
check('state: task inline lists',
  JSON.stringify(state.tasks[0].depends_on) === '["T3"]'
  && JSON.stringify(state.tasks[0].areas) === '["src/auth"]'
  && JSON.stringify(state.tasks[0].resets) === '[]');
check('state: blocker fields',
  state.blockers.length === 1 && state.blockers[0].id === 'B1'
  && state.blockers[0].task === 'T2' && state.blockers[0].category === 'EXTERNAL'
  && state.blockers[0].description === 'upstream API is unavailable'
  && state.blockers[0].reported_by === 'reviewer' && state.blockers[0].event_id === 40
  && state.blockers[0].since === '2026-12-10T09:00:00Z');
check('state: getPath scalar', getPath(stateDoc, 'tasks[id=T1].status') === 'REVIEW');
check('state: getPath index', getPath(stateDoc, 'blockers[0].event_id') === 40);
check('state: getPath missing target is null', getPath(stateDoc, 'tasks[id=T9].status') === null);

// --- batch.yaml: tilde spelling and null semantics ------------------------------

const batchDoc = roundTrip('batch: full fixture', FULL_BATCH, KIND.BATCH);
const batch = readData(KIND.BATCH, FULL_BATCH);
check('batch: header fields',
  batch.version === 1 && batch.batch_id === '20261210-demo' && batch.status === 'RUNNING'
  && batch.paused_from === null && batch.source === 'builtin-backlog'
  && batch.integration_strategy === 'squash' && batch.on_item_failure === 'continue');
check('batch: item fields and tilde nulls',
  batch.items.length === 1 && batch.items[0].id === 'CH-101'
  && batch.items[0].title === 'Demo change' && batch.items[0].status === 'PENDING'
  && batch.items[0].plan_id === null && batch.items[0].result === null);
check('batch: requires is an empty array',
  Array.isArray(batch.items[0].requires) && batch.items[0].requires.length === 0);
check('batch: the tilde spelling survives round-trip',
  serializeDoc(batchDoc).includes('paused_from: ~')
  && serializeDoc(batchDoc).includes('plan_id: ~')
  && serializeDoc(batchDoc).includes('result: ~'));

// --- micro-state: full and Planner variant -------------------------------------

const microDoc = roundTrip('micro: full fixture', MICRO_FULL, KIND.MICRO);
const micro = readData(KIND.MICRO, MICRO_FULL);
check('micro: full fields',
  micro.role === 'coder' && micro.attempt === 'r2' && micro.session === 1
  && micro.status === 'running' && micro.current_step === 'implementing'
  && micro.last_heartbeat === '2026-12-10T10:00:00Z' && micro.iteration === 2
  && micro.branch === 'exec/T1-r2' && micro.worktree === 'D:\\work\\p1\\T1-r2');

const plannerDoc = roundTrip('micro: Planner variant', MICRO_PLANNER, KIND.MICRO);
const planner = readData(KIND.MICRO, MICRO_PLANNER);
check('micro: Planner variant missing fields are null',
  planner.role === 'planner' && planner.session === 3 && planner.status === 'running'
  && planner.current_step === 'drafting plan' && planner.attempt === null
  && planner.iteration === null && planner.branch === null && planner.worktree === null);
check('micro: no version is required', getPath(plannerDoc, 'role') === 'planner');

// --- comments, missing fields, unknown keys ------------------------------------

const commentedDoc = roundTrip('comments: null with a reason', COMMENTED, KIND.STATE);
check('comments: null value is parsed', getPath(commentedDoc, 'paused_from') === null);
const commentedEdit = editDoc(commentedDoc, [{ op: 'set', path: 'status', value: 'GATE' }]);
check('comments: a neighbouring edit keeps the comment',
  commentedEdit.text.includes('paused_from: null  # не на паузе'));
check('comments: the targeted field is changed',
  commentedEdit.text.includes('status: GATE') && !commentedEdit.text.includes('status: RUNNING'));

const missing = readData(KIND.STATE, MISSING_FIELDS);
check('missing: scalar fields read as null',
  missing.planning_ref === null && missing.plan_base === null && missing.plan_version === null
  && missing.worktrees_root === null);
check('missing: absent blocks read as [] or a map of nulls',
  missing.precondition_cycles.length === 0 && missing.tasks.length === 0 && missing.blockers.length === 0
  && missing.integration.strategy === null && missing.integration.remote === null
  && missing.git_templates.task_branch === null
  && missing.budget.max_parallel === null && missing.budget.heartbeat_timeout_min === null);
const missingDoc = parseDoc(MISSING_FIELDS, KIND.STATE);
check('missing: round-trip is byte-for-byte', serializeDoc(missingDoc) === MISSING_FIELDS);
const missingEdit = editDoc(missingDoc, [{ op: 'set', path: 'status', value: 'PLANNED' }]);
check('missing: an edit does not add absent fields',
  missingEdit.text === 'version: 1\nplan_id: p2\nstatus: PLANNED\n');
refusedWith('missing: a path to an absent field is refused',
  () => editDoc(missingDoc, [{ op: 'set', path: 'plan_version', value: 2 }]), 'no_target');

const unknownDoc = roundTrip('unknown keys: passthrough', UNKNOWN_KEYS, KIND.STATE);
check('unknown keys: not present in data', !('custom_note' in readData(KIND.STATE, UNKNOWN_KEYS)));
check('unknown keys: getPath does not invent a field', getPath(unknownDoc, 'custom_note') === null);

// --- WAL-class mutations -------------------------------------------------------

const wal = editDoc(stateDoc, [
  { op: 'set', path: 'last_applied_event_id', value: 43 },
  { op: 'set', path: 'status', value: 'GATE' },
  { op: 'set', path: 'plan_version', value: 3 },
  { op: 'set', path: 'tasks[id=T1].status', value: 'DONE' },
  { op: 'set', path: 'tasks[id=T1].worktree', value: null, reason: 'PENDING' },
  {
    op: 'append', path: 'blockers', item: {
      id: 'B2', task: 'T2', category: 'REVIEW', description: 'second blocker',
      reported_by: 'reviewer', event_id: 43, since: '2026-12-10T10:10:00Z',
    },
  },
  { op: 'remove', path: 'blockers[id=B1]' },
  {
    op: 'append', path: 'tasks', item: {
      id: 'T2', title: 'New task', status: 'PENDING', iteration: 1, session: 0,
      infra_retries: 0, branch: null, worktree: null, depends_on: [], areas: [],
      resets: [], agent: 'backend/developer',
    },
  },
]);
const walState = readData(KIND.STATE, wal.text);
check('wal: counter/status/version changed',
  walState.last_applied_event_id === 43 && walState.status === 'GATE' && walState.plan_version === 3);
check('wal: task scalar changed pointwise',
  walState.tasks.find((t) => t.id === 'T1').status === 'DONE');
check('wal: null edit carries the reason',
  wal.text.includes('    worktree: null  # PENDING'));
check('wal: blocker replaced', walState.blockers.length === 1 && walState.blockers[0].id === 'B2');
check('wal: blocker removed', !wal.text.includes('  - id: B1') && !wal.text.includes('category: EXTERNAL'));
check('wal: task appended', walState.tasks.length === 2 && walState.tasks[1].id === 'T2');
check('wal: untouched comment bytes survive',
  wal.text.includes('paused_from: null          # RUNNING|GATE|null'));
check('wal: untouched git template bytes survive',
  wal.text.includes('  integration_subject: "[<task-id>] <title>"'));
check('wal: untouched budget bytes survive', wal.text.includes('  max_iterations_per_task: 15'));
check('wal: the source document is immutable', serializeDoc(stateDoc) === FULL_STATE);
const walDoc = parseDoc(wal.text, KIND.STATE);
check('wal: the result reparses and round-trips', serializeDoc(walDoc) === wal.text);

const resultEdit = editDoc(parseDoc(BATCH_RESULT, KIND.BATCH), [{
  op: 'set', path: 'items[id=CH-101].result', value: 'a1b2c3 (base)', reason: 'terminal note',
}]);
check('null edit: canonical null field becomes a value with a reason',
  resultEdit.text.includes('    result: a1b2c3 (base)  # terminal note'));

// F1: a hash preceded by any whitespace (tab, NBSP) must be quoted on write,
// otherwise the reader treats it as a comment and silently drops the suffix.
const hashTab = editDoc(stateDoc, [{
  op: 'set', path: 'blockers[id=B1].description', value: 'prefix\t#suffix',
}]);
const hashTabState = readData(KIND.STATE, hashTab.text);
check('F1: a tab before # is quoted and survives reparse',
  hashTabState.blockers[0].description === 'prefix\t#suffix'
  && getPath(hashTab.doc, 'blockers[id=B1].description') === 'prefix\t#suffix');
check('F1: the tab# scalar is written quoted', hashTab.text.includes("'prefix\t#suffix'"));

const hashNbsp = editDoc(stateDoc, [{
  op: 'set', path: 'tasks[id=T1].title', value: 'x\u00A0#y',
}]);
check('F1: an NBSP before # is quoted and survives reparse',
  readData(KIND.STATE, hashNbsp.text).tasks[0].title === 'x\u00A0#y');

const hashInline = editDoc(stateDoc, [{
  op: 'append', path: 'precondition_cycles', item: 'a\t#b',
}]);
check('F1: an inline element with tab# is quoted and survives reparse',
  readData(KIND.STATE, hashInline.text).precondition_cycles[0] === 'a\t#b'
  && hashInline.text.includes("['a\t#b']"));

// F2: a scalar starting with a block-scalar indicator must be quoted.
const pipeTitle = editDoc(stateDoc, [{
  op: 'set', path: 'tasks[id=T1].title', value: '|table',
}]);
check('F2: a value starting with | is quoted and survives reparse',
  readData(KIND.STATE, pipeTitle.text).tasks[0].title === '|table'
  && pipeTitle.text.includes("'|table'"));
const gtTitle = editDoc(stateDoc, [{
  op: 'set', path: 'tasks[id=T1].title', value: '>table',
}]);
check('F2: a value starting with > is quoted and survives reparse',
  readData(KIND.STATE, gtTitle.text).tasks[0].title === '>table');

// F4: a targeted set-null canonicalises the null spelling and applies the reason.
const tildeNull = editDoc(parseDoc(BATCH_RESULT, KIND.BATCH), [{
  op: 'set-null', path: 'paused_from', reason: 'not paused',
}]);
check('F4: set-null canonicalises ~ to null with a reason',
  tildeNull.text.includes('paused_from: null  # not paused')
  && readData(KIND.BATCH, tildeNull.text).paused_from === null);
const tildeNullNoReason = editDoc(parseDoc(BATCH_RESULT, KIND.BATCH), [{
  op: 'set-null', path: 'paused_from',
}]);
check('F4: set-null canonicalises ~ even without a reason',
  tildeNullNoReason.text.includes('paused_from: null')
  && !tildeNullNoReason.text.includes('paused_from: ~'));
const alreadyNull = editDoc(parseDoc(COMMENTED, KIND.STATE), [{
  op: 'set-null', path: 'paused_from', reason: 'still not paused',
}]);
check('F4: set-null on an already-null field applies the reason',
  alreadyNull.text.includes('paused_from: null  # still not paused')
  && readData(KIND.STATE, alreadyNull.text).paused_from === null);

const nullFromNonNull = editDoc(parseDoc(NON_NULL_COMMENTED, KIND.STATE), [{
  op: 'set-null', path: 'paused_from',
}]);
check('F8: set-null on a non-null field drops its old comment',
  nullFromNonNull.text.includes('paused_from: null')
  && !nullFromNonNull.text.includes('# was paused')
  && readData(KIND.STATE, nullFromNonNull.text).paused_from === null);

const nullFromNonNullReason = editDoc(parseDoc(NON_NULL_COMMENTED, KIND.STATE), [{
  op: 'set-null', path: 'paused_from', reason: 'cycle returned to RUNNING',
}]);
check('F8: set-null on a non-null field replaces the old comment with the reason',
  nullFromNonNullReason.text.includes('paused_from: null  # cycle returned to RUNNING')
  && !nullFromNonNullReason.text.includes('# was paused'));

malformedWith('F9: U+2028 in a scalar set is refused',
  () => editDoc(stateDoc, [{
    op: 'set', path: 'tasks[id=T1].title', value: 'a\u2028b',
  }]), 'bad_value');
malformedWith('F9: U+2028 in an inline element is refused',
  () => editDoc(stateDoc, [{
    op: 'append', path: 'precondition_cycles', item: 'a\u2028b',
  }]), 'bad_value');

// F6: only schema scalars are accepted by a targeted set.
malformedWith('F6: a boolean set is refused',
  () => editDoc(stateDoc, [{ op: 'set', path: 'plan_version', value: true }]), 'bad_value');
malformedWith('F6: a negative set is refused',
  () => editDoc(stateDoc, [{ op: 'set', path: 'plan_version', value: -1 }]), 'bad_value');
malformedWith('F6: a fractional set is refused',
  () => editDoc(stateDoc, [{ op: 'set', path: 'plan_version', value: 1.5 }]), 'bad_value');
malformedWith('F6: a boolean item field is refused',
  () => editDoc(stateDoc, [{
    op: 'append', path: 'tasks', item: { id: 'T3', iteration: true },
  }]), 'bad_value');

const replaced = editDoc(stateDoc, [{
  op: 'replace',
  path: 'tasks[id=T1]',
  item: {
    id: 'T1', title: 'Replaced task', status: 'PENDING', iteration: 1, session: 0,
    infra_retries: 0, branch: null, worktree: null, depends_on: [], areas: [],
    resets: [], agent: 'backend/developer',
  },
}]);
const replacedState = readData(KIND.STATE, replaced.text);
check('replace: the whole item map is rewritten',
  replacedState.tasks.length === 1 && replacedState.tasks[0].title === 'Replaced task'
  && replacedState.tasks[0].status === 'PENDING' && replacedState.tasks[0].worktree === null);
check('replace: neighbours survive',
  replacedState.blockers.length === 1
  && replaced.text.includes('paused_from: null          # RUNNING|GATE|null'));
check('replace: the result round-trips', serializeDoc(parseDoc(replaced.text, KIND.STATE)) === replaced.text);

const inlineAppend = editDoc(stateDoc, [{ op: 'append', path: 'precondition_cycles', item: 'p0' }]);
check('append: an inline scalar list grows', inlineAppend.text.includes('precondition_cycles: [p0]'));
const commaAppend = editDoc(stateDoc, [{ op: 'append', path: 'precondition_cycles', item: 'a,b' }]);
check('append: an inline element with a comma is quoted',
  commaAppend.text.includes("precondition_cycles: ['a,b']"));
const inlineRemove = editDoc(stateDoc, [{ op: 'remove', path: 'tasks[id=T1].depends_on[0]' }]);
check('remove: an inline list element is removed', inlineRemove.text.includes('    depends_on: []'));

const NUMERIC_MICRO = String.raw`role: coder
session: 09
iteration: 0
`;
const numeric = readData(KIND.MICRO, NUMERIC_MICRO);
check('numbers: a leading zero stays a string, plain zero is a number',
  numeric.session === '09' && numeric.iteration === 0);

// --- tolerant parsing refusals -------------------------------------------------

malformedWith('refusal: tab in indentation',
  () => parseDoc('version: 1\n\tplan_id: p1\n', KIND.STATE), 'bad_indent');
malformedWith('refusal: duplicate key',
  () => parseDoc('version: 1\nplan_id: p1\nplan_id: p2\n', KIND.STATE), 'duplicate_key');
malformedWith('refusal: block scalar',
  () => parseDoc('version: 1\nitems:\n  - id: CH-101\n    statement: |\n      text\n', KIND.BATCH),
  'unsupported_block_scalar');
malformedWith('refusal: unterminated quote',
  () => parseDoc('version: 1\nplan_id: "p1\n', KIND.STATE), 'unterminated_quote');
malformedWith('refusal: unknown version',
  () => parseDoc('version: 2\nplan_id: p1\n', KIND.STATE), 'version_unknown');
malformedWith('refusal: missing version',
  () => parseDoc('plan_id: p1\nstatus: RUNNING\n', KIND.STATE), 'version_missing');
malformedWith('refusal: nested structure too deep',
  () => parseDoc('version: 1\nbudget:\n  max_parallel: 3\n  nested:\n    deeper:\n      x: 1\n', KIND.STATE),
  'nested_too_deep');

// --- canonical fresh write -----------------------------------------------------

const canonicalEdits = [
  { op: 'set', path: 'plan_id', value: 'p-canon' },
  { op: 'set', path: 'status', value: 'PLANNING' },
  { op: 'set', path: 'plan_version', value: 1 },
  { op: 'set', path: 'planning_provider', value: 'builtin' },
  { op: 'set', path: 'working_branch', value: 'exec/p-canon' },
  { op: 'set', path: 'base_branch', value: 'main' },
  { op: 'set', path: 'execution_dir', value: 'C:\\repo\\.execution\\p-canon' },
  { op: 'set', path: 'last_applied_event_id', value: 1 },
  { op: 'set', path: 'updated', value: '2026-12-10T10:00:00Z' },
  { op: 'set', path: 'integration.strategy', value: 'squash' },
  { op: 'set', path: 'git_templates.task_branch', value: 'exec/<task-id>-r<N>' },
  { op: 'set', path: 'git_templates.integration_subject', value: '[<task-id>] <title>' },
  {
    op: 'set', path: 'git_templates.finalization_subject',
    value: '[<plan-id>] Final integration of execution cycle',
  },
  { op: 'set', path: 'budget.max_parallel', value: 3 },
  { op: 'set-null', path: 'paused_from', reason: 'not paused' },
  { op: 'set-null', path: 'planning_ref', reason: 'builtin provider' },
  { op: 'set-null', path: 'plan_base', reason: 'fixed at PLAN_READY' },
  { op: 'set-null', path: 'integration.remote', reason: 'not a pr strategy' },
  { op: 'set-null', path: 'worktrees_root', reason: 'resolved at root-resolve' },
  { op: 'set-null', path: 'budget.heartbeat_timeout_min', reason: 'default 7' },
];
const canonical = editDoc(parseDoc('', KIND.STATE), canonicalEdits, { canonical: true });
const canonicalState = readData(KIND.STATE, canonical.text);
check('canonical: starts with version 1', canonical.text.startsWith('version: 1\n'));
check('canonical: full typed read',
  canonicalState.plan_id === 'p-canon' && canonicalState.status === 'PLANNING'
  && canonicalState.planning_provider === 'builtin' && canonicalState.integration.strategy === 'squash'
  && canonicalState.budget.max_parallel === 3 && canonicalState.tasks.length === 0
  && canonicalState.blockers.length === 0);
check('canonical: null fields carry reasons',
  canonical.text.includes('paused_from: null  # not paused')
  && canonical.text.includes('planning_ref: null  # builtin provider')
  && canonical.text.includes('plan_base: null  # fixed at PLAN_READY')
  && canonical.text.includes('remote: null  # not a pr strategy')
  && canonical.text.includes('worktrees_root: null  # resolved at root-resolve')
  && canonical.text.includes('heartbeat_timeout_min: null  # default 7'));
check('canonical: empty lists are written as []',
  canonical.text.includes('precondition_cycles: []')
  && canonical.text.includes('tasks: []') && canonical.text.includes('blockers: []'));
check('canonical: fields follow the descriptor order', (() => {
  const order = [
    'version:', 'plan_id:', 'status:', 'paused_from:', 'plan_version:', 'planning_provider:',
    'planning_ref:', 'plan_base:', 'precondition_cycles:', 'integration:', 'git_templates:',
    'working_branch:', 'base_branch:', 'worktrees_root:', 'execution_dir:',
    'last_applied_event_id:', 'updated:', 'budget:', 'tasks:', 'blockers:',
  ];
  let last = -1;
  for (const key of order) {
    const index = canonical.text.indexOf(key);
    if (index <= last) return false;
    last = index;
  }
  return true;
})());
check('canonical: round-trips', serializeDoc(parseDoc(canonical.text, KIND.STATE)) === canonical.text);

const inserted = editDoc(parseDoc(MISSING_FIELDS, KIND.STATE), [
  { op: 'set', path: 'planning_ref', value: 'change-1' },
  { op: 'set-null', path: 'paused_from', reason: 'not paused' },
], { canonical: true });
const insertedState = readData(KIND.STATE, inserted.text);
check('canonical: missing fields are inserted into an existing doc',
  insertedState.planning_ref === 'change-1' && insertedState.paused_from === null
  && insertedState.tasks.length === 0 && insertedState.blockers.length === 0);
check('canonical: inserted null keeps the edit reason',
  inserted.text.includes('paused_from: null  # not paused'));
check('canonical: insertion does not lose the original fields',
  inserted.text.includes('version: 1\n') && inserted.text.includes('plan_id: p2\n')
  && inserted.text.includes('status: PLANNING\n'));

const canonicalBatch = editDoc(parseDoc('', KIND.BATCH), [
  { op: 'set', path: 'batch_id', value: 'b-canon' },
], { canonical: true });
const canonicalBatchData = readData(KIND.BATCH, canonicalBatch.text);
check('canonical: batch full write',
  canonicalBatchData.version === 1 && canonicalBatchData.batch_id === 'b-canon'
  && canonicalBatchData.items.length === 0 && canonicalBatch.text.includes('items: []'));

const canonicalMicro = editDoc(parseDoc('', KIND.MICRO), [
  { op: 'set', path: 'role', value: 'planner' },
], { canonical: true });
const canonicalMicroData = readData(KIND.MICRO, canonicalMicro.text);
check('canonical: micro full write',
  canonicalMicroData.role === 'planner' && canonicalMicroData.attempt === null
  && canonicalMicroData.worktree === null);

// F5: canonical insertion takes the EOL of the neighbour, not doc.eol.
const MIXED_CANON = 'version: 1\nstatus: PLANNING\r\nplan_id: p9\n';
const mixedCanon = editDoc(parseDoc(MIXED_CANON, KIND.STATE), [
  { op: 'set', path: 'plan_version', value: 1 },
], { canonical: true });
check('F5: canonical top-level insertion uses the LF neighbour',
  mixedCanon.text.includes('plan_version: 1\n')
  && !mixedCanon.text.includes('plan_version: 1\r\n'));
const MIXED_MAP_CANON = 'version: 1\r\nintegration:\n  strategy: squash\n';
const mixedMapCanon = editDoc(parseDoc(MIXED_MAP_CANON, KIND.STATE), [], { canonical: true });
check('F5: canonical map-child insertion uses the LF neighbour',
  mixedMapCanon.text.includes('  strategy: squash\n  remote: null\n')
  && !mixedMapCanon.text.includes('  strategy: squash\n  remote: null\r\n'));

// --- CRLF and BOM --------------------------------------------------------------

const crlfDoc = roundTrip('crlf: all lines use CRLF', CRLF_STATE, KIND.STATE);
const crlfEdit = editDoc(crlfDoc, [{ op: 'set', path: 'status', value: 'GATE' }]);
check('crlf: an edit keeps CRLF', crlfEdit.text === 'version: 1\r\nplan_id: p5\r\nstatus: GATE\r\n');
check('crlf: the document EOL is CRLF', crlfEdit.doc.eol === '\r\n');

const MIXED_EOL = 'version: 1\r\nplan_id: p8\nstatus: RUNNING\r\n';
const mixedDoc = roundTrip('mixed eol: raw lines keep their own EOL', MIXED_EOL, KIND.STATE);
const mixedEdit = editDoc(mixedDoc, [{ op: 'set', path: 'status', value: 'GATE' }]);
check('mixed eol: an edit keeps the targeted line EOL',
  mixedEdit.text === 'version: 1\r\nplan_id: p8\nstatus: GATE\r\n');

const bomDoc = parseDoc(BOM_STATE, KIND.STATE);
check('bom: the document parses', getPath(bomDoc, 'plan_id') === 'p6');
check('bom: write has no BOM and the body is byte-identical',
  serializeDoc(bomDoc) === BOM_STATE.slice(1) && !serializeDoc(bomDoc).startsWith('\uFEFF'));

// --- arg surface (section 7.3) -------------------------------------------------

malformedWith('args: parseDoc requires a string', () => parseDoc(42, KIND.STATE), 'bad_text');
malformedWith('args: unknown document kind', () => readData('nope', ''), 'unknown_kind');
malformedWith('args: serializeDoc requires a Doc', () => serializeDoc({}), 'bad_doc');
malformedWith('args: getPath requires a valid path', () => getPath(stateDoc, 'bad..path'), 'bad_path');
refusedWith('args: unknown edit operation',
  () => editDoc(stateDoc, [{ op: 'nope', path: 'status' }]), 'no_target');
refusedWith('args: a list value for a scalar set',
  () => editDoc(stateDoc, [{ op: 'set', path: 'status', value: ['x'] }]), 'no_target');
refusedWith('args: a path to a missing field',
  () => editDoc(stateDoc, [{ op: 'set', path: 'no_such_field', value: 'x' }]), 'no_target');
refusedWith('args: remove of a missing id',
  () => editDoc(stateDoc, [{ op: 'remove', path: 'blockers[id=B9]' }]), 'no_target');
refusedWith('args: an edit of an empty doc without canonical',
  () => editDoc(parseDoc('', KIND.STATE), [{ op: 'set', path: 'status', value: 'RUNNING' }]),
  'empty_doc');

// F7: bad-shape typed reads and edits whose target has the wrong kind.
malformedWith('F7: readData with a scalar tasks -> bad_shape',
  () => readData(KIND.STATE, 'version: 1\ntasks: 5\n'), 'bad_shape');
malformedWith('F7: readData with a scalar integration -> bad_shape',
  () => readData(KIND.STATE, 'version: 1\nintegration: 5\n'), 'bad_shape');
malformedWith('F7: readData with non-empty inline tasks -> bad_shape',
  () => readData(KIND.STATE, 'version: 1\ntasks: [T1]\n'), 'bad_shape');
refusedWith('F7: append to a scalar field',
  () => editDoc(stateDoc, [{ op: 'append', path: 'status', item: 'X' }]), 'no_target');
refusedWith('F7: remove of a scalar field',
  () => editDoc(stateDoc, [{ op: 'remove', path: 'status' }]), 'no_target');
refusedWith('F7: replace of a scalar field',
  () => editDoc(stateDoc, [{ op: 'replace', path: 'status', item: { id: 'X' } }]), 'no_target');

finish();
