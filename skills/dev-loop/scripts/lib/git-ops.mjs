/**
 * git-ops.mjs — stage-6 git sequences of the Dev Loop guard script.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-6.md, sections 2, 3, 12 and the
 * final decisions of section 13. The module owns only the new commands of
 * dev-loop-fs.mjs; the eleven pre-existing commands keep their implementation
 * in dev-loop-fs.mjs. Every state mutation goes through dev-loop-wal.mjs
 * (apply-state / append) by spawn; journals and state.yaml are never written
 * here directly.
 *
 * Node stdlib + git only. One JSON line is produced by the caller; library
 * output is a return value.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ScriptError, KINDS } from './errors.mjs';
import { KIND, parseDoc, readData } from './state-io.mjs';
import {
  isExecutionPath, parseNameList,
  oneLine, refuseOp, parseLastJson, renderTemplate, taskBranchList, integrationBody, artifactBody,
  git, gitOut, branchExists, assertRef, currentBranch, headHash, assertHeadBranch,
  assertMainCheckout, statusOf, stagedPaths, unmergedPaths, assertTreeClean, dirtyOutsideStaging,
  verdictOf, diffNameSet, assertStagingOwned, taskCommitLines, finalizationBody,
  isMetaPath, normalizeArtifact,
} from './fs-git.mjs';

const SCRIPT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WAL = path.join(SCRIPT_DIR, 'dev-loop-wal.mjs');

/** Meta prefixes are code constants (stage-6 section 13.1): no config key. */
export { META_ROOTS } from './fs-git.mjs';

export const NEW_COMMANDS = new Set([
  'branch-create', 'integration-check', 'integration-merge', 'integration-commit',
  'plan-artifacts-commit', 'plan-base-check', 'plan-base-fix', 'finalize',
]);

const PHASES = Object.freeze({
  squash: ['stage', 'reset', 'commit'],
  'merge-no-ff': ['stage', 'abort', 'commit'],
});
const STRATEGIES = Object.freeze(['squash', 'merge-no-ff', 'pr', 'noop']);
const RETURN_TO = Object.freeze(['working', 'base', 'current']);

// --- state ---------------------------------------------------------------------

function readCycle(api, ctx, plan) {
  const dir = api.executionDir(ctx.repo, plan);
  try {
    api.assertNoLinksBelow(ctx.repo, dir);
  } catch (err) {
    if (err instanceof api.Refused) throw err;
    throw new api.Failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
  const file = path.join(dir, 'state.yaml');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') api.refuse('no_state', `state.yaml not found: ${file}`);
    throw new api.Failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
  try {
    return {
      dir,
      file,
      text,
      doc: parseDoc(text, KIND.STATE),
      data: readData(KIND.STATE, text),
    };
  } catch (err) {
    if (err instanceof ScriptError && err.kind === KINDS.MALFORMED) {
      api.refuse('state_malformed', `${err.reason}: ${err.detail}`);
    }
    if (err instanceof ScriptError && err.kind === KINDS.REFUSED) {
      api.refuse(err.reason, err.detail);
    }
    if (err instanceof ScriptError && err.kind === KINDS.FAILURE) {
      throw new api.Failed('fs_error', err.detail);
    }
    throw err;
  }
}

function taskOf(api, state, taskId, subject = taskId) {
  const task = (state.tasks || []).find((entry) => entry.id === taskId);
  if (!task) refuseOp(api, 'task_not_found', `task ${taskId} is not in state.yaml`, subject);
  return task;
}

function iterationOf(api, a, task, subject) {
  const raw = a.iteration === undefined ? task.iteration : a.iteration;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    refuseOp(api, 'bad_iteration', `iteration must be a positive integer: ${String(raw)}`, subject);
  }
  return value;
}

// --- plan base -----------------------------------------------------------------

function planBaseInfo(api, ctx, state) {
  const planBase = state.plan_base;
  if (typeof planBase !== 'string' || planBase === '') {
    refuseOp(api, 'no_plan_base', 'plan_base is null; it is fixed at PLAN_READY');
  }
  const base = state.base_branch;
  if (typeof base !== 'string' || base === '') {
    refuseOp(api, 'bad_branch_name', 'base_branch is not set in state.yaml');
  }
  const planHash = gitOut(api, ctx.repo, ['rev-parse', '--verify', `${planBase}^{commit}`], 'rev_parse_failed').trim();
  const baseHead = gitOut(api, ctx.repo, ['rev-parse', '--verify', `refs/heads/${base}`], 'rev_parse_failed').trim();
  const ancestor = git(api, ctx.repo, ['merge-base', '--is-ancestor', planHash, baseHead]);
  if (ancestor.status === 1) {
    refuseOp(api, 'plan_base_not_ancestor', `plan_base ${planHash} is not an ancestor of ${base} ${baseHead}`);
  }
  if (ancestor.status !== 0) {
    throw new api.Failed('git_failed', oneLine(ancestor.stderr) || 'merge-base --is-ancestor failed');
  }
  const shifted = planHash !== baseHead;
  const paths = shifted
    ? parseNameList(gitOut(api, ctx.repo, ['diff', '--name-only', '-z', `${planHash}..${baseHead}`]))
    : [];
  const commits = shifted
    ? gitOut(api, ctx.repo, ['log', '--format=%h', `${planHash}..${baseHead}`]).trim().split(/\r?\n/).filter(Boolean).length
    : 0;
  const offenders = paths.filter((entry) => !isMetaPath(entry));
  return {
    plan_base: planHash,
    base_head: baseHead,
    shifted,
    commits,
    classification: offenders.length > 0 ? 'substantive' : 'meta',
    paths,
    offenders,
  };
}

