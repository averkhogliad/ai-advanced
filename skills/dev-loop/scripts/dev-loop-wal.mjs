#!/usr/bin/env node
/**
 * dev-loop WAL guard (contract: docs/plans/dev-loop-scripts-stage-1.md, sections 1-5;
 * canonical behavior: references/state-schema.md sections 4, 4c, 5, 6, 8, 8a, 9).
 *
 * Single entry point for the deterministic part of the write-ahead log of a
 * cycle: the journal append, the declarative state edits, the fresh state.yaml
 * write, the state<->log consistency check, recovery, the command-launch marker
 * and the cycle registry.
 *
 * The agent passes identifiers (plan-id, task-id); every managed path is derived
 * here from the repository root. No command accepts a filesystem path to act
 * upon.
 *
 * Exit codes and stdout (one JSON line in every case):
 *   0 — done:    {"ok": true, "command": "...", ...}
 *   2 — refused: {"ok": false, "reason": "...", "detail": "..."} — nothing changed
 *   3 — failed:  {"ok": false, "reason": "...", "detail": "..."} — a started
 *                 operation stopped; see the detail before any retry
 *   4 — malformed input: {"ok": false, "reason": "...", "detail": "..."}
 *
 * A refusal is a blocker for the agent: report it, never work around it with a
 * direct edit of state.yaml or log.md.
 *
 * Node stdlib only; imports are node:* and the stage-0 local library only.
 * Every write stamp comes from utc-now.mjs spawned inside the command.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ScriptError, KINDS, exitCodeOf } from './lib/errors.mjs';
import {
  KIND, parseDoc, readData, editDoc, getPath, isFullGitHash,
} from './lib/state-io.mjs';
import {
  LOG_EVENTS, LOOP_EVENTS, TS_CANONICAL_RE,
  parseLogLine, validateLog, nextEventId,
  formatLogLine, formatLoopLine, appendLine,
} from './lib/journal.mjs';
import { parseIndexDoc, formatIndexLine } from './lib/index-io.mjs';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const LOOP_SUBJECT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SUBJECT_KINDS = new Set(['plan', 'batch']);
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const UTC_NOW = path.join(SCRIPT_DIR, 'utc-now.mjs');
const WIN = process.platform === 'win32';

const JOURNALS = new Set(['log', 'loop-log']);
const MARKER_COMMANDS = new Set(['exec', 'plan', 'pause', 'resume', 'cancel', 'batch']);
const RECOVER_MODES = new Set(['rebuild', 'rollback']);
const INDEX_OPS = new Set(['create', 'update']);

const CYCLE_STATUSES = new Set([
  'READY', 'PLANNING', 'PLANNED', 'RUNNING', 'GATE', 'PAUSED', 'BLOCKED',
  'COMPLETED', 'CANCELLED',
]);
const TASK_STATUSES = new Set([
  'PENDING', 'READY', 'RUNNING', 'REVIEW', 'REWORK', 'INTEGRATION', 'INTEGRATED',
  'DONE', 'BLOCKED',
]);
const BLOCKER_CATEGORIES = new Set(['IMPLEMENTATION', 'REVIEW', 'PLAN', 'EXTERNAL']);

const TASK_FIELDS = [
  'id', 'title', 'status', 'iteration', 'session', 'infra_retries', 'branch',
  'worktree', 'depends_on', 'areas', 'resets', 'agent',
];
const TASK_LIST_FIELDS = new Set(['depends_on', 'areas', 'resets']);
const TASK_NUMBER_FIELDS = new Set(['iteration', 'session', 'infra_retries']);
const TASK_REQUIRED = ['id', 'title', 'status'];

const BLOCKER_FIELDS = [
  'id', 'task', 'category', 'description', 'reported_by', 'event_id', 'since',
];
const BLOCKER_REQUIRED = ['id', 'task', 'category', 'description', 'reported_by'];

const STATE_SCALARS = [
  'plan_id', 'status', 'paused_from', 'blocked_from', 'plan_version', 'planning_provider',
  'planning_ref', 'plan_base', 'working_branch', 'base_branch', 'worktrees_root',
  'execution_dir',
];
const STATE_LISTS = ['precondition_cycles'];
const STATE_MAPS = {
  integration: ['strategy', 'remote'],
  git_templates: ['task_branch', 'integration_subject', 'finalization_subject'],
  budget: [
    'max_parallel', 'max_iterations_per_task', 'max_gate_rounds', 'gate_rounds_used',
    'heartbeat_timeout_min', 'max_infra_retries',
  ],
};
const STATE_INPUT_FIELDS = new Set([
  'plan_id', 'status', 'paused_from', 'blocked_from', 'plan_version', 'planning_provider',
  'planning_ref', 'plan_base', 'precondition_cycles', 'integration', 'git_templates',
  'working_branch', 'base_branch', 'worktrees_root', 'execution_dir', 'budget',
  'tasks', 'blockers',
]);
const STATE_NULL_REASONS = {
  paused_from: 'not paused',
  planning_ref: 'no planning artifact',
  plan_base: 'fixed at PLAN_READY',
  'integration.remote': 'not a pr strategy',
  'budget.heartbeat_timeout_min': 'default 7',
};

const REQUIRED_FROM_PATHS = [
  'status', 'plan_version', 'planning_provider',
  'integration.strategy',
  'git_templates.task_branch', 'git_templates.integration_subject', 'git_templates.finalization_subject',
  'working_branch', 'base_branch', 'worktrees_root', 'execution_dir',
  'budget.max_parallel', 'budget.max_iterations_per_task', 'budget.max_gate_rounds',
  'budget.gate_rounds_used', 'budget.heartbeat_timeout_min',
];

const REQUIRED_STATE_PATHS = [
  'plan_id', ...REQUIRED_FROM_PATHS, 'last_applied_event_id', 'updated',
];

const REQUIRED_STRING_PATHS = new Set([
  'status', 'planning_provider', 'integration.strategy',
  'git_templates.task_branch', 'git_templates.integration_subject', 'git_templates.finalization_subject',
  'working_branch', 'base_branch', 'worktrees_root', 'execution_dir',
]);

const REQUIRED_INTEGER_PATHS = new Set([
  'plan_version', 'budget.max_parallel', 'budget.max_iterations_per_task',
  'budget.max_gate_rounds', 'budget.gate_rounds_used', 'budget.heartbeat_timeout_min',
]);

const USAGE = 'usage: node dev-loop-wal.mjs <append|apply-state|state-write|check|recover|marker|index> '
  + '[--repo <path>] [--plan <id>] [--task <id>] [--event <EVENT>] [--detail <text>] '
  + '[--journal log|loop-log] [--subject <id>] [--subject-kind plan|batch] [--set <path>=<value>] '
  + '[--setnull <path>] [--reason <text>] [--bump <path>[=<n>]] [--append <path> --item <json>] '
  + '[--remove <path>] [--from <json>] [--mode rebuild|rollback] '
  + '[--op write|check|delete|create|update] [--command <name>] [--args <text>] '
  + '[--branch <name>] [--status <s>] [--completed] [--dry-run]; '
  + 'index --op create requires --status and --branch; --flag=value is accepted for free-text values';

function refused(reason, detail) {
  throw new ScriptError(KINDS.REFUSED, reason, detail);
}

function failed(reason, detail) {
  throw new ScriptError(KINDS.FAILURE, reason, detail);
}

function malformed(reason, detail) {
  throw new ScriptError(KINDS.MALFORMED, reason, detail);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertId(value, name) {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    refused('bad_id', `${name} must match ${ID_RE.source}`);
  }
}

function assertTaskId(value) {
  if (typeof value !== 'string' || !TASK_ID_RE.test(value) || value === 'loop') {
    refused('bad_id', `task-id must match ${TASK_ID_RE.source} and must not be "loop"`);
  }
}

function assertLoopSubject(value, kind) {
  if (kind === 'batch') {
    if (typeof value !== 'string' || !LOOP_SUBJECT_RE.test(value)) {
      refused('bad_id', `batch subject must match ${LOOP_SUBJECT_RE.source}`);
    }
    return;
  }
  assertId(value, 'subject');
}

function assertSingleLine(value, name) {
  if (typeof value !== 'string') malformed('bad_value', `${name} must be a string`);
  if (/[\r\n\u2028\u2029]/.test(value)) {
    malformed('bad_value', `${name} must be a single line`);
  }
  return value;
}

function detailOf(value) {
  if (value === undefined) return '-';
  return assertSingleLine(value, '--detail');
}

// --- argument surface ----------------------------------------------------------

const FLAGS = {
  append: {
    '--repo': 'repo', '--plan': 'plan', '--event': 'event', '--task': 'task',
    '--detail': 'detail', '--journal': 'journal', '--subject': 'subject',
    '--subject-kind': 'subjectKind',
  },
  'apply-state': {
    '--repo': 'repo', '--plan': 'plan', '--event': 'event', '--task': 'task',
    '--detail': 'detail', '--set': 'set', '--setnull': 'setnull', '--reason': 'reason',
    '--bump': 'bump', '--append': 'append', '--item': 'item', '--remove': 'remove',
  },
  'state-write': {
    '--repo': 'repo', '--plan': 'plan', '--from': 'from',
  },
  check: { '--repo': 'repo', '--plan': 'plan' },
  recover: {
    '--repo': 'repo', '--plan': 'plan', '--mode': 'mode', '--detail': 'detail',
  },
  marker: {
    '--repo': 'repo', '--plan': 'plan', '--op': 'op', '--command': 'markerCommand',
    '--args': 'args',
  },
  index: {
    '--repo': 'repo', '--plan': 'plan', '--op': 'op', '--branch': 'branch',
    '--status': 'status',
  },
};

const NEEDS = {
  append: ['plan', 'event'],
  'apply-state': ['plan', 'event'],
  'state-write': ['plan', 'from'],
  check: ['plan'],
  recover: ['plan'],
  marker: ['plan', 'op'],
  index: ['plan', 'op'],
};

function parseArgs(argv) {
  const command = argv[0];
  if (typeof command !== 'string' || !FLAGS[command]) refused('unknown_command', USAGE);
  const spec = FLAGS[command];
  const a = { command, repo: process.cwd(), dryRun: false, completed: false, order: [] };
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--dry-run') {
      a.dryRun = true;
      a.order.push({ flag: token, name: 'dry-run', value: true });
      continue;
    }
    if (token === '--completed') {
      if (command !== 'index') refused('unknown_argument', '--completed is only valid for index');
      a.completed = true;
      a.order.push({ flag: token, name: 'completed', value: true });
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
      a[name] = value;
      a.order.push({ flag, name, value });
      continue;
    }
    const name = spec[token];
    if (!name) {
      refused('unknown_argument', `${token} is not an accepted argument; managed files are never passed as paths`);
    }
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) {
      refused('missing_value', `missing value for ${token}`);
    }
    a[name] = value;
    a.order.push({ flag: token, name, value });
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
  if (res.error || res.status !== 0) {
    refused('not_a_repo', `not a git repository: ${repoArg}`);
  }
  const root = res.stdout.trim();
  try {
    return fs.realpathSync.native(root);
  } catch (err) {
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
}

// --- timestamps and filesystem -------------------------------------------------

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

function readText(file, { allowMissing = false } = {}) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' && allowMissing) return null;
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
}

function cleanupTmp(tmp) {
  try {
    fs.unlinkSync(tmp);
  } catch { /* best effort: a stale tmp file or directory is ignored by the next call */ }
}

