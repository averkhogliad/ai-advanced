/**
 * fs-git.mjs — shared primitives of the stage-6 git layer of dev-loop-fs.mjs.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-6.md, sections 2 and 3.
 * The module hosts path comparison, git invocation/parsing and the shared
 * commit-subject/body formatting. Guard decisions and exit-code mapping stay in
 * lib/git-ops.mjs; refusals are raised through the caller's api. Node stdlib +
 * git only.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const WIN = process.platform === 'win32';

/** Path prefix comparison is case-insensitive only on Windows (F6). */
export const PATH_CASE_INSENSITIVE = WIN;

/** Meta prefixes are code constants (stage-6 section 13.1): no config key. */
export const META_ROOTS = Object.freeze(['.execution/', 'dev-loop/', 'openspec/']);

/** Planning-artifact allowlist: `.execution/**` is classification-only. */
export const ARTIFACT_ROOTS = Object.freeze(['dev-loop/', 'openspec/']);

export function comparisonPath(rel, caseInsensitive = PATH_CASE_INSENSITIVE) {
  const value = normalizeRel(rel);
  return caseInsensitive ? value.toLowerCase() : value;
}

export function isMetaPath(rel, caseInsensitive = PATH_CASE_INSENSITIVE) {
  const value = comparisonPath(rel, caseInsensitive);
  return META_ROOTS.some((root) => value === root.slice(0, -1) || value.startsWith(root));
}

export function isArtifactPath(rel, caseInsensitive = PATH_CASE_INSENSITIVE) {
  const value = comparisonPath(rel, caseInsensitive);
  return ARTIFACT_ROOTS.some((root) => value === root.slice(0, -1) || value.startsWith(root));
}

export function isExecutionArtifact(rel, caseInsensitive = PATH_CASE_INSENSITIVE) {
  const value = comparisonPath(rel, caseInsensitive);
  return value === '.execution' || value.startsWith('.execution/');
}

/** Validate and normalize a repository-relative planning-artifact argument. */
export function normalizeArtifact(api, raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    refuseOp(api, 'bad_artifact', 'an artifact path must be a non-empty repository-relative path');
  }
  const posix = normalizeRel(raw.trim());
  if (posix.startsWith('/') || /^[A-Za-z]:/.test(posix)) {
    refuseOp(api, 'bad_artifact', `an artifact path must be repository-relative: ${raw}`);
  }
  const segments = posix.split('/').filter((entry) => entry !== '' && entry !== '.');
  if (segments.includes('..')) {
    refuseOp(api, 'bad_artifact', `an artifact path must not contain "..": ${raw}`);
  }
  const clean = segments.join('/');
  if (clean === '') refuseOp(api, 'bad_artifact', `an artifact path is empty: ${raw}`);
  if (isExecutionArtifact(clean)) {
    refuseOp(api, 'execution_path_forbidden', `.execution/** is never committed by the Loop: ${clean}`);
  }
  if (!isArtifactPath(clean)) {
    refuseOp(api, 'artifact_outside_meta', `artifact is outside the planning-artifact roots (dev-loop/, openspec/): ${clean}`);
  }
  return clean;
}

/** Remove a trailing separator except on a filesystem root. */
function withoutTrailingSeparator(p) {
  return p.length > 1 && p.endsWith(path.sep) && !/^[A-Za-z]:[\\/]$/.test(p) ? p.slice(0, -1) : p;
}

/** Comparison key: resolved, and case-insensitive on Windows. */
export function key(p) {
  const r = path.resolve(p);
  return WIN ? withoutTrailingSeparator(r).toLowerCase() : withoutTrailingSeparator(r);
}

export function isSamePath(a, b) {
  return key(a) === key(b);
}

/** True when `child` is strictly below `parent`. */
export function isStrictInside(parent, child) {
  const pk = key(parent);
  return key(child).startsWith(pk.endsWith(path.sep) ? pk : pk + path.sep);
}

