/**
 * batch-io.mjs — domain layer of the Dev Loop batch ledger.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-7.md, sections 2-6 and 12-13.
 * Canonical behavior: references/batch-schema.md sections 1-9,
 * references/state-schema.md sections 3a and 8a, references/agent-contracts.md
 * section 12.
 *
 * This module owns queue resolution and validation, batch replay, the backlog
 * targeted-sync builder, the systemic-pair scan and the tooling freeze/preflight.
 * It returns data; `dev-loop-batch.mjs` is the only stdout writer. Journal
 * mutations are spawned through `dev-loop-wal.mjs append --journal loop-log`;
 * batch/backlog files are written through state-io editDoc + tmp/rename.
 *
 * Node stdlib only; imports are node:* and the stage-0 local library.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ScriptError, KINDS } from './errors.mjs';
import {
  KIND, parseDoc, readData, serializeDoc, editDoc,
} from './state-io.mjs';
import { parseLogLine, parseLoopLine, validateLoopLog, LOOP_EVENTS } from './journal.mjs';
import { ITEM_RE } from './render.mjs';

export { ITEM_RE };

export const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const BATCH_STATUSES = Object.freeze([
  'READY', 'RUNNING', 'PAUSED', 'BLOCKED', 'COMPLETED', 'CANCELLED',
]);
export const ITEM_STATUSES = Object.freeze(['PENDING', 'RUNNING', 'DONE', 'SATISFIED', 'BLOCKED']);
export const TERMINAL_BATCH_STATUSES = new Set(['COMPLETED', 'CANCELLED']);
export const ACTIVE_BATCH_STATUSES = new Set(['READY', 'RUNNING', 'PAUSED', 'BLOCKED']);

export const DEFAULTS = Object.freeze({
  planning_provider: 'builtin',
  integration_strategy: 'squash',
  on_item_failure: 'continue',
  stall_timeout_min: 10,
});

export const BATCH_EVENTS = new Set([
  'BATCH_STARTED', 'ITEM_STARTED', 'ITEM_COMPLETED', 'ITEM_SATISFIED', 'ITEM_BLOCKED',
  'BATCH_BLOCKED', 'BATCH_PAUSED', 'BATCH_RESUMED', 'BATCH_COMPLETED', 'BATCH_CANCELLED',
  'BATCH_REFROZEN',
]);

const DETAIL_KEYS = new Set([
  'item', 'plan', 'dependency', 'requeue', 'by', 'sync', 'result', 'reason',
  'items', 'strategy', 'on_item_failure', 'paused_from', 'done', 'blocked',
  'satisfied', 'changes', 'paths',
]);

const TOOLING_CORE = ['SKILL.md', 'scripts/dev-loop-fs.mjs', 'scripts/utc-now.mjs'];
const SKIP_DIRS = new Set(['node_modules', '.git']);
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WAL = path.join(SCRIPT_DIR, '..', 'dev-loop-wal.mjs');

export class BatchError extends ScriptError {
  constructor(kind, reason, detail, extra = {}) {
    super(kind, reason, detail);
    this.name = 'BatchError';
    this.extra = extra;
  }
}

function refused(reason, detail, extra) {
  throw new BatchError(KINDS.REFUSED, reason, detail, extra);
}

function failed(reason, detail, extra) {
  throw new BatchError(KINDS.FAILURE, reason, detail, extra);
}

function malformed(reason, detail, extra) {
  throw new BatchError(KINDS.MALFORMED, reason, detail, extra);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function assertItemId(value, name) {
  if (typeof value !== 'string' || !ITEM_RE.test(value)) {
    refused('bad_id', `${name} must match ${ITEM_RE.source}`);
  }
  return value;
}

export function assertPlanId(value, name = 'plan-id') {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    refused('bad_id', `${name} must match ${ID_RE.source}`);
  }
  return value;
}

export function assertBatchId(value, name = 'batch-id') {
  assertItemId(value, name);
  return value;
}

export function singleLine(value, name) {
  if (typeof value !== 'string') malformed('bad_value', `${name} must be a string`);
  if (/[\r\n\u2028\u2029]/.test(value)) malformed('bad_value', `${name} must be a single line`);
  return value;
}

export function excerpt(value, limit = 500) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, limit) || '-';
}

// --- paths ---------------------------------------------------------------------

export function executionDir(repo) {
  return path.join(repo, '.execution');
}

export function batchFile(repo) {
  return path.join(executionDir(repo), 'batch.yaml');
}

export function historyDir(repo) {
  return path.join(executionDir(repo), 'batch-history');
}

export function loopLogFile(repo) {
  return path.join(executionDir(repo), 'loop-log.md');
}

export function backlogFile(repo) {
  return path.join(repo, 'dev-loop', 'backlog.yaml');
}

export function configFile(repo) {
  return path.join(repo, 'dev-loop', 'config.yaml');
}

export function cycleLogFile(repo, plan) {
  return path.join(executionDir(repo), plan, 'log.md');
}

export function skillRoot() {
  return path.resolve(SCRIPT_DIR, '..', '..');
}

export function normalizeRoot(root) {
  let resolved = path.resolve(root);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch { /* keep the resolved path */ }
  return resolved.split(path.sep).join('/');
}

function sameRoot(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = normalizeRoot(left);
  const b = normalizeRoot(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// --- filesystem ----------------------------------------------------------------

export function readText(file, { allowMissing = false } = {}) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' && allowMissing) return null;
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
}

export function writeTextAtomic(file, text, reason = 'fs_error') {
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
    failed(reason, `${err.code || 'error'}: ${err.message}`);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
    failed(reason, `${err.code || 'error'}: ${err.message}`);
  }
}