function writeFileAtomic(file, text, reason = 'fs_error') {
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
  } catch (err) {
    cleanupTmp(tmp);
    failed(reason, `${err.code || 'error'}: ${err.message}`);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    cleanupTmp(tmp);
    failed(reason, `${err.code || 'error'}: ${err.message}`);
  }
}

function writeState(file, text) {
  writeFileAtomic(file, text, 'state_write_failed');
}

function dirExists(file) {
  try {
    return fs.statSync(file).isDirectory();
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
}

// --- paths ---------------------------------------------------------------------

function executionDir(repo, plan) {
  return path.join(repo, '.execution', plan);
}

function stateFile(repo, plan) {
  return path.join(executionDir(repo, plan), 'state.yaml');
}

function logFile(repo, plan) {
  return path.join(executionDir(repo, plan), 'log.md');
}

function markerFile(repo, plan) {
  return path.join(executionDir(repo, plan), 'command-launch.marker');
}

function loopLogFile(repo) {
  return path.join(repo, '.execution', 'loop-log.md');
}

function indexFile(repo) {
  return path.join(repo, '.execution', 'index.md');
}

function readStateDoc(file) {
  const text = readText(file, { allowMissing: true });
  if (text === null) refused('no_state', `state.yaml not found: ${file}`);
  const doc = parseDoc(text, KIND.STATE);
  const data = readData(KIND.STATE, text);
  return { file, text, doc, data };
}

function loadLogText(file) {
  return readText(file, { allowMissing: true }) ?? '';
}

// --- journal helpers -----------------------------------------------------------

function scanLog(text) {
  const entries = [];
  const damaged = [];
  let scanMax = null;
  const lines = text === '' ? [] : text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  for (let i = 0; i < lines.length; i++) {
    const physical = lines[i];
    let raw = physical.endsWith('\r') ? physical.slice(0, -1) : physical;
    // A leading BOM at the very start of the file is ignored (state-schema section 4).
    if (i === 0 && raw.startsWith('\uFEFF')) raw = raw.slice(1);
    if (raw.trim() === '') continue;
    try {
      const entry = { ...parseLogLine(raw), line_no: i + 1 };
      entries.push(entry);
      if (scanMax === null || entry.event_id > scanMax) scanMax = entry.event_id;
    } catch (err) {
      damaged.push({
        line_no: i + 1,
        reason: err instanceof ScriptError ? err.reason : 'bad_line',
        raw: physical,
      });
      // A damaged line still burns its leading id: allocation must never reuse it
      // (state-schema section 4, ОВ-6). The BOM at the very start of the file is
      // removed before parsing; the fallback remains for damaged lines.
      const scanRaw = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
      const match = /^\s*(\d+)\s*\|/.exec(scanRaw);
      if (match) {
        const id = Number(match[1]);
        if (Number.isSafeInteger(id)) {
          if (scanMax === null || id > scanMax) scanMax = id;
        }
      }
    }
  }
  let maxValid = null;
  for (const entry of entries) if (maxValid === null || entry.event_id > maxValid) maxValid = entry.event_id;
  return { entries, damaged, maxAll: scanMax, maxValid };
}

function damagedDefects(report) {
  return report.damaged.map((entry) => ({
    kind: 'damaged', line_no: entry.line_no, reason: entry.reason, raw: entry.raw,
  }));
}

function pendingEntries(entries, lastApplied) {
  const byId = new Map();
  for (const entry of entries) {
    if (entry.event_id > lastApplied && !byId.has(entry.event_id)) byId.set(entry.event_id, entry);
  }
  return [...byId.values()].sort((x, y) => x.event_id - y.event_id);
}

function verifyLogTail(file, expected) {
  const text = readText(file);
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  const last = lines[lines.length - 1];
  let entry;
  try {
    entry = parseLogLine(last);
  } catch (err) {
    failed('post_write_mismatch', `the last log line does not parse: ${err.message}`);
  }
  if (entry.event_id !== expected.event_id || entry.event !== expected.event) {
    failed('post_write_mismatch', `the last log line is ${entry.event_id}/${entry.event}, expected ${expected.event_id}/${expected.event}`);
  }
}

function verifyLoopTail(file, expected) {
  const text = readText(file);
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  const last = lines[lines.length - 1];
  const parts = last.split(' | ');
  if (parts.length < 4 || parts[2] !== expected.event) {
    failed('post_write_mismatch', 'the last loop-log line does not match the appended event');
  }
}

function verifyState(file, expectedText, expectedLast) {
  const text = readText(file);
  if (text !== expectedText) failed('post_write_mismatch', 'state.yaml bytes differ from the written text');
  let data;
  try {
    data = readData(KIND.STATE, text);
  } catch (err) {
    failed('post_write_mismatch', `state.yaml does not parse after the write: ${err.message}`);
  }
  if (data.last_applied_event_id !== expectedLast) {
    failed('post_write_mismatch', `last_applied_event_id is ${data.last_applied_event_id}, expected ${expectedLast}`);
  }
}

// --- ops= suffix ---------------------------------------------------------------

function opsSuffix(ops) {
  return ` | ops=${JSON.stringify(ops)}`;
}

function readOps(detail) {
  const marker = ' | ops=';
  const index = detail.lastIndexOf(marker);
  if (index < 0) return null;
  try {
    const value = JSON.parse(detail.slice(index + marker.length));
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// --- item validation -----------------------------------------------------------

function assertStringOrNull(field, value) {
  if (value !== null && typeof value !== 'string') {
    malformed('bad_item', `"${field}" must be a string or null`);
  }
}

function assertIntegerOrNull(field, value) {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
    malformed('bad_item', `"${field}" must be a non-negative integer or null`);
  }
}

function assertStringList(field, value) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    malformed('bad_item', `"${field}" must be a list of strings`);
  }
}

function assertResetsList(field, value) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string'
    && !(Number.isSafeInteger(entry) && entry >= 0))) {
    malformed('bad_item', `"${field}" must be a list of strings or non-negative integers`);
  }
}

