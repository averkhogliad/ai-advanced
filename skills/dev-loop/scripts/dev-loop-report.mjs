#!/usr/bin/env node
/**
 * dev-loop report CLI (contract: docs/plans/dev-loop-scripts-stage-5.md,
 * sections 2-5 and 12; canonical behavior: commands/index.md notification
 * format and events, commands/status.md, commands/exec.md EXEC_REJECTED,
 * workflows/dev-loop.md STEP_02).
 *
 * Read-only renderer of human-readable texts:
 *   status         — full `/dev-loop status` report (batch block first when active);
 *   notify         — `LOOP <id> | <status> | <EVENT>` + essence + Action required,
 *                    optionally the progress table and the ETA block;
 *   progress-table — the markdown task table only;
 *   exec-rejected  — the verbatim EXEC_REJECTED notification, progress table and ETA.
 *
 * No managed file is written: the command only reads `.execution/` and spawns
 * `dev-loop-fs.mjs fs-check` and read-only git commands. A successful call prints
 * rendered text; a refusal prints one JSON line. Exit codes: 0 rendered,
 * 2 refused, 3 failed, 4 malformed input.
 *
 * Node stdlib only; imports are node:* and the local library layer.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ScriptError, KINDS, exitCodeOf } from './lib/errors.mjs';
import { KIND, readData } from './lib/state-io.mjs';
import { parseLogLine } from './lib/journal.mjs';
import { logBlockedOrigin } from './lib/guards.mjs';
import { parseIndexDoc } from './lib/index-io.mjs';
import {
  ITEM_RE, EVENT_MAP, EVENT_NAMES, ETA_DEFAULTS, parseEtaConfig,
  renderEta, renderNotify, renderExecRejected, renderProgressTable,
  renderCycleStatus, renderParkedStatus, renderBatchBlock,
} from './lib/render.mjs';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FS_CHECK = path.join(SCRIPT_DIR, 'dev-loop-fs.mjs');
const WIN = process.platform === 'win32';

const DEV_LANE_STATUSES = new Set(['RUNNING', 'GATE', 'PAUSED']);
const DEV_BLOCKED_ORIGINS = new Set(['RUNNING', 'GATE']);
// INTEGRATED is included: the task stays INTEGRATED while the separate
// integration-review session runs (state-machine.md, STEP_05.6).
const MICRO_TASK_STATUSES = new Set(['RUNNING', 'REVIEW', 'REWORK', 'INTEGRATION', 'INTEGRATED']);
const ACTIVE_SESSION_STATUS = 'running';

const USAGE = 'usage: node dev-loop-report.mjs '
  + '<status|notify|progress-table|exec-rejected> [--repo <path>] [--plan <id>] '
  + '[--event <EVENT>] [--batch <id>] [--status <STATUS>] [--line <text>]... '
  + '[--action-required <text>] [--with-progress] [--eta] [--no-eta] '
  + '[--task <id>]... [--poll-sec <n>] [--poll-cap-min <n>]';

function refused(reason, detail) {
  throw new ScriptError(KINDS.REFUSED, reason, detail);
}

function failed(reason, detail) {
  throw new ScriptError(KINDS.FAILURE, reason, detail);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertId(value, name) {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    refused('bad_id', `${name} must match ${ID_RE.source}`);
  }
}

function assertItemId(value, name) {
  if (typeof value !== 'string' || !ITEM_RE.test(value)) {
    refused('bad_id', `${name} must match ${ITEM_RE.source}`);
  }
}

function singleLine(value, name) {
  if (typeof value !== 'string') refused('bad_value', `${name} must be a string`);
  const trimmed = value.trim();
  if (/[\r\n\u2028\u2029]/.test(value)) refused('bad_value', `${name} must be a single line`);
  return trimmed;
}

function positiveInt(value, name) {
  if (typeof value !== 'string' || !POSITIVE_INT_RE.test(value) || !Number.isSafeInteger(Number(value))) {
    refused('bad_value', `${name} must be a positive integer`);
  }
  return Number(value);
}

// --- argument surface ----------------------------------------------------------

const FLAGS = {
  status: new Set(['--repo', '--plan']),
  notify: new Set([
    '--repo', '--event', '--plan', '--batch', '--status', '--line',
    '--action-required', '--with-progress', '--eta', '--poll-sec', '--poll-cap-min',
  ]),
  'progress-table': new Set(['--repo', '--plan', '--task']),
  'exec-rejected': new Set(['--repo', '--plan', '--no-eta', '--poll-sec', '--poll-cap-min']),
};

const BOOLEANS = {
  notify: { '--with-progress': 'withProgress', '--eta': 'eta' },
  'exec-rejected': { '--no-eta': 'noEta' },
};

const NAMES = {
  '--repo': 'repo',
  '--plan': 'plan',
  '--event': 'event',
  '--batch': 'batch',
  '--status': 'status',
  '--line': 'line',
  '--action-required': 'actionRequired',
  '--task': 'task',
  '--poll-sec': 'pollSec',
  '--poll-cap-min': 'pollCapMin',
};

const REQUIRED = {
  notify: ['event'],
  'progress-table': ['plan'],
  'exec-rejected': ['plan'],
};

function parseArgs(argv) {
  const command = argv[0];
  if (typeof command !== 'string' || !FLAGS[command]) refused('unknown_command', USAGE);
  const spec = FLAGS[command];
  const booleans = BOOLEANS[command] || {};
  const a = { command, repo: process.cwd(), line: [], task: [] };
  const repeatable = new Set(['--line', '--task']);
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (Object.prototype.hasOwnProperty.call(booleans, token)) {
      a[booleans[token]] = true;
      continue;
    }
    if (token.startsWith('--') && token.includes('=')) {
      const index = token.indexOf('=');
      const flag = token.slice(0, index);
      if (!spec.has(flag)) {
        refused('unknown_argument', `${flag} is not an accepted argument; managed files are never passed as paths`);
      }
      const name = NAMES[flag];
      if (!name) refused('unknown_argument', `${flag} is not an accepted argument`);
      const value = token.slice(index + 1);
      if (repeatable.has(flag)) a[name].push(value);
      else a[name] = value;
      continue;
    }
    if (!spec.has(token)) {
      refused('unknown_argument', `${token} is not an accepted argument; managed files are never passed as paths`);
    }
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) {
      refused('missing_argument', `missing value for ${token}`);
    }
    const name = NAMES[token];
    if (repeatable.has(token)) a[name].push(value);
    else a[name] = value;
  }
  for (const field of REQUIRED[command] || []) {
    if (a[field] === undefined) refused('missing_argument', `${command} requires --${field}`);
  }
  return a;
}

// --- repository and file helpers ----------------------------------------------

/**
 * Resolve the repository root. The renderer is read-only and also serves a
 * directory that is not a git repo: the git section then reports
 * `(n/a: not a git repo)` and the run continues (stage-5 plan section 3.2).
 */
