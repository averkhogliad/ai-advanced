#!/usr/bin/env node
/**
 * dev-loop batch ledger CLI (contract: docs/plans/dev-loop-scripts-stage-7.md,
 * sections 2-5 and 12-13; canonical behavior: references/batch-schema.md
 * sections 1-9, references/state-schema.md sections 3a and 8a,
 * references/agent-contracts.md section 12).
 *
 * Commands: queue-resolve, snapshot, item-select, item-apply, batch-apply,
 * systemic-scan, archive, continue-check.
 *
 * Every managed path is derived from --repo. The only path argument is
 * --source (user input, read-only). Journal mutations are spawned through
 * `dev-loop-wal.mjs append --journal loop-log`; batch.yaml and backlog.yaml are
 * written through state-io editDoc + tmp/rename. The batch layer never reads or
 * writes a cycle's state.yaml and never creates a cycle structure.
 *
 * Exit codes and stdout (one JSON line in every case):
 *   0 — done: {"ok":true,"command":"...",...}
 *   2 — refused: a guard/precondition stopped the operation; nothing changed
 *   3 — failed: a started operation broke
 *   4 — malformed input or a file outside its format
 *
 * Node stdlib only; imports are node:* and the local library layer.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ScriptError, KINDS, exitCodeOf } from './lib/errors.mjs';
import { KIND, parseDoc, readData, editDoc, isFullGitHash } from './lib/state-io.mjs';
import { TS_CANONICAL_RE } from './lib/journal.mjs';
import {
  BatchError, assertBatchId, assertBatchIdAvailable, assertItemId, assertPlanId,
  appendLoopEvent, applySyncPlan, archiveBatch, buildDetail, buildSyncPlan,
  computeManifest, continuationFor, executionDir, excerpt, lastBatchBlockDetail,
  listActiveBatchCandidates, loadLoopLog, nextBatchId, nextExecutable,
  preflightTooling, readBatch, readConfig, readText, replayBatch, resolveQueue,
  scanSystemic, singleLine, skillRoot, sourceString, writeBatch, writeToolingFreeze,
} from './lib/batch-io.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const UTC_NOW = path.join(SCRIPT_DIR, 'utc-now.mjs');

const USAGE = 'usage: node dev-loop-batch.mjs '
  + '<queue-resolve|snapshot|item-select|item-apply|batch-apply|systemic-scan|archive|continue-check> '
  + '[--repo <path>] [--source <path|openspec>] [--format queue|selection] [--batch-id <id>] '
  + '[--batch <id>] [--item <id>] [--op <op>] [--plan <plan-id>] [--result <text>] '
  + '[--kind item-scoped|systemic] [--reason <text>] [--commit <sha>] [--requeue <item-id>]... [--dry-run]';

const FLAGS = {
  'queue-resolve': {
    '--repo': 'repo', '--source': 'source', '--format': 'format',
  },
  snapshot: {
    '--repo': 'repo', '--source': 'source', '--format': 'format', '--batch-id': 'batchId',
  },
  'item-select': { '--repo': 'repo', '--batch': 'batch' },
  'item-apply': {
    '--repo': 'repo', '--batch': 'batch', '--item': 'item', '--op': 'op',
    '--plan': 'plan', '--result': 'result', '--kind': 'kind', '--commit': 'commit',
  },
  'batch-apply': {
    '--repo': 'repo', '--batch': 'batch', '--op': 'op', '--reason': 'reason',
    '--requeue': 'requeue',
  },
  'systemic-scan': { '--repo': 'repo', '--plan': 'plan' },
  archive: { '--repo': 'repo', '--batch': 'batch' },
  'continue-check': { '--repo': 'repo', '--batch-id': 'batchId' },
};

const NEEDS = {
  'queue-resolve': [],
  snapshot: [],
  'item-select': ['batch'],
  'item-apply': ['batch', 'item', 'op'],
  'batch-apply': ['batch', 'op'],
  'systemic-scan': ['plan'],
  archive: ['batch'],
  'continue-check': [],
};

const ITEM_OPS = new Set(['start', 'done', 'satisfied', 'blocked']);
const BATCH_OPS = new Set(['start', 'pause', 'resume', 'block', 'complete', 'cancel', 'refreeze-tools']);
const BLOCK_KINDS = new Set(['item-scoped', 'systemic']);

function refused(reason, detail, extra) {
  throw new BatchError(KINDS.REFUSED, reason, detail, extra);
}

function failed(reason, detail, extra) {
  throw new BatchError(KINDS.FAILURE, reason, detail, extra);
}

function malformed(reason, detail, extra) {
  throw new BatchError(KINDS.MALFORMED, reason, detail, extra);
}

function parseArgs(argv) {
  const command = argv[0];
  if (typeof command !== 'string' || !FLAGS[command]) refused('unknown_command', USAGE);
  const spec = FLAGS[command];
  const a = {
    command, repo: process.cwd(), dryRun: false, requeue: [], order: [],
  };
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--dry-run') {
      a.dryRun = true;
      continue;
    }
    if (token.startsWith('--') && token.includes('=')) {
      const index = token.indexOf('=');
      const flag = token.slice(0, index);
      const name = spec[flag];
      if (!name) {
        refused('unknown_argument', `${flag} is not an accepted argument; managed files are never passed as paths`);
      }
      const value = token.slice(index + 1);
      if (name === 'requeue') a.requeue.push(value);
      else a[name] = value;
      continue;
    }
    const name = spec[token];
    if (!name) {
      refused('unknown_argument', `${token} is not an accepted argument; managed files are never passed as paths`);
    }
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) {
      refused('missing_argument', `missing value for ${token}`);
    }
    if (name === 'requeue') a.requeue.push(value);
    else a[name] = value;
  }
  for (const field of NEEDS[command]) {
    if (a[field] === undefined) refused('missing_argument', `${command} requires --${field}`);
  }
  return a;
}

function resolveRepo(repoArg) {
  let res;
  try {
    res = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: repoArg, encoding: 'utf8' });
  } catch (err) {
    refused('not_a_repo', `not a git repository: ${repoArg} (${err.message})`);
  }
  if (res.error || res.status !== 0) refused('not_a_repo', `not a git repository: ${repoArg}`);
  try {
    return fs.realpathSync.native(res.stdout.trim());
  } catch (err) {
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
}

function utcNow() {
  let res;
  try {
    res = spawnSync(process.execPath, [UTC_NOW], { encoding: 'utf8' });
  } catch (err) {
    failed('ts_unavailable', `utc-now could not be spawned: ${err.message}`);
  }
  if (res.error || res.status !== 0) {
    failed('ts_unavailable', `utc-now failed: ${(res.stderr || '').trim() || 'no output'}`);
  }
  const lines = String(res.stdout || '').split(/\r?\n/).filter((line) => line !== '');
  if (lines.length !== 1 || !TS_CANONICAL_RE.test(lines[0])) {
    failed('ts_bad_output', `utc-now must print exactly one canonical stamp; got ${JSON.stringify(res.stdout)}`);
  }
  return lines[0];
}

function loadActiveBatch(repo, batchId) {
  assertItemId(batchId, 'batch-id');
  const batch = readBatch(repo);
  if (batch.data.batch_id !== batchId) {
    refused('no_active_batch', `the active batch is ${batch.data.batch_id}, not ${batchId}`);
  }
  return batch;
}

function requireConsistentReplay(repo, batch) {
  const loop = loadLoopLog(repo);
  if (loop.report.damaged.length > 0) {
    malformed('bad_journal', `loop-log.md is damaged: ${excerpt(JSON.stringify(loop.report.damaged))}`);
  }
  const replay = replayBatch(batch.data, loop.entries);
  if (!replay.consistent) {
    refused('batch_divergent', 'batch.yaml does not match the loop-log events', {
      differences: replay.differences,
      unchecked: replay.unchecked,
    });
  }
  return { loop, replay };
}

function divergenceOf(syncPlan, id) {
  if (!syncPlan || syncPlan.target === null) return null;
  const change = syncPlan.changes.find((entry) => entry.id === id);
  return change ? change.divergence : null;
}

function syncSuffix(divergence) {
  if (divergence === 'stale') return ' | sync=stale';
  if (divergence === 'missing') return ' | sync=missing';
  return '';
}

function resultWithDivergence(result, divergence) {
  if (divergence === 'stale') return `${result} | backlog-divergence`;
  if (divergence === 'missing') return 'backlog-missing';
  return result;
}

function countsOf(items) {
  const counts = {
    pending: 0, running: 0, done: 0, satisfied: 0, blocked: 0,
  };
  for (const item of items) {
    if (item.status === 'PENDING') counts.pending++;
    else if (item.status === 'RUNNING') counts.running++;
    else if (item.status === 'DONE') counts.done++;
    else if (item.status === 'SATISFIED') counts.satisfied++;
    else if (item.status === 'BLOCKED') counts.blocked++;
  }
  return counts;
}

// --- queue-resolve -------------------------------------------------------------

function cmdQueueResolve(a, repo) {
  const resolved = resolveQueue({ repo, source: a.source, format: a.format });
  if (resolved.issues.length > 0) {
    malformed('queue_invalid', `${resolved.issues.length} queue issue(s)`, {
      source: resolved.source,
      provider: resolved.provider,
      queue: resolved.queue,
      issues: resolved.issues,
    });
  }
  return {
    command: 'queue-resolve',
    source: resolved.source,
    provider: resolved.provider,
    queue: resolved.queue,
    issues: [],
  };
}

// --- snapshot ------------------------------------------------------------------

function cmdSnapshot(a, repo) {
  if (fs.existsSync(path.join(executionDir(repo), 'batch.yaml'))) {
    refused('batch_exists', 'an active batch.yaml already exists');
  }
  const config = readConfig(repo);
  if (config.integration_strategy === 'noop') {
    refused('strategy_noop', 'integration.strategy noop is rejected: a batch needs sequential integration');
  }
  const resolved = resolveQueue({ repo, source: a.source, format: a.format });
  if (resolved.issues.length > 0) {
    malformed('queue_invalid', `${resolved.issues.length} queue issue(s)`, {
      source: resolved.source,
      provider: resolved.provider,
      queue: resolved.queue,
      issues: resolved.issues,
    });
  }

  // The core check must precede the timestamp read: a skill without utc-now.mjs
  // is reported as tooling_missing, not as a timestamp failure (fixture E2).
  const freeze = computeManifest(skillRoot(), '');
  const ts = utcNow();
  freeze.frozen_at = ts;

  let batchId;
  if (a.batchId !== undefined) {
    assertBatchId(a.batchId);
    assertBatchIdAvailable(repo, a.batchId);
    batchId = a.batchId;
  } else {
    batchId = nextBatchId(repo, ts);
  }

  const edits = [
    { op: 'set', path: 'batch_id', value: batchId },
    { op: 'set', path: 'status', value: 'READY' },
    { op: 'set', path: 'source', value: sourceString(resolved.source) },
    { op: 'set', path: 'integration_strategy', value: config.integration_strategy },
    { op: 'set', path: 'on_item_failure', value: config.on_item_failure },
    { op: 'set', path: 'updated', value: ts },
  ];
  for (const entry of resolved.queue) {
    edits.push({
      op: 'append',
      path: 'items',
      item: {
        id: entry.id,
        title: entry.title,
        statement: entry.statement,
        status: 'PENDING',
        requires: entry.requires,
        plan_id: null,
        result: null,
      },
    });
  }
  const built = editDoc(parseDoc('', KIND.BATCH), edits, { canonical: true });
  const text = writeToolingFreeze(built.text, freeze);

  if (a.dryRun) {
    return {
      command: 'snapshot',
      batch_id: batchId,
      items: resolved.queue.length,
      strategy: config.integration_strategy,
      on_item_failure: config.on_item_failure,
      status: 'READY',
      source: resolved.source,
      config_source: config.source,
      defaults_used: config.defaults_used,
      tooling: { frozen: true, files: freeze.files.length },
      dry_run: true,
      would: `create batch.yaml (${resolved.queue.length} item(s))`,
    };
  }

  writeBatch(repo, text);
  const written = readText(path.join(executionDir(repo), 'batch.yaml'));
  if (written !== text) failed('batch_write_failed', 'the written batch.yaml differs from the computed text');
  try {
    readData(KIND.BATCH, written);
  } catch (err) {
    failed('batch_write_failed', `batch.yaml does not parse after the write: ${err.message}`);
  }
  return {
    command: 'snapshot',
    batch_id: batchId,
    items: resolved.queue.length,
    strategy: config.integration_strategy,
    on_item_failure: config.on_item_failure,
    status: 'READY',
    source: resolved.source,
    config_source: config.source,
    defaults_used: config.defaults_used,
    tooling: { frozen: true, files: freeze.files.length },
  };
}

// --- item-select ---------------------------------------------------------------

function cmdItemSelect(a, repo) {
  const batch = loadActiveBatch(repo, a.batch);
  const loop = loadLoopLog(repo);
  const replay = replayBatch(batch.data, loop.entries);
  const next = nextExecutable(batch.data.items);
  const byId = new Map(batch.data.items.map((item) => [item.id, item]));
  const blockedDependencies = [];
  for (const item of batch.data.items) {
    if (item.status !== 'PENDING') continue;
    for (const req of item.requires ?? []) {
      if (byId.get(req) && byId.get(req).status === 'BLOCKED') {
        blockedDependencies.push({ item: item.id, dependency: req });
      }
    }
  }
  return {
    command: 'item-select',
    batch: a.batch,
    item: next === null ? null : {
      id: next.id, status: next.status, requires: next.requires, plan_id: next.plan_id,
    },
    counts: countsOf(batch.data.items),
    blocked_dependencies: blockedDependencies,
    replay: {
      consistent: replay.consistent,
      differences: replay.differences,
      unchecked: replay.unchecked,
      damaged: loop.report.damaged,
    },
  };
}

// --- item-apply ----------------------------------------------------------------

function cascadeOf(items, blockedId) {
  const blocked = new Set([blockedId]);
  const cascade = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of items) {
      if (item.status !== 'PENDING' || blocked.has(item.id)) continue;
      const dependency = (item.requires ?? []).find((req) => blocked.has(req));
      if (dependency !== undefined) {
        blocked.add(item.id);
        cascade.push({ id: item.id, dependency });
        changed = true;
      }
    }
  }
  return cascade;
}

function cmdItemApply(a, repo) {
  if (!ITEM_OPS.has(a.op)) refused('bad_op', '--op must be start|done|satisfied|blocked');
  assertItemId(a.item, 'item-id');
  if (a.op === 'start' && a.plan === undefined) refused('missing_argument', 'item-apply --op start requires --plan');
  if (a.op === 'start') assertPlanId(a.plan);
  if (a.op !== 'start' && (a.result === undefined || a.result.trim() === '')) {
    refused('missing_argument', `item-apply --op ${a.op} requires --result`);
  }
  if (a.result !== undefined) singleLine(a.result, '--result');
  if (a.op === 'blocked') {
    if (a.kind === undefined) refused('missing_argument', 'item-apply --op blocked requires --kind');
    if (!BLOCK_KINDS.has(a.kind)) refused('bad_kind', '--kind must be item-scoped or systemic');
  }
  if (a.op === 'satisfied') {
    if (a.commit === undefined) refused('missing_argument', 'item-apply --op satisfied requires --commit');
    if (!isFullGitHash(a.commit)) refused('bad_commit', '--commit must be a full 40-hex git hash');
  }

  const batch = loadActiveBatch(repo, a.batch);
  const item = batch.data.items.find((entry) => entry.id === a.item);
  if (!item) refused('no_item', `item ${a.item} is not in batch ${a.batch}`);

  requireConsistentReplay(repo, batch);

  if (a.op === 'start') {
    if (batch.data.status !== 'RUNNING') {
      refused('guard_fails', `item-apply start requires batch RUNNING, current ${batch.data.status}`);
    }
    if (item.status !== 'PENDING') {
      refused('bad_state', `item ${a.item} is ${item.status}; start requires PENDING`);
    }
    const byId = new Map(batch.data.items.map((entry) => [entry.id, entry]));
    const missing = (item.requires ?? []).filter((req) => !byId.get(req)
      || !['DONE', 'SATISFIED'].includes(byId.get(req).status));
    if (missing.length > 0) {
      refused('guard_fails', `item ${a.item} requires DONE|SATISFIED: ${missing.join(', ')}`);
    }
    const preflight = preflightTooling(batch.freeze, skillRoot());
    if (!preflight.ok) {
      refused('tooling_changed', 'the skill changed after tooling.freeze', {
        discrepancies: preflight.discrepancies,
        tooling_frozen: true,
      });
    }
    const toolingFrozen = preflight.frozen;
    const syncPlan = buildSyncPlan({
      repo,
      batch: batch.data,
      changes: [{ id: a.item, status: 'running', plan_id: a.plan }],
    });
    const divergence = divergenceOf(syncPlan, a.item);
    const events = [{
      event: 'ITEM_STARTED',
      detail: buildDetail([['item', a.item], ['plan', a.plan]]) + syncSuffix(divergence),
    }];
    const edits = [
      { op: 'set', path: `items[id=${a.item}].status`, value: 'RUNNING' },
      { op: 'set', path: `items[id=${a.item}].plan_id`, value: a.plan },
    ];
    return applyItemMutation({
      a, repo, batch, events, edits, syncPlan, toolingFrozen, op: a.op,
    });
  }

  if (a.op === 'done') {
    if (item.status !== 'RUNNING') {
      refused('bad_state', `item ${a.item} is ${item.status}; done requires RUNNING`);
    }
    if (batch.data.status !== 'RUNNING' && batch.data.status !== 'PAUSED') {
      refused('guard_fails', `item-apply done requires batch RUNNING|PAUSED, current ${batch.data.status}`);
    }
    const syncPlan = buildSyncPlan({
      repo, batch: batch.data, changes: [{ id: a.item, status: 'done' }],
    });
    const divergence = divergenceOf(syncPlan, a.item);
    const result = resultWithDivergence(a.result, divergence);
    const events = [{
      event: 'ITEM_COMPLETED',
      detail: buildDetail([['item', a.item], ['result', result]]) + syncSuffix(divergence),
    }];
    const edits = [
      { op: 'set', path: `items[id=${a.item}].status`, value: 'DONE' },
      { op: 'set', path: `items[id=${a.item}].result`, value: result },
    ];
    return applyItemMutation({
      a, repo, batch, events, edits, syncPlan, toolingFrozen: batch.freeze !== null, op: a.op,
    });
  }

  // satisfied — the change is already in the base line (batch-schema.md section 7).
  if (a.op === 'satisfied') {
    if (item.status !== 'PENDING' && item.status !== 'RUNNING') {
      refused('bad_state', `item ${a.item} is ${item.status}; satisfied requires PENDING|RUNNING`);
    }
    if (batch.data.status !== 'RUNNING') {
      refused('guard_fails', `item-apply satisfied requires batch RUNNING, current ${batch.data.status}`);
    }
    const git = spawnSync('git', ['merge-base', '--is-ancestor', a.commit, 'HEAD'], {
      cwd: repo, encoding: 'utf8',
    });
    if (git.error) {
      failed('git_error', `git merge-base could not be spawned: ${git.error.message}`);
    }
    if (git.status !== 0) {
      refused('not_in_base', `commit ${a.commit} is not reachable from HEAD: ${excerpt(git.stderr || git.stdout)}`, {
        commit: a.commit,
      });
    }
    const syncPlan = buildSyncPlan({
      repo, batch: batch.data,
      changes: [{ id: a.item, status: 'done', plan_id: item.plan_id ?? undefined }],
    });
    const divergence = divergenceOf(syncPlan, a.item);
    const result = resultWithDivergence(a.result, divergence);
    const events = [{
      event: 'ITEM_SATISFIED',
      detail: buildDetail([['item', a.item], ['result', result]]) + syncSuffix(divergence),
    }];
    const edits = [
      { op: 'set', path: `items[id=${a.item}].status`, value: 'SATISFIED' },
      { op: 'set', path: `items[id=${a.item}].result`, value: result },
    ];
    return applyItemMutation({
      a, repo, batch, events, edits, syncPlan, toolingFrozen: batch.freeze !== null, op: a.op,
    });
  }

  // blocked
  if (item.status !== 'RUNNING' && item.status !== 'PENDING') {
    refused('bad_state', `item ${a.item} is ${item.status}; blocked requires RUNNING|PENDING`);
  }
  if (batch.data.status !== 'RUNNING' && batch.data.status !== 'PAUSED') {
    refused('guard_fails', `item-apply blocked requires a running-family batch, current ${batch.data.status}`);
  }

  if (a.kind === 'systemic') {
    const events = [{
      event: 'BATCH_BLOCKED',
      detail: buildDetail([['by', 'systemic'], ['item', a.item], ['reason', a.result]]),
    }];
    const edits = [
      { op: 'set', path: 'status', value: 'BLOCKED' },
      { op: 'set-null', path: 'paused_from' },
    ];
    return applyItemMutation({
      a, repo, batch, events, edits, syncPlan: null, toolingFrozen: batch.freeze !== null, op: a.op,
    });
  }

  // Item-scoped. A plan argument enables the deterministic systemic guard.
  if (a.plan !== undefined) {
    assertPlanId(a.plan);
    let scan = null;
    try {
      scan = scanSystemic(repo, a.plan);
    } catch (err) {
      if (!(err instanceof ScriptError) || err.reason !== 'no_cycle_journal') throw err;
    }
    if (scan && scan.systemic) {
      refused('systemic_rule', `plan ${a.plan} has >= 2 SESSION_INTERRUPTED+INFRA_RETRY pairs; classify the failure as systemic`, {
        plan: a.plan, pairs: scan.pairs, runs: scan.runs,
      });
    }
  }

  const policy = batch.data.on_item_failure;
  const cascade = policy === 'continue' ? cascadeOf(batch.data.items, a.item) : [];
  const syncChanges = [
    { id: a.item, status: 'blocked' },
    ...cascade.map((entry) => ({ id: entry.id, status: 'blocked' })),
  ];
  const syncPlan = buildSyncPlan({ repo, batch: batch.data, changes: syncChanges });
  const divergence = divergenceOf(syncPlan, a.item);
  const result = resultWithDivergence(a.result, divergence);
  const events = [{
    event: 'ITEM_BLOCKED',
    detail: buildDetail([['item', a.item], ['result', result]]) + syncSuffix(divergence),
  }];
  const edits = [
    { op: 'set', path: `items[id=${a.item}].status`, value: 'BLOCKED' },
    { op: 'set', path: `items[id=${a.item}].result`, value: result },
  ];
  for (const entry of cascade) {
    const cascadeDivergence = divergenceOf(syncPlan, entry.id);
    const cascadeResult = resultWithDivergence(`dependency=${entry.dependency}`, cascadeDivergence);
    events.push({
      event: 'ITEM_BLOCKED',
      detail: buildDetail([['item', entry.id], ['dependency', entry.dependency]])
        + syncSuffix(cascadeDivergence),
    });
    edits.push({ op: 'set', path: `items[id=${entry.id}].status`, value: 'BLOCKED' });
    edits.push({ op: 'set', path: `items[id=${entry.id}].result`, value: cascadeResult });
  }
  if (policy === 'stop') {
    events.push({
      event: 'BATCH_BLOCKED',
      detail: buildDetail([['by', 'stop-policy'], ['item', a.item]]),
    });
    edits.push({ op: 'set', path: 'status', value: 'BLOCKED' });
    edits.push({ op: 'set-null', path: 'paused_from' });
  }
  return applyItemMutation({
    a, repo, batch, events, edits, syncPlan, toolingFrozen: batch.freeze !== null, op: a.op,
  });
}

function applyItemMutation({
  a, repo, batch, events, edits, syncPlan, toolingFrozen, op,
}) {
  const ts = utcNow();
  edits.push({ op: 'set', path: 'updated', value: ts });
  const built = editDoc(batch.doc, edits);
  const nextData = readData(KIND.BATCH, built.text);
  const blockDetail = events.filter((event) => event.event === 'BATCH_BLOCKED').map((event) => event.detail).pop() ?? null;
  const continuation = op === 'start'
    ? null : continuationFor(nextData, { blockDetail }).continuation;
  const syncPreview = syncPlan === null ? null : {
    target: syncPlan.target,
    changes: syncPlan.changes.map((change) => ({
      id: change.id, status: change.status, plan_id: change.plan_id, divergence: change.divergence,
    })),
  };

  if (a.dryRun) {
    return {
      command: 'item-apply',
      op,
      batch: batch.data.batch_id,
      item: a.item,
      events: events.map((event) => ({ event: event.event, detail: event.detail })),
      sync: syncPreview,
      tooling_frozen: toolingFrozen,
      continuation,
      dry_run: true,
      would: `append ${events.length} event(s) and update batch.yaml`,
    };
  }

  for (const event of events) {
    appendEvent(repo, batch.data.batch_id, event);
  }
  writeBatch(repo, built.text);
  const sync = syncPlan === null ? null : applySyncPlan(repo, syncPlan);
  const written = readData(KIND.BATCH, readText(path.join(executionDir(repo), 'batch.yaml')));
  return {
    command: 'item-apply',
    op,
    batch: batch.data.batch_id,
    item: a.item,
    status: written.items.find((entry) => entry.id === a.item)?.status ?? null,
    events: events.map((event) => ({ event: event.event, detail: event.detail })),
    sync,
    tooling_frozen: toolingFrozen,
    continuation,
  };
}

function appendEvent(repo, batchId, event) {
  // The only journal writer of this CLI: a spawn of the stage-1 WAL.
  return appendLoopEvent({
    repo, batch: batchId, event: event.event, detail: event.detail,
  });
}

// --- batch-apply ---------------------------------------------------------------

function cmdBatchApply(a, repo) {
  if (!BATCH_OPS.has(a.op)) refused('bad_op', '--op must be start|pause|resume|block|complete|cancel|refreeze-tools');
  if (a.op === 'refreeze-tools') {
    if (a.reason === undefined || a.reason.trim() === '') {
      refused('missing_argument', 'batch-apply --op refreeze-tools requires --reason');
    }
    singleLine(a.reason, '--reason');
  }
  if (a.requeue.length > 0 && a.op !== 'resume') {
    refused('unknown_argument', '--requeue is valid only with --op resume');
  }
  const batch = loadActiveBatch(repo, a.batch);
  requireConsistentReplay(repo, batch);
  const status = batch.data.status;

  if (a.op === 'refreeze-tools') {
    if (status !== 'RUNNING' && status !== 'BLOCKED') {
      refused('guard_fails', `refreeze-tools requires batch RUNNING|BLOCKED, current ${status}`);
    }
    const previous = preflightTooling(batch.freeze, skillRoot());
    const ts = utcNow();
    const freeze = computeManifest(skillRoot(), ts);
    const changes = previous.frozen ? previous.discrepancies : [];
    const paths = changes.map((entry) => entry.path ?? entry.kind).join(',') || '-';
    const events = [{
      event: 'BATCH_REFROZEN',
      detail: buildDetail([
        ['reason', a.reason], ['changes', changes.length], ['paths', paths],
      ]),
    }];
    const edits = [
      { op: 'set', path: 'status', value: 'RUNNING' },
      { op: 'set-null', path: 'paused_from' },
      { op: 'set', path: 'updated', value: ts },
    ];
    const built = editDoc(batch.doc, edits);
    const nextText = writeToolingFreeze(built.text, freeze);
    if (a.dryRun) {
      return {
        command: 'batch-apply',
        op: a.op,
        batch: a.batch,
        status: 'RUNNING',
        events: events.map((event) => ({ event: event.event, detail: event.detail })),
        tooling: { frozen: true, files: freeze.files.length, changes: changes.length },
        dry_run: true,
        would: 'rewrite tooling.freeze and the batch status',
      };
    }
    appendEvent(repo, a.batch, events[0]);
    writeBatch(repo, nextText);
    return {
      command: 'batch-apply',
      op: a.op,
      batch: a.batch,
      status: 'RUNNING',
      events: events.map((event) => ({ event: event.event, detail: event.detail })),
      tooling: { frozen: true, files: freeze.files.length, changes: changes.length },
    };
  }

  let edits = [];
  let events = [];
  let requeue = [];
  if (a.op === 'start') {
    if (status !== 'READY') refused('guard_fails', `start requires READY, current ${status}`);
    events = [{
      event: 'BATCH_STARTED',
      detail: buildDetail([
        ['items', batch.data.items.length],
        ['strategy', batch.data.integration_strategy],
        ['on_item_failure', batch.data.on_item_failure],
      ]),
    }];
    edits = [{ op: 'set', path: 'status', value: 'RUNNING' }, { op: 'set-null', path: 'paused_from' }];
  } else if (a.op === 'pause') {
    if (status !== 'RUNNING') refused('guard_fails', `pause requires RUNNING, current ${status}`);
    events = [{
      event: 'BATCH_PAUSED',
      detail: buildDetail([['paused_from', 'RUNNING']]),
    }];
    edits = [
      { op: 'set', path: 'status', value: 'PAUSED' },
      { op: 'set', path: 'paused_from', value: 'RUNNING' },
    ];
  } else if (a.op === 'resume') {
    if (status !== 'PAUSED' && status !== 'BLOCKED') {
      refused('guard_fails', `resume requires PAUSED|BLOCKED, current ${status}`);
    }
    requeue = a.requeue;
    for (const id of requeue) assertItemId(id, 'requeue item-id');
    const byId = new Map(batch.data.items.map((item) => [item.id, item]));
    for (const id of requeue) {
      const item = byId.get(id);
      if (!item) refused('no_item', `requeue item ${id} is not in batch ${a.batch}`);
      if (item.status !== 'BLOCKED') {
        refused('bad_state', `requeue item ${id} is ${item.status}; only BLOCKED is re-queued`);
      }
    }
    events = [{
      event: 'BATCH_RESUMED',
      detail: buildDetail([
        ['requeue', requeue.join(',') || '-'], ['reason', a.reason ?? '-'],
      ]),
    }];
    edits = [
      { op: 'set', path: 'status', value: 'RUNNING' },
      { op: 'set-null', path: 'paused_from' },
    ];
    for (const id of requeue) {
      edits.push({ op: 'set', path: `items[id=${id}].status`, value: 'PENDING' });
      edits.push({ op: 'set-null', path: `items[id=${id}].result` });
    }
  } else if (a.op === 'block') {
    if (status !== 'RUNNING' && status !== 'PAUSED') {
      refused('guard_fails', `block requires RUNNING|PAUSED, current ${status}`);
    }
    events = [{
      event: 'BATCH_BLOCKED',
      detail: buildDetail([['by', 'agent'], ['reason', a.reason ?? '-']]),
    }];
    edits = [{ op: 'set', path: 'status', value: 'BLOCKED' }, { op: 'set-null', path: 'paused_from' }];
  } else if (a.op === 'complete') {
    if (status !== 'RUNNING' && status !== 'PAUSED') {
      refused('guard_fails', `complete requires a running-family batch, current ${status}`);
    }
    if (!batch.data.items.every((item) =>
      item.status === 'DONE' || item.status === 'SATISFIED' || item.status === 'BLOCKED')) {
      refused('batch_not_terminal', 'complete requires every item DONE|SATISFIED|BLOCKED');
    }
    const done = batch.data.items.filter((item) => item.status === 'DONE').length;
    const blocked = batch.data.items.filter((item) => item.status === 'BLOCKED').length;
    const satisfied = batch.data.items.filter((item) => item.status === 'SATISFIED').length;
    events = [{
      event: 'BATCH_COMPLETED',
      detail: buildDetail([
        ['done', done], ['blocked', blocked], ['satisfied', satisfied > 0 ? satisfied : null],
        ['strategy', batch.data.integration_strategy],
      ]),
    }];
    edits = [{ op: 'set', path: 'status', value: 'COMPLETED' }, { op: 'set-null', path: 'paused_from' }];
  } else if (a.op === 'cancel') {
    if (status === 'CANCELLED') refused('guard_fails', 'the batch is already CANCELLED');
    events = [{
      event: 'BATCH_CANCELLED',
      detail: buildDetail([['reason', a.reason ?? '-']]),
    }];
    edits = [{ op: 'set', path: 'status', value: 'CANCELLED' }, { op: 'set-null', path: 'paused_from' }];
  }

  const ts = utcNow();
  edits.push({ op: 'set', path: 'updated', value: ts });
  const built = editDoc(batch.doc, edits);
  const nextData = readData(KIND.BATCH, built.text);
  const blockDetail = events.filter((event) => event.event === 'BATCH_BLOCKED').map((event) => event.detail).pop() ?? null;
  const continuationFull = (a.op === 'block' || a.op === 'complete')
    ? continuationFor(nextData, { blockDetail }) : null;
  const continuation = continuationFull === null ? null : continuationFull.continuation;

  if (a.dryRun) {
    return {
      command: 'batch-apply',
      op: a.op,
      batch: a.batch,
      status: nextData.status,
      events: events.map((event) => ({ event: event.event, detail: event.detail })),
      continuation,
      dry_run: true,
      would: `append ${events.length} event(s) and update batch.yaml`,
    };
  }
  for (const event of events) appendEvent(repo, a.batch, event);
  writeBatch(repo, built.text);
  return {
    command: 'batch-apply',
    op: a.op,
    batch: a.batch,
    status: nextData.status,
    events: events.map((event) => ({ event: event.event, detail: event.detail })),
    continuation,
  };
}

// --- systemic-scan -------------------------------------------------------------

function cmdSystemicScan(a, repo) {
  assertPlanId(a.plan);
  const result = scanSystemic(repo, a.plan);
  return { command: 'systemic-scan', plan: a.plan, ...result };
}

// --- archive -------------------------------------------------------------------

function cmdArchive(a, repo) {
  assertItemId(a.batch, 'batch-id');
  const result = archiveBatch(repo, a.batch, { dryRun: a.dryRun });
  return {
    command: 'archive',
    batch: a.batch,
    moved: result.moved,
    verified: result.verified,
    already_moved: result.already_moved,
    ...(a.dryRun ? { dry_run: true, would: result.would } : {}),
  };
}

// --- continue-check ------------------------------------------------------------

function cmdContinueCheck(a, repo) {
  const candidates = listActiveBatchCandidates(repo);
  let chosen = null;
  if (a.batchId !== undefined) {
    assertItemId(a.batchId, 'batch-id');
    const matches = candidates.filter((entry) => entry.data.batch_id === a.batchId);
    if (matches.length > 1) refused('batch_ambiguous', `more than one active batch carries id ${a.batchId}`);
    if (matches.length === 1) chosen = matches[0];
    else {
      const active = readBatch(repo, { allowMissing: true });
      if (active && active.data.batch_id === a.batchId) chosen = active;
      else refused('unknown_batch', `no active batch with id ${a.batchId}`);
    }
  } else if (candidates.length > 1) {
    refused('batch_ambiguous', `more than one active batch: ${candidates.map((entry) => entry.data.batch_id).join(', ')}`);
  } else if (candidates.length === 1) {
    chosen = candidates[0];
  } else {
    const active = readBatch(repo, { allowMissing: true });
    if (active) chosen = active;
    else refused('batch_missing', 'no batch.yaml and no archive candidate');
  }
  const loop = loadLoopLog(repo);
  if (loop.report.damaged.length > 0) {
    refused('bad_journal', `loop-log.md is damaged: ${excerpt(JSON.stringify(loop.report.damaged))}`);
  }
  const continuation = continuationFor(chosen.data, {
    blockDetail: lastBatchBlockDetail(loop.entries, chosen.data.batch_id),
  });
  return {
    command: 'continue-check',
    batch: chosen.data.batch_id,
    state: continuation.state,
    next_item: continuation.next_item,
    reason: continuation.reason,
    continuation: continuation.continuation,
  };
}

// --- dispatch and entry point --------------------------------------------------

export function dispatch(argv) {
  const a = parseArgs(argv);
  const repo = resolveRepo(a.repo);
  if (a.command === 'queue-resolve') return cmdQueueResolve(a, repo);
  if (a.command === 'snapshot') return cmdSnapshot(a, repo);
  if (a.command === 'item-select') return cmdItemSelect(a, repo);
  if (a.command === 'item-apply') return cmdItemApply(a, repo);
  if (a.command === 'batch-apply') return cmdBatchApply(a, repo);
  if (a.command === 'systemic-scan') return cmdSystemicScan(a, repo);
  if (a.command === 'archive') return cmdArchive(a, repo);
  return cmdContinueCheck(a, repo);
}

export function run(argv) {
  try {
    const out = dispatch(argv);
    process.stdout.write(JSON.stringify({ ok: true, ...out }) + '\n');
    return 0;
  } catch (err) {
    const scriptError = err instanceof ScriptError;
    const payload = {
      ok: false,
      reason: scriptError ? err.reason : 'error',
      detail: scriptError ? err.detail : String((err && err.message) || err),
    };
    if (err instanceof BatchError && err.extra) Object.assign(payload, err.extra);
    process.stdout.write(JSON.stringify(payload) + '\n');
    return exitCodeOf(scriptError ? err : KINDS.FAILURE);
  }
}

function isEntryPoint() {
  const target = process.argv[1];
  if (typeof target !== 'string' || target === '') return false;
  try {
    return fs.realpathSync.native(path.resolve(target))
      === fs.realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exit(run(process.argv.slice(2)));
}

export { appendEvent };