export function readBatch(repo, { allowMissing = false } = {}) {
  const file = batchFile(repo);
  const text = readText(file, { allowMissing: true });
  if (text === null) {
    if (allowMissing) return null;
    refused('no_active_batch', `batch.yaml not found: ${file}`);
  }
  let doc;
  let data;
  try {
    doc = parseDoc(text, KIND.BATCH);
    data = readData(KIND.BATCH, text);
  } catch (err) {
    if (err instanceof ScriptError && err.kind === KINDS.MALFORMED) {
      malformed('bad_batch', `${file}: ${err.reason}: ${err.detail}`);
    }
    throw err;
  }
  return {
    file, text, doc, data, freeze: readToolingFreeze(text),
  };
}

export function writeBatch(repo, text) {
  const file = batchFile(repo);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch (err) {
    failed('batch_write_failed', `${err.code || 'error'}: ${err.message}`);
  }
  writeTextAtomic(file, text, 'batch_write_failed');
}

// --- config --------------------------------------------------------------------

function configValue(value, fallback, name, defaultsUsed, allowed = null) {
  if (value === null || value === undefined) {
    defaultsUsed.push(name);
    return fallback;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    malformed('bad_config', `${name} must be a non-empty string`);
  }
  if (allowed && !allowed.includes(value)) {
    malformed('bad_config', `${name} must be one of ${allowed.join(' | ')}: ${value}`);
  }
  return value;
}

/**
 * Resolve the project config with the documented defaults
 * (state-schema.md section 3a; config.defaults.yaml is the single record).
 * Missing file or key keeps the default and is reported in `defaults_used`.
 */
export function readConfig(repo) {
  const file = configFile(repo);
  const text = readText(file, { allowMissing: true });
  const defaultsUsed = [];
  let data = null;
  if (text !== null) {
    try {
      data = readData(KIND.CONFIG, text);
    } catch (err) {
      if (err instanceof ScriptError && err.kind === KINDS.MALFORMED) {
        malformed('bad_config', `${file}: ${err.reason}: ${err.detail}`);
      }
      throw err;
    }
  }
  const planning = data === null ? {} : data.planning;
  const integration = data === null ? {} : data.integration;
  const batch = data === null ? {} : data.batch;
  const provider = configValue(planning.provider, DEFAULTS.planning_provider,
    'planning.provider', defaultsUsed);
  const strategy = configValue(integration.strategy, DEFAULTS.integration_strategy,
    'integration.strategy', defaultsUsed, ['squash', 'merge-no-ff', 'pr', 'noop']);
  const onItemFailure = configValue(batch.on_item_failure, DEFAULTS.on_item_failure,
    'batch.on_item_failure', defaultsUsed, ['continue', 'stop']);
  let stallTimeout = batch.stall_timeout_min;
  if (stallTimeout === null || stallTimeout === undefined) {
    defaultsUsed.push('batch.stall_timeout_min');
    stallTimeout = DEFAULTS.stall_timeout_min;
  } else if (!Number.isSafeInteger(stallTimeout) || stallTimeout <= 0) {
    malformed('bad_config', `batch.stall_timeout_min must be a positive integer: ${String(stallTimeout)}`);
  }
  return {
    planning_provider: provider,
    integration_strategy: strategy,
    on_item_failure: onItemFailure,
    stall_timeout_min: stallTimeout,
    source: text === null ? 'defaults' : 'config',
    defaults_used: defaultsUsed,
  };
}

// --- backlog and queue resolution ---------------------------------------------

export function loadBacklog(repo) {
  const file = backlogFile(repo);
  const text = readText(file, { allowMissing: true });
  if (text === null) return null;
  try {
    const doc = parseDoc(text, KIND.BACKLOG);
    const data = readData(KIND.BACKLOG, text);
    return {
      file, text, doc, data, entries: data.entries,
    };
  } catch (err) {
    if (err instanceof ScriptError && err.kind === KINDS.MALFORMED) {
      malformed('bad_backlog', `${file}: ${err.reason}: ${err.detail}`);
    }
    throw err;
  }
}

function sourcePath(repo, raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    refused('missing_argument', '--source requires a path');
  }
  if (raw.split(/[\\/]+/).includes('..')) {
    refused('source_missing', '--source must not contain ..');
  }
  const file = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(repo, raw);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') refused('source_missing', `--source does not exist: ${file}`);
    failed('source_unreadable', `${err.code || 'error'}: ${err.message}`);
  }
  if (!stat.isFile()) refused('source_missing', `--source must be a regular file: ${file}`);
  return file;
}

function readSource(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    failed('source_unreadable', `${err.code || 'error'}: ${err.message}`);
  }
}

function detectFormat(text) {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    return line.startsWith('- ') ? 'queue' : 'selection';
  }
  return 'selection';
}

function parseSelection(text) {
  const queue = [];
  for (const line of text.split(/\r?\n/)) {
    const id = line.trim();
    if (id === '' || id.startsWith('#')) continue;
    queue.push({
      id, title: id, statement: `openspec:${id}`, requires: [],
    });
  }
  return queue;
}

function parseQueueFile(text) {
  const data = readData(KIND.BACKLOG, text);
  return data.entries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    statement: entry.statement,
    requires: entry.requires ?? [],
  }));
}