function normalizeTaskItem(item) {
  if (!isPlainObject(item)) malformed('bad_item', 'a task item must be an object');
  for (const key of Object.keys(item)) {
    if (!TASK_FIELDS.includes(key)) malformed('unknown_item_field', `unknown task field: ${key}`);
  }
  for (const key of TASK_REQUIRED) {
    if (!Object.prototype.hasOwnProperty.call(item, key) || item[key] === null || item[key] === '') {
      malformed('bad_item', `a task item requires "${key}"`);
    }
  }
  const out = {};
  for (const field of TASK_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(item, field)) {
      if (TASK_LIST_FIELDS.has(field)) {
        if (item[field] === null) out[field] = [];
        else {
          if (field === 'resets') assertResetsList(field, item[field]);
          else assertStringList(field, item[field]);
          out[field] = item[field];
        }
      } else if (TASK_NUMBER_FIELDS.has(field)) {
        assertIntegerOrNull(field, item[field]);
        out[field] = item[field];
      } else {
        assertStringOrNull(field, item[field]);
        out[field] = item[field];
      }
    } else if (TASK_LIST_FIELDS.has(field)) {
      out[field] = [];
    } else {
      out[field] = null;
    }
  }
  return out;
}

function normalizeBlockerItem(item, { eventId = null, ts = null } = {}) {
  if (!isPlainObject(item)) malformed('bad_item', 'a blocker item must be an object');
  for (const key of Object.keys(item)) {
    if (!BLOCKER_FIELDS.includes(key)) malformed('unknown_item_field', `unknown blocker field: ${key}`);
  }
  for (const key of BLOCKER_REQUIRED) {
    if (!Object.prototype.hasOwnProperty.call(item, key) || item[key] === null || item[key] === '') {
      malformed('bad_item', `a blocker item requires "${key}"`);
    }
  }
  const out = {};
  for (const field of BLOCKER_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(item, field)) {
      if (field === 'event_id') assertIntegerOrNull(field, item[field]);
      else assertStringOrNull(field, item[field]);
      out[field] = item[field];
    } else if (field === 'event_id') {
      out[field] = eventId;
    } else if (field === 'since') {
      out[field] = ts;
    } else {
      out[field] = null;
    }
  }
  if (out.event_id === null && eventId !== null) out.event_id = eventId;
  if (out.event_id !== null && out.event_id < 1) {
    malformed('bad_item', 'a blocker event_id must be a positive integer');
  }
  return out;
}

function normalizeItem(pathExpr, item, auto) {
  if (pathExpr === 'tasks') return normalizeTaskItem(item);
  if (pathExpr === 'blockers') return normalizeBlockerItem(item, auto);
  refused('no_target', `--append supports only "tasks" or "blockers": ${pathExpr}`);
}

// --- apply-state edit collection ----------------------------------------------

function splitPathValue(value, useLast = false) {
  let depth = 0;
  const indexes = [];
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '[') depth++;
    else if (ch === ']') depth--;
    else if (ch === '=' && depth === 0) indexes.push(i);
  }
  if (indexes.length === 0) return { path: value, raw: null };
  const index = useLast ? indexes[indexes.length - 1] : indexes[0];
  return { path: value.slice(0, index), raw: value.slice(index + 1) };
}

const NUMERIC_FIELDS = new Set([
  'plan_version', 'last_applied_event_id', 'iteration', 'session', 'infra_retries',
  'event_id', 'max_parallel', 'max_iterations_per_task', 'max_gate_rounds',
  'gate_rounds_used', 'heartbeat_timeout_min', 'max_infra_retries',
]);

const FORBIDDEN_PATHS = new Set(['plan_id', 'last_applied_event_id', 'updated', 'version']);
const ITEM_LIST_PATH_RE = /^(tasks\[[^\]]+\])\.(depends_on|areas|resets)$/;

function assertEditablePath(pathExpr) {
  if (FORBIDDEN_PATHS.has(pathExpr) || /^(tasks|blockers)\[[^\]]+\]\.id$/.test(pathExpr)) {
    refused('forbidden_path', `apply-state never edits identity or system fields: ${pathExpr}`);
  }
}

function parseListValue(pathExpr, raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    malformed('bad_edits', `a list value is not valid JSON: ${err.message}`);
  }
  if (!Array.isArray(parsed)) malformed('bad_edits', 'a list value must be a JSON array');
  const match = ITEM_LIST_PATH_RE.exec(pathExpr);
  if (!match) {
    malformed('bad_edits', 'a JSON array is valid only for tasks[id=...].depends_on/areas/resets');
  }
  if (match[2] === 'resets') assertResetsList(pathExpr, parsed);
  else assertStringList(pathExpr, parsed);
  return parsed;
}

function parseSetPayload(value) {
  const split = splitPathValue(value, false);
  if (split.path === '' || split.raw === null) malformed('bad_edits', '--set expects <path>=<value>');
  const pathExpr = split.path;
  const raw = split.raw;
  if (ITEM_LIST_PATH_RE.test(pathExpr)) {
    if (raw === 'null') return { path: pathExpr, kind: 'set-list', values: [] };
    if (raw.startsWith('[')) {
      return { path: pathExpr, kind: 'set-list', values: parseListValue(pathExpr, raw) };
    }
    malformed('bad_edits', 'a task list field requires a JSON array or null');
  }
  if (raw === 'null') return { path: pathExpr, kind: 'set-null', reason: null };
  return { path: pathExpr, kind: 'set', raw };
}

function parseBumpPayload(value) {
  const split = splitPathValue(value, true);
  const pathExpr = split.path;
  const raw = split.raw === null ? '1' : split.raw;
  if (!/^[+-]?\d+$/.test(raw)) malformed('bad_value', `--bump requires an integer step: ${raw}`);
  const step = Number(raw);
  if (!Number.isSafeInteger(step)) malformed('bad_value', `--bump step is out of range: ${raw}`);
  return { path: pathExpr, step };
}

function collectApplyOps(a) {
  const ops = [];
  let pendingAppend = null;
  for (const token of a.order) {
    const flag = token.flag;
    if (flag === '--set') {
      const parsed = parseSetPayload(token.value);
      assertEditablePath(parsed.path);
      ops.push(parsed);
    } else if (flag === '--setnull') {
      assertEditablePath(token.value);
      ops.push({ path: token.value, kind: 'set-null', reason: null });
    } else if (flag === '--reason') {
      const previous = ops[ops.length - 1];
      if (!previous || previous.kind !== 'set-null') {
        refused('unknown_argument', '--reason must follow --setnull (or --set <path>=null)');
      }
      previous.reason = token.value;
    } else if (flag === '--bump') {
      const parsed = parseBumpPayload(token.value);
      assertEditablePath(parsed.path);
      ops.push({ path: parsed.path, kind: 'bump', step: parsed.step });
    } else if (flag === '--append') {
      if (pendingAppend) refused('missing_argument', '--append requires --item');
      pendingAppend = { path: token.value, kind: 'append', item: null };
      ops.push(pendingAppend);
    } else if (flag === '--item') {
      if (!pendingAppend) refused('unknown_argument', '--item must follow --append');
      pendingAppend.item = token.value;
      pendingAppend = null;
    } else if (flag === '--remove') {
      ops.push({ path: token.value, kind: 'remove' });
    }
  }
  if (pendingAppend && pendingAppend.item === null) {
    refused('missing_argument', '--append requires --item');
  }
  if (ops.length === 0) refused('missing_argument', 'apply-state requires at least one state edit');
  return ops;
}

function applyBump(doc, pathExpr, step) {
  const old = getPath(doc, pathExpr);
  if (!Number.isSafeInteger(old) || old < 0) {
    malformed('bad_value', `--bump target is not a non-negative integer: ${pathExpr}`);
  }
  const value = old + step;
  if (!Number.isSafeInteger(value) || value < 0) {
    malformed('bad_value', `bump result is out of range: ${pathExpr}`);
  }
  return { doc: editDoc(doc, [{ op: 'set', path: pathExpr, value }]).doc, value };
}

function resolveSetValue(doc, pathExpr, raw) {
  const current = getPath(doc, pathExpr);
  const leaf = pathExpr.split('.').pop().replace(/\[[^\]]*\]$/, '');
  const numeric = typeof current === 'number' || NUMERIC_FIELDS.has(leaf);
  if (!numeric) return raw;
  if (/^0\d+$/.test(raw)) malformed('bad_value', `a numeric value must not have a leading zero: ${raw}`);
  if (!/^(0|[1-9]\d*)$/.test(raw)) malformed('bad_value', `a numeric field requires a non-negative integer: ${pathExpr}`);
  const number = Number(raw);
  if (!Number.isSafeInteger(number)) malformed('bad_value', `a numeric value is out of range: ${raw}`);
  return number;
}

