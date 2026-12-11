#!/usr/bin/env node
/**
 * Smoke test for scripts/dev-loop-fs.mjs.
 *
 * Every fixture lives in a throwaway directory under the OS temp dir. The test
 * never acts on a real project, on the real cycle-root base of the Loop, or on
 * any location outside its own fixture. Guards for filesystem roots and
 * protected locations are exercised on the pure functions with fixture paths.
 *
 * Run: node scripts/dev-loop-fs.smoke.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  Refused,
  assertCleanAbsolute,
  assertId,
  assertProtected,
  parseStatePaths,
  realpathPrefix,
  resolveBase,
} from './dev-loop-fs.mjs';
import { PATH_CASE_INSENSITIVE, comparisonPath, isMetaPath } from './lib/fs-git.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dev-loop-fs.mjs');
const WIN = process.platform === 'win32';
const failures = [];
const total = { passed: 0, failed: 0 };

function check(name, cond, detail = '') {
  if (cond) {
    total.passed++;
    console.log(`ok   ${name}`);
  } else {
    total.failed++;
    failures.push(name);
    console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  }
}

function refusal(fn) {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
}

function cli(args, cwd, entry = script) {
  const res = spawnSync(process.execPath, [entry, ...args], { cwd, encoding: 'utf8' });
  let json = null;
  try {
    json = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  } catch { /* reported through the code check */ }
  return { code: res.status, json };
}