// --- WAL spawns ----------------------------------------------------------------

/** Append one loop-log event through dev-loop-wal.mjs (the only journal writer). */
export function appendLoopEvent(repo, plan, event, detail, api) {
  let res;
  try {
    res = spawnSync(process.execPath, [
      WAL, 'append', '--repo', repo, '--plan', plan, '--journal', 'loop-log',
      '--subject', plan, '--event', event, '--detail', detail,
    ], { cwd: repo, encoding: 'utf8' });
  } catch (err) {
    throw new api.Failed('spawn_failed', `dev-loop-wal.mjs could not be spawned: ${err.message}`);
  }
  const json = parseLastJson(res.stdout);
  if (res.status !== 0 || !json || json.ok !== true) {
    const reason = json?.reason || 'wal_failed';
    const text = json?.detail || oneLine(res.stderr) || 'no output';
    throw new api.Failed('wal_failed', `append ${event} failed (exit ${res.status}): ${reason}: ${text}`);
  }
  return json;
}

function walApplyState(repo, plan, event, setPath, setValue, detail, api) {
  const args = [
    WAL, 'apply-state', '--repo', repo, '--plan', plan, '--event', event,
    '--set', `${setPath}=${setValue}`, '--detail', detail,
  ];
  let res;
  try {
    res = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8' });
  } catch (err) {
    throw new api.Failed('spawn_failed', `dev-loop-wal.mjs could not be spawned: ${err.message}`);
  }
  const json = parseLastJson(res.stdout);
  if (res.status === 0 && json?.ok === true) return json;
  if (res.status === 2 && json) refuseOp(api, json.reason, json.detail);
  const reason = json?.reason || 'wal_failed';
  const text = json?.detail || oneLine(res.stderr) || 'no output';
  throw new api.Failed('wal_failed', `apply-state failed (exit ${res.status}): ${reason}: ${text}`);
}

/**
 * `cycle-remove --allow-empty`: remove an empty `<repo>/.execution/<plan-id>`
 * first, then append CYCLE_REMOVED_EMPTY. A removal failure writes no event; an
 * append failure leaves the directory removed and returns `event_failed`
 * (`removed:true`), so a retry reports `missing` and cannot duplicate the event.
 */
export function removeEmptyCycle(a, ctx, dir, api) {
  const entries = fs.readdirSync(dir);
  if (entries.includes('state.yaml')) {
    api.refuse('dir_has_state', `state.yaml is present in ${dir}; use the full cancel/recovery route`);
  }
  if (entries.includes('log.md')) {
    api.refuse('dir_not_empty_logged', `log.md is present (journaled, unfinished cycle): ${dir}; entries: ${entries.join(', ')}; use recovery/cancel instead of an empty cleanup`);
  }
  if (entries.length > 0) {
    api.refuse('unexpected_files', `unexpected entries without state.yaml/log.md: ${entries.join(', ')}`);
  }
  const detail = `plan=${a.plan}; removed=(empty); cause=no_state`;
  if (a.dryRun) {
    return {
      command: 'cycle-remove', dry_run: true,
      would: `remove the empty cycle directory ${dir} and append CYCLE_REMOVED_EMPTY`,
    };
  }
  try {
    fs.rmdirSync(dir);
  } catch (err) {
    throw new api.Failed('removal_failed', `${err.code || 'error'}: ${err.message}`, {
      event: 'CYCLE_REMOVED_EMPTY',
      event_appended: false,
    });
  }
  try {
    appendLoopEvent(ctx.repo, a.plan, 'CYCLE_REMOVED_EMPTY', detail, api);
  } catch (err) {
    if (err instanceof api.Failed) {
      throw new api.Failed('event_failed',
        `the empty cycle directory is removed, but CYCLE_REMOVED_EMPTY could not be appended: ${err.reason}: ${err.detail}`,
        { removed: true, event_appended: false, execution_dir: dir });
    }
    throw err;
  }
  return {
    command: 'cycle-remove', plan: a.plan, execution_dir: dir,
    event: 'CYCLE_REMOVED_EMPTY', detail, event_appended: true,
  };
}

// --- commands ------------------------------------------------------------------

