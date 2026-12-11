#!/usr/bin/env node
/**
 * dev-loop filesystem guard (contract: references/git-lifecycle.md, section 2a).
 *
 * Single entry point for the filesystem-mutating mechanics of the Loop: the
 * cycle root, the cycle structure, task worktrees, task branches, the staged
 * reset and the boundary check of state.yaml. The agent passes identifiers
 * (plan-id, task-id); every path is derived here from the project
 * configuration. No command accepts a filesystem path to act upon.
 *
 * Exit codes and stdout (one JSON line in every case):
 *   0 — done:    {"ok": true, "command": "...", ...}
 *   2 — refused: {"ok": false, "reason": "...", "detail": "..."} — nothing changed
 *   3 — failed:  {"ok": false, "reason": "...", "detail": "..."} — a started
 *                 operation stopped; see the detail before any retry
 *
 * A refusal is a blocker for the agent: report it, never work around it with a
 * direct filesystem or git command.
 *
 * Only node stdlib and git. No dependencies.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { NEW_COMMANDS, runNewCommand, removeEmptyCycle } from './lib/git-ops.mjs';
import {
  key, isSamePath, isStrictInside, isAncestorOrEqual, realpathPrefix, chunks,
} from './lib/fs-git.mjs';

const EXIT_OK = 0;
const EXIT_REFUSED = 2;
const EXIT_FAILED = 3;
const MARKER = '.dev-loop-root.json';
const REGISTRY = '.dev-loop-registry.json';
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const USAGE = 'usage: node dev-loop-fs.mjs <root-resolve|cycle-create|cycle-remove|worktree-add|'
  + 'worktree-remove|worktree-recreate|branch-delete|reset-staged|fs-check|liveness-check|restart-requests|'
  + 'branch-create|integration-check|integration-merge|integration-commit|plan-artifacts-commit|'
  + 'plan-base-check|plan-base-fix|finalize> '
  + '[--repo <path>] [--plan <id>] [--task <id>] [--iteration <n>] [--op list|add|clear|merge|clear-conflict] '
  + '[--reason <text>] [--attempt <n>] [--session <n>] [--artifact <path>]... '
  + '[--strategy squash|merge-no-ff|pr|noop] [--phase stage|reset|abort|commit] '
  + '[--return-to working|base|current] [--cause meta-shift|verification-pass] [--detail <text>] '
  + '[--allow-empty] [--dry-run]';

export class Refused extends Error {
  constructor(reason, detail, gitOp = null) {
    super(`${reason}: ${detail}`);
    this.reason = reason;
    this.detail = detail;
    this.gitOp = gitOp;
  }
}

/**
 * A started stage-6 git operation stopped (exit 3). `extra` is spread into the
 * one JSON line, so a conflict list or a git_op payload reaches the agent.
 */
export class Failed extends Error {
  constructor(reason, detail, extra = {}) {
    super(`${reason}: ${detail}`);
    this.reason = reason;
    this.detail = detail;
    this.extra = extra;
  }
}

export function refuse(reason, detail, gitOp = null) {
  throw new Refused(reason, detail, gitOp);
}

// --- paths ---------------------------------------------------------------------

// Path comparison primitives are shared with the stage-6 git layer.
export { key, isSamePath, isStrictInside, isAncestorOrEqual, realpathPrefix };

export function assertId(value, name) {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    refuse('bad_id', `${name} must match ${ID_RE.source}`);
  }
}

/** Task-id grammar of the stage-6 commands: `T1` is legal, `loop` is not. */
export function assertTaskId(value) {
  if (typeof value !== 'string' || !TASK_ID_RE.test(value) || value === 'loop') {
    refuse('bad_id', `task-id must match ${TASK_ID_RE.source} and must not be "loop"`);
  }
}

export function assertCleanAbsolute(p, name) {
  if (typeof p !== 'string' || p.trim() === '') refuse('empty_path', `${name} is empty`);
  if (!path.isAbsolute(p)) refuse('relative_path', `${name} must be absolute`);
  if (p.split(/[\\/]+/).includes('..')) refuse('dotdot', `${name} must not contain ..`);
}

/**
 * A target must not be a filesystem root, must not contain a protected
 * location, and must not lie inside a system directory.
 */
export function assertProtected(target, ctx) {
  if (isSamePath(target, path.parse(path.resolve(target)).root)) {
    refuse('drive_root', `refusing a filesystem root: ${target}`);
  }
  for (const r of ctx.roots) {
    if (isAncestorOrEqual(target, r)) refuse('protected_ancestor', `${target} contains a protected location: ${r}`);
  }
  for (const s of ctx.system) {
    if (s && isStrictInside(s, target)) refuse('system_dir', `${target} is inside a system directory: ${s}`);
  }
}

/**
 * The target is strictly below the base; no segment below the base is a
 * junction or symlink; an existing target resolves to itself.
 */
export function assertNoLinksBelow(base, target) {
  if (!isStrictInside(base, target)) refuse('outside_root', `${target} is not below ${base}`);
  const rel = path.relative(path.resolve(base), path.resolve(target)).split(path.sep).filter(Boolean);
  let cur = path.resolve(base);
  for (const seg of rel) {
    cur = path.join(cur, seg);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    if (st.isSymbolicLink()) refuse('link_in_chain', `junction or symlink in the managed path: ${cur}`);
  }
  if (fs.existsSync(target) && !isSamePath(fs.realpathSync.native(target), target)) {
    refuse('redirected', `real path of ${target} differs from the path itself`);
  }
}

// --- identifiers of the project ------------------------------------------------