function resolveRepo(repoArg) {
  const base = path.resolve(repoArg);
  let res;
  try {
    res = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: base, encoding: 'utf8' });
  } catch (err) {
    failed('spawn_failed', `git rev-parse did not start: ${err.message}`);
  }
  if (res.error) failed('spawn_failed', `git rev-parse did not start: ${res.error.message}`);
  if (res.status === 0 && res.stdout.trim() !== '') {
    try {
      return { root: fs.realpathSync.native(res.stdout.trim()), git: true };
    } catch {
      return { root: res.stdout.trim(), git: true };
    }
  }
  const stderr = String(res.stderr ?? '');
  if (!/not a git repository/i.test(stderr)) {
    failed('git_failed', `git rev-parse failed (exit ${String(res.status)}): ${stderr.trim() || 'no stderr'}`);
  }
  let root = base;
  try {
    root = fs.realpathSync.native(base);
  } catch { /* keep the resolved path */ }
  return { root, git: false };
}

function executionDir(root, plan) {
  return path.join(root, '.execution', plan);
}

function stateFile(root, plan) {
  return path.join(executionDir(root, plan), 'state.yaml');
}

function logFile(root, plan) {
  return path.join(executionDir(root, plan), 'log.md');
}

function indexFile(root) {
  return path.join(root, '.execution', 'index.md');
}

