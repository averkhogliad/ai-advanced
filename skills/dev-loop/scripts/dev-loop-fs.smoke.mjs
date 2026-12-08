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

function cli(args, cwd) {
  const res = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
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

  const tempBase = path.join(os.tmpdir(), 'opencode', 'dev-loop');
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

  check('sentinel: data outside the managed zones is intact', sentinelIntact());
} finally {
  try {
    fs.rmSync(fixture, { recursive: true, force: true });
  } catch { /* best effort */ }
}

console.log(`\n${total.passed} passed / ${total.failed} failed`);
process.exit(total.failed === 0 ? 0 : 1);