function cmdBranchCreate(a, ctx, api) {
  const cycle = readCycle(api, ctx, a.plan);
  const state = cycle.data;
  assertMainCheckout(api, ctx.repo, 'loop');
  const working = state.working_branch;
  assertRef(api, ctx.repo, working, 'loop');
  const base = state.base_branch;
  assertRef(api, ctx.repo, base, 'loop');
  const known = assertTreeClean(api, ctx.repo, 'loop', 'dirty_checkout');
  const exists = branchExists(api, ctx.repo, working);
  if (a.dryRun) {
    return {
      command: 'branch-create', plan: a.plan, branch: working, created: !exists,
      known_untracked: known, dry_run: true,
      would: exists ? `checkout ${working}` : `checkout -b ${working} ${base}`,
    };
  }
  let created = false;
  if (exists) {
    if (currentBranch(api, ctx.repo) !== working) {
      const checkout = git(api, ctx.repo, ['checkout', working]);
      if (checkout.status !== 0) {
        throw new api.Failed('checkout_failed', oneLine(checkout.stderr || checkout.stdout), {
          git_op: {
            event: 'GIT_OP', subject: 'loop',
            detail: oneLine(`working branch checkout failed: ${working}; ${checkout.stderr || checkout.stdout}`),
          },
        });
      }
    }
  } else {
    const checkout = git(api, ctx.repo, ['checkout', '-b', working, base]);
    if (checkout.status !== 0) {
      throw new api.Failed('checkout_failed', oneLine(checkout.stderr || checkout.stdout), {
        git_op: {
          event: 'GIT_OP', subject: 'loop',
          detail: oneLine(`working branch creation failed: ${working} from ${base}; ${checkout.stderr || checkout.stdout}`),
        },
      });
    }
    created = true;
  }
  const head = headHash(api, ctx.repo);
  const detail = created
    ? `working branch created: ${working} at ${head} (from ${base})`
    : `working branch already exists; checked out (${working} at ${head})`;
  return {
    command: 'branch-create', plan: a.plan, branch: working, created, head,
    known_untracked: known,
    git_op: { event: 'GIT_OP', subject: 'loop', detail },
  };
}

function integrationPreflight(api, ctx, cycle, state, task, iteration) {
  assertMainCheckout(api, ctx.repo, task.id);
  assertHeadBranch(api, ctx.repo, state.working_branch, task.id);
  const staged = stagedPaths(api, ctx.repo);
  if (staged.length > 0) {
    refuseOp(api, 'staging_not_empty', `staging is not empty: ${staged.join(', ')}`, task.id);
  }
  const known = assertTreeClean(api, ctx.repo, task.id);
  const verdict = verdictOf(api, cycle, task.id, iteration);
  return { known, verdict };
}

function cmdIntegrationCheck(a, ctx, api) {
  const cycle = readCycle(api, ctx, a.plan);
  const state = cycle.data;
  const task = taskOf(api, state, a.task);
  const iteration = iterationOf(api, a, task, task.id);
  const { known, verdict } = integrationPreflight(api, ctx, cycle, state, task, iteration);
  return {
    command: 'integration-check', plan: a.plan, task: task.id, iteration,
    verdict_ref: verdict.rel, verdict_file: verdict.file, verdict: 'pass',
    known_untracked: known,
  };
}

function cmdIntegrationMerge(a, ctx, api) {
  const op = a.op === undefined ? 'merge' : a.op;
  if (op !== 'merge' && op !== 'clear-conflict') {
    api.refuse('bad_op', `--op must be merge or clear-conflict; got ${op}`);
  }
  const cycle = readCycle(api, ctx, a.plan);
  const state = cycle.data;
  const task = taskOf(api, state, a.task);
  if (task.status !== 'INTEGRATION') {
    refuseOp(api, 'task_not_in_integration', `task ${task.id} is ${task.status}; expected INTEGRATION`, task.id);
  }

  if (op === 'clear-conflict') {
    assertMainCheckout(api, ctx.repo, task.id);
    assertHeadBranch(api, ctx.repo, state.working_branch, task.id);
    const unmerged = unmergedPaths(api, ctx.repo);
    if (unmerged.length === 0) {
      refuseOp(api, 'no_conflict_state', 'staging has no unmerged entries', task.id);
    }
    const branch = task.branch;
    assertRef(api, ctx.repo, branch, task.id);
    if (!branchExists(api, ctx.repo, branch)) {
      refuseOp(api, 'no_branch', `task branch not found: ${branch}`, task.id);
    }
    const expected = diffNameSet(api, ctx.repo, state.working_branch, branch, task.id);
    assertStagingOwned(api, ctx.repo, expected, task.id, { ignoreUnmerged: true });
    const foreign = dirtyOutsideStaging(api, ctx.repo, expected);
    if (foreign.length > 0) {
      refuseOp(api, 'foreign_dirty', `worktree changes outside the staged set: ${foreign.join(', ')}`, task.id);
    }
    const staged = stagedPaths(api, ctx.repo);
    if (a.dryRun) {
      return {
        command: 'integration-merge', plan: a.plan, task: task.id, op,
        dry_run: true, would: `restore ${staged.length} staged path(s) to HEAD`,
      };
    }
    let restoreError = null;
    for (let i = 0; i < staged.length; i += 50) {
      const restored = git(api, ctx.repo,
        ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...staged.slice(i, i + 50)]);
      if (restored.status !== 0) {
        restoreError = restored;
        break;
      }
    }
    if (restoreError) {
      throw new api.Failed('restore_failed', oneLine(restoreError.stderr || restoreError.stdout), {
        git_op: {
          event: 'GIT_OP', subject: task.id,
          detail: oneLine(`squash conflict staging clear failed: ${restoreError.stderr || restoreError.stdout}`),
        },
      });
    }
    return {
      command: 'integration-merge', plan: a.plan, task: task.id, op,
      paths: staged,
      git_op: {
        event: 'GIT_OP', subject: task.id,
        detail: `squash conflict staging cleared: ${staged.length} path(s)`,
      },
    };
  }

  const iteration = iterationOf(api, a, task, task.id);
  const { verdict } = integrationPreflight(api, ctx, cycle, state, task, iteration);
  const branch = task.branch;
  assertRef(api, ctx.repo, branch, task.id);
  if (!branchExists(api, ctx.repo, branch)) {
    refuseOp(api, 'no_branch', `task branch not found: ${branch}`, task.id);
  }
  if (a.dryRun) {
    return {
      command: 'integration-merge', plan: a.plan, task: task.id, op: 'merge',
      dry_run: true, would: `git merge --squash refs/heads/${branch}`,
      verdict_ref: verdict.rel,
    };
  }
  const res = git(api, ctx.repo, ['merge', '--squash', `refs/heads/${branch}`]);
  if (res.status !== 0) {
    const conflicts = unmergedPaths(api, ctx.repo);
    throw new api.Failed('merge_failed',
      oneLine(conflicts.length > 0 ? `squash-merge conflict: ${conflicts.join(', ')}` : (res.stderr || res.stdout)),
      {
        conflicts,
        git_op: {
          event: 'GIT_OP', subject: task.id,
          detail: oneLine(`squash-merge conflict: ${conflicts.length > 0 ? conflicts.join(', ') : 'unknown'}; verdict_ref=${verdict.rel}`),
        },
      });
  }
  const staged = stagedPaths(api, ctx.repo);
  if (staged.length === 0) {
    refuseOp(api, 'nothing_staged', `the squash-merge staged no changes from ${branch}`, task.id);
  }
  return {
    command: 'integration-merge', plan: a.plan, task: task.id, op: 'merge',
    staged, files: staged.length, verdict_ref: verdict.rel,
    git_op: {
      event: 'GIT_OP', subject: task.id,
      detail: oneLine(`squash-merge staged: ${branch} → ${state.working_branch}; files=${staged.length}; verdict_ref=${verdict.rel}`),
    },
  };
}