export function isAncestorOrEqual(ancestor, p) {
  return isSamePath(ancestor, p) || isStrictInside(ancestor, p);
}

/** Real path of `p`, resolving the nearest existing ancestor. */
export function realpathPrefix(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      return rest.length === 0 ? real : path.join(real, ...rest.reverse());
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const parent = path.dirname(cur);
      if (isSamePath(parent, cur)) throw err;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** Run git in `repo`; spawn failures are thrown as errors, non-zero exits are data. */
export function spawnGit(repo, args, opts = {}) {
  const res = spawnSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    timeout: opts.timeout === undefined ? undefined : opts.timeout,
  });
  if (res.error) throw res.error;
  return res;
}

/** Split a list into batches of `size`. */
export function chunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Collapse a value into one line for a journal detail. */
export function oneLine(value) {
  return String(value).replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A stage-6 refusal with its `git_op` payload; `api.refuse` throws. */
export function refuseOp(api, reason, detail, subject = 'loop') {
  api.refuse(reason, detail, {
    event: 'GIT_OP',
    subject,
    detail: oneLine(`refused: ${reason}; ${detail}`),
  });
}

/** The last non-empty stdout line as JSON, or null. */
export function parseLastJson(stdout) {
  const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) return null;
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
}

/** Render the closed placeholder set of a commit subject; unknown tokens refuse. */
export function renderTemplate(api, template, values, subject) {
  if (typeof template !== 'string' || template === '') {
    refuseOp(api, 'bad_template', 'the commit subject template is not set in state.yaml', subject);
  }
  let out = template;
  for (const [key, value] of Object.entries(values)) {
    const token = `{{${key}}}`;
    if (!out.includes(token)) continue;
    if (value === null || value === undefined || value === '') {
      if (key === 'title') refuseOp(api, 'no_title', 'the task has no title for the commit subject', subject);
      refuseOp(api, 'no_value', `no value for ${token}`, subject);
    }
    out = out.split(token).join(String(value));
  }
  if (/\{\{[^}]+\}\}/.test(out)) {
    refuseOp(api, 'unknown_placeholder', `unknown placeholder in the commit subject: ${out}`, subject);
  }
  return out;
}

/** Unique non-empty task branches of the state file, comma-separated. */
export function taskBranchList(state) {
  const list = [...new Set((state.tasks || [])
    .map((task) => task.branch)
    .filter((branch) => typeof branch === 'string' && branch !== ''))];
  return list.length > 0 ? list.join(',') : 'none';
}

/** Normative body of an integration commit. */
export function integrationBody(plan, task, iteration, planVersion, verdictRef) {
  return [
    `task: ${task}`,
    `attempt: r${iteration}`,
    `plan: .execution/${plan}/plan.md (v${planVersion === null || planVersion === undefined ? '-' : planVersion})`,
    `verdict: pass (${verdictRef})`,
  ].join('\n');
}

/** Normative body of a planning-artifacts commit. */
export function artifactBody(plan, provider, planningRef) {
  return [
    `cycle: ${plan}`,
    `provider: ${provider === null || provider === undefined ? '-' : provider}`,
    `artifact: ${planningRef === null || planningRef === undefined ? '-' : planningRef}`,
    `details: .execution/${plan}/`,
  ].join('\n');
}

/** Normalize a repository-relative path to the POSIX form git prints. */
export function normalizeRel(value) {
  return String(value).replace(/\\/g, '/');
}

/** True for the cycle runtime directory, the only location tolerated as dirty. */
export function isExecutionPath(value) {
  const rel = normalizeRel(value);
  return rel === '.execution' || rel.startsWith('.execution/');
}

/**
 * Parse `git status --porcelain=v1 -z`. Rename/copy entries carry the original
 * path as the next NUL field; only the destination path is returned.
 */
export function parseStatusZ(text) {
  const parts = String(text).split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry === '') continue;
    if (entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const rel = entry.slice(3);
    out.push({ x, y, path: normalizeRel(rel) });
    if (x === 'R' || x === 'C') i++;
  }
  return out;
}