function batchFile(root) {
  return path.join(root, '.execution', 'batch.yaml');
}

function readText(file, { allowMissing = false } = {}) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' && allowMissing) return null;
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
}

function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return { __malformed: `${err.code || 'error'}: ${err.message}` };
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    return { __malformed: err.message };
  }
}

function readStateData(root, plan) {
  const file = stateFile(root, plan);
  const text = readText(file, { allowMissing: true });
  if (text === null) refused('no_state', `state.yaml not found: ${file}`);
  return readData(KIND.STATE, text);
}

function readStateMaybe(root, plan) {
  const text = readText(stateFile(root, plan), { allowMissing: true });
  if (text === null) return null;
  return readData(KIND.STATE, text);
}

function readBatchMaybe(root) {
  const text = readText(batchFile(root), { allowMissing: true });
  if (text === null) return null;
  try {
    return { data: readData(KIND.BATCH, text) };
  } catch (err) {
    if (err instanceof ScriptError && err.kind === KINDS.MALFORMED) {
      return { unreadable: err.reason };
    }
    throw err;
  }
}

function readIndex(root) {
  const text = readText(indexFile(root), { allowMissing: true });
  if (text === null) return { text: null, rawLines: [], lines: [] };
  return parseIndexDoc(text);
}

/** Parsed log.md entries; damaged lines are ignored for lane facts. */
function logEntries(root, plan) {
  const text = readText(logFile(root, plan), { allowMissing: true }) ?? '';
  const entries = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    try {
      entries.push(parseLogLine(line));
    } catch { /* a damaged line is not evidence for a lane fact */ }
  }
  return entries;
}

/**
 * Origin of a BLOCKED cycle (state-machine.md section 1a): `blocked_from`
 * primary, the last loop `<STATUS>→BLOCKED` log event as the stage-2 fallback.
 * An explicit null/absent field is legacy and is reconstructed from the log.
 */
function blockedOrigin(root, plan, data) {
  const field = data && typeof data.blocked_from === 'string' ? data.blocked_from.trim() : '';
  if (field !== '') return field;
  return logBlockedOrigin(logEntries(root, plan))?.origin ?? null;
}

/**
 * Lane held by an index row: `dev` (RUNNING/GATE/PAUSED or dev-origin BLOCKED),
 * `planning` (PLANNING or PLANNING-origin BLOCKED), `none`, or `unknown` when a
 * BLOCKED row's state cannot be read. PLANNED-origin BLOCKED holds no lane.
 */
function laneOfRow(root, line) {
  const status = line.fields[1];
  if (DEV_LANE_STATUSES.has(status)) return 'dev';
  if (status !== 'BLOCKED') return 'none';
  const plan = line.fields[0];
  let data = null;
  try {
    data = readStateMaybe(root, plan);
  } catch (err) {
    if (!(err instanceof ScriptError) || err.kind !== KINDS.MALFORMED) throw err;
    return 'unknown';
  }
  if (data === null) return 'unknown';
  const origin = blockedOrigin(root, plan, data);
  if (DEV_BLOCKED_ORIGINS.has(origin)) return 'dev';
  if (origin === 'PLANNING') return 'planning';
  return 'none';
}

// --- session/micro-state resolution -------------------------------------------