export function validateQueue(queue, { fileForm = true } = {}) {
  const issues = [];
  if (fileForm && queue.length === 0) {
    issues.push({ item: null, field: 'queue', reason: 'empty_queue', detail: 'the queue is empty' });
  }
  const declared = new Set();
  for (const entry of queue) {
    if (typeof entry.id === 'string' && entry.id !== '') declared.add(entry.id);
  }
  const seen = new Set();
  for (const entry of queue) {
    const id = typeof entry.id === 'string' ? entry.id : null;
    if (id === null || id === '') {
      issues.push({ item: null, field: 'id', reason: 'missing_id', detail: 'an entry has no id' });
    } else if (!ITEM_RE.test(id)) {
      issues.push({ item: id, field: 'id', reason: 'bad_id', detail: `id must match ${ITEM_RE.source}` });
    } else if (seen.has(id)) {
      issues.push({ item: id, field: 'id', reason: 'duplicate_id', detail: 'the id is repeated' });
    } else {
      seen.add(id);
    }
    if (entry.title === null || entry.title === undefined || String(entry.title).trim() === '') {
      issues.push({ item: id, field: 'title', reason: 'missing_title', detail: 'title is empty' });
    }
    if (entry.statement === null || entry.statement === undefined
      || String(entry.statement).trim() === '') {
      issues.push({ item: id, field: 'statement', reason: 'empty_statement', detail: 'statement is empty' });
    }
    if (!Array.isArray(entry.requires) || entry.requires.some((req) => typeof req !== 'string')) {
      issues.push({ item: id, field: 'requires', reason: 'bad_requires', detail: 'requires must be a list of ids' });
    }
  }
  for (const entry of queue) {
    if (!Array.isArray(entry.requires)) continue;
    for (const req of entry.requires) {
      if (!declared.has(req)) {
        issues.push({
          item: entry.id, field: 'requires', reason: 'missing_requires', detail: `requires unknown id ${req}`,
        });
      }
    }
  }
  return issues;
}

