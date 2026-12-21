#!/usr/bin/env node
/**
 * Smoke test for scripts/dev-loop-batch.mjs and scripts/dev-loop-stall.mjs.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-7.md, section 8 (fixtures 1-23)
 * and sections 12.1/12.2 (D1-D12, E1-E10). Every fixture lives in a throwaway
 * git repository under the OS temp dir; the test never acts on a real project
 * or a real `.execution/`.
 *
 * Run: node scripts/dev-loop-batch.smoke.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  check, cli, finish, tmpFixture,
} from './lib/smoke-harness.mjs';
import { KIND, readData } from './lib/state-io.mjs';
import { computeManifest, readToolingFreeze } from './lib/batch-io.mjs';
import { TS_CANONICAL_RE } from './lib/journal.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(SCRIPT_DIR, 'dev-loop-batch.mjs');
const STALL = path.join(SCRIPT_DIR, 'dev-loop-stall.mjs');
const NOTE = path.join(SCRIPT_DIR, 'dev-loop-note.mjs');
const SKILL = path.resolve(SCRIPT_DIR, '..');
const OLD = '2020-01-01T00:00:00Z';

function utcNow(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function makeRepo(parent, name) {
  const repo = path.join(parent, name);
  fs.mkdirSync(repo, { recursive: true });
  let res = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, encoding: 'utf8' });
  if (res.status !== 0) {
    res = spawnSync('git', ['init', '-q'], { cwd: repo, encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`git init failed: ${res.stderr.trim()}`);
  }
  return repo;
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function run(repo, args, entry = CLI, opts = {}) {
  return cli([...args, '--repo', repo], entry, { cwd: repo, ...opts });
}

function runNoRepo(args, entry = CLI, opts = {}) {
  return cli(args, entry, { ...opts });
}

function ok(res) {
  return res.code === 0 && res.json && res.json.ok === true;
}

function batchPath(repo) {
  return path.join(repo, '.execution', 'batch.yaml');
}

function loopPath(repo) {
  return path.join(repo, '.execution', 'loop-log.md');
}

function backlogPath(repo) {
  return path.join(repo, 'dev-loop', 'backlog.yaml');
}

function configPath(repo) {
  return path.join(repo, 'dev-loop', 'config.yaml');
}

function loadBatch(repo) {
  return readData(KIND.BATCH, read(batchPath(repo)));
}

function appendLoop(repo, line) {
  const file = loopPath(repo);
  const existing = fs.existsSync(file) ? read(file) : '';
  write(file, existing + line + (line.endsWith('\n') ? '' : '\n'));
}

function loopLine(stamp, batch, event, detail = '-') {
  return `${stamp} | ${batch} | ${event} | ${detail}`;
}

function cycleLine(id, stamp, event, detail = '-') {
  return `${id} | ${stamp} | loop | ${event} | ${detail}`;
}

function batchText({
  id = 'b1', status = 'RUNNING', pausedFrom = null, source = 'builtin-backlog',
  strategy = 'squash', policy = 'continue', items = [], tooling = null,
}) {
  const lines = [
    'version: 1',
    `batch_id: ${id}`,
    `status: ${status}`,
    `paused_from: ${pausedFrom === null ? 'null' : pausedFrom}`,
    `source: ${source}`,
    `integration_strategy: ${strategy}`,
    `on_item_failure: ${policy}`,
    `updated: ${OLD}`,
  ];
  if (tooling) lines.push('tooling:', '  freeze:', `    frozen_at: ${tooling.frozen_at}`, `    root: ${tooling.root}`, '    files:');
  if (tooling) {
    for (const file of tooling.files) {
      lines.push(`      - path: ${file.path}`, `        sha256: ${file.sha256}`);
    }
  }
  lines.push('items:');
  for (const item of items) {
    lines.push(
      `  - id: ${item.id}`,
      `    title: ${item.title}`,
      `    statement: ${item.statement}`,
      `    status: ${item.status}`,
      `    requires: [${(item.requires ?? []).join(', ')}]`,
      `    plan_id: ${item.plan_id ?? 'null'}`,
      `    result: ${item.result ?? 'null'}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function item(id, over = {}) {
  return {
    id, title: `Title ${id}`, statement: `statement ${id}`, status: 'PENDING', requires: [], plan_id: null, result: null, ...over,
  };
}

function writeBatch(repo, options) {
  write(batchPath(repo), batchText(options));
}

function writeBacklog(repo, text) {
  write(backlogPath(repo), text);
}

function queueFile(repo, name, text) {
  const file = path.join(repo, name);
  write(file, text);
  return name;
}

function countLines(text, needle) {
  return text.split(/\r?\n/).filter((line) => line.includes(needle)).length;
}

function copySkill(parent, name = 'skill') {
  const destination = path.join(parent, name);
  fs.cpSync(SKILL, destination, { recursive: true });
  return destination;
}

function skillCount(skill) {
  let count = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        count++;
      }
    }
  };
  walk(skill);
  return count;
}

function fakeOpenspec(parent, body) {
  const bin = path.join(parent, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  if (process.platform === 'win32') {
    write(path.join(bin, 'openspec.cmd'), `@echo off\r\n${body}\r\n`);
  } else {
    const file = path.join(bin, 'openspec');
    write(file, `#!/bin/sh\n${body}\n`);
    fs.chmodSync(file, 0o755);
  }
  return `${bin}${path.delimiter}${process.env.PATH}`;
}

function withPath(extra) {
  return { ...process.env, PATH: extra };
}

function seedCommit(repo, relFile, message) {
  write(path.join(repo, relFile), 'seed\n');
  let res = spawnSync('git', ['add', relFile], { cwd: repo, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git add failed: ${res.stderr.trim()}`);
  res = spawnSync('git', [
    '-c', 'user.name=bot', '-c', 'user.email=bot@example.com', 'commit', '-qm', message,
  ], { cwd: repo, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git commit failed: ${res.stderr.trim()}`);
  res = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git rev-parse failed: ${res.stderr.trim()}`);
  return res.stdout.trim();
}

// ===============================================================================
// 1-7: queue resolution and validation
// ===============================================================================

tmpFixture('dev-loop-batch-smoke-queue-', (root) => {
  const repo = makeRepo(root, 'queue');
  const queue = queueFile(repo, 'queue.yaml', [
    '# user queue',
    '- id: CH-101',
    '  title: First',
    '  statement: first statement',
    '  status: backlog   # ignored by the queue form',
    '- id: CH-102',
    '  title: Second',
    '  statement: second statement',
    '  status: queued',
    '  requires: [CH-101]',
    '',
  ].join('\n'));
  const res = run(repo, ['queue-resolve', '--source', queue]);
  check('1. queue-resolve queue-file: exit 0, issues empty',
    ok(res) && res.json.source.kind === 'queue-file' && res.json.issues.length === 0);
  check('1. queue-resolve queue-file: statements are verbatim and status is ignored',
    res.json.queue.length === 2
    && res.json.queue[0].statement === 'first statement'
    && res.json.queue[1].requires[0] === 'CH-101'
    && !('status' in res.json.queue[0]));

  const selection = queueFile(repo, 'selection.txt', '# openspec selection\n\nch-1\nch-2\n');
  const selected = run(repo, ['queue-resolve', '--source', selection]);
  check('2. queue-resolve selection: title=id and statement=openspec:<id>',
    ok(selected) && selected.json.source.kind === 'selection'
    && selected.json.queue[0].title === 'ch-1'
    && selected.json.queue[0].statement === 'openspec:ch-1'
    && selected.json.queue[0].requires.length === 0);
  const duplicateSelection = queueFile(repo, 'selection-dup.txt', 'ch-1\nch-2\nch-1\n');
  const duplicateSelected = run(repo, ['queue-resolve', '--source', duplicateSelection]);
  check('2. queue-resolve selection: duplicates are itemized',
    duplicateSelected.code === 4
    && duplicateSelected.json.issues.some((issue) => issue.reason === 'duplicate_id'));

  const builtin = makeRepo(root, 'builtin');
  writeBacklog(builtin, [
    '- id: CH-201',
    '  title: Backlog parked',
    '  statement: parked',
    '  status: backlog',
    '- id: CH-202',
    '  title: First queued',
    '  statement: queued one',
    '  status: queued',
    '- id: CH-203',
    '  title: Done',
    '  statement: done',
    '  status: done',
    '- id: CH-204',
    '  title: Second queued',
    '  statement: queued two',
    '  status: queued',
    '',
  ].join('\n'));
  const auto = run(builtin, ['queue-resolve']);
  check('3. auto builtin: only queued, in file order',
    ok(auto) && auto.json.provider === 'builtin'
    && auto.json.queue.length === 2
    && auto.json.queue[0].id === 'CH-202' && auto.json.queue[1].id === 'CH-204');

  const openspecRepo = makeRepo(root, 'openspec');
  write(configPath(openspecRepo), 'planning:\n  provider: openspec\n');
  const openspecPath = fakeOpenspec(root, 'echo [{"id":"ch-1","title":"One"},{"id":"ch-2"}]');
  const openspec = run(openspecRepo, ['queue-resolve'], CLI, { env: withPath(openspecPath) });
  check('4. auto openspec: the adapter returns title/id and the reference statement',
    ok(openspec) && openspec.json.provider === 'openspec'
    && openspec.json.queue[0].title === 'One'
    && openspec.json.queue[1].title === 'ch-2'
    && openspec.json.queue[0].statement === 'openspec:ch-1');
  const namePath = fakeOpenspec(root, 'echo [{"name":"ch-1","title":"One"},{"name":"ch-2"}]');
  const byName = run(openspecRepo, ['queue-resolve'], CLI, { env: withPath(namePath) });
  check('4. openspec adapter accepts change.name (CLI 2.x)',
    ok(byName) && byName.json.provider === 'openspec'
    && byName.json.queue.length === 2
    && byName.json.queue[0].id === 'ch-1'
    && byName.json.queue[0].title === 'One'
    && byName.json.queue[1].id === 'ch-2'
    && byName.json.queue[1].title === 'ch-2'
    && byName.json.queue[0].statement === 'openspec:ch-1');
  const bothPath = fakeOpenspec(root, 'echo [{"id":"id-1","name":"name-1","title":"Both"}]');
  const byBoth = run(openspecRepo, ['queue-resolve'], CLI, { env: withPath(bothPath) });
  check('4. openspec adapter prefers id over name when both are present',
    ok(byBoth) && byBoth.json.queue[0].id === 'id-1');
  const namelessPath = fakeOpenspec(root, 'echo [{"title":"NoId"}]');
  const nameless = run(openspecRepo, ['queue-resolve'], CLI, { env: withPath(namelessPath) });
  check('4. openspec entry without id or name is explicit (3 openspec_failed)',
    nameless.code === 3 && nameless.json.reason === 'openspec_failed');
  const failingPath = fakeOpenspec(root, process.platform === 'win32' ? 'exit /b 7' : 'exit 7');
  const failing = run(openspecRepo, ['queue-resolve'], CLI, { env: withPath(failingPath) });
  check('4. openspec failure is explicit (3 openspec_failed)',
    failing.code === 3 && failing.json.reason === 'openspec_failed');

  const emptyBuiltin = makeRepo(root, 'empty-builtin');
  const noBacklog = run(emptyBuiltin, ['queue-resolve']);
  check('5. auto builtin without backlog.yaml is 2 no_queue',
    noBacklog.code === 2 && noBacklog.json.reason === 'no_queue');
  const unknownProvider = makeRepo(root, 'unknown-provider');
  write(configPath(unknownProvider), 'planning:\n  provider: other\n');
  write(backlogPath(unknownProvider), '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  const noProvider = run(unknownProvider, ['queue-resolve']);
  check('5. an unknown planning provider is 2 no_queue',
    noProvider.code === 2 && noProvider.json.reason === 'no_queue');
  writeBacklog(emptyBuiltin, '- id: A\n  title: A\n  statement: a\n  status: backlog\n');
  const noQueued = run(emptyBuiltin, ['queue-resolve']);
  check('5. auto builtin without queued entries is 2 no_queue',
    noQueued.code === 2 && noQueued.json.reason === 'no_queue');
  const missingSource = run(repo, ['queue-resolve', '--source', 'missing.yaml']);
  check('5. a missing source file is 2 source_missing',
    missingSource.code === 2 && missingSource.json.reason === 'source_missing');
  const dirSource = run(repo, ['queue-resolve', '--source', '.']);
  check('5. a source directory is 2 source_missing',
    dirSource.code === 2 && dirSource.json.reason === 'source_missing');
  const dotdot = run(repo, ['queue-resolve', '--source', '../queue.yaml']);
  check('5. a source path with .. is 2 source_missing',
    dotdot.code === 2 && dotdot.json.reason === 'source_missing');

  const invalid = queueFile(repo, 'invalid.yaml', [
    '- id: dup',
    '  title: One',
    '  statement: one',
    '- id: dup',
    '  title: Two',
    '  statement: two',
    '- id: bad/id',
    '  title: Three',
    '  statement:   ',
    '  requires: [GHOST]',
    '',
  ].join('\n'));
  const invalidRes = run(repo, ['queue-resolve', '--source', invalid]);
  const reasons = new Set((invalidRes.json.issues ?? []).map((issue) => issue.reason));
  check('6. queue validation is itemized, not first-failure',
    invalidRes.code === 4 && invalidRes.json.reason === 'queue_invalid'
    && reasons.has('duplicate_id') && reasons.has('bad_id')
    && reasons.has('empty_statement') && reasons.has('missing_requires'));
  const emptyQueue = queueFile(repo, 'empty.yaml', '');
  const emptyRes = run(repo, ['queue-resolve', '--source', emptyQueue, '--format', 'queue']);
  check('6. an empty queue file is 4 queue_invalid with empty_queue',
    emptyRes.code === 4 && emptyRes.json.issues.some((issue) => issue.reason === 'empty_queue'));

  const badTab = queueFile(repo, 'tab.yaml', '- id: A\n\ttitle: A\n');
  const tabRes = run(repo, ['queue-resolve', '--source', badTab]);
  check('7. a tab indent keeps the stage-0 reason (4 bad_indent)',
    tabRes.code === 4 && tabRes.json.reason === 'bad_indent');
  const blockScalar = queueFile(repo, 'block.yaml', '- id: A\n  title: A\n  statement: |\n    long\n');
  const blockRes = run(repo, ['queue-resolve', '--source', blockScalar]);
  check('7. a block scalar keeps the stage-0 reason (4 unsupported_block_scalar)',
    blockRes.code === 4 && blockRes.json.reason === 'unsupported_block_scalar');
  const duplicate = queueFile(repo, 'duplicate.yaml', '- id: A\n  id: B\n');
  const duplicateRes = run(repo, ['queue-resolve', '--source', duplicate]);
  check('7. a duplicate key keeps the stage-0 reason (4 duplicate_key)',
    duplicateRes.code === 4 && duplicateRes.json.reason === 'duplicate_key');
  const forcedSelection = run(repo, ['queue-resolve', '--source', queue, '--format', 'selection']);
  check('7. --format selection overrides the auto discriminator',
    forcedSelection.code === 4 && forcedSelection.json.source.kind === 'selection');
});

// ===============================================================================
// 8-18: snapshot, item transitions, cascade, sync, batch transitions
// ===============================================================================

tmpFixture('dev-loop-batch-smoke-ledger-', (root) => {
  const repo = makeRepo(root, 'ledger');
  writeBacklog(repo, [
    '# user comment',
    '- id: A',
    '  title: Alpha',
    '  statement: do alpha',
    '  status: queued   # chosen',
    '  requires: []',
    '  plan_id: ~',
    '- id: B',
    '  title: Beta',
    '  statement: do beta',
    '  status: queued',
    '  requires: [A]',
    '',
  ].join('\n'));
  const snapshot = run(repo, ['snapshot', '--source', '.', '--format', 'queue']);
  check('8. snapshot rejects a source directory before creating a batch',
    snapshot.code === 2 && snapshot.json.reason === 'source_missing');

  const snap = run(repo, ['snapshot', '--batch-id', 'batch-one']);
  check('8. snapshot: READY with the resolved strategy/policy and defaults',
    ok(snap) && snap.json.status === 'READY' && snap.json.strategy === 'squash'
    && snap.json.on_item_failure === 'continue' && snap.json.config_source === 'defaults'
    && snap.json.tooling.frozen === true);
  const text = read(batchPath(repo));
  check('8. snapshot: canonical field order and null spellings',
    text.startsWith('version: 1\nbatch_id: batch-one\nstatus: READY\npaused_from: null\n')
    && text.includes('plan_id: null') && text.includes('result: null')
    && !text.startsWith('\uFEFF'));
  check('8. snapshot: tooling.freeze precedes items and covers the skill',
    text.indexOf('tooling:') > 0 && text.indexOf('tooling:') < text.indexOf('items:')
    && readToolingFreeze(text).files.length > 10);
  const again = run(repo, ['snapshot', '--batch-id', 'batch-two']);
  check('8. snapshot is not idempotent: an active batch is 2 batch_exists',
    again.code === 2 && again.json.reason === 'batch_exists');

  const noopRepo = makeRepo(root, 'noop');
  write(configPath(noopRepo), 'integration:\n  strategy: noop\n');
  write(backlogPath(noopRepo), '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  const noop = run(noopRepo, ['snapshot']);
  check('8. snapshot rejects integration.strategy noop (2 strategy_noop)',
    noop.code === 2 && noop.json.reason === 'strategy_noop');

  const configRepo = makeRepo(root, 'config');
  write(configPath(configRepo), 'integration:\n  strategy: merge-no-ff\nbatch:\n  on_item_failure: stop\n');
  write(backlogPath(configRepo), '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  const configured = run(configRepo, ['snapshot']);
  check('8. snapshot resolves strategy and policy from config',
    ok(configured) && configured.json.strategy === 'merge-no-ff'
    && configured.json.on_item_failure === 'stop' && configured.json.config_source === 'config');

  const autoRepo = makeRepo(root, 'auto-id');
  write(backlogPath(autoRepo), '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  write(path.join(autoRepo, '.execution', 'batch-history', `${stamp}-batch1.yaml`), '');
  const auto = run(autoRepo, ['snapshot']);
  check('8. auto batch_id picks the minimal free <YYYYMMDD>-batch<n>',
    ok(auto) && auto.json.batch_id === `${stamp}-batch2`);
  const upperRepo = makeRepo(root, 'upper-id');
  write(backlogPath(upperRepo), '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  const upper = run(upperRepo, ['snapshot', '--batch-id', 'CH-101']);
  check('8. an ITEM_RE batch-id override is accepted',
    ok(upper) && upper.json.batch_id === 'CH-101');
  run(upperRepo, ['batch-apply', '--batch', 'CH-101', '--op', 'start']);
  const upperStart = run(upperRepo, ['item-apply', '--batch', 'CH-101', '--item', 'A', '--op', 'start', '--plan', 'cycle-upper']);
  check('8. an uppercase batch id is journaled with --subject-kind batch',
    ok(upperStart) && read(loopPath(upperRepo)).includes('CH-101 | ITEM_STARTED'));

  const select = run(repo, ['item-select', '--batch', 'batch-one']);
  check('9. item-select: first executable PENDING',
    ok(select) && select.json.item.id === 'A' && select.json.item.status === 'PENDING'
    && select.json.replay.consistent === true);
  const mtimeBefore = fs.statSync(batchPath(repo)).mtimeMs;
  run(repo, ['item-select', '--batch', 'batch-one']);
  check('9. item-select is read-only (mtime unchanged)',
    fs.statSync(batchPath(repo)).mtimeMs === mtimeBefore);

  const startBatch = run(repo, ['batch-apply', '--batch', 'batch-one', '--op', 'start']);
  check('18. batch-apply start: READY -> RUNNING + BATCH_STARTED',
    ok(startBatch) && startBatch.json.status === 'RUNNING'
    && read(loopPath(repo)).includes('BATCH_STARTED | items=2 | strategy=squash | on_item_failure=continue'));

  const start = run(repo, ['item-apply', '--batch', 'batch-one', '--item', 'A', '--op', 'start', '--plan', 'cycle-a']);
  check('10. item-apply start: item RUNNING and plan bound',
    ok(start) && start.json.status === 'RUNNING'
    && loadBatch(repo).items[0].status === 'RUNNING'
    && loadBatch(repo).items[0].plan_id === 'cycle-a');
  check('10. item-apply start: ITEM_STARTED subject=batch, detail item/plan',
    read(loopPath(repo)).includes('batch-one | ITEM_STARTED | item=A | plan=cycle-a'));
  const backlogAfterStart = read(backlogPath(repo));
  check('10. backlog sync running + plan_id, neighbours verbatim',
    backlogAfterStart.includes('  status: running')
    && backlogAfterStart.includes('  plan_id: cycle-a')
    && backlogAfterStart.includes('# user comment')
    && backlogAfterStart.includes('- id: B\n  title: Beta'));
  const startCount = countLines(read(loopPath(repo)), 'ITEM_STARTED');
  const repeatStart = run(repo, ['item-apply', '--batch', 'batch-one', '--item', 'A', '--op', 'start', '--plan', 'cycle-a']);
  check('11. repeat start is 2 bad_state without a second ITEM_STARTED',
    repeatStart.code === 2 && repeatStart.json.reason === 'bad_state'
    && countLines(read(loopPath(repo)), 'ITEM_STARTED') === startCount);
  const requiresStart = run(repo, ['item-apply', '--batch', 'batch-one', '--item', 'B', '--op', 'start', '--plan', 'cycle-b']);
  check('11. start with an undelivered requires is 2 guard_fails',
    requiresStart.code === 2 && requiresStart.json.reason === 'guard_fails');
  const doneBefore = run(repo, ['item-apply', '--batch', 'batch-one', '--item', 'B', '--op', 'done', '--result', 'no']);
  check('11. done before start is 2 bad_state', doneBefore.code === 2 && doneBefore.json.reason === 'bad_state');
  const noItem = run(repo, ['item-apply', '--batch', 'batch-one', '--item', 'NOPE', '--op', 'start', '--plan', 'x']);
  check('11. an absent item is 2 no_item', noItem.code === 2 && noItem.json.reason === 'no_item');
  run(repo, ['batch-apply', '--batch', 'batch-one', '--op', 'pause']);
  const pausedStart = run(repo, ['item-apply', '--batch', 'batch-one', '--item', 'B', '--op', 'start', '--plan', 'cycle-b']);
  check('11. start on a PAUSED batch is 2 guard_fails',
    pausedStart.code === 2 && pausedStart.json.reason === 'guard_fails');
  run(repo, ['batch-apply', '--batch', 'batch-one', '--op', 'resume']);

  const done = run(repo, ['item-apply', '--batch', 'batch-one', '--item', 'A', '--op', 'done', '--result', 'abc123']);
  check('12. item-apply done: DONE + result + ITEM_COMPLETED',
    ok(done) && done.json.status === 'DONE'
    && loadBatch(repo).items[0].status === 'DONE'
    && loadBatch(repo).items[0].result === 'abc123'
    && read(loopPath(repo)).includes('ITEM_COMPLETED | item=A | result=abc123'));
  check('12. backlog done keeps plan_id as the evidence pointer',
    read(backlogPath(repo)).includes('  status: done')
    && read(backlogPath(repo)).includes('  plan_id: cycle-a'));
  check('D7. done returns continuation.required=true and the next item',
    done.json.continuation.required === true && done.json.continuation.next === 'B');

  const selectB = run(repo, ['item-select', '--batch', 'batch-one']);
  check('9. item-select advances after the dependency is DONE',
    ok(selectB) && selectB.json.item.id === 'B' && selectB.json.counts.done === 1);

  const pause = run(repo, ['batch-apply', '--batch', 'batch-one', '--op', 'pause']);
  check('18. pause: PAUSED with paused_from=RUNNING',
    ok(pause) && loadBatch(repo).status === 'PAUSED'
    && loadBatch(repo).paused_from === 'RUNNING');
  const resume = run(repo, ['batch-apply', '--batch', 'batch-one', '--op', 'resume']);
  check('18. resume: RUNNING with paused_from cleared',
    ok(resume) && loadBatch(repo).status === 'RUNNING' && loadBatch(repo).paused_from === null);
  const completeGuard = run(repo, ['batch-apply', '--batch', 'batch-one', '--op', 'complete']);
  check('18. complete with a non-terminal item is 2 batch_not_terminal',
    completeGuard.code === 2 && completeGuard.json.reason === 'batch_not_terminal');
  const manualBlock = run(repo, ['batch-apply', '--batch', 'batch-one', '--op', 'block', '--reason', 'agent']);
  check('18. manual block: BLOCKED + BATCH_BLOCKED by=agent + terminal continuation',
    ok(manualBlock) && loadBatch(repo).status === 'BLOCKED'
    && read(loopPath(repo)).includes('BATCH_BLOCKED | by=agent | reason=agent')
    && manualBlock.json.continuation.required === false
    && manualBlock.json.continuation.next === 'batch_blocked');
  const manualResume = run(repo, ['batch-apply', '--batch', 'batch-one', '--op', 'resume']);
  check('18. resume from a manual BLOCK returns RUNNING',
    ok(manualResume) && loadBatch(repo).status === 'RUNNING');
  const blockB = run(repo, ['item-apply', '--batch', 'batch-one', '--item', 'B', '--op', 'blocked', '--result', 'boom', '--kind', 'item-scoped']);
  check('14. item-scoped continue: item BLOCKED, batch stays RUNNING',
    ok(blockB) && loadBatch(repo).status === 'RUNNING'
    && loadBatch(repo).items[1].status === 'BLOCKED');
  const complete = run(repo, ['batch-apply', '--batch', 'batch-one', '--op', 'complete']);
  check('18. complete with all items terminal: COMPLETED',
    ok(complete) && loadBatch(repo).status === 'COMPLETED'
    && read(loopPath(repo)).includes('BATCH_COMPLETED | done=1 | blocked=1 | strategy=squash'));
  check('18/12.1 complete returns a terminal continuation',
    complete.json.continuation.required === false
    && complete.json.continuation.next === 'all_terminal');
  const terminalSelect = run(repo, ['item-select', '--batch', 'batch-one']);
  check('9. item-select on a terminal batch returns null',
    ok(terminalSelect) && terminalSelect.json.item === null);

  const cancelRepo = makeRepo(root, 'cancel');
  write(backlogPath(cancelRepo), '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  run(cancelRepo, ['snapshot', '--batch-id', 'c1']);
  run(cancelRepo, ['batch-apply', '--batch', 'c1', '--op', 'start']);
  const cancel = run(cancelRepo, ['batch-apply', '--batch', 'c1', '--op', 'cancel', '--reason', 'user']);
  check('18. cancel: CANCELLED + BATCH_CANCELLED',
    ok(cancel) && loadBatch(cancelRepo).status === 'CANCELLED'
    && read(loopPath(cancelRepo)).includes('BATCH_CANCELLED | reason=user'));
});

// ===============================================================================
// 13-17: cascade, stop policy, systemic, systemic_rule, divergence
// ===============================================================================

tmpFixture('dev-loop-batch-smoke-failures-', (root) => {
  const cascadeRepo = makeRepo(root, 'cascade');
  writeBacklog(cascadeRepo, [
    '- id: A', '  title: A', '  statement: a', '  status: queued',
    '- id: B', '  title: B', '  statement: b', '  status: queued', '  requires: [A]',
    '- id: C', '  title: C', '  statement: c', '  status: queued', '  requires: [B]',
    '',
  ].join('\n'));
  run(cascadeRepo, ['snapshot', '--batch-id', 'b1']);
  run(cascadeRepo, ['batch-apply', '--batch', 'b1', '--op', 'start']);
  run(cascadeRepo, ['item-apply', '--batch', 'b1', '--item', 'A', '--op', 'start', '--plan', 'ca']);
  const cascade = run(cascadeRepo, ['item-apply', '--batch', 'b1', '--item', 'A', '--op', 'blocked', '--result', 'boom', '--kind', 'item-scoped']);
  const cascadeBatch = loadBatch(cascadeRepo);
  check('13. cascade: A,B,C BLOCKED and batch RUNNING',
    ok(cascade) && cascadeBatch.status === 'RUNNING'
    && cascadeBatch.items.every((entry) => entry.status === 'BLOCKED'));
  const cascadeLog = read(loopPath(cascadeRepo));
  check('13. cascade: ITEM_BLOCKED events carry dependency in file order',
    cascadeLog.indexOf('ITEM_BLOCKED | item=A | result=boom')
    < cascadeLog.indexOf('ITEM_BLOCKED | item=B | dependency=A')
    && cascadeLog.indexOf('ITEM_BLOCKED | item=B | dependency=A')
    < cascadeLog.indexOf('ITEM_BLOCKED | item=C | dependency=B'));
  check('13. cascade: backlog entries are blocked',
    (read(backlogPath(cascadeRepo)).match(/status: blocked/g) ?? []).length === 3);

  const stopRepo = makeRepo(root, 'stop');
  writeBacklog(stopRepo, [
    '- id: A', '  title: A', '  statement: a', '  status: queued',
    '- id: B', '  title: B', '  statement: b', '  status: queued', '  requires: [A]',
    '',
  ].join('\n'));
  write(configPath(stopRepo), 'batch:\n  on_item_failure: stop\n');
  run(stopRepo, ['snapshot', '--batch-id', 's1']);
  run(stopRepo, ['batch-apply', '--batch', 's1', '--op', 'start']);
  run(stopRepo, ['item-apply', '--batch', 's1', '--item', 'A', '--op', 'start', '--plan', 'sa']);
  const stopped = run(stopRepo, ['item-apply', '--batch', 's1', '--item', 'A', '--op', 'blocked', '--result', 'boom', '--kind', 'item-scoped']);
  const stoppedBatch = loadBatch(stopRepo);
  check('14. stop policy: item BLOCKED, batch BLOCKED, no cascade',
    ok(stopped) && stoppedBatch.status === 'BLOCKED'
    && stoppedBatch.items[0].status === 'BLOCKED' && stoppedBatch.items[1].status === 'PENDING'
    && read(loopPath(stopRepo)).includes('BATCH_BLOCKED | by=stop-policy | item=A'));
  const resume = run(stopRepo, ['batch-apply', '--batch', 's1', '--op', 'resume', '--requeue', 'A', '--reason', 'retry']);
  check('14. resume requeues the BLOCKED item and clears result',
    ok(resume) && loadBatch(stopRepo).status === 'RUNNING'
    && loadBatch(stopRepo).items[0].status === 'PENDING'
    && loadBatch(stopRepo).items[0].result === null
    && read(loopPath(stopRepo)).includes('BATCH_RESUMED | requeue=A | reason=retry'));

  const systemicRepo = makeRepo(root, 'systemic');
  writeBacklog(systemicRepo, '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  run(systemicRepo, ['snapshot', '--batch-id', 'y1']);
  run(systemicRepo, ['batch-apply', '--batch', 'y1', '--op', 'start']);
  run(systemicRepo, ['item-apply', '--batch', 'y1', '--item', 'A', '--op', 'start', '--plan', 'ya']);
  const systemic = run(systemicRepo, ['item-apply', '--batch', 'y1', '--item', 'A', '--op', 'blocked', '--result', 'env dead', '--kind', 'systemic']);
  check('15. systemic: item status unchanged, batch BLOCKED',
    ok(systemic) && loadBatch(systemicRepo).status === 'BLOCKED'
    && loadBatch(systemicRepo).items[0].status === 'RUNNING'
    && read(loopPath(systemicRepo)).includes('BATCH_BLOCKED | by=systemic | item=A | reason=env dead'));
  check('15. systemic continuation is systemic_blocked',
    systemic.json.continuation.required === false
    && systemic.json.continuation.next === 'batch_blocked_systemic');

  const ruleRepo = makeRepo(root, 'rule');
  writeBacklog(ruleRepo, '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  run(ruleRepo, ['snapshot', '--batch-id', 'r1']);
  run(ruleRepo, ['batch-apply', '--batch', 'r1', '--op', 'start']);
  run(ruleRepo, ['item-apply', '--batch', 'r1', '--item', 'A', '--op', 'start', '--plan', 'ra']);
  write(path.join(ruleRepo, '.execution', 'ra', 'log.md'), [
    cycleLine(1, OLD, 'SESSION_INTERRUPTED'),
    cycleLine(2, OLD, 'INFRA_RETRY'),
    cycleLine(3, OLD, 'SESSION_INTERRUPTED'),
    cycleLine(4, OLD, 'INFRA_RETRY'),
    '',
  ].join('\n'));
  const rule = run(ruleRepo, ['item-apply', '--batch', 'r1', '--item', 'A', '--op', 'blocked', '--result', 'infra', '--kind', 'item-scoped', '--plan', 'ra']);
  check('16. systemic_rule: item-scoped + two pairs is 2 systemic_rule',
    rule.code === 2 && rule.json.reason === 'systemic_rule'
    && loadBatch(ruleRepo).items[0].status === 'RUNNING');
  write(path.join(ruleRepo, '.execution', 'ra', 'log.md'), [
    cycleLine(1, OLD, 'SESSION_INTERRUPTED'),
    cycleLine(2, OLD, 'INFRA_RETRY'),
    '',
  ].join('\n'));
  const onePair = run(ruleRepo, ['item-apply', '--batch', 'r1', '--item', 'A', '--op', 'blocked', '--result', 'infra', '--kind', 'item-scoped', '--plan', 'ra']);
  check('16. systemic_rule: one pair does not block the mutation', ok(onePair));

  const missingRepo = makeRepo(root, 'missing');
  writeBacklog(missingRepo, [
    '- id: A', '  title: A', '  statement: a', '  status: queued',
    '- id: B', '  title: B', '  statement: b', '  status: queued',
    '',
  ].join('\n'));
  run(missingRepo, ['snapshot', '--batch-id', 'm1']);
  run(missingRepo, ['batch-apply', '--batch', 'm1', '--op', 'start']);
  run(missingRepo, ['item-apply', '--batch', 'm1', '--item', 'A', '--op', 'start', '--plan', 'ma']);
  writeBacklog(missingRepo, '- id: B\n  title: B\n  statement: b\n  status: queued\n');
  const missing = run(missingRepo, ['item-apply', '--batch', 'm1', '--item', 'A', '--op', 'done', '--result', 'abc']);
  check('17. divergence missing: result backlog-missing and sync=missing',
    ok(missing) && loadBatch(missingRepo).items[0].result === 'backlog-missing'
    && read(loopPath(missingRepo)).includes('sync=missing'));
  check('17. divergence missing: the batch is not stopped', loadBatch(missingRepo).status === 'RUNNING');

  const staleRepo = makeRepo(root, 'stale');
  writeBacklog(staleRepo, '- id: A\n  title: A\n  statement: a\n  status: queued\n- id: B\n  title: B\n  statement: b\n  status: queued\n');
  run(staleRepo, ['snapshot', '--batch-id', 'st1']);
  run(staleRepo, ['batch-apply', '--batch', 'st1', '--op', 'start']);
  run(staleRepo, ['item-apply', '--batch', 'st1', '--item', 'A', '--op', 'start', '--plan', 'sta']);
  writeBacklog(staleRepo, '- id: A\n  title: Changed\n  statement: a\n  status: queued\n- id: B\n  title: B\n  statement: b\n  status: queued\n');
  const stale = run(staleRepo, ['item-apply', '--batch', 'st1', '--item', 'A', '--op', 'done', '--result', 'abc']);
  check('17. divergence stale: the edit wins and result records backlog-divergence',
    ok(stale) && loadBatch(staleRepo).items[0].result.endsWith('| backlog-divergence')
    && read(loopPath(staleRepo)).includes('sync=stale')
    && read(backlogPath(staleRepo)).includes('  status: done'));
  const absentRepo = makeRepo(root, 'absent');
  writeBacklog(absentRepo, '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  run(absentRepo, ['snapshot', '--batch-id', 'ab1']);
  run(absentRepo, ['batch-apply', '--batch', 'ab1', '--op', 'start']);
  fs.rmSync(backlogPath(absentRepo));
  const absent = run(absentRepo, ['item-apply', '--batch', 'ab1', '--item', 'A', '--op', 'start', '--plan', 'aba']);
  check('17. a missing backlog makes every change missing',
    ok(absent) && absent.json.sync.missing[0] === 'A'
    && read(loopPath(absentRepo)).includes('sync=missing'));
});

// ===============================================================================
// C1: SATISFIED — an item already integrated in the base
// ===============================================================================

tmpFixture('dev-loop-batch-smoke-satisfied-', (root) => {
  const repo = makeRepo(root, 'satisfied');
  writeBacklog(repo, [
    '- id: A', '  title: Alpha', '  statement: do alpha', '  status: queued',
    '- id: B', '  title: Beta', '  statement: do beta', '  status: queued', '  requires: [A]',
    '',
  ].join('\n'));
  run(repo, ['snapshot', '--batch-id', 'at1']);
  run(repo, ['batch-apply', '--batch', 'at1', '--op', 'start']);
  const sha = seedCommit(repo, 'seed.txt', 'base already implements A');

  const noCommit = run(repo, ['item-apply', '--batch', 'at1', '--item', 'A', '--op', 'satisfied', '--result', 'x']);
  check('C1. satisfied without --commit is 2 missing_argument',
    noCommit.code === 2 && noCommit.json.reason === 'missing_argument');
  const badHash = run(repo, ['item-apply', '--batch', 'at1', '--item', 'A', '--op', 'satisfied', '--result', 'x', '--commit', 'abc']);
  check('C1. satisfied with a short hash is 2 bad_commit',
    badHash.code === 2 && badHash.json.reason === 'bad_commit');
  const badCommit = run(repo, ['item-apply', '--batch', 'at1', '--item', 'A', '--op', 'satisfied', '--result', 'x', '--commit', 'f'.repeat(40)]);
  check('C1. satisfied with an out-of-base commit is 2 not_in_base, nothing changed',
    badCommit.code === 2 && badCommit.json.reason === 'not_in_base'
    && loadBatch(repo).items[0].status === 'PENDING');
  run(repo, ['batch-apply', '--batch', 'at1', '--op', 'pause']);
  const pausedSat = run(repo, ['item-apply', '--batch', 'at1', '--item', 'A', '--op', 'satisfied', '--result', 'x', '--commit', sha]);
  check('C1. satisfied on a PAUSED batch is 2 guard_fails',
    pausedSat.code === 2 && pausedSat.json.reason === 'guard_fails');
  run(repo, ['batch-apply', '--batch', 'at1', '--op', 'resume']);

  const satisfied = run(repo, ['item-apply', '--batch', 'at1', '--item', 'A', '--op', 'satisfied', '--result', `already integrated: main ${sha}`, '--commit', sha]);
  check('C1. satisfied: item SATISFIED + result + ITEM_SATISFIED',
    ok(satisfied) && satisfied.json.status === 'SATISFIED'
    && loadBatch(repo).items[0].status === 'SATISFIED'
    && loadBatch(repo).items[0].result === `already integrated: main ${sha}`
    && read(loopPath(repo)).includes(`ITEM_SATISFIED | item=A | result=already integrated: main ${sha}`));
  check('C1. satisfied: backlog entry is done', read(backlogPath(repo)).includes('  status: done'));
  check('C1. satisfied: continuation.next is the dependent item',
    satisfied.json.continuation.required === true && satisfied.json.continuation.next === 'B');
  const again = run(repo, ['item-apply', '--batch', 'at1', '--item', 'A', '--op', 'satisfied', '--result', 'x', '--commit', sha]);
  check('C1. repeat satisfied is 2 bad_state', again.code === 2 && again.json.reason === 'bad_state');
  const select = run(repo, ['item-select', '--batch', 'at1']);
  check('C1. item-select: SATISFIED dependency does not block',
    ok(select) && select.json.item.id === 'B' && select.json.counts.satisfied === 1
    && select.json.replay.consistent === true);
  const startB = run(repo, ['item-apply', '--batch', 'at1', '--item', 'B', '--op', 'start', '--plan', 'cb']);
  check('C1. start with a SATISFIED requires passes',
    ok(startB) && startB.json.status === 'RUNNING');
  const blockB = run(repo, ['item-apply', '--batch', 'at1', '--item', 'B', '--op', 'blocked', '--result', 'boom', '--kind', 'item-scoped']);
  check('C1. item-scoped blocked still routes item-scoped', ok(blockB));
  const complete = run(repo, ['batch-apply', '--batch', 'at1', '--op', 'complete']);
  check('C1. complete counts satisfied and completes',
    ok(complete) && loadBatch(repo).status === 'COMPLETED'
    && read(loopPath(repo)).includes('BATCH_COMPLETED | done=0 | blocked=1 | satisfied=1 | strategy=squash'));
});

// ===============================================================================
// 19-23: systemic-scan, replay, archive, arg surface, byte integrity
// ===============================================================================

tmpFixture('dev-loop-batch-smoke-scan-', (root) => {
  const repo = makeRepo(root, 'scan');
  const log = path.join(repo, '.execution', 'p1', 'log.md');
  write(log, `${cycleLine(1, OLD, 'SESSION_INTERRUPTED')}\n${cycleLine(2, OLD, 'INFRA_RETRY')}\n`);
  const one = run(repo, ['systemic-scan', '--plan', 'p1']);
  check('19. systemic-scan: one pair is false', ok(one) && one.json.systemic === false && one.json.pairs === 1);
  write(log, [
    cycleLine(1, OLD, 'SESSION_INTERRUPTED'), cycleLine(2, OLD, 'INFRA_RETRY'),
    cycleLine(3, OLD, 'SESSION_INTERRUPTED'), cycleLine(4, OLD, 'INFRA_RETRY'), '',
  ].join('\n'));
  const two = run(repo, ['systemic-scan', '--plan', 'p1']);
  check('19. systemic-scan: S,I,S,I is true', ok(two) && two.json.systemic === true && two.json.pairs === 2);
  write(log, [
    cycleLine(1, OLD, 'SESSION_INTERRUPTED'), cycleLine(2, OLD, 'INFRA_RETRY'),
    cycleLine(3, OLD, 'TRANSITION'), cycleLine(4, OLD, 'SESSION_INTERRUPTED'),
    cycleLine(5, OLD, 'INFRA_RETRY'), '',
  ].join('\n'));
  const separated = run(repo, ['systemic-scan', '--plan', 'p1']);
  check('19. systemic-scan: separated runs stay false', ok(separated) && separated.json.systemic === false && separated.json.runs.length === 2);
  write(log, `${cycleLine(1, OLD, 'SESSION_INTERRUPTED')}\n${cycleLine(2, OLD, 'SESSION_INTERRUPTED')}\n${cycleLine(3, OLD, 'INFRA_RETRY')}\n`);
  const ssi = run(repo, ['systemic-scan', '--plan', 'p1']);
  check('19. systemic-scan: S,S,I is one pair', ok(ssi) && ssi.json.pairs === 1);
  write(log, `${cycleLine(1, OLD, 'SESSION_INTERRUPTED')}\ndamaged line\n${cycleLine(3, OLD, 'INFRA_RETRY')}\n`);
  const damaged = run(repo, ['systemic-scan', '--plan', 'p1']);
  check('19. systemic-scan: damaged positions are reported', ok(damaged) && damaged.json.damaged.length === 1 && damaged.json.pairs === 1);
  const noLog = run(repo, ['systemic-scan', '--plan', 'nope']);
  check('19. systemic-scan without log.md is 2 no_cycle_journal',
    noLog.code === 2 && noLog.json.reason === 'no_cycle_journal');
});

tmpFixture('dev-loop-batch-smoke-replay-', (root) => {
  const repo = makeRepo(root, 'replay');
  write(backlogPath(repo), '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  run(repo, ['snapshot', '--batch-id', 'rp1']);
  run(repo, ['batch-apply', '--batch', 'rp1', '--op', 'start']);
  appendLoop(repo, loopLine(utcNow(), 'rp1', 'ITEM_STARTED', 'item=A | plan=rp-a'));
  const select = run(repo, ['item-select', '--batch', 'rp1']);
  check('20. replay: events without a file update are inconsistent',
    ok(select) && select.json.replay.consistent === false
    && select.json.replay.differences.length > 0);
  const mutation = run(repo, ['item-apply', '--batch', 'rp1', '--item', 'A', '--op', 'start', '--plan', 'rp-a']);
  check('20. replay: a mutating command refuses 2 batch_divergent',
    mutation.code === 2 && mutation.json.reason === 'batch_divergent');

  const legacyRepo = makeRepo(root, 'legacy');
  writeBacklog(legacyRepo, '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  run(legacyRepo, ['snapshot', '--batch-id', 'lg1']);
  run(legacyRepo, ['batch-apply', '--batch', 'lg1', '--op', 'start']);
  appendLoop(legacyRepo, loopLine(utcNow(), 'lg1', 'ITEM_COMPLETED', 'manual legacy note'));
  const legacy = run(legacyRepo, ['item-select', '--batch', 'lg1']);
  check('20. replay: an unchecked legacy event is reported, not blocking',
    ok(legacy) && legacy.json.replay.consistent === true
    && legacy.json.replay.unchecked.length === 1);
});

tmpFixture('dev-loop-batch-smoke-archive-', (root) => {
  const repo = makeRepo(root, 'archive');
  write(backlogPath(repo), '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  run(repo, ['snapshot', '--batch-id', 'ar1']);
  run(repo, ['batch-apply', '--batch', 'ar1', '--op', 'start']);
  const early = run(repo, ['archive', '--batch', 'ar1']);
  check('21. archive of a non-terminal batch is 2 batch_not_terminal',
    early.code === 2 && early.json.reason === 'batch_not_terminal');
  run(repo, ['item-apply', '--batch', 'ar1', '--item', 'A', '--op', 'blocked', '--result', 'x', '--kind', 'item-scoped']);
  run(repo, ['batch-apply', '--batch', 'ar1', '--op', 'complete']);
  const sourceBytes = read(batchPath(repo));
  const moved = run(repo, ['archive', '--batch', 'ar1']);
  check('21. archive moves and verifies the bytes',
    ok(moved) && moved.json.moved === true && moved.json.verified === true
    && !fs.existsSync(batchPath(repo))
    && read(path.join(repo, '.execution', 'batch-history', 'ar1.yaml')) === sourceBytes);
  const repeat = run(repo, ['archive', '--batch', 'ar1']);
  check('21. archive repeat after move is already_moved, exit 0',
    ok(repeat) && repeat.json.already_moved === true);

  const existsRepo = makeRepo(root, 'archive-exists');
  writeBatch(existsRepo, {
    id: 'ae1', status: 'COMPLETED', items: [item('A', { status: 'DONE' })],
  });
  write(path.join(existsRepo, '.execution', 'batch-history', 'ae1.yaml'), 'old\n');
  const exists = run(existsRepo, ['archive', '--batch', 'ae1']);
  check('21. archive with an existing destination is 2 archive_exists',
    exists.code === 2 && exists.json.reason === 'archive_exists');
});

tmpFixture('dev-loop-batch-smoke-args-', (root) => {
  const repo = makeRepo(root, 'args');
  const unknownCommand = run(repo, ['explode']);
  check('22. unknown command is 2 unknown_command, one JSON line',
    unknownCommand.code === 2 && unknownCommand.json.reason === 'unknown_command'
    && unknownCommand.stdout.trim().split(/\r?\n/).length === 1);
  const unknownFlag = run(repo, ['queue-resolve', '--wat', 'x']);
  check('22. unknown flag is 2 unknown_argument', unknownFlag.code === 2 && unknownFlag.json.reason === 'unknown_argument');
  const missing = run(repo, ['item-apply', '--batch', 'b1', '--item', 'A', '--op', 'start']);
  check('22. missing command argument is 2 missing_argument',
    missing.code === 2 && missing.json.reason === 'missing_argument');
  const badBatch = run(repo, ['item-select', '--batch', 'bad/id']);
  check('22. a batch id outside ITEM_RE is 2 bad_id', badBatch.code === 2 && badBatch.json.reason === 'bad_id');
  const badPlan = run(repo, ['systemic-scan', '--plan', 'Bad/Plan']);
  check('22. a plan id outside the plan grammar is 2 bad_id', badPlan.code === 2 && badPlan.json.reason === 'bad_id');
  const ignoredDryRun = run(repo, ['queue-resolve', '--dry-run']);
  check('22. --dry-run on a read-only command is ignored',
    ignoredDryRun.code === 2 && ignoredDryRun.json.reason === 'no_queue');
  const unknownOp = run(repo, ['batch-apply', '--batch', 'b1', '--op', 'explode']);
  check('22. an unknown batch op is 2 bad_op', unknownOp.code === 2 && unknownOp.json.reason === 'bad_op');
});

tmpFixture('dev-loop-batch-smoke-bytes-', (root) => {
  const repo = makeRepo(root, 'bytes');
  const batch = [
    '# user comment above the batch',
    'version: 1',
    'batch_id: by1',
    'status: RUNNING',
    'paused_from: null',
    'source: builtin-backlog',
    'integration_strategy: squash  # keep me',
    'on_item_failure: continue',
    'updated: 2020-01-01T00:00:00Z',
    'unknown_key: keep me too',
    'items:',
    '  - id: A',
    '    title: Alpha',
    '    statement: do alpha',
    '    status: PENDING',
    '    requires: []',
    '    plan_id: ~',
    '    result: ~',
    '  - id: B',
    '    title: Beta',
    '    statement: do beta',
    '    status: PENDING',
    '    requires: [A]',
    '    plan_id: ~',
    '    result: ~',
    '',
  ].join('\r\n');
  write(batchPath(repo), batch);
  write(backlogPath(repo), '# backlog comment\r\n- id: A\r\n  title: Alpha\r\n  statement: do alpha\r\n  status: queued   # chosen\r\n  plan_id: ~\r\n- id: B\r\n  title: Beta\r\n  statement: do beta\r\n  status: queued\r\n  requires: [A]\r\n');
  write(loopPath(repo), `${loopLine(OLD, 'by1', 'BATCH_STARTED', 'items=2 | strategy=squash | on_item_failure=continue')}\n`);
  const start = run(repo, ['item-apply', '--batch', 'by1', '--item', 'A', '--op', 'start', '--plan', 'bya']);
  const after = read(batchPath(repo));
  check('23. byte integrity: untouched batch lines survive CRLF and comments',
    ok(start) && after.startsWith('# user comment above the batch\r\n')
    && after.includes('integration_strategy: squash  # keep me\r\n')
    && after.includes('unknown_key: keep me too\r\n')
    && after.includes('  - id: B\r\n'));
  check('23. byte integrity: the changed item loses its tilde and keeps neighbours',
    after.includes('    status: RUNNING\r\n')
    && after.includes('    plan_id: bya\r\n')
    && after.includes('    status: PENDING\r\n'));
  const backlogAfter = read(backlogPath(repo));
  check('23. byte integrity: backlog neighbours stay verbatim and CRLF',
    backlogAfter.startsWith('# backlog comment\r\n')
    && backlogAfter.includes('- id: B\r\n  title: Beta\r\n')
    && backlogAfter.includes('  status: running\r\n'));
});

tmpFixture('dev-loop-batch-smoke-dry-', (root) => {
  const repo = makeRepo(root, 'dry');
  write(backlogPath(repo), '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  const drySnap = run(repo, ['snapshot', '--dry-run']);
  check('22. snapshot --dry-run writes nothing',
    ok(drySnap) && drySnap.json.dry_run === true && !fs.existsSync(batchPath(repo)));
  run(repo, ['snapshot', '--batch-id', 'dr1']);
  run(repo, ['batch-apply', '--batch', 'dr1', '--op', 'start']);
  const before = read(batchPath(repo));
  const dryStart = run(repo, ['item-apply', '--batch', 'dr1', '--item', 'A', '--op', 'start', '--plan', 'dra', '--dry-run']);
  check('22. item-apply --dry-run changes neither batch.yaml nor the journal',
    ok(dryStart) && dryStart.json.dry_run === true
    && read(batchPath(repo)) === before
    && !read(loopPath(repo)).includes('ITEM_STARTED'));
  const dryPause = run(repo, ['batch-apply', '--batch', 'dr1', '--op', 'pause', '--dry-run']);
  check('22. batch-apply --dry-run leaves the status unchanged',
    ok(dryPause) && dryPause.json.status === 'PAUSED'
    && loadBatch(repo).status === 'RUNNING'
    && !read(loopPath(repo)).includes('BATCH_PAUSED'));
});

// ===============================================================================
// D1-D12: continue-check and stall guard
// ===============================================================================

tmpFixture('dev-loop-batch-smoke-continue-', (root) => {
  const repo = makeRepo(root, 'continue');
  writeBatch(repo, {
    id: 'd1',
    items: [item('A'), item('B', { requires: ['A'] })],
  });
  const cont = run(repo, ['continue-check', '--batch-id', 'd1']);
  check('D1. continue-check: continue with next id',
    ok(cont) && cont.json.state === 'continue' && cont.json.next_item === 'A' && cont.json.reason === 'next=A');

  writeBatch(repo, {
    id: 'd2', items: [item('A', { status: 'DONE' }), item('B', { status: 'BLOCKED' })],
  });
  const complete = run(repo, ['continue-check', '--batch-id', 'd2']);
  check('D2. continue-check: all terminal is complete/all_terminal',
    ok(complete) && complete.json.state === 'complete' && complete.json.reason === 'all_terminal');

  writeBatch(repo, {
    id: 'd3', items: [item('A', { status: 'BLOCKED' }), item('B', { status: 'PENDING', requires: ['A'] })],
  });
  const blocked = run(repo, ['continue-check', '--batch-id', 'd3']);
  check('D3. continue-check: blocked remainder is blocked_stop/no_executable',
    ok(blocked) && blocked.json.state === 'blocked_stop' && blocked.json.reason === 'no_executable');

  writeBatch(repo, {
    id: 'd4', status: 'PAUSED', pausedFrom: 'RUNNING', items: [item('A')],
  });
  const paused = run(repo, ['continue-check', '--batch-id', 'd4']);
  check('D4. continue-check: PAUSED is paused/batch_paused',
    ok(paused) && paused.json.state === 'paused' && paused.json.reason === 'batch_paused');

  writeBatch(repo, {
    id: 'd5', status: 'BLOCKED', items: [item('A')],
  });
  appendLoop(repo, loopLine(OLD, 'd5', 'BATCH_BLOCKED', 'by=systemic | item=A | reason=env'));
  const systemic = run(repo, ['continue-check', '--batch-id', 'd5']);
  check('D4. continue-check: systemic BLOCK is systemic_blocked',
    ok(systemic) && systemic.json.state === 'systemic_blocked'
    && systemic.json.reason === 'batch_blocked_systemic');

  const ambiguousRepo = makeRepo(root, 'ambiguous');
  writeBatch(ambiguousRepo, { id: 'a1', items: [item('A')] });
  write(path.join(ambiguousRepo, '.execution', 'batch-alt.yaml'), batchText({ id: 'a2', items: [item('A')] }));
  const ambiguous = run(ambiguousRepo, ['continue-check']);
  check('D5. continue-check: two active batches without --batch-id is 2 batch_ambiguous',
    ambiguous.code === 2 && ambiguous.json.reason === 'batch_ambiguous');

  const brokenRepo = makeRepo(root, 'broken');
  write(batchPath(brokenRepo), 'version: 1\nbatch_id: [\n');
  const broken = run(brokenRepo, ['continue-check']);
  check('D6. continue-check: a broken batch.yaml is 2 yaml_malformed',
    broken.code === 2 && broken.json.reason === 'yaml_malformed');
  const missingRepo = makeRepo(root, 'missing-continue');
  const missing = run(missingRepo, ['continue-check']);
  check('D6. continue-check: no batch is 2 batch_missing',
    missing.code === 2 && missing.json.reason === 'batch_missing');

  const doubleRepo = makeRepo(root, 'double');
  writeBacklog(doubleRepo, '- id: A\n  title: A\n  statement: a\n  status: queued\n');
  run(doubleRepo, ['snapshot', '--batch-id', 'db1']);
  run(doubleRepo, ['batch-apply', '--batch', 'db1', '--op', 'start']);
  const first = run(doubleRepo, ['item-apply', '--batch', 'db1', '--item', 'A', '--op', 'start', '--plan', 'dba']);
  const second = run(doubleRepo, ['item-apply', '--batch', 'db1', '--item', 'A', '--op', 'start', '--plan', 'dba']);
  check('D8. double wake-up: the second start is 2 bad_state with one ITEM_STARTED',
    ok(first) && second.code === 2 && second.json.reason === 'bad_state'
    && countLines(read(loopPath(doubleRepo)), 'ITEM_STARTED') === 1);
});

tmpFixture('dev-loop-batch-smoke-stall-', (root) => {
  const repo = makeRepo(root, 'stall');
  const execution = path.join(repo, '.execution');
  fs.mkdirSync(execution, { recursive: true });
  writeBatch(repo, { id: 'st1', items: [item('A'), item('B', { requires: ['A'] })] });
  write(configPath(repo), 'batch:\n  stall_timeout_min: 1\n');

  write(loopPath(repo), `${loopLine(OLD, 'st1', 'ITEM_COMPLETED', 'item=X | result=ok')}\n`);
  const configured = runNoRepo(['--dir', execution, '--poll-sec', '1', '--max-lifetime-sec', '5'], STALL);
  check('D12. stall reads batch.stall_timeout_min from the project config',
    configured.code === 2 && configured.json.reason === 'batch_stall');

  write(loopPath(repo), `${loopLine(utcNow(-1000), 'st1', 'ITEM_COMPLETED', 'item=X | result=ok')}\n`);
  const calm = runNoRepo(['--dir', execution, '--timeout-min', '1', '--poll-sec', '1', '--max-lifetime-sec', '2'], STALL);
  check('D9. stall below the threshold is silent: no batch_stall before max lifetime',
    calm.code === 0 && calm.json.reason === 'max_lifetime');

  write(loopPath(repo), `${loopLine(OLD, 'st1', 'ITEM_COMPLETED', 'item=X | result=ok')}\n`);
  const stalled = runNoRepo(['--dir', execution, '--timeout-min', '1', '--poll-sec', '1', '--max-lifetime-sec', '5'], STALL);
  check('D10. stall above the threshold exits 2 batch_stall with the next item',
    stalled.code === 2 && stalled.json.reason === 'batch_stall'
    && stalled.json.item === 'A' && stalled.json.idle_ms > 0);

  write(loopPath(repo), `${loopLine(OLD, 'st1', 'ITEM_SATISFIED', 'item=A | result=already integrated')}\n`);
  const satisfiedStall = runNoRepo(['--dir', execution, '--timeout-min', '1', '--poll-sec', '1', '--max-lifetime-sec', '5'], STALL);
  check('D10. stall after ITEM_SATISFIED fires the wake-up',
    satisfiedStall.code === 2 && satisfiedStall.json.reason === 'batch_stall'
    && satisfiedStall.json.item === 'A' && satisfiedStall.json.idle_ms > 0);

  writeBatch(repo, { id: 'st1', status: 'PAUSED', pausedFrom: 'RUNNING', items: [item('A')] });
  const paused = runNoRepo(['--dir', execution, '--timeout-min', '1', '--poll-sec', '1'], STALL);
  check('D11. stall on a PAUSED batch is batch_paused',
    paused.code === 0 && paused.json.reason === 'batch_paused');

  writeBatch(repo, { id: 'st1', status: 'COMPLETED', items: [item('A', { status: 'DONE' })] });
  const terminal = runNoRepo(['--dir', execution, '--timeout-min', '1', '--poll-sec', '1'], STALL);
  check('D11. stall on a TERMINAL batch is batch_terminal',
    terminal.code === 0 && terminal.json.reason === 'batch_terminal');

  writeBatch(repo, { id: 'st1', items: [item('A')] });
  write(loopPath(repo), `${loopLine(OLD, 'st1', 'ITEM_STARTED', 'item=A | plan=p1')}\n`);
  const inFlight = runNoRepo(['--dir', execution, '--timeout-min', '1', '--poll-sec', '1', '--max-lifetime-sec', '2'], STALL);
  check('D11. stall with an in-flight item does not fire',
    inFlight.code === 0 && inFlight.json.reason === 'max_lifetime');

  write(loopPath(repo), `${loopLine(OLD, 'st1', 'ITEM_COMPLETED', 'item=X | result=ok')}\n`);
  const note = runNoRepo(['stop-file', '--exec-dir', execution, '--op', 'create', '--file', 'stall.stop'], NOTE);
  check('D11. note stop-file creates stall.stop',
    ok(note) && fs.existsSync(path.join(execution, 'stall.stop')));
  const stopped = runNoRepo(['--dir', execution, '--timeout-min', '1', '--poll-sec', '1'], STALL);
  check('D11. stall consumes stall.stop and exits 0 stopped',
    stopped.code === 0 && stopped.json.reason === 'stopped'
    && !fs.existsSync(path.join(execution, 'stall.stop')));

  const unknown = runNoRepo(['--dir', execution, '--wat', '1'], STALL);
  check('D12. stall unknown flag is 3 stall_error', unknown.code === 3 && unknown.json.reason === 'stall_error');
  const missingDir = runNoRepo([], STALL);
  check('D12. stall without --dir is 3 stall_error', missingDir.code === 3 && missingDir.json.reason === 'stall_error');
  const badPoll = runNoRepo(['--dir', execution, '--poll-sec', '0'], STALL);
  check('D12. stall bad poll value is 3 stall_error', badPoll.code === 3 && badPoll.json.reason === 'stall_error');
  const badStop = runNoRepo(['stop-file', '--exec-dir', execution, '--op', 'create', '--file', 'other.stop'], NOTE);
  check('D13. note stop-file rejects a file outside the allowlist', badStop.code === 2 && badStop.json.reason === 'bad_file');
});

// ===============================================================================
// E1-E10: tooling freeze and preflight
// ===============================================================================

tmpFixture('dev-loop-batch-smoke-freeze-', (root) => {
  const skill = copySkill(root, 'skill-e1');
  const repo = makeRepo(root, 'freeze-repo');
  queueFile(repo, 'queue.yaml', '- id: A\n  title: Alpha\n  statement: do alpha\n');
  const entry = path.join(skill, 'scripts', 'dev-loop-batch.mjs');
  const snapshot = run(repo, ['snapshot', '--source', 'queue.yaml', '--batch-id', 'f1'], entry);
  const text = read(batchPath(repo));
  const freeze = readToolingFreeze(text);
  check('E1. snapshot on a copied skill writes a complete manifest',
    ok(snapshot) && freeze !== null && TS_CANONICAL_RE.test(freeze.frozen_at)
    && freeze.files.length === skillCount(skill)
    && freeze.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256)));
  check('E1. the manifest root is the copied skill, not the repository',
    freeze.root.endsWith('/skill-e1'));

  const missingCore = copySkill(root, 'skill-e2');
  fs.rmSync(path.join(missingCore, 'scripts', 'utc-now.mjs'));
  const missingEntry = path.join(missingCore, 'scripts', 'dev-loop-batch.mjs');
  const repoE2 = makeRepo(root, 'freeze-e2');
  write(path.join(repoE2, 'queue.yaml'), '- id: A\n  title: A\n  statement: a\n');
  const missing = run(repoE2, ['snapshot', '--source', 'queue.yaml'], missingEntry);
  check('E2. a missing mandatory core is 2 tooling_missing',
    missing.code === 2 && missing.json.reason === 'tooling_missing'
    && missing.json.missing.includes('scripts/utc-now.mjs'));

  const goodSkill = copySkill(root, 'skill-e3');
  const goodEntry = path.join(goodSkill, 'scripts', 'dev-loop-batch.mjs');
  const repoE3 = makeRepo(root, 'freeze-e3');
  write(path.join(repoE3, 'queue.yaml'), '- id: A\n  title: A\n  statement: a\n');
  run(repoE3, ['snapshot', '--source', 'queue.yaml', '--batch-id', 'e3'], goodEntry);
  run(repoE3, ['batch-apply', '--batch', 'e3', '--op', 'start'], goodEntry);
  const pass = run(repoE3, ['item-apply', '--batch', 'e3', '--item', 'A', '--op', 'start', '--plan', 'e3a'], goodEntry);
  check('E3. preflight passes on an unchanged skill and ITEM_STARTED is written',
    ok(pass) && read(loopPath(repoE3)).includes('ITEM_STARTED | item=A | plan=e3a'));

  const driftSkill = copySkill(root, 'skill-e4');
  const driftEntry = path.join(driftSkill, 'scripts', 'dev-loop-batch.mjs');
  const repoE4 = makeRepo(root, 'freeze-e4');
  write(path.join(repoE4, 'queue.yaml'), '- id: A\n  title: A\n  statement: a\n');
  run(repoE4, ['snapshot', '--source', 'queue.yaml', '--batch-id', 'e4'], driftEntry);
  run(repoE4, ['batch-apply', '--batch', 'e4', '--op', 'start'], driftEntry);
  fs.appendFileSync(path.join(driftSkill, 'references', 'batch-schema.md'), '\ndrift\n');
  const changed = run(repoE4, ['item-apply', '--batch', 'e4', '--item', 'A', '--op', 'start', '--plan', 'e4a'], driftEntry);
  check('E4. preflight detects a changed doc with path and hashes',
    changed.code === 2 && changed.json.reason === 'tooling_changed'
    && changed.json.discrepancies.some((entry) => entry.kind === 'changed'
      && entry.path === 'references/batch-schema.md' && entry.expected !== entry.actual));

  const goneSkill = copySkill(root, 'skill-e5');
  const goneEntry = path.join(goneSkill, 'scripts', 'dev-loop-batch.mjs');
  const repoE5 = makeRepo(root, 'freeze-e5');
  write(path.join(repoE5, 'queue.yaml'), '- id: A\n  title: A\n  statement: a\n');
  run(repoE5, ['snapshot', '--source', 'queue.yaml', '--batch-id', 'e5'], goneEntry);
  run(repoE5, ['batch-apply', '--batch', 'e5', '--op', 'start'], goneEntry);
  fs.rmSync(path.join(goneSkill, 'references', 'batch-schema.md'));
  const gone = run(repoE5, ['item-apply', '--batch', 'e5', '--item', 'A', '--op', 'start', '--plan', 'e5a'], goneEntry);
  check('E5. preflight detects a missing manifest file',
    gone.code === 2 && gone.json.reason === 'tooling_changed'
    && gone.json.discrepancies.some((entry) => entry.kind === 'missing'));

  const addedSkill = copySkill(root, 'skill-e6');
  const addedEntry = path.join(addedSkill, 'scripts', 'dev-loop-batch.mjs');
  const repoE6 = makeRepo(root, 'freeze-e6');
  write(path.join(repoE6, 'queue.yaml'), '- id: A\n  title: A\n  statement: a\n');
  run(repoE6, ['snapshot', '--source', 'queue.yaml', '--batch-id', 'e6'], addedEntry);
  run(repoE6, ['batch-apply', '--batch', 'e6', '--op', 'start'], addedEntry);
  write(path.join(addedSkill, 'references', 'extra.md'), 'extra\n');
  const added = run(repoE6, ['item-apply', '--batch', 'e6', '--item', 'A', '--op', 'start', '--plan', 'e6a'], addedEntry);
  check('E6. preflight detects an added file',
    added.code === 2 && added.json.reason === 'tooling_changed'
    && added.json.discrepancies.some((entry) => entry.kind === 'added'));

  const rootA = copySkill(root, 'skill-e7a');
  const rootB = copySkill(root, 'skill-e7b');
  const entryA = path.join(rootA, 'scripts', 'dev-loop-batch.mjs');
  const entryB = path.join(rootB, 'scripts', 'dev-loop-batch.mjs');
  const repoE7 = makeRepo(root, 'freeze-e7');
  write(path.join(repoE7, 'queue.yaml'), '- id: A\n  title: A\n  statement: a\n');
  run(repoE7, ['snapshot', '--source', 'queue.yaml', '--batch-id', 'e7'], entryA);
  run(repoE7, ['batch-apply', '--batch', 'e7', '--op', 'start'], entryA);
  const rootMismatch = run(repoE7, ['item-apply', '--batch', 'e7', '--item', 'A', '--op', 'start', '--plan', 'e7a'], entryB);
  check('E7. preflight detects a different skill root',
    rootMismatch.code === 2 && rootMismatch.json.reason === 'tooling_changed'
    && rootMismatch.json.discrepancies.some((entry) => entry.kind === 'root'));

  const refreezeSkill = copySkill(root, 'skill-e8');
  const refreezeEntry = path.join(refreezeSkill, 'scripts', 'dev-loop-batch.mjs');
  const repoE8 = makeRepo(root, 'freeze-e8');
  write(path.join(repoE8, 'queue.yaml'), '- id: A\n  title: A\n  statement: a\n');
  run(repoE8, ['snapshot', '--source', 'queue.yaml', '--batch-id', 'e8'], refreezeEntry);
  run(repoE8, ['batch-apply', '--batch', 'e8', '--op', 'start'], refreezeEntry);
  fs.appendFileSync(path.join(refreezeSkill, 'references', 'batch-schema.md'), '\ndrift\n');
  run(repoE8, ['item-apply', '--batch', 'e8', '--item', 'A', '--op', 'start', '--plan', 'e8a'], refreezeEntry);
  const refreeze = run(repoE8, ['batch-apply', '--batch', 'e8', '--op', 'refreeze-tools', '--reason', 'docs drift'], refreezeEntry);
  const refreezeText = read(loopPath(repoE8));
  check('E8. refreeze-tools writes BATCH_REFROZEN, returns RUNNING and unblocks the item',
    ok(refreeze) && refreeze.json.status === 'RUNNING'
    && refreezeText.includes('BATCH_REFROZEN | reason=docs drift | changes=1')
    && loadBatch(repoE8).status === 'RUNNING');
  const afterRefreeze = run(repoE8, ['item-apply', '--batch', 'e8', '--item', 'A', '--op', 'start', '--plan', 'e8a'], refreezeEntry);
  check('E8. the item starts after the explicit refreeze', ok(afterRefreeze));

  const legacyRepo = makeRepo(root, 'legacy-freeze');
  writeBatch(legacyRepo, { id: 'e9', status: 'READY', items: [item('A')] });
  run(legacyRepo, ['batch-apply', '--batch', 'e9', '--op', 'start']);
  const legacy = run(legacyRepo, ['item-apply', '--batch', 'e9', '--item', 'A', '--op', 'start', '--plan', 'e9a']);
  check('E9. a legacy snapshot without freeze skips preflight',
    ok(legacy) && legacy.json.tooling_frozen === false);

  const argsRepo = makeRepo(root, 'freeze-args');
  writeBatch(argsRepo, { id: 'e10', items: [item('A')] });
  const noReason = run(argsRepo, ['batch-apply', '--batch', 'e10', '--op', 'refreeze-tools']);
  check('E10. refreeze-tools without --reason is 2 missing_argument',
    noReason.code === 2 && noReason.json.reason === 'missing_argument');
  const unknownOp = run(argsRepo, ['batch-apply', '--batch', 'e10', '--op', 'refreeze']);
  check('E10. an unknown refreeze op is 2 bad_op', unknownOp.code === 2 && unknownOp.json.reason === 'bad_op');
});

// ===============================================================================
// F2-F5: sync/byte edges and the batch-scoped requires rule
// ===============================================================================

tmpFixture('dev-loop-batch-smoke-edges-', (root) => {
  const legacyPlan = makeRepo(root, 'legacy-plan');
  writeBacklog(legacyPlan, '- id: A\n  title: A\n  statement: a\n  status: queued\n  requires: []\n');
  run(legacyPlan, ['snapshot', '--batch-id', 'lp1']);
  run(legacyPlan, ['batch-apply', '--batch', 'lp1', '--op', 'start']);
  const legacyStart = run(legacyPlan, ['item-apply', '--batch', 'lp1', '--item', 'A', '--op', 'start', '--plan', 'lp-a']);
  check('F2. a legacy backlog without plan_id gets the field inserted on start',
    ok(legacyStart) && legacyStart.json.sync.applied === 1
    && legacyStart.json.sync.missing.length === 0
    && read(backlogPath(legacyPlan)).includes('  plan_id: lp-a'));

  const bomRepo = makeRepo(root, 'bom');
  const bomBody = '- id: A\n  title: A\n  statement: a\n  status: queued\n  plan_id: ~\n';
  writeBacklog(bomRepo, `\uFEFF${bomBody}`);
  run(bomRepo, ['snapshot', '--batch-id', 'bom1']);
  run(bomRepo, ['batch-apply', '--batch', 'bom1', '--op', 'start']);
  const bomStart = run(bomRepo, ['item-apply', '--batch', 'bom1', '--item', 'A', '--op', 'start', '--plan', 'bom-a']);
  const bomAfter = read(backlogPath(bomRepo));
  check('F3. a BOM backlog keeps its BOM and the body bytes after sync',
    ok(bomStart) && bomAfter.startsWith('\uFEFF')
    && bomAfter === `\uFEFF- id: A\n  title: A\n  statement: a\n  status: running\n  plan_id: bom-a\n`);

  const mixedRepo = makeRepo(root, 'mixed-eol');
  const mixedBatch = [
    'version: 1\r\nbatch_id: mx1\r\nstatus: RUNNING\npaused_from: null\n',
    'source: builtin-backlog\nintegration_strategy: squash\non_item_failure: continue\n',
    'updated: 2020-01-01T00:00:00Z\nitems:\n  - id: A\n    title: A\n',
    '    statement: a\n    status: PENDING\n    requires: []\n    plan_id: null\n    result: null\n',
  ].join('');
  write(batchPath(mixedRepo), mixedBatch);
  write(loopPath(mixedRepo), `${loopLine(OLD, 'mx1', 'BATCH_STARTED', 'items=1 | strategy=squash | on_item_failure=continue')}\n`);
  const mixedRefreeze = run(mixedRepo, ['batch-apply', '--batch', 'mx1', '--op', 'refreeze-tools', '--reason', 'mixed']);
  const mixedAfter = read(batchPath(mixedRepo));
  check('F4. refreeze preserves the EOL of every untouched mixed-EOL line',
    ok(mixedRefreeze)
    && mixedAfter.startsWith('version: 1\r\nbatch_id: mx1\r\nstatus: RUNNING\n')
    && mixedAfter.includes('source: builtin-backlog\n')
    && mixedAfter.includes('integration_strategy: squash\n')
    && mixedAfter.includes('tooling:'));

  const scopedRepo = makeRepo(root, 'batch-scope');
  writeBacklog(scopedRepo, [
    '- id: CH-100', '  title: Done outside the queue', '  statement: old', '  status: done',
    '- id: CH-101', '  title: Queued', '  statement: new', '  status: queued', '  requires: [CH-100]',
    '',
  ].join('\n'));
  const scoped = run(scopedRepo, ['queue-resolve']);
  check('F5. requires are batch-scoped: a done entry outside the queue is missing_requires',
    scoped.code === 4 && scoped.json.reason === 'queue_invalid'
    && scoped.json.issues.some((issue) => issue.item === 'CH-101'
      && issue.reason === 'missing_requires' && issue.detail.includes('CH-100')));
});

// ===============================================================================
// F1: command docs use the batch CLI, not manual batch mutations
// ===============================================================================

const docText = (relative) => fs.readFileSync(path.join(SKILL, relative), 'utf8');
const pauseDoc = docText('commands/pause.md');
const resumeDoc = docText('commands/resume.md');
const cancelDoc = docText('commands/cancel.md');
const orchestratorDoc = docText('roles/orchestrator.md');
const stateDoc = docText('references/state-schema.md');

check('F1. pause prescribes batch-apply pause and the stall.stop marker',
  pauseDoc.includes('batch-apply --batch <batch-id> --op pause')
  && pauseDoc.includes('--file stall.stop')
  && !pauseDoc.includes('batch.yaml` status PAUSED'));
check('F1. resume prescribes batch-apply resume/--requeue and stall.stop cleanup',
  resumeDoc.includes('batch-apply --batch <batch-id> --op resume')
  && resumeDoc.includes('--requeue <item-id>')
  && resumeDoc.includes('--file stall.stop')
  && !resumeDoc.includes('failed item re-runs (status PENDING again)'));
check('F1. cancel prescribes batch-apply cancel and archive',
  cancelDoc.includes('batch-apply --batch <batch-id> --op cancel')
  && cancelDoc.includes('archive --batch <batch-id>')
  && !cancelDoc.includes('`batch.yaml` status CANCELLED'));
check('F1. orchestrator batch paragraphs name the commands',
  orchestratorDoc.includes('queue-resolve')
  && orchestratorDoc.includes('item-select')
  && orchestratorDoc.includes('archive --batch')
  && !orchestratorDoc.includes('queue snapshot into `.execution/batch.yaml`'));
check('F1. state-schema layout and ownership include stall.stop',
  stateDoc.includes('stall.stop                   # Orchestrator: batch stall marker')
  && stateDoc.includes('`batch-history/`, `stall.stop`'));
const batchSchemaDoc = docText('references/batch-schema.md');
check('F5-doc. batch-schema records the batch-scoped requires rule',
  batchSchemaDoc.includes('batch-scoped')
  && batchSchemaDoc.includes('backlog-wide done prerequisites'));
const batchLoopDoc = docText('workflows/batch-loop.md');
check('F1. batch-loop describes command-driven batch state transitions',
  batchLoopDoc.includes('--op complete')
  && !batchLoopDoc.includes('`batch.yaml` status BLOCKED'));

finish();