function readMicro(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return { data: null, malformed: `${err.code || 'error'}` };
  }
  try {
    return { data: readData(KIND.MICRO, text), malformed: null };
  } catch (err) {
    const reason = err instanceof ScriptError ? err.reason : 'bad_micro';
    return { data: null, malformed: reason };
  }
}

function taskDir(root, plan, task) {
  return path.join(executionDir(root, plan), 'tasks', task);
}

/**
 * Active session of a task: dispatch.json (stem/session) first, then the
 * newest `*-r<iteration>-s<seq>.state.yaml` (integration keeps `-s<seq>`).
 */
function activeSession(root, plan, task, zoneDir) {
  const dispatch = readJson(path.join(zoneDir, 'dispatch.json'));
  if (isPlainObject(dispatch) && !dispatch.__malformed
    && typeof dispatch.stem === 'string' && ITEM_RE.test(dispatch.stem)
    && Number.isInteger(dispatch.session)) {
    const file = path.join(zoneDir, `${dispatch.stem}-s${dispatch.session}.state.yaml`);
    return { stem: dispatch.stem, session: dispatch.session, ...(readMicro(file) ?? { data: null, malformed: null }) };
  }
  let entries;
  try {
    entries = fs.readdirSync(zoneDir);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
  const candidates = [];
  const iterRe = task && task.iteration > 0 ? new RegExp(`-r${task.iteration}-s\\d+\\.state\\.yaml$`) : null;
  for (const name of entries) {
    const match = /^(.+)-s(\d+)\.state\.yaml$/.exec(name);
    if (!match) continue;
    if (iterRe && !iterRe.test(name) && !/^integration-s\d+\.state\.yaml$/.test(name)) continue;
    const file = path.join(zoneDir, name);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      failed('fs_error', `${err.code || 'error'}: ${err.message}`);
    }
    candidates.push({
      stem: match[1], session: Number(match[2]), file, mtimeMs: stat.mtimeMs,
      ...(readMicro(file) ?? { data: null, malformed: null }),
    });
  }
  if (candidates.length === 0) return null;
  candidates.sort((left, right) => right.mtimeMs - left.mtimeMs || left.file.localeCompare(right.file));
  const best = candidates[0];
  return { stem: best.stem, session: best.session, data: best.data, malformed: best.malformed };
}

function dispatchSession(zoneDir, dispatchFile) {
  const dispatch = readJson(path.join(zoneDir, dispatchFile));
  if (!isPlainObject(dispatch) || dispatch.__malformed
    || typeof dispatch.stem !== 'string' || !ITEM_RE.test(dispatch.stem)
    || !Number.isInteger(dispatch.session)) return null;
  const file = path.join(zoneDir, `${dispatch.stem}-s${dispatch.session}.state.yaml`);
  const micro = readMicro(file);
  if (micro === null) return null;
  return { stem: dispatch.stem, session: dispatch.session, ...micro };
}

function progressRows(root, plan, data, filter = []) {
  const rows = [];
  for (const task of data.tasks ?? []) {
    if (filter.length > 0 && !filter.includes(task.id)) continue;
    // A finished or not-yet-dispatched task keeps no live session: stale
    // micro-state of DONE/BLOCKED/PENDING/READY must not leak into the table.
    const session = MICRO_TASK_STATUSES.has(task.status)
      ? activeSession(root, plan, task, taskDir(root, plan, task.id)) : null;
    const micro = session && session.data ? session.data : null;
    let currentStep = '-';
    if (micro && micro.current_step !== null && micro.current_step !== undefined) currentStep = micro.current_step;
    else if (session && session.malformed) currentStep = `- (# malformed: ${session.malformed})`;
    const iteration = task.iteration === null || task.iteration === undefined || Number(task.iteration) === 0
      ? '-' : task.iteration;
    const sessionSeq = task.session === null || task.session === undefined || Number(task.session) === 0
      ? '-' : task.session;
    rows.push([
      task.id,
      task.status,
      iteration,
      sessionSeq,
      task.agent,
      currentStep,
      micro && micro.last_heartbeat !== null && micro.last_heartbeat !== undefined
        ? micro.last_heartbeat : '-',
    ]);
  }
  return rows;
}