function openspecQueue(repo) {
  const res = spawnSync('openspec list --json', {
    cwd: repo,
    encoding: 'utf8',
    shell: true,
    timeout: 30000,
    env: process.env,
  });
  if (res.error || res.status !== 0) {
    failed('openspec_failed', `openspec list --json failed: ${excerpt(res.stderr || res.stdout || (res.error && res.error.message))}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(res.stdout);
  } catch {
    failed('openspec_failed', `openspec output is not JSON: ${excerpt(res.stdout)}`);
  }
  const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.changes) ? parsed.changes : null);
  if (!list) failed('openspec_failed', 'openspec output must be a JSON array of changes');
  const queue = [];
  for (const entry of list) {
    const rawId = isPlainObject(entry)
      ? (typeof entry.id === 'string' && entry.id.trim() !== ''
        ? entry.id
        : (typeof entry.name === 'string' ? entry.name : ''))
      : '';
    if (!isPlainObject(entry) || rawId.trim() === '') {
      failed('openspec_failed', `openspec change has no id/name: ${excerpt(JSON.stringify(entry))}`);
    }
    const id = rawId.trim();
    queue.push({
      id,
      title: typeof entry.title === 'string' && entry.title.trim() !== '' ? entry.title : id,
      statement: `openspec:${id}`,
      requires: [],
    });
  }
  if (queue.length === 0) refused('no_queue', 'openspec returned no pending changes');
  return queue;
}

/**
 * Resolve the queue from exactly one source: a file (`--source`), the openspec
 * adapter (`--source openspec`), or the configured provider (auto).
 * Returns `{source, provider, queue, issues}`; source-level refusals throw.
 */
export function resolveQueue({ repo, source, format } = {}) {
  if (format !== undefined && format !== 'queue' && format !== 'selection') {
    refused('bad_format', '--format must be queue or selection');
  }
  if (source === 'openspec') {
    return {
      source: { kind: 'openspec' },
      provider: 'openspec',
      queue: openspecQueue(repo),
      issues: [],
    };
  }
  if (source !== undefined) {
    const file = sourcePath(repo, source);
    const raw = readSource(file);
    const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
    const kind = format ?? detectFormat(text);
    const queue = kind === 'queue' ? parseQueueFile(text) : parseSelection(text);
    return {
      source: { kind: kind === 'queue' ? 'queue-file' : 'selection', path: file },
      provider: null,
      queue,
      issues: validateQueue(queue, { fileForm: true }),
    };
  }

  const config = readConfig(repo);
  if (config.planning_provider === 'openspec') {
    return {
      source: { kind: 'openspec' },
      provider: 'openspec',
      queue: openspecQueue(repo),
      issues: [],
    };
  }
  if (config.planning_provider !== 'builtin') {
    refused('no_queue', `planning.provider "${config.planning_provider}" has no queue source`);
  }
  const backlog = loadBacklog(repo);
  if (backlog === null) refused('no_queue', 'dev-loop/backlog.yaml is absent; no queue is guessed');
  const queue = backlog.entries
    .filter((entry) => entry.status === 'queued')
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      statement: entry.statement,
      requires: entry.requires ?? [],
    }));
  if (queue.length === 0) refused('no_queue', 'dev-loop/backlog.yaml has no entries with status queued');
  return {
    source: { kind: 'builtin-backlog' },
    provider: 'builtin',
    queue,
    issues: validateQueue(queue, { fileForm: false }),
  };
}

export function sourceString(source) {
  if (source.kind === 'builtin-backlog') return 'builtin-backlog';
  if (source.kind === 'openspec') return 'openspec';
  if (source.kind === 'selection') return `openspec:${source.path}`;
  return `file:${source.path}`;
}

// --- loop-log and replay -------------------------------------------------------

export function loadLoopLog(repo) {
  const file = loopLogFile(repo);
  const text = readText(file, { allowMissing: true }) ?? '';
  const report = validateLoopLog(text);
  const entries = [];
  const lines = text === '' ? [] : text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
    if (raw.trim() === '') continue;
    try {
      entries.push({ ...parseLoopLine(raw), line_no: i + 1 });
    } catch { /* damaged lines are reported by validateLoopLog */ }
  }
  return {
    file, text, entries, report,
  };
}

export function parseDetail(detail) {
  const segments = String(detail ?? '').split(' | ');
  const machine = {};
  let index = 0;
  for (; index < segments.length; index++) {
    const match = /^([a-z_]+)=(.*)$/.exec(segments[index]);
    if (!match || !DETAIL_KEYS.has(match[1])) break;
    if (!Object.prototype.hasOwnProperty.call(machine, match[1])) machine[match[1]] = match[2];
  }
  return {
    machine,
    prose: segments.slice(index).join(' | '),
    recognized: Object.keys(machine).length > 0,
  };
}

export function buildDetail(parts) {
  const segments = [];
  for (const part of parts) {
    if (Array.isArray(part)) {
      const [key, value] = part;
      if (value === null || value === undefined) continue;
      segments.push(`${key}=${singleLine(String(value), key)}`);
    } else if (part !== null && part !== undefined && String(part) !== '') {
      segments.push(singleLine(String(part), 'detail'));
    }
  }
  return segments.length === 0 ? '-' : segments.join(' | ');
}

function replayItem(projection, id, lineNo, differences) {
  const item = projection.items.get(id);
  if (!item) {
    differences.push({
      kind: 'unknown_item', item: id, line_no: lineNo,
    });
    return null;
  }
  return item;
}

/**
 * Full replay of batch events over the snapshot baseline (all items PENDING,
 * batch READY). Returns `{consistent, differences, unchecked, events}`.
 * Events without a recognised machine prefix are `unchecked`, never a refusal.
 */
export function replayBatch(batch, loopEntries) {
  const projection = {
    status: 'READY',
    paused_from: null,
    items: new Map(batch.items.map((item) => [item.id, {
      status: 'PENDING', plan_id: null, plan_touched: false, result: null,
    }])),
  };
  const differences = [];
  const unchecked = [];
  let events = 0;
  for (const entry of loopEntries) {
    if (entry.plan_id !== batch.batch_id) continue;
    if (!BATCH_EVENTS.has(entry.event)) continue;
    events++;
    const parsed = parseDetail(entry.detail);
    if (!parsed.recognized) {
      unchecked.push({
        line_no: entry.line_no, event: entry.event, detail: entry.detail,
      });
      continue;
    }
    const machine = parsed.machine;
    if (entry.event === 'BATCH_STARTED') {
      projection.status = 'RUNNING';
      projection.paused_from = null;
    } else if (entry.event === 'ITEM_STARTED') {
      if (!machine.item) {
        unchecked.push({
          line_no: entry.line_no, event: entry.event, detail: entry.detail,
        });
        continue;
      }
      const item = replayItem(projection, machine.item, entry.line_no, differences);
      if (!item) continue;
      item.status = 'RUNNING';
      if (machine.plan !== undefined) {
        item.plan_id = machine.plan;
        item.plan_touched = true;
      }
    } else if (entry.event === 'ITEM_COMPLETED' || entry.event === 'ITEM_SATISFIED'
      || entry.event === 'ITEM_BLOCKED') {
      if (!machine.item) {
        unchecked.push({
          line_no: entry.line_no, event: entry.event, detail: entry.detail,
        });
        continue;
      }
      const item = replayItem(projection, machine.item, entry.line_no, differences);
      if (!item) continue;
      item.status = entry.event === 'ITEM_COMPLETED' ? 'DONE'
        : (entry.event === 'ITEM_SATISFIED' ? 'SATISFIED' : 'BLOCKED');
    } else if (entry.event === 'BATCH_PAUSED') {
      projection.paused_from = projection.status;
      projection.status = 'PAUSED';
    } else if (entry.event === 'BATCH_RESUMED') {
      projection.status = 'RUNNING';
      projection.paused_from = null;
      if (machine.requeue !== undefined && machine.requeue.trim() !== ''
        && machine.requeue.trim() !== '-') {
        for (const id of machine.requeue.split(',').map((value) => value.trim()).filter(Boolean)) {
          const item = projection.items.get(id);
          if (item) {
            item.status = 'PENDING';
            item.result = null;
          } else {
            differences.push({
              kind: 'unknown_requeue', item: id, line_no: entry.line_no,
            });
          }
        }
      }
    } else if (entry.event === 'BATCH_BLOCKED') {
      projection.status = 'BLOCKED';
      projection.paused_from = null;
    } else if (entry.event === 'BATCH_COMPLETED') {
      projection.status = 'COMPLETED';
      projection.paused_from = null;
    } else if (entry.event === 'BATCH_CANCELLED') {
      projection.status = 'CANCELLED';
      projection.paused_from = null;
    } else if (entry.event === 'BATCH_REFROZEN') {
      projection.status = 'RUNNING';
      projection.paused_from = null;
    }
  }

  if (batch.status !== projection.status) {
    differences.push({
      kind: 'field', field: 'status', expected: projection.status, actual: batch.status,
    });
  }
  if ((batch.paused_from ?? null) !== (projection.paused_from ?? null)) {
    differences.push({
      kind: 'field', field: 'paused_from',
      expected: projection.paused_from, actual: batch.paused_from,
    });
  }
  for (const item of batch.items) {
    const projected = projection.items.get(item.id);
    if (!projected) {
      differences.push({ kind: 'missing_item', item: item.id });
      continue;
    }
    if (item.status !== projected.status) {
      differences.push({
        kind: 'field', item: item.id, field: 'status',
        expected: projected.status, actual: item.status,
      });
    }
    if (projected.plan_touched && (item.plan_id ?? null) !== (projected.plan_id ?? null)) {
      differences.push({
        kind: 'field', item: item.id, field: 'plan_id',
        expected: projected.plan_id, actual: item.plan_id,
      });
    }
  }
  for (const id of projection.items.keys()) {
    if (!batch.items.some((item) => item.id === id)) {
      differences.push({ kind: 'unknown_item', item: id });
    }
  }
  return {
    consistent: differences.length === 0,
    differences,
    unchecked,
    events,
  };
}

export function nextExecutable(items) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const satisfied = (id) => ['DONE', 'SATISFIED'].includes(byId.get(id)?.status);
  return items.find((item) => item.status === 'PENDING'
    && (item.requires ?? []).every((id) => satisfied(id))) ?? null;
}

/**
 * Machine continuation contract (stage-7 section 12.1). `continuation.next` is
 * the next item id for `continue`, otherwise the machine reason.
 */
export function continuationFor(batch, { blockDetail = null } = {}) {
  let state;
  let nextItem = null;
  let reason;
  if (batch.status === 'PAUSED') {
    state = 'paused';
    reason = 'batch_paused';
  } else if (batch.status === 'BLOCKED') {
    state = 'systemic_blocked';
    const parsed = parseDetail(blockDetail ?? '');
    const by = parsed.machine.by;
    reason = by === 'systemic' ? 'batch_blocked_systemic'
      : (by === 'stop-policy' ? 'batch_blocked_stop_policy' : 'batch_blocked');
  } else if (batch.status === 'COMPLETED') {
    state = 'complete';
    reason = 'all_terminal';
  } else if (batch.status === 'CANCELLED') {
    state = 'complete';
    reason = 'batch_terminal';
  } else if (batch.status === 'READY') {
    state = 'paused';
    reason = 'batch_ready';
  } else {
    const next = nextExecutable(batch.items);
    if (next) {
      state = 'continue';
      nextItem = next.id;
      reason = `next=${next.id}`;
    } else if (batch.items.every((item) =>
      item.status === 'DONE' || item.status === 'SATISFIED' || item.status === 'BLOCKED')) {
      state = 'complete';
      reason = 'all_terminal';
    } else {
      state = 'blocked_stop';
      reason = 'no_executable';
    }
  }
  return {
    state,
    next_item: nextItem,
    reason,
    continuation: { required: state === 'continue', next: nextItem ?? reason },
  };
}

export function lastBatchBlockDetail(loopEntries, batchId) {
  let detail = null;
  for (const entry of loopEntries) {
    if (entry.plan_id === batchId && entry.event === 'BATCH_BLOCKED') detail = entry.detail;
  }
  return detail;
}

// --- systemic scan -------------------------------------------------------------

function greedyPairs(events) {
  let pairs = 0;
  for (let i = 0; i < events.length;) {
    if (events[i].event === 'SESSION_INTERRUPTED' && events[i + 1]
      && events[i + 1].event === 'INFRA_RETRY') {
      pairs++;
      i += 2;
    } else {
      i++;
    }
  }
  return pairs;
}

/** Greedy formalisation of ">= 2 SESSION_INTERRUPTED + INFRA_RETRY pairs in a row". */
export function scanSystemicLog(text) {
  const events = [];
  const damaged = [];
  const lines = text === '' ? [] : text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
    if (raw.trim() === '') continue;
    try {
      const entry = parseLogLine(raw);
      events.push({ line_no: i + 1, event: entry.event });
    } catch (err) {
      damaged.push({
        line_no: i + 1,
        reason: err instanceof ScriptError ? err.reason : 'bad_line',
        raw,
      });
    }
  }
  const runs = [];
  let current = null;
  const flush = () => {
    if (!current) return;
    current.pairs = greedyPairs(current.events);
    current.length = current.events.length;
    runs.push(current);
    current = null;
  };
  for (const event of events) {
    if (event.event === 'SESSION_INTERRUPTED' || event.event === 'INFRA_RETRY') {
      if (!current) current = { from_line: event.line_no, events: [] };
      current.events.push(event);
    } else {
      flush();
    }
  }
  flush();
  let maxPairs = 0;
  for (const run of runs) maxPairs = Math.max(maxPairs, run.pairs);
  const evidenceRun = runs.find((run) => run.pairs === maxPairs) ?? null;
  return {
    systemic: maxPairs >= 2,
    pairs: maxPairs,
    runs: runs.map((run) => ({ from_line: run.from_line, length: run.length, pairs: run.pairs })),
    evidence: evidenceRun ? evidenceRun.events.map((event) => ({ line: event.line_no, event: event.event })) : [],
    damaged,
  };
}

export function scanSystemic(repo, plan) {
  const file = cycleLogFile(repo, plan);
  const text = readText(file, { allowMissing: true });
  if (text === null) refused('no_cycle_journal', `log.md not found: ${file}`);
  return scanSystemicLog(text);
}

// --- backlog targeted sync -----------------------------------------------------

const SYNC_PATH_RE = /^entry\[id=(.+)\]\.(status|plan_id)$/;

export function assertTargetedEdits(edits, allowedIds) {
  const allowed = new Set(allowedIds);
  for (const edit of edits) {
    const match = SYNC_PATH_RE.exec(edit.path ?? '');
    if (!match) failed('sync_guard', `an edit outside the owned backlog fields: ${String(edit.path)}`);
    if (!allowed.has(match[1])) failed('sync_guard', `an edit outside the active batch: ${match[1]}`);
    if (match[2] === 'status') {
      if (edit.op !== 'set' || !['running', 'done', 'blocked'].includes(edit.value)) {
        failed('sync_guard', `an unsupported status write: ${String(edit.value)}`);
      }
    } else if (edit.op !== 'set' || typeof edit.value !== 'string' || edit.value === '') {
      failed('sync_guard', 'plan_id accepts only a non-empty string');
    }
  }
  return true;
}

/**
 * Read the backlog once and decide the divergence class of every change:
 * `ok`, `stale` (text changed) or `missing` (entry gone / whole file absent).
 */
export function buildSyncPlan({ repo, batch, changes }) {
  if (batch.source !== 'builtin-backlog') {
    return {
      target: null, changes: [], backlog: null,
    };
  }
  const backlog = loadBacklog(repo);
  if (backlog === null) {
    return {
      target: 'builtin-backlog',
      changes: changes.map((change) => ({ ...change, divergence: 'missing' })),
      backlog: null,
    };
  }
  const byId = new Map(backlog.entries.map((entry) => [entry.id, entry]));
  const items = new Map(batch.items.map((item) => [item.id, item]));
  return {
    target: 'builtin-backlog',
    changes: changes.map((change) => {
      const entry = byId.get(change.id);
      if (!entry) return { ...change, divergence: 'missing' };
      const item = items.get(change.id);
      const stale = item !== undefined
        && (entry.title !== item.title || entry.statement !== item.statement);
      return { ...change, divergence: stale ? 'stale' : 'ok' };
    }),
    backlog,
  };
}

export function applySyncPlan(repo, plan) {
  if (plan.target === null) {
    return {
      synced: false, reason: 'no_sync_target', applied: 0, missing: [], stale: [],
    };
  }
  const missing = plan.changes.filter((change) => change.divergence === 'missing').map((change) => change.id);
  const stale = plan.changes.filter((change) => change.divergence === 'stale').map((change) => change.id);
  if (plan.backlog === null) {
    return {
      synced: false, reason: 'backlog_missing', applied: 0, missing, stale,
    };
  }
  const edits = [];
  let applied = 0;
  for (const change of plan.changes) {
    if (change.divergence === 'missing') continue;
    edits.push({ op: 'set', path: `entry[id=${change.id}].status`, value: change.status });
    if (change.plan_id !== undefined && change.plan_id !== null) {
      edits.push({
        op: 'set', path: `entry[id=${change.id}].plan_id`, value: change.plan_id, allowInsert: true,
      });
    }
    applied++;
  }
  assertTargetedEdits(edits, plan.changes.map((change) => change.id));
  if (edits.length === 0) {
    return {
      synced: true, applied: 0, missing, stale,
    };
  }
  let result;
  try {
    result = editDoc(plan.backlog.doc, edits);
  } catch (err) {
    if (err instanceof ScriptError && err.reason === 'no_target') {
      return {
        synced: true,
        applied: 0,
        missing: [...new Set([...missing, ...plan.changes.map((change) => change.id)])],
        stale,
      };
    }
    throw err;
  }
  if (result.text !== plan.backlog.text) {
    writeTextAtomic(plan.backlog.file, result.text, 'backlog_write_failed');
  }
  return {
    synced: true, applied, missing, stale,
  };
}

// --- tooling freeze ------------------------------------------------------------

function yamlValue(value) {
  const text = String(value);
  if (text === '') return "''";
  if (/^[A-Za-z0-9._/\\:-]+$/.test(text) && text === text.trim()
    && !text.startsWith('-') && !text.startsWith('#')
    && text !== 'null' && text !== '~' && text !== 'true' && text !== 'false') {
    return text;
  }
  return `'${text.replace(/'/g, "''")}'`;
}