function cmdIntegrationCommit(a, ctx, api) {
  const cycle = readCycle(api, ctx, a.plan);
  const state = cycle.data;
  const task = taskOf(api, state, a.task);
  const iteration = iterationOf(api, a, task, task.id);
  if (task.status !== 'INTEGRATED') {
    refuseOp(api, 'task_not_integrated', `task ${task.id} is ${task.status}; expected INTEGRATED`, task.id);
  }
  assertMainCheckout(api, ctx.repo, task.id);
  assertHeadBranch(api, ctx.repo, state.working_branch, task.id);
  const branch = task.branch;
  assertRef(api, ctx.repo, branch, task.id);
  if (!branchExists(api, ctx.repo, branch)) {
    refuseOp(api, 'no_branch', `task branch not found: ${branch}`, task.id);
  }
  const staged = stagedPaths(api, ctx.repo);
  if (staged.length === 0) refuseOp(api, 'staging_empty', 'staging is empty; nothing to commit', task.id);
  if (unmergedPaths(api, ctx.repo).length > 0) {
    refuseOp(api, 'conflict_state', 'staging contains unmerged entries', task.id);
  }
  const expected = diffNameSet(api, ctx.repo, state.working_branch, branch, task.id);
  assertStagingOwned(api, ctx.repo, expected, task.id);
  const foreign = dirtyOutsideStaging(api, ctx.repo, expected);
  if (foreign.length > 0) {
    refuseOp(api, 'tree_not_clean', `worktree changes outside the staged set: ${foreign.join(', ')}`, task.id);
  }
  const verdict = verdictOf(api, cycle, task.id, iteration);
  const subject = renderTemplate(api, state.git_templates.integration_subject, {
    'task-id': task.id,
    'plan-id': a.plan,
    iteration,
    title: task.title,
  }, task.id);
  const body = integrationBody(a.plan, task.id, iteration, state.plan_version, verdict.rel);
  if (a.dryRun) {
    return {
      command: 'integration-commit', plan: a.plan, task: task.id, iteration,
      dry_run: true, would: { subject, body, verdict_ref: verdict.rel, staged: staged.length },
    };
  }
  const commitRes = git(api, ctx.repo, ['commit', '-m', subject, '-m', body]);
  if (commitRes.status !== 0) {
    throw new api.Failed('commit_failed', oneLine(commitRes.stderr || commitRes.stdout), {
      git_op: {
        event: 'GIT_OP', subject: task.id,
        detail: oneLine(`commit failed in ${state.working_branch}; verdict_ref=${verdict.rel}; ${commitRes.stderr || commitRes.stdout}`),
      },
    });
  }
  const commit = headHash(api, ctx.repo);
  const short = commit.slice(0, 7);
  return {
    command: 'integration-commit', plan: a.plan, task: task.id, iteration,
    commit, short, subject, verdict_ref: verdict.rel,
    git_op: {
      event: 'GIT_OP', subject: task.id,
      detail: `commit ${short} in ${state.working_branch}; verdict_ref=${verdict.rel}`,
    },
  };
}