function applyUserOp(doc, op, eventId, ts) {
  if (op.kind === 'set-list') {
    const match = ITEM_LIST_PATH_RE.exec(op.path);
    const parentPath = match[1];
    const current = getPath(doc, parentPath);
    if (!isPlainObject(current)) refused('no_target', `list target item was not found: ${parentPath}`);
    const changed = { ...current, [match[2]]: op.values };
    const normalized = normalizeTaskItem(changed);
    const edit = { op: 'replace', path: parentPath, item: normalized };
    return {
      doc: editDoc(doc, [edit]).doc,
      applied: { op: 'set', path: op.path, value: op.values },
      logged: edit,
    };
  }
  if (op.kind === 'set') {
    const value = op.raw === undefined ? op.value : resolveSetValue(doc, op.path, op.raw);
    if (op.path === 'plan_base' && value !== null && !isFullGitHash(value)) {
      malformed('bad_value', `plan_base must be a full 40-character git hash: ${String(value)}`);
    }
    const edit = { op: 'set', path: op.path, value };
    if (op.path === 'blocked_from') edit.allowInsert = true;
    if (op.reason) edit.reason = op.reason;
    const applied = { op: 'set', path: op.path, value };
    if (op.reason) applied.reason = op.reason;
    return { doc: editDoc(doc, [edit]).doc, applied, logged: applied };
  }
  if (op.kind === 'set-null') {
    const edit = { op: 'set-null', path: op.path };
    if (op.path === 'blocked_from') edit.allowInsert = true;
    if (op.reason) edit.reason = op.reason;
    const applied = { op: 'set-null', path: op.path };
    if (op.reason) applied.reason = op.reason;
    return { doc: editDoc(doc, [edit]).doc, applied, logged: applied };
  }
  if (op.kind === 'bump') {
    const result = applyBump(doc, op.path, op.step);
    const logged = { op: 'bump', path: op.path };
    if (op.step !== 1) logged.n = op.step;
    return {
      doc: result.doc,
      applied: { op: 'set', path: op.path, value: result.value },
      logged,
    };
  }
  if (op.kind === 'append') {
    if (op.path !== 'tasks' && op.path !== 'blockers') {
      refused('no_target', `--append supports only "tasks" or "blockers": ${op.path}`);
    }
    let item;
    try {
      item = JSON.parse(op.item);
    } catch (err) {
      malformed('bad_item', `--item is not valid JSON: ${err.message}`);
    }
    const normalized = normalizeItem(op.path, item, { eventId, ts });
    const edit = { op: 'append', path: op.path, item: normalized };
    return {
      doc: editDoc(doc, [edit]).doc,
      applied: edit,
      logged: edit,
    };
  }
  if (op.kind === 'remove') {
    const edit = { op: 'remove', path: op.path };
    return { doc: editDoc(doc, [edit]).doc, applied: edit, logged: edit };
  }
  malformed('bad_edits', `unsupported edit operation: ${String(op.kind)}`);
}

function buildAppliedState(doc, ops, eventId, ts) {
  const applied = [];
  const logged = [];
  let current = doc;
  for (const op of ops) {
    const result = applyUserOp(current, op, eventId, ts);
    current = result.doc;
    applied.push(result.applied);
    logged.push(result.logged);
  }
  return { doc: current, applied, logged };
}

// --- state-write builder -------------------------------------------------------

function parseFromJson(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch (err) {
    malformed('bad_value', `--from is not valid JSON: ${err.message}`);
  }
  if (!isPlainObject(parsed)) malformed('bad_value', '--from must be a JSON object');
  for (const key of ['version', 'updated', 'last_applied_event_id']) {
    if (Object.prototype.hasOwnProperty.call(parsed, key)) {
      malformed('bad_value', `--from must not carry "${key}"; the script writes it`);
    }
  }
  for (const key of Object.keys(parsed)) {
    if (!STATE_INPUT_FIELDS.has(key)) malformed('unknown_item_field', `unknown state field: ${key}`);
  }
  return parsed;
}

function scalarEdit(pathExpr, value) {
  if (value === null) return { op: 'set-null', path: pathExpr };
  return { op: 'set', path: pathExpr, value };
}

function pushScalarEdits(edits, pathExpr, value) {
  if (value === undefined) return;
  if (value !== null && typeof value !== 'string' && !Number.isSafeInteger(value)) {
    malformed('bad_value', `"${pathExpr}" must be a scalar`);
  }
  edits.push(scalarEdit(pathExpr, value));
}