function yamlReadValue(raw) {
  const text = raw.trim();
  if (text.startsWith("'")) {
    if (!text.endsWith("'") || text.length < 2) malformed('bad_batch', 'unterminated tooling scalar');
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text.startsWith('"')) {
    try {
      return JSON.parse(text);
    } catch {
      malformed('bad_batch', 'invalid quoted tooling scalar');
    }
  }
  return text;
}

function listSkillFiles(root) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      failed('tooling_read_failed', `${err.code || 'error'}: ${err.message}`);
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(abs);
      } else if (entry.isFile()) {
        out.push(abs);
      }
    }
  };
  walk(root);
  return out;
}

export function hashFile(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch (err) {
    failed('tooling_read_failed', `${err.code || 'error'}: ${err.message}`);
  }
}

/**
 * Manifest of the whole skill directory: every regular file, relative path and
 * sha256. The mandatory core is checked first (snapshot `tooling_missing`).
 */
export function computeManifest(root, frozenAt) {
  const missing = TOOLING_CORE.filter((rel) => {
    try {
      return !fs.statSync(path.join(root, rel)).isFile();
    } catch {
      return true;
    }
  });
  if (missing.length > 0) {
    refused('tooling_missing', `the skill is incomplete: ${missing.join(', ')}`, { missing });
  }
  const files = listSkillFiles(root)
    .map((abs) => ({
      path: path.relative(root, abs).split(path.sep).join('/'),
      abs,
    }))
    .sort((left, right) => (left.path < right.path ? -1 : (left.path > right.path ? 1 : 0)))
    .map((entry) => ({ path: entry.path, sha256: hashFile(entry.abs) }));
  return {
    frozen_at: frozenAt,
    root: normalizeRoot(root),
    files,
  };
}