/** Parse a NUL-separated path list (`--name-only -z`). */
export function parseNameList(text) {
  return String(text).split('\0').filter((entry) => entry !== '').map(normalizeRel);
}

// --- git with the caller's failure contract ------------------------------------

export function git(api, repo, args, opts = {}) {
  try {
    return spawnGit(repo, args, opts);
  } catch (err) {
    throw new api.Failed(opts.reason || 'git_failed', `${err.code || 'error'}: ${err.message}`);
  }
}

export function gitOut(api, repo, args, reason = 'git_failed', opts = {}) {
  const res = git(api, repo, args, opts);
  if (res.status !== 0) {
    throw new api.Failed(reason, oneLine((res.stderr || '').trim() || (res.stdout || '').trim()
      || `git ${args.join(' ')} failed`));
  }
  return res.stdout;
}

export function branchExists(api, repo, branch) {
  const res = git(api, repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (res.status === 0) return true;
  if (res.status === 1) return false;
  throw new api.Failed('git_failed', oneLine(res.stderr) || `cannot resolve refs/heads/${branch}`);
}

export function assertRef(api, repo, branch, subject, reason = 'bad_branch_name') {
  if (typeof branch !== 'string' || branch === '') {
    refuseOp(api, reason, 'a branch name is not set in state.yaml', subject);
  }
  const res = git(api, repo, ['check-ref-format', '--branch', branch]);
  if (res.status !== 0) refuseOp(api, reason, `not a valid branch name: ${branch}`, subject);
}

export function currentBranch(api, repo) {
  return gitOut(api, repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
}

export function headHash(api, repo) {
  return gitOut(api, repo, ['rev-parse', 'HEAD']).trim();
}

export function assertHeadBranch(api, repo, expected, subject, reason = 'wrong_branch') {
  const current = currentBranch(api, repo);
  if (current !== expected) {
    refuseOp(api, reason, `HEAD is ${current}; expected ${expected}`, subject);
  }
}

export function assertMainCheckout(api, repo, subject) {
  const common = gitOut(api, repo, ['rev-parse', '--git-common-dir']).trim();
  const gitDir = gitOut(api, repo, ['rev-parse', '--git-dir']).trim();
  let same = false;
  try {
    same = fs.realpathSync.native(path.resolve(repo, common))
      === fs.realpathSync.native(path.resolve(repo, gitDir));
  } catch (err) {
    throw new api.Failed('git_failed', `${err.code || 'error'}: ${err.message}`);
  }
  if (!same) {
    refuseOp(api, 'not_main_checkout', 'the command acts only in the main checkout, not in a task worktree', subject);
  }
}

export function statusOf(api, repo) {
  return parseStatusZ(gitOut(api, repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all']));
}

export function stagedPaths(api, repo) {
  return parseNameList(gitOut(api, repo, ['diff', '--cached', '--name-only', '-z']));
}

export function unmergedPaths(api, repo) {
  return parseNameList(gitOut(api, repo, ['diff', '--cached', '--name-only', '--diff-filter=U', '-z']));
}

export function assertTreeClean(api, repo, subject, reason = 'tree_not_clean') {
  const entries = statusOf(api, repo);
  const foreign = entries
    .filter((entry) => !isExecutionPath(entry.path))
    .map((entry) => entry.path);
  if (foreign.length > 0) {
    refuseOp(api, reason, `uncommitted changes outside .execution: ${foreign.join(', ')}`, subject);
  }
  return entries.filter((entry) => isExecutionPath(entry.path)).length;
}

export function dirtyOutsideStaging(api, repo, allowedStaged = null) {
  const staged = new Set(stagedPaths(api, repo));
  const dirty = [];
  for (const entry of statusOf(api, repo)) {
    if (isExecutionPath(entry.path)) continue;
    // A staged-only record is foreign unless it belongs to the operation's
    // expected diff (merge/squash changes). Unmerged entries are handled by the
    // ownership guard and by the conflict-state guard.
    const stagedOnly = entry.x !== ' ' && entry.x !== '?' && entry.y === ' ';
    if (stagedOnly) {
      if (!allowedStaged || !allowedStaged.has(entry.path)) dirty.push(entry.path);
      continue;
    }
    const worktreeDirty = entry.x === '?' || entry.y !== ' '
      || entry.x === 'U' || entry.y === 'U';
    if (worktreeDirty && !staged.has(entry.path)) dirty.push(entry.path);
  }
  return dirty;
}

// --- stage-6 command helpers ---------------------------------------------------

export const VERDICT_PASS_RE = /^verdict:\s*pass\s*$/m;

export function verdictOf(api, cycle, taskId, iteration) {
  const rel = `tasks/${taskId}/reviewer-r${iteration}.md`;
  const file = path.join(cycle.dir, 'tasks', taskId, `reviewer-r${iteration}.md`);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') refuseOp(api, 'verdict_missing', `verdict file not found: ${rel}`, taskId);
    throw new api.Failed('fs_error', `${err.code || 'error'}: ${err.message}`);
  }
  if (!VERDICT_PASS_RE.test(text)) {
    refuseOp(api, 'verdict_not_pass', `verdict in ${rel} does not read "verdict: pass"`, taskId);
  }
  return { rel, file };
}

export function diffNameSet(api, repo, from, to, subject = 'loop') {
  try {
    // Three-dot: the expected set is merge-base(from, to) -> to. Two-dot would
    // also include from-only changes (for example a base commit advanced after
    // the working branch was created) and would treat them as owned.
    return new Set(parseNameList(gitOut(api, repo, [
      'diff', '--name-only', '-z', `refs/heads/${from}...refs/heads/${to}`,
    ])));
  } catch (err) {
    if (err instanceof api.Failed) {
      err.extra = {
        ...err.extra,
        git_op: err.extra?.git_op ?? {
          event: 'GIT_OP', subject,
          detail: oneLine(`git diff ${from}...${to} failed: ${err.detail}`),
        },
      };
    }
    throw err;
  }
}

/**
 * A phase may only touch the staging area produced by its own merge/squash.
 * Unmerged entries are not foreign for `finalize --phase abort`/`clear-conflict`
 * (they belong to the started merge); every other staged-only path is a refusal
 * before any mutation, so foreign staged changes are never reset or committed.
 */
export function assertStagingOwned(api, repo, expected, subject, { ignoreUnmerged = false } = {}) {
  const unmerged = ignoreUnmerged ? new Set(unmergedPaths(api, repo)) : new Set();
  const foreign = stagedPaths(api, repo)
    .filter((entry) => !expected.has(entry) && !unmerged.has(entry));
  if (foreign.length > 0) {
    refuseOp(api, 'foreign_staged',
      `staged paths outside the operation diff: ${foreign.join(', ')}`, subject);
  }
}

export function taskCommitLines(api, repo, base, working) {
  const out = gitOut(api, repo,
    ['log', '--format=%h %s', `refs/heads/${base}..refs/heads/${working}`]).trim();
  return out === '' ? [] : out.split(/\r?\n/);
}

export function finalizationBody(api, repo, state, plan) {
  const commits = taskCommitLines(api, repo, state.base_branch, state.working_branch);
  const lines = [
    `cycle: ${plan}`,
    `plan: .execution/${plan}/plan.md (v${state.plan_version === null || state.plan_version === undefined ? '-' : state.plan_version})`,
    'task commits:',
  ];
  if (commits.length === 0) lines.push('  (none)');
  else for (const commit of commits) lines.push(`  ${commit}`);
  lines.push(`gate round: ${state.budget?.gate_rounds_used ?? 0} (${state.budget?.max_gate_rounds ?? 0} max)`);
  lines.push(`details: .execution/${plan}/`);
  return lines.join('\n');
}