function activeAgentRows(root, plan, data) {
  const rows = [];
  for (const task of data.tasks ?? []) {
    if (task.status !== 'RUNNING') continue;
    const session = activeSession(root, plan, task, taskDir(root, plan, task.id));
    if (session && session.data && session.data.status === ACTIVE_SESSION_STATUS) {
      rows.push(sessionRow(session));
    }
  }
  if (data.status === 'GATE') {
    const gateDir = path.join(executionDir(root, plan), 'gate');
    for (const file of ['dispatch-qa.json', 'dispatch-reviewer.json']) {
      const session = dispatchSession(gateDir, file);
      if (session && session.data && session.data.status === ACTIVE_SESSION_STATUS) {
        rows.push(sessionRow(session));
      }
    }
  }
  return rows;
}

function sessionRow(session) {
  return {
    stem: session.stem,
    session: session.session,
    status: session.data ? session.data.status : '-',
    current_step: session.data && session.data.current_step !== null ? session.data.current_step : '-',
    last_heartbeat: session.data && session.data.last_heartbeat !== null ? session.data.last_heartbeat : '-',
  };
}

function hasLiveRunning(root, plan, data) {
  for (const task of data.tasks ?? []) {
    if (task.status !== 'RUNNING') continue;
    const session = activeSession(root, plan, task, taskDir(root, plan, task.id));
    if (session && session.data && session.data.status === ACTIVE_SESSION_STATUS) return true;
  }
  return false;
}

// --- log / git / fs-check / config --------------------------------------------

function lastEventRows(root, plan, limit = 10) {
  const text = readText(logFile(root, plan), { allowMissing: true }) ?? '';
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  const tail = lines.slice(-limit);
  const rows = [];
  for (const line of tail) {
    try {
      const entry = parseLogLine(line);
      rows.push({
        event_id: entry.event_id,
        ts: entry.ts,
        subject: entry.subject,
        event: entry.event,
        detail: entry.detail,
      });
    } catch (err) {
      rows.push({
        event_id: '?',
        ts: '?',
        subject: '?',
        event: `(damaged: ${err instanceof ScriptError ? err.reason : 'bad_line'})`,
        detail: line,
      });
    }
  }
  return rows;
}

function gitFacts(repoInfo, data) {
  if (!repoInfo.git) return ['(n/a: not a git repo)'];
  const res = spawnSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: repoInfo.root, encoding: 'utf8',
  });
  if (res.error) failed('spawn_failed', `git worktree list did not start: ${res.error.message}`);
  if (res.status !== 0) {
    failed('git_failed', `git worktree list failed (exit ${String(res.status)}): ${String(res.stderr ?? '').trim() || 'no stderr'}`);
  }
  const worktrees = [];
  let current = null;
  for (const line of res.stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      if (current !== null) worktrees.push(current);
      current = { path: line.slice('worktree '.length), branch: null };
      continue;
    }
    if (current === null) continue;
    if (line.startsWith('branch refs/heads/')) current.branch = line.slice('branch refs/heads/'.length);
    else if (line === 'detached') current.branch = 'detached';
  }
  if (current !== null) worktrees.push(current);
  const worktreeText = worktrees.length === 0
    ? 'none'
    : worktrees.map((w) => `${w.path} @ ${w.branch ?? 'detached'}`).join('; ');
  const branches = (data.tasks ?? [])
    .filter((task) => ['RUNNING', 'REVIEW', 'REWORK', 'INTEGRATION', 'INTEGRATED', 'BLOCKED'].includes(task.status))
    .map((task) => task.branch)
    .filter((branch) => typeof branch === 'string' && branch !== '');
  return [
    `working branch: ${data.working_branch ?? '-'} | base branch: ${data.base_branch ?? '-'}`,
    `worktrees: ${worktreeText}`,
    `task branches (state): ${branches.length === 0 ? 'none' : branches.join(', ')}`,
  ];
}