export function formatToolingFreeze(freeze) {
  const lines = [
    'tooling:',
    '  freeze:',
    `    frozen_at: ${yamlValue(freeze.frozen_at)}`,
    `    root: ${yamlValue(freeze.root)}`,
    '    files:',
  ];
  for (const file of freeze.files) {
    lines.push(`      - path: ${yamlValue(file.path)}`);
    lines.push(`        sha256: ${yamlValue(file.sha256)}`);
  }
  return lines;
}

/** Split a text into RawLine-equivalent objects, preserving each EOL. */
function splitRawLines(text) {
  const lines = [];
  if (text === '') return lines;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\n') continue;
    let end = i;
    let eol = '\n';
    if (end > start && text[end - 1] === '\r') {
      end--;
      eol = '\r\n';
    }
    lines.push({ text: text.slice(start, end), eol });
    start = i + 1;
  }
  if (start < text.length) lines.push({ text: text.slice(start), eol: '' });
  return lines;
}

function joinRawLines(lines) {
  let out = '';
  for (const line of lines) out += line.text + line.eol;
  return out;
}

/**
 * Read `tooling.freeze` from a batch text. A missing `tooling` block is a legacy
 * snapshot (preflight skipped); a present but broken block is malformed.
 */
export function readToolingFreeze(text) {
  const lines = text.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === 'tooling:') {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i] !== '' && !lines[i].startsWith(' ')) {
      end = i;
      break;
    }
  }
  let inFreeze = false;
  let inFiles = false;
  const freeze = {
    frozen_at: null, root: null, files: [],
  };
  let current = null;
  for (let i = start + 1; i < end; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (line === '  freeze:') {
      inFreeze = true;
      continue;
    }
    if (!inFreeze) malformed('bad_batch', 'tooling must contain a freeze block');
    const frozen = /^ {4}frozen_at:\s?(.*)$/.exec(line);
    if (frozen) {
      freeze.frozen_at = yamlReadValue(frozen[1]);
      continue;
    }
    const root = /^ {4}root:\s?(.*)$/.exec(line);
    if (root) {
      freeze.root = yamlReadValue(root[1]);
      continue;
    }
    if (line === '    files:') {
      inFiles = true;
      continue;
    }
    if (!inFiles) malformed('bad_batch', `unexpected tooling line: ${line}`);
    const pathMatch = /^ {6}- path:\s?(.*)$/.exec(line);
    if (pathMatch) {
      current = { path: yamlReadValue(pathMatch[1]), sha256: null };
      freeze.files.push(current);
      continue;
    }
    const hashMatch = /^ {8}sha256:\s?(.*)$/.exec(line);
    if (hashMatch && current) {
      current.sha256 = yamlReadValue(hashMatch[1]);
      continue;
    }
    malformed('bad_batch', `unexpected tooling file line: ${line}`);
  }
  if (!inFreeze || freeze.frozen_at === null || freeze.root === null
    || freeze.files.some((file) => !file.path || !file.sha256)) {
    malformed('bad_batch', 'the tooling freeze block is incomplete');
  }
  return freeze;
}