function gitx(cwd, args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr.trim()}`);
  return res.stdout.trim();
}

const IDENTITY = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
const SENTINEL = 'user data must survive every scenario';

// --- fixture -------------------------------------------------------------------

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-loop-fs-smoke-'));
const outside = path.join(fixture, 'outside');
fs.mkdirSync(outside);
fs.writeFileSync(path.join(outside, 'keep.txt'), SENTINEL);
const sentinelIntact = () => fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8') === SENTINEL
  && fs.readdirSync(outside).length === 1;

function makeRepo(name) {
  const repo = path.join(fixture, name);
  fs.mkdirSync(repo);
  gitx(repo, ['init', '-q']);
  gitx(repo, [...IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'init']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  gitx(repo, ['add', 'a.txt']);
  gitx(repo, [...IDENTITY, 'commit', '-q', '-m', 'a']);
  return repo;
}

function configure(repo, base) {
  fs.mkdirSync(path.join(repo, 'dev-loop'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'dev-loop', 'config.yaml'), `git:\n  worktrees_root: ${JSON.stringify(base)}\n`);
}

function writeState(repo, plan, root, { status = 'RUNNING', tasks = {} } = {}) {
  const dir = path.join(repo, '.execution', plan);
  fs.mkdirSync(dir, { recursive: true });
  let taskLines = '';
  for (const [id, worktree] of Object.entries(tasks)) taskLines += `  - id: ${id}\n    worktree: ${worktree}\n`;
  fs.writeFileSync(path.join(dir, 'state.yaml'), [
    `plan_id: ${plan}`,
    `status: ${status}`,
    `working_branch: exec/${plan}`,
    `base_branch: ${gitx(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])}`,
    `worktrees_root: ${root}`,
    `execution_dir: ${dir}`,
    'tasks:',
    taskLines,
  ].join('\n'));
  return dir;
}

function markerOf(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, '.dev-loop-root.json'), 'utf8'));
}

try {
  // --- pure guards: identifiers and paths (no filesystem access) ----------------

  for (const bad of ['../x', 'A', '', 'a/b', 'a b']) {
    check(`guard: identifier refused: ${JSON.stringify(bad)}`, refusal(() => assertId(bad, 'plan-id')) instanceof Refused);
  }
  check('guard: identifier accepted', refusal(() => assertId('plan-1', 'plan-id')) === null);
  check('guard: empty path refused', refusal(() => assertCleanAbsolute('', 'x')) instanceof Refused);
  check('guard: relative path refused', refusal(() => assertCleanAbsolute('base', 'x')) instanceof Refused);
  check('guard: .. refused', refusal(() => assertCleanAbsolute(`${fixture}${path.sep}..${path.sep}x`, 'x')) instanceof Refused);

  // --- pure guards: protected locations (fixture paths only) --------------------

  const area = path.join(fixture, 'area');
  const inner = path.join(area, 'inner');
  fs.mkdirSync(inner, { recursive: true });
  check('guard: filesystem root refused', refusal(() => assertProtected(path.parse(area).root, { roots: [], system: [] })) instanceof Refused);
  check('guard: ancestor of a protected location refused', refusal(() => assertProtected(area, { roots: [inner], system: [] })) instanceof Refused);
  check('guard: inside a system directory refused', refusal(() => assertProtected(inner, { roots: [], system: [area] })) instanceof Refused);
  check('guard: ordinary descendant accepted', refusal(() => assertProtected(inner, { roots: [area], system: [] })) === null);

  // --- default base: computed, never created ------------------------------------

  const tempBase = path.join(os.tmpdir(), 'dev-loop');
  const existedBefore = fs.existsSync(tempBase);
  const base = resolveBase(null);
  check('default base is the temp base with realpath applied', base.baseReal === realpathPrefix(tempBase) && base.baseType === 'temp');
  check('default base computation creates nothing', fs.existsSync(tempBase) === existedBefore);

  // --- root-resolve -------------------------------------------------------------

  const repo = makeRepo('repo');
  const baseA = path.join(fixture, 'base-a');
  configure(repo, baseA);
  const resolved = cli(['root-resolve', '--repo', repo, '--plan', 'p1'], fixture);
  const rootA = path.join(realpathPrefix(baseA), 'p1');
  check('root-resolve: exit 0 and reports the root', resolved.code === 0 && resolved.json?.state_patch?.worktrees_root === rootA, JSON.stringify(resolved.json));
  check('root-resolve: marker written for the plan', markerOf(rootA).plan_id === 'p1' && markerOf(rootA).base_type === 'configured');

  const dry = cli(['root-resolve', '--repo', repo, '--plan', 'p2', '--dry-run'], fixture);
  check('root-resolve: dry-run changes nothing', dry.code === 0 && dry.json?.dry_run === true && !fs.existsSync(path.join(realpathPrefix(baseA), 'p2')));

  const baseC = path.join(fixture, 'base-c');
  configure(repo, baseC);
  fs.mkdirSync(path.join(baseC, 'p3'), { recursive: true });
  const adopted = cli(['root-resolve', '--repo', repo, '--plan', 'p3'], fixture);
  check('root-resolve: an empty directory is adopted', adopted.code === 0 && adopted.json?.created === false && markerOf(path.join(baseC, 'p3')).plan_id === 'p3');

  const baseD = path.join(fixture, 'base-d');
  configure(repo, baseD);
  fs.mkdirSync(path.join(baseD, 'p4'), { recursive: true });
  fs.writeFileSync(path.join(baseD, 'p4', 'other.txt'), 'not ours');
  const foreign = cli(['root-resolve', '--repo', repo, '--plan', 'p4'], fixture);
  check('root-resolve: a non-empty directory without the marker is refused', foreign.code === 2 && foreign.json?.reason === 'not_dedicated');
  check('root-resolve: the refused directory is untouched', fs.readFileSync(path.join(baseD, 'p4', 'other.txt'), 'utf8') === 'not ours');

  configure(repo, baseA);
  const originalMarker = markerOf(rootA);
  const movedMarker = { ...originalMarker, base_real: path.join(fixture, 'elsewhere') };
  fs.writeFileSync(path.join(rootA, '.dev-loop-root.json'), JSON.stringify(movedMarker));
  const moved = cli(['worktree-add', '--repo', repo, '--plan', 'p1', '--task', 't1', '--iteration', '1'], fixture);
  check('root: a changed base is refused', moved.code === 2 && moved.json?.reason === 'base_moved', JSON.stringify(moved.json));
  fs.writeFileSync(path.join(rootA, '.dev-loop-root.json'), JSON.stringify(originalMarker));

  configure(repo, path.join(repo, 'inside'));
  const inside = cli(['root-resolve', '--repo', repo, '--plan', 'p5'], fixture);
  check('root-resolve: a base inside the repository is refused', inside.code === 2 && inside.json?.reason === 'inside_repo' && !fs.existsSync(path.join(repo, 'inside')));

  // --- cycle structure ----------------------------------------------------------

  configure(repo, baseA);
  const created = cli(['cycle-create', '--repo', repo, '--plan', 'p6'], fixture);
  const cycleDir = path.join(repo, '.execution', 'p6');
  check('cycle-create: exit 0 and the directory exists', created.code === 0 && fs.statSync(cycleDir).isDirectory());

  fs.writeFileSync(path.join(cycleDir, 'log.md'), '1 | 2026-12-09T00:00:00Z | loop | READINESS_PASSED | -\n');
  fs.writeFileSync(path.join(cycleDir, 'state.yaml'), 'plan_id: p6\nstatus: READY\n');
  fs.writeFileSync(path.join(cycleDir, 'notes.txt'), 'user file');
  const foreignEntry = cli(['cycle-remove', '--repo', repo, '--plan', 'p6'], fixture);
  check('cycle-remove: an unexpected entry is refused', foreignEntry.code === 2 && foreignEntry.json?.reason === 'foreign_content');
  check('cycle-remove: the unexpected entry is untouched', fs.readFileSync(path.join(cycleDir, 'notes.txt'), 'utf8') === 'user file');
  fs.unlinkSync(path.join(cycleDir, 'notes.txt'));

  fs.writeFileSync(path.join(cycleDir, 'state.yaml'), 'plan_id: p6\nstatus: RUNNING\n');
  const running = cli(['cycle-remove', '--repo', repo, '--plan', 'p6'], fixture);
  check('cycle-remove: a cycle that is not READY or PLANNING is refused', running.code === 2 && running.json?.reason === 'not_removable');

  fs.writeFileSync(path.join(cycleDir, 'state.yaml'), 'plan_id: p6\nstatus: READY\n');
  const removed = cli(['cycle-remove', '--repo', repo, '--plan', 'p6'], fixture);
  check('cycle-remove: exit 0 and the directory is gone', removed.code === 0 && !fs.existsSync(cycleDir));

  // --- worktrees ---------------------------------------------------------------

  cli(['cycle-create', '--repo', repo, '--plan', 'p1']);
  writeState(repo, 'p1', rootA);
  const added = cli(['worktree-add', '--repo', repo, '--plan', 'p1', '--task', 't1', '--iteration', '1'], fixture);
  const wt = added.json?.path;
  check('worktree-add: exit 0 and the worktree exists', added.code === 0 && added.json?.branch === 'exec/t1-r1' && fs.existsSync(path.join(wt, 'a.txt')), JSON.stringify(added.json));

  const custom = cli(['worktree-add', '--repo', repo, '--plan', 'p1', '--task', 't1b', '--iteration', '1', '--branch', 'feature/x'], fixture);
  check('worktree-add: a non-default branch template is refused', custom.code === 2 && custom.json?.reason === 'unsupported_branch_template');

  const unregistered = cli(['worktree-remove', '--repo', repo, '--plan', 'p1', '--task', 't9'], fixture);
  check('worktree-remove: an unregistered task is refused', unregistered.code === 2 && unregistered.json?.reason === 'not_registered');

  const mismatch = writeState(repo, 'p1', rootA, { tasks: { t1: path.join(rootA, 'elsewhere') } });
  void mismatch;
  const mismatched = cli(['worktree-remove', '--repo', repo, '--plan', 'p1', '--task', 't1'], fixture);
  check('worktree-remove: a state.yaml path that differs from the registry is refused', mismatched.code === 2 && mismatched.json?.reason === 'state_mismatch' && fs.existsSync(wt));

  writeState(repo, 'p1', rootA, { tasks: { t1: wt } });
  const dryRemove = cli(['worktree-remove', '--repo', repo, '--plan', 'p1', '--task', 't1', '--dry-run'], fixture);
  check('worktree-remove: dry-run keeps the worktree', dryRemove.code === 0 && dryRemove.json?.dry_run === true && fs.existsSync(wt));
  const removedWt = cli(['worktree-remove', '--repo', repo, '--plan', 'p1', '--task', 't1'], fixture);
  check('worktree-remove: exit 0 and the worktree is gone', removedWt.code === 0 && !fs.existsSync(wt), JSON.stringify(removedWt.json));

  cli(['worktree-add', '--repo', repo, '--plan', 'p1', '--task', 't2', '--iteration', '1']);
  const wt2 = path.join(rootA, 't2-r1');
  fs.writeFileSync(path.join(wt2, 'uncommitted.txt'), 'work in progress');
  writeState(repo, 'p1', rootA, { tasks: { t2: wt2 } });
  const dirty = cli(['worktree-remove', '--repo', repo, '--plan', 'p1', '--task', 't2'], fixture);
  check('worktree-remove: uncommitted changes are preserved', dirty.code === 3 && fs.readFileSync(path.join(wt2, 'uncommitted.txt'), 'utf8') === 'work in progress');
  fs.unlinkSync(path.join(wt2, 'uncommitted.txt'));
  check('worktree-remove: clean worktree removed after the change is gone', cli(['worktree-remove', '--repo', repo, '--plan', 'p1', '--task', 't2'], fixture).code === 0);

  cli(['worktree-add', '--repo', repo, '--plan', 'p1', '--task', 't7', '--iteration', '1']);
  const wt7 = path.join(rootA, 't7-r1');
  writeState(repo, 'p1', rootA, { tasks: { t7: wt7 } });
  const reworked = cli(['worktree-add', '--repo', repo, '--plan', 'p1', '--task', 't7', '--iteration', '2'], fixture);
  check('worktree-add: a new iteration replaces the previous worktree', reworked.code === 0 && !fs.existsSync(wt7) && fs.existsSync(path.join(rootA, 't7-r2')), JSON.stringify(reworked.json));
  writeState(repo, 'p1', rootA, { tasks: { t7: path.join(rootA, 't7-r2') } });
  check('worktree-add: the replacement is recorded for removal', cli(['worktree-remove', '--repo', repo, '--plan', 'p1', '--task', 't7'], fixture).code === 0);

  cli(['worktree-add', '--repo', repo, '--plan', 'p1', '--task', 't3', '--iteration', '1']);
  const wt3 = path.join(rootA, 't3-r1');
  writeState(repo, 'p1', rootA, { tasks: { t3: wt3 } });
  fs.rmSync(wt3, { recursive: true, force: true });
  const dryRecreate = cli(['worktree-recreate', '--repo', repo, '--plan', 'p1', '--task', 't3', '--dry-run'], fixture);
  check('worktree-recreate: dry-run creates nothing', dryRecreate.code === 0 && !fs.existsSync(wt3));
  const recreated = cli(['worktree-recreate', '--repo', repo, '--plan', 'p1', '--task', 't3'], fixture);
  check('worktree-recreate: exit 0 and the worktree is back', recreated.code === 0 && fs.existsSync(path.join(wt3, 'a.txt')) && recreated.json?.git_op?.event === 'WORKTREE_RECREATED');
  cli(['worktree-remove', '--repo', repo, '--plan', 'p1', '--task', 't3']);

  cli(['worktree-add', '--repo', repo, '--plan', 'p1', '--task', 't4', '--iteration', '1']);
  const wt4 = path.join(rootA, 't4-r1');
  fs.writeFileSync(path.join(wt4, 'x.txt'), 'x\n');
  gitx(wt4, ['add', 'x.txt']);
  gitx(wt4, [...IDENTITY, 'commit', '-q', '-m', 't4']);
  writeState(repo, 'p1', rootA, { tasks: { t4: wt4 } });
  cli(['worktree-remove', '--repo', repo, '--plan', 'p1', '--task', 't4']);
  const unmerged = cli(['branch-delete', '--repo', repo, '--plan', 'p1', '--task', 't4'], fixture);
  check('branch-delete: an unmerged branch is kept', unmerged.code === 3 && gitx(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/exec/t4-r1']) !== '');
  gitx(repo, ['merge', '-q', '--ff-only', 'exec/t4-r1']);
  const deletedBranch = cli(['branch-delete', '--repo', repo, '--plan', 'p1', '--task', 't4'], fixture);
  check('branch-delete: exit 0 for a merged task branch', deletedBranch.code === 0, JSON.stringify(deletedBranch.json));

  // --- staged reset ------------------------------------------------------------

  fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'new\n');
  gitx(repo, ['add', 'a.txt', 'b.txt']);
  const dryReset = cli(['reset-staged', '--repo', repo, '--dry-run'], fixture);
  check('reset-staged: dry-run keeps the staged state', dryReset.code === 0 && fs.readFileSync(path.join(repo, 'a.txt'), 'utf8') === 'changed\n' && fs.existsSync(path.join(repo, 'b.txt')));
  const reset = cli(['reset-staged', '--repo', repo], fixture);
  const afterReset = fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').replace(/\r\n/g, '\n');
  check('reset-staged: staged paths return to HEAD', reset.code === 0 && afterReset === 'a\n' && !fs.existsSync(path.join(repo, 'b.txt')), JSON.stringify(reset.json));

  fs.writeFileSync(path.join(repo, 'c.txt'), 'staged\n');
  gitx(repo, ['add', 'c.txt']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'unstaged\n');
  const mixed = cli(['reset-staged', '--repo', repo], fixture);
  check('reset-staged: unstaged changes block the reset', mixed.code === 2 && mixed.json?.reason === 'not_only_staged' && fs.readFileSync(path.join(repo, 'a.txt'), 'utf8') === 'unstaged\n');
  gitx(repo, ['checkout', '--', 'a.txt']);
  gitx(repo, ['rm', '-q', '--cached', 'c.txt']);
  fs.unlinkSync(path.join(repo, 'c.txt'));

  // --- boundary check ----------------------------------------------------------

  cli(['worktree-add', '--repo', repo, '--plan', 'p1', '--task', 't6', '--iteration', '1']);
  const wt6 = path.join(rootA, 't6-r1');
  writeState(repo, 'p1', rootA, { tasks: { t6: wt6 } });
  check('fs-check: a consistent cycle passes', cli(['fs-check', '--repo', repo, '--plan', 'p1'], fixture).code === 0);
  writeState(repo, 'p1', path.join(fixture, 'outside'), { tasks: { t6: wt6 } });
  const violated = cli(['fs-check', '--repo', repo, '--plan', 'p1'], fixture);
  check('fs-check: a worktrees_root outside the cycle root is reported', violated.code === 2 && violated.json?.reason === 'boundary_violations');
  writeState(repo, 'p1', rootA, { tasks: { t6: wt6 } });

  // --- liveness-check ----------------------------------------------------------

  cli(['cycle-create', '--repo', repo, '--plan', 'live']);
  const liveDir = path.join(repo, '.execution', 'live');
  const liveRoot = path.join(realpathPrefix(baseA), 'live');
  cli(['root-resolve', '--repo', repo, '--plan', 'live']);
  function writeLiveState(tasksBlock) {
    fs.writeFileSync(path.join(liveDir, 'state.yaml'), [
      `plan_id: live`,
      `status: RUNNING`,
      `working_branch: exec/live`,
      `base_branch: ${gitx(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])}`,
      `worktrees_root: ${liveRoot}`,
      `execution_dir: ${liveDir}`,
      `heartbeat_timeout_min: 7`,
      'tasks:',
      tasksBlock,
    ].join('\n'));
  }
  function writeDispatchFile(file, spec) { fs.writeFileSync(file, JSON.stringify(spec)); }
  function setMtime(file, msAgo) { const o = Date.now() - msAgo; fs.utimesSync(file, new Date(o), new Date(o)); }
  const runningStateBody = () => 'role: coder\nattempt: r1\nsession: 1\nstatus: running\ncurrent_step: working\nlast_heartbeat: ' + new Date().toISOString() + '\n';

  // alive: fresh session files
  writeLiveState('  - id: t1\n    status: RUNNING\n    session: 1\n    worktree: ' + path.join(liveRoot, 't1-r1') + '\n');
  fs.mkdirSync(path.join(liveDir, 'tasks', 't1'), { recursive: true });
  writeDispatchFile(path.join(liveDir, 'tasks', 't1', 'dispatch.json'), { at: new Date(Date.now() - 60000).toISOString(), stem: 'coder-r1', session: 1 });
  fs.writeFileSync(path.join(liveDir, 'tasks', 't1', 'coder-r1-s1.state.yaml'), runningStateBody());
  const alive = cli(['liveness-check', '--repo', repo, '--plan', 'live'], fixture);
  check('liveness-check: alive verdict for a fresh session', alive.code === 0 && alive.json?.tasks?.[0]?.verdict === 'alive', JSON.stringify(alive.json));

  // stale: old mtime, status running, no report
  setMtime(path.join(liveDir, 'tasks', 't1', 'coder-r1-s1.state.yaml'), 600000);
  const stale = cli(['liveness-check', '--repo', repo, '--plan', 'live'], fixture);
  check('liveness-check: stale verdict after heartbeat timeout', stale.code === 0 && stale.json?.tasks?.[0]?.verdict === 'stale', JSON.stringify(stale.json));

  // done: report file present overrides stale state
  fs.writeFileSync(path.join(liveDir, 'tasks', 't1', 'coder-r1.md'), '## Report\nverdict: done\n');
  const done = cli(['liveness-check', '--repo', repo, '--plan', 'live'], fixture);
  check('liveness-check: done verdict when the report file is present', done.code === 0 && done.json?.tasks?.[0]?.verdict === 'done' && done.json?.tasks?.[0]?.report_present === true, JSON.stringify(done.json));

  // missing_first_beat: dispatch old, no session files
  fs.mkdirSync(path.join(liveDir, 'tasks', 't2'), { recursive: true });
  writeLiveState('  - id: t1\n    status: REVIEW\n    session: 1\n    worktree: ' + path.join(liveRoot, 't1-r1') + '\n'
    + '  - id: t2\n    status: RUNNING\n    session: 1\n    worktree: ' + path.join(liveRoot, 't2-r1') + '\n');
  writeDispatchFile(path.join(liveDir, 'tasks', 't2', 'dispatch.json'), { at: new Date(Date.now() - 400000).toISOString(), stem: 'coder-r1', session: 1 });
  const missBeat = cli(['liveness-check', '--repo', repo, '--plan', 'live'], fixture);
  const t2 = missBeat.json?.tasks?.find(t => t.id === 't2');
  check('liveness-check: missing_first_beat when dispatch is old and nothing was written', missBeat.code === 0 && t2?.verdict === 'missing_first_beat', JSON.stringify(missBeat.json));
  const t1 = missBeat.json?.tasks?.find(t => t.id === 't1');
  check('liveness-check: non-RUNNING tasks are reported as not_running', t1?.verdict === 'not_running');

  // --- restart-requests -------------------------------------------------------

  const rrEmpty = cli(['restart-requests', '--repo', repo, '--plan', 'live', '--op', 'list'], fixture);
  check('restart-requests: list is empty initially', rrEmpty.code === 0 && rrEmpty.json?.requests?.length === 0, JSON.stringify(rrEmpty.json));

  const rrAdd = cli(['restart-requests', '--repo', repo, '--plan', 'live', '--op', 'add', '--task', 't2', '--reason', 'heartbeat stale 9m', '--attempt', '1', '--session', '1'], fixture);
  check('restart-requests: add writes one entry per task', rrAdd.code === 0 && rrAdd.json?.requests?.length === 1 && rrAdd.json?.requests?.[0]?.task === 't2' && rrAdd.json?.requests?.[0]?.reason === 'heartbeat stale 9m', JSON.stringify(rrAdd.json));

  const rrReAdd = cli(['restart-requests', '--repo', repo, '--plan', 'live', '--op', 'add', '--task', 't2', '--reason', 'second death'], fixture);
  check('restart-requests: re-add replaces the previous entry for the same task', rrReAdd.code === 0 && rrReAdd.json?.requests?.length === 1 && rrReAdd.json?.requests?.[0]?.reason === 'second death', JSON.stringify(rrReAdd.json));

  const rrList = cli(['restart-requests', '--repo', repo, '--plan', 'live', '--op', 'list'], fixture);
  check('restart-requests: list persists across calls', rrList.code === 0 && rrList.json?.requests?.length === 1);

  const rrClear = cli(['restart-requests', '--repo', repo, '--plan', 'live', '--op', 'clear', '--task', 't2'], fixture);
  check('restart-requests: clear removes the entry', rrClear.code === 0 && rrClear.json?.requests?.length === 0 && rrClear.json?.cleared === 1, JSON.stringify(rrClear.json));

  const rrClearMissingTask = cli(['restart-requests', '--repo', repo, '--plan', 'live', '--op', 'clear', '--task', 't9'], fixture);
  check('restart-requests: clear of an absent task is a no-op (0 cleared)', rrClearMissingTask.code === 0 && rrClearMissingTask.json?.cleared === 0);

  const rrAddNoReason = cli(['restart-requests', '--repo', repo, '--plan', 'live', '--op', 'add', '--task', 't2'], fixture);
  check('restart-requests: add without --reason is refused', rrAddNoReason.code === 2 && rrAddNoReason.json?.reason === 'missing_argument');

  // --- fs-check: null worktree for PENDING is not a violation -----------------

  cli(['cycle-create', '--repo', repo, '--plan', 'pend']);
  const pendDir = path.join(repo, '.execution', 'pend');
  cli(['root-resolve', '--repo', repo, '--plan', 'pend']);
  const pendRoot = path.join(realpathPrefix(baseA), 'pend');
  fs.writeFileSync(path.join(pendDir, 'state.yaml'), [
    'plan_id: pend',
    'status: RUNNING',
    `worktrees_root: ${pendRoot}`,
    `execution_dir: ${pendDir}`,
    'tasks:',
    '  - id: t1',
    '    status: PENDING',
    '    worktree: null',
  ].join('\n'));
  const pendCheck = cli(['fs-check', '--repo', repo, '--plan', 'pend'], fixture);
  check('fs-check: PENDING task with null worktree is not a violation', pendCheck.code === 0, JSON.stringify(pendCheck.json));
  // a RUNNING task with null worktree IS a violation
  fs.writeFileSync(path.join(pendDir, 'state.yaml'), [
    'plan_id: pend',
    'status: RUNNING',
    `worktrees_root: ${pendRoot}`,
    `execution_dir: ${pendDir}`,
    'tasks:',
    '  - id: t2',
    '    status: RUNNING',
    '    worktree: null',
  ].join('\n'));
  const pendBad = cli(['fs-check', '--repo', repo, '--plan', 'pend'], fixture);
  check('fs-check: RUNNING task with null worktree is a violation', pendBad.code === 2 && pendBad.json?.reason === 'boundary_violations', JSON.stringify(pendBad.json));

  // --- link in the managed path ------------------------------------------------

  let link = path.join(rootA, 't5-r1');
  let linkMade = true;
  try {
    fs.symlinkSync(outside, link, WIN ? 'junction' : 'dir');
  } catch {
    linkMade = false;
  }
  if (linkMade) {
    const linked = cli(['worktree-add', '--repo', repo, '--plan', 'p1', '--task', 't5', '--iteration', '1'], fixture);
    check('worktree-add: a junction in the target path is refused', linked.code === 2 && linked.json?.reason === 'link_in_chain');
    fs.unlinkSync(link);
  } else {
    console.log('skip junction scenario: the platform did not allow creating a link in the fixture');
  }

  // --- entry point reached through a junction ----------------------------------

  const linkScripts = path.join(fixture, 'scripts-link');
  let linkScriptsMade = true;
  try {
    fs.symlinkSync(path.dirname(script), linkScripts, WIN ? 'junction' : 'dir');
  } catch {
    linkScriptsMade = false;
  }
  if (linkScriptsMade) {
    const linkedEntry = cli(
      ['root-resolve', '--repo', repo, '--plan', 'p1', '--dry-run'],
      fixture,
      path.join(linkScripts, path.basename(script)),
    );
    check('entry point: the CLI runs when the script is reached through a junction', linkedEntry.code === 0 && linkedEntry.json?.ok === true && linkedEntry.json?.dry_run === true, JSON.stringify(linkedEntry.json));
    fs.unlinkSync(linkScripts);
  } else {
    console.log('skip entry-point scenario: the platform did not allow creating a link in the fixture');
  }

  // --- argument surface --------------------------------------------------------

  const pathArgument = cli(['worktree-remove', '--path', outside], fixture);
  check('arguments: a path argument is refused', pathArgument.code === 2 && pathArgument.json?.reason === 'unknown_argument');
  const badPlan = cli(['worktree-remove', '--plan', '../x', '--task', 't1'], fixture);
  check('arguments: an identifier with path separators is refused', badPlan.code === 2 && badPlan.json?.reason === 'bad_id');
  const missing = cli(['worktree-remove', '--plan', 'p1'], fixture);
  check('arguments: a missing identifier is refused', missing.code === 2 && missing.json?.reason === 'missing_argument');

  check('state parser: paths and task worktrees are read', (() => {
    const parsed = parseStatePaths('status: RUNNING\nworktrees_root: /r\nexecution_dir: /r/.execution/p\ntasks:\n  - id: T1\n    worktree: /r/T1-r1\n');
    return parsed.worktrees_root === '/r' && parsed.tasks.T1 === '/r/T1-r1' && parsed.execution_dir === '/r/.execution/p';
  })());

  // --- stage 6: git sequences (throwaway real repositories) --------------------

  const STAMP6 = '2026-12-11T00:00:00Z';
  const q6 = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const list6 = (values) => (values.length === 0 ? '[]' : `[${values.map(q6).join(', ')}]`);

  function makeRepo6(name) {
    const repo = makeRepo(name);
    configure(repo, path.join(fixture, `base-${name}`));
    gitx(repo, ['add', 'dev-loop/config.yaml']);
    gitx(repo, [...IDENTITY, 'commit', '-q', '-m', `config ${name}`]);
    return repo;
  }

  function writeFullState(repo, plan, opts = {}) {
    const dir = path.join(repo, '.execution', plan);
    fs.mkdirSync(dir, { recursive: true });
    const baseBranch = opts.baseBranch ?? gitx(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const tasks = opts.tasks ?? [];
    const lines = [
      'version: 1',
      `plan_id: ${plan}`,
      `status: ${opts.status ?? 'RUNNING'}`,
      'paused_from: null',
      'blocked_from: null',
      `plan_version: ${opts.planVersion ?? 1}`,
      `planning_provider: ${opts.provider ?? 'openspec'}`,
      `planning_ref: ${opts.planningRef === undefined ? q6('change-1') : (opts.planningRef === null ? 'null' : q6(opts.planningRef))}`,
      `plan_base: ${opts.planBase === undefined || opts.planBase === null ? 'null' : opts.planBase}`,
      'precondition_cycles: []',
      'integration:',
      `  strategy: ${opts.strategy ?? 'squash'}`,
      `  remote: ${opts.remote === undefined || opts.remote === null ? 'null' : q6(opts.remote)}`,
      'git_templates:',
      `  task_branch: ${opts.taskTemplate ?? 'exec/{{task-id}}-r{{iteration}}'}`,
      `  integration_subject: ${q6(opts.integrationSubject ?? '[{{task-id}}] {{title}}')}`,
      `  finalization_subject: ${q6(opts.finalizationSubject ?? '[{{plan-id}}] Final integration of execution cycle')}`,
      `working_branch: ${opts.workingBranch ?? `exec/${plan}`}`,
      `base_branch: ${baseBranch}`,
      `worktrees_root: ${q6(opts.root ?? path.join(fixture, `root-${plan}`))}`,
      `execution_dir: ${q6(dir)}`,
      `last_applied_event_id: ${opts.lastApplied ?? 0}`,
      `updated: ${opts.updated ?? STAMP6}`,
      'budget:',
      `  max_parallel: ${opts.maxParallel ?? 2}`,
      '  max_iterations_per_task: 15',
      '  max_gate_rounds: 2',
      `  gate_rounds_used: ${opts.gateRounds ?? 1}`,
      '  heartbeat_timeout_min: 7',
      '  max_infra_retries: 2',
    ];
    if (tasks.length === 0) {
      lines.push('tasks: []');
    } else {
      lines.push('tasks:');
      for (const task of tasks) {
        lines.push(`  - id: ${task.id}`);
        lines.push(`    title: ${task.title === null || task.title === undefined ? 'null' : task.title}`);
        lines.push(`    status: ${task.status ?? 'PENDING'}`);
        lines.push(`    iteration: ${task.iteration ?? 1}`);
        lines.push(`    session: ${task.session ?? 1}`);
        lines.push('    infra_retries: 0');
        lines.push(`    branch: ${task.branch === undefined || task.branch === null ? 'null' : task.branch}`);
        lines.push(`    worktree: ${task.worktree === undefined || task.worktree === null ? 'null' : q6(task.worktree)}`);
        lines.push(`    depends_on: ${list6(task.dependsOn ?? [])}`);
        lines.push(`    areas: ${list6(task.areas ?? [])}`);
        lines.push(`    resets: ${list6(task.resets ?? [])}`);
        lines.push(`    agent: ${task.agent ?? 'coder/backend'}`);
      }
    }
    lines.push('blockers: []');
    fs.writeFileSync(path.join(dir, 'state.yaml'), lines.join('\n') + '\n');
    return dir;
  }

  function writeLog6(repo, plan, entries) {
    const dir = path.join(repo, '.execution', plan);
    fs.mkdirSync(dir, { recursive: true });
    const text = entries
      .map((entry) => `${entry.id} | ${STAMP6} | ${entry.subject} | ${entry.event} | ${entry.detail}`)
      .join('\n');
    fs.writeFileSync(path.join(dir, 'log.md'), text === '' ? '' : `${text}\n`);
  }

  function stateText6(repo, plan) {
    return fs.readFileSync(path.join(repo, '.execution', plan, 'state.yaml'), 'utf8');
  }

  function statusOutsideExecution(repo) {
    return gitx(repo, ['status', '--porcelain=v1'])
      .split(/\r?\n/)
      .filter(Boolean)
      .filter((line) => !line.slice(3).replace(/\\/g, '/').startsWith('.execution/'));
  }

  // Fixture 1 — branch-create ------------------------------------------------

  const repo6a = makeRepo6('git6a');
  const baseA6 = gitx(repo6a, ['rev-parse', '--abbrev-ref', 'HEAD']);
  writeFullState(repo6a, 'p1', { baseBranch: baseA6, planBase: gitx(repo6a, ['rev-parse', 'HEAD']) });
  const bcDry = cli(['branch-create', '--repo', repo6a, '--plan', 'p1', '--dry-run'], fixture);
  check('6.1 branch-create: dry-run creates nothing',
    bcDry.code === 0 && bcDry.json?.created === true
      && gitx(repo6a, ['rev-parse', '--abbrev-ref', 'HEAD']) === baseA6
      && refusal(() => gitx(repo6a, ['rev-parse', '--verify', 'refs/heads/exec/p1'])) !== null,
    JSON.stringify(bcDry.json));
  const bc = cli(['branch-create', '--repo', repo6a, '--plan', 'p1'], fixture);
  check('6.1 branch-create: creates the working branch from base',
    bc.code === 0 && bc.json?.created === true
      && gitx(repo6a, ['rev-parse', '--abbrev-ref', 'HEAD']) === 'exec/p1'
      && /working branch created: exec\/p1 at [0-9a-f]{40} \(from /.test(bc.json?.git_op?.detail ?? ''),
    JSON.stringify(bc.json));
  const bcAgain = cli(['branch-create', '--repo', repo6a, '--plan', 'p1'], fixture);
  check('6.1 branch-create: a re-run is idempotent',
    bcAgain.code === 0 && bcAgain.json?.created === false
      && /already exists; checked out/.test(bcAgain.json?.git_op?.detail ?? ''),
    JSON.stringify(bcAgain.json));
  fs.writeFileSync(path.join(repo6a, 'dirty.txt'), 'user change\n');
  const bcDirty = cli(['branch-create', '--repo', repo6a, '--plan', 'p1'], fixture);
  check('6.1 branch-create: a dirty checkout is refused',
    bcDirty.code === 2 && bcDirty.json?.reason === 'dirty_checkout'
      && bcDirty.json?.git_op?.event === 'GIT_OP',
    JSON.stringify(bcDirty.json));
  fs.unlinkSync(path.join(repo6a, 'dirty.txt'));
  const wt6a = path.join(fixture, 'wt6a');
  gitx(repo6a, ['worktree', 'add', '-q', '-b', 'wt-check', wt6a, 'HEAD']);
  fs.cpSync(path.join(repo6a, '.execution'), path.join(wt6a, '.execution'), { recursive: true });
  const bcWorktree = cli(['branch-create', '--repo', wt6a, '--plan', 'p1'], fixture);
  check('6.1 branch-create: a task worktree is not the main checkout',
    bcWorktree.code === 2 && bcWorktree.json?.reason === 'not_main_checkout',
    JSON.stringify(bcWorktree.json));
  fs.rmSync(path.join(wt6a, '.execution'), { recursive: true, force: true });
  gitx(repo6a, ['worktree', 'remove', wt6a]);
  gitx(repo6a, ['branch', '-D', 'wt-check']);

  // Fixtures 2-7 — integration (check, merge, conflict, commit) --------------

  const repo6b = makeRepo6('git6b');
  const base6b = gitx(repo6b, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const start6b = gitx(repo6b, ['rev-parse', 'HEAD']);
  writeFullState(repo6b, 'p1', {
    baseBranch: base6b,
    planBase: start6b,
    tasks: [{ id: 'T1', title: 'add auth', status: 'INTEGRATION', iteration: 1, branch: 'exec/T1-r1', areas: ['src'] }],
  });
  gitx(repo6b, ['checkout', '-q', '-b', 'exec/p1']);
  gitx(repo6b, ['checkout', '-q', '-b', 'exec/T1-r1']);
  fs.writeFileSync(path.join(repo6b, 't1.txt'), 't1\n');
  gitx(repo6b, ['add', 't1.txt']);
  gitx(repo6b, [...IDENTITY, 'commit', '-q', '-m', 'T1 add auth']);
  gitx(repo6b, ['checkout', '-q', 'exec/p1']);
  const verdictDir6b = path.join(repo6b, '.execution', 'p1', 'tasks', 'T1');
  fs.mkdirSync(verdictDir6b, { recursive: true });
  const verdictFile6b = path.join(verdictDir6b, 'reviewer-r1.md');
  fs.writeFileSync(verdictFile6b, '## Report\nverdict: pass\n');

  const ic = cli(['integration-check', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.2 integration-check: happy path reports verdict_ref',
    ic.code === 0 && ic.json?.verdict_ref === 'tasks/T1/reviewer-r1.md'
      && ic.json?.verdict === 'pass' && ic.json?.known_untracked >= 1,
    JSON.stringify(ic.json));
  const icMissingTask = cli(['integration-check', '--repo', repo6b, '--plan', 'p1', '--task', 'T9'], fixture);
  check('6.2 integration-check: an unknown task is refused',
    icMissingTask.code === 2 && icMissingTask.json?.reason === 'task_not_found');
  fs.writeFileSync(path.join(repo6b, 'stage.txt'), 'staged\n');
  gitx(repo6b, ['add', 'stage.txt']);
  const icStaged = cli(['integration-check', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.2 integration-check: a non-empty staging is refused',
    icStaged.code === 2 && icStaged.json?.reason === 'staging_not_empty'
      && icStaged.json?.git_op?.subject === 'T1',
    JSON.stringify(icStaged.json));
  gitx(repo6b, ['restore', '--staged', '--', 'stage.txt']);
  fs.unlinkSync(path.join(repo6b, 'stage.txt'));
  fs.appendFileSync(path.join(repo6b, 'a.txt'), 'user edit\n');
  const icDirty = cli(['integration-check', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.2 integration-check: a foreign worktree change is refused',
    icDirty.code === 2 && icDirty.json?.reason === 'tree_not_clean');
  gitx(repo6b, ['checkout', '--', 'a.txt']);
  fs.writeFileSync(path.join(repo6b, '.execution', 'p1', 'runtime-note.txt'), 'runtime\n');
  const icKnown = cli(['integration-check', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.2 integration-check: .execution records are tolerated and counted',
    icKnown.code === 0 && icKnown.json?.known_untracked >= 1, JSON.stringify(icKnown.json));
  fs.unlinkSync(path.join(repo6b, '.execution', 'p1', 'runtime-note.txt'));
  gitx(repo6b, ['checkout', '-q', base6b]);
  const icWrong = cli(['integration-check', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.2 integration-check: a wrong checkout is refused',
    icWrong.code === 2 && icWrong.json?.reason === 'wrong_branch');
  gitx(repo6b, ['checkout', '-q', 'exec/p1']);
  fs.renameSync(verdictFile6b, `${verdictFile6b}.gone`);
  const icVerdictMissing = cli(['integration-check', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.2 integration-check: a missing verdict file is refused',
    icVerdictMissing.code === 2 && icVerdictMissing.json?.reason === 'verdict_missing');
  fs.renameSync(`${verdictFile6b}.gone`, verdictFile6b);
  fs.writeFileSync(verdictFile6b, '## Report\nverdict: rework\n');
  const icVerdictRework = cli(['integration-check', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.2 integration-check: a non-pass verdict is refused',
    icVerdictRework.code === 2 && icVerdictRework.json?.reason === 'verdict_not_pass');
  fs.writeFileSync(verdictFile6b, '## Report\nverdict: pass\n');
  const icBadIteration = cli(['integration-check', '--repo', repo6b, '--plan', 'p1', '--task', 'T1', '--iteration', 'x'], fixture);
  check('6.2 integration-check: a bad iteration is refused',
    icBadIteration.code === 2 && icBadIteration.json?.reason === 'bad_iteration');

  const im = cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.3 integration-merge: a clean squash-merge stages the task changes',
    im.code === 0 && im.json?.staged?.includes('t1.txt')
      && /squash-merge staged: exec\/T1-r1 → exec\/p1; files=1; verdict_ref=tasks\/T1\/reviewer-r1\.md/.test(im.json?.git_op?.detail ?? ''),
    JSON.stringify(im.json));
  const imAgain = cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.3 integration-merge: a re-entry with a non-empty staging is refused',
    imAgain.code === 2 && imAgain.json?.reason === 'staging_not_empty');
  cli(['reset-staged', '--repo', repo6b], fixture);

  // conflict: both branches touch conflict.txt
  fs.writeFileSync(path.join(repo6b, 'conflict.txt'), 'working\n');
  gitx(repo6b, ['add', 'conflict.txt']);
  gitx(repo6b, [...IDENTITY, 'commit', '-q', '-m', 'working conflict']);
  gitx(repo6b, ['checkout', '-q', 'exec/T1-r1']);
  fs.writeFileSync(path.join(repo6b, 'conflict.txt'), 'task\n');
  gitx(repo6b, ['add', 'conflict.txt']);
  gitx(repo6b, [...IDENTITY, 'commit', '-q', '-m', 'task conflict']);
  gitx(repo6b, ['checkout', '-q', 'exec/p1']);
  const headBeforeConflict = gitx(repo6b, ['rev-parse', 'HEAD']);
  const conflictMerge = cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.4 integration-merge: a conflict is a failure with conflicts[]',
    conflictMerge.code === 3 && conflictMerge.json?.reason === 'merge_failed'
      && conflictMerge.json?.conflicts?.includes('conflict.txt')
      && conflictMerge.json?.git_op?.detail?.includes('verdict_ref=tasks/T1/reviewer-r1.md')
      && gitx(repo6b, ['rev-parse', 'HEAD']) === headBeforeConflict,
    JSON.stringify(conflictMerge.json));
  check('6.4 integration-merge: unmerged entries stay in the index',
    gitx(repo6b, ['diff', '--cached', '--name-only', '--diff-filter=U']).includes('conflict.txt'));

  fs.writeFileSync(path.join(repo6b, '.git', 'index.lock'), '');
  const clearLocked = cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1', '--op', 'clear-conflict'], fixture);
  check('6.5 clear-conflict: a restore failure carries a git_op payload',
    clearLocked.code === 3 && clearLocked.json?.reason === 'restore_failed'
      && clearLocked.json?.git_op?.event === 'GIT_OP',
    JSON.stringify(clearLocked.json));
  fs.unlinkSync(path.join(repo6b, '.git', 'index.lock'));

  const clear = cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1', '--op', 'clear-conflict'], fixture);
  check('6.5 clear-conflict: staging and worktree return to HEAD',
    clear.code === 0 && statusOutsideExecution(repo6b).length === 0,
    JSON.stringify({ json: clear.json, status: statusOutsideExecution(repo6b) }));
  const clearAgain = cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1', '--op', 'clear-conflict'], fixture);
  check('6.5 clear-conflict: a clean staging is refused',
    clearAgain.code === 2 && clearAgain.json?.reason === 'no_conflict_state');
  cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  fs.writeFileSync(path.join(repo6b, 'user.txt'), 'keep me\n');
  const clearForeign = cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1', '--op', 'clear-conflict'], fixture);
  check('6.5 clear-conflict: a foreign dirty path is refused and kept',
    clearForeign.code === 2 && clearForeign.json?.reason === 'foreign_dirty'
      && fs.readFileSync(path.join(repo6b, 'user.txt'), 'utf8') === 'keep me\n');
  fs.unlinkSync(path.join(repo6b, 'user.txt'));
  check('6.5 clear-conflict: retry after the foreign path is gone',
    cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1', '--op', 'clear-conflict'], fixture).code === 0);

  // e2e: resolve on the task branch and bring the working branch into it
  gitx(repo6b, ['checkout', '-q', 'exec/T1-r1']);
  spawnSync('git', ['merge', 'exec/p1'], { cwd: repo6b, encoding: 'utf8' });
  fs.writeFileSync(path.join(repo6b, 'conflict.txt'), 'resolved\n');
  gitx(repo6b, ['add', 'conflict.txt']);
  gitx(repo6b, [...IDENTITY, 'commit', '-q', '-m', 'resolve conflict']);
  gitx(repo6b, ['checkout', '-q', 'exec/p1']);
  const imResolved = cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.6 e2e: the repeated merge after resolution is clean',
    imResolved.code === 0 && imResolved.json?.staged?.includes('conflict.txt')
      && imResolved.json?.staged?.includes('t1.txt'),
    JSON.stringify(imResolved.json));

  writeFullState(repo6b, 'p1', {
    baseBranch: base6b,
    planBase: start6b,
    tasks: [{ id: 'T1', title: 'add auth', status: 'INTEGRATED', iteration: 1, branch: 'exec/T1-r1', areas: ['src'] }],
  });
  const headBeforeCommit6 = gitx(repo6b, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(repo6b, 'foreign-ic.txt'), 'foreign ic\n');
  gitx(repo6b, ['add', 'foreign-ic.txt']);
  const commitForeign = cli(['integration-commit', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.7 integration-commit: foreign staged paths are refused before the commit',
    commitForeign.code === 2 && commitForeign.json?.reason === 'foreign_staged'
      && commitForeign.json?.git_op?.event === 'GIT_OP'
      && fs.readFileSync(path.join(repo6b, 'foreign-ic.txt'), 'utf8') === 'foreign ic\n'
      && gitx(repo6b, ['rev-parse', 'HEAD']) === headBeforeCommit6
      && gitx(repo6b, ['diff', '--cached', '--name-only']).includes('foreign-ic.txt'),
    JSON.stringify(commitForeign.json));
  gitx(repo6b, ['restore', '--staged', '--', 'foreign-ic.txt']);
  fs.unlinkSync(path.join(repo6b, 'foreign-ic.txt'));
  const commit6 = cli(['integration-commit', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  const commitBody6 = commit6.code === 0 ? gitx(repo6b, ['log', '-1', '--format=%B']) : '';
  check('6.7 integration-commit: subject from the template and normative body',
    commit6.code === 0 && commit6.json?.subject === '[T1] add auth'
      && commitBody6.includes('task: T1')
      && commitBody6.includes('attempt: r1')
      && commitBody6.includes('plan: .execution/p1/plan.md (v1)')
      && commitBody6.includes('verdict: pass (tasks/T1/reviewer-r1.md)')
      && /commit [0-9a-f]{7} in exec\/p1; verdict_ref=tasks\/T1\/reviewer-r1\.md/.test(commit6.json?.git_op?.detail ?? ''),
    JSON.stringify({ json: commit6.json, body: commitBody6 }));
  const mergeNotIntegration = cli(['integration-merge', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.7 integration-merge: a task outside INTEGRATION is refused',
    mergeNotIntegration.code === 2 && mergeNotIntegration.json?.reason === 'task_not_in_integration'
      && mergeNotIntegration.json?.git_op?.event === 'GIT_OP',
    JSON.stringify(mergeNotIntegration.json));
  writeFullState(repo6b, 'pnb', {
    baseBranch: base6b,
    workingBranch: 'exec/p1',
    tasks: [{ id: 'T9', title: 'no branch', status: 'INTEGRATED', iteration: 1, branch: 'exec/T9-r1' }],
  });
  const commitNoBranch = cli(['integration-commit', '--repo', repo6b, '--plan', 'pnb', '--task', 'T9'], fixture);
  check('6.7 integration-commit: a missing task branch is refused',
    commitNoBranch.code === 2 && commitNoBranch.json?.reason === 'no_branch'
      && commitNoBranch.json?.git_op?.event === 'GIT_OP',
    JSON.stringify(commitNoBranch.json));
  writeFullState(repo6b, 'pnb2', {
    baseBranch: base6b,
    workingBranch: 'exec/p1',
    tasks: [{ id: 'T9', title: 'no branch merge', status: 'INTEGRATION', iteration: 1, branch: 'exec/T9-r1' }],
  });
  fs.mkdirSync(path.join(repo6b, '.execution', 'pnb2', 'tasks', 'T9'), { recursive: true });
  fs.writeFileSync(path.join(repo6b, '.execution', 'pnb2', 'tasks', 'T9', 'reviewer-r1.md'), '## Report\nverdict: pass\n');
  const mergeNoBranch = cli(['integration-merge', '--repo', repo6b, '--plan', 'pnb2', '--task', 'T9'], fixture);
  check('6.7 integration-merge: a missing task branch is refused',
    mergeNoBranch.code === 2 && mergeNoBranch.json?.reason === 'no_branch'
      && mergeNoBranch.json?.git_op?.event === 'GIT_OP',
    JSON.stringify(mergeNoBranch.json));
  writeFullState(repo6b, 'p1', {
    baseBranch: base6b,
    planBase: start6b,
    tasks: [{ id: 'T1', title: 'add auth', status: 'INTEGRATED', iteration: 1, branch: 'exec/T1-r1', areas: ['src'] }],
  });
  const commitEmpty = cli(['integration-commit', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.7 integration-commit: an empty staging is refused',
    commitEmpty.code === 2 && commitEmpty.json?.reason === 'staging_empty');
  writeFullState(repo6b, 'p1', {
    baseBranch: base6b,
    planBase: start6b,
    tasks: [{ id: 'T1', title: 'add auth', status: 'INTEGRATION', iteration: 1, branch: 'exec/T1-r1', areas: ['src'] }],
  });
  const commitNotIntegrated = cli(['integration-commit', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.7 integration-commit: a task outside INTEGRATED is refused',
    commitNotIntegrated.code === 2 && commitNotIntegrated.json?.reason === 'task_not_integrated');
  // an owned staged change for the template/verdict refusals below
  gitx(repo6b, ['checkout', '-q', 'exec/T1-r1']);
  fs.writeFileSync(path.join(repo6b, 'owned2.txt'), 'owned2\n');
  gitx(repo6b, ['add', 'owned2.txt']);
  gitx(repo6b, [...IDENTITY, 'commit', '-q', '-m', 'T1 owned change']);
  gitx(repo6b, ['checkout', '-q', 'exec/p1']);
  gitx(repo6b, ['merge', '--squash', 'exec/T1-r1']);
  writeFullState(repo6b, 'p1', {
    baseBranch: base6b,
    planBase: start6b,
    integrationSubject: '[{{task-id}}] {{foo}}',
    tasks: [{ id: 'T1', title: 'add auth', status: 'INTEGRATED', iteration: 1, branch: 'exec/T1-r1', areas: ['src'] }],
  });
  const commitPlaceholder = cli(['integration-commit', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.7 integration-commit: an unknown placeholder is refused',
    commitPlaceholder.code === 2 && commitPlaceholder.json?.reason === 'unknown_placeholder');
  writeFullState(repo6b, 'p1', {
    baseBranch: base6b,
    planBase: start6b,
    tasks: [{ id: 'T1', title: null, status: 'INTEGRATED', iteration: 1, branch: 'exec/T1-r1', areas: ['src'] }],
  });
  const commitNoTitle = cli(['integration-commit', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.7 integration-commit: a missing title is refused',
    commitNoTitle.code === 2 && commitNoTitle.json?.reason === 'no_title');
  fs.writeFileSync(verdictFile6b, '## Report\nverdict: rework\n');
  writeFullState(repo6b, 'p1', {
    baseBranch: base6b,
    planBase: start6b,
    tasks: [{ id: 'T1', title: 'add auth', status: 'INTEGRATED', iteration: 1, branch: 'exec/T1-r1', areas: ['src'] }],
  });
  const commitVerdict = cli(['integration-commit', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.7 integration-commit: a non-pass verdict is refused again',
    commitVerdict.code === 2 && commitVerdict.json?.reason === 'verdict_not_pass');
  fs.writeFileSync(verdictFile6b, '## Report\nverdict: pass\n');
  writeFullState(repo6b, 'p1', {
    baseBranch: base6b,
    planBase: start6b,
    integrationSubject: '[{{plan-id}}/{{task-id}}] {{title}} r{{iteration}}',
    tasks: [{ id: 'T1', title: 'add auth', status: 'INTEGRATED', iteration: 1, branch: 'exec/T1-r1', areas: ['src'] }],
  });
  const commitCustom = cli(['integration-commit', '--repo', repo6b, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.7 integration-commit: a custom template renders all placeholders',
    commitCustom.code === 0 && commitCustom.json?.subject === '[p1/T1] add auth r1',
    JSON.stringify(commitCustom.json));
  cli(['reset-staged', '--repo', repo6b], fixture);

  // Fixture 8 — plan-artifacts-commit ---------------------------------------

  const repo6c = makeRepo6('git6c');
  const base6c = gitx(repo6c, ['rev-parse', '--abbrev-ref', 'HEAD']);
  fs.writeFileSync(path.join(repo6c, '.gitignore'), 'openspec/ignored/\n');
  gitx(repo6c, ['add', '.gitignore']);
  gitx(repo6c, [...IDENTITY, 'commit', '-q', '-m', 'gitignore']);
  writeFullState(repo6c, 'p1', { baseBranch: base6c, planBase: gitx(repo6c, ['rev-parse', 'HEAD']) });
  fs.mkdirSync(path.join(repo6c, 'openspec', 'changes', 'change-1'), { recursive: true });
  fs.writeFileSync(path.join(repo6c, 'openspec', 'changes', 'change-1', 'plan.md'), '# plan\n');
  fs.mkdirSync(path.join(repo6c, 'openspec', 'ignored'), { recursive: true });
  fs.writeFileSync(path.join(repo6c, 'openspec', 'ignored', 'x.md'), 'ignored\n');
  const pac = cli(['plan-artifacts-commit', '--repo', repo6c, '--plan', 'p1',
    '--artifact', 'openspec/changes/change-1/plan.md',
    '--artifact', 'openspec/ignored/x.md',
    '--artifact', 'openspec/missing.md'], fixture);
  const pacBody = pac.code === 0 && pac.json?.committed ? gitx(repo6c, ['log', '-1', '--format=%B']) : '';
  check('6.8 plan-artifacts-commit: commits the declared artifact and records skips',
    pac.code === 0 && pac.json?.committed === true
      && pac.json?.staged?.includes('openspec/changes/change-1/plan.md')
      && pac.json?.skipped?.some((entry) => entry.path === 'openspec/ignored/x.md' && entry.reason === 'ignored')
      && pac.json?.skipped?.some((entry) => entry.path === 'openspec/missing.md' && entry.reason === 'absent')
      && gitx(repo6c, ['log', '-1', '--format=%s']) === '[p1] planning artifacts'
      && pacBody.includes('cycle: p1') && pacBody.includes('provider: openspec')
      && pacBody.includes('artifact: change-1') && pacBody.includes('details: .execution/p1/'),
    JSON.stringify({ json: pac.json, body: pacBody }));
  fs.writeFileSync(path.join(repo6c, 'openspec', 'ignored', 'y.md'), 'ignored\n');
  const pacAllIgnored = cli(['plan-artifacts-commit', '--repo', repo6c, '--plan', 'p1', '--artifact', 'openspec/ignored/y.md'], fixture);
  check('6.8 plan-artifacts-commit: all paths skipped means no commit',
    pacAllIgnored.code === 0 && pacAllIgnored.json?.committed === false
      && pacAllIgnored.json?.reason === 'no_staged_paths');
  writeFullState(repo6c, 'p1', { baseBranch: base6c, planningRef: null });
  const pacNoRef = cli(['plan-artifacts-commit', '--repo', repo6c, '--plan', 'p1'], fixture);
  check('6.8 plan-artifacts-commit: planning_ref null without flags is a legal no-op',
    pacNoRef.code === 0 && pacNoRef.json?.committed === false && pacNoRef.json?.reason === 'no_artifact_ref');
  const pacOutside = cli(['plan-artifacts-commit', '--repo', repo6c, '--plan', 'p1', '--artifact', 'src/x.ts'], fixture);
  check('6.8 plan-artifacts-commit: an artifact outside the meta roots is refused',
    pacOutside.code === 2 && pacOutside.json?.reason === 'artifact_outside_meta'
      && pacOutside.json?.git_op?.event === 'GIT_OP');
  const pacExecution = cli(['plan-artifacts-commit', '--repo', repo6c, '--plan', 'p1', '--artifact', '.execution/p1/x.md'], fixture);
  check('6.8 plan-artifacts-commit: an .execution artifact is refused',
    pacExecution.code === 2 && pacExecution.json?.reason === 'execution_path_forbidden'
      && pacExecution.json?.git_op?.event === 'GIT_OP');
  const pacAbsolute = cli(['plan-artifacts-commit', '--repo', repo6c, '--plan', 'p1', '--artifact', path.join(repo6c, 'openspec', 'x.md')], fixture);
  check('6.8 plan-artifacts-commit: an absolute artifact path is refused',
    pacAbsolute.code === 2 && pacAbsolute.json?.reason === 'bad_artifact'
      && pacAbsolute.json?.git_op?.event === 'GIT_OP');
  const pacDotDot = cli(['plan-artifacts-commit', '--repo', repo6c, '--plan', 'p1', '--artifact', 'openspec/../src/x.ts'], fixture);
  check('6.8 plan-artifacts-commit: a .. artifact path is refused',
    pacDotDot.code === 2 && pacDotDot.json?.reason === 'bad_artifact'
      && pacDotDot.json?.git_op?.event === 'GIT_OP');
  gitx(repo6c, ['checkout', '-q', '-b', 'exec/p1']);
  const pacWrong = cli(['plan-artifacts-commit', '--repo', repo6c, '--plan', 'p1', '--artifact', 'openspec/changes/change-1/plan.md'], fixture);
  check('6.8 plan-artifacts-commit: a wrong checkout is refused',
    pacWrong.code === 2 && pacWrong.json?.reason === 'wrong_branch');
  gitx(repo6c, ['checkout', '-q', base6c]);

  // Fixtures 9-10 — plan-base-check / plan-base-fix -------------------------

  const repo6d = makeRepo6('git6d');
  const base6d = gitx(repo6d, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const start6d = gitx(repo6d, ['rev-parse', 'HEAD']);
  writeFullState(repo6d, 'pcheck', { baseBranch: base6d, planBase: start6d });
  const pbc0 = cli(['plan-base-check', '--repo', repo6d, '--plan', 'pcheck'], fixture);
  check('6.9 plan-base-check: no shift',
    pbc0.code === 0 && pbc0.json?.shifted === false && pbc0.json?.commits === 0
      && pbc0.json?.classification === 'meta' && pbc0.json?.offenders?.length === 0,
    JSON.stringify(pbc0.json));
  fs.mkdirSync(path.join(repo6d, 'dev-loop'), { recursive: true });
  fs.writeFileSync(path.join(repo6d, 'dev-loop', 'notes.md'), 'meta\n');
  gitx(repo6d, ['add', 'dev-loop/notes.md']);
  gitx(repo6d, [...IDENTITY, 'commit', '-q', '-m', 'meta shift']);
  const pbcMeta = cli(['plan-base-check', '--repo', repo6d, '--plan', 'pcheck'], fixture);
  check('6.9 plan-base-check: a meta-only shift is classified meta',
    pbcMeta.code === 0 && pbcMeta.json?.shifted === true && pbcMeta.json?.commits === 1
      && pbcMeta.json?.classification === 'meta' && pbcMeta.json?.paths?.includes('dev-loop/notes.md'),
    JSON.stringify(pbcMeta.json));
  fs.mkdirSync(path.join(repo6d, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo6d, 'src', 'x.ts'), 'x\n');
  gitx(repo6d, ['add', 'src/x.ts']);
  gitx(repo6d, [...IDENTITY, 'commit', '-q', '-m', 'src shift']);
  const pbcSub = cli(['plan-base-check', '--repo', repo6d, '--plan', 'pcheck'], fixture);
  check('6.9 plan-base-check: a source shift is substantive with offenders',
    pbcSub.code === 0 && pbcSub.json?.classification === 'substantive'
      && pbcSub.json?.offenders?.includes('src/x.ts'),
    JSON.stringify(pbcSub.json));
  writeFullState(repo6d, 'pcheck', { baseBranch: base6d, planBase: null });
  const pbcNoBase = cli(['plan-base-check', '--repo', repo6d, '--plan', 'pcheck'], fixture);
  check('6.9 plan-base-check: a null plan_base is refused',
    pbcNoBase.code === 2 && pbcNoBase.json?.reason === 'no_plan_base'
      && pbcNoBase.json?.git_op?.event === 'GIT_OP');
  const divergent = path.join(fixture, 'divergent6d');
  gitx(repo6d, ['worktree', 'add', '-q', '-b', 'divergent', divergent, start6d]);
  fs.writeFileSync(path.join(divergent, 'div.txt'), 'div\n');
  gitx(divergent, ['add', 'div.txt']);
  gitx(divergent, [...IDENTITY, 'commit', '-q', '-m', 'divergent']);
  const divergentHash = gitx(divergent, ['rev-parse', 'HEAD']);
  gitx(repo6d, ['worktree', 'remove', divergent]);
  writeFullState(repo6d, 'pcheck', { baseBranch: base6d, planBase: divergentHash });
  const pbcAncestor = cli(['plan-base-check', '--repo', repo6d, '--plan', 'pcheck'], fixture);
  check('6.9 plan-base-check: a non-ancestor plan_base is refused',
    pbcAncestor.code === 2 && pbcAncestor.json?.reason === 'plan_base_not_ancestor'
      && pbcAncestor.json?.git_op?.event === 'GIT_OP');

  const repo6fix = makeRepo6('git6fix');
  const base6fix = gitx(repo6fix, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const fixStart = gitx(repo6fix, ['rev-parse', 'HEAD']);
  writeFullState(repo6fix, 'pfix', { baseBranch: base6fix, planBase: fixStart });
  fs.mkdirSync(path.join(repo6fix, 'dev-loop'), { recursive: true });
  fs.writeFileSync(path.join(repo6fix, 'dev-loop', 'shift.md'), 'meta\n');
  gitx(repo6fix, ['add', 'dev-loop/shift.md']);
  gitx(repo6fix, [...IDENTITY, 'commit', '-q', '-m', 'meta for fix']);
  const fixHead = gitx(repo6fix, ['rev-parse', 'HEAD']);
  const fixDry = cli(['plan-base-fix', '--repo', repo6fix, '--plan', 'pfix', '--cause', 'meta-shift', '--dry-run'], fixture);
  check('6.10 plan-base-fix: dry-run writes nothing',
    fixDry.code === 0 && fixDry.json?.dry_run === true
      && !fs.existsSync(path.join(repo6fix, '.execution', 'pfix', 'log.md'))
      && stateText6(repo6fix, 'pfix').includes(`plan_base: ${fixStart}`));
  const fix = cli(['plan-base-fix', '--repo', repo6fix, '--plan', 'pfix', '--cause', 'meta-shift'], fixture);
  const fixLog = fs.existsSync(path.join(repo6fix, '.execution', 'pfix', 'log.md'))
    ? fs.readFileSync(path.join(repo6fix, '.execution', 'pfix', 'log.md'), 'utf8') : '';
  check('6.10 plan-base-fix: meta-shift is written through the WAL',
    fix.code === 0 && fix.json?.event_id === 1 && fix.json?.plan_base === fixHead
      && stateText6(repo6fix, 'pfix').includes(`plan_base: ${fixHead}`)
      && fixLog.includes('PLAN_BASE_SHIFT')
      && fixLog.includes(`cause=meta-shift; old=${fixStart}; new=${fixHead}; range=${fixStart}..${fixHead}`),
    JSON.stringify({ json: fix.json, log: fixLog }));
  const fixNoShift = cli(['plan-base-fix', '--repo', repo6fix, '--plan', 'pfix', '--cause', 'meta-shift'], fixture);
  check('6.10 plan-base-fix: no shift is refused',
    fixNoShift.code === 2 && fixNoShift.json?.reason === 'no_shift'
      && fixNoShift.json?.git_op?.event === 'GIT_OP');

  writeFullState(repo6fix, 'pfix2', { baseBranch: base6fix, planBase: fixHead });
  fs.mkdirSync(path.join(repo6fix, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo6fix, 'src', 'fix.ts'), 'fix\n');
  gitx(repo6fix, ['add', 'src/fix.ts']);
  gitx(repo6fix, [...IDENTITY, 'commit', '-q', '-m', 'substantive for fix']);
  const fixSubHead = gitx(repo6fix, ['rev-parse', 'HEAD']);
  const fixSub = cli(['plan-base-fix', '--repo', repo6fix, '--plan', 'pfix2', '--cause', 'meta-shift'], fixture);
  check('6.10 plan-base-fix: a substantive shift cannot pass as meta',
    fixSub.code === 2 && fixSub.json?.reason === 'substantive_shift'
      && fixSub.json?.git_op?.event === 'GIT_OP');

  writeFullState(repo6fix, 'pfix3', { baseBranch: base6fix, planBase: fixHead });
  const fixVerify = cli(['plan-base-fix', '--repo', repo6fix, '--plan', 'pfix3', '--cause', 'verification-pass', '--detail', 'planner verified'], fixture);
  const fixVerifyLog = fs.readFileSync(path.join(repo6fix, '.execution', 'pfix3', 'log.md'), 'utf8');
  check('6.10 plan-base-fix: verification-pass is allowed for a substantive shift',
    fixVerify.code === 0 && fixVerify.json?.plan_base === fixSubHead
      && fixVerifyLog.includes('cause=verification-pass')
      && fixVerifyLog.includes('detail=planner verified'),
    JSON.stringify({ json: fixVerify.json, log: fixVerifyLog }));

  fs.mkdirSync(path.join(repo6fix, 'dev-loop'), { recursive: true });
  fs.writeFileSync(path.join(repo6fix, 'dev-loop', 'pending.md'), 'pending\n');
  gitx(repo6fix, ['add', 'dev-loop/pending.md']);
  gitx(repo6fix, [...IDENTITY, 'commit', '-q', '-m', 'meta before pending']);
  writeFullState(repo6fix, 'pfix4', { baseBranch: base6fix, planBase: fixSubHead });
  writeLog6(repo6fix, 'pfix4', [
    { id: 1, subject: 'loop', event: 'READINESS_PASSED', detail: 'stale pending event' },
  ]);
  const fixWal = cli(['plan-base-fix', '--repo', repo6fix, '--plan', 'pfix4', '--cause', 'meta-shift'], fixture);
  check('6.10 plan-base-fix: a WAL refusal is proxied',
    fixWal.code === 2 && fixWal.json?.reason === 'incomplete_state'
      && fixWal.json?.git_op?.event === 'GIT_OP',
    JSON.stringify(fixWal.json));

  // Fixture 11 — finalize squash --------------------------------------------

  const repo6s = makeRepo6('git6squash');
  const base6s = gitx(repo6s, ['rev-parse', '--abbrev-ref', 'HEAD']);
  gitx(repo6s, ['checkout', '-q', '-b', 'exec/p1']);
  fs.writeFileSync(path.join(repo6s, 'task1.txt'), 'task one\n');
  gitx(repo6s, ['add', 'task1.txt']);
  gitx(repo6s, [...IDENTITY, 'commit', '-q', '-m', 'T1 work']);
  gitx(repo6s, ['branch', 'exec/T1-r1', 'HEAD']);
  writeFullState(repo6s, 'p1', {
    baseBranch: base6s, status: 'COMPLETED', planBase: gitx(repo6s, ['rev-parse', 'HEAD']),
    tasks: [{ id: 'T1', title: 'add auth', status: 'DONE', branch: 'exec/T1-r1' }],
  });
  const fsStage = cli(['finalize', '--repo', repo6s, '--plan', 'p1', '--strategy', 'squash', '--phase', 'stage'], fixture);
  check('6.11 finalize squash: stage checks out base and stages the working branch',
    fsStage.code === 0 && gitx(repo6s, ['rev-parse', '--abbrev-ref', 'HEAD']) === base6s
      && fsStage.json?.staged?.includes('task1.txt')
      && /finalization staged \(squash\): exec\/p1 → .+; files=1; return-to=working/.test(fsStage.json?.git_op?.detail ?? ''),
    JSON.stringify(fsStage.json));
  fs.writeFileSync(path.join(repo6s, 'foreign-reset.txt'), 'foreign reset\n');
  gitx(repo6s, ['add', 'foreign-reset.txt']);
  const fsResetForeign = cli(['finalize', '--repo', repo6s, '--plan', 'p1', '--strategy', 'squash', '--phase', 'reset', '--return-to', 'working'], fixture);
  check('6.11 finalize squash: reset refuses foreign staged paths',
    fsResetForeign.code === 2 && fsResetForeign.json?.reason === 'foreign_staged'
      && fsResetForeign.json?.git_op?.event === 'GIT_OP'
      && fs.readFileSync(path.join(repo6s, 'foreign-reset.txt'), 'utf8') === 'foreign reset\n'
      && gitx(repo6s, ['diff', '--cached', '--name-only']).includes('foreign-reset.txt'),
    JSON.stringify(fsResetForeign.json));
  gitx(repo6s, ['restore', '--staged', '--', 'foreign-reset.txt']);
  fs.unlinkSync(path.join(repo6s, 'foreign-reset.txt'));
  const fsReset = cli(['finalize', '--repo', repo6s, '--plan', 'p1', '--strategy', 'squash', '--phase', 'reset', '--return-to', 'working'], fixture);
  check('6.11 finalize squash: reset clears staging and returns to working',
    fsReset.code === 0 && gitx(repo6s, ['rev-parse', '--abbrev-ref', 'HEAD']) === 'exec/p1'
      && statusOutsideExecution(repo6s).length === 0,
    JSON.stringify(fsReset.json));
  const fsStage2 = cli(['finalize', '--repo', repo6s, '--plan', 'p1', '--strategy', 'squash', '--phase', 'stage'], fixture);
  check('6.11 finalize squash: a second stage is allowed', fsStage2.code === 0, JSON.stringify(fsStage2.json));
  const fsHeadBeforeCommit = gitx(repo6s, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(repo6s, 'foreign-commit.txt'), 'foreign commit\n');
  gitx(repo6s, ['add', 'foreign-commit.txt']);
  const fsCommitForeign = cli(['finalize', '--repo', repo6s, '--plan', 'p1', '--strategy', 'squash', '--phase', 'commit', '--return-to', 'working'], fixture);
  check('6.11 finalize squash: commit refuses foreign staged paths',
    fsCommitForeign.code === 2 && fsCommitForeign.json?.reason === 'foreign_staged'
      && fsCommitForeign.json?.git_op?.event === 'GIT_OP'
      && fs.readFileSync(path.join(repo6s, 'foreign-commit.txt'), 'utf8') === 'foreign commit\n'
      && gitx(repo6s, ['rev-parse', 'HEAD']) === fsHeadBeforeCommit
      && gitx(repo6s, ['diff', '--cached', '--name-only']).includes('foreign-commit.txt'),
    JSON.stringify(fsCommitForeign.json));
  gitx(repo6s, ['restore', '--staged', '--', 'foreign-commit.txt']);
  fs.unlinkSync(path.join(repo6s, 'foreign-commit.txt'));
  const fsCommit = cli(['finalize', '--repo', repo6s, '--plan', 'p1', '--strategy', 'squash', '--phase', 'commit', '--return-to', 'working'], fixture);
  const fsBody = fsCommit.code === 0 ? gitx(repo6s, ['show', '-s', '--format=%B', fsCommit.json.commit]) : '';
  const fsSubject = fsCommit.code === 0 ? gitx(repo6s, ['show', '-s', '--format=%s', fsCommit.json.commit]) : '';
  check('6.11 finalize squash: commit uses the template, body and task_branches',
    fsCommit.code === 0 && fsSubject === '[p1] Final integration of execution cycle'
      && gitx(repo6s, ['rev-parse', '--abbrev-ref', 'HEAD']) === 'exec/p1'
      && fsBody.includes('cycle: p1') && fsBody.includes('task commits:')
      && fsBody.includes('T1 work') && fsBody.includes('gate round: 1 (2 max)')
      && fsBody.includes('details: .execution/p1/')
      && /task_branches=exec\/T1-r1/.test(fsCommit.json?.git_op?.detail ?? ''),
    JSON.stringify({ json: fsCommit.json, body: fsBody }));
  gitx(repo6s, ['checkout', '-q', 'exec/p1']);
  fs.writeFileSync(path.join(repo6s, 'task2.txt'), 'task two\n');
  gitx(repo6s, ['add', 'task2.txt']);
  gitx(repo6s, [...IDENTITY, 'commit', '-q', '-m', 'T1 follow-up']);
  const fsStage3 = cli(['finalize', '--repo', repo6s, '--plan', 'p1', '--strategy', 'squash', '--phase', 'stage'], fixture);
  const fsResetBase = cli(['finalize', '--repo', repo6s, '--plan', 'p1', '--strategy', 'squash', '--phase', 'reset', '--return-to', 'base'], fixture);
  check('6.11 finalize squash: return-to base works',
    fsStage3.code === 0 && fsResetBase.code === 0
      && gitx(repo6s, ['rev-parse', '--abbrev-ref', 'HEAD']) === base6s,
    JSON.stringify(fsResetBase.json));
  const fsStage4 = cli(['finalize', '--repo', repo6s, '--plan', 'p1', '--strategy', 'squash', '--phase', 'stage'], fixture);
  const fsResetCurrent = cli(['finalize', '--repo', repo6s, '--plan', 'p1', '--strategy', 'squash', '--phase', 'reset', '--return-to', 'current'], fixture);
  check('6.11 finalize squash: return-to current stays on base',
    fsStage4.code === 0 && fsResetCurrent.code === 0
      && gitx(repo6s, ['rev-parse', '--abbrev-ref', 'HEAD']) === base6s,
    JSON.stringify(fsResetCurrent.json));

  const repo6lock = makeRepo6('git6lock');
  const base6lock = gitx(repo6lock, ['rev-parse', '--abbrev-ref', 'HEAD']);
  gitx(repo6lock, ['checkout', '-q', '-b', 'exec/p1']);
  fs.writeFileSync(path.join(repo6lock, 'lock.txt'), 'lock\n');
  gitx(repo6lock, ['add', 'lock.txt']);
  gitx(repo6lock, [...IDENTITY, 'commit', '-q', '-m', 'lock work']);
  writeFullState(repo6lock, 'p1', {
    baseBranch: base6lock, status: 'COMPLETED',
    planBase: gitx(repo6lock, ['rev-parse', 'HEAD']),
  });
  fs.writeFileSync(path.join(repo6lock, '.git', 'index.lock'), '');
  const lockedStage = cli(['finalize', '--repo', repo6lock, '--plan', 'p1', '--strategy', 'squash', '--phase', 'stage'], fixture);
  check('6.11 finalize squash: a checkout failure carries a git_op payload',
    lockedStage.code === 3 && lockedStage.json?.reason === 'checkout_failed'
      && lockedStage.json?.git_op?.event === 'GIT_OP'
      && gitx(repo6lock, ['rev-parse', '--abbrev-ref', 'HEAD']) === 'exec/p1',
    JSON.stringify(lockedStage.json));
  fs.unlinkSync(path.join(repo6lock, '.git', 'index.lock'));

  // Diverged refs: base advanced after the working branch was created. The
  // expected set must come from the merge base, not from a two-dot diff.
  const repo6div = makeRepo6('git6div');
  const base6div = gitx(repo6div, ['rev-parse', '--abbrev-ref', 'HEAD']);
  fs.writeFileSync(path.join(repo6div, 'old.txt'), 'old\n');
  gitx(repo6div, ['add', 'old.txt']);
  gitx(repo6div, [...IDENTITY, 'commit', '-q', '-m', 'base old']);
  gitx(repo6div, ['checkout', '-q', '-b', 'exec/p1']);
  gitx(repo6div, ['mv', 'old.txt', 'new.txt']);
  gitx(repo6div, [...IDENTITY, 'commit', '-q', '-m', 'rename old']);
  fs.writeFileSync(path.join(repo6div, 'work-only.txt'), 'work\n');
  gitx(repo6div, ['add', 'work-only.txt']);
  gitx(repo6div, [...IDENTITY, 'commit', '-q', '-m', 'work only']);
  gitx(repo6div, ['checkout', '-q', base6div]);
  fs.writeFileSync(path.join(repo6div, 'base-advance.txt'), 'base one\n');
  gitx(repo6div, ['add', 'base-advance.txt']);
  gitx(repo6div, [...IDENTITY, 'commit', '-q', '-m', 'base advance']);
  writeFullState(repo6div, 'p1', {
    baseBranch: base6div, status: 'COMPLETED', strategy: 'squash', workingBranch: 'exec/p1',
    planBase: gitx(repo6div, ['rev-parse', 'HEAD']),
  });
  gitx(repo6div, ['checkout', '-q', 'exec/p1']);
  const divStage = cli(['finalize', '--repo', repo6div, '--plan', 'p1', '--strategy', 'squash', '--phase', 'stage'], fixture);
  check('6.11 diverged refs: stage owns the rename and working-only changes',
    divStage.code === 0 && divStage.json?.staged?.includes('new.txt')
      && divStage.json?.staged?.includes('work-only.txt'),
    JSON.stringify(divStage.json));
  fs.writeFileSync(path.join(repo6div, 'base-advance.txt'), 'user edit\n');
  gitx(repo6div, ['add', 'base-advance.txt']);
  const divResetForeign = cli(['finalize', '--repo', repo6div, '--plan', 'p1', '--strategy', 'squash', '--phase', 'reset', '--return-to', 'working'], fixture);
  check('6.11 diverged refs: reset refuses a base-only staged path',
    divResetForeign.code === 2 && divResetForeign.json?.reason === 'foreign_staged'
      && divResetForeign.json?.git_op?.event === 'GIT_OP'
      && fs.readFileSync(path.join(repo6div, 'base-advance.txt'), 'utf8') === 'user edit\n'
      && gitx(repo6div, ['diff', '--cached', '--name-only']).includes('base-advance.txt'),
    JSON.stringify(divResetForeign.json));
  gitx(repo6div, ['restore', '--staged', '--worktree', '--', 'base-advance.txt']);
  const divReset = cli(['finalize', '--repo', repo6div, '--plan', 'p1', '--strategy', 'squash', '--phase', 'reset', '--return-to', 'working'], fixture);
  check('6.11 diverged refs: reset still works for the owned staged set',
    divReset.code === 0 && gitx(repo6div, ['rev-parse', '--abbrev-ref', 'HEAD']) === 'exec/p1',
    JSON.stringify(divReset.json));
  const divStage2 = cli(['finalize', '--repo', repo6div, '--plan', 'p1', '--strategy', 'squash', '--phase', 'stage'], fixture);
  const divHeadBeforeCommit = gitx(repo6div, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(repo6div, 'base-advance.txt'), 'user edit 2\n');
  gitx(repo6div, ['add', 'base-advance.txt']);
  const divCommitForeign = cli(['finalize', '--repo', repo6div, '--plan', 'p1', '--strategy', 'squash', '--phase', 'commit', '--return-to', 'working'], fixture);
  check('6.11 diverged refs: commit refuses a base-only staged path',
    divStage2.code === 0 && divCommitForeign.code === 2 && divCommitForeign.json?.reason === 'foreign_staged'
      && divCommitForeign.json?.git_op?.event === 'GIT_OP'
      && fs.readFileSync(path.join(repo6div, 'base-advance.txt'), 'utf8') === 'user edit 2\n'
      && gitx(repo6div, ['rev-parse', 'HEAD']) === divHeadBeforeCommit,
    JSON.stringify(divCommitForeign.json));
  gitx(repo6div, ['restore', '--staged', '--worktree', '--', 'base-advance.txt']);
  const divCommit = cli(['finalize', '--repo', repo6div, '--plan', 'p1', '--strategy', 'squash', '--phase', 'commit', '--return-to', 'working'], fixture);
  const divCommitted = divCommit.code === 0 ? gitx(repo6div, ['show', '--name-only', '--format=', divCommit.json.commit]) : '';
  check('6.11 diverged refs: the legitimate rename commit still succeeds',
    divCommit.code === 0 && divCommitted.includes('new.txt')
      && divCommitted.includes('work-only.txt') && !divCommitted.includes('base-advance.txt'),
    JSON.stringify({ json: divCommit.json, files: divCommitted }));

  const repo6dab = makeRepo6('git6dab');
  const base6dab = gitx(repo6dab, ['rev-parse', '--abbrev-ref', 'HEAD']);
  gitx(repo6dab, ['checkout', '-q', '-b', 'exec/p1']);
  fs.writeFileSync(path.join(repo6dab, 'work-only.txt'), 'work\n');
  gitx(repo6dab, ['add', 'work-only.txt']);
  gitx(repo6dab, [...IDENTITY, 'commit', '-q', '-m', 'work only']);
  gitx(repo6dab, ['checkout', '-q', base6dab]);
  fs.writeFileSync(path.join(repo6dab, 'base-advance.txt'), 'base one\n');
  gitx(repo6dab, ['add', 'base-advance.txt']);
  gitx(repo6dab, [...IDENTITY, 'commit', '-q', '-m', 'base advance']);
  writeFullState(repo6dab, 'p1', {
    baseBranch: base6dab, status: 'COMPLETED', strategy: 'merge-no-ff', workingBranch: 'exec/p1',
    planBase: gitx(repo6dab, ['rev-parse', 'HEAD']),
  });
  gitx(repo6dab, ['checkout', '-q', 'exec/p1']);
  const dabStage = cli(['finalize', '--repo', repo6dab, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'stage'], fixture);
  fs.writeFileSync(path.join(repo6dab, 'base-advance.txt'), 'user edit\n');
  gitx(repo6dab, ['add', 'base-advance.txt']);
  const dabAbortForeign = cli(['finalize', '--repo', repo6dab, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'abort', '--return-to', 'base'], fixture);
  check('6.12 diverged refs: abort refuses a base-only staged path',
    dabStage.code === 0 && dabAbortForeign.code === 2 && dabAbortForeign.json?.reason === 'foreign_staged'
      && dabAbortForeign.json?.git_op?.event === 'GIT_OP'
      && fs.readFileSync(path.join(repo6dab, 'base-advance.txt'), 'utf8') === 'user edit\n'
      && fs.existsSync(path.join(repo6dab, '.git', 'MERGE_HEAD')),
    JSON.stringify(dabAbortForeign.json));
  gitx(repo6dab, ['restore', '--staged', '--worktree', '--', 'base-advance.txt']);
  const dabAbort = cli(['finalize', '--repo', repo6dab, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'abort', '--return-to', 'base'], fixture);
  check('6.12 diverged refs: abort still works for the owned staged set',
    dabAbort.code === 0 && !fs.existsSync(path.join(repo6dab, '.git', 'MERGE_HEAD')),
    JSON.stringify(dabAbort.json));

  const repo6intdiv = makeRepo6('git6intdiv');
  const base6int = gitx(repo6intdiv, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branchPoint6int = gitx(repo6intdiv, ['rev-parse', 'HEAD']);
  gitx(repo6intdiv, ['checkout', '-q', '-b', 'exec/p1']);
  fs.writeFileSync(path.join(repo6intdiv, 'work-only.txt'), 'work\n');
  gitx(repo6intdiv, ['add', 'work-only.txt']);
  gitx(repo6intdiv, [...IDENTITY, 'commit', '-q', '-m', 'work only']);
  gitx(repo6intdiv, ['checkout', '-q', '-b', 'exec/T1-r1', branchPoint6int]);
  fs.writeFileSync(path.join(repo6intdiv, 'task.txt'), 'task\n');
  gitx(repo6intdiv, ['add', 'task.txt']);
  gitx(repo6intdiv, [...IDENTITY, 'commit', '-q', '-m', 'task change']);
  gitx(repo6intdiv, ['checkout', '-q', 'exec/p1']);
  gitx(repo6intdiv, ['merge', '--squash', 'exec/T1-r1']);
  fs.writeFileSync(path.join(repo6intdiv, 'work-only.txt'), 'working edit\n');
  gitx(repo6intdiv, ['add', 'work-only.txt']);
  writeFullState(repo6intdiv, 'p1', {
    baseBranch: base6int, status: 'RUNNING', workingBranch: 'exec/p1',
    tasks: [{ id: 'T1', title: 'diverged task', status: 'INTEGRATED', iteration: 1, branch: 'exec/T1-r1' }],
  });
  fs.mkdirSync(path.join(repo6intdiv, '.execution', 'p1', 'tasks', 'T1'), { recursive: true });
  fs.writeFileSync(path.join(repo6intdiv, '.execution', 'p1', 'tasks', 'T1', 'reviewer-r1.md'), '## Report\nverdict: pass\n');
  const intDivHead = gitx(repo6intdiv, ['rev-parse', 'HEAD']);
  const intDivForeign = cli(['integration-commit', '--repo', repo6intdiv, '--plan', 'p1', '--task', 'T1'], fixture);
  check('6.7 diverged refs: integration-commit refuses a working-only staged path',
    intDivForeign.code === 2 && intDivForeign.json?.reason === 'foreign_staged'
      && intDivForeign.json?.git_op?.event === 'GIT_OP'
      && fs.readFileSync(path.join(repo6intdiv, 'work-only.txt'), 'utf8') === 'working edit\n'
      && gitx(repo6intdiv, ['rev-parse', 'HEAD']) === intDivHead,
    JSON.stringify(intDivForeign.json));
  gitx(repo6intdiv, ['restore', '--staged', '--worktree', '--', 'work-only.txt']);
  const intDivCommit = cli(['integration-commit', '--repo', repo6intdiv, '--plan', 'p1', '--task', 'T1'], fixture);
  const intDivFiles = intDivCommit.code === 0 ? gitx(repo6intdiv, ['show', '--name-only', '--format=', intDivCommit.json.commit]) : '';
  check('6.7 diverged refs: the legitimate task commit still succeeds',
    intDivCommit.code === 0 && intDivFiles.includes('task.txt') && !intDivFiles.includes('work-only.txt'),
    JSON.stringify({ json: intDivCommit.json, files: intDivFiles }));

  const repo6sc = makeRepo6('git6sconf');
  const base6sc = gitx(repo6sc, ['rev-parse', '--abbrev-ref', 'HEAD']);
  fs.writeFileSync(path.join(repo6sc, 'conflict.txt'), 'base\n');
  gitx(repo6sc, ['add', 'conflict.txt']);
  gitx(repo6sc, [...IDENTITY, 'commit', '-q', '-m', 'base conflict']);
  gitx(repo6sc, ['checkout', '-q', '-b', 'exec/p1']);
  fs.writeFileSync(path.join(repo6sc, 'conflict.txt'), 'working\n');
  gitx(repo6sc, ['add', 'conflict.txt']);
  gitx(repo6sc, [...IDENTITY, 'commit', '-q', '-m', 'working conflict']);
  gitx(repo6sc, ['checkout', '-q', base6sc]);
  fs.writeFileSync(path.join(repo6sc, 'conflict.txt'), 'base two\n');
  gitx(repo6sc, ['add', 'conflict.txt']);
  gitx(repo6sc, [...IDENTITY, 'commit', '-q', '-m', 'base advance']);
  writeFullState(repo6sc, 'p1', { baseBranch: base6sc, status: 'COMPLETED', planBase: gitx(repo6sc, ['rev-parse', 'HEAD']) });
  const fsConflict = cli(['finalize', '--repo', repo6sc, '--plan', 'p1', '--strategy', 'squash', '--phase', 'stage'], fixture);
  check('6.11 finalize squash: a conflict preserves the staged state',
    fsConflict.code === 3 && fsConflict.json?.reason === 'merge_failed'
      && fsConflict.json?.conflicts?.includes('conflict.txt')
      && gitx(repo6sc, ['diff', '--cached', '--name-only', '--diff-filter=U']).includes('conflict.txt'),
    JSON.stringify(fsConflict.json));
  const fsConflictReset = cli(['finalize', '--repo', repo6sc, '--plan', 'p1', '--strategy', 'squash', '--phase', 'reset'], fixture);
  check('6.11 finalize squash: a conflict is not the reset route',
    fsConflictReset.code === 2 && fsConflictReset.json?.reason === 'conflict_not_reset_route');
  gitx(repo6sc, ['restore', '--source=HEAD', '--staged', '--worktree', '--', 'conflict.txt']);
  gitx(repo6sc, ['checkout', '-q', 'exec/p1']);

  // Fixture 12 — finalize merge-no-ff ---------------------------------------

  const repo6m = makeRepo6('git6merg');
  const base6m = gitx(repo6m, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const base6mHead = gitx(repo6m, ['rev-parse', 'HEAD']);
  gitx(repo6m, ['checkout', '-q', '-b', 'exec/p1']);
  fs.writeFileSync(path.join(repo6m, 'ff1.txt'), 'one\n');
  gitx(repo6m, ['add', 'ff1.txt']);
  gitx(repo6m, [...IDENTITY, 'commit', '-q', '-m', 'ff one']);
  fs.writeFileSync(path.join(repo6m, 'ff2.txt'), 'two\n');
  gitx(repo6m, ['add', 'ff2.txt']);
  gitx(repo6m, [...IDENTITY, 'commit', '-q', '-m', 'ff two']);
  gitx(repo6m, ['branch', 'exec/T1-r1', 'HEAD']);
  writeFullState(repo6m, 'p1', {
    baseBranch: base6m, status: 'COMPLETED', strategy: 'merge-no-ff',
    planBase: gitx(repo6m, ['rev-parse', 'HEAD']),
    tasks: [{ id: 'T1', title: 'merge task', status: 'DONE', branch: 'exec/T1-r1' }],
  });
  const fmStage = cli(['finalize', '--repo', repo6m, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'stage'], fixture);
  check('6.12 finalize merge-no-ff: stage starts a merge',
    fmStage.code === 0 && fs.existsSync(path.join(repo6m, '.git', 'MERGE_HEAD'))
      && gitx(repo6m, ['diff', '--cached', '--name-only']).includes('ff1.txt'),
    JSON.stringify(fmStage.json));
  fs.writeFileSync(path.join(repo6m, 'foreign-abort.txt'), 'foreign abort\n');
  gitx(repo6m, ['add', 'foreign-abort.txt']);
  const fmAbortForeign = cli(['finalize', '--repo', repo6m, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'abort', '--return-to', 'base'], fixture);
  check('6.12 finalize merge-no-ff: abort refuses foreign staged paths',
    fmAbortForeign.code === 2 && fmAbortForeign.json?.reason === 'foreign_staged'
      && fmAbortForeign.json?.git_op?.event === 'GIT_OP'
      && fs.readFileSync(path.join(repo6m, 'foreign-abort.txt'), 'utf8') === 'foreign abort\n'
      && fs.existsSync(path.join(repo6m, '.git', 'MERGE_HEAD'))
      && gitx(repo6m, ['diff', '--cached', '--name-only']).includes('foreign-abort.txt'),
    JSON.stringify(fmAbortForeign.json));
  gitx(repo6m, ['restore', '--staged', '--', 'foreign-abort.txt']);
  fs.unlinkSync(path.join(repo6m, 'foreign-abort.txt'));
  const fmAbort = cli(['finalize', '--repo', repo6m, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'abort', '--return-to', 'base'], fixture);
  check('6.12 finalize merge-no-ff: abort restores the base head',
    fmAbort.code === 0 && !fs.existsSync(path.join(repo6m, '.git', 'MERGE_HEAD'))
      && gitx(repo6m, ['rev-parse', 'HEAD']) === base6mHead,
    JSON.stringify(fmAbort.json));
  const fmAbortAgain = cli(['finalize', '--repo', repo6m, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'abort'], fixture);
  check('6.12 finalize merge-no-ff: abort without MERGE_HEAD is refused',
    fmAbortAgain.code === 2 && fmAbortAgain.json?.reason === 'no_merge_in_progress');
  const fmStage2 = cli(['finalize', '--repo', repo6m, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'stage'], fixture);
  const fmAbortDefault = cli(['finalize', '--repo', repo6m, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'abort'], fixture);
  check('6.12 finalize merge-no-ff: abort defaults to return-to working',
    fmStage2.code === 0 && fmAbortDefault.code === 0
      && gitx(repo6m, ['rev-parse', '--abbrev-ref', 'HEAD']) === 'exec/p1'
      && !fs.existsSync(path.join(repo6m, '.git', 'MERGE_HEAD')),
    JSON.stringify(fmAbortDefault.json));
  const fmStage3 = cli(['finalize', '--repo', repo6m, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'stage'], fixture);
  const fmCommit = cli(['finalize', '--repo', repo6m, '--plan', 'p1', '--strategy', 'merge-no-ff', '--phase', 'commit', '--return-to', 'working'], fixture);
  const fmSubjects = gitx(repo6m, ['log', '--format=%s', base6m]);
  check('6.12 finalize merge-no-ff: commit preserves the per-task history',
    fmStage3.code === 0 && fmCommit.code === 0
      && fmSubjects.includes('ff one') && fmSubjects.includes('ff two')
      && fmSubjects.includes('[p1] Final integration of execution cycle')
      && /task commits=2; return-to=working; task_branches=exec\/T1-r1/.test(fmCommit.json?.git_op?.detail ?? ''),
    JSON.stringify({ json: fmCommit.json, subjects: fmSubjects }));

  // Fixture 13 — finalize pr -------------------------------------------------

  const remote6 = path.join(fixture, 'remote6.git');
  fs.mkdirSync(remote6);
  gitx(remote6, ['init', '--bare', '-q']);
  const repo6p = makeRepo6('git6pr');
  const base6p = gitx(repo6p, ['rev-parse', '--abbrev-ref', 'HEAD']);
  gitx(repo6p, ['remote', 'add', 'origin', remote6]);
  gitx(repo6p, ['checkout', '-q', '-b', 'exec/p1']);
  fs.writeFileSync(path.join(repo6p, 'pr.txt'), 'pr\n');
  gitx(repo6p, ['add', 'pr.txt']);
  gitx(repo6p, [...IDENTITY, 'commit', '-q', '-m', 'pr work']);
  writeFullState(repo6p, 'p1', {
    baseBranch: base6p, status: 'COMPLETED', strategy: 'pr', remote: remote6,
    planBase: gitx(repo6p, ['rev-parse', 'HEAD']),
  });
  const fp = cli(['finalize', '--repo', repo6p, '--plan', 'p1', '--strategy', 'pr'], fixture);
  check('6.13 finalize pr: push to the configured remote and next=create-pr',
    fp.code === 0 && fp.json?.next === 'create-pr'
      && gitx(remote6, ['rev-parse', '--verify', 'refs/heads/exec/p1']) !== ''
      && /push exec\/p1 → .+ \([0-9a-f]{40}\); next: create PR via platform tooling; task_branches=/.test(fp.json?.git_op?.detail ?? ''),
    JSON.stringify(fp.json));
  writeFullState(repo6p, 'p1', { baseBranch: base6p, status: 'COMPLETED', strategy: 'pr', remote: null });
  const fpNoRemote = cli(['finalize', '--repo', repo6p, '--plan', 'p1', '--strategy', 'pr'], fixture);
  check('6.13 finalize pr: a null remote is refused',
    fpNoRemote.code === 2 && fpNoRemote.json?.reason === 'no_remote');
  writeFullState(repo6p, 'p1', {
    baseBranch: base6p, status: 'COMPLETED', strategy: 'pr', remote: path.join(fixture, 'missing-remote.git'),
  });
  const fpUnreachable = cli(['finalize', '--repo', repo6p, '--plan', 'p1', '--strategy', 'pr'], fixture);
  check('6.13 finalize pr: an unreachable remote fails with exit 3',
    fpUnreachable.code === 3 && fpUnreachable.json?.reason === 'remote_unreachable'
      && fpUnreachable.json?.git_op?.event === 'GIT_OP',
    JSON.stringify(fpUnreachable.json));
  writeFullState(repo6p, 'p1', {
    baseBranch: base6p, status: 'COMPLETED', strategy: 'pr', remote: remote6,
  });
  const prClone = path.join(fixture, 'prclone');
  gitx(fixture, ['clone', '-q', remote6, prClone]);
  gitx(prClone, ['checkout', '-q', 'exec/p1']);
  fs.writeFileSync(path.join(prClone, 'remote-extra.txt'), 'remote\n');
  gitx(prClone, ['add', 'remote-extra.txt']);
  gitx(prClone, [...IDENTITY, 'commit', '-q', '-m', 'remote advance']);
  gitx(prClone, ['push', '-q', 'origin', 'exec/p1']);
  const fpNonFf = cli(['finalize', '--repo', repo6p, '--plan', 'p1', '--strategy', 'pr'], fixture);
  check('6.13 finalize pr: a non-fast-forward push fails without force',
    fpNonFf.code === 3 && fpNonFf.json?.reason === 'push_failed'
      && fpNonFf.json?.git_op?.event === 'GIT_OP',
    JSON.stringify(fpNonFf.json));

  // Fixture 14 — finalize noop and guards -----------------------------------

  const repo6n = makeRepo6('git6noop');
  const base6n = gitx(repo6n, ['rev-parse', '--abbrev-ref', 'HEAD']);
  gitx(repo6n, ['checkout', '-q', '-b', 'exec/p1']);
  writeFullState(repo6n, 'p1', { baseBranch: base6n, status: 'COMPLETED', strategy: 'noop' });
  const noopHead = gitx(repo6n, ['rev-parse', 'HEAD']);
  const fnoop = cli(['finalize', '--repo', repo6n, '--plan', 'p1', '--strategy', 'noop'], fixture);
  check('6.14 finalize noop: reports and changes no git state',
    fnoop.code === 0 && fnoop.json?.noop === true
      && fnoop.json?.detail === 'working branch not merged (noop)'
      && gitx(repo6n, ['rev-parse', 'HEAD']) === noopHead,
    JSON.stringify(fnoop.json));
  const fnoopPhase = cli(['finalize', '--repo', repo6n, '--plan', 'p1', '--strategy', 'noop', '--phase', 'stage'], fixture);
  check('6.14 finalize noop: a phase is refused',
    fnoopPhase.code === 2 && fnoopPhase.json?.reason === 'bad_phase');
  writeFullState(repo6n, 'p1', { baseBranch: base6n, status: 'COMPLETED', strategy: 'squash' });
  const fmismatch = cli(['finalize', '--repo', repo6n, '--plan', 'p1', '--strategy', 'pr'], fixture);
  check('6.14 finalize: a strategy mismatch is refused',
    fmismatch.code === 2 && fmismatch.json?.reason === 'strategy_mismatch');
  writeFullState(repo6n, 'p1', { baseBranch: base6n, status: 'RUNNING', strategy: 'squash' });
  const fstatus = cli(['finalize', '--repo', repo6n, '--plan', 'p1', '--strategy', 'squash', '--phase', 'stage'], fixture);
  check('6.14 finalize: a non-COMPLETED cycle is refused',
    fstatus.code === 2 && fstatus.json?.reason === 'status_not_completed');
  writeFullState(repo6n, 'p1', { baseBranch: base6n, status: 'COMPLETED', strategy: 'squash' });
  const freturn = cli(['finalize', '--repo', repo6n, '--plan', 'p1', '--strategy', 'squash', '--phase', 'stage', '--return-to', 'nowhere'], fixture);
  check('6.14 finalize: an unknown return-to is refused',
    freturn.code === 2 && freturn.json?.reason === 'bad_return_to');
  const fphase = cli(['finalize', '--repo', repo6n, '--plan', 'p1', '--strategy', 'squash'], fixture);
  check('6.14 finalize: squash without a phase is refused',
    fphase.code === 2 && fphase.json?.reason === 'bad_phase');
  gitx(repo6n, ['checkout', '-q', base6n]);
  writeFullState(repo6n, 'pns', {
    baseBranch: base6n, status: 'COMPLETED', strategy: 'squash', workingBranch: base6n,
  });
  const nothingStaged = cli(['finalize', '--repo', repo6n, '--plan', 'pns', '--strategy', 'squash', '--phase', 'stage'], fixture);
  check('6.14 finalize: an empty base..working range is nothing_staged',
    nothingStaged.code === 2 && nothingStaged.json?.reason === 'nothing_staged'
      && nothingStaged.json?.git_op?.event === 'GIT_OP',
    JSON.stringify(nothingStaged.json));
  gitx(repo6n, ['checkout', '-q', 'exec/p1']);
  writeFullState(repo6n, 'pnsm', {
    baseBranch: base6n, workingBranch: 'exec/p1',
    tasks: [{ id: 'T1', title: 'same branch', status: 'INTEGRATION', iteration: 1, branch: 'exec/p1' }],
  });
  fs.mkdirSync(path.join(repo6n, '.execution', 'pnsm', 'tasks', 'T1'), { recursive: true });
  fs.writeFileSync(path.join(repo6n, '.execution', 'pnsm', 'tasks', 'T1', 'reviewer-r1.md'), '## Report\nverdict: pass\n');
  const mergeNothing = cli(['integration-merge', '--repo', repo6n, '--plan', 'pnsm', '--task', 'T1'], fixture);
  check('6.14 integration-merge: an empty merge result is nothing_staged',
    mergeNothing.code === 2 && mergeNothing.json?.reason === 'nothing_staged'
      && mergeNothing.json?.git_op?.event === 'GIT_OP',
    JSON.stringify(mergeNothing.json));

  // Fixture 15 — templates and arg surface ----------------------------------

  writeFullState(repo6n, 'pbad', { baseBranch: base6n, workingBranch: 'exec/p 1', status: 'COMPLETED', strategy: 'squash' });
  const badBranch = cli(['branch-create', '--repo', repo6n, '--plan', 'pbad'], fixture);
  check('6.15 branch-create: an invalid branch name is refused',
    badBranch.code === 2 && badBranch.json?.reason === 'bad_branch_name');
  const unknown = cli(['bogus', '--repo', repo6n], fixture);
  check('6.15 arguments: an unknown command is refused',
    unknown.code === 2 && unknown.json?.reason === 'unknown_command');
  const unknownFlag = cli(['integration-check', '--repo', repo6n, '--plan', 'p1', '--task', 'T1', '--path', 'x'], fixture);
  check('6.15 arguments: an unknown flag is refused',
    unknownFlag.code === 2 && unknownFlag.json?.reason === 'unknown_argument');
  const missingValue = cli(['branch-create', '--repo', repo6n, '--plan'], fixture);
  check('6.15 arguments: a missing value is refused',
    missingValue.code === 2 && missingValue.json?.reason === 'missing_value');
  const missingTask = cli(['integration-check', '--repo', repo6n, '--plan', 'p1'], fixture);
  check('6.15 arguments: a missing identifier is refused',
    missingTask.code === 2 && missingTask.json?.reason === 'missing_argument');

  // Fixture 16 — state_malformed mapping ------------------------------------

  writeFullState(repo6n, 'pbadstate', {
    baseBranch: base6n, status: 'RUNNING',
    tasks: [{ id: 'T1', title: 'x', status: 'INTEGRATION', iteration: 1, branch: 'exec/T1-r1' }],
  });
  const badStateFile = path.join(repo6n, '.execution', 'pbadstate', 'state.yaml');
  fs.appendFileSync(badStateFile, 'status: RUNNING\n');
  const malformedNew = cli(['integration-check', '--repo', repo6n, '--plan', 'pbadstate', '--task', 'T1'], fixture);
  check('6.16 state_malformed: a new command refuses a duplicate key with exit 2',
    malformedNew.code === 2 && malformedNew.json?.reason === 'state_malformed',
    JSON.stringify(malformedNew.json));
  const malformedOld = cli(['fs-check', '--repo', repo6n, '--plan', 'pbadstate'], fixture);
  check('6.16 state_malformed: the legacy reader keeps working',
    malformedOld.json?.reason !== 'state_malformed',
    JSON.stringify(malformedOld.json));

  // Fixture 17 — refusals do not touch the checkout or state ----------------

  writeFullState(repo6n, 'pregress', {
    baseBranch: base6n, workingBranch: 'exec/p1',
    tasks: [{ id: 'T1', title: 'regress', status: 'INTEGRATION', iteration: 1, branch: 'exec/T1-r1' }],
  });
  const regressState = path.join(repo6n, '.execution', 'pregress', 'state.yaml');
  const regressHead = gitx(repo6n, ['rev-parse', 'HEAD']);
  const regressMtime = fs.statSync(regressState).mtimeMs;
  fs.writeFileSync(path.join(repo6n, 'staged-regress.txt'), 'x\n');
  gitx(repo6n, ['add', 'staged-regress.txt']);
  const regressRefusal = cli(['integration-check', '--repo', repo6n, '--plan', 'pregress', '--task', 'T1'], fixture);
  check('6.17 refusal: HEAD and state.yaml are untouched',
    regressRefusal.code === 2 && regressRefusal.json?.reason === 'staging_not_empty'
      && gitx(repo6n, ['rev-parse', 'HEAD']) === regressHead
      && fs.statSync(regressState).mtimeMs === regressMtime);
  gitx(repo6n, ['restore', '--staged', '--', 'staged-regress.txt']);
  fs.unlinkSync(path.join(repo6n, 'staged-regress.txt'));

  // Section 13.5 — meta constants only, plan_base 40-hex, static safety -----

  const gitOpsSource = fs.readFileSync(path.join(path.dirname(script), 'lib', 'git-ops.mjs'), 'utf8');
  const fsGitSource = fs.readFileSync(path.join(path.dirname(script), 'lib', 'fs-git.mjs'), 'utf8');
  check('13.5 meta: the roots are code constants (no config key)',
    /META_ROOTS\s*=\s*Object\.freeze\(\[[^\]]*'\.execution\/'[^\]]*'dev-loop\/'[^\]]*'openspec\/'/.test(gitOpsSource + fsGitSource)
      && !(gitOpsSource + fsGitSource).includes('meta_paths')
      && !fs.readFileSync(path.join(path.dirname(script), '..', 'references', 'state-schema.md'), 'utf8').includes('meta_paths'));
  check('13.5 safety: no forbidden git argv in the new code',
    !/--force|--hard|--amend|['"]rebase['"]|['"]clean['"]/.test(gitOpsSource + fsGitSource));
  check('13.6 path case folding follows the platform (not unconditional lowercasing)',
    PATH_CASE_INSENSITIVE === (process.platform === 'win32')
      && /function comparisonPath[\s\S]{0,220}PATH_CASE_INSENSITIVE/.test(gitOpsSource + fsGitSource)
      && isMetaPath('Dev-Loop/x', true) === true
      && isMetaPath('Dev-Loop/x', false) === false
      && comparisonPath('Dev-Loop/x', false) === 'Dev-Loop/x'
      && isMetaPath('dev-loop/x', false) === true);

  writeFullState(repo6n, 'pwalbase', { baseBranch: base6n, planBase: null });
  const walScript = path.join(path.dirname(script), 'dev-loop-wal.mjs');
  const walInvalid = cli(['apply-state', '--repo', repo6n, '--plan', 'pwalbase', '--event', 'PLAN_BASE_SHIFT', '--set', 'plan_base=abc123', '--detail', 'invalid'], fixture, walScript);
  check('13.2 plan_base: a short hash is malformed input (exit 4)',
    walInvalid.code === 4 && walInvalid.json?.reason === 'bad_value'
      && stateText6(repo6n, 'pwalbase').includes('plan_base: null'),
    JSON.stringify(walInvalid.json));
  const validHash = gitx(repo6n, ['rev-parse', 'HEAD']);
  const walValid = cli(['apply-state', '--repo', repo6n, '--plan', 'pwalbase', '--event', 'PLAN_BASE_SHIFT', '--set', `plan_base=${validHash}`, '--detail', 'valid'], fixture, walScript);
  check('13.2 plan_base: a full 40-hex hash is accepted',
    walValid.code === 0 && stateText6(repo6n, 'pwalbase').includes(`plan_base: ${validHash}`),
    JSON.stringify(walValid.json));

  // A6.1-A6.7 — cycle-remove --allow-empty ----------------------------------

  const repo6r = makeRepo6('git6remove');
  const execution6r = path.join(repo6r, '.execution');
  fs.mkdirSync(path.join(execution6r, 'empty1'), { recursive: true });
  const emptyDry = cli(['cycle-remove', '--repo', repo6r, '--plan', 'empty1', '--allow-empty', '--dry-run'], fixture);
  check('A6.1 cycle-remove --allow-empty: dry-run keeps the directory and writes no event',
    emptyDry.code === 0 && fs.existsSync(path.join(execution6r, 'empty1'))
      && !fs.existsSync(path.join(execution6r, 'loop-log.md')),
    JSON.stringify(emptyDry.json));
  const emptyRemoved = cli(['cycle-remove', '--repo', repo6r, '--plan', 'empty1', '--allow-empty'], fixture);
  check('A6.1 cycle-remove --allow-empty: an empty directory is removed and logged',
    emptyRemoved.code === 0 && !fs.existsSync(path.join(execution6r, 'empty1'))
      && emptyRemoved.json?.event === 'CYCLE_REMOVED_EMPTY',
    JSON.stringify(emptyRemoved.json));
  fs.mkdirSync(path.join(execution6r, 'logonly'), { recursive: true });
  fs.writeFileSync(path.join(execution6r, 'logonly', 'log.md'), '1 | 2026-12-11T00:00:00Z | loop | READINESS_PASSED | -\n');
  fs.writeFileSync(path.join(execution6r, 'logonly', 'extra.txt'), 'extra\n');
  const logOnly = cli(['cycle-remove', '--repo', repo6r, '--plan', 'logonly', '--allow-empty'], fixture);
  check('A6.2 cycle-remove --allow-empty: a logged directory is refused',
    logOnly.code === 2 && logOnly.json?.reason === 'dir_not_empty_logged'
      && logOnly.json?.detail?.includes('log.md')
      && logOnly.json?.detail?.includes('extra.txt')
      && fs.existsSync(path.join(execution6r, 'logonly')),
    JSON.stringify(logOnly.json));
  fs.mkdirSync(path.join(execution6r, 'statecycle'), { recursive: true });
  fs.writeFileSync(path.join(execution6r, 'statecycle', 'state.yaml'), 'plan_id: statecycle\nstatus: READY\n');
  const statePresent = cli(['cycle-remove', '--repo', repo6r, '--plan', 'statecycle', '--allow-empty'], fixture);
  check('A6.3 cycle-remove --allow-empty: a state-bearing directory is refused',
    statePresent.code === 2 && statePresent.json?.reason === 'dir_has_state'
      && fs.existsSync(path.join(execution6r, 'statecycle')),
    JSON.stringify(statePresent.json));
  fs.mkdirSync(path.join(execution6r, 'runningcycle'), { recursive: true });
  fs.writeFileSync(path.join(execution6r, 'runningcycle', 'state.yaml'), 'plan_id: runningcycle\nstatus: RUNNING\n');
  const runningOld = cli(['cycle-remove', '--repo', repo6r, '--plan', 'runningcycle'], fixture);
  check('A6.3 cycle-remove: the previous refusal is unchanged without the flag',
    runningOld.code === 2 && runningOld.json?.reason === 'not_removable');
  fs.mkdirSync(path.join(execution6r, 'junkdir'), { recursive: true });
  fs.writeFileSync(path.join(execution6r, 'junkdir', 'notes.txt'), 'user file\n');
  const junk = cli(['cycle-remove', '--repo', repo6r, '--plan', 'junkdir', '--allow-empty'], fixture);
  check('A6.4 cycle-remove --allow-empty: unexpected files are refused',
    junk.code === 2 && junk.json?.reason === 'unexpected_files'
      && fs.readFileSync(path.join(execution6r, 'junkdir', 'notes.txt'), 'utf8') === 'user file\n',
    JSON.stringify(junk.json));
  fs.mkdirSync(path.join(execution6r, 'empty2'), { recursive: true });
  const emptyOld = cli(['cycle-remove', '--repo', repo6r, '--plan', 'empty2'], fixture);
  check('A6.5 cycle-remove: an empty directory without the flag is the old no_state refusal',
    emptyOld.code === 2 && emptyOld.json?.reason === 'no_state'
      && fs.existsSync(path.join(execution6r, 'empty2')),
    JSON.stringify(emptyOld.json));
  const loopLog6r = fs.readFileSync(path.join(execution6r, 'loop-log.md'), 'utf8');
  const loopLine6r = loopLog6r.split(/\r?\n/).find((line) => line.includes(' | empty1 | CYCLE_REMOVED_EMPTY | '));
  check('A6.6 cycle-remove --allow-empty: the loop-log line matches section 8a',
    !!loopLine6r
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z \| empty1 \| CYCLE_REMOVED_EMPTY \| plan=empty1; removed=\(empty\); cause=no_state$/.test(loopLine6r),
    loopLine6r ?? loopLog6r);
  const allowUnknown = cli(['cycle-remove', '--repo', repo6r, '--plan', 'empty2', '--allow-empty', '--bogus'], fixture);
  check('A6.7 cycle-remove --allow-empty: the argument surface is closed',
    allowUnknown.code === 2 && allowUnknown.json?.reason === 'unknown_argument');
  const allowMissing = cli(['cycle-remove', '--repo', repo6r, '--plan', 'ghost', '--allow-empty'], fixture);
  check('A6.7 cycle-remove --allow-empty: an absent directory is refused',
    allowMissing.code === 2 && allowMissing.json?.reason === 'missing');

  const repo6e = makeRepo6('git6event');
  const execution6e = path.join(repo6e, '.execution');
  fs.mkdirSync(path.join(execution6e, 'eventfail'), { recursive: true });
  fs.mkdirSync(path.join(execution6e, 'loop-log.md'));
  const eventFailed = cli(['cycle-remove', '--repo', repo6e, '--plan', 'eventfail', '--allow-empty'], fixture);
  check('A6.8 cycle-remove --allow-empty: the directory is removed before the event; append failure is event_failed',
    eventFailed.code === 3 && eventFailed.json?.reason === 'event_failed'
      && eventFailed.json?.removed === true
      && eventFailed.json?.event_appended === false
      && !fs.existsSync(path.join(execution6e, 'eventfail'))
      && fs.statSync(path.join(execution6e, 'loop-log.md')).isDirectory(),
    JSON.stringify(eventFailed.json));
  const eventRetry = cli(['cycle-remove', '--repo', repo6e, '--plan', 'eventfail', '--allow-empty'], fixture);
  check('A6.8 cycle-remove --allow-empty: a retry after event_failed does not duplicate (directory is gone)',
    eventRetry.code === 2 && eventRetry.json?.reason === 'missing');

  check('sentinel: data outside the managed zones is intact', sentinelIntact());

} finally {
  try {
    fs.rmSync(fixture, { recursive: true, force: true });
  } catch { /* best effort */ }
}

console.log(`\n${total.passed} passed / ${total.failed} failed`);
process.exit(total.failed === 0 ? 0 : 1);