function cmdPlanArtifactsCommit(a, ctx, api) {
  const cycle = readCycle(api, ctx, a.plan);
  const state = cycle.data;
  assertMainCheckout(api, ctx.repo, 'loop');
  assertHeadBranch(api, ctx.repo, state.base_branch, 'loop');
  const stagedBefore = stagedPaths(api, ctx.repo);
  if (stagedBefore.length > 0) {
    refuseOp(api, 'staging_not_empty', `staging is not empty: ${stagedBefore.join(', ')}`);
  }
  const raw = a.artifact || [];
  const artifacts = raw.map((artifact) => normalizeArtifact(api, artifact));
  const declared = new Set(artifacts);
  const foreign = statusOf(api, ctx.repo)
    .filter((entry) => !isExecutionPath(entry.path) && !declared.has(entry.path))
    .map((entry) => entry.path);
  if (foreign.length > 0) {
    refuseOp(api, 'tree_not_clean', `uncommitted changes outside the declared artifacts and .execution: ${foreign.join(', ')}`);
  }
  if (raw.length === 0) {
    if (state.planning_ref === null || state.planning_ref === undefined) {
      return {
        command: 'plan-artifacts-commit', plan: a.plan, committed: false,
        reason: 'no_artifact_ref', staged: [], skipped: [],
        ...(a.dryRun ? { dry_run: true } : {}),
      };
    }
    api.refuse('missing_argument', 'planning_ref is set; pass at least one --artifact path for the provider artifact');
  }
  const skipped = [];
  const add = [];
  for (const rel of artifacts) {
    if (!fs.existsSync(path.join(ctx.repo, rel))) {
      skipped.push({ path: rel, reason: 'absent' });
      continue;
    }
    const ignored = git(api, ctx.repo, ['check-ignore', '-q', '--', rel]);
    if (ignored.status === 0) {
      skipped.push({ path: rel, reason: 'ignored' });
      continue;
    }
    if (ignored.status !== 1) {
      throw new api.Failed('git_failed', oneLine(ignored.stderr) || `git check-ignore failed for ${rel}`, {
        git_op: {
          event: 'GIT_OP', subject: 'loop',
          detail: oneLine(`git check-ignore failed for ${rel}: ${ignored.stderr || ignored.stdout}`),
        },
      });
    }
    add.push(rel);
  }
  if (add.length === 0) {
    return {
      command: 'plan-artifacts-commit', plan: a.plan, committed: false,
      reason: 'no_staged_paths', staged: [], skipped,
      ...(a.dryRun ? { dry_run: true } : {}),
    };
  }
  if (a.dryRun) {
    return {
      command: 'plan-artifacts-commit', plan: a.plan, committed: false,
      dry_run: true, would: { add, skipped },
      staged: add, skipped,
    };
  }
  const added = git(api, ctx.repo, ['add', '--', ...add]);
  if (added.status !== 0) {
    throw new api.Failed('add_failed', oneLine(added.stderr || added.stdout), {
      git_op: {
        event: 'GIT_OP', subject: 'loop',
        detail: oneLine(`planning artifacts add failed on ${state.base_branch}: ${added.stderr || added.stdout}`),
      },
    });
  }
  const staged = stagedPaths(api, ctx.repo);
  if (staged.length === 0) {
    return {
      command: 'plan-artifacts-commit', plan: a.plan, committed: false,
      reason: 'no_staged_paths', staged: [], skipped,
    };
  }
  const subject = `[${a.plan}] planning artifacts`;
  const body = artifactBody(a.plan, state.planning_provider, state.planning_ref);
  const commitRes = git(api, ctx.repo, ['commit', '-m', subject, '-m', body]);
  if (commitRes.status !== 0) {
    throw new api.Failed('commit_failed', oneLine(commitRes.stderr || commitRes.stdout), {
      git_op: {
        event: 'GIT_OP', subject: 'loop',
        detail: oneLine(`planning artifacts commit failed on ${state.base_branch}; ${commitRes.stderr || commitRes.stdout}`),
      },
    });
  }
  const commit = headHash(api, ctx.repo);
  const short = commit.slice(0, 7);
  const skippedText = skipped.length === 0 ? 'none' : skipped.map((entry) => entry.path).join(',');
  return {
    command: 'plan-artifacts-commit', plan: a.plan, committed: true,
    commit, short, subject, staged, skipped,
    git_op: {
      event: 'GIT_OP', subject: 'loop',
      detail: `planning artifacts commit ${short} on ${state.base_branch}; paths=${staged.join(',')}; skipped=${skippedText}`,
    },
  };
}

function cmdPlanBaseCheck(a, ctx, api) {
  const cycle = readCycle(api, ctx, a.plan);
  const info = planBaseInfo(api, ctx, cycle.data);
  return {
    command: 'plan-base-check', plan: a.plan,
    plan_base: info.plan_base, base_head: info.base_head, shifted: info.shifted,
    commits: info.commits, classification: info.classification,
    paths: info.paths, offenders: info.offenders,
  };
}

function cmdPlanBaseFix(a, ctx, api) {
  const cause = a.cause;
  if (cause !== 'meta-shift' && cause !== 'verification-pass') {
    api.refuse('bad_cause', '--cause must be meta-shift or verification-pass');
  }
  const cycle = readCycle(api, ctx, a.plan);
  const info = planBaseInfo(api, ctx, cycle.data);
  if (!info.shifted) {
    refuseOp(api, 'no_shift', `plan_base already equals the base-branch HEAD ${info.base_head}`);
  }
  if (cause === 'meta-shift' && info.classification !== 'meta') {
    refuseOp(api, 'substantive_shift',
      `the shift contains non-meta paths: ${info.offenders.join(', ')}; Planner verification is required`);
  }
  const extra = a.detail === undefined ? '' : `; detail=${oneLine(a.detail)}`;
  const detail = `cause=${cause}; old=${info.plan_base}; new=${info.base_head}; range=${info.plan_base}..${info.base_head}${extra}`;
  if (a.dryRun) {
    return {
      command: 'plan-base-fix', plan: a.plan, cause,
      dry_run: true,
      would: { event: 'PLAN_BASE_SHIFT', set: `plan_base=${info.base_head}`, detail },
    };
  }
  const result = walApplyState(ctx.repo, a.plan, 'PLAN_BASE_SHIFT', 'plan_base', info.base_head, detail, api);
  return {
    command: 'plan-base-fix', plan: a.plan, cause,
    event_id: result.event_id, plan_base: info.base_head,
    classification: info.classification, paths: info.paths, commits: info.commits,
  };
}