/** Replace an existing tooling block or insert one before `items:`. */
export function writeToolingFreeze(text, freeze) {
  const raw = splitRawLines(text);
  const trailing = text.endsWith('\n');
  let start = -1;
  let end = -1;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i].text === 'tooling:') {
      start = i;
      end = raw.length;
      for (let j = i + 1; j < raw.length; j++) {
        if (raw[j].text !== '' && !raw[j].text.startsWith(' ')) {
          end = j;
          break;
        }
      }
      break;
    }
  }
  const index = start >= 0
    ? start
    : (raw.findIndex((line) => line.text === 'items:') >= 0
      ? raw.findIndex((line) => line.text === 'items:')
      : raw.length);
  const count = start >= 0 ? end - start : 0;
  const eol = start >= 0
    ? (raw[start].eol || (start > 0 ? raw[start - 1].eol : '') || '\n')
    : ((index > 0 && raw[index - 1].eol) || (index < raw.length && raw[index].eol) || '\n');
  if (start < 0 && index > 0 && raw[index - 1].eol === '') raw[index - 1].eol = eol;
  const block = formatToolingFreeze(freeze).map((line) => ({ text: line, eol }));
  raw.splice(index, count, ...block);
  if (!trailing && raw.length > 0) raw[raw.length - 1].eol = '';
  const out = joinRawLines(raw);
  // A verify-read catches a broken splice before the file is written.
  readToolingFreeze(out);
  try {
    parseDoc(out, KIND.BATCH);
  } catch (err) {
    failed('batch_write_failed', `the tooling block broke batch.yaml: ${err.message}`);
  }
  return out;
}

export function preflightTooling(freeze, root) {
  if (freeze === null) return { frozen: false, ok: true, discrepancies: [] };
  const discrepancies = [];
  if (!sameRoot(freeze.root, root)) {
    discrepancies.push({
      kind: 'root', expected: freeze.root, actual: normalizeRoot(root),
    });
  }
  const current = new Map();
  for (const abs of listSkillFiles(root)) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    current.set(rel, abs);
  }
  for (const file of freeze.files) {
    const abs = current.get(file.path);
    if (!abs) {
      discrepancies.push({ kind: 'missing', path: file.path, expected: file.sha256, actual: null });
      continue;
    }
    const actual = hashFile(abs);
    if (actual !== file.sha256) {
      discrepancies.push({
        kind: 'changed', path: file.path, expected: file.sha256, actual,
      });
    }
    current.delete(file.path);
  }
  for (const rel of current.keys()) {
    discrepancies.push({ kind: 'added', path: rel, expected: null, actual: hashFile(current.get(rel)) });
  }
  return { frozen: true, ok: discrepancies.length === 0, discrepancies };
}

// --- journal append ------------------------------------------------------------

