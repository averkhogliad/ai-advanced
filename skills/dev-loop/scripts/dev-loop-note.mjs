#!/usr/bin/env node
/**
 * dev-loop session-note CLI (contract: docs/plans/dev-loop-scripts-stage-3.md,
 * sections 2-4 and 10; canonical behavior: references/agent-contracts.md
 * section 11, references/state-schema.md sections 1 and 4a).
 *
 * One call maintains the observability pair of a session:
 *   append        — append the progress line and update the micro-state with one stamp;
 *   stop-file     — create/delete `<execution_dir>/watchdog.stop`;
 *   watchdog-argv — build the watchdog start line from state.yaml (read-only).
 *
 * Addressing is `--exec-dir <absolute execution_dir>` or `--repo <path> --plan <id>`;
 * the append zone is exactly one of `--task <task-id>`, `--gate`, `--planner`.
 * The command derives every file name from validated components; no individual
 * session-file path is accepted.
 *
 * Exit codes and stdout (one JSON line in every case):
 *   0 — done:      {"ok": true, "command": "...", ...}
 *   2 — refused:   {"ok": false, "reason": "...", "detail": "..."} — nothing changed
 *   3 — failed:    a started write broke
 *   4 — malformed: file data or a free field does not match the format
 *
 * A refusal is a blocker for the agent: never work around it with a direct edit of
 * the progress/state pair.
 *
 * Node stdlib only; imports are node:* and the stage-0 local library only. Every
 * write stamp comes from utc-now.mjs spawned inside the command.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ScriptError, KINDS, exitCodeOf } from './lib/errors.mjs';
import {
  KIND, parseDoc, readData, editDoc, MICRO_STATUSES,
} from './lib/state-io.mjs';
import {
  TS_CANONICAL_RE, formatProgressLine, appendLine,
} from './lib/journal.mjs';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
// Task ids keep the state.yaml grammar (`T1`, `CH-101`), as in dev-loop-wal.mjs;
// the plan's lowercase assertId line for --task conflicts with its own `tasks/T1`
// examples and with the canonical task-id grammar.
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const UTC_NOW = path.join(SCRIPT_DIR, 'utc-now.mjs');
const WATCHDOG = path.join(SCRIPT_DIR, 'watchdog.mjs');
const WIN = process.platform === 'win32';

const STATUSES = new Set(MICRO_STATUSES);
const TERMINAL = new Set(['done', 'failed', 'blocked', 'stopped']);
const REPORT_GUARDED = new Set(['done', 'failed', 'blocked']);
const STOP_OPS = new Set(['create', 'delete']);
const STOP_FILES = new Set(['watchdog.stop', 'stall.stop']);
const FUTURE_SLACK_MS = 2 * 60 * 60 * 1000;

const USAGE = 'usage: node dev-loop-note.mjs <append|stop-file|watchdog-argv> '
  + '[--exec-dir <abs> | --repo <path> --plan <id>] '
  + '[--task <id> | --gate | --planner] [--stem <stem>] [--session <n>] '
  + '[--step <text>] [--action <text>] [--artifacts <text>] '
  + '[--status running|done|failed|blocked|stopped] '
  + '[--iteration <n>] [--branch <text>] [--worktree <text>] '
  + '[--op create|delete] [--file watchdog.stop|stall.stop] [--first-sec <n>] [--poll-sec <n>] [--max-lifetime-sec <n>]';

const FLAGS = {
  append: {
    '--exec-dir': 'execDir', '--repo': 'repo', '--plan': 'plan',
    '--task': 'task', '--stem': 'stem', '--session': 'session',
    '--step': 'step', '--action': 'action', '--artifacts': 'artifacts',
    '--status': 'status', '--iteration': 'iteration', '--branch': 'branch',
    '--worktree': 'worktree',
  },
  'stop-file': {
    '--exec-dir': 'execDir', '--repo': 'repo', '--plan': 'plan', '--op': 'op',
    '--file': 'file',
  },
  'watchdog-argv': {
    '--exec-dir': 'execDir', '--repo': 'repo', '--plan': 'plan',
    '--first-sec': 'firstSec', '--poll-sec': 'pollSec',
    '--max-lifetime-sec': 'maxLifetimeSec',
  },
};

const BOOLEAN_FLAGS = {
  append: { '--gate': 'gate', '--planner': 'planner' },
};

const NEEDS = {
  append: ['stem', 'session', 'step', 'action'],
  'stop-file': ['op'],
  'watchdog-argv': [],
};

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

function assertId(value, name, reason = 'bad_id') {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    refused(reason, `${name} must match ${ID_RE.source}`);
  }
}

function assertStem(value) {
  assertId(value, 'stem', 'bad_stem');
}

function assertTaskId(value) {
  if (typeof value !== 'string' || !TASK_ID_RE.test(value) || value === 'loop') {
    refused('bad_id', `task-id must match ${TASK_ID_RE.source} and must not be "loop"`);
  }
}

function assertCleanAbsolute(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    refused('bad_exec_dir', `${name} is empty`);
  }
  if (!path.isAbsolute(value)) refused('relative_exec_dir', `${name} must be absolute`);
  if (value.split(/[\\/]+/).includes('..')) {
    refused('bad_exec_dir', `${name} must not contain ..`);
  }
}

function positiveInt(value, name, reason) {
  if (typeof value !== 'string' || !POSITIVE_INT_RE.test(value) || !Number.isSafeInteger(Number(value))) {
    refused(reason, `${name} must be a positive integer`);
  }
  return Number(value);
}

function singleLine(value, name) {
  if (typeof value !== 'string') malformed('bad_field', `${name} must be a string`);
  const trimmed = value.trim();
  if (trimmed === '') malformed('bad_field', `${name} must not be empty`);
  if (/[\r\n\u2028\u2029]/.test(trimmed)) {
    malformed('bad_field', `${name} must not contain a line break`);
  }
  return trimmed;
}

function progressField(value, name) {
  const trimmed = singleLine(value, name);
  if (trimmed.includes('|')) malformed('bad_field', `${name} must not contain "|"`);
  return trimmed;
}

// --- arguments -----------------------------------------------------------------

function parseArgs(argv) {
  const command = argv[0];
  if (typeof command !== 'string' || !FLAGS[command]) refused('unknown_command', USAGE);
  const spec = FLAGS[command];
  const booleans = BOOLEAN_FLAGS[command] || {};
  const a = { command, repo: undefined, gate: false, planner: false, order: [] };
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (Object.prototype.hasOwnProperty.call(booleans, token)) {
      a[booleans[token]] = true;
      a.order.push({ flag: token, name: booleans[token], value: true });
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
      refused('missing_argument', `missing value for ${token}`);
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
  if (res.error || res.status !== 0) refused('not_a_repo', `not a git repository: ${repoArg}`);
  try {
    return fs.realpathSync.native(res.stdout.trim());
  } catch (err) {
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
}

function resolveExecDir(a) {
  const hasExec = a.execDir !== undefined;
  const hasPlan = a.plan !== undefined;
  const hasRepo = a.repo !== undefined;
  if (hasExec) {
    if (hasPlan || hasRepo) {
      refused('ambiguous_address', 'use either --exec-dir or --repo --plan, not both');
    }
    assertCleanAbsolute(a.execDir, '--exec-dir');
    return path.resolve(a.execDir);
  }
  if (!hasPlan) refused('missing_argument', `${a.command} requires --exec-dir or --repo --plan`);
  assertId(a.plan, 'plan-id');
  const repo = resolveRepo(hasRepo ? a.repo : process.cwd());
  return path.join(repo, '.execution', a.plan);
}

function assertExecDir(execDir) {
  let st;
  try {
    st = fs.statSync(execDir);
  } catch (err) {
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
  if (!st.isDirectory()) failed('fs_error', `${execDir} is not a directory`);
}

function resolveZone(a, execDir) {
  const count = (a.task !== undefined ? 1 : 0) + (a.gate === true ? 1 : 0) + (a.planner === true ? 1 : 0);
  if (count !== 1) {
    refused('ambiguous_zone', 'append requires exactly one of --task, --gate, --planner');
  }
  if (a.planner) {
    if (a.stem !== 'planner') refused('bad_stem_zone', '--planner requires --stem planner');
    return { kind: 'planner', dir: execDir, zone: '.' };
  }
  if (a.task !== undefined) {
    assertTaskId(a.task);
    return { kind: 'task', dir: path.join(execDir, 'tasks', a.task), zone: `tasks/${a.task}` };
  }
  return { kind: 'gate', dir: path.join(execDir, 'gate'), zone: 'gate' };
}

// --- timestamps and files ------------------------------------------------------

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

function writeStateFile(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8' });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
    failed('state_write_failed', `${err.code || 'error'}: ${err.message}`);
  }
}

function ensureZoneDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    failed('mkdir_failed', `${err.code || 'error'}: ${err.message}`);
  }
}

// --- dispatch cross-check ------------------------------------------------------

function readDispatch(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    // The dispatch book is Orchestrator-owned: a foreign defect must not block the
    // session's liveness write (plan section 3.4; the defect route is liveness-check).
    return err.code === 'ENOENT' ? { state: 'missing' } : { state: 'unreadable' };
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { state: 'unreadable' };
  }
  if (!isPlainObject(json) || typeof json.stem !== 'string' || json.session === undefined) {
    return { state: 'unreadable' };
  }
  const session = Number(json.session);
  if (!Number.isSafeInteger(session) || session < 1) return { state: 'unreadable' };
  return { state: 'ok', stem: json.stem, session };
}

function dispatchFiles(zone, stem) {
  if (zone.kind === 'task') return [path.join(zone.dir, 'dispatch.json')];
  if (zone.kind === 'planner') return [path.join(zone.dir, 'dispatch.json')];
  const qa = path.join(zone.dir, 'dispatch-qa.json');
  const reviewer = path.join(zone.dir, 'dispatch-reviewer.json');
  if (stem.startsWith('qa-')) return [qa];
  if (stem.startsWith('reviewer-')) return [reviewer];
  return [qa, reviewer];
}

function dispatchCrossCheck(zone, stem, session) {
  const files = dispatchFiles(zone, stem);
  let checked = false;
  let unreadable = null;
  for (const file of files) {
    const record = readDispatch(file);
    const name = path.basename(file);
    if (record.state === 'missing') {
      unreadable = unreadable || `missing ${name}`;
      continue;
    }
    if (record.state === 'unreadable') {
      unreadable = unreadable || `unreadable ${name}`;
      continue;
    }
    if (record.stem !== stem || record.session !== session) {
      refused('foreign_session',
        `dispatch record ${name} is ${record.stem} / session ${record.session}; this call is ${stem} / session ${session}`);
    }
    checked = true;
  }
  if (checked) return { checked: true, flags: [] };
  return {
    checked: false,
    flags: [{ source: 'dispatch', flag: 'dispatch_unreadable', value: unreadable || 'no applicable dispatch record' }],
  };
}

// --- stamp scanning ------------------------------------------------------------

function stampFlags(source, value, flags) {
  if (typeof value !== 'string') return;
  if (!TS_CANONICAL_RE.test(value)) {
    flags.push({ source, flag: 'stamp_non_canonical', value });
  }
  const ms = Date.parse(value);
  if (Number.isFinite(ms) && ms > Date.now() + FUTURE_SLACK_MS) {
    flags.push({ source, flag: 'stamp_future', value });
  }
}

function scanStampFlags(stateHeartbeat, progressText) {
  const flags = [];
  stampFlags('state', stateHeartbeat, flags);
  if (typeof progressText === 'string' && progressText.length > 0) {
    const lines = progressText.split('\n').filter((line) => line.trim() !== '');
    if (lines.length > 0) {
      const fields = lines[lines.length - 1].split(' | ');
      if (fields.length >= 4) stampFlags('progress', fields[0], flags);
    }
  }
  return flags;
}

// --- micro-state creation/update -----------------------------------------------

function splitStem(stem) {
  const m = /^(.*)-r(\d+)$/.exec(stem);
  if (m) return { role: m[1], attempt: `r${m[2]}` };
  return { role: stem, attempt: null };
}

function microTemplate({ planner, withAttempt }) {
  const lines = ['role: coder'];
  if (withAttempt) lines.push('attempt: r1');
  lines.push('session: 1', 'status: running', 'current_step: step',
    'last_heartbeat: 2000-01-01T00:00:00Z');
  if (!planner) lines.push('iteration: null', 'branch: null', 'worktree: null');
  return `${lines.join('\n')}\n`;
}

function createMicroState({ zone, stem, session, status, step, ts, iteration, branch, worktree }) {
  const planner = zone.kind === 'planner';
  const { role, attempt } = splitStem(stem);
  const withAttempt = attempt !== null;
  const edits = [
    { op: 'set', path: 'role', value: role },
    { op: 'set', path: 'session', value: session },
    { op: 'set', path: 'status', value: status },
    { op: 'set', path: 'current_step', value: step },
    { op: 'set', path: 'last_heartbeat', value: ts },
  ];
  if (withAttempt) edits.splice(1, 0, { op: 'set', path: 'attempt', value: attempt });
  if (!planner) {
    edits.push({ op: 'set', path: 'iteration', value: iteration ?? null });
    edits.push({ op: 'set', path: 'branch', value: branch ?? null });
    edits.push({ op: 'set', path: 'worktree', value: worktree ?? null });
  }
  const doc = parseDoc(microTemplate({ planner, withAttempt }), KIND.MICRO);
  return editDoc(doc, edits).text;
}

function updateMicroState({ doc, status, step, ts }) {
  return editDoc(doc, [
    { op: 'set', path: 'status', value: status },
    { op: 'set', path: 'current_step', value: step },
    { op: 'set', path: 'last_heartbeat', value: ts },
  ]).text;
}

// --- commands ------------------------------------------------------------------

function cmdAppend(a, execDir) {
  assertExecDir(execDir);
  const zone = resolveZone(a, execDir);
  const session = positiveInt(a.session, '--session', 'bad_session');
  const statusArg = a.status === undefined ? undefined : a.status;
  if (statusArg !== undefined && !STATUSES.has(statusArg)) {
    refused('bad_status', `--status must be one of ${MICRO_STATUSES.join(', ')}`);
  }
  if (a.step.trim() === '') refused('missing_argument', '--step must not be empty');
  if (a.action.trim() === '') refused('missing_argument', '--action must not be empty');
  const step = progressField(a.step, '--step');
  const action = progressField(a.action, '--action');
  const artifacts = a.artifacts === undefined || a.artifacts.trim() === ''
    ? '-' : progressField(a.artifacts, '--artifacts');
  const iteration = a.iteration === undefined
    ? undefined : positiveInt(a.iteration, '--iteration', 'bad_value');
  const branch = a.branch === undefined ? undefined : singleLine(a.branch, '--branch');
  const worktree = a.worktree === undefined ? undefined : singleLine(a.worktree, '--worktree');
  if (zone.kind === 'planner' && (iteration !== undefined || branch !== undefined || worktree !== undefined)) {
    refused('bad_value', 'the Planner variant carries no iteration/branch/worktree fields');
  }

  const statePath = path.join(zone.dir, `${a.stem}-s${session}.state.yaml`);
  const progressPath = path.join(zone.dir, `${a.stem}-s${session}.progress.md`);
  const reportPath = zone.kind === 'planner'
    ? path.join(execDir, 'plan.md')
    : path.join(zone.dir, `${a.stem}.md`);

  const stateText = readText(statePath, { allowMissing: true });
  let stateData = null;
  if (stateText !== null) {
    stateData = readData(KIND.MICRO, stateText);
    if (stateData.session === null) malformed('bad_state', 'the micro-state has no session field');
    if (Number(stateData.session) !== session) {
      malformed('session_mismatch',
        `the micro-state records session ${stateData.session}, the call passes session ${session}`);
    }
    if (stateData.status === null) malformed('bad_state', 'the micro-state has no status field');
    if (TERMINAL.has(stateData.status)) {
      refused('session_closed',
        `the pair already carries terminal status "${stateData.status}"; a new seq is a new pair`);
    }
    if (iteration !== undefined || branch !== undefined || worktree !== undefined) {
      refused('static_fields_on_update',
        'iteration/branch/worktree are accepted only when the micro-state is created');
    }
  }

  const targetStatus = statusArg ?? (stateData === null ? 'running' : stateData.status);
  let reportGuard = null;
  if (REPORT_GUARDED.has(targetStatus)) {
    if (!fs.existsSync(reportPath)) {
      refused('report_missing',
        `status "${targetStatus}" requires the report file ${reportPath} before the append`);
    }
    reportGuard = true;
  } else if (targetStatus === 'stopped') {
    reportGuard = false;
  }

  const dispatch = dispatchCrossCheck(zone, a.stem, session);
  const progressText = readText(progressPath, { allowMissing: true });
  const flags = scanStampFlags(stateData === null ? null : stateData.last_heartbeat, progressText);
  flags.push(...dispatch.flags);

  const ts = utcNow();
  const stateOut = stateData === null
    ? createMicroState({
      zone, stem: a.stem, session, status: targetStatus, step, ts, iteration, branch, worktree,
    })
    : updateMicroState({ doc: parseDoc(stateText, KIND.MICRO), status: targetStatus, step, ts });
  const line = formatProgressLine({ ts, step, action, artifacts });

  ensureZoneDir(zone.dir);
  writeStateFile(statePath, stateOut);
  try {
    appendLine(progressPath, line);
  } catch (err) {
    if (err instanceof ScriptError) {
      failed('progress_append_failed', `${err.reason}: ${err.detail}`);
    }
    failed('progress_append_failed', String((err && err.message) || err));
  }

  return {
    command: 'append',
    zone: zone.zone,
    stem: a.stem,
    session,
    files: {
      state: stateData === null ? 'created' : 'updated',
      progress: progressText === null ? 'created' : 'appended',
    },
    status: targetStatus,
    current_step: step,
    heartbeat: ts,
    dispatch_checked: dispatch.checked,
    report_guard: reportGuard,
    stamp_flags: flags,
  };
}

function cmdStopFile(a, execDir) {
  if (!STOP_OPS.has(a.op)) refused('bad_op', '--op must be create|delete');
  const name = a.file === undefined ? 'watchdog.stop' : a.file;
  if (!STOP_FILES.has(name)) refused('bad_file', '--file must be watchdog.stop or stall.stop');
  const file = path.join(execDir, name);
  if (a.op === 'create') {
    if (fs.existsSync(file)) {
      return { command: 'stop-file', op: 'create', file, created: false, already: true };
    }
    try {
      fs.writeFileSync(file, '', { encoding: 'utf8' });
    } catch (err) {
      failed('fs_error', `${err.code || 'error'}: ${err.message}`);
    }
    return { command: 'stop-file', op: 'create', file, created: true, already: false };
  }
  try {
    fs.unlinkSync(file);
    return { command: 'stop-file', op: 'delete', file, deleted: true };
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { command: 'stop-file', op: 'delete', file, deleted: false };
    }
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
}

function quotedPath(value) {
  return `"${String(value).replace(/"/g, '\\"')}"`;
}

function cmdWatchdogArgv(a, execDir) {
  const stateFile = path.join(execDir, 'state.yaml');
  let text;
  try {
    text = fs.readFileSync(stateFile, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') refused('no_state', `state.yaml is absent under ${execDir}`);
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
  const m = text.match(/^\s*heartbeat_timeout_min:\s*(\d+)\s*$/m);
  const fromState = m ? Number(m[1]) : null;
  const timeout = fromState !== null && fromState > 0 ? fromState : 7;

  const argv = [
    '--dir', execDir,
    '--stop-file', path.join(execDir, 'watchdog.stop'),
    '--timeout-min', String(timeout),
  ];
  const passthrough = [
    ['--first-sec', a.firstSec],
    ['--poll-sec', a.pollSec],
    ['--max-lifetime-sec', a.maxLifetimeSec],
  ];
  for (const [flag, value] of passthrough) {
    if (value === undefined) continue;
    argv.push(flag, String(positiveInt(value, flag, 'bad_value')));
  }
  const commandLine = [
    'node',
    quotedPath(WATCHDOG),
    ...argv.map((value, index) => (
      index > 0 && (argv[index - 1] === '--dir' || argv[index - 1] === '--stop-file')
        ? quotedPath(value)
        : value
    )),
  ].join(' ');
  return {
    command: 'watchdog-argv',
    script: WATCHDOG,
    argv,
    command_line: commandLine,
  };
}

// --- dispatch and entry point --------------------------------------------------

export function dispatch(argv) {
  const a = parseArgs(argv);
  if (a.command === 'append') assertStem(a.stem);
  const execDir = resolveExecDir(a);
  if (a.command === 'append') return cmdAppend(a, execDir);
  if (a.command === 'stop-file') return cmdStopFile(a, execDir);
  return cmdWatchdogArgv(a, execDir);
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