function nestedValue(obj, pathExpr) {
  let current = obj;
  for (const part of pathExpr.split('.')) {
    if (!isPlainObject(current) || !Object.prototype.hasOwnProperty.call(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

function validateFromFields(from) {
  for (const pathExpr of REQUIRED_FROM_PATHS) {
    const value = nestedValue(from, pathExpr);
    if (value === undefined || value === null || value === '') {
      malformed('bad_from', `--from is missing the mandatory field "${pathExpr}"`);
    }
    if (REQUIRED_STRING_PATHS.has(pathExpr) && typeof value !== 'string') {
      malformed('bad_from', `"${pathExpr}" must be a string`);
    }
    if (REQUIRED_INTEGER_PATHS.has(pathExpr) && (!Number.isSafeInteger(value) || value < 0)) {
      malformed('bad_from', `"${pathExpr}" must be a non-negative integer`);
    }
  }
  if (from.plan_id !== undefined && typeof from.plan_id !== 'string') {
    malformed('bad_from', '"plan_id" must be a string');
  }
  for (const pathExpr of ['paused_from', 'planning_ref', 'plan_base', 'blocked_from']) {
    const value = nestedValue(from, pathExpr);
    if (value !== undefined && value !== null && typeof value !== 'string') {
      malformed('bad_from', `"${pathExpr}" must be a string or null`);
    }
  }
  const blockedFrom = nestedValue(from, 'blocked_from');
  if (blockedFrom !== undefined && blockedFrom !== null) {
    if (!['RUNNING', 'GATE', 'PLANNING', 'PLANNED'].includes(blockedFrom)) {
      malformed('bad_from', '"blocked_from" must be RUNNING|GATE|PLANNING|PLANNED or null');
    }
    if (from.status !== 'BLOCKED') {
      malformed('bad_from', '"blocked_from" applies only to a BLOCKED cycle');
    }
  }
  if (from.precondition_cycles !== undefined && from.precondition_cycles !== null
    && (!Array.isArray(from.precondition_cycles)
      || from.precondition_cycles.some((entry) => typeof entry !== 'string'))) {
    malformed('bad_from', '"precondition_cycles" must be a list of strings or null');
  }
  const remote = nestedValue(from, 'integration.remote');
  if (remote !== undefined && remote !== null && typeof remote !== 'string') {
    malformed('bad_from', '"integration.remote" must be a string or null');
  }
}

function buildStateCreate(from, plan, ts) {
  validateFromFields(from);
  const edits = [];
  const planId = from.plan_id === undefined ? plan : from.plan_id;
  if (planId !== plan) malformed('bad_value', `plan_id "${String(planId)}" differs from --plan ${plan}`);
  edits.push({ op: 'set', path: 'plan_id', value: plan });

  for (const key of STATE_SCALARS) {
    if (key === 'plan_id') continue;
    pushScalarEdits(edits, key, from[key]);
  }
  for (const key of STATE_LISTS) {
    if (!Object.prototype.hasOwnProperty.call(from, key)) continue;
    if (from[key] === null) continue;
    for (const entry of from[key]) edits.push({ op: 'append', path: key, item: entry });
  }
  for (const [key, fields] of Object.entries(STATE_MAPS)) {
    const value = from[key];
    if (value === undefined) continue;
    if (!isPlainObject(value)) malformed('bad_from', `"${key}" must be a map`);
    for (const nested of Object.keys(value)) {
      if (!fields.includes(nested)) malformed('unknown_item_field', `unknown field "${key}.${nested}"`);
    }
    for (const field of fields) {
      const fieldValue = value[field];
      if (fieldValue === undefined) continue;
      if (key === 'budget' && fieldValue !== null
        && (!Number.isSafeInteger(fieldValue) || fieldValue < 0)) {
        malformed('bad_from', `"budget.${field}" must be a non-negative integer`);
      }
      if (key === 'git_templates' && fieldValue !== null && typeof fieldValue !== 'string') {
        malformed('bad_from', `"git_templates.${field}" must be a string`);
      }
      if (key === 'integration' && field === 'strategy' && typeof fieldValue !== 'string') {
        malformed('bad_from', '"integration.strategy" must be a string');
      }
      pushScalarEdits(edits, `${key}.${field}`, fieldValue);
    }
  }
  if (from.tasks !== undefined) {
    if (!Array.isArray(from.tasks)) malformed('bad_from', '"tasks" must be a list');
    for (const item of from.tasks) {
      edits.push({ op: 'append', path: 'tasks', item: normalizeTaskItem(item) });
    }
  }
  if (from.blockers !== undefined) {
    if (!Array.isArray(from.blockers)) malformed('bad_from', '"blockers" must be a list');
    for (const item of from.blockers) {
      const normalized = normalizeBlockerItem(item, { ts });
      if (normalized.event_id === null) {
        malformed('bad_item', 'a blocker at state creation requires an event_id');
      }
      edits.push({ op: 'append', path: 'blockers', item: normalized });
    }
  }
  for (const [pathExpr, reason] of Object.entries(STATE_NULL_REASONS)) {
    const head = pathExpr.split('.')[0];
    const present = Object.prototype.hasOwnProperty.call(from, head);
    if (!present) edits.push({ op: 'set-null', path: pathExpr, reason });
  }
  edits.push({ op: 'set', path: 'last_applied_event_id', value: 0 });
  edits.push({ op: 'set', path: 'updated', value: ts });
  return editDoc(parseDoc('', KIND.STATE), edits, { canonical: true }).text;
}

// --- commands: append ----------------------------------------------------------

function appendLogOnly(a, ctx, { stateUnreadable = false, parseReason = null, tailLost = false, minId = 0 } = {}) {
  const logPath = logFile(ctx.repo, a.plan);
  const logText = loadLogText(logPath);
  const scan = scanLog(logText);
  const base = Math.max(scan.maxAll ?? 0, minId);
  const eventId = nextEventId({ last_applied_event_id: base, log: logText, strict_uniqueness: true });
  const ts = utcNow();
  const detail = detailOf(a.detail);
  const subject = a.task ?? 'loop';
  const line = formatLogLine({ event_id: eventId, ts, subject, event: a.event, detail });
  const flags = {
    ...(stateUnreadable ? { state_unreadable: true, state_reason: parseReason } : {}),
    ...(tailLost ? { tail_lost: true } : {}),
  };
  if (a.dryRun) {
    return {
      command: 'append', journal: 'log', plan: a.plan, event_id: eventId, event: a.event,
      subject, ts, ...flags, dry_run: true, would: `append ${line}`,
    };
  }
  appendLine(logPath, line);
  verifyLogTail(logPath, { event_id: eventId, event: a.event });
  return {
    command: 'append', journal: 'log', plan: a.plan, event_id: eventId, event: a.event,
    subject, ts, state: null, ...flags,
  };
}

function cmdAppend(a, ctx) {
  const journal = a.journal ?? 'log';
  if (!JOURNALS.has(journal)) refused('bad_journal', '--journal must be log or loop-log');
  if (journal === 'loop-log') {
    if (a.task !== undefined) {
      refused('unknown_argument', '--task is the log.md subject; loop-log uses --subject with a plan or batch id');
    }
    const subjectKind = a.subjectKind ?? 'plan';
    if (!SUBJECT_KINDS.has(subjectKind)) {
      refused('bad_subject_kind', '--subject-kind must be plan or batch');
    }
    const subject = a.subject ?? a.plan;
    assertLoopSubject(subject, subjectKind);
    if (!LOOP_EVENTS.has(a.event)) {
      refused('unknown_event', `event is not in the closed loop-log list: ${a.event}`);
    }
    const ts = utcNow();
    const detail = detailOf(a.detail);
    const line = formatLoopLine({
      ts, plan_id: subject, event: a.event, detail, subject_kind: subjectKind,
    });
    if (a.dryRun) {
      return {
        command: 'append', journal: 'loop-log', plan: a.plan, event: a.event, subject, ts,
        event_id: null, dry_run: true, would: `append ${line}`,
      };
    }
    const file = loopLogFile(ctx.repo);
    appendLine(file, line);
    verifyLoopTail(file, { event: a.event });
    return {
      command: 'append', journal: 'loop-log', plan: a.plan, event: a.event, subject, ts,
    };
  }

  if (a.subject !== undefined) {
    refused('unknown_argument', '--subject is only valid with --journal loop-log');
  }
  if (a.subjectKind !== undefined) {
    refused('unknown_argument', '--subject-kind is only valid with --journal loop-log');
  }
  if (!LOG_EVENTS.has(a.event)) {
    refused('unknown_event', `event is not in the closed log.md list: ${a.event}`);
  }
  const statePath = stateFile(ctx.repo, a.plan);
  let state;
  try {
    state = readStateDoc(statePath);
  } catch (err) {
    if (err instanceof ScriptError && err.kind === KINDS.MALFORMED && a.event === 'RECOVERY_FAILED') {
      return appendLogOnly(a, ctx, { stateUnreadable: true, parseReason: err.reason });
    }
    throw err;
  }
  const logPath = logFile(ctx.repo, a.plan);
  const logText = loadLogText(logPath);
  const scan = scanLog(logText);
  const entries = scan.entries;
  const logMax = scan.maxAll;
  const lastApplied = state.data.last_applied_event_id ?? 0;
  const pending = pendingEntries(entries, lastApplied);
  if (pending.length > 0) {
    refused('incomplete_state', `the log has pending event ids: ${pending.map((e) => e.event_id).join(', ')}; run check/recover first`);
  }
  if (lastApplied > (logMax ?? 0)) {
    if (a.event === 'RECOVERY_FAILED') {
      return appendLogOnly(a, ctx, { tailLost: true, minId: lastApplied });
    }
    refused('inconsistent_state', `last_applied_event_id ${lastApplied} is beyond the last log id ${logMax}; the log tail is lost`);
  }
  const eventId = nextEventId({ last_applied_event_id: logMax ?? 0, log: logText, strict_uniqueness: true });
  const ts = utcNow();
  const detail = detailOf(a.detail);
  const subject = a.task ?? 'loop';
  const line = formatLogLine({ event_id: eventId, ts, subject, event: a.event, detail });
  const nextState = editDoc(state.doc, [
    { op: 'set', path: 'last_applied_event_id', value: eventId },
    { op: 'set', path: 'updated', value: ts },
  ]);
  if (a.dryRun) {
    return {
      command: 'append', journal: 'log', plan: a.plan, event_id: eventId, event: a.event,
      subject, ts, dry_run: true, would: `append ${line} and bump state.yaml`,
    };
  }
  appendLine(logPath, line);
  writeState(statePath, nextState.text);
  verifyLogTail(logPath, { event_id: eventId, event: a.event });
  verifyState(statePath, nextState.text, eventId);
  return {
    command: 'append', journal: 'log', plan: a.plan, event_id: eventId, event: a.event,
    subject, ts, state: { last_applied_event_id: eventId, updated: ts },
  };
}

// --- commands: apply-state -----------------------------------------------------

function cmdApplyState(a, ctx) {
  if (!LOG_EVENTS.has(a.event)) {
    refused('unknown_event', `event is not in the closed log.md list: ${a.event}`);
  }
  const ops = collectApplyOps(a);
  const statePath = stateFile(ctx.repo, a.plan);
  const state = readStateDoc(statePath);
  const logPath = logFile(ctx.repo, a.plan);
  const logText = loadLogText(logPath);
  const scan = scanLog(logText);
  const entries = scan.entries;
  const logMax = scan.maxAll;
  const lastApplied = state.data.last_applied_event_id ?? 0;
  const pending = pendingEntries(entries, lastApplied);
  if (pending.length > 0) {
    refused('incomplete_state', `the log has pending event ids: ${pending.map((e) => e.event_id).join(', ')}; run check/recover first`);
  }
  if (lastApplied > (logMax ?? 0)) {
    refused('inconsistent_state', `last_applied_event_id ${lastApplied} is beyond the last log id ${logMax}; the log tail is lost`);
  }
  const eventId = nextEventId({ last_applied_event_id: logMax ?? 0, log: logText, strict_uniqueness: true });
  const ts = utcNow();
  const built = buildAppliedState(state.doc, ops, eventId, ts);
  const nextState = editDoc(built.doc, [
    { op: 'set', path: 'last_applied_event_id', value: eventId },
    { op: 'set', path: 'updated', value: ts },
  ]);
  const subject = a.task ?? 'loop';
  const baseDetail = detailOf(a.detail);
  const detail = `${baseDetail}${opsSuffix(built.logged)}`;
  const line = formatLogLine({ event_id: eventId, ts, subject, event: a.event, detail });
  const echoed = {
    last_applied_event_id: eventId,
    updated: ts,
  };
  for (const edit of built.applied) {
    if (edit.path !== undefined) echoed[edit.path] = getPath(nextState.doc, edit.path);
  }
  if (a.dryRun) {
    return {
      command: 'apply-state', plan: a.plan, event_id: eventId, event: a.event, subject, ts,
      edits_applied: built.applied, state: echoed, dry_run: true,
      would: `append ${line} and write state.yaml`,
    };
  }
  appendLine(logPath, line);
  writeState(statePath, nextState.text);
  verifyLogTail(logPath, { event_id: eventId, event: a.event });
  verifyState(statePath, nextState.text, eventId);
  return {
    command: 'apply-state', plan: a.plan, event_id: eventId, event: a.event, subject, ts,
    edits_applied: built.applied, state: echoed,
  };
}

// --- commands: state-write -----------------------------------------------------

function cmdStateWrite(a, ctx) {
  const statePath = stateFile(ctx.repo, a.plan);
  if (fs.existsSync(statePath)) refused('state_exists', `state.yaml already exists: ${statePath}`);
  const dir = executionDir(ctx.repo, a.plan);
  if (!dirExists(dir)) failed('fs_error', `the cycle directory does not exist: ${dir}`);
  const from = parseFromJson(a.from);
  const ts = utcNow();
  const text = buildStateCreate(from, a.plan, ts);
  if (a.dryRun) {
    return {
      command: 'state-write', plan: a.plan, created: false, updated: ts, dry_run: true,
      would: `create state.yaml (${text.length} bytes)`,
    };
  }
  writeState(statePath, text);
  verifyState(statePath, text, 0);
  return { command: 'state-write', plan: a.plan, created: true, updated: ts };
}

// --- commands: check -----------------------------------------------------------

function entryDefects(entries) {
  const defects = [];
  const seen = new Map();
  for (const entry of entries) {
    if (seen.has(entry.event_id)) {
      defects.push({ kind: 'duplicate_id', line_no: entry.line_no, event_id: entry.event_id });
    } else {
      seen.set(entry.event_id, entry.line_no);
    }
  }
  const ids = [...seen.keys()].sort((x, y) => x - y);
  for (let i = 1; i < ids.length; i++) {
    if (ids[i] - ids[i - 1] > 1) {
      defects.push({ kind: 'id_gap', from: ids[i - 1], to: ids[i], missing: ids[i] - ids[i - 1] - 1 });
    }
  }
  return defects;
}

/**
 * `worktrees_root` is legal as null while the cycle is PLANNED (or BLOCKED from
 * PLANNING/PLANNED); it becomes mandatory from RUNNING on and for a BLOCKED cycle
 * from RUNNING/GATE (state-schema.md, section 3).
 */
function rootRequired(data, entries) {
  if (data.status === 'RUNNING' || data.status === 'GATE' || data.status === 'PAUSED') return true;
  if (data.status === 'BLOCKED') {
    const origin = data.blocked_from ?? blockedOriginFromEntries(entries);
    if (origin === 'PLANNING' || origin === 'PLANNED') return false;
    return true;
  }
  return false;
}

function missingStateFields(data, entries) {
  const missing = [];
  for (const pathExpr of REQUIRED_STATE_PATHS) {
    if (pathExpr === 'worktrees_root' && !rootRequired(data, entries)) continue;
    const value = nestedValue(data, pathExpr);
    if (value === undefined || value === null || value === '') missing.push(pathExpr);
  }
  return missing;
}

function blockedOriginFromEntries(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.event !== 'TRANSITION' || entry.subject !== 'loop') continue;
    if (!/→BLOCKED\b/.test(entry.detail ?? '')) continue;
    const match = /(?:^|\s)([A-Z]+)→BLOCKED\b/.exec(entry.detail ?? '');
    if (match) return match[1];
  }
  return null;
}

/**
 * Status/field consistency of cycle-level `blocked_from` (stage 2, decision 12.2).
 * A legacy file without the field is not inconsistent when the log still carries
 * the `<STATUS>→BLOCKED` origin: the fact becomes an INFO warning and the reader
 * falls back to the log. An explicit value that disagrees with the log, or an
 * explicit null on BLOCKED, is a recovery defect.
 */
function blockedFromFacts(data, hasField, entries) {
  const defects = [];
  const warnings = [];
  const allowed = new Set(['RUNNING', 'GATE', 'PLANNING', 'PLANNED']);
  if (data.blocked_from !== null && !allowed.has(data.blocked_from)) {
    defects.push({ kind: 'bad_blocked_from', value: data.blocked_from });
  }
  const logOrigin = blockedOriginFromEntries(entries);
  if (data.status === 'BLOCKED') {
    if (!hasField) {
      if (logOrigin !== null) {
        warnings.push({ line_no: null, flag: 'blocked_from_missing_legacy', value: logOrigin });
      } else {
        defects.push({ kind: 'blocked_from_unresolved', status: data.status });
      }
    } else if (data.blocked_from === null) {
      defects.push({
        kind: 'blocked_from_mismatch', status: data.status,
        blocked_from: null, log_origin: logOrigin,
      });
    } else if (logOrigin !== null && logOrigin !== data.blocked_from) {
      defects.push({
        kind: 'blocked_from_mismatch', status: data.status,
        blocked_from: data.blocked_from, log_origin: logOrigin,
      });
    }
  } else if (data.blocked_from !== null) {
    defects.push({
      kind: 'blocked_from_mismatch', status: data.status, blocked_from: data.blocked_from,
    });
  }
  return { defects, warnings };
}

function stateCrossDefects(data, logIds) {
  const defects = [];
  if (!CYCLE_STATUSES.has(data.status)) {
    defects.push({ kind: 'bad_status', scope: 'cycle', value: data.status });
  }
  const retryCap = data.budget?.max_infra_retries;
  if (retryCap !== null && (!Number.isSafeInteger(retryCap) || retryCap < 0)) {
    defects.push({ kind: 'bad_max_infra_retries', value: retryCap });
  }
  const taskIds = new Set();
  for (const task of data.tasks) {
    if (task.id === null || task.id === '') {
      defects.push({ kind: 'bad_task_id', value: task.id });
    } else if (taskIds.has(task.id)) {
      defects.push({ kind: 'duplicate_task_id', task: task.id });
    } else {
      taskIds.add(task.id);
    }
    if (!TASK_STATUSES.has(task.status)) {
      defects.push({ kind: 'bad_status', scope: 'task', task: task.id, value: task.status });
    }
  }
  for (const blocker of data.blockers) {
    if (!BLOCKER_CATEGORIES.has(blocker.category)) {
      defects.push({ kind: 'bad_category', blocker: blocker.id, value: blocker.category });
    }
    if (!logIds.has(blocker.event_id)) {
      defects.push({ kind: 'blocker_event_missing', blocker: blocker.id, event_id: blocker.event_id });
    }
    if (blocker.task !== 'loop' && !taskIds.has(blocker.task)) {
      defects.push({ kind: 'blocker_task_missing', blocker: blocker.id, task: blocker.task });
    }
  }
  return defects;
}

function cmdCheck(a, ctx) {
  const statePath = stateFile(ctx.repo, a.plan);
  const stateText = readText(statePath, { allowMissing: true });
  if (stateText === null) refused('no_state', `state.yaml not found: ${statePath}`);
  const logPath = logFile(ctx.repo, a.plan);
  const logText = loadLogText(logPath);
  const report = validateLog(logText);
  const scan = scanLog(logText);
  const entries = scan.entries;
  const logMax = scan.maxValid;
  const logMaxAll = scan.maxAll;
  const defects = damagedDefects(report);
  defects.push(...entryDefects(entries));
  const warnings = report.flags.map((flag) => ({
    line_no: flag.line_no, flag: flag.reason, value: flag.value,
  }));

  let data = null;
  let unreadable = null;
  try {
    data = readData(KIND.STATE, stateText);
  } catch (err) {
    if (!(err instanceof ScriptError)) throw err;
    unreadable = err;
  }

  let pending = [];
  let lastApplied = null;
  let verdict;
  if (unreadable) {
    verdict = 'unreadable';
    defects.push({ kind: 'state_unreadable', reason: unreadable.reason, detail: unreadable.detail });
  } else {
    lastApplied = data.last_applied_event_id ?? 0;
    for (const pathExpr of missingStateFields(data, entries)) {
      defects.push({ kind: 'missing_field', path: pathExpr });
    }
    let stateDoc = null;
    try {
      stateDoc = parseDoc(stateText, KIND.STATE);
    } catch { /* readData already classified the format */ }
    const hasBlockedFrom = stateDoc !== null && stateDoc.root.entries.has('blocked_from');
    const blocked = blockedFromFacts(data, hasBlockedFrom, entries);
    defects.push(...blocked.defects);
    warnings.push(...blocked.warnings);
    if (report.damaged.length > 0 && entries.length === 0) {
      verdict = 'unreadable';
      defects.push({ kind: 'log_unreadable', damaged: report.damaged.length });
    } else {
      if (lastApplied > (logMaxAll ?? 0)) {
        defects.push({
          kind: 'log_lost_tail', last_applied_event_id: lastApplied, last_log_event_id: logMax,
        });
      }
      const logIds = new Set(entries.map((entry) => entry.event_id));
      defects.push(...stateCrossDefects(data, logIds));
      pending = pendingEntries(entries, lastApplied).map((entry) => ({
        event_id: entry.event_id, subject: entry.subject, event: entry.event, ts: entry.ts,
      }));
      const structural = defects.some((defect) => defect.kind !== 'damaged');
      if (structural) verdict = 'inconsistent';
      else if (pending.length > 0) verdict = 'incomplete';
      else if (defects.length > 0) verdict = 'inconsistent';
      else verdict = 'consistent';
    }
  }
  return {
    command: 'check',
    plan: a.plan,
    consistent: verdict === 'consistent',
    verdict,
    last_applied_event_id: lastApplied,
    last_log_event_id: logMax,
    pending,
    defects,
    warnings,
  };
}

// --- commands: recover ---------------------------------------------------------

function replayPending(stateDoc, pending) {
  let doc = stateDoc;
  for (const entry of pending) {
    const ops = readOps(entry.detail);
    if (!ops) malformed('undecidable', `event ${entry.event_id} has no machine-readable ops suffix`);
    for (const op of ops) {
      if (!isPlainObject(op) || typeof op.op !== 'string' || typeof op.path !== 'string') {
        malformed('bad_edits', `event ${entry.event_id} carries an invalid edit`);
      }
      if (op.op === 'bump') {
        const step = op.n === undefined ? 1 : op.n;
        doc = applyBump(doc, op.path, step).doc;
      } else if (['set', 'set-null', 'append', 'remove', 'replace'].includes(op.op)) {
        const edit = op.path === 'blocked_from' ? { ...op, allowInsert: true } : op;
        doc = editDoc(doc, [edit]).doc;
      } else {
        malformed('bad_edits', `event ${entry.event_id} carries an unknown edit operation: ${op.op}`);
      }
    }
  }
  return doc;
}

function pendingOpsState(pending) {
  for (const entry of pending) {
    if (!readOps(entry.detail)) return 'missing';
  }
  return 'present';
}

function rollbackDetail(ids, reason) {
  const base = reason && reason !== '-' ? `rolled back: ${ids.join(', ')} | reason: ${reason}` : `rolled back: ${ids.join(', ')}`;
  return assertSingleLine(base, 'recover detail');
}

function finishRebuild(a, statePath, replayDoc, ts, ids) {
  const lastId = ids[ids.length - 1];
  const finalDoc = editDoc(replayDoc, [
    { op: 'set', path: 'last_applied_event_id', value: lastId },
    { op: 'set', path: 'updated', value: ts },
  ]);
  if (a.dryRun) {
    return {
      command: 'recover', plan: a.plan, mode: 'rebuild', pending: ids, event_id: lastId,
      events_added: 0, updated: ts, dry_run: true,
      would: `apply ${ids.length} pending event(s) to state.yaml`,
    };
  }
  writeState(statePath, finalDoc.text);
  verifyState(statePath, finalDoc.text, lastId);
  return {
    command: 'recover', plan: a.plan, mode: 'rebuild', pending: ids,
    event_id: lastId, events_added: 0,
    state: { last_applied_event_id: lastId, updated: ts },
  };
}

function finishPendingRollback(a, statePath, stateDoc, ts, lastPending, ids) {
  const finalDoc = editDoc(stateDoc, [
    { op: 'set', path: 'last_applied_event_id', value: lastPending.event_id },
    { op: 'set', path: 'updated', value: ts },
  ]);
  if (a.dryRun) {
    return {
      command: 'recover', plan: a.plan, mode: 'rollback', pending: ids,
      event_id: lastPending.event_id, events_added: 0, dry_run: true,
      would: `complete the pending ROLLBACK ${lastPending.event_id}`,
    };
  }
  writeState(statePath, finalDoc.text);
  verifyState(statePath, finalDoc.text, lastPending.event_id);
  return {
    command: 'recover', plan: a.plan, mode: 'rollback', pending: ids,
    event_id: lastPending.event_id, events_added: 0,
    state: { last_applied_event_id: lastPending.event_id, updated: ts },
  };
}

function finishRollback(a, logPath, statePath, stateDoc, ts, detail, ids, logMax, logText) {
  const rollbackId = nextEventId({ last_applied_event_id: logMax ?? 0, log: logText, strict_uniqueness: true });
  const rollback = formatLogLine({
    event_id: rollbackId, ts, subject: 'loop', event: 'ROLLBACK',
    detail: rollbackDetail(ids, detail),
  });
  const finalDoc = editDoc(stateDoc, [
    { op: 'set', path: 'last_applied_event_id', value: rollbackId },
    { op: 'set', path: 'updated', value: ts },
  ]);
  if (a.dryRun) {
    return {
      command: 'recover', plan: a.plan, mode: 'rollback', pending: ids, event_id: rollbackId,
      events_added: 1, dry_run: true, would: `append ${rollback} and bump state.yaml`,
    };
  }
  appendLine(logPath, rollback);
  writeState(statePath, finalDoc.text);
  verifyLogTail(logPath, { event_id: rollbackId, event: 'ROLLBACK' });
  verifyState(statePath, finalDoc.text, rollbackId);
  return {
    command: 'recover', plan: a.plan, mode: 'rollback', pending: ids,
    event_id: rollbackId, events_added: 1,
    state: { last_applied_event_id: rollbackId, updated: ts },
  };
}

function cmdRecover(a, ctx) {
  if (a.mode !== undefined && !RECOVER_MODES.has(a.mode)) {
    refused('bad_mode', '--mode must be rebuild or rollback');
  }
  const statePath = stateFile(ctx.repo, a.plan);
  let state;
  try {
    state = readStateDoc(statePath);
  } catch (err) {
    if (err instanceof ScriptError && err.kind === KINDS.MALFORMED) {
      refused('state_unreadable', `${err.reason}: ${err.detail}; route: RECOVERY_FAILED`);
    }
    throw err;
  }
  const logPath = logFile(ctx.repo, a.plan);
  const logText = loadLogText(logPath);
  const report = validateLog(logText);
  const scan = scanLog(logText);
  const entries = scan.entries;
  const logMax = scan.maxAll;
  const lastApplied = state.data.last_applied_event_id ?? 0;
  const pending = pendingEntries(entries, lastApplied);
  if (pending.length === 0) {
    const defects = damagedDefects(report);
    for (const pathExpr of missingStateFields(state.data, entries)) {
      defects.push({ kind: 'missing_field', path: pathExpr });
    }
    const hasBlockedFrom = state.doc.root.entries.has('blocked_from');
    defects.push(...blockedFromFacts(state.data, hasBlockedFrom, entries).defects);
    if (lastApplied > (logMax ?? 0)) {
      defects.push({
        kind: 'log_lost_tail', last_applied_event_id: lastApplied, last_log_event_id: scan.maxValid,
      });
    }
    if (defects.length > 0) {
      return {
        command: 'recover', plan: a.plan, mode: null, verdict: 'inconsistent',
        consistent: false, pending: [], events_added: 0, defects,
        state: { last_applied_event_id: lastApplied, updated: state.data.updated },
        ...(a.dryRun ? { dry_run: true } : {}),
      };
    }
    return {
      command: 'recover', plan: a.plan, mode: null, verdict: 'consistent',
      pending: [], events_added: 0,
      state: { last_applied_event_id: lastApplied, updated: state.data.updated },
      ...(a.dryRun ? { dry_run: true } : {}),
    };
  }
  const ids = pending.map((entry) => entry.event_id);
  let mode = a.mode;
  let replayDoc = null;
  if (mode !== 'rollback') {
    if (pendingOpsState(pending) === 'missing') {
      refused('undecidable', `pending events without ops=: ${ids.join(', ')}; choose an explicit --mode rollback or route RECOVERY_FAILED`);
    }
    try {
      replayDoc = replayPending(state.doc, pending);
      if (mode === undefined) mode = 'rebuild';
    } catch (err) {
      if (mode === 'rebuild') throw err;
      if (!(err instanceof ScriptError)) throw err;
      mode = 'rollback';
    }
  }
  const ts = utcNow();
  const detail = detailOf(a.detail);
  if (mode === 'rebuild') return finishRebuild(a, statePath, replayDoc, ts, ids);
  const lastPending = pending[pending.length - 1];
  if (lastPending.event === 'ROLLBACK') {
    return finishPendingRollback(a, statePath, state.doc, ts, lastPending, ids);
  }
  return finishRollback(a, logPath, statePath, state.doc, ts, detail, ids, logMax, logText);
}

// --- commands: marker ----------------------------------------------------------

function readMarker(file) {
  const text = readText(file, { allowMissing: true });
  if (text === null) return null;
  let marker;
  try {
    marker = JSON.parse(text);
  } catch (err) {
    malformed('bad_marker', `command-launch.marker is not valid JSON: ${err.message}`);
  }
  if (!isPlainObject(marker)) malformed('bad_marker', 'command-launch.marker must be a JSON object');
  return marker;
}

function assertOwnMarker(marker, plan) {
  if (marker && marker.plan_id !== plan) {
    refused('foreign_marker', `command-launch.marker belongs to plan ${String(marker.plan_id)}`);
  }
}

function digestOf(text) {
  return `sha256:${crypto.createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

function readMarkerForWrite(file) {
  const text = readText(file, { allowMissing: true });
  if (text === null) return null;
  try {
    const marker = JSON.parse(text);
    return isPlainObject(marker) ? marker : null;
  } catch {
    return null;
  }
}

function readMarkerForDelete(file) {
  const text = readText(file, { allowMissing: true });
  if (text === null) return { present: false, marker: null };
  try {
    const marker = JSON.parse(text);
    if (!isPlainObject(marker)) return { present: true, marker: null };
    return { present: true, marker };
  } catch {
    return { present: true, marker: null };
  }
}

function cmdMarker(a, ctx) {
  const op = a.op;
  if (!['write', 'check', 'delete'].includes(op)) {
    refused('bad_op', '--op must be write, check or delete');
  }
  const file = markerFile(ctx.repo, a.plan);
  if (op === 'write') {
    if (!a.markerCommand) refused('missing_argument', 'marker write requires --command');
    if (!MARKER_COMMANDS.has(a.markerCommand)) {
      refused('bad_command', `--command must be one of ${[...MARKER_COMMANDS].join(', ')}`);
    }
    const existing = readMarkerForWrite(file);
    assertOwnMarker(existing, a.plan);
    const args = a.args ?? '';
    const marker = {
      schema: 1,
      command: a.markerCommand,
      plan_id: a.plan,
      started_at: utcNow(),
      args_digest: digestOf(args),
    };
    if (a.dryRun) {
      return {
        command: 'marker', op, plan: a.plan, marker, dry_run: true,
        would: `write command-launch.marker for ${a.markerCommand}`,
      };
    }
    writeFileAtomic(file, JSON.stringify(marker, null, 2) + '\n');
    return { command: 'marker', op, plan: a.plan, marker };
  }
  if (op === 'delete') {
    const state = readMarkerForDelete(file);
    if (!state.present) return { command: 'marker', op, plan: a.plan, deleted: false };
    assertOwnMarker(state.marker, a.plan);
    if (a.dryRun) {
      return {
        command: 'marker', op, plan: a.plan, deleted: false, dry_run: true,
        would: 'delete command-launch.marker',
      };
    }
    try {
      fs.unlinkSync(file);
    } catch (err) {
      failed('fs_error', `${err.code || 'error'}: ${err.message}`);
    }
    return { command: 'marker', op, plan: a.plan, deleted: true };
  }
  const marker = readMarker(file);
  assertOwnMarker(marker, a.plan);
  let digestMatch = null;
  if (a.args !== undefined) {
    digestMatch = marker !== null && marker.args_digest === digestOf(a.args);
  }
  return {
    command: 'marker', op, plan: a.plan, present: marker !== null,
    marker, digest_match: digestMatch,
  };
}

// --- commands: index -----------------------------------------------------------

function readIndex(file) {
  const text = readText(file, { allowMissing: true });
  if (text === null) return { text: null, rawLines: [], lines: [] };
  return parseIndexDoc(text);
}

function assertFieldValue(value, name) {
  assertSingleLine(value, name);
  if (value.includes('|')) malformed('bad_value', `${name} must not contain "|"`);
  return value;
}

function cmdIndex(a, ctx) {
  if (!INDEX_OPS.has(a.op)) refused('bad_op', '--op must be create or update');
  const file = indexFile(ctx.repo, a.plan);
  const index = readIndex(file);
  const matches = index.lines.filter((line) => line.fields[0] === a.plan);
  if (a.op === 'create') {
    if (a.completed) refused('unknown_argument', '--completed is only valid with index update');
    if (a.status === undefined) refused('missing_argument', 'index create requires --status');
    if (a.branch === undefined) refused('missing_argument', 'index create requires --branch');
    if (matches.length > 0) malformed('entry_exists', `index.md already has an entry for ${a.plan}`);
    const ts = utcNow();
    const fields = [a.plan, assertFieldValue(a.status, '--status'), assertFieldValue(a.branch, '--branch'), ts, '-'];
    if (a.dryRun) {
      return {
        command: 'index', op: a.op, plan: a.plan, entry: {
          plan_id: fields[0], status: fields[1], branch: fields[2], created: fields[3], completed: fields[4],
        }, dry_run: true, would: `append "${formatIndexLine(fields, '')}"`,
      };
    }
    const eol = index.text !== null && index.text.includes('\r\n') ? '\r\n' : '\n';
    const line = formatIndexLine(fields, '');
    const before = index.text ?? '';
    const prefix = before !== '' && !before.endsWith('\n') ? eol : '';
    writeFileAtomic(file, before + prefix + line + eol);
    return {
      command: 'index', op: a.op, plan: a.plan, entry: {
        plan_id: fields[0], status: fields[1], branch: fields[2], created: fields[3], completed: fields[4],
      },
    };
  }

  if (a.status === undefined && a.branch === undefined && !a.completed) {
    refused('missing_argument', 'index update requires --status, --branch or --completed');
  }
  if (matches.length === 0) refused('no_cycle_entry', `index.md has no entry for ${a.plan}`);
  if (matches.length > 1) malformed('entry_exists', `index.md has several entries for ${a.plan}`);
  const target = matches[0];
  const fields = [...target.fields];
  if (a.status !== undefined) fields[1] = assertFieldValue(a.status, '--status');
  if (a.branch !== undefined) fields[2] = assertFieldValue(a.branch, '--branch');
  if (a.completed) fields[4] = utcNow();
  const line = formatIndexLine(fields, target.tail);
  if (a.dryRun) {
    return {
      command: 'index', op: a.op, plan: a.plan, entry: {
        plan_id: fields[0], status: fields[1], branch: fields[2], created: fields[3], completed: fields[4],
      }, dry_run: true, would: `rewrite the entry to "${line}"`,
    };
  }
  let out = '';
  for (const rawLine of index.rawLines) {
    if (rawLine === target.raw) out += line + rawLine.eol;
    else out += rawLine.text + rawLine.eol;
  }
  writeFileAtomic(file, out);
  return {
    command: 'index', op: a.op, plan: a.plan, entry: {
      plan_id: fields[0], status: fields[1], branch: fields[2], created: fields[3], completed: fields[4],
    },
  };
}

// --- dispatch and entry point --------------------------------------------------

const COMMANDS = {
  append: cmdAppend,
  'apply-state': cmdApplyState,
  'state-write': cmdStateWrite,
  check: cmdCheck,
  recover: cmdRecover,
  marker: cmdMarker,
  index: cmdIndex,
};

export function dispatch(argv) {
  const a = parseArgs(argv);
  const batchSubject = a.command === 'append' && a.journal === 'loop-log'
    && a.subjectKind === 'batch';
  if (batchSubject) assertLoopSubject(a.plan, 'batch');
  else assertId(a.plan, 'plan-id');
  if (a.task !== undefined) assertTaskId(a.task);
  const repo = resolveRepo(a.repo);
  return COMMANDS[a.command](a, { repo });
}

function realOrResolved(file) {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

function samePath(a, b) {
  const left = WIN ? realOrResolved(a).toLowerCase() : realOrResolved(a);
  const right = WIN ? realOrResolved(b).toLowerCase() : realOrResolved(b);
  return left === right;
}

export function isEntryPoint(moduleUrl = import.meta.url, argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || argv1 === '') return false;
  return samePath(fileURLToPath(moduleUrl), argv1);
}

export function run(argv) {
  try {
    const out = dispatch(argv);
    process.stdout.write(JSON.stringify({ ok: true, ...out }) + '\n');
    return 0;
  } catch (err) {
    const scriptError = err instanceof ScriptError;
    process.stdout.write(JSON.stringify({
      ok: false,
      reason: scriptError ? err.reason : 'error',
      detail: scriptError ? err.detail : String((err && err.message) || err),
    }) + '\n');
    return exitCodeOf(scriptError ? err : KINDS.FAILURE);
  }
}

if (isEntryPoint()) {
  process.exit(run(process.argv.slice(2)));
}