export function appendLoopEvent({
  repo, batch, event, detail, dryRun = false,
}) {
  if (!LOOP_EVENTS.has(event)) failed('wal_failed', `event is not in the closed loop-log list: ${event}`);
  if (!ITEM_RE.test(batch)) {
    refused('bad_id', `batch-id must match ${ITEM_RE.source}`);
  }
  const safeDetail = detail === undefined || detail === null || detail === '' ? '-' : singleLine(String(detail), 'detail');
  const would = `append ${event} | ${safeDetail} (subject ${batch})`;
  if (dryRun) return { event, detail: safeDetail, dry_run: true, would };
  const res = spawnSync(process.execPath, [
    WAL, 'append', '--repo', repo, '--plan', batch, '--journal', 'loop-log',
    '--subject', batch, '--subject-kind', 'batch', '--event', event, '--detail', safeDetail,
  ], { encoding: 'utf8', timeout: 30000 });
  if (res.error || res.status !== 0) {
    failed('wal_failed', `dev-loop-wal append failed: ${excerpt(res.stderr || res.stdout || (res.error && res.error.message))}`);
  }
  return { event, detail: safeDetail };
}

// --- batch id ------------------------------------------------------------------

export function dateStamp(ts) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T/.exec(ts);
  if (!match) malformed('bad_timestamp', `not a canonical timestamp: ${ts}`);
  return `${match[1]}${match[2]}${match[3]}`;
}

export function historyIds(repo) {
  const ids = new Set();
  const dir = historyDir(repo);
  if (!fs.existsSync(dir)) return ids;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
  for (const name of names) {
    const match = /^(.+)\.yaml$/.exec(name);
    if (match) ids.add(match[1]);
  }
  return ids;
}

export function nextBatchId(repo, ts) {
  const stamp = dateStamp(ts);
  const used = historyIds(repo);
  const active = readBatch(repo, { allowMissing: true });
  if (active) used.add(active.data.batch_id);
  for (let n = 1; ; n++) {
    const id = `${stamp}-batch${n}`;
    if (!used.has(id)) return id;
  }
}

export function assertBatchIdAvailable(repo, id) {
  if (historyIds(repo).has(id)) refused('batch_exists', `batch-id ${id} already exists in batch-history`);
  const active = readBatch(repo, { allowMissing: true });
  if (active && active.data.batch_id === id) refused('batch_exists', `batch-id ${id} is the active batch`);
  return true;
}

// --- archive -------------------------------------------------------------------

export function archiveBatch(repo, batchId, { dryRun = false } = {}) {
  const active = batchFile(repo);
  const destination = path.join(historyDir(repo), `${batchId}.yaml`);
  const activeExists = fs.existsSync(active);
  const archiveExists = fs.existsSync(destination);
  if (!activeExists) {
    if (!archiveExists) refused('no_active_batch', 'batch.yaml is absent and the archive does not exist');
    const text = readText(destination);
    let data;
    try {
      data = readData(KIND.BATCH, text);
    } catch (err) {
      if (err instanceof ScriptError && err.kind === KINDS.MALFORMED) {
        malformed('bad_batch', `${destination}: ${err.reason}: ${err.detail}`);
      }
      throw err;
    }
    if (data.batch_id !== batchId) refused('unknown_batch', `the archive belongs to ${data.batch_id}, not ${batchId}`);
    return {
      moved: true, verified: true, already_moved: true, batch: data,
    };
  }
  const batch = readBatch(repo);
  if (batch.data.batch_id !== batchId) {
    refused('unknown_batch', `the active batch is ${batch.data.batch_id}, not ${batchId}`);
  }
  if (!TERMINAL_BATCH_STATUSES.has(batch.data.status)) {
    refused('batch_not_terminal', `batch status is ${batch.data.status}; only COMPLETED|CANCELLED can be archived`);
  }
  if (archiveExists) refused('archive_exists', `archive already exists: ${destination}`);
  if (dryRun) {
    return {
      moved: false, verified: false, already_moved: false, dry_run: true,
      would: `move ${active} to ${destination}`,
    };
  }
  try {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
  } catch (err) {
    failed('archive_move_failed', `${err.code || 'error'}: ${err.message}`);
  }
  try {
    fs.renameSync(active, destination);
  } catch (err) {
    failed('archive_move_failed', `${err.code || 'error'}: ${err.message}`);
  }
  const moved = readText(destination);
  if (moved !== batch.text) {
    failed('archive_move_failed', 'the archived file differs from the source bytes');
  }
  try {
    readData(KIND.BATCH, moved);
  } catch (err) {
    failed('archive_move_failed', `the archived file does not parse: ${err.message}`);
  }
  if (fs.existsSync(active)) failed('archive_move_failed', 'batch.yaml still exists after the move');
  return {
    moved: true, verified: true, already_moved: false, batch: batch.data,
  };
}

// --- active batch candidates (continue-check) ----------------------------------

export function listActiveBatchCandidates(repo) {
  const dir = executionDir(repo);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
  const candidates = [];
  for (const name of names) {
    if (!/^batch(?:-[A-Za-z0-9_-]+)?\.yaml$/.test(name)) continue;
    const file = path.join(dir, name);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const text = readText(file);
    let data;
    try {
      data = readData(KIND.BATCH, text);
    } catch (err) {
      if (err instanceof ScriptError && err.kind === KINDS.MALFORMED) {
        refused('yaml_malformed', `${file}: ${err.reason}: ${err.detail}`);
      }
      throw err;
    }
    if (ACTIVE_BATCH_STATUSES.has(data.status)) {
      candidates.push({
        file, text, data, freeze: readToolingFreeze(text),
      });
    }
  }
  return candidates;
}

/** Unused-but-public helper: serialize a batch doc (kept for CLI symmetry). */
export function batchText(doc) {
  return serializeDoc(doc);
}