function applyReturnTo(api, ctx, state, returnTo) {
  if (returnTo === 'current') return { checked_out: false, target: 'current' };
  const target = returnTo === 'base' ? state.base_branch : state.working_branch;
  const res = git(api, ctx.repo, ['checkout', target]);
  if (res.status !== 0) {
    throw new api.Failed('checkout_failed', oneLine(res.stderr || res.stdout), { checked_out: false, target });
  }
  return { checked_out: true, target };
}

function mergeForFinalization(api, ctx, strategy, working) {
  const args = strategy === 'squash'
    ? ['merge', '--squash', `refs/heads/${working}`]
    : ['merge', '--no-ff', '--no-commit', `refs/heads/${working}`];
  const res = git(api, ctx.repo, args);
  if (res.status !== 0) {
    const conflicts = unmergedPaths(api, ctx.repo);
    throw new api.Failed('merge_failed',
      oneLine(conflicts.length > 0 ? `finalization conflict: ${conflicts.join(', ')}` : (res.stderr || res.stdout)),
      {
        conflicts,
        git_op: {
          event: 'GIT_OP', subject: 'loop',
          detail: oneLine(`finalization conflict (${strategy}): ${conflicts.length > 0 ? conflicts.join(', ') : 'unknown'}`),
        },
      });
  }
  return stagedPaths(api, ctx.repo);
}

