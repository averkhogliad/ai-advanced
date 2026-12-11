#!/usr/bin/env node
/**
 * Smoke test for scripts/lib/batch-io.mjs.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-7.md, section 8 (lib slice) and
 * sections 12-13. Covers the additive state-io kinds (backlog/config), queue
 * validation, detail grammar, replay, continuation, systemic scan, targeted-sync
 * guards and the tooling manifest/preflight. CLI fixtures live in
 * dev-loop-batch.smoke.mjs.
 *
 * Run: node scripts/lib/batch-io.smoke.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  check, finish, tmpFixture, refusal,
} from './smoke-harness.mjs';
import {
  KIND, parseDoc, readData, editDoc, serializeDoc,
} from './state-io.mjs';
import {
  ITEM_RE, assertTargetedEdits, buildDetail, buildSyncPlan, computeManifest,
  continuationFor, loadBacklog, parseDetail, preflightTooling, readConfig,
  readToolingFreeze, replayBatch, scanSystemicLog, validateQueue,
  writeToolingFreeze,
} from './batch-io.mjs';
import { ScriptError, KINDS } from './errors.mjs';

const BACKLOG = `# user comment
- id: CH-101
  title: First change
  statement: src/first.md
  status: queued   # chosen for the batch
  requires: []
  plan_id: ~
- id: CH-102
  title: Second change
  statement: inline statement text
  status: backlog
  requires: [CH-101]
  plan_id: null
`;

function reasonOf(fn) {
  const err = refusal(fn);
  return err instanceof ScriptError ? err.reason : null;
}

// --- backlog kind --------------------------------------------------------------

const backlogDoc = parseDoc(BACKLOG, KIND.BACKLOG);
check('backlog: round-trip is byte-for-byte', serializeDoc(backlogDoc) === BACKLOG);
const backlog = readData(KIND.BACKLOG, BACKLOG);
check('backlog: entries are read in file order',
  backlog.entries.length === 2 && backlog.entries[0].id === 'CH-101' && backlog.entries[1].id === 'CH-102');
check('backlog: fields and inline requires',
  backlog.entries[0].title === 'First change' && backlog.entries[0].statement === 'src/first.md'
  && backlog.entries[0].status === 'queued'
  && JSON.stringify(backlog.entries[1].requires) === '["CH-101"]'
  && backlog.entries[1].plan_id === null);
check('backlog: the tilde plan_id is the null value', backlog.entries[0].plan_id === null);

const editedBacklog = editDoc(backlogDoc, [
  { op: 'set', path: 'entry[id=CH-101].status', value: 'running' },
  { op: 'set', path: 'entry[id=CH-101].plan_id', value: 'ch-101-cycle' },
]);
const editedLines = editedBacklog.text.split('\n');
check('backlog: targeted edit changes only the two owned lines',
  editedLines[0] === '# user comment'
  && editedLines[2] === '  title: First change'
  && editedLines[4] === '  status: running'
  && editedLines[6] === '  plan_id: ch-101-cycle'
  && editedLines[10] === '  status: backlog'
  && editedBacklog.text.includes('requires: [CH-101]'));
check('backlog: the changed value loses its comment, neighbours stay verbatim',
  !editedBacklog.text.includes('chosen for the batch')
  && editedBacklog.text.includes('# user comment'));
check('backlog: edit result re-reads',
  readData(KIND.BACKLOG, editedBacklog.text).entries[0].status === 'running');

const CRLF_BACKLOG = '- id: A\r\n  title: A\r\n  statement: a\r\n  status: queued\r\n';
check('backlog: CRLF round-trip', serializeDoc(parseDoc(CRLF_BACKLOG, KIND.BACKLOG)) === CRLF_BACKLOG);
check('backlog: an empty file has no entries',
  readData(KIND.BACKLOG, '').entries.length === 0);

check('backlog: a block scalar is refused',
  reasonOf(() => parseDoc('- id: A\n  title: A\n  statement: |\n    long\n', KIND.BACKLOG))
  === 'unsupported_block_scalar');
check('backlog: a duplicate key is refused',
  reasonOf(() => parseDoc('- id: A\n  id: B\n', KIND.BACKLOG)) === 'duplicate_key');
check('backlog: a tab indent is refused',
  reasonOf(() => parseDoc('\t- id: A\n', KIND.BACKLOG)) === 'bad_indent');

// --- config kind ---------------------------------------------------------------

const CONFIG = `planning:
  provider: openspec
integration:
  strategy: merge-no-ff
  remote: origin
batch:
  on_item_failure: stop
  stall_timeout_min: 3
poll_interval_sec: 90
max_poll_lifetime_min: 30
git:
  branches:
    working: "exec/{{plan-id}}"
providers:
  openspec:
    version: ~2.0
`;
const config = readData(KIND.CONFIG, CONFIG);
check('config: typed keys are read',
  config.planning.provider === 'openspec' && config.integration.strategy === 'merge-no-ff'
  && config.integration.remote === 'origin' && config.batch.on_item_failure === 'stop'
  && config.batch.stall_timeout_min === 3
  && config.poll_interval_sec === 90 && config.max_poll_lifetime_min === 30);
check('config: deeper git/providers blocks are skipped without a depth error',
  serializeDoc(parseDoc(CONFIG, KIND.CONFIG)) === CONFIG);
check('config: a missing map yields null fields',
  readData(KIND.CONFIG, 'version: 1\n').planning.provider === null);

tmpFixture('dev-loop-batch-io-config-', (root) => {
  fs.mkdirSync(path.join(root, 'dev-loop'), { recursive: true });
  const defaults = readConfig(root);
  check('config: a missing config.yaml resolves all defaults',
    defaults.source === 'defaults' && defaults.planning_provider === 'builtin'
    && defaults.integration_strategy === 'squash' && defaults.on_item_failure === 'continue'
    && defaults.stall_timeout_min === 10 && defaults.defaults_used.length === 4);

  fs.writeFileSync(path.join(root, 'dev-loop', 'config.yaml'), 'batch:\n  on_item_failure: stop\n');
  const partial = readConfig(root);
  check('config: a partial config keeps key defaults',
    partial.source === 'config' && partial.on_item_failure === 'stop'
    && partial.integration_strategy === 'squash'
    && partial.defaults_used.includes('integration.strategy')
    && !partial.defaults_used.includes('batch.on_item_failure'));

  fs.writeFileSync(path.join(root, 'dev-loop', 'config.yaml'), 'batch:\n  stall_timeout_min: 0\n');
  check('config: a non-positive stall threshold is malformed', reasonOf(() => readConfig(root)) === 'bad_config');

  fs.writeFileSync(path.join(root, 'dev-loop', 'config.yaml'), 'batch:\n  on_item_failure: stop\n  on_item_failure: continue\n');
  check('config: a duplicate key is malformed', reasonOf(() => readConfig(root)) === 'bad_config');
});

// --- queue validation ----------------------------------------------------------

function queueEntry(id = 'CH-101', over = {}) {
  return {
    id, title: `Title ${id}`, statement: 'statement', requires: [], ...over,
  };
}

check('queue: a valid queue has no issues',
  validateQueue([queueEntry(), queueEntry('CH-102', { requires: ['CH-101'] })], { fileForm: true }).length === 0);
check('queue: duplicate ids are itemized',
  validateQueue([queueEntry(), queueEntry()], { fileForm: true }).some((issue) => issue.reason === 'duplicate_id'));
check('queue: a requires to an absent id is itemized',
  validateQueue([queueEntry('CH-101', { requires: ['CH-999'] })], { fileForm: true }).some((issue) => issue.reason === 'missing_requires'));
check('queue: an empty statement is itemized',
  validateQueue([queueEntry('CH-101', { statement: '   ' })], { fileForm: true }).some((issue) => issue.reason === 'empty_statement'));
check('queue: an empty title is itemized',
  validateQueue([queueEntry('CH-101', { title: '' })], { fileForm: true }).some((issue) => issue.reason === 'missing_title'));
check('queue: an id outside ITEM_RE is itemized',
  validateQueue([queueEntry('bad/id')], { fileForm: true }).some((issue) => issue.reason === 'bad_id'));
check('queue: an empty file queue is itemized',
  validateQueue([], { fileForm: true }).some((issue) => issue.reason === 'empty_queue'));

check('ids: ITEM_RE accepts CH-101 and rejects a dot',
  ITEM_RE.test('CH-101') && !ITEM_RE.test('CH.101'));

// --- detail grammar ------------------------------------------------------------

const detail = parseDetail('item=CH-101 | plan=p1 | free prose with = signs');
check('detail: machine segments are parsed and the tail stays prose',
  detail.recognized && detail.machine.item === 'CH-101' && detail.machine.plan === 'p1'
  && detail.prose === 'free prose with = signs');
check('detail: prose without a machine prefix is unchecked',
  parseDetail('legacy note').recognized === false);
check('detail: buildDetail joins machine segments',
  buildDetail([['item', 'A'], ['result', 'done']]) === 'item=A | result=done');

// --- replay --------------------------------------------------------------------

function batchFixture(items = 2) {
  return {
    batch_id: 'b1',
    status: 'RUNNING',
    paused_from: null,
    source: 'builtin-backlog',
    integration_strategy: 'squash',
    on_item_failure: 'continue',
    items: Array.from({ length: items }, (_, index) => ({
      id: index === 0 ? 'A' : 'B',
      title: `Title ${index}`,
      statement: `statement ${index}`,
      status: 'PENDING',
      requires: [],
      plan_id: null,
      result: null,
    })),
  };
}

function loopEntry(lineNo, event, detailText) {
  return {
    line_no: lineNo, ts: '2026-12-11T00:00:00Z', plan_id: 'b1', event, detail: detailText, ts_canonical: true,
  };
}

const consistentBatch = batchFixture(1);
consistentBatch.items[0].status = 'DONE';
consistentBatch.items[0].plan_id = 'cyc-a';
const consistent = replayBatch(consistentBatch, [
  loopEntry(1, 'BATCH_STARTED', 'items=1 | strategy=squash | on_item_failure=continue'),
  loopEntry(2, 'ITEM_STARTED', 'item=A | plan=cyc-a'),
  loopEntry(3, 'ITEM_COMPLETED', 'item=A | result=abc'),
]);
check('replay: matching events are consistent', consistent.consistent && consistent.differences.length === 0);

const divergent = batchFixture(2);
divergent.status = 'RUNNING';
const replayDivergent = replayBatch(divergent, [
  loopEntry(1, 'BATCH_STARTED', 'items=2'),
  loopEntry(2, 'ITEM_STARTED', 'item=A | plan=cyc-a'),
]);
check('replay: a lost item event is a difference',
  !replayDivergent.consistent
  && replayDivergent.differences.some((entry) => entry.field === 'status' && entry.item === 'A'));

const legacy = replayBatch(batchFixture(1), [
  loopEntry(1, 'BATCH_STARTED', 'items=1'),
  loopEntry(2, 'ITEM_COMPLETED', 'manual legacy note'),
]);
check('replay: a legacy event without a prefix is unchecked, not a divergence',
  legacy.unchecked.length === 1 && legacy.consistent);

const refrozen = batchFixture(1);
refrozen.status = 'RUNNING';
refrozen.items[0].status = 'RUNNING';
refrozen.items[0].plan_id = 'cyc-a';
const refrozenReplay = replayBatch(refrozen, [
  loopEntry(1, 'BATCH_STARTED', 'items=1'),
  loopEntry(2, 'ITEM_STARTED', 'item=A | plan=cyc-a'),
  loopEntry(3, 'BATCH_BLOCKED', 'by=agent | reason=tooling'),
  loopEntry(4, 'BATCH_REFROZEN', 'reason=docs fixed | changes=1'),
]);
check('replay: BATCH_REFROZEN returns the batch to RUNNING', refrozenReplay.consistent);

const requeued = batchFixture(1);
requeued.items[0].status = 'PENDING';
requeued.items[0].plan_id = 'cyc-a';
requeued.items[0].result = null;
const requeueReplay = replayBatch(requeued, [
  loopEntry(1, 'BATCH_STARTED', 'items=1'),
  loopEntry(2, 'ITEM_STARTED', 'item=A | plan=cyc-a'),
  loopEntry(3, 'ITEM_BLOCKED', 'item=A | result=boom'),
  loopEntry(4, 'BATCH_BLOCKED', 'by=stop-policy | item=A'),
  loopEntry(5, 'BATCH_RESUMED', 'requeue=A | reason=user'),
]);
check('replay: BATCH_RESUMED requeues the item', requeueReplay.consistent);

// --- continuation --------------------------------------------------------------

const next = continuationFor(batchFixture(2));
check('continuation: an executable PENDING item is continue/next',
  next.state === 'continue' && next.next_item === 'A' && next.reason === 'next=A'
  && next.continuation.required === true);

const complete = batchFixture(1);
complete.items[0].status = 'DONE';
check('continuation: all terminal is complete',
  continuationFor(complete).state === 'complete'
  && continuationFor(complete).reason === 'all_terminal');

const blocked = batchFixture(2);
blocked.items[0].status = 'BLOCKED';
blocked.items[1].requires = ['A'];
check('continuation: a blocked-only remainder is blocked_stop',
  continuationFor(blocked).state === 'blocked_stop'
  && continuationFor(blocked).reason === 'no_executable');

const paused = batchFixture(1);
paused.status = 'PAUSED';
paused.paused_from = 'RUNNING';
check('continuation: PAUSED is paused/batch_paused',
  continuationFor(paused).state === 'paused' && continuationFor(paused).reason === 'batch_paused');

const systemic = batchFixture(1);
systemic.status = 'BLOCKED';
check('continuation: a systemic BLOCK is systemic_blocked',
  continuationFor(systemic, { blockDetail: 'by=systemic | item=A | reason=env' }).state === 'systemic_blocked'
  && continuationFor(systemic, { blockDetail: 'by=systemic | item=A | reason=env' }).reason === 'batch_blocked_systemic');

// --- systemic scan -------------------------------------------------------------

function logLine(id, event) {
  return `${id} | 2026-12-10T10:00:00Z | loop | ${event} | -`;
}

check('systemic: one pair is below the threshold',
  scanSystemicLog(`${logLine(1, 'SESSION_INTERRUPTED')}\n${logLine(2, 'INFRA_RETRY')}\n`).systemic === false);
const twoPairs = scanSystemicLog(
  `${logLine(1, 'SESSION_INTERRUPTED')}\n${logLine(2, 'INFRA_RETRY')}\n`
  + `${logLine(3, 'SESSION_INTERRUPTED')}\n${logLine(4, 'INFRA_RETRY')}\n`,
);
check('systemic: S,I,S,I is two pairs', twoPairs.systemic && twoPairs.pairs === 2 && twoPairs.runs[0].length === 4);
const separated = scanSystemicLog(
  `${logLine(1, 'SESSION_INTERRUPTED')}\n${logLine(2, 'INFRA_RETRY')}\n`
  + `${logLine(3, 'TRANSITION')}\n${logLine(4, 'SESSION_INTERRUPTED')}\n${logLine(5, 'INFRA_RETRY')}\n`,
);
check('systemic: a non-pair event splits the runs', !separated.systemic && separated.runs.length === 2);
const ssi = scanSystemicLog(
  `${logLine(1, 'SESSION_INTERRUPTED')}\n${logLine(2, 'SESSION_INTERRUPTED')}\n${logLine(3, 'INFRA_RETRY')}\n`,
);
check('systemic: S,S,I counts one greedy pair', ssi.pairs === 1);
const damaged = scanSystemicLog(
  `${logLine(1, 'SESSION_INTERRUPTED')}\ndamaged line\n${logLine(3, 'INFRA_RETRY')}\n`,
);
check('systemic: a damaged line is reported without hiding the parseable pair',
  damaged.damaged.length === 1 && damaged.pairs === 1);

// --- targeted-sync guard -------------------------------------------------------

check('sync guard: the owned paths pass',
  assertTargetedEdits([
    { op: 'set', path: 'entry[id=A].status', value: 'running' },
    { op: 'set', path: 'entry[id=A].plan_id', value: 'p1' },
  ], ['A']) === true);
check('sync guard: a foreign field is a failure',
  refusal(() => assertTargetedEdits([{ op: 'set', path: 'entry[id=A].title', value: 'x' }], ['A']))?.kind
  === KINDS.FAILURE);
check('sync guard: an id outside the batch is a failure',
  refusal(() => assertTargetedEdits([{ op: 'set', path: 'entry[id=B].status', value: 'done' }], ['A']))?.kind
  === KINDS.FAILURE);
check('sync guard: an unsupported status is a failure',
  refusal(() => assertTargetedEdits([{ op: 'set', path: 'entry[id=A].status', value: 'queued' }], ['A']))?.kind
  === KINDS.FAILURE);

tmpFixture('dev-loop-batch-io-sync-', (root) => {
  fs.mkdirSync(path.join(root, 'dev-loop'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dev-loop', 'backlog.yaml'), BACKLOG);
  const batch = batchFixture(2);
  batch.items[0].id = 'CH-101';
  batch.items[0].title = 'First change';
  batch.items[0].statement = 'src/first.md';
  batch.items[1].id = 'CH-102';
  batch.items[1].title = 'Second change';
  batch.items[1].statement = 'inline statement text';
  const plan = buildSyncPlan({
    repo: root,
    batch,
    changes: [{ id: 'CH-101', status: 'running', plan_id: 'p1' }],
  });
  check('sync plan: a matching entry is ok', plan.changes[0].divergence === 'ok');
  fs.writeFileSync(path.join(root, 'dev-loop', 'backlog.yaml'), BACKLOG.replace('First change', 'Changed'));
  const stale = buildSyncPlan({ repo: root, batch, changes: [{ id: 'CH-101', status: 'done' }] });
  check('sync plan: changed text is stale', stale.changes[0].divergence === 'stale');
  const missing = buildSyncPlan({ repo: root, batch, changes: [{ id: 'NOPE', status: 'done' }] });
  check('sync plan: an absent entry is missing', missing.changes[0].divergence === 'missing');
  fs.rmSync(path.join(root, 'dev-loop', 'backlog.yaml'));
  const absent = buildSyncPlan({ repo: root, batch, changes: [{ id: 'CH-101', status: 'done' }] });
  check('sync plan: an absent backlog makes every change missing',
    absent.backlog === null && absent.changes[0].divergence === 'missing');
  const backlog = loadBacklog(root);
  check('backlog load: a missing file is null', backlog === null);
});

// --- tooling freeze ------------------------------------------------------------

tmpFixture('dev-loop-batch-io-tooling-', (root) => {
  const skill = path.join(root, 'skill');
  fs.mkdirSync(path.join(skill, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(skill, 'references'), { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), 'skill\n');
  fs.writeFileSync(path.join(skill, 'scripts', 'dev-loop-fs.mjs'), 'fs\n');
  fs.writeFileSync(path.join(skill, 'scripts', 'utc-now.mjs'), 'ts\n');
  fs.writeFileSync(path.join(skill, 'references', 'x.md'), 'x\n');

  const freeze = computeManifest(skill, '2026-12-11T00:00:00Z');
  check('tooling: the manifest covers every file and hashes it',
    freeze.files.length === 4 && freeze.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256))
    && freeze.root.endsWith('/skill'));
  check('tooling: preflight of an unchanged tree passes',
    preflightTooling(freeze, skill).ok && preflightTooling(freeze, skill).frozen);

  fs.appendFileSync(path.join(skill, 'references', 'x.md'), 'drift\n');
  check('tooling: a changed file is detected',
    preflightTooling(freeze, skill).discrepancies[0].kind === 'changed');
  fs.rmSync(path.join(skill, 'references', 'x.md'));
  check('tooling: a missing file is detected',
    preflightTooling(freeze, skill).discrepancies.some((entry) => entry.kind === 'missing'));
  fs.writeFileSync(path.join(skill, 'references', 'new.md'), 'new\n');
  check('tooling: an added file is detected',
    preflightTooling(freeze, skill).discrepancies.some((entry) => entry.kind === 'added'));
  const other = path.join(root, 'other');
  fs.cpSync(skill, other, { recursive: true });
  check('tooling: a different root is detected',
    preflightTooling(freeze, other).discrepancies.some((entry) => entry.kind === 'root'));

  const batchText = 'version: 1\nbatch_id: b1\nitems: []\n';
  const withFreeze = writeToolingFreeze(batchText, freeze);
  const parsed = readToolingFreeze(withFreeze);
  check('tooling: the freeze block round-trips',
    parsed.frozen_at === freeze.frozen_at && parsed.root === freeze.root
    && parsed.files.length === 4);
  check('tooling: a legacy batch has no freeze', readToolingFreeze(batchText) === null);

  fs.rmSync(path.join(skill, 'scripts', 'utc-now.mjs'));
  check('tooling: a missing mandatory core is tooling_missing',
    reasonOf(() => computeManifest(skill, '2026-12-11T00:00:00Z')) === 'tooling_missing');
});

finish();