function fsCheck(repoInfo, plan) {
  const res = spawnSync(process.execPath, [FS_CHECK, 'fs-check', '--repo', repoInfo.root, '--plan', plan], {
    encoding: 'utf8',
  });
  if (res.error) failed('spawn_failed', `fs-check did not start: ${res.error.message}`);
  const lines = String(res.stdout ?? '').trim().split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) failed('spawn_failed', 'fs-check produced no output');
  let json;
  try {
    json = JSON.parse(lines[lines.length - 1]);
  } catch {
    failed('spawn_failed', 'fs-check produced no JSON line');
  }
  if (json.ok === true) {
    const violations = Array.isArray(json.violations) ? json.violations : [];
    return violations.length === 0 ? 'ok: no violations' : `violations: ${violations.join('; ')}`;
  }
  if (json.reason === 'boundary_violations') return `violations: ${json.detail}`;
  return `(${json.reason} — ${json.detail})`;
}

function etaConfig(root) {
  const text = readText(path.join(root, 'dev-loop', 'config.yaml'), { allowMissing: true });
  if (text === null) {
    return {
      pollIntervalSec: ETA_DEFAULTS.pollIntervalSec,
      maxPollLifetimeMin: ETA_DEFAULTS.maxPollLifetimeMin,
    };
  }
  return parseEtaConfig(text);
}

function etaBlock(root, plan, flags, state) {
  const config = etaConfig(root);
  const pollSec = flags.pollSec !== undefined ? positiveInt(flags.pollSec, '--poll-sec') : config.pollIntervalSec;
  const capMin = flags.pollCapMin !== undefined
    ? positiveInt(flags.pollCapMin, '--poll-cap-min') : config.maxPollLifetimeMin;
  let hbMin = ETA_DEFAULTS.heartbeatFallbackMin;
  if (state && state.budget && state.budget.heartbeat_timeout_min !== null
    && state.budget.heartbeat_timeout_min !== undefined) {
    const value = Number(state.budget.heartbeat_timeout_min);
    if (Number.isSafeInteger(value) && value > 0) hbMin = value;
  }
  return renderEta({
    pollSec,
    capMin,
    firstSec: ETA_DEFAULTS.firstHeartbeatSec,
    hbMin,
    hbFallbackMin: ETA_DEFAULTS.heartbeatFallbackMin,
  });
}

// --- commands ------------------------------------------------------------------

function firstRunningItemPlan(batch) {
  const item = (batch.items ?? []).find((entry) => entry.status === 'RUNNING' && entry.plan_id);
  return item ? item.plan_id : null;
}

function cmdStatus(a, repoInfo) {
  const batch = readBatchMaybe(repoInfo.root);
  let plan = a.plan;
  let index = null;
  if (plan === undefined) {
    const runningPlan = batch && batch.data ? firstRunningItemPlan(batch.data) : null;
    if (runningPlan !== null) {
      plan = runningPlan;
    } else {
      index = readIndex(repoInfo.root);
      const holders = index.lines.filter((line) => laneOfRow(repoInfo.root, line) === 'dev');
      if (holders.length > 1) {
        refused('lane_ambiguous', `index.md has several dev-lane holders: ${holders.map((line) => line.fields[0]).join(', ')}`);
      }
      if (holders.length === 1) plan = holders[0].fields[0];
    }
  }
  if (plan === undefined) {
    if (index === null) index = readIndex(repoInfo.root);
    return parkedStatus(repoInfo.root, index, batch);
  }
  const data = readStateData(repoInfo.root, plan);
  return renderCycleStatus({
    plan,
    data,
    progress: renderProgressTable(progressRows(repoInfo.root, plan, data)),
    activeAgents: activeAgentRows(repoInfo.root, plan, data),
    blockers: data.blockers ?? [],
    events: lastEventRows(repoInfo.root, plan),
    git: gitFacts(repoInfo, data),
    fsCheck: fsCheck(repoInfo, plan),
    batch: batch === null ? null : renderBatchBlock(batch.data ?? batch),
  });
}