function cmdFinalize(a, ctx, api) {
  const strategy = a.strategy;
  if (!STRATEGIES.includes(strategy)) {
    api.refuse('bad_strategy', `--strategy must be one of ${STRATEGIES.join('|')}; got ${String(strategy)}`);
  }
  const returnTo = a.returnTo === undefined ? 'working' : a.returnTo;
  if (!RETURN_TO.includes(returnTo)) {
    api.refuse('bad_return_to', `--return-to must be one of ${RETURN_TO.join('|')}; got ${String(returnTo)}`);
  }
  if (strategy === 'pr' || strategy === 'noop') {
    if (a.phase !== undefined) api.refuse('bad_phase', `${strategy} finalization has no phases`);
  } else {
    const allowed = PHASES[strategy];
    if (a.phase === undefined || !allowed.includes(a.phase)) {
      api.refuse('bad_phase', `${strategy} requires --phase ${allowed.join('|')}; got ${String(a.phase)}`);
    }
  }

  const cycle = readCycle(api, ctx, a.plan);
  const state = cycle.data;
  if (state.integration.strategy !== strategy) {
    refuseOp(api, 'strategy_mismatch',
      `state.yaml fixes integration.strategy=${state.integration.strategy}, not ${strategy}`);
  }
  if (state.status !== 'COMPLETED') {
    refuseOp(api, 'status_not_completed', `cycle status is ${state.status}; finalization requires COMPLETED`);
  }
  const working = state.working_branch;
  const base = state.base_branch;
  assertRef(api, ctx.repo, working, 'loop');
  assertRef(api, ctx.repo, base, 'loop');

  if (strategy === 'noop') {
    return {
      command: 'finalize', plan: a.plan, strategy, noop: true,
      detail: 'working branch not merged (noop)',
    };
  }

  if (strategy === 'pr') {
    const remote = state.integration.remote;
    if (typeof remote !== 'string' || remote === '') {
      refuseOp(api, 'no_remote', 'integration.remote is null; the pr strategy requires a configured remote');
    }
    assertMainCheckout(api, ctx.repo, 'loop');
    assertHeadBranch(api, ctx.repo, working, 'loop');
    const staged = stagedPaths(api, ctx.repo);
    if (staged.length > 0) refuseOp(api, 'staging_not_empty', `staging is not empty: ${staged.join(', ')}`);
    assertTreeClean(api, ctx.repo, 'loop');
    if (a.dryRun) {
      return {
        command: 'finalize', plan: a.plan, strategy, phase: null,
        dry_run: true, would: `git push ${remote} refs/heads/${working}:refs/heads/${working}`,
      };
    }
    const reachable = git(api, ctx.repo, ['ls-remote', remote], { timeout: 30000, reason: 'remote_unreachable' });
    if (reachable.status !== 0) {
      throw new api.Failed('remote_unreachable', oneLine(reachable.stderr) || `remote ${remote} is unreachable`, {
        remote,
        git_op: {
          event: 'GIT_OP', subject: 'loop',
          detail: oneLine(`push ${working} → ${remote} failed: remote unreachable`),
        },
      });
    }
    const push = git(api, ctx.repo,
      ['push', remote, `refs/heads/${working}:refs/heads/${working}`], { timeout: 60000, reason: 'push_failed' });
    if (push.status !== 0) {
      throw new api.Failed('push_failed', oneLine(push.stderr || push.stdout), {
        remote,
        git_op: {
          event: 'GIT_OP', subject: 'loop',
          detail: oneLine(`push ${working} → ${remote} failed (no force): ${push.stderr || push.stdout}`),
        },
      });
    }
    const head = headHash(api, ctx.repo);
    return {
      command: 'finalize', plan: a.plan, strategy, phase: null, next: 'create-pr',
      remote, branch: working, head,
      git_op: {
        event: 'GIT_OP', subject: 'loop',
        detail: `push ${working} → ${remote} (${head}); next: create PR via platform tooling; task_branches=${taskBranchList(state)}`,
      },
    };
  }

  const phase = a.phase;
  if (phase === 'stage') {
    assertMainCheckout(api, ctx.repo, 'loop');
    const current = currentBranch(api, ctx.repo);
    if (current !== working && current !== base) {
      refuseOp(api, 'wrong_branch', `HEAD is ${current}; expected ${working} or ${base}`);
    }
    const staged = stagedPaths(api, ctx.repo);
    if (staged.length > 0) refuseOp(api, 'staging_not_empty', `staging is not empty: ${staged.join(', ')}`);
    assertTreeClean(api, ctx.repo, 'loop');
    const diff = git(api, ctx.repo, ['diff', '--quiet', `refs/heads/${base}...refs/heads/${working}`]);
    if (diff.status === 0) {
      refuseOp(api, 'nothing_staged', `the working branch ${working} has no changes since the merge base with ${base}`);
    }
    if (diff.status !== 1) {
      throw new api.Failed('git_failed', oneLine(diff.stderr) || 'git diff --quiet failed', {
        git_op: {
          event: 'GIT_OP', subject: 'loop',
          detail: oneLine(`finalization stage diff failed: ${diff.stderr || diff.stdout || 'git diff --quiet failed'}`),
        },
      });
    }
    if (a.dryRun) {
      return {
        command: 'finalize', plan: a.plan, strategy, phase,
        dry_run: true, return_to: returnTo,
        would: `checkout ${base} and run ${strategy === 'squash' ? 'git merge --squash' : 'git merge --no-ff --no-commit'} refs/heads/${working}`,
      };
    }
    if (current !== base) {
      const checkout = git(api, ctx.repo, ['checkout', base]);
      if (checkout.status !== 0) {
        throw new api.Failed('checkout_failed', oneLine(checkout.stderr || checkout.stdout), {
          git_op: {
            event: 'GIT_OP', subject: 'loop',
            detail: oneLine(`finalization checkout ${base} failed: ${checkout.stderr || checkout.stdout}`),
          },
        });
      }
    }
    const stagedAfter = mergeForFinalization(api, ctx, strategy, working);
    if (stagedAfter.length === 0) {
      refuseOp(api, 'nothing_staged', `the finalization merge staged no changes from ${working}`);
    }
    return {
      command: 'finalize', plan: a.plan, strategy, phase,
      staged: stagedAfter, files: stagedAfter.length, return_to: returnTo,
      git_op: {
        event: 'GIT_OP', subject: 'loop',
        detail: `finalization staged (${strategy}): ${working} → ${base}; files=${stagedAfter.length}; return-to=${returnTo}`,
      },
    };
  }

  if (phase === 'reset') {
    assertMainCheckout(api, ctx.repo, 'loop');
    const current = currentBranch(api, ctx.repo);
    if (current !== base && current !== working) {
      refuseOp(api, 'wrong_branch', `HEAD is ${current}; expected ${base} or ${working}`);
    }
    const staged = stagedPaths(api, ctx.repo);
    if (staged.length === 0) refuseOp(api, 'staging_empty', 'staging is empty; nothing to reset');
    if (unmergedPaths(api, ctx.repo).length > 0) {
      refuseOp(api, 'conflict_not_reset_route', 'staging contains unmerged entries; escalate instead of reset');
    }
    const expected = diffNameSet(api, ctx.repo, base, working);
    assertStagingOwned(api, ctx.repo, expected, 'loop');
    const foreign = dirtyOutsideStaging(api, ctx.repo, expected);
    if (foreign.length > 0) {
      refuseOp(api, 'tree_not_clean', `worktree changes outside the staged set: ${foreign.join(', ')}`);
    }
    if (a.dryRun) {
      return {
        command: 'finalize', plan: a.plan, strategy, phase,
        dry_run: true, return_to: returnTo,
        would: `restore ${staged.length} staged path(s) to HEAD and return-to ${returnTo}`,
      };
    }
    let restoreError = null;
    for (let i = 0; i < staged.length; i += 50) {
      const restored = git(api, ctx.repo,
        ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...staged.slice(i, i + 50)]);
      if (restored.status !== 0) {
        restoreError = restored;
        break;
      }
    }
    if (restoreError) {
      throw new api.Failed('restore_failed', oneLine(restoreError.stderr || restoreError.stdout), {
        git_op: {
          event: 'GIT_OP', subject: 'loop',
          detail: oneLine(`finalization reset failed: ${restoreError.stderr || restoreError.stdout}`),
        },
      });
    }
    const gitOp = {
      event: 'GIT_OP', subject: 'loop',
      detail: `finalization reset: ${staged.length} path(s) restored; return-to=${returnTo}`,
    };
    let ret;
    try {
      ret = applyReturnTo(api, ctx, state, returnTo);
    } catch (err) {
      if (err instanceof api.Failed) {
        err.extra = { ...err.extra, reset: true, git_op: gitOp };
      }
      throw err;
    }
    return {
      command: 'finalize', plan: a.plan, strategy, phase,
      paths: staged, return_to: returnTo, ...ret, git_op: gitOp,
    };
  }

  if (phase === 'abort') {
    assertMainCheckout(api, ctx.repo, 'loop');
    assertHeadBranch(api, ctx.repo, base, 'loop');
    const mergeHead = git(api, ctx.repo, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
    if (mergeHead.status !== 0) {
      refuseOp(api, 'no_merge_in_progress', 'MERGE_HEAD is absent; there is no merge to abort');
    }
    const expected = diffNameSet(api, ctx.repo, base, working);
    assertStagingOwned(api, ctx.repo, expected, 'loop', { ignoreUnmerged: true });
    const foreign = dirtyOutsideStaging(api, ctx.repo, expected);
    if (foreign.length > 0) {
      refuseOp(api, 'tree_not_clean', `worktree changes outside the staged set: ${foreign.join(', ')}`);
    }
    if (a.dryRun) {
      return {
        command: 'finalize', plan: a.plan, strategy, phase,
        dry_run: true, return_to: returnTo,
        would: `git merge --abort and return-to ${returnTo}`,
      };
    }
    const aborted = git(api, ctx.repo, ['merge', '--abort']);
    if (aborted.status !== 0) {
      throw new api.Failed('merge_abort_failed', oneLine(aborted.stderr || aborted.stdout), {
        git_op: {
          event: 'GIT_OP', subject: 'loop',
          detail: oneLine(`finalization merge abort failed on ${base}: ${aborted.stderr || aborted.stdout}`),
        },
      });
    }
    const head = headHash(api, ctx.repo);
    const gitOp = {
      event: 'GIT_OP', subject: 'loop',
      detail: `finalization merge aborted; ${base} at ${head}; return-to=${returnTo}`,
    };
    let ret;
    try {
      ret = applyReturnTo(api, ctx, state, returnTo);
    } catch (err) {
      if (err instanceof api.Failed) {
        err.extra = { ...err.extra, aborted: true, commit: head, git_op: gitOp };
      }
      throw err;
    }
    return {
      command: 'finalize', plan: a.plan, strategy, phase,
      head, return_to: returnTo, ...ret, git_op: gitOp,
    };
  }

  // phase === 'commit'
  assertMainCheckout(api, ctx.repo, 'loop');
  assertHeadBranch(api, ctx.repo, base, 'loop');
  const staged = stagedPaths(api, ctx.repo);
  if (staged.length === 0) refuseOp(api, 'staging_empty', 'staging is empty; nothing to commit');
  if (unmergedPaths(api, ctx.repo).length > 0) {
    refuseOp(api, 'conflict_state', 'staging contains unmerged entries; escalate instead of commit');
  }
  const expected = diffNameSet(api, ctx.repo, base, working);
  assertStagingOwned(api, ctx.repo, expected, 'loop');
  const foreign = dirtyOutsideStaging(api, ctx.repo, expected);
  if (foreign.length > 0) {
    refuseOp(api, 'tree_not_clean', `worktree changes outside the staged set: ${foreign.join(', ')}`);
  }
  const subject = renderTemplate(api, state.git_templates.finalization_subject, {
    'plan-id': a.plan,
  }, 'loop');
  const body = finalizationBody(api, ctx.repo, state, a.plan);
  const taskCommits = taskCommitLines(api, ctx.repo, base, working).length;
  if (a.dryRun) {
    return {
      command: 'finalize', plan: a.plan, strategy, phase,
      dry_run: true, return_to: returnTo,
      would: { subject, body, staged: staged.length },
    };
  }
  const commitRes = git(api, ctx.repo, ['commit', '-m', subject, '-m', body]);
  if (commitRes.status !== 0) {
    throw new api.Failed('commit_failed', oneLine(commitRes.stderr || commitRes.stdout), {
      git_op: {
        event: 'GIT_OP', subject: 'loop',
        detail: oneLine(`finalization commit failed on ${base} (${strategy}); ${commitRes.stderr || commitRes.stdout}`),
      },
    });
  }
  const commit = headHash(api, ctx.repo);
  const short = commit.slice(0, 7);
  const branchList = taskBranchList(state);
  const gitOp = {
    event: 'GIT_OP', subject: 'loop',
    detail: `finalization commit ${short} on ${base} (${strategy}); task commits=${taskCommits}; return-to=${returnTo}; task_branches=${branchList}`,
  };
  let ret;
  try {
    ret = applyReturnTo(api, ctx, state, returnTo);
  } catch (err) {
    if (err instanceof api.Failed) {
      err.extra = {
        ...err.extra, committed: true, checked_out: false, commit, short, subject, git_op: gitOp,
      };
    }
    throw err;
  }
  return {
    command: 'finalize', plan: a.plan, strategy, phase,
    commit, short, subject, return_to: returnTo, ...ret,
    task_branches: branchList, git_op: gitOp,
  };
}

// --- dispatch ------------------------------------------------------------------

export function runNewCommand(command, a, ctx, api) {
  switch (command) {
    case 'branch-create': return cmdBranchCreate(a, ctx, api);
    case 'integration-check': return cmdIntegrationCheck(a, ctx, api);
    case 'integration-merge': return cmdIntegrationMerge(a, ctx, api);
    case 'integration-commit': return cmdIntegrationCommit(a, ctx, api);
    case 'plan-artifacts-commit': return cmdPlanArtifactsCommit(a, ctx, api);
    case 'plan-base-check': return cmdPlanBaseCheck(a, ctx, api);
    case 'plan-base-fix': return cmdPlanBaseFix(a, ctx, api);
    case 'finalize': return cmdFinalize(a, ctx, api);
    default: return api.refuse('unknown_command', `no stage-6 implementation for ${command}`);
  }
}
