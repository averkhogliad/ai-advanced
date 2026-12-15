#!/usr/bin/env node
/**
 * dev-loop operation guard (contract: docs/plans/dev-loop-scripts-stage-2.md,
 * sections 2-5 and 12; canonical behavior: references/state-machine.md sections
 * 2, 4, 5, 6, 7, references/state-schema.md sections 3, 5, 6).
 *
 * Single entry point for the deterministic part of the cycle protocol:
 *   transition      — validate a task/loop transition and apply it through the WAL;
 *   dispatch-plan   — read-only round computation (promotions/slots/areas/route);
 *   dispatch-apply  — apply a dispatch round (promote PENDING->READY, launch READY->RUNNING);
 *   retry-check     — read-only infra-retry decision (budget.max_infra_retries);
 *   resume-target   — read-only resume target (blocked_from primary, log fallback);
 *   report-check    — read-only presence/consistency verdict of a role report
 *                     (stage 4; contract: docs/plans/dev-loop-scripts-stage-4.md).
 *
 * No managed file is written here: every mutation is a spawn of
 * `dev-loop-wal.mjs apply-state` (one WAL transaction of stage 1). The agent
 * passes identifiers (plan-id, task-id); paths are derived from the repository.
 *
 * Exit codes and stdout (one JSON line in every case):
 *   0 — done / read-only report: {"ok": true, "command": "...", ...}
 *   2 — refused: a guard or precondition stopped the operation; nothing changed
 *   3 — failed: a started operation broke; see the detail before any retry
 *   4 — malformed input or a file that does not match its format
 *
 * A refusal is a blocker for the agent: report it, never work around it with a
 * direct edit of state.yaml or log.md.
 *
 * Node stdlib only; imports are node:* and the local library layer.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ScriptError, KINDS, exitCodeOf } from './lib/errors.mjs';
import { KIND, parseDoc, readData } from './lib/state-io.mjs';
import { parseLogLine } from './lib/journal.mjs';
import {
  rowsFor, forbiddenPair, statusesFor,
} from './lib/transitions.mjs';
import {
  computeDispatch, evaluateGuards, iterationFirstOrKeep, iterationNext,
  sessionNext, logBlockedOrigin, resumeTargetFromOrigin, isBlockedOrigin,
} from './lib/guards.mjs';
import { REPORT_ROLES, validateReport, absentReport } from './lib/report-parse.mjs';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WAL = path.join(SCRIPT_DIR, 'dev-loop-wal.mjs');
const USAGE = 'usage: node dev-loop-op.mjs '
  + '<transition|dispatch-plan|dispatch-apply|retry-check|resume-target|report-check> '
  + '[--repo <path>] [--plan <id>] [--to <STATUS>] [--level task|loop] [--task <id>] '
  + '[--clause <name>] [--evidence <path|event:<id>>]... [--branch <name>] [--worktree <path>] '
  + '[--detail <text>] [--op promote|launch] [--tasks <csv>] [--dry-run] '
  + '[--role coder|reviewer|qa|gate-reviewer|integration|reset] [--iteration <n>]';

class OpError extends ScriptError {
  constructor(kind, reason, detail, extra = {}) {
    super(kind, reason, detail);
    this.name = 'OpError';
    Object.assign(this, extra);
  }
}

function refused(reason, detail, extra) {
  throw new OpError(KINDS.REFUSED, reason, detail, extra);
}

function failed(reason, detail, extra) {
  throw new OpError(KINDS.FAILURE, reason, detail, extra);
}

function malformed(reason, detail, extra) {
  throw new OpError(KINDS.MALFORMED, reason, detail, extra);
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

function singleLine(value, name) {
  if (typeof value !== 'string') malformed('bad_value', `${name} must be a string`);
  if (/[\r\n\u2028\u2029]/.test(value)) malformed('bad_value', `${name} must be a single line`);
  return value;
}

// --- argument surface ----------------------------------------------------------

const FLAGS = {
  transition: new Set([
    '--repo', '--plan', '--to', '--level', '--task', '--clause', '--evidence',
    '--branch', '--worktree', '--detail', '--dry-run',
  ]),
  'dispatch-plan': new Set(['--repo', '--plan']),
  'dispatch-apply': new Set([
    '--repo', '--plan', '--op', '--tasks', '--task', '--branch', '--worktree',
    '--evidence', '--detail', '--dry-run',
  ]),
  'retry-check': new Set(['--repo', '--plan', '--task']),
  'resume-target': new Set(['--repo', '--plan']),
  'report-check': new Set(['--repo', '--plan', '--role', '--task', '--iteration']),
};

const NAMES = {
  '--repo': 'repo',
  '--plan': 'plan',
  '--to': 'to',
  '--level': 'level',
  '--task': 'task',
  '--clause': 'clause',
  '--evidence': 'evidence',
  '--branch': 'branch',
  '--worktree': 'worktree',
  '--detail': 'detail',
  '--op': 'op',
  '--tasks': 'tasks',
  '--role': 'role',
  '--iteration': 'iteration',
};

function parseArgs(argv) {
  const command = argv[0];
  if (typeof command !== 'string' || !FLAGS[command]) refused('unknown_command', USAGE);
  const spec = FLAGS[command];
  const a = { command, repo: process.cwd(), dryRun: false, evidence: [] };
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--') && token.includes('=')) {
      const index = token.indexOf('=');
      const flag = token.slice(0, index);
      if (!spec.has(flag)) {
        refused('unknown_argument', `${flag} is not an accepted argument; managed files are never passed as paths`);
      }
      const name = NAMES[flag];
      if (!name) refused('unknown_argument', `${flag} is not an accepted argument`);
      const value = token.slice(index + 1);
      if (name === 'evidence') a.evidence.push(value);
      else a[name] = value;
      continue;
    }
    if (!spec.has(token)) {
      refused('unknown_argument', `${token} is not an accepted argument; managed files are never passed as paths`);
    }
    if (token === '--dry-run') {
      a.dryRun = true;
      continue;
    }
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) {
      refused('missing_argument', `missing value for ${token}`);
    }
    const name = NAMES[token];
    if (name === 'evidence') a.evidence.push(value);
    else a[name] = value;
  }
  if (a.plan === undefined) refused('missing_argument', `${command} requires --plan`);
  return a;
}

// --- repository and read helpers ----------------------------------------------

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

function executionDir(repo, plan) {
  return path.join(repo, '.execution', plan);
}

function stateFile(repo, plan) {
  return path.join(executionDir(repo, plan), 'state.yaml');
}

function logFile(repo, plan) {
  return path.join(executionDir(repo, plan), 'log.md');
}

function readText(file, { allowMissing = false } = {}) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' && allowMissing) return null;
    failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
}

function scanLog(text) {
  const entries = [];
  const damaged = [];
  let maxAll = null;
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
      if (maxAll === null || entry.event_id > maxAll) maxAll = entry.event_id;
    } catch (err) {
      damaged.push({ line_no: i + 1, reason: err instanceof ScriptError ? err.reason : 'bad_line' });
      const scanRaw = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
      const match = /^\s*(\d+)\s*\|/.exec(scanRaw);
      if (match) {
        const id = Number(match[1]);
        if (Number.isSafeInteger(id) && (maxAll === null || id > maxAll)) maxAll = id;
      }
    }
  }
  return { entries, damaged, maxAll };
}

function loadState(repo, plan) {
  const file = stateFile(repo, plan);
  const text = readText(file, { allowMissing: true });
  if (text === null) refused('no_state', `state.yaml not found: ${file}`);
  const doc = parseDoc(text, KIND.STATE);
  const data = readData(KIND.STATE, text);
  if (data.plan_id !== plan) {
    refused('bad_from', `state.yaml plan_id is ${String(data.plan_id)}, expected ${plan}`);
  }
  return { file, text, doc, data };
}

function loadLog(repo, plan) {
  return scanLog(readText(logFile(repo, plan), { allowMissing: true }) ?? '');
}

function requireWalConsistent(data, scan) {
  const lastApplied = data.last_applied_event_id ?? 0;
  const pending = scan.entries.filter((entry) => entry.event_id > lastApplied)
    .map((entry) => entry.event_id)
    .filter((id, index, all) => all.indexOf(id) === index)
    .sort((x, y) => x - y);
  if (pending.length > 0) {
    refused('incomplete_state', `the log has pending event ids: ${pending.join(', ')}; run dev-loop-wal check/recover first`);
  }
  const max = scan.maxAll ?? 0;
  if (lastApplied > max) {
    refused('state_log_inconsistent', `last_applied_event_id ${lastApplied} is beyond the last log id ${max}; the log tail is lost`);
  }
}

function indexRows(repo, plan) {
  const text = readText(path.join(repo, '.execution', 'index.md'), { allowMissing: true });
  if (text === null) return [];
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const parts = line.split('|').map((part) => part.trim());
    if (parts.length < 3 || parts[0] === '') continue;
    if (parts[0] === plan) continue;
    let blockedFrom = null;
    if (parts[1] === 'BLOCKED') {
      const other = readText(stateFile(repo, parts[0]), { allowMissing: true });
      if (other !== null) {
        try {
          const data = readData(KIND.STATE, other);
          const doc = parseDoc(other, KIND.STATE);
          blockedFrom = doc.root.entries.has('blocked_from') ? data.blocked_from : null;
          if (blockedFrom === null) {
            const otherLog = readText(logFile(repo, parts[0]), { allowMissing: true }) ?? '';
            const fact = logBlockedOrigin(scanLog(otherLog).entries);
            if (fact !== null) blockedFrom = fact.origin;
          }
        } catch {
          blockedFrom = null;
        }
      }
    }
    rows.push({ plan: parts[0], status: parts[1], blocked_from: blockedFrom });
  }
  return rows;
}

function preconditionStatuses(repo, data) {
  const map = new Map();
  for (const plan of data.precondition_cycles ?? []) {
    try {
      const text = readText(stateFile(repo, plan), { allowMissing: true });
      map.set(plan, text === null ? null : readData(KIND.STATE, text).status);
    } catch {
      map.set(plan, null);
    }
  }
  return map;
}

function gitHead(repo, branch) {
  if (typeof branch !== 'string' || branch === '') return null;
  const res = spawnSync('git', ['rev-parse', branch], { cwd: repo, encoding: 'utf8' });
  if (res.error || res.status !== 0) return null;
  const head = res.stdout.trim();
  return head === '' ? null : head;
}

function topLevelFieldExists(doc, name) {
  return doc.root.entries.has(name);
}

function taskOrRefuse(data, id) {
  const task = data.tasks.find((entry) => entry.id === id);
  if (!task) refused('bad_from', `task ${id} is not in state.yaml`);
  return task;
}

// --- evidence ------------------------------------------------------------------

function checkEvidence(values, repo, plan, entries) {
  const checked = [];
  for (const value of values) {
    if (typeof value !== 'string' || value.trim() === '') {
      refused('evidence_bad_ref', 'an empty --evidence value is not a path or an event reference');
    }
    if (value.startsWith('event:')) {
      const raw = value.slice('event:'.length);
      if (!/^(0|[1-9]\d*)$/.test(raw)) {
        refused('evidence_bad_ref', `event reference is not a non-negative integer: ${value}`);
      }
      const id = Number(raw);
      if (!entries.some((entry) => entry.event_id === id)) {
        refused('evidence_bad_ref', `event ${id} is not present in log.md`);
      }
      checked.push(value);
      continue;
    }
    const candidates = path.isAbsolute(value)
      ? [value]
      : [path.join(executionDir(repo, plan), value), path.join(repo, value)];
    if (!candidates.some((candidate) => fs.existsSync(candidate))) {
      refused('evidence_not_found', `evidence file does not exist: ${value}`);
    }
    checked.push(value);
  }
  return checked;
}

// --- transition resolution -----------------------------------------------------

function iterationNewFor(from, task) {
  if (from === 'READY') return iterationFirstOrKeep(task);
  if (from === 'REWORK') return iterationNext(task);
  return task?.iteration;
}

function sessionNewFor(from, task) {
  if (from === 'READY') return sessionNext(task);
  if (from === 'REWORK') return 1;
  return task?.session;
}

function selectedClause(row, clauseName, level, from, to) {
  const names = row.clauses.map((entry) => entry.name);
  if (clauseName !== undefined) {
    const clause = row.clauses.find((entry) => entry.name === clauseName);
    if (!clause) refused('bad_clause', `unknown clause "${clauseName}" for ${level} ${from}→${to}; expected one of: ${names.join(', ')}`);
    return clause;
  }
  if (row.clauses.length === 1) return row.clauses[0];
  refused('bad_clause', `transition ${level} ${from}→${to} has several clauses; pass --clause <name>: ${names.join(', ')}`);
}

function recoveredOrigin(data, entries) {
  if (isBlockedOrigin(data.blocked_from)) {
    return { origin: data.blocked_from, source: 'blocked_from' };
  }
  const fromLog = logBlockedOrigin(entries);
  if (fromLog) return { origin: fromLog.origin, source: 'log' };
  return null;
}

function resolveEdits(clause, ctx) {
  const edits = [];
  for (const template of clause.edits) {
    if (template.value === '$branch' && ctx.args.branch === undefined) continue;
    if (template.value === '$worktree' && ctx.args.worktree === undefined) continue;
    const targetPath = typeof template.path === 'string'
      ? template.path.replace(/\$task/g, ctx.task?.id ?? '$task')
      : template.path;
    if (template.op === 'set-null' && !targetPath.includes('.')
      && !topLevelFieldExists(ctx.doc, targetPath)) {
      continue; // an older cycle file has no such field; the log fact remains the fallback
    }
    let value = template.value;
    if (value === '$from') value = ctx.from;
    else if (value === '$to') value = ctx.to;
    else if (value === '$iteration_new') value = ctx.iterationNew;
    else if (value === '$session_new') value = ctx.sessionNew;
    else if (value === '$branch') value = ctx.args.branch;
    else if (value === '$worktree') value = ctx.args.worktree;
    const edit = { op: template.op, path: targetPath };
    if (template.op === 'bump') edit.n = template.n ?? 1;
    else if (template.op !== 'set-null') edit.value = value;
    if (template.reason) edit.reason = template.reason;
    edits.push(edit);
  }
  return edits;
}

function detailFor(ctx, evidence) {
  const parts = [`${ctx.from}→${ctx.to}`];
  if (ctx.clause.name !== 'default') parts.push(`clause=${ctx.clause.name}`);
  if (ctx.args.detail !== undefined) parts.push(singleLine(ctx.args.detail, '--detail'));
  for (const value of evidence) parts.push(`evidence=${value}`);
  return parts.join(' | ');
}

function spawnApplyState({ repo, plan, event, task, detail, edits, extraArgs = [] }) {
  const args = ['apply-state', '--repo', repo, '--plan', plan, '--event', event,
    '--detail', detail, ...extraArgs];
  if (task !== null && task !== undefined) args.push('--task', task);
  for (const edit of edits) {
    if (edit.op === 'set') args.push('--set', `${edit.path}=${String(edit.value)}`);
    else if (edit.op === 'set-null') {
      args.push('--setnull', edit.path);
      if (edit.reason) args.push('--reason', edit.reason);
    } else if (edit.op === 'bump') {
      args.push('--bump', edit.n === 1 ? edit.path : `${edit.path}=${edit.n}`);
    } else {
      malformed('bad_edits', `unsupported edit operation for apply-state: ${String(edit.op)}`);
    }
  }
  const res = spawnSync(process.execPath, [WAL, ...args], { cwd: repo, encoding: 'utf8' });
  if (res.error) failed('spawn_failed', `dev-loop-wal.mjs could not be spawned: ${res.error.message}`);
  const lines = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  let json = null;
  try {
    json = JSON.parse(lines[lines.length - 1] ?? '');
  } catch {
    json = null;
  }
  if (!json) {
    failed('spawn_failed', `dev-loop-wal.mjs returned no JSON (exit ${String(res.status)}): ${(res.stderr || '').trim()}`);
  }
  if (res.status !== 0 || json.ok !== true) {
    const kind = res.status === 2 ? KINDS.REFUSED : (res.status === 4 ? KINDS.MALFORMED : KINDS.FAILURE);
    throw new OpError(kind, json.reason ?? 'apply_state_failed', json.detail ?? 'dev-loop-wal.mjs refused the mutation');
  }
  return json;
}

function contextFor({ repo, plan, state, scan, level, task, args }) {
  const from = level === 'task' ? task.status : state.data.status;
  const needFacts = true; // the fact set is small; one git rev-parse per transition is the sanctioned cost
  const origin = level === 'loop' ? recoveredOrigin(state.data, scan.entries) : null;
  return {
    repo,
    plan,
    doc: state.doc,
    data: state.data,
    level,
    task,
    args,
    from,
    to: args.to,
    entries: scan.entries,
    index: needFacts ? indexRows(repo, plan) : [],
    preconditionStatuses: needFacts ? preconditionStatuses(repo, state.data) : new Map(),
    planBaseHead: needFacts ? gitHead(repo, state.data.base_branch) : null,
    originTarget: origin?.origin ? resumeTargetFromOrigin(origin.origin) : null,
    originSource: origin?.source ?? null,
    iterationNew: level === 'task' ? iterationNewFor(from, task) : undefined,
    sessionNew: level === 'task' ? sessionNewFor(from, task) : undefined,
  };
}

function applyTransition({ repo, plan, state, scan, level, task, args, command = 'transition' }) {
  if (level !== 'task' && level !== 'loop') refused('bad_level', '--level must be task or loop');
  if (level === 'task' && !task) refused('missing_argument', 'a task transition requires --task');
  if (level === 'loop' && task) refused('unknown_argument', '--level loop does not accept --task');
  const from = level === 'task' ? task.status : state.data.status;
  const to = args.to;
  if (!statusesFor(level).includes(to)) {
    refused('bad_to', `--to must be one of ${statusesFor(level).join(', ')} for ${level}`);
  }
  if (forbiddenPair(level, from, to)) {
    refused('forbidden_transition', `forbidden ${level} transition ${from}→${to}`, { from, to, level, task: task?.id });
  }

  let rows = rowsFor(level, from, to);
  if (rows.length === 0) {
    refused('unknown_transition', `no ${level} transition ${from}→${to} in the closed table`, { from, to, level, task: task?.id });
  }
  rows = rows.filter((row) => row.to === to);
  if (rows.length > 1) refused('unknown_transition', `ambiguous table rows for ${level} ${from}→${to}`);

  const clause = selectedClause(rows[0], args.clause, level, from, to);
  const ctx = contextFor({ repo, plan, state, scan, level, task, args });
  ctx.clause = clause;

  const failures = evaluateGuards(clause.guards, ctx);
  if (failures.length > 0) {
    const detail = failures.map((entry) => `${entry.guard}: ${entry.reason} (${entry.detail})`).join('; ');
    refused('guard_failed', detail, {
      guards_failed: failures, from, to, level, task: task?.id,
    });
  }

  let evidence = [];
  const requiredEvidence = clause.evidence ? (clause.minEvidence ?? 1) : 0;
  if (requiredEvidence > 0 && args.evidence.length < requiredEvidence) {
    refused('evidence_missing', `${level} ${from}→${to} requires at least ${requiredEvidence} --evidence value(s) (${clause.name})`, { from, to, level, task: task?.id });
  }
  evidence = checkEvidence(args.evidence, repo, plan, scan.entries);

  const edits = resolveEdits(clause, ctx);
  const detail = detailFor(ctx, evidence);
  if (args.dryRun) {
    return {
      command, plan, level, task: task?.id ?? null, from, to, clause: clause.name,
      event: clause.event, edits, detail, dry_run: true,
      would: { event: clause.event, edits, detail },
    };
  }

  const applied = spawnApplyState({
    repo, plan, event: clause.event, task: level === 'task' ? task.id : null, detail, edits,
  });
  return {
    command, plan, level, task: task?.id ?? null, from, to, clause: clause.name,
    event: clause.event, event_id: applied.event_id, detail, edits,
    state: applied.state,
  };
}

// --- commands ------------------------------------------------------------------

function cmdTransition(a, { repo }) {
  assertId(a.plan, 'plan-id');
  if (a.to === undefined) refused('missing_argument', 'transition requires --to');
  if (a.task !== undefined) assertTaskId(a.task);
  const level = a.level ?? (a.task !== undefined ? 'task' : 'loop');
  if (level !== 'task' && level !== 'loop') refused('bad_level', '--level must be task or loop');
  if (level === 'task' && a.task === undefined) refused('missing_argument', 'a task transition requires --task');
  if (level === 'loop' && a.task !== undefined) refused('unknown_argument', '--level loop does not accept --task');
  if (a.detail !== undefined) singleLine(a.detail, '--detail');
  if (a.branch !== undefined) singleLine(a.branch, '--branch');
  if (a.worktree !== undefined) singleLine(a.worktree, '--worktree');

  const state = loadState(repo, a.plan);
  const scan = loadLog(repo, a.plan);
  requireWalConsistent(state.data, scan);
  const task = level === 'task' ? taskOrRefuse(state.data, a.task) : null;
  return applyTransition({ repo, plan: a.plan, state, scan, level, task, args: a });
}

function cmdDispatchPlan(a, { repo }) {
  assertId(a.plan, 'plan-id');
  const state = loadState(repo, a.plan);
  const scan = loadLog(repo, a.plan);
  const plan = computeDispatch(state.data);
  return {
    command: 'dispatch-plan', plan: a.plan, ...plan,
    wal_consistent: (state.data.last_applied_event_id ?? 0) === (scan.maxAll ?? 0),    state: { status: state.data.status, last_applied_event_id: state.data.last_applied_event_id },
  };
}

function commandResults(results) {
  return results.map((entry) => ({
    task: entry.task, from: entry.from, to: entry.to, event: entry.event,
    event_id: entry.event_id, clause: entry.clause,
  }));
}

function cmdDispatchApply(a, { repo }) {
  assertId(a.plan, 'plan-id');
  if (a.op !== 'promote' && a.op !== 'launch') refused('bad_op', '--op must be promote or launch');
  const state = loadState(repo, a.plan);
  const scan = loadLog(repo, a.plan);
  requireWalConsistent(state.data, scan);

  if (a.op === 'promote') {
    if (a.tasks === undefined) refused('missing_argument', 'dispatch-apply --op promote requires --tasks <csv>');
    if (a.task !== undefined) refused('unknown_argument', '--op promote uses --tasks, not --task');
    if (a.branch !== undefined || a.worktree !== undefined) {
      refused('unknown_argument', '--branch/--worktree are launch arguments');
    }
    const ids = a.tasks.split(',').map((id) => id.trim()).filter(Boolean);
    if (ids.length === 0) refused('missing_argument', '--tasks must list at least one task id');
    const unique = [...new Set(ids)];
    if (unique.length !== ids.length) refused('bad_id', '--tasks must not repeat a task id');
    for (const id of unique) assertTaskId(id);
    for (const id of unique) {
      const task = taskOrRefuse(state.data, id);
      if (task.status !== 'PENDING') {
        refused('bad_from', `task ${id} is ${task.status}, not PENDING; re-read dispatch-plan`, { task: id, from: task.status });
      }
    }
    if (a.dryRun) {
      const would = unique.map((id) => {
        const task = taskOrRefuse(state.data, id);
        return applyTransition({
          repo, plan: a.plan, state, scan, level: 'task', task,
          args: { to: 'READY', evidence: [], dryRun: true },
          command: 'transition',
        });
      });
      return {
        command: 'dispatch-apply', plan: a.plan, op: 'promote', dry_run: true,
        would: would.map((entry) => ({
          task: entry.task, from: entry.from, to: entry.to, event: entry.event,
          clause: entry.clause,
        })),
      };
    }
    // Preflight every guard before the first spawn: a refusal must leave the
    // state untouched (exit 2), not stop halfway through the round.
    for (const id of unique) {
      const task = taskOrRefuse(state.data, id);
      applyTransition({
        repo, plan: a.plan, state, scan, level: 'task', task,
        args: { to: 'READY', evidence: [], dryRun: true },
        command: 'transition',
      });
    }
    const results = unique.map((id) => {
      const task = taskOrRefuse(state.data, id);
      return applyTransition({
        repo, plan: a.plan, state, scan, level: 'task', task,
        args: { to: 'READY', evidence: [], dryRun: false },
        command: 'transition',
      });
    });
    return {
      command: 'dispatch-apply', plan: a.plan, op: 'promote',
      applied: commandResults(results),
      state: { last_applied_event_id: results[results.length - 1]?.event_id ?? state.data.last_applied_event_id },
    };
  }

  if (a.task === undefined) refused('missing_argument', 'dispatch-apply --op launch requires --task');
  if (a.tasks !== undefined) refused('unknown_argument', '--op launch uses --task, not --tasks');
  assertTaskId(a.task);
  const task = taskOrRefuse(state.data, a.task);
  if (task.status !== 'READY') {
    refused('bad_from', `task ${a.task} is ${task.status}, not READY`, { task: a.task, from: task.status });
  }
  return applyTransition({
    repo, plan: a.plan, state, scan, level: 'task', task,
    args: {
      to: 'RUNNING', evidence: a.evidence, branch: a.branch, worktree: a.worktree,
      detail: a.detail, dryRun: a.dryRun,
    },
    command: 'dispatch-apply',
  });
}

function cmdRetryCheck(a, { repo }) {
  assertId(a.plan, 'plan-id');
  if (a.task === undefined) refused('missing_argument', 'retry-check requires --task');
  assertTaskId(a.task);
  const state = loadState(repo, a.plan);
  const task = taskOrRefuse(state.data, a.task);
  if (task.status !== 'RUNNING') {
    refused('bad_from', `task ${a.task} is ${task.status}, not RUNNING; infra-retry is legal only from RUNNING`, { task: a.task, from: task.status });
  }
  const cap = Number.isSafeInteger(state.data.budget?.max_infra_retries)
    ? state.data.budget.max_infra_retries
    : 2;
  const retries = Number.isSafeInteger(task.infra_retries) ? task.infra_retries : 0;
  const session = Number.isSafeInteger(task.session) ? task.session : 0;
  if (retries < cap) {
    return {
      command: 'retry-check', plan: a.plan, task: a.task, allowed: true,
      next_action: 'infra_retry', infra_retries: retries, cap,
      next_infra_retries: retries + 1, next_session: session + 1,
    };
  }
  return {
    command: 'retry-check', plan: a.plan, task: a.task, allowed: false,
    route: 'BLOCKED(EXTERNAL)', reason: 'infra_cap_exhausted',
    infra_retries: retries, cap,
  };
}

function cmdResumeTarget(a, { repo }) {
  assertId(a.plan, 'plan-id');
  const state = loadState(repo, a.plan);
  const scan = loadLog(repo, a.plan);
  const data = state.data;
  const blockers = data.blockers ?? [];

  if (data.status === 'PAUSED') {
    if (data.paused_from !== 'RUNNING' && data.paused_from !== 'GATE') {
      refused('target_mismatch', `PAUSED with paused_from=${String(data.paused_from)}; expected RUNNING or GATE`);
    }
    return {
      command: 'resume-target', plan: a.plan, status: data.status,
      target: data.paused_from, origin_source: 'paused_from',
      blocked_from: data.blocked_from, log_origin: null,
      preconditions_ok: true, active_blockers: blockers.map(summaryBlocker),
    };
  }

  if (data.status !== 'BLOCKED') {
    refused('bad_from', `status ${String(data.status)} is neither PAUSED nor BLOCKED`);
  }

  const field = data.blocked_from;
  const hasField = state.doc.root.entries.has('blocked_from');
  const logFact = logBlockedOrigin(scan.entries);
  const logOrigin = logFact?.origin ?? null;
  if (hasField && field !== null && !isBlockedOrigin(field)) {
    refused('target_mismatch', `blocked_from=${String(field)} is not one of RUNNING|GATE|PLANNING|PLANNED`);
  }

  let origin;
  let originSource;
  if (hasField) {
    if (field === null) {
      if (logOrigin !== null) {
        refused('blocked_from_mismatch', `state blocked_from=null, log origin=${logOrigin}; route: recovery`, {
          blocked_from: null, log_origin: logOrigin,
        });
      }
      refused('origin_undecidable', 'BLOCKED with an explicit null blocked_from and no <STATUS>→BLOCKED event in log.md; Orchestrator decision required');
    }
    if (logOrigin !== null && logOrigin !== field) {
      refused('blocked_from_mismatch', `state blocked_from=${field}, log origin=${logOrigin}; route: recovery`, {
        blocked_from: field, log_origin: logOrigin,
      });
    }
    origin = field;
    originSource = 'blocked_from';
  } else {
    if (logOrigin === null) {
      refused('origin_undecidable', 'BLOCKED without blocked_from and without a <STATUS>→BLOCKED event in log.md; Orchestrator decision required');
    }
    origin = logOrigin;
    originSource = 'log';
  }
  const target = resumeTargetFromOrigin(origin);
  if (target === null) {
    refused('target_mismatch', `recovered origin ${String(origin)} has no resume target`);
  }
  const checkBlockers = target !== 'PLANNED';
  const preconditionsOk = !checkBlockers || blockers.length === 0;
  return {
    command: 'resume-target', plan: a.plan, status: data.status,
    target, origin_source: originSource,
    blocked_from: field, log_origin: logOrigin,
    preconditions_ok: preconditionsOk,
    active_blockers: blockers.map(summaryBlocker),
    preconditions_checked: checkBlockers,
  };
}

function summaryBlocker(blocker) {
  return { id: blocker.id, task: blocker.task, category: blocker.category };
}

// --- report-check --------------------------------------------------------------

function reportRelativePath(plan, role, task, iteration) {
  const gate = role === 'qa' || role === 'gate-reviewer';
  const dir = gate ? 'gate' : `tasks/${task}`;
  const stem = role === 'gate-reviewer' ? 'reviewer' : role;
  const name = role === 'integration' ? 'integration.md' : `${stem}-r${iteration}.md`;
  return `.execution/${plan}/${dir}/${name}`;
}

function cmdReportCheck(a, { repo }) {
  assertId(a.plan, 'plan-id');
  if (a.role === undefined) refused('missing_argument', 'report-check requires --role');
  if (!REPORT_ROLES.includes(a.role)) {
    refused('bad_role', `--role must be one of ${REPORT_ROLES.join(', ')}`);
  }
  const gateRole = a.role === 'qa' || a.role === 'gate-reviewer';
  if (gateRole && a.task !== undefined) {
    refused('flag_mismatch', `--task is not accepted for role ${a.role}`);
  }
  if (a.role === 'integration' && a.iteration !== undefined) {
    refused('flag_mismatch', '--iteration is not accepted for role integration');
  }
  if (!gateRole && a.task === undefined) {
    refused('missing_argument', `report-check --role ${a.role} requires --task`);
  }
  if (a.role !== 'integration' && a.iteration === undefined) {
    refused('missing_argument', `report-check --role ${a.role} requires --iteration`);
  }
  if (a.task !== undefined) assertTaskId(a.task);
  let iteration = null;
  if (a.iteration !== undefined) {
    if (!/^[1-9]\d*$/.test(a.iteration)) {
      refused('bad_iteration', '--iteration must be a positive integer (r<N>)');
    }
    iteration = Number(a.iteration);
    if (!Number.isSafeInteger(iteration)) refused('bad_iteration', '--iteration is out of range');
  }

  const file = reportRelativePath(a.plan, a.role, a.task, iteration);
  const target = path.join(repo, ...file.split('/'));
  let text;
  try {
    text = fs.readFileSync(target, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return {
        command:'report-check', plan:a.plan, role:a.role, file, ...absentReport(),
      };
    }
    failed('read_failed', `${err.code || 'error'}: ${err.message}`);
  }
  return {
    command:'report-check',
    plan:a.plan,
    role:a.role,
    file,
    ...validateReport({ text, role:a.role, task:a.task ?? null, iteration }),
  };
}

// --- dispatch ------------------------------------------------------------------

const COMMANDS = {
  transition: cmdTransition,
  'dispatch-plan': cmdDispatchPlan,
  'dispatch-apply': cmdDispatchApply,
  'retry-check': cmdRetryCheck,
  'resume-target': cmdResumeTarget,
  'report-check': cmdReportCheck,
};

export function dispatch(argv) {
  const a = parseArgs(argv);
  if (a.dryRun && !['transition', 'dispatch-apply'].includes(a.command)) {
    refused('unknown_argument', '--dry-run is only valid for transition and dispatch-apply');
  }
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

function samePath(left, right) {
  const l = process.platform === 'win32' ? realOrResolved(left).toLowerCase() : realOrResolved(left);
  const r = process.platform === 'win32' ? realOrResolved(right).toLowerCase() : realOrResolved(right);
  return l === r;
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
    const payload = {
      ok: false,
      reason: scriptError ? err.reason : 'error',
      detail: scriptError ? err.detail : String((err && err.message) || err),
    };
    if (scriptError) {
      if (err.guards_failed) payload.guards_failed = err.guards_failed;
      if (err.from !== undefined) payload.from = err.from;
      if (err.to !== undefined) payload.to = err.to;
      if (err.level !== undefined) payload.level = err.level;
      if (err.task !== undefined) payload.task = err.task;
      if (err.blocked_from !== undefined) payload.blocked_from = err.blocked_from;
      if (err.log_origin !== undefined) payload.log_origin = err.log_origin;
    }
    process.stdout.write(JSON.stringify(payload) + '\n');
    return exitCodeOf(scriptError ? err : KINDS.FAILURE);
  }
}

if (isEntryPoint()) {
  process.exit(run(process.argv.slice(2)));
}