/** `git.worktrees_root` of <repo>/dev-loop/config.yaml; null when unset. */
export function readConfiguredBase(repo) {
  let text;
  try {
    text = fs.readFileSync(path.join(repo, 'dev-loop', 'config.yaml'), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  const m = text.match(/^[ \t]*worktrees_root:[ \t]*([^#\r\n]*)/m);
  if (!m) return null;
  let value = m[1].trim();
  const quoted = value.match(/^(["'])(.*)\1$/);
  if (quoted) value = quoted[2].trim();
  if (value === '' || /^(null|~)$/.test(value)) return null;
  return value;
}

/** Base directory for cycle roots: the configured path or the temp default. */
export function resolveBase(configured) {
  if (configured !== null) assertCleanAbsolute(configured, 'git.worktrees_root');
  const base = configured ?? path.join(os.tmpdir(), 'dev-loop');
  return { baseReal: realpathPrefix(base), baseType: configured === null ? 'temp' : 'configured' };
}

function protectedContext(repo) {
  const system = [process.env.SystemRoot, process.env.ProgramFiles, process.env.ProgramData]
    .filter(Boolean).map((p) => realpathPrefix(p));
  return {
    repo,
    roots: [fs.realpathSync.native(os.homedir()), fs.realpathSync.native(os.tmpdir()), repo, fs.realpathSync.native(SKILL_DIR)],
    system,
  };
}

function cycleRoot(ctx, plan) {
  const { baseReal, baseType } = resolveBase(readConfiguredBase(ctx.repo));
  const root = path.join(baseReal, plan);
  if (isStrictInside(ctx.repo, root) || isSamePath(ctx.repo, root)) {
    refuse('inside_repo', `the cycle root must lie outside the repository: ${root}`);
  }
  assertProtected(root, ctx);
  assertNoLinksBelow(baseReal, root);
  return { root, baseReal, baseType };
}

function executionDir(repo, plan) {
  return path.join(repo, '.execution', plan);
}

// --- marker and registry -------------------------------------------------------

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function readMarker(root, plan, baseReal) {
  const marker = readJson(path.join(root, MARKER));
  if (!marker) refuse('no_marker', `not a Dev Loop cycle root (no ${MARKER}): ${root}`);
  if (marker.plan_id !== plan) refuse('foreign_marker', `${root} belongs to plan ${marker.plan_id}`);
  if (typeof marker.base_real !== 'string' || !isSamePath(marker.base_real, baseReal)) {
    refuse('base_moved', `base of ${root} changed since it was created`);
  }
  return marker;
}

function loadRoot(ctx, plan) {
  const { root, baseReal, baseType } = cycleRoot(ctx, plan);
  if (!fs.existsSync(root)) refuse('no_root', `cycle root is absent; run root-resolve first: ${root}`);
  return { root, baseReal, baseType, marker: readMarker(root, plan, baseReal) };
}

function loadRegistry(root, plan) {
  const reg = readJson(path.join(root, REGISTRY));
  if (reg && reg.plan_id !== plan) refuse('foreign_registry', `registry of ${root} belongs to plan ${reg.plan_id}`);
  return reg ?? { schema: 1, plan_id: plan, events: [] };
}

function appendRegistry(root, plan, reg, event) {
  reg.events.push({ seq: reg.events.length + 1, at: new Date().toISOString(), ...event });
  fs.writeFileSync(path.join(root, REGISTRY), JSON.stringify(reg, null, 2) + '\n');
}

/** Latest worktree record of a task and whether a removal followed it. */
function latestTaskRecord(reg, task) {
  let latest = null;
  let removed = false;
  for (const e of reg.events) {
    if (e.task !== task) continue;
    if (e.op === 'add' || e.op === 'recreate') {
      latest = e;
      removed = false;
    } else if (e.op === 'remove' || e.op === 'gone') {
      removed = true;
    }
  }
  return { latest, removed };
}

/** Latest worktree record of a task; `active` requires no later removal. */
function taskRecord(reg, task, { active = true } = {}) {
  const { latest, removed } = latestTaskRecord(reg, task);
  if (!latest || (active && removed)) refuse('not_registered', `no ${active ? 'active ' : ''}worktree record for task ${task}`);
  return latest;
}

// --- state.yaml ----------------------------------------------------------------

export function parseStatePaths(text) {
  const out = {
    status: null, worktrees_root: null, execution_dir: null, working_branch: null, base_branch: null,
    heartbeat_timeout_min: null,
    tasks: {}, taskStatus: {}, taskSession: {},
  };
  let task = null;
  for (const raw of text.split(/\r?\n/)) {
    let m;
    if ((m = raw.match(/^status:\s*(\S+)/))) out.status = m[1];
    else if ((m = raw.match(/^worktrees_root:\s*(.+?)\s*(?:#.*)?$/))) out.worktrees_root = m[1];
    else if ((m = raw.match(/^execution_dir:\s*(.+?)\s*(?:#.*)?$/))) out.execution_dir = m[1];
    else if ((m = raw.match(/^working_branch:\s*(\S+)/))) out.working_branch = m[1];
    else if ((m = raw.match(/^base_branch:\s*(\S+)/))) out.base_branch = m[1];
    else if ((m = raw.match(/^\s*heartbeat_timeout_min:\s*(\d+)\s*$/m)) && !task) out.heartbeat_timeout_min = Number(m[1]);
    else if ((m = raw.match(/^\s+- id:\s*(\S+)/))) task = m[1];
    else if ((m = raw.match(/^\s+worktree:\s*(.+?)\s*(?:#.*)?$/)) && task) {
      const value = m[1].trim();
      // `worktree: null` / `~` means "no worktree yet" (PENDING/READY). Record
      // null so fs-check can flag an active task missing its worktree; callers
      // that need a real path treat null as "not declared".
      out.tasks[task] = /^(null|~)$/.test(value) ? null : value;
    }
    else if ((m = raw.match(/^\s+status:\s*(\S+)/)) && task) out.taskStatus[task] = m[1];
    else if ((m = raw.match(/^\s+session:\s*(\d+)/)) && task) out.taskSession[task] = Number(m[1]);
  }
  return out;
}

// Task statuses that own an active worktree and must pass the boundary check.
// PENDING/READY carry `worktree: null` and are out of scope until dispatch.
const ACTIVE_TASK_STATUSES = new Set(['RUNNING', 'REVIEW', 'REWORK', 'INTEGRATION', 'INTEGRATED']);

function readState(repo, plan) {
  const file = path.join(executionDir(repo, plan), 'state.yaml');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') refuse('no_state', `state.yaml not found: ${file}`);
    throw err;
  }
  return parseStatePaths(text);
}

// --- git -----------------------------------------------------------------------

function git(repo, args) {
  const res = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (res.error) throw res.error;
  return res;
}

function worktreePaths(repo) {
  const res = git(repo, ['worktree', 'list', '--porcelain']);
  if (res.status !== 0) throw new Error(`git worktree list failed: ${res.stderr.trim()}`);
  return res.stdout.split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length));
}

function worktreeBranches(repo) {
  const res = git(repo, ['worktree', 'list', '--porcelain']);
  if (res.status !== 0) throw new Error(`git worktree list failed: ${res.stderr.trim()}`);
  return res.stdout.split(/\r?\n/).filter((l) => l.startsWith('branch refs/heads/')).map((l) => l.slice('branch refs/heads/'.length));
}

// --- commands ------------------------------------------------------------------

function cmdRootResolve(a, ctx) {
  const { root, baseReal, baseType } = cycleRoot(ctx, a.plan);
  let created = false;
  if (fs.existsSync(root)) {
    if (!fs.lstatSync(root).isDirectory()) refuse('not_a_directory', `${root} is not a directory`);
    const markerPath = path.join(root, MARKER);
    const foreign = fs.readdirSync(root).filter((n) => n !== MARKER && n !== REGISTRY);
    if (fs.existsSync(markerPath)) {
      readMarker(root, a.plan, baseReal);
    } else if (foreign.length > 0) {
      refuse('not_dedicated', `${root} exists, is not empty and was not created by the Loop`);
    }
  } else {
    created = true;
  }
  if (a.dryRun) return { command: 'root-resolve', dry_run: true, would: created ? 'create the cycle root' : 'reuse the cycle root', root, base_type: baseType };
  fs.mkdirSync(root, { recursive: true });
  const markerPath = path.join(root, MARKER);
  if (!fs.existsSync(markerPath)) {
    fs.writeFileSync(markerPath, JSON.stringify({ schema: 1, plan_id: a.plan, base_type: baseType, base_real: baseReal, created_at: new Date().toISOString() }, null, 2) + '\n');
  }
  const reg = loadRegistry(root, a.plan);
  if (reg.events.length === 0) appendRegistry(root, a.plan, reg, { op: 'root-resolve' });
  return {
    command: 'root-resolve',
    root,
    base_type: baseType,
    created,
    state_patch: { worktrees_root: root },
  };
}

function cmdCycleCreate(a, ctx) {
  const dir = executionDir(ctx.repo, a.plan);
  assertNoLinksBelow(ctx.repo, dir);
  if (fs.existsSync(dir)) {
    if (!fs.lstatSync(dir).isDirectory() || fs.readdirSync(dir).length > 0) {
      refuse('exists_not_empty', `cycle structure already exists and is not empty: ${dir}`);
    }
  }
  if (a.dryRun) return { command: 'cycle-create', dry_run: true, would: 'create the cycle structure', execution_dir: dir };
  fs.mkdirSync(dir, { recursive: true });
  return { command: 'cycle-create', execution_dir: dir };
}

function cmdCycleRemove(a, ctx) {
  const dir = executionDir(ctx.repo, a.plan);
  assertNoLinksBelow(ctx.repo, dir);
  if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) refuse('missing', `cycle structure not found: ${dir}`);
  if (a.allowEmpty) return removeEmptyCycle(a, ctx, dir, { refuse, Failed });
  const state = readState(ctx.repo, a.plan);
  if (!['READY', 'PLANNING'].includes(state.status)) {
    refuse('not_removable', `cycle status is ${state.status}; only a READY or PLANNING cycle can be removed`);
  }
  const entries = fs.readdirSync(dir);
  for (const name of entries) {
    const st = fs.lstatSync(path.join(dir, name));
    if (!st.isFile() || !['state.yaml', 'log.md'].includes(name)) {
      refuse('foreign_content', `unexpected entry in the cycle structure: ${name}`);
    }
  }
  if (a.dryRun) return { command: 'cycle-remove', dry_run: true, would: `remove ${dir} (${entries.join(', ')})` };
  for (const name of entries) fs.unlinkSync(path.join(dir, name));
  fs.rmdirSync(dir);
  return {
    command: 'cycle-remove',
    execution_dir: dir,
    git_op: { event: 'GIT_OP', subject: 'loop', detail: `cycle structure removed after approval refusal: ${dir}` },
  };
}

function cmdWorktreeAdd(a, ctx) {
  const { root } = loadRoot(ctx, a.plan);
  const iteration = Number(a.iteration);
  if (!Number.isInteger(iteration) || iteration < 1) refuse('bad_iteration', '--iteration must be a positive integer');
  const branch = `exec/${a.task}-r${iteration}`;
  if (a.branch !== undefined && a.branch !== branch) {
    refuse('unsupported_branch_template', `only the default task branch template is supported: ${branch}`);
  }
  const target = path.join(root, `${a.task}-r${iteration}`);
  assertNoLinksBelow(root, target);
  if (fs.existsSync(target)) {
    if (!fs.lstatSync(target).isDirectory() || fs.readdirSync(target).length > 0) {
      refuse('target_exists', `worktree path already exists and is not empty: ${target}`);
    }
  }
  const reg = loadRegistry(root, a.plan);
  const previous = latestTaskRecord(reg, a.task);
  let superseded = null;
  if (previous.latest && !previous.removed && !isSamePath(previous.latest.path, target)) {
    const declared = readState(ctx.repo, a.plan).tasks[a.task];
    if (!declared || !isSamePath(declared, previous.latest.path)) {
      refuse('state_mismatch', `state.yaml does not declare the previous worktree of task ${a.task}`);
    }
    assertNoLinksBelow(root, previous.latest.path);
    superseded = previous.latest;
  }
  if (a.dryRun) {
    return { command: 'worktree-add', dry_run: true, would: superseded ? 'replace the previous worktree of the task with a new one' : 'create the worktree', path: target, branch };
  }
  if (superseded) {
    if (fs.existsSync(superseded.path)) {
      if (!worktreePaths(ctx.repo).some((p) => isSamePath(p, superseded.path))) {
        refuse('not_a_worktree', `registered path is not a worktree of this repository: ${superseded.path}`);
      }
      const out = git(ctx.repo, ['worktree', 'remove', superseded.path]);
      if (out.status !== 0) {
        throw new Error(`git refused to remove the previous worktree (uncommitted changes or a lock); nothing was deleted: ${out.stderr.trim()}`);
      }
      appendRegistry(root, a.plan, reg, { op: 'remove', task: a.task, path: superseded.path, superseded: true });
    } else {
      git(ctx.repo, ['worktree', 'prune']);
      appendRegistry(root, a.plan, reg, { op: 'gone', task: a.task, path: superseded.path, superseded: true });
    }
  }
  const res = git(ctx.repo, ['worktree', 'add', '-b', branch, target, 'HEAD']);
  if (res.status !== 0) throw new Error(`git worktree add failed: ${res.stderr.trim()}`);
  appendRegistry(root, a.plan, reg, { op: 'add', task: a.task, iteration, branch, path: target, real_path: fs.realpathSync.native(target) });
  return {
    command: 'worktree-add',
    path: target,
    branch,
    git_op: { event: 'GIT_OP', subject: a.task, detail: `worktree add ${branch} ${target}` },
  };
}

function registeredPath(ctx, a, root, reg) {
  const record = taskRecord(reg, a.task);
  const state = readState(ctx.repo, a.plan);
  const declared = state.tasks[a.task];
  if (!declared || !isSamePath(declared, record.path)) {
    refuse('state_mismatch', `state.yaml does not declare the registered worktree of task ${a.task}`);
  }
  assertNoLinksBelow(root, record.path);
  return record;
}

function cmdWorktreeRemove(a, ctx) {
  const { root } = loadRoot(ctx, a.plan);
  const reg = loadRegistry(root, a.plan);
  const record = registeredPath(ctx, a, root, reg);
  if (!fs.existsSync(record.path)) {
    if (a.dryRun) return { command: 'worktree-remove', dry_run: true, would: 'prune the stale registration; the directory is already gone' };
    const pruned = git(ctx.repo, ['worktree', 'prune']);
    if (pruned.status !== 0) throw new Error(`git worktree prune failed: ${pruned.stderr.trim()}`);
    appendRegistry(root, a.plan, reg, { op: 'gone', task: a.task, path: record.path });
    return { command: 'worktree-remove', path: record.path, already_gone: true, git_op: { event: 'GIT_OP', subject: a.task, detail: `worktree already absent; stale registration pruned: ${record.path}` } };
  }
  if (!worktreePaths(ctx.repo).some((p) => isSamePath(p, record.path))) {
    refuse('not_a_worktree', `registered path is not a worktree of this repository: ${record.path}`);
  }
  if (a.dryRun) return { command: 'worktree-remove', dry_run: true, would: `git worktree remove ${record.path}` };
  const res = git(ctx.repo, ['worktree', 'remove', record.path]);
  if (res.status !== 0) {
    throw new Error(`git refused to remove the worktree (uncommitted changes or a lock); nothing was deleted: ${res.stderr.trim()}`);
  }
  if (fs.existsSync(record.path)) throw new Error(`worktree path still exists after git worktree remove: ${record.path}`);
  appendRegistry(root, a.plan, reg, { op: 'remove', task: a.task, path: record.path });
  return { command: 'worktree-remove', path: record.path, git_op: { event: 'GIT_OP', subject: a.task, detail: `worktree removed: ${record.path}` } };
}

function cmdWorktreeRecreate(a, ctx) {
  const { root } = loadRoot(ctx, a.plan);
  const reg = loadRegistry(root, a.plan);
  const record = registeredPath(ctx, a, root, reg);
  if (fs.existsSync(record.path)) refuse('exists', `worktree path exists; recreate applies only to a missing directory: ${record.path}`);
  const head = git(ctx.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${record.branch}`]);
  if (head.status !== 0) refuse('no_branch', `task branch not found: ${record.branch}`);
  if (a.dryRun) return { command: 'worktree-recreate', dry_run: true, would: `git worktree add ${record.path} ${record.branch}` };
  const pruned = git(ctx.repo, ['worktree', 'prune']);
  if (pruned.status !== 0) throw new Error(`git worktree prune failed: ${pruned.stderr.trim()}`);
  const res = git(ctx.repo, ['worktree', 'add', record.path, record.branch]);
  if (res.status !== 0) throw new Error(`git worktree add failed: ${res.stderr.trim()}`);
  appendRegistry(root, a.plan, reg, { op: 'recreate', task: a.task, iteration: record.iteration, branch: record.branch, path: record.path, real_path: fs.realpathSync.native(record.path) });
  return {
    command: 'worktree-recreate',
    path: record.path,
    git_op: {
      event: 'WORKTREE_RECREATED',
      subject: a.task,
      detail: `reason: worktree directory missing; branch ${record.branch} at ${head.stdout.trim()}; uncommitted changes of the lost worktree are not recoverable`,
    },
  };
}

function cmdBranchDelete(a, ctx) {
  const { root } = loadRoot(ctx, a.plan);
  const reg = loadRegistry(root, a.plan);
  const record = taskRecord(reg, a.task, { active: false });
  if (!new RegExp(`^exec/${a.task.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-r\\d+$`).test(record.branch)) {
    refuse('not_a_task_branch', `not a task branch of ${a.task}: ${record.branch}`);
  }
  const state = readState(ctx.repo, a.plan);
  for (const protectedBranch of [state.working_branch, state.base_branch]) {
    if (protectedBranch && protectedBranch === record.branch) refuse('protected_branch', `${record.branch} is a cycle branch`);
  }
  if (git(ctx.repo, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim() === record.branch) {
    refuse('protected_branch', `${record.branch} is checked out`);
  }
  if (worktreeBranches(ctx.repo).includes(record.branch)) refuse('protected_branch', `${record.branch} is checked out in a worktree`);
  if (a.dryRun) return { command: 'branch-delete', dry_run: true, would: `git branch -d ${record.branch}` };
  const res = git(ctx.repo, ['branch', '-d', record.branch]);
  if (res.status !== 0) throw new Error(`git refused to delete the branch (not merged); nothing changed: ${res.stderr.trim()}`);
  appendRegistry(root, a.plan, reg, { op: 'branch-delete', task: a.task, branch: record.branch });
  return { command: 'branch-delete', branch: record.branch, git_op: { event: 'GIT_OP', subject: a.task, detail: `task branch deleted: ${record.branch}` } };
}

function cmdResetStaged(a, ctx) {
  const staged = git(ctx.repo, ['diff', '--cached', '--name-only', '-z']).stdout.split('\0').filter(Boolean);
  if (staged.length === 0) return { command: 'reset-staged', paths: [], git_op: null };
  const status = git(ctx.repo, ['status', '--porcelain=v1', '-z']).stdout.split('\0').filter(Boolean);
  const problems = [];
  for (let i = 0; i < status.length; i++) {
    const entry = status[i];
    const x = entry[0];
    const y = entry[1];
    if (x === 'R' || x === 'C') i++;
    if (x !== '?' && y !== ' ') problems.push(entry.slice(3));
  }
  if (problems.length > 0) {
    refuse('not_only_staged', `unstaged changes are present; the reset would destroy them: ${problems.join(', ')}`);
  }
  if (a.dryRun) return { command: 'reset-staged', dry_run: true, would: 'restore the staged paths to HEAD', paths: staged };
  for (const batch of chunks(staged, 50)) {
    const res = git(ctx.repo, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...batch]);
    if (res.status !== 0) throw new Error(`git restore failed; the reset stopped: ${res.stderr.trim()}`);
  }
  return { command: 'reset-staged', paths: staged, git_op: { event: 'GIT_OP', subject: 'loop', detail: `staged reset to HEAD for ${staged.length} path(s)` } };
}

function cmdFsCheck(a, ctx) {
  const violations = [];
  let root = null;
  let reg = null;
  try {
    ({ root } = loadRoot(ctx, a.plan));
    reg = loadRegistry(root, a.plan);
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    violations.push(err.message);
  }
  const dir = executionDir(ctx.repo, a.plan);
  assertNoLinksBelow(ctx.repo, dir);
  const state = readState(ctx.repo, a.plan);
  // Before dispatch the cycle root may not exist yet and worktrees_root may be null;
  // that is legal for a PLANNED/READY cycle and is not a boundary violation.
  if (root && state.worktrees_root && !isSamePath(state.worktrees_root, root)) {
    violations.push(`worktrees_root in state.yaml is not the cycle root: ${state.worktrees_root}`);
  }
  if (!state.execution_dir || !isSamePath(state.execution_dir, dir)) violations.push(`execution_dir in state.yaml is not <repo>/.execution/${a.plan}: ${state.execution_dir}`);
  for (const [task, declared] of Object.entries(state.tasks)) {
    // Only active tasks own a worktree that must be registered and boundary-checked.
    // PENDING/READY have `worktree: null` (parsed away) and are skipped — see ACTIVE_TASK_STATUSES.
    const taskStatus = state.taskStatus[task] ?? null;
    if (!ACTIVE_TASK_STATUSES.has(taskStatus)) continue;
    if (!declared) {
      violations.push(`task ${task}: status ${taskStatus} is active but worktree is null`);
      continue;
    }
    let record = null;
    if (reg) {
      try {
        record = taskRecord(reg, task);
      } catch (err) {
        if (!(err instanceof Refused)) throw err;
        violations.push(`task ${task}: ${err.message}`);
        continue;
      }
    }
    if (record && !isSamePath(record.path, declared)) violations.push(`task ${task}: state.yaml and the registry name different worktrees`);
    try {
      if (root) assertNoLinksBelow(root, declared);
      else violations.push(`task ${task}: no cycle root to check against`);
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      violations.push(`task ${task}: ${err.message}`);
    }
  }
  if (violations.length > 0) refuse('boundary_violations', violations.join('; '));
  return { command: 'fs-check', root, tasks: Object.keys(state.tasks), violations: [] };
}

// --- liveness check ------------------------------------------------------------
//
// A script-backed, deterministic liveness audit the Orchestrator calls in its
// poll loop (workflows/dev-loop.md, STEP_02) and on every wake-up. For every
// RUNNING task and every active gate session it returns a verdict computed from
// file mtimes — the same primary signal the watchdog uses — plus the presence
// of the authoritative report file. The Orchestrator routes on `verdict`;
// `stale` and `missing_first_beat` map to SESSION_INTERRUPTED + INFRA_RETRY
// (state-machine.md, section 5.2).

const REPORT_STEM_RE = /^(coder|reviewer|qa)-r\d+$/;
const FIRST_HEARTBEAT_SEC = 300;
const HEARTBEAT_FALLBACK_MIN = 7;
const SESSION_FILE_LIVENESS = /^(.+)-s(\d+)\.(state\.yaml|progress\.md)$/;

function reportForStem(stem) {
  return REPORT_STEM_RE.test(stem) ? `${stem}.md` : null;
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function maxMtimeMs(files) {
  let m = 0;
  for (const f of files) if (f.mtimeMs > m) m = f.mtimeMs;
  return m;
}

function listFiles(root) {
  const out = [];
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return out; throw err; }
  for (const e of entries) {
    const abs = path.join(root, e.name);
    if (e.isDirectory()) {
      if (['plan-history', 'node_modules', '.git'].includes(e.name)) continue;
      out.push(...listFiles(abs));
    } else if (e.isFile()) {
      let st;
      try { st = fs.statSync(abs); } catch (err) { if (err.code === 'ENOENT') continue; throw err; }
      out.push({ abs, rel: path.relative(root, abs), mtimeMs: st.mtimeMs });
    }
  }
  return out;
}

function auditGroup(dirAbs, stem, session, dispatchAtMs, nowMs, timeoutMs, firstMs) {
  const reportName = reportForStem(stem);
  const reportPresent = reportName ? fs.existsSync(path.join(dirAbs, reportName)) : false;
  if (reportPresent) {
    return { verdict: 'done', report_present: true, session, stem, last_activity_ms: 0, silence_s: 0 };
  }
  // Session files of this stem, this seq only.
  const sessionFiles = [];
  for (const f of listFiles(dirAbs)) {
    const m = path.basename(f.rel).match(SESSION_FILE_LIVENESS);
    if (!m || m[1] !== stem) continue;
    if (session !== undefined && Number(m[2]) !== session) continue;
    sessionFiles.push(f);
  }
  if (sessionFiles.length === 0) {
    const ageMs = nowMs - dispatchAtMs;
    if (Number.isFinite(dispatchAtMs) && ageMs > firstMs) {
      return {
        verdict: 'missing_first_beat', report_present: false, session, stem,
        last_activity_ms: 0, silence_s: Math.round(ageMs / 1000), dispatch_age_s: Math.round(ageMs / 1000),
      };
    }
    return { verdict: 'pending', report_present: false, session, stem, last_activity_ms: 0, silence_s: 0 };
  }
  let live = false;
  let lastActivity = 0;
  for (const f of sessionFiles) {
    if (f.mtimeMs > lastActivity) lastActivity = f.mtimeMs;
    if (path.basename(f.rel).endsWith('.state.yaml')) {
      try {
        if (/\bstatus:\s*running\b/.test(fs.readFileSync(f.abs, 'utf8'))) live = true;
      } catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
  }
  if (!live) return { verdict: 'done', report_present: false, session, stem, last_activity_ms: lastActivity, silence_s: 0 };
  const silenceMs = nowMs - lastActivity;
  if (silenceMs > timeoutMs) {
    return {
      verdict: 'stale', report_present: false, session, stem,
      last_activity_ms: lastActivity, silence_s: Math.round(silenceMs / 1000), timeout_s: Math.round(timeoutMs / 1000),
    };
  }
  return {
    verdict: 'alive', report_present: false, session, stem,
    last_activity_ms: lastActivity, silence_s: Math.round(silenceMs / 1000), timeout_s: Math.round(timeoutMs / 1000),
  };
}

function cmdLivenessCheck(a, ctx) {
  const dir = executionDir(ctx.repo, a.plan);
  assertNoLinksBelow(ctx.repo, dir);
  const state = readState(ctx.repo, a.plan);
  const timeoutMin = state.heartbeat_timeout_min ?? HEARTBEAT_FALLBACK_MIN;
  const timeoutMs = timeoutMin * 60000;
  const firstMs = FIRST_HEARTBEAT_SEC * 1000;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const tasks = [];

  for (const [id, worktree] of Object.entries(state.tasks)) {
    const status = state.taskStatus[id] ?? null;
    const session = state.taskSession[id] ?? undefined;
    if (status !== 'RUNNING') {
      tasks.push({ id, status, session, verdict: status ? 'not_running' : 'unknown' });
      continue;
    }
    const taskDir = path.join(dir, 'tasks', id);
    const dispatch = readJsonSafe(path.join(taskDir, 'dispatch.json'));
    if (!dispatch || !dispatch.stem) {
      tasks.push({ id, status, session, verdict: 'no_dispatch', detail: 'dispatch.json missing or has no stem' });
      continue;
    }
    const atMs = Number.isFinite(Date.parse(dispatch.at)) ? Date.parse(dispatch.at) : nowMs;
    const result = auditGroup(taskDir, dispatch.stem, dispatch.session ?? session, atMs, nowMs, timeoutMs, firstMs);
    tasks.push({
      id, status, session, stem: dispatch.stem,
      last_activity_ms: result.last_activity_ms,
      last_activity_iso: result.last_activity_ms ? new Date(result.last_activity_ms).toISOString() : null,
      report_present: result.report_present,
      verdict: result.verdict,
      silence_s: result.silence_s ?? 0,
      timeout_s: result.timeout_s ?? Math.round(timeoutMs / 1000),
    });
  }

  // Gate sessions (cycle status GATE): audited from gate/dispatch-*.json.
  const gate = [];
  if (state.status === 'GATE') {
    const gateDir = path.join(dir, 'gate');
    for (const role of ['qa', 'reviewer']) {
      const dispatch = readJsonSafe(path.join(gateDir, `dispatch-${role}.json`));
      if (!dispatch || !dispatch.stem) continue;
      const atMs = Number.isFinite(Date.parse(dispatch.at)) ? Date.parse(dispatch.at) : nowMs;
      const result = auditGroup(gateDir, dispatch.stem, dispatch.session, atMs, nowMs, timeoutMs, firstMs);
      gate.push({
        role, stem: dispatch.stem, session: dispatch.session,
        last_activity_ms: result.last_activity_ms,
        last_activity_iso: result.last_activity_ms ? new Date(result.last_activity_ms).toISOString() : null,
        report_present: result.report_present,
        verdict: result.verdict,
        silence_s: result.silence_s ?? 0,
        timeout_s: result.timeout_s ?? Math.round(timeoutMs / 1000),
      });
    }
  }

  return {
    command: 'liveness-check',
    plan: a.plan,
    cycle_status: state.status,
    now_iso: nowIso,
    heartbeat_timeout_min: timeoutMin,
    first_heartbeat_sec: FIRST_HEARTBEAT_SEC,
    tasks,
    gate,
  };
}

// --- restart requests ----------------------------------------------------------
//
// `pending-restart.json` is an Orchestrator-owned marker file recording tasks
// whose session died silently and need an INFRA_RETRY on the next wake-up. The
// watchdog writes here on a confirmed anomaly; the Orchestrator applies and
// clears entries at step 0 of any wake-up. Survives the death of the parent
// session (file on disk).

function pendingRestartFile(repo, plan) {
  return path.join(executionDir(repo, plan), 'pending-restart.json');
}

function readPendingRestart(repo, plan) {
  const file = pendingRestartFile(repo, plan);
  const data = readJsonSafe(file);
  if (!data) return { schema: 1, plan_id: plan, requests: [] };
  if (data.plan_id !== plan) refuse('foreign_marker', `pending-restart.json belongs to plan ${data.plan_id}`);
  if (!Array.isArray(data.requests)) return { schema: 1, plan_id: plan, requests: [] };
  return data;
}

function writePendingRestart(repo, plan, data) {
  const file = pendingRestartFile(repo, plan);
  assertNoLinksBelow(repo, file);
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

function cmdRestartRequests(a, ctx) {
  const dir = executionDir(ctx.repo, a.plan);
  assertNoLinksBelow(ctx.repo, dir);
  if (a.op === 'list') {
    const data = readPendingRestart(ctx.repo, a.plan);
    return { command: 'restart-requests', op: 'list', plan: a.plan, requests: data.requests };
  }
  if (a.op === 'add') {
    if (!a.task) refuse('missing_argument', 'restart-requests add requires --task');
    if (!a.reason) refuse('missing_argument', 'restart-requests add requires --reason');
    const data = readPendingRestart(ctx.repo, a.plan);
    const entry = {
      task: a.task,
      reason: a.reason,
      since: new Date().toISOString(),
      attempt: a.attempt ? Number(a.attempt) : null,
      session: a.session ? Number(a.session) : null,
    };
    // One entry per task: a re-add replaces the previous request.
    data.requests = data.requests.filter((r) => r.task !== a.task);
    data.requests.push(entry);
    writePendingRestart(ctx.repo, a.plan, data);
    return { command: 'restart-requests', op: 'add', plan: a.plan, requests: data.requests };
  }
  if (a.op === 'clear') {
    if (!a.task) refuse('missing_argument', 'restart-requests clear requires --task');
    const data = readPendingRestart(ctx.repo, a.plan);
    const before = data.requests.length;
    data.requests = data.requests.filter((r) => r.task !== a.task);
    writePendingRestart(ctx.repo, a.plan, data);
    return { command: 'restart-requests', op: 'clear', plan: a.plan, cleared: before - data.requests.length, requests: data.requests };
  }
  refuse('bad_op', `--op must be list|add|clear; got ${a.op}`);
}

const COMMANDS = {
  'root-resolve': { needs: ['plan'], run: cmdRootResolve },
  'cycle-create': { needs: ['plan'], run: cmdCycleCreate },
  'cycle-remove': { needs: ['plan'], run: cmdCycleRemove },
  'worktree-add': { needs: ['plan', 'task', 'iteration'], run: cmdWorktreeAdd },
  'worktree-remove': { needs: ['plan', 'task'], run: cmdWorktreeRemove },
  'worktree-recreate': { needs: ['plan', 'task'], run: cmdWorktreeRecreate },
  'branch-delete': { needs: ['plan', 'task'], run: cmdBranchDelete },
  'reset-staged': { needs: [], run: cmdResetStaged },
  'fs-check': { needs: ['plan'], run: cmdFsCheck },
  'liveness-check': { needs: ['plan'], run: cmdLivenessCheck },
  'restart-requests': { needs: ['plan', 'op'], run: cmdRestartRequests },
  'branch-create': { needs: ['plan'] },
  'integration-check': { needs: ['plan', 'task'] },
  'integration-merge': { needs: ['plan', 'task'] },
  'integration-commit': { needs: ['plan', 'task'] },
  'plan-artifacts-commit': { needs: ['plan'] },
  'plan-base-check': { needs: ['plan'] },
  'plan-base-fix': { needs: ['plan', 'cause'] },
  finalize: { needs: ['plan', 'strategy'] },
};

const FLAGS = {
  '--repo': 'repo', '--plan': 'plan', '--task': 'task', '--iteration': 'iteration',
  '--branch': 'branch', '--op': 'op', '--reason': 'reason', '--attempt': 'attempt', '--session': 'session',
  '--artifact': 'artifact', '--strategy': 'strategy', '--phase': 'phase', '--return-to': 'returnTo',
  '--cause': 'cause', '--detail': 'detail',
};

export function parseArgs(argv) {
  const a = { command: argv[0], repo: process.cwd(), dryRun: false, allowEmpty: false };
  if (!COMMANDS[a.command]) refuse('unknown_command', USAGE);
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--dry-run') {
      a.dryRun = true;
      continue;
    }
    if (token === '--allow-empty') {
      a.allowEmpty = true;
      continue;
    }
    const name = FLAGS[token];
    if (!name) refuse('unknown_argument', `${token} is not an accepted argument; filesystem paths are never accepted`);
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) refuse('missing_value', `missing value for ${token}`);
    if (name === 'artifact') {
      if (!a.artifact) a.artifact = [];
      a.artifact.push(value);
      continue;
    }
    a[name] = value;
  }
  if (a.allowEmpty && a.command !== 'cycle-remove') {
    refuse('unknown_argument', '--allow-empty is only valid for cycle-remove');
  }
  if (a.artifact !== undefined && a.command !== 'plan-artifacts-commit') {
    refuse('unknown_argument', '--artifact is only valid for plan-artifacts-commit');
  }
  if (a.cause !== undefined && a.command !== 'plan-base-fix') {
    refuse('unknown_argument', '--cause is only valid for plan-base-fix');
  }
  if ((a.strategy !== undefined || a.phase !== undefined || a.returnTo !== undefined)
    && a.command !== 'finalize') {
    refuse('unknown_argument', '--strategy/--phase/--return-to are only valid for finalize');
  }
  if (a.detail !== undefined && !NEW_COMMANDS.has(a.command) && a.command !== 'plan-base-fix') {
    refuse('unknown_argument', '--detail is only valid for the stage-6 commands');
  }
  for (const field of COMMANDS[a.command].needs) {
    if (a[field] === undefined) refuse('missing_argument', `${a.command} requires ${field}`);
  }
  return a;
}

export function dispatch(argv) {
  const a = parseArgs(argv);
  if (a.plan !== undefined) assertId(a.plan, 'plan-id');
  if (a.task !== undefined) {
    if (NEW_COMMANDS.has(a.command)) assertTaskId(a.task);
    else assertId(a.task, 'task-id');
  }
  const repo = git(a.repo, ['rev-parse', '--show-toplevel']);
  if (repo.status !== 0) refuse('not_a_repo', `not a git repository: ${a.repo}`);
  const ctx = protectedContext(fs.realpathSync.native(repo.stdout.trim()));
  if (NEW_COMMANDS.has(a.command)) {
    return runNewCommand(a.command, a, ctx, {
      Refused, Failed, refuse, executionDir, assertNoLinksBelow,
    });
  }
  return COMMANDS[a.command].run(a, ctx);
}

/**
 * True when this module is the CLI entry point. Node loads the main module
 * through its real path (links resolved, unless --preserve-symlinks-main),
 * while argv[1] keeps the path as typed; a skill reached through a junction
 * would otherwise compare unequal and the CLI would exit 0 without running a
 * command. Both sides are therefore resolved to their real path first.
 */
export function isEntryPoint(moduleUrl = import.meta.url, argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || argv1 === '') return false;
  return isSamePath(realpathPrefix(fileURLToPath(moduleUrl)), realpathPrefix(argv1));
}

export function run(argv) {
  try {
    const out = dispatch(argv);
    process.stdout.write(JSON.stringify({ ok: true, ...out }) + '\n');
    return EXIT_OK;
  } catch (err) {
    if (err instanceof Refused) {
      const payload = err.gitOp ? { git_op: err.gitOp } : {};
      process.stdout.write(JSON.stringify({ ok: false, reason: err.reason, detail: err.detail, ...payload }) + '\n');
      return EXIT_REFUSED;
    }
    if (err instanceof Failed) {
      process.stdout.write(JSON.stringify({ ok: false, reason: err.reason, detail: err.detail, ...err.extra }) + '\n');
      return EXIT_FAILED;
    }
    process.stdout.write(JSON.stringify({ ok: false, reason: 'error', detail: String((err && err.message) || err) }) + '\n');
    return EXIT_FAILED;
  }
}

if (isEntryPoint()) {
  process.exit(run(process.argv.slice(2)));
}