function parkedStatus(root, index, batch) {
  const parked = [];
  for (const line of index.lines) {
    if (line.fields[1] !== 'PLANNED') continue;
    const planId = line.fields[0];
    let state = null;
    try {
      state = readStateMaybe(root, planId);
    } catch (err) {
      if (!(err instanceof ScriptError) || err.kind !== KINDS.MALFORMED) throw err;
    }
    parked.push({
      plan_id: planId,
      plan_version: state ? state.plan_version : null,
      planning_ref: state ? state.planning_ref : null,
      precondition_cycles: state && Array.isArray(state.precondition_cycles)
        && state.precondition_cycles.length > 0
        ? state.precondition_cycles.join(', ') : null,
    });
  }
  const completed = index.lines
    .filter((line) => line.fields[1] === 'COMPLETED')
    .map((line) => ({ plan_id: line.fields[0], completed: line.fields[4] }));
  const archived = [];
  const archivedUnreadable = [];
  const historyDir = path.join(root, '.execution', 'batch-history');
  let entries = [];
  try {
    entries = fs.readdirSync(historyDir).filter((name) => name.endsWith('.yaml')).sort();
  } catch (err) {
    if (err.code !== 'ENOENT') failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
  for (const name of entries) {
    const batchId = name.slice(0, -'.yaml'.length);
    const text = readText(path.join(historyDir, name), { allowMissing: true });
    if (text === null) continue;
    try {
      const data = readData(KIND.BATCH, text);
      archived.push({
        batch_id: data.batch_id ?? batchId,
        updated: data.updated,
        items: (data.items ?? []).length,
      });
    } catch (err) {
      if (!(err instanceof ScriptError) || err.kind !== KINDS.MALFORMED) throw err;
      archivedUnreadable.push({ batch_id: batchId, reason: err.reason });
    }
  }
  return renderParkedStatus({
    batch: batch === null ? null : renderBatchBlock(batch.data ?? batch),
    parked,
    completed,
    archived,
    archivedUnreadable,
  });
}

function cmdNotify(a, repoInfo) {
  const spec = EVENT_MAP[a.event];
  if (!spec) {
    refused('unknown_event', `unknown event: ${a.event}; allowed: ${EVENT_NAMES.join(', ')}`);
  }
  if (spec.subject === 'batch') {
    if (a.batch === undefined) {
      refused('missing_argument', `notify for ${a.event} requires --batch`);
    }
    assertItemId(a.batch, 'batch-id');
  } else {
    if (a.plan === undefined) refused('missing_argument', `notify for ${a.event} requires --plan`);
  }
  if (a.plan !== undefined) assertId(a.plan, 'plan-id');

  const lines = a.line.map((value) => singleLine(value, '--line'));
  if (lines.length === 0) refused('missing_essence', 'notify requires 1..3 --line values');
  if (lines.some((line) => line === '')) refused('bad_value', '--line must not be empty');
  if (lines.length > 3) refused('bad_value', 'notify accepts at most 3 --line values');

  const actionRequired = a.actionRequired === undefined
    ? spec.action : singleLine(a.actionRequired, '--action-required');
  if (actionRequired === '') refused('bad_value', '--action-required must not be empty');

  let status;
  let state = null;
  if (a.status === undefined) {
    if (a.plan === undefined) {
      refused('no_state', `notify for ${a.event} has no state subject; pass --status`);
    }
    state = readStateData(repoInfo.root, a.plan);
    if (state.status === null || state.status === undefined || String(state.status).trim() === '') {
      refused('no_state', `state.yaml of ${a.plan} has no status`);
    }
    status = String(state.status).trim();
    if (status.includes('|')) refused('bad_value', 'state.status must not contain "|"');
  } else {
    status = singleLine(a.status, '--status');
    if (status === '') refused('bad_value', '--status must not be empty');
    if (status.includes('|')) refused('bad_value', '--status must not contain "|"');
  }

  const id = spec.subject === 'batch' ? a.batch : a.plan;
  let eta = null;
  if (a.eta) {
    if (state === null && a.plan !== undefined) state = readStateMaybe(repoInfo.root, a.plan);
    eta = etaBlock(repoInfo.root, a.plan, a, state);
  }
  let progress = null;
  if (a.withProgress && a.plan !== undefined && (spec.subject === 'plan' || a.event.startsWith('ITEM_'))) {
    const planData = state !== null ? state : readStateData(repoInfo.root, a.plan);
    progress = renderProgressTable(progressRows(repoInfo.root, a.plan, planData));
  }
  return renderNotify({
    id,
    status,
    event: a.event,
    lines,
    actionRequired,
    eta,
    progress,
  });
}

function cmdProgressTable(a, repoInfo) {
  assertId(a.plan, 'plan-id');
  const filter = a.task.map((value) => {
    assertItemId(value, 'task-id');
    return value;
  });
  const data = readStateData(repoInfo.root, a.plan);
  return renderProgressTable(progressRows(repoInfo.root, a.plan, data, filter));
}

function cmdExecRejected(a, repoInfo) {
  assertId(a.plan, 'plan-id');
  const data = readStateData(repoInfo.root, a.plan);
  if (DEV_LANE_STATUSES.has(data.status)) {
    // RUNNING/GATE/PAUSED always hold the dev lane.
  } else if (data.status === 'BLOCKED') {
    const origin = blockedOrigin(repoInfo.root, a.plan, data);
    if (!DEV_BLOCKED_ORIGINS.has(origin)) {
      refused('not_lane_holder', `BLOCKED cycle ${a.plan} has origin ${origin ?? 'undecidable'}; only RUNNING/GATE origin holds the dev lane`);
    }
  } else {
    refused('not_lane_holder', `cycle status is ${data.status}; EXEC_REJECTED applies to RUNNING|GATE|PAUSED|dev-origin BLOCKED`);
  }
  const progress = renderProgressTable(progressRows(repoInfo.root, a.plan, data));
  let eta = null;
  if (!a.noEta && hasLiveRunning(repoInfo.root, a.plan, data)) {
    eta = etaBlock(repoInfo.root, a.plan, a, data);
  }
  return renderExecRejected({ plan: a.plan, status: data.status, progress, eta });
}

// --- dispatch and entry point --------------------------------------------------

const COMMANDS = {
  status: cmdStatus,
  notify: cmdNotify,
  'progress-table': cmdProgressTable,
  'exec-rejected': cmdExecRejected,
};

export function dispatch(argv) {
  const a = parseArgs(argv);
  if (a.plan !== undefined) assertId(a.plan, 'plan-id');
  if (a.batch !== undefined) assertItemId(a.batch, 'batch-id');
  if (a.pollSec !== undefined) positiveInt(a.pollSec, '--poll-sec');
  if (a.pollCapMin !== undefined) positiveInt(a.pollCapMin, '--poll-cap-min');
  const repoInfo = resolveRepo(a.repo);
  return COMMANDS[a.command](a, repoInfo);
}

function realOrResolved(file) {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

function samePath(left, right) {
  const a = WIN ? realOrResolved(left).toLowerCase() : realOrResolved(left);
  const b = WIN ? realOrResolved(right).toLowerCase() : realOrResolved(right);
  return a === b;
}

export function isEntryPoint(moduleUrl = import.meta.url, argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || argv1 === '') return false;
  return samePath(fileURLToPath(moduleUrl), argv1);
}

export function run(argv) {
  try {
    const text = dispatch(argv);
    process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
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
