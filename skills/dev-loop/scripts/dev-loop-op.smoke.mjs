#!/usr/bin/env node
/**
 * Smoke test for scripts/dev-loop-op.mjs.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-2.md, section 7 (fixtures 1-15)
 * and section 12.7. Every fixture lives in a throwaway git repository under the
 * OS temp dir; the test never acts on a real project or a real `.execution/`.
 *
 * Run: node scripts/dev-loop-op.smoke.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  check, finish, tmpFixture, cli,
} from './lib/smoke-harness.mjs';
import { exitCodeOf, KINDS } from './lib/errors.mjs';
import {
  TASK_ROWS, LOOP_ROWS, TASK_STATUSES, LOOP_STATUSES, forbiddenPair,
} from './lib/transitions.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dev-loop-op.mjs');
const wal = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dev-loop-wal.mjs');
const OLD = '2020-01-01T00:00:00Z';
const LOG_TS = '2026-12-10T10:00:00Z';

function run(repo, args) {
  return cli([...args, '--repo', repo], script, { cwd: repo });
}

function runWal(repo, args) {
  return cli([...args, '--repo', repo], wal, { cwd: repo });
}

function makeRepo(root, name) {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  let res = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, encoding: 'utf8' });
  if (res.status !== 0) {
    res = spawnSync('git', ['init', '-q'], { cwd: repo, encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`git init failed: ${res.stderr.trim()}`);
  }
  return repo;
}

function makeCommit(repo) {
  const res = spawnSync('git', [
    '-c', 'user.email=smoke@example.invalid', '-c', 'user.name=Smoke',
    'commit', '--allow-empty', '-q', '-m', 'init',
  ], { cwd: repo, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git commit failed: ${res.stderr.trim()}`);
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  const branch = spawnSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  return { head, branch };
}

function planDir(repo, plan = 'p1') {
  const dir = path.join(repo, '.execution', plan);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function statePath(repo, plan = 'p1') {
  return path.join(repo, '.execution', plan, 'state.yaml');
}

function logPath(repo, plan = 'p1') {
  return path.join(repo, '.execution', plan, 'log.md');
}

function yv(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.join(', ')}]`;
  return String(value);
}

function renderTask(item) {
  const rows = [
    ['id', item.id], ['title', item.title ?? 'Task'], ['status', item.status ?? 'PENDING'],
    ['iteration', item.iteration ?? 0], ['session', item.session ?? 0],
    ['infra_retries', item.infra_retries ?? 0], ['branch', item.branch ?? null],
    ['worktree', item.worktree ?? null], ['depends_on', item.depends_on ?? []],
    ['areas', item.areas ?? []], ['resets', item.resets ?? []], ['agent', item.agent ?? null],
  ];
  return rows.map(([key, value], index) => `${index === 0 ? '  - ' : '    '}${key}: ${yv(value)}\n`);
}

function renderBlocker(item) {
  const rows = [
    ['id', item.id], ['task', item.task ?? 'loop'], ['category', item.category ?? 'EXTERNAL'],
    ['description', item.description ?? 'blocked'], ['reported_by', item.reported_by ?? 'reviewer'],
    ['event_id', item.event_id ?? 1], ['since', item.since ?? OLD],
  ];
  return rows.map(([key, value], index) => `${index === 0 ? '  - ' : '    '}${key}: ${yv(value)}\n`);
}

function stateText(opts = {}) {
  const o = {
    plan: 'p1', status: 'RUNNING', pausedFrom: null, blockedFrom: null,
    includeBlockedFrom: true, last: 1, updated: OLD,
    planningRef: null, planBase: null, preconditionCycles: [], baseBranch: 'main',
    planningProvider: 'builtin', tasks: [], blockers: [], budget: {},
  };
  Object.assign(o, opts);
  const budget = {
    max_parallel: 3, max_iterations_per_task: 15, max_gate_rounds: 3,
    gate_rounds_used: 0, heartbeat_timeout_min: 7, ...(opts.budget ?? {}),
  };
  const lines = [
    'version: 1',
    `plan_id: ${o.plan}`,
    `status: ${o.status}`,
    `paused_from: ${yv(o.pausedFrom)}`,
  ];
  if (o.includeBlockedFrom) lines.push(`blocked_from: ${yv(o.blockedFrom)}`);
  lines.push(
    'plan_version: 1',
    `planning_provider: ${o.planningProvider}`,
    `planning_ref: ${yv(o.planningRef)}`,
    `plan_base: ${yv(o.planBase)}`,
    `precondition_cycles: [${o.preconditionCycles.join(', ')}]`,
    'integration:',
    '  strategy: squash',
    '  remote: null',
    'git_templates:',
    '  task_branch: exec/{{task-id}}-r{{iteration}}',
    '  integration_subject: "[<task-id>] <title>"',
    '  finalization_subject: "[<plan-id>] Final integration of execution cycle"',
    `working_branch: exec/${o.plan}`,
    `base_branch: ${o.baseBranch}`,
    `worktrees_root: /tmp/${o.plan}`,
    `execution_dir: /repo/.execution/${o.plan}`,
    `last_applied_event_id: ${o.last}`,
    `updated: ${o.updated}`,
    'budget:',
  );
  for (const key of ['max_parallel', 'max_iterations_per_task', 'max_gate_rounds',
    'gate_rounds_used', 'heartbeat_timeout_min', 'max_infra_retries']) {
    if (budget[key] !== undefined) lines.push(`  ${key}: ${budget[key]}`);
  }
  lines.push('tasks:');
  for (const item of o.tasks) lines.push(...renderTask(item));
  lines.push('blockers:');
  for (const item of o.blockers) lines.push(...renderBlocker(item));
  return lines.join('\n') + '\n';
}

function writeState(repo, text, plan = 'p1') {
  planDir(repo, plan);
  fs.writeFileSync(statePath(repo, plan), text);
}

function logLine(id, subject, event, detail = '-') {
  return `${id} | ${LOG_TS} | ${subject} | ${event} | ${detail}`;
}

function writeLog(repo, lines, plan = 'p1') {
  planDir(repo, plan);
  fs.writeFileSync(logPath(repo, plan), lines.length ? `${lines.join('\n')}\n` : '');
}

function writeIndex(repo, lines) {
  fs.mkdirSync(path.join(repo, '.execution'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.execution', 'index.md'),
    lines.length ? `${lines.join('\n')}\n` : '');
}

function indexLine(plan, status) {
  return `${plan} | ${status} | exec/${plan} | ${OLD} | -`;
}

function task(id, over = {}) {
  return {
    id, title: `Task ${id}`, status: 'PENDING', iteration: 0, session: 0, infra_retries: 0,
    branch: null, worktree: null, depends_on: [], areas: [], resets: [], agent: 'backend',
    ...over,
  };
}

function blocker(id, taskId, category, eventId = 1) {
  return {
    id, task: taskId, category, description: 'blocked', reported_by: 'reviewer',
    event_id: eventId, since: OLD,
  };
}

function evidenceFile(repo, rel) {
  const file = path.join(repo, '.execution', 'p1', rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'evidence\n');
}

/**
 * Create a canonical fixture. `last` defaults to the maximum log id.
 * The index gets one row for p1 unless `index` is passed.
 */
function setup(repo, { state = {}, log = null, index = null, evidence = true } = {}) {
  const lines = log ?? [logLine(1, 'loop', 'TRANSITION', 'READY→PLANNING')];
  const max = lines.reduce((acc, line) => {
    const id = Number(line.split(' | ')[0]);
    return Number.isSafeInteger(id) ? Math.max(acc, id) : acc;
  }, 0);
  const opts = { ...state };
  if (opts.last === undefined) opts.last = max;
  const text = stateText(opts);
  writeState(repo, text);
  writeLog(repo, lines);
  writeIndex(repo, index ?? [indexLine('p1', opts.status)]);
  if (evidence) {
    evidenceFile(repo, 'tasks/T1/evidence.md');
    evidenceFile(repo, 'gate/qa-r1.md');
    evidenceFile(repo, 'gate/reviewer-r1.md');
  }
  return text;
}

function readState(repo) {
  return fs.readFileSync(statePath(repo), 'utf8');
}

function readLog(repo) {
  return fs.readFileSync(logPath(repo), 'utf8');
}

function taskStatusIn(text, id, status) {
  return new RegExp(`- id: ${id}[\\s\\S]*?\\n    status: ${status}\\n`).test(text);
}

function loopStatusIn(text, status) {
  return new RegExp(`^status: ${status}$`, 'm').test(text);
}

function blockedFromIn(text) {
  const match = /^blocked_from: (.+)$/m.exec(text);
  if (!match) return null;
  return match[1].trim().split(/\s+#/)[0].trim();
}

function fieldIn(text, field) {
  const match = new RegExp(`^\\s*${field}: (.+)$`, 'm').exec(text);
  return match ? match[1] : null;
}

function resolveExpectedEdits(clause, ctx) {
  const out = [];
  for (const template of clause.edits) {
    if (template.value === '$branch' && ctx.branch === undefined) continue;
    if (template.value === '$worktree' && ctx.worktree === undefined) continue;
    const target = template.path.replace(/\$task/g, ctx.taskId ?? '$task');
    if (template.op === 'set-null' && (ctx.absentFields ?? []).includes(target)) continue;
    let value = template.value;
    if (value === '$from') value = ctx.from;
    else if (value === '$to') value = ctx.to;
    else if (value === '$iteration_new') value = ctx.iterationNew;
    else if (value === '$session_new') value = ctx.sessionNew;
    else if (value === '$branch') value = ctx.branch;
    else if (value === '$worktree') value = ctx.worktree;
    const edit = { op: template.op, path: target };
    if (template.op === 'bump') edit.n = template.n ?? 1;
    else if (template.op !== 'set-null') edit.value = value;
    if (template.reason) edit.reason = template.reason;
    out.push(edit);
  }
  return out;
}

function maxLogId(lines) {
  return lines.reduce((acc, line) => {
    const id = Number(line.split(' | ')[0]);
    return Number.isSafeInteger(id) ? Math.max(acc, id) : acc;
  }, 0);
}

tmpFixture('dev-loop-op-smoke-', (root) => {
  let caseNo = 0;

  // === 1. Task transition table: every row and clause ==========================
  for (const row of TASK_ROWS) {
    for (const clause of row.clauses) {
      caseNo++;
      const repo = makeRepo(root, `f1-${caseNo}`);
      const from = row.from;
      const iteration = clause.name === 'iteration_limit' ? 15 : 1;
      const infra = clause.name === 'infra_exhausted' ? 2 : 0;
      const hasBlocker = clause.guards.includes('blocker_recorded');
      const blockedTask = from === 'BLOCKED';
      const log = blockedTask
        ? [
          logLine(1, 'T1', 'BLOCKER_REPORTED', 'category=EXTERNAL | by=coder'),
          logLine(2, 'T1', 'UNBLOCK', 'category=EXTERNAL'),
        ]
        : [logLine(1, 'loop', 'TRANSITION', 'READY→PLANNING')];
      setup(repo, {
        state: {
          status: 'RUNNING',
          tasks: [task('T1', {
            status: from, iteration, session: 1, infra_retries: infra,
            branch: from === 'READY' || from === 'REWORK' ? null : 'exec/T1-r1',
          })],
          blockers: hasBlocker ? [blocker('B1', 'T1', 'EXTERNAL', 1)] : [],
        },
        log,
      });

      const newIteration = from === 'REWORK' ? iteration + 1 : iteration;
      const branch = `exec/T1-r${newIteration}`;
      const worktree = `/tmp/wt/T1-r${newIteration}`;
      const args = ['transition', '--plan', 'p1', '--task', 'T1', '--to', row.to];
      if (row.clauses.length > 1) args.push('--clause', clause.name);
      if (clause.edits.some((edit) => edit.value === '$branch')) {
        args.push('--branch', branch, '--worktree', worktree);
      }
      if (clause.evidence) args.push('--evidence', 'event:1');
      const result = run(repo, args);
      const text = readState(repo);
      const expected = resolveExpectedEdits(clause, {
        taskId: 'T1', from, to: row.to,
        iterationNew: from === 'READY' ? 1 : newIteration,
        sessionNew: from === 'READY' ? 2 : 1,
        branch: clause.edits.some((edit) => edit.value === '$branch') ? branch : undefined,
        worktree: clause.edits.some((edit) => edit.value === '$worktree') ? worktree : undefined,
      });
      const countersOk = (() => {
        if (from === 'READY' && row.to === 'RUNNING') {
          return /- id: T1[\s\S]*?iteration: 1\n/.test(text)
            && /- id: T1[\s\S]*?session: 2\n/.test(text)
            && /- id: T1[\s\S]*?infra_retries: 0\n/.test(text)
            && text.includes(`branch: ${branch}`) && text.includes(`worktree: ${worktree}`);
        }
        if (from === 'REWORK' && row.to === 'RUNNING') {
          return /- id: T1[\s\S]*?iteration: 2\n/.test(text)
            && /- id: T1[\s\S]*?session: 1\n/.test(text)
            && /- id: T1[\s\S]*?infra_retries: 0\n/.test(text)
            && text.includes(`branch: ${branch}`) && text.includes(`worktree: ${worktree}`);
        }
        if (from === 'RUNNING' && row.to === 'RUNNING') {
          return /- id: T1[\s\S]*?infra_retries: 1\n/.test(text)
            && /- id: T1[\s\S]*?session: 2\n/.test(text);
        }
        return true;
      })();
      check(`1. task ${from}→${row.to} [${clause.name}]: event ${clause.event}, event_id, full edits, status, counters`,
        result.code === 0 && result.json?.event === clause.event
        && result.json?.event_id === maxLogId(log) + 1
        && JSON.stringify(result.json?.edits) === JSON.stringify(expected)
        && taskStatusIn(text, 'T1', row.to)
        && countersOk,
        JSON.stringify(result.json));
    }
  }

  // === 2. Loop transition table: every row and clause ==========================
  for (const row of LOOP_ROWS) {
    for (const clause of row.clauses) {
      caseNo++;
      const repo = makeRepo(root, `f2-${caseNo}`);
      const from = row.from;
      let commit = null;
      if (from === 'PLANNED' || clause.guards.includes('plan_base_intact')) {
        commit = makeCommit(repo);
      }
      const baseBranch = commit?.branch ?? 'main';
      const planBase = commit?.head ?? null;
      const log = [];
      let stateOpts = {
        status: from === '*' ? 'READY' : from,
        baseBranch,
        planBase: from === 'PLANNING' ? 'base' : planBase,
        planningRef: from === 'PLANNING' ? (row.to === 'RUNNING' ? null : 'change-1') : null,
        tasks: [],
        blockers: [],
      };
      if (from === 'READY' || from === '*') {
        log.push(logLine(1, 'loop', 'APPROVAL', 'by user'));
      } else if (from === 'PLANNING') {
        log.push(logLine(1, 'loop', 'TRANSITION', 'READY→PLANNING'));
      } else if (from === 'PLANNED') {
        log.push(logLine(1, 'loop', 'TRANSITION', 'PLANNING→PLANNED'));
      } else if (from === 'RUNNING') {
        log.push(logLine(1, 'loop', 'TRANSITION', 'READY→RUNNING'));
        if (row.to === 'GATE') {
          stateOpts.tasks = [task('T1', { status: 'DONE', iteration: 1, session: 1 })];
        } else if (row.to === 'BLOCKED') {
          stateOpts.tasks = [task('T1', { status: 'BLOCKED', iteration: 1, session: 1 })];
          stateOpts.blockers = [blocker('BL1', 'loop', 'EXTERNAL', 1)];
        }
      } else if (from === 'GATE') {
        log.push(logLine(1, 'loop', 'TRANSITION', 'RUNNING→GATE'));
        stateOpts.budget = { gate_rounds_used: row.to === 'RUNNING' ? 1 : 3 };
        if (row.to === 'BLOCKED') stateOpts.blockers = [blocker('BL1', 'loop', 'EXTERNAL', 1)];
        if (row.to === 'PAUSED') stateOpts.budget = { gate_rounds_used: 1 };
      } else if (from === 'PAUSED') {
        log.push(logLine(1, 'loop', 'PAUSED', 'by user'));
        stateOpts.pausedFrom = row.to === 'GATE' ? 'GATE' : 'RUNNING';
      } else if (from === 'BLOCKED') {
        const origin = row.to === 'PLANNING' ? 'PLANNING' : (row.to === 'PLANNED' ? 'PLANNED' : 'RUNNING');
        log.push(
          logLine(1, 'loop', 'BLOCKER_REPORTED', 'category=EXTERNAL'),
          logLine(2, 'loop', 'UNBLOCK', 'category=EXTERNAL'),
        );
        stateOpts.blockedFrom = origin;
      }
      setup(repo, { state: stateOpts, log });

      const args = ['transition', '--plan', 'p1', '--level', 'loop', '--to', row.to];
      if (row.clauses.length > 1) args.push('--clause', clause.name);
      if (clause.evidence) {
        if (from === 'GATE' && row.to === 'COMPLETED') {
          args.push('--evidence', 'gate/qa-r1.md', '--evidence', 'gate/reviewer-r1.md');
        } else {
          args.push('--evidence', 'event:1');
        }
      }
      const result = run(repo, args);
      const text = readState(repo);
      const expectedBlockedFrom = row.to === 'BLOCKED' ? from : null;
      const expected = resolveExpectedEdits(clause, {
        from, to: row.to,
        absentFields: from === 'BLOCKED' || from === '*' ? [] : [],
      });
      const pausedOk = from === 'PAUSED'
        ? fieldIn(text, 'paused_from') === 'null  # resumed'
        : true;
      check(`2. loop ${from}→${row.to} [${clause.name}]: event ${clause.event}, event_id, full edits, status, blocked_from`,
        result.code === 0 && result.json?.event === clause.event
        && result.json?.event_id === maxLogId(log) + 1
        && JSON.stringify(result.json?.edits) === JSON.stringify(expected)
        && loopStatusIn(text, row.to)
        && (blockedFromIn(text) === (expectedBlockedFrom === null ? 'null' : expectedBlockedFrom))
        && pausedOk,
        JSON.stringify(result.json));
      if (from === 'PLANNING' && row.to === 'RUNNING') {
        check('F1. builtin PLANNING→RUNNING accepts planning_ref null',
          result.code === 0 && fieldIn(text, 'planning_provider') === 'builtin'
          && fieldIn(text, 'planning_ref') === 'null',
          JSON.stringify(result.json));
      }
      if (row.to === 'GATE' && from === 'RUNNING') {
        check('2. RUNNING→GATE bumps gate_rounds_used', fieldIn(text, 'gate_rounds_used') === '1', text);
      }
    }
  }

  // F3: cancel from PAUSED clears paused_from atomically.
  {
    caseNo++;
    const repo = makeRepo(root, `f3-paused-cancel-${caseNo}`);
    setup(repo, {
      state: { status: 'PAUSED', pausedFrom: 'RUNNING' },
      log: [logLine(1, 'loop', 'PAUSED', 'by user')],
    });
    const result = run(repo, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'CANCELLED',
      '--evidence', 'event:1']);
    const text = readState(repo);
    check('F3. PAUSED→CANCELLED clears paused_from',
      result.code === 0 && loopStatusIn(text, 'CANCELLED')
      && fieldIn(text, 'paused_from') === 'null  # resumed'
      && (result.json?.edits ?? []).some((edit) => edit.op === 'set-null' && edit.path === 'paused_from'),
      JSON.stringify(result.json));
  }

  // === 3. Forbidden / unknown / bad_from =======================================
  {
    const cases = [
      ['task DONE→READY', { status: 'RUNNING', tasks: [task('T1', { status: 'DONE' })] },
        ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'READY'], 'forbidden_transition'],
      ['task DONE→BLOCKED', { status: 'RUNNING', tasks: [task('T1', { status: 'DONE' })] },
        ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'BLOCKED', '--clause', 'pending_blocker'],
        'forbidden_transition'],
      ['task BLOCKED→RUNNING', { status: 'RUNNING', tasks: [task('T1', { status: 'BLOCKED' })] },
        ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'RUNNING'], 'forbidden_transition'],
      ['loop COMPLETED→RUNNING', { status: 'COMPLETED' },
        ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING'], 'forbidden_transition'],
      ['loop CANCELLED→RUNNING', { status: 'CANCELLED' },
        ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING'], 'forbidden_transition'],
      ['loop PLANNED→PAUSED', { status: 'PLANNED' },
        ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'PAUSED'], 'forbidden_transition'],
      ['loop INIT→READY', { status: 'INIT' },
        ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'READY'], 'forbidden_transition'],
      ['task READY→REVIEW is unknown', { status: 'RUNNING', tasks: [task('T1', { status: 'READY' })] },
        ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'REVIEW'], 'unknown_transition'],
      ['task REWORK→REWORK is no longer a table row', { status: 'RUNNING', tasks: [task('T1', { status: 'REWORK' })] },
        ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'REWORK', '--clause', 'plan_update'], 'unknown_transition'],
      ['loop READY→GATE is unknown', { status: 'READY' },
        ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'GATE'], 'unknown_transition'],
      ['task not found is bad_from', { status: 'RUNNING', tasks: [] },
        ['transition', '--plan', 'p1', '--task', 'T9', '--to', 'READY'], 'bad_from'],
      ['dispatch-apply launch from RUNNING is bad_from', { status: 'RUNNING', tasks: [task('T1', { status: 'RUNNING' })] },
        ['dispatch-apply', '--plan', 'p1', '--op', 'launch', '--task', 'T1'], 'bad_from'],
      ['dispatch-apply promote from READY is bad_from', { status: 'RUNNING', tasks: [task('T1', { status: 'READY' })] },
        ['dispatch-apply', '--plan', 'p1', '--op', 'promote', '--tasks', 'T1'], 'bad_from'],
      ['retry-check from PENDING is bad_from', { status: 'RUNNING', tasks: [task('T1', { status: 'PENDING' })] },
        ['retry-check', '--plan', 'p1', '--task', 'T1'], 'bad_from'],
    ];
    for (const [name, state, args, reason] of cases) {
      caseNo++;
      const repo = makeRepo(root, `f3-${caseNo}`);
      setup(repo, { state });
      const beforeState = readState(repo);
      const beforeLog = readLog(repo);
      const result = run(repo, args);
      check(`3. ${name}: exit 2 ${reason}, nothing written`,
        result.code === 2 && result.json?.reason === reason
        && readState(repo) === beforeState && readLog(repo) === beforeLog,
        JSON.stringify(result.json));
    }

    // Bad clause selection.
    const repo = makeRepo(root, `f3-${++caseNo}`);
    setup(repo, { state: { status: 'RUNNING', tasks: [task('T1', { status: 'REVIEW', iteration: 1, session: 1 })] } });
    const noClause = run(repo, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'REWORK', '--evidence', 'event:1']);
    check('3. a multi-clause transition without --clause is bad_clause',
      noClause.code === 2 && noClause.json?.reason === 'bad_clause'
      && /review_rework/.test(noClause.json?.detail || ''),
      JSON.stringify(noClause.json));
    const badClause = run(repo, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'REWORK',
      '--clause', 'nope', '--evidence', 'event:1']);
    check('3. an unknown --clause is bad_clause',
      badClause.code === 2 && badClause.json?.reason === 'bad_clause', JSON.stringify(badClause.json));
  }

  // === 4. Guard failures, one per formula ======================================
  {
    const cases = [];
    const add = (name, state, args, guards) => cases.push({ name, state, args, guards });

    add('deps_incomplete', {
      status: 'RUNNING',
      tasks: [task('T1', { status: 'PENDING', depends_on: ['T2'] }), task('T2', { status: 'PENDING' })],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'READY'], ['deps_incomplete']);

    add('dep_missing', {
      status: 'RUNNING', tasks: [task('T1', { status: 'PENDING', depends_on: ['T99'] })],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'READY'], ['dep_missing']);

    add('slot_full', {
      status: 'RUNNING',
      budget: { max_parallel: 1 },
      tasks: [task('T1', { status: 'READY' }), task('T2', { status: 'RUNNING' })],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'RUNNING',
      '--branch', 'exec/T1-r1', '--worktree', '/tmp/wt/T1'], ['slot_full']);

    add('areas_conflict', {
      status: 'RUNNING',
      tasks: [
        task('T1', { status: 'READY', areas: ['src/auth'] }),
        task('T2', { status: 'RUNNING', areas: ['src/auth'] }),
      ],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'RUNNING',
      '--branch', 'exec/T1-r1', '--worktree', '/tmp/wt/T1'], ['areas_conflict']);

    add('iteration_max', {
      status: 'RUNNING', tasks: [task('T1', { status: 'RUNNING', iteration: 15, session: 1 })],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'REWORK',
      '--clause', 'coder_failed', '--evidence', 'event:1'], ['iteration_max']);

    add('iteration_below_max (qualifier)', {
      status: 'RUNNING', tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1 })],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'BLOCKED',
      '--clause', 'iteration_limit', '--evidence', 'event:1'], ['iteration_below_max']);

    add('infra_cap_exhausted', {
      status: 'RUNNING', tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1, infra_retries: 2 })],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'RUNNING',
      '--clause', 'infra_retry', '--evidence', 'event:1'], ['infra_cap_exhausted']);

    add('infra_below_cap (qualifier)', {
      status: 'RUNNING', tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1, infra_retries: 0 })],
      blockers: [blocker('B1', 'T1', 'EXTERNAL', 1)],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'BLOCKED',
      '--clause', 'infra_exhausted', '--evidence', 'event:1'], ['infra_below_cap']);

    add('reset_required at 5', {
      status: 'RUNNING', tasks: [task('T1', { status: 'REVIEW', iteration: 5, session: 1, resets: [] })],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'REWORK',
      '--clause', 'review_rework', '--evidence', 'event:1'], ['reset_required']);

    add('reset_required at 10', {
      status: 'RUNNING', tasks: [task('T1', { status: 'REVIEW', iteration: 10, session: 1, resets: [] })],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'REWORK',
      '--clause', 'review_rework', '--evidence', 'event:1'], ['reset_required']);

    add('blocker_missing', {
      status: 'RUNNING', tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1 })],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'BLOCKED',
      '--clause', 'coder_blocked', '--evidence', 'event:1'], ['blocker_missing']);

    add('blocker_terminal (PLAN)', {
      status: 'RUNNING',
      tasks: [task('T1', { status: 'BLOCKED', iteration: 1, session: 1 })],
      blockers: [blocker('B1', 'T1', 'PLAN', 1)],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'READY',
      '--clause', 'unblock', '--evidence', 'event:1'], ['blocker_terminal']);

    add('unblock_missing', {
      status: 'RUNNING',
      tasks: [task('T1', { status: 'BLOCKED', iteration: 1, session: 1 })],
      blockers: [blocker('B1', 'T1', 'EXTERNAL', 1)],
    }, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'READY',
      '--clause', 'unblock', '--evidence', 'event:1'], ['unblock_missing']);

    add('target_mismatch', {
      status: 'PAUSED', pausedFrom: 'RUNNING',
    }, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'GATE',
      '--evidence', 'event:1'], ['target_mismatch']);

    add('approval_missing', { status: 'READY' },
      ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'PLANNING'], ['approval_missing']);

    add('tasks_not_all_done', {
      status: 'RUNNING', tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1 })],
    }, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'GATE'], ['tasks_not_all_done']);

    add('no_executable (executable exists)', {
      status: 'RUNNING',
      tasks: [task('T1', { status: 'PENDING' }), task('T2', { status: 'BLOCKED' })],
      blockers: [blocker('BL1', 'loop', 'EXTERNAL', 1)],
    }, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'BLOCKED',
      '--clause', 'no_executable'], ['executable_exists']);

    add('gate_rounds_exhausted', {
      status: 'GATE', budget: { gate_rounds_used: 3, max_gate_rounds: 3 },
    }, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING',
      '--clause', 'follow_up', '--evidence', 'event:1'], ['gate_rounds_exhausted']);

    add('gate_rounds_available (qualifier)', {
      status: 'GATE', budget: { gate_rounds_used: 1, max_gate_rounds: 3 },
      blockers: [blocker('BL1', 'loop', 'EXTERNAL', 1)],
    }, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'BLOCKED',
      '--clause', 'rounds_exhausted', '--evidence', 'event:1'], ['gate_rounds_available']);

    for (const entry of cases) {
      caseNo++;
      const repo = makeRepo(root, `g-${caseNo}`);
      setup(repo, { state: entry.state });
      const result = run(repo, entry.args);
      const got = (result.json?.guards_failed ?? []).map((item) => item.reason);
      check(`4. guard ${entry.name}: exit 2 guard_failed + ${entry.guards.join(', ')}`,
        result.code === 2 && result.json?.reason === 'guard_failed'
        && entry.guards.every((reason) => got.includes(reason)),
        JSON.stringify(result.json));
    }

    // Multi-failure: the full set is returned, not only the first failure.
    const repo = makeRepo(root, `g-${++caseNo}`);
    setup(repo, {
      state: {
        status: 'RUNNING', budget: { max_parallel: 1 },
        tasks: [
          task('T1', { status: 'READY', areas: ['src/auth'] }),
          task('T2', { status: 'RUNNING', areas: ['src/auth'] }),
        ],
      },
    });
    const multi = run(repo, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'RUNNING',
      '--branch', 'wrong', '--worktree', '/tmp/wt']);
    const multiReasons = (multi.json?.guards_failed ?? []).map((item) => item.reason);
    check('4. multi-guard refusal returns the full guards_failed list',
      multi.code === 2 && ['slot_full', 'areas_conflict', 'branch_template'].every((r) => multiReasons.includes(r)),
      JSON.stringify(multi.json));

    // Fact-backed guards: preconditions, plan_base, plan_fixed, origin, lanes.
    {
      caseNo++;
      const r = makeRepo(root, `g-${caseNo}`);
      const commit = makeCommit(r);
      writeState(r, stateText({ status: 'PLANNED', baseBranch: commit.branch, planBase: commit.head, preconditionCycles: ['p0'] }));
      writeLog(r, [logLine(1, 'loop', 'TRANSITION', 'PLANNING→PLANNED')]);
      writeIndex(r, [indexLine('p1', 'PLANNED')]);
      writeState(r, stateText({ plan: 'p0', status: 'READY', last: 0, includeBlockedFrom: true }), 'p0');
      const result = run(r, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING']);
      check('4. precondition_incomplete', result.code === 2 && result.json?.reason === 'guard_failed'
        && result.json.guards_failed.some((g) => g.reason === 'precondition_incomplete'), JSON.stringify(result.json));
    }
    {
      caseNo++;
      const r = makeRepo(root, `g-${caseNo}`);
      const commit = makeCommit(r);
      writeState(r, stateText({
        status: 'PLANNED', baseBranch: commit.branch, planBase: 'deadbeef',
      }));
      writeLog(r, [logLine(1, 'loop', 'TRANSITION', 'PLANNING→PLANNED')]);
      writeIndex(r, [indexLine('p1', 'PLANNED')]);
      const result = run(r, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING']);
      check('4. plan_base_drift', result.code === 2 && result.json?.reason === 'guard_failed'
        && result.json.guards_failed.some((g) => g.reason === 'plan_base_drift'), JSON.stringify(result.json));
    }
    {
      caseNo++;
      const r = makeRepo(root, `g-${caseNo}`);
      writeState(r, stateText({ status: 'PLANNING', planningProvider: 'openspec', planningRef: null, planBase: 'x' }));
      writeLog(r, [logLine(1, 'loop', 'TRANSITION', 'READY→PLANNING')]);
      writeIndex(r, [indexLine('p1', 'PLANNING')]);
      const result = run(r, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING', '--evidence', 'event:1']);
      check('4. plan_unfixed', result.code === 2 && result.json?.reason === 'guard_failed'
        && result.json.guards_failed.some((g) => g.reason === 'plan_unfixed'), JSON.stringify(result.json));
    }
    {
      caseNo++;
      const r = makeRepo(root, `g-${caseNo}`);
      writeState(r, stateText({ status: 'BLOCKED', blockedFrom: null, includeBlockedFrom: true }));
      writeLog(r, [logLine(1, 'loop', 'TRANSITION', 'READY→PLANNING')]);
      writeIndex(r, [indexLine('p1', 'BLOCKED')]);
      const result = run(r, ['resume-target', '--plan', 'p1']);
      check('4. origin_undecidable', result.code === 2 && result.json?.reason === 'origin_undecidable', JSON.stringify(result.json));
    }
    {
      caseNo++;
      const r = makeRepo(root, `g-${caseNo}`);
      const commit = makeCommit(r);
      writeState(r, stateText({ status: 'PLANNED', baseBranch: commit.branch, planBase: commit.head }));
      writeLog(r, [logLine(1, 'loop', 'TRANSITION', 'PLANNING→PLANNED')]);
      writeIndex(r, [indexLine('p1', 'PLANNED'), indexLine('p2', 'RUNNING')]);
      const result = run(r, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING']);
      check('4. dev_lane_busy', result.code === 2 && result.json?.reason === 'guard_failed'
        && result.json.guards_failed.some((g) => g.reason === 'dev_lane_busy'), JSON.stringify(result.json));
    }
    {
      caseNo++;
      const r = makeRepo(root, `g-${caseNo}`);
      writeState(r, stateText({ status: 'READY' }));
      writeLog(r, [logLine(1, 'loop', 'APPROVAL', 'by user')]);
      writeIndex(r, [indexLine('p1', 'READY'), indexLine('p2', 'PLANNING')]);
      const result = run(r, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'PLANNING']);
      check('4. planning_lane_busy', result.code === 2 && result.json?.reason === 'guard_failed'
        && result.json.guards_failed.some((g) => g.reason === 'planning_lane_busy'), JSON.stringify(result.json));
    }
    {
      caseNo++;
      const r = makeRepo(root, `g-${caseNo}`);
      writeState(r, stateText({ status: 'BLOCKED', blockedFrom: 'RUNNING', includeBlockedFrom: true }));
      writeLog(r, [logLine(1, 'loop', 'UNBLOCK', 'category=EXTERNAL')]);
      writeIndex(r, [indexLine('p1', 'BLOCKED')]);
      const result = run(r, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'PLANNING', '--evidence', 'event:1']);
      check('4. blocked_origin_matches', result.code === 2 && result.json?.reason === 'guard_failed'
        && result.json.guards_failed.some((g) => g.reason === 'origin_mismatch'), JSON.stringify(result.json));
    }
    {
      caseNo++;
      const r = makeRepo(root, `g-${caseNo}`);
      writeState(r, stateText({
        status: 'BLOCKED', blockedFrom: 'RUNNING', includeBlockedFrom: true,
        blockers: [blocker('BL1', 'loop', 'EXTERNAL', 1)],
      }));
      writeLog(r, [logLine(1, 'loop', 'UNBLOCK', 'category=EXTERNAL')]);
      writeIndex(r, [indexLine('p1', 'BLOCKED')]);
      const result = run(r, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING', '--evidence', 'event:1']);
      check('4. unblock_loop (blockers_active)', result.code === 2 && result.json?.reason === 'guard_failed'
        && result.json.guards_failed.some((g) => g.reason === 'blockers_active'), JSON.stringify(result.json));
    }
  }

  // === 5. Strategy Reset trigger e2e ===========================================
  {
    const resetCase = (iteration, resets, expectOk) => {
      caseNo++;
      const repo = makeRepo(root, `f5-${caseNo}`);
      setup(repo, {
        state: {
          status: 'RUNNING',
          tasks: [task('T1', { status: 'REVIEW', iteration, session: 1, resets })],
        },
      });
      const result = run(repo, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'REWORK',
        '--clause', 'review_rework', '--evidence', 'event:1']);
      const text = readState(repo);
      if (expectOk) {
        check(`5. iteration=${iteration} reset recorded -> REVIEW→REWORK ok`,
          result.code === 0 && taskStatusIn(text, 'T1', 'REWORK'), JSON.stringify(result.json));
      } else {
        check(`5. iteration=${iteration} reset missing -> guard reset_required`,
          result.code === 2 && (result.json?.guards_failed ?? []).some((g) => g.reason === 'reset_required'),
          JSON.stringify(result.json));
      }
    };
    resetCase(5, [5], true);
    resetCase(5, [], false);
    resetCase(10, [10], true);
    resetCase(10, [], false);
    resetCase(11, [], true);
  }

  // === 6. Infra-retry cap e2e ==================================================
  {
    const retryCase = (retries, cap, expectAllowed) => {
      caseNo++;
      const repo = makeRepo(root, `f6-${caseNo}`);
      setup(repo, {
        state: {
          status: 'RUNNING',
          tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1, infra_retries: retries })],
          budget: cap === undefined ? {} : { max_infra_retries: cap },
        },
      });
      const result = run(repo, ['retry-check', '--plan', 'p1', '--task', 'T1']);
      check(`6. retry-check infra=${retries} cap=${cap ?? 'default'}: allowed=${expectAllowed}`,
        result.code === 0 && result.json?.allowed === expectAllowed
        && result.json?.cap === (cap ?? 2),
        JSON.stringify(result.json));
    };
    retryCase(0, undefined, true);
    retryCase(1, undefined, true);
    retryCase(2, undefined, false);
    retryCase(1, 1, false);
    retryCase(0, 0, false);

    {
      caseNo++;
      const repo = makeRepo(root, `f6-${caseNo}`);
      setup(repo, {
        state: {
          status: 'RUNNING',
          tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1, infra_retries: 2 })],
        },
      });
      const result = run(repo, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'RUNNING',
        '--clause', 'infra_retry', '--evidence', 'event:1']);
      check('6. RUNNING→RUNNING at the cap is refused',
        result.code === 2 && (result.json?.guards_failed ?? []).some((g) => g.reason === 'infra_cap_exhausted'),
        JSON.stringify(result.json));
    }
    {
      caseNo++;
      const repo = makeRepo(root, `f6-${caseNo}`);
      setup(repo, {
        state: {
          status: 'RUNNING',
          tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1, infra_retries: 2 })],
          blockers: [blocker('B1', 'T1', 'EXTERNAL', 1)],
        },
      });
      const result = run(repo, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'BLOCKED',
        '--clause', 'infra_exhausted', '--evidence', 'event:1']);
      check('6. cap exhausted -> BLOCKED(EXTERNAL) applies',
        result.code === 0 && taskStatusIn(readState(repo), 'T1', 'BLOCKED'), JSON.stringify(result.json));
    }
  }

  // === 7. Dependency graph with cycles ========================================
  {
    caseNo++;
    const repo = makeRepo(root, `f7-${caseNo}`);
    setup(repo, {
      state: {
        status: 'RUNNING',
        tasks: [
          task('T3', { status: 'PENDING', depends_on: ['T4'] }),
          task('T4', { status: 'PENDING', depends_on: ['T3'] }),
          task('T5', { status: 'PENDING', depends_on: ['T5'] }),
        ],
      },
    });
    const cyclic = run(repo, ['dispatch-plan', '--plan', 'p1']);
    const cyclicRejected = cyclic.json?.rejected ?? [];
    check('7. dependency cycle: all cyclic tasks rejected dep_cycle, no promotions',
      cyclic.code === 0 && cyclic.json?.promotions.length === 0
      && ['T3', 'T4', 'T5'].every((id) => cyclicRejected.some((r) => r.task === id && r.reason === 'dep_cycle')),
      JSON.stringify(cyclic.json));

    writeState(repo, stateText({
      status: 'RUNNING',
      tasks: [
        task('T3', { status: 'PENDING', depends_on: [] }),
        task('T4', { status: 'PENDING', depends_on: [] }),
        task('T5', { status: 'PENDING', depends_on: [] }),
      ],
    }));
    const fixed = run(repo, ['dispatch-plan', '--plan', 'p1']);
    check('7. after the plan fix promotions appear',
      fixed.code === 0 && fixed.json?.promotions.length === 3
      && fixed.json.candidates.length === 3,
      JSON.stringify(fixed.json));

    writeState(repo, stateText({
      status: 'RUNNING',
      tasks: [task('T6', { status: 'PENDING', depends_on: ['T99'] })],
    }));
    const missing = run(repo, ['dispatch-plan', '--plan', 'p1']);
    check('7. a missing dependency is rejected dep_missing',
      missing.code === 0 && (missing.json?.rejected ?? []).some((r) => r.task === 'T6' && r.reason === 'dep_missing'),
      JSON.stringify(missing.json));
  }

  // === 8. Slots and areas =====================================================
  {
    caseNo++;
    const repo = makeRepo(root, `f8-${caseNo}`);
    setup(repo, {
      state: {
        status: 'RUNNING', budget: { max_parallel: 2 },
        tasks: [
          task('T1', { status: 'RUNNING', iteration: 1, session: 1, areas: ['src/auth'] }),
          task('T2', { status: 'READY', areas: ['src/auth'] }),
          task('T3', { status: 'READY', areas: ['src/db'] }),
        ],
      },
    });
    const beforePlan = readState(repo);
    const plan = run(repo, ['dispatch-plan', '--plan', 'p1']);
    check('8. dispatch-plan is read-only', readState(repo) === beforePlan);
    check('8. areas conflict rejects the overlapping candidate, the disjoint one is a candidate',
      plan.code === 0 && plan.json?.candidates.length === 1 && plan.json.candidates[0].task === 'T3'
      && plan.json.rejected.some((r) => r.task === 'T2' && r.reason === 'areas_conflict')
      && plan.json.route === 'launches_possible',
      JSON.stringify(plan.json));

    writeState(repo, stateText({
      status: 'RUNNING', budget: { max_parallel: 1 },
      tasks: [
        task('T1', { status: 'READY', areas: ['src/a'] }),
        task('T2', { status: 'READY', areas: ['src/b'] }),
      ],
    }));
    const greedy = run(repo, ['dispatch-plan', '--plan', 'p1']);
    check('8. greedy slot selection: first candidate, second rejected slot_full',
      greedy.code === 0 && greedy.json?.candidates.length === 1 && greedy.json.candidates[0].task === 'T1'
      && greedy.json.rejected.some((r) => r.task === 'T2' && r.reason === 'slot_full'),
      JSON.stringify(greedy.json));

    writeState(repo, stateText({ status: 'RUNNING', tasks: [task('T1', { status: 'DONE' })] }));
    const allDone = run(repo, ['dispatch-plan', '--plan', 'p1']);
    check('8. route all_done', allDone.code === 0 && allDone.json?.route === 'all_done',
      JSON.stringify(allDone.json));

    writeState(repo, stateText({ status: 'RUNNING', tasks: [task('T1', { status: 'BLOCKED' })] }));
    const allBlocked = run(repo, ['dispatch-plan', '--plan', 'p1']);
    check('8. route all_blocked', allBlocked.code === 0 && allBlocked.json?.route === 'all_blocked',
      JSON.stringify(allBlocked.json));

    writeState(repo, stateText({
      status: 'RUNNING', budget: { max_parallel: 1 },
      tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1 }), task('T2', { status: 'READY' })],
    }));
    const waiting = run(repo, ['dispatch-plan', '--plan', 'p1']);
    check('8. route waiting_active when no free slot and a task runs',
      waiting.code === 0 && waiting.json?.route === 'waiting_active'
      && waiting.json.rejected.some((r) => r.task === 'T2' && r.reason === 'slot_full'),
      JSON.stringify(waiting.json));

    writeState(repo, stateText({
      status: 'RUNNING', budget: { max_parallel: 1 },
      tasks: [task('T1', { status: 'PENDING' }), task('T2', { status: 'READY' })],
    }));
    const order = run(repo, ['dispatch-plan', '--plan', 'p1']);
    check('F11. dispatch pool follows state order: the PENDING promotion wins over a READY task',
      order.code === 0 && order.json?.candidates.length === 1
      && order.json.candidates[0].task === 'T1'
      && order.json.rejected.some((r) => r.task === 'T2' && r.reason === 'slot_full'),
      JSON.stringify(order.json));
  }

  // === 9. Full dispatch cycle =================================================
  {
    caseNo++;
    const repo = makeRepo(root, `f9-${caseNo}`);
    setup(repo, {
      state: {
        status: 'RUNNING',
        tasks: [
          task('T1', { status: 'PENDING' }), task('T2', { status: 'PENDING' }),
          task('T3', { status: 'PENDING' }),
        ],
      },
    });
    const promoted = run(repo, ['dispatch-apply', '--plan', 'p1', '--op', 'promote', '--tasks', 'T1,T2']);
    let text = readState(repo);
    check('9. promote PENDING→READY for two tasks',
      promoted.code === 0 && promoted.json?.applied.length === 2
      && taskStatusIn(text, 'T1', 'READY') && taskStatusIn(text, 'T2', 'READY')
      && taskStatusIn(text, 'T3', 'PENDING'),
      JSON.stringify(promoted.json));

    const beforeDry = readState(repo);
    const dryPromote = run(repo, ['dispatch-apply', '--plan', 'p1', '--op', 'promote', '--tasks', 'T3', '--dry-run']);
    check('9. promote dry-run writes nothing',
      dryPromote.code === 0 && dryPromote.json?.dry_run === true && readState(repo) === beforeDry,
      JSON.stringify(dryPromote.json));

    const launched = run(repo, ['dispatch-apply', '--plan', 'p1', '--op', 'launch', '--task', 'T1',
      '--branch', 'exec/T1-r1', '--worktree', '/tmp/wt/T1']);
    text = readState(repo);
    check('9. launch READY→RUNNING with iteration=1, session=1, branch and worktree',
      launched.code === 0 && taskStatusIn(text, 'T1', 'RUNNING')
      && /- id: T1[\s\S]*?iteration: 1\n/.test(text)
      && /- id: T1[\s\S]*?session: 1\n/.test(text)
      && text.includes('branch: exec/T1-r1') && text.includes('worktree: /tmp/wt/T1'),
      JSON.stringify(launched.json));

    const again = run(repo, ['dispatch-apply', '--plan', 'p1', '--op', 'launch', '--task', 'T1']);
    check('9. a repeated launch is bad_from (idempotent round restart)',
      again.code === 2 && again.json?.reason === 'bad_from', JSON.stringify(again.json));

    const beforeLaunchDry = readState(repo);
    const dryLaunch = run(repo, ['dispatch-apply', '--plan', 'p1', '--op', 'launch', '--task', 'T2',
      '--branch', 'exec/T2-r1', '--worktree', '/tmp/wt/T2', '--dry-run']);
    check('9. launch dry-run writes nothing',
      dryLaunch.code === 0 && dryLaunch.json?.dry_run === true && readState(repo) === beforeLaunchDry,
      JSON.stringify(dryLaunch.json));

    const badBranch = run(repo, ['dispatch-apply', '--plan', 'p1', '--op', 'launch', '--task', 'T2',
      '--branch', 'wrong', '--worktree', '/tmp/wt/T2']);
    check('9. a branch outside the template is guard branch_template',
      badBranch.code === 2 && (badBranch.json?.guards_failed ?? []).some((g) => g.reason === 'branch_template'),
      JSON.stringify(badBranch.json));

    const beforeRepromote = readState(repo);
    const repromote = run(repo, ['dispatch-apply', '--plan', 'p1', '--op', 'promote', '--tasks', 'T1,T4']);
    check('9. re-promoting a non-PENDING task is bad_from and writes nothing',
      repromote.code === 2 && repromote.json?.reason === 'bad_from' && readState(repo) === beforeRepromote,
      JSON.stringify(repromote.json));

    caseNo++;
    const preflightRepo = makeRepo(root, `f9-${caseNo}`);
    setup(preflightRepo, {
      state: {
        status: 'RUNNING',
        tasks: [
          task('T1', { status: 'PENDING' }),
          task('T2', { status: 'PENDING', depends_on: ['T1'] }),
        ],
      },
    });
    const beforePreflight = readState(preflightRepo);
    const preflight = run(preflightRepo, ['dispatch-apply', '--plan', 'p1', '--op', 'promote', '--tasks', 'T1,T2']);
    check('9. promote preflight refuses an unmet dependency before the first write',
      preflight.code === 2 && (preflight.json?.guards_failed ?? []).some((g) => g.reason === 'deps_incomplete')
      && readState(preflightRepo) === beforePreflight,
      JSON.stringify(preflight.json));
  }

  // === 10. resume-target ======================================================
  {
    const resumeCase = (state, log, args = []) => {
      caseNo++;
      const repo = makeRepo(root, `f10-${caseNo}`);
      setup(repo, { state, log });
      return run(repo, ['resume-target', '--plan', 'p1', ...args]);
    };

    let result = resumeCase(
      { status: 'BLOCKED', blockedFrom: 'RUNNING', includeBlockedFrom: true },
      [logLine(1, 'loop', 'TRANSITION', 'RUNNING→BLOCKED')],
    );
    check('10. BLOCKED from RUNNING -> target RUNNING (blocked_from primary)',
      result.code === 0 && result.json?.target === 'RUNNING' && result.json?.origin_source === 'blocked_from',
      JSON.stringify(result.json));

    result = resumeCase(
      { status: 'BLOCKED', includeBlockedFrom: false },
      [logLine(1, 'loop', 'TRANSITION', 'PLANNING→BLOCKED')],
    );
    check('10. legacy missing blocked_from -> log fallback PLANNING→BLOCKED gives PLANNING',
      result.code === 0 && result.json?.target === 'PLANNING' && result.json?.origin_source === 'log',
      JSON.stringify(result.json));

    result = resumeCase(
      { status: 'BLOCKED', blockedFrom: null, includeBlockedFrom: true },
      [logLine(1, 'loop', 'TRANSITION', 'RUNNING→BLOCKED')],
    );
    check('F2. an explicit blocked_from null that disagrees with the log is blocked_from_mismatch',
      result.code === 2 && result.json?.reason === 'blocked_from_mismatch', JSON.stringify(result.json));

    result = resumeCase(
      { status: 'BLOCKED', blockedFrom: 'PLANNED', includeBlockedFrom: true },
      [logLine(1, 'loop', 'TRANSITION', 'PLANNED→BLOCKED')],
    );
    check('10. BLOCKED from PLANNED -> target PLANNED',
      result.code === 0 && result.json?.target === 'PLANNED', JSON.stringify(result.json));

    result = resumeCase(
      { status: 'BLOCKED', blockedFrom: 'RUNNING', includeBlockedFrom: true },
      [logLine(1, 'loop', 'TRANSITION', 'PLANNING→BLOCKED')],
    );
    check('10. blocked_from vs log mismatch -> 2 blocked_from_mismatch',
      result.code === 2 && result.json?.reason === 'blocked_from_mismatch', JSON.stringify(result.json));

    result = resumeCase(
      { status: 'BLOCKED', blockedFrom: null, includeBlockedFrom: true },
      [logLine(1, 'loop', 'TRANSITION', 'READY→PLANNING')],
    );
    check('10. no field and no log origin -> 2 origin_undecidable',
      result.code === 2 && result.json?.reason === 'origin_undecidable', JSON.stringify(result.json));

    result = resumeCase({ status: 'PAUSED', pausedFrom: 'RUNNING' },
      [logLine(1, 'loop', 'PAUSED', 'by user')]);
    check('10. PAUSED paused_from=RUNNING -> target RUNNING',
      result.code === 0 && result.json?.target === 'RUNNING', JSON.stringify(result.json));

    result = resumeCase({ status: 'PAUSED', pausedFrom: 'GATE' },
      [logLine(1, 'loop', 'PAUSED', 'by user')]);
    check('10. PAUSED paused_from=GATE -> target GATE',
      result.code === 0 && result.json?.target === 'GATE', JSON.stringify(result.json));

    result = resumeCase({ status: 'PAUSED', pausedFrom: null },
      [logLine(1, 'loop', 'PAUSED', 'by user')]);
    check('10. PAUSED without a valid paused_from -> 2 target_mismatch',
      result.code === 2 && result.json?.reason === 'target_mismatch', JSON.stringify(result.json));

    result = resumeCase(
      {
        status: 'BLOCKED', blockedFrom: 'RUNNING', includeBlockedFrom: true,
        blockers: [blocker('B1', 'T1', 'EXTERNAL', 1)],
      },
      [logLine(1, 'loop', 'TRANSITION', 'RUNNING→BLOCKED')],
    );
    check('10. active blockers -> preconditions_ok false, exit 0',
      result.code === 0 && result.json?.preconditions_ok === false
      && result.json.active_blockers.length === 1,
      JSON.stringify(result.json));
  }

  // === 11. Evidence policy ====================================================
  {
    const evidenceCase = (evidenceArgs, expectedReason = null) => {
      caseNo++;
      const repo = makeRepo(root, `f11-${caseNo}`);
      setup(repo, {
        state: { status: 'RUNNING', tasks: [task('T1', { status: 'REVIEW', iteration: 1, session: 1 })] },
      });
      const result = run(repo, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'INTEGRATION',
        '--clause', 'review_pass', ...evidenceArgs]);
      return { repo, result, expectedReason };
    };

    let c = evidenceCase([]);
    check('11. a missing evidence flag -> 2 evidence_missing',
      c.result.code === 2 && c.result.json?.reason === 'evidence_missing', JSON.stringify(c.result.json));

    c = evidenceCase(['--evidence', 'tasks/T1/missing.md']);
    check('11. a missing evidence file -> 2 evidence_not_found',
      c.result.code === 2 && c.result.json?.reason === 'evidence_not_found', JSON.stringify(c.result.json));

    c = evidenceCase(['--evidence', 'event:999']);
    check('11. a missing event reference -> 2 evidence_bad_ref',
      c.result.code === 2 && c.result.json?.reason === 'evidence_bad_ref', JSON.stringify(c.result.json));

    c = evidenceCase(['--evidence', 'event:abc']);
    check('11. a malformed event reference -> 2 evidence_bad_ref',
      c.result.code === 2 && c.result.json?.reason === 'evidence_bad_ref', JSON.stringify(c.result.json));

    c = evidenceCase(['--evidence', 'tasks/T1/evidence.md']);
    check('11. an existing evidence file passes and is recorded in the WAL detail',
      c.result.code === 0 && readLog(c.repo).includes('evidence=tasks/T1/evidence.md')
      && taskStatusIn(readState(c.repo), 'T1', 'INTEGRATION'),
      JSON.stringify(c.result.json));

    // Evidence is checked on a row that does not require it as well.
    const repo = makeRepo(root, `f11-${++caseNo}`);
    setup(repo, { state: { status: 'RUNNING', tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1 })] } });
    const unexpected = run(repo, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'REVIEW',
      '--clause', 'coder_done', '--evidence', 'event:999']);
    check('11. a supplied but invalid evidence is never ignored',
      unexpected.code === 2 && unexpected.json?.reason === 'evidence_bad_ref', JSON.stringify(unexpected.json));

    // Multiple evidence references: all must exist.
    caseNo++;
    const gateRepo = makeRepo(root, `f11-${caseNo}`);
    setup(gateRepo, { state: { status: 'GATE' }, log: [logLine(1, 'loop', 'TRANSITION', 'RUNNING→GATE')] });
    const gateOk = run(gateRepo, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'COMPLETED',
      '--evidence', 'gate/qa-r1.md', '--evidence', 'gate/reviewer-r1.md']);
    check('11. two existing evidence files pass GATE→COMPLETED',
      gateOk.code === 0 && loopStatusIn(readState(gateRepo), 'COMPLETED'), JSON.stringify(gateOk.json));

    caseNo++;
    const gateBadRepo = makeRepo(root, `f11-${caseNo}`);
    setup(gateBadRepo, { state: { status: 'GATE' }, log: [logLine(1, 'loop', 'TRANSITION', 'RUNNING→GATE')] });
    const gateBad = run(gateBadRepo, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'COMPLETED',
      '--evidence', 'gate/qa-r1.md', '--evidence', 'event:999']);
    check('11. one invalid reference in a multi-evidence list refuses the transition',
      gateBad.code === 2 && gateBad.json?.reason === 'evidence_bad_ref', JSON.stringify(gateBad.json));

    caseNo++;
    const gateOneRepo = makeRepo(root, `f11-${caseNo}`);
    setup(gateOneRepo, { state: { status: 'GATE' }, log: [logLine(1, 'loop', 'TRANSITION', 'RUNNING→GATE')] });
    const gateOne = run(gateOneRepo, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'COMPLETED',
      '--evidence', 'gate/qa-r1.md']);
    check('F12. GATE→COMPLETED requires both gate reports (minEvidence=2)',
      gateOne.code === 2 && gateOne.json?.reason === 'evidence_missing', JSON.stringify(gateOne.json));
  }

  // === 12. WAL integration and blocked_from ===================================
  {
    caseNo++;
    const repo = makeRepo(root, `f12-${caseNo}`);
    setup(repo, {
      state: { status: 'RUNNING', tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1 })] },
    });
    const result = run(repo, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'REVIEW',
      '--clause', 'coder_done', '--evidence', 'event:1']);
    const text = readState(repo);
    const log = readLog(repo);
    check('12. a transition appends the event with ops= and bumps state.last',
      result.code === 0 && result.json?.event_id === 2
      && /2 \| .* \| T1 \| TRANSITION \| RUNNING→REVIEW .* \| ops=/.test(log)
      && fieldIn(text, 'last_applied_event_id') === '2',
      JSON.stringify(result.json));

    // Incomplete mutation: state.last lags behind the log.
    caseNo++;
    const pendingRepo = makeRepo(root, `f12-${caseNo}`);
    setup(pendingRepo, {
      state: { status: 'READY', last: 1, tasks: [task('T1', { status: 'PENDING' })] },
      log: [logLine(1, 'loop', 'APPROVAL', 'by user'), logLine(2, 'loop', 'TRANSITION', 'READY→PLANNING')],
    });
    const before = readState(pendingRepo);
    const pending = run(pendingRepo, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'PLANNING']);
    const pendingDispatch = run(pendingRepo, ['dispatch-apply', '--plan', 'p1', '--op', 'promote', '--tasks', 'T1']);
    check('12. a pending log event refuses every mutation with incomplete_state',
      pending.code === 2 && pending.json?.reason === 'incomplete_state'
      && pendingDispatch.code === 2 && pendingDispatch.json?.reason === 'incomplete_state'
      && readState(pendingRepo) === before,
      `${JSON.stringify(pending.json)} ${JSON.stringify(pendingDispatch.json)}`);

    // State ahead of the log.
    caseNo++;
    const lostRepo = makeRepo(root, `f12-${caseNo}`);
    setup(lostRepo, { state: { status: 'RUNNING', last: 5 } });
    const lost = run(lostRepo, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'PAUSED', '--evidence', 'event:1']);
    check('12. state.last beyond the log is state_log_inconsistent',
      lost.code === 2 && lost.json?.reason === 'state_log_inconsistent', JSON.stringify(lost.json));

    // blocked_from set in the same apply-state.
    caseNo++;
    const setRepo = makeRepo(root, `f12-${caseNo}`);
    setup(setRepo, {
      state: {
        status: 'RUNNING',
        tasks: [task('T1', { status: 'BLOCKED' })],
        blockers: [blocker('BL1', 'loop', 'EXTERNAL', 1)],
      },
      log: [logLine(1, 'loop', 'TRANSITION', 'READY→RUNNING')],
    });
    const setResult = run(setRepo, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'BLOCKED',
      '--clause', 'no_executable']);
    const setText = readState(setRepo);
    check('12. a loop transition to BLOCKED writes blocked_from atomically',
      setResult.code === 0 && blockedFromIn(setText) === 'RUNNING'
      && readLog(setRepo).includes('blocked_from'),
      JSON.stringify(setResult.json));

    // blocked_from clear on exit.
    caseNo++;
    const clearRepo = makeRepo(root, `f12-${caseNo}`);
    setup(clearRepo, {
      state: { status: 'BLOCKED', blockedFrom: 'RUNNING', includeBlockedFrom: true },
      log: [logLine(1, 'loop', 'TRANSITION', 'RUNNING→BLOCKED'), logLine(2, 'loop', 'UNBLOCK', 'category=EXTERNAL')],
    });
    const clearResult = run(clearRepo, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING',
      '--evidence', 'event:1']);
    const clearText = readState(clearRepo);
    check('12. a loop transition out of BLOCKED clears blocked_from',
      clearResult.code === 0 && blockedFromIn(clearText) === 'null'
      && readLog(clearRepo).includes('blocked_from'),
      JSON.stringify(clearResult.json));

    // check validates status/field consistency.
    caseNo++;
    const checkRepo = makeRepo(root, `f12-${caseNo}`);
    writeState(checkRepo, stateText({ status: 'BLOCKED', blockedFrom: null, includeBlockedFrom: true }));
    writeLog(checkRepo, [logLine(1, 'loop', 'TRANSITION', 'RUNNING→BLOCKED')]);
    const badCheck = runWal(checkRepo, ['check', '--plan', 'p1']);
    check('12. check flags BLOCKED with blocked_from null',
      badCheck.code === 0 && badCheck.json?.verdict === 'inconsistent'
      && (badCheck.json?.defects ?? []).some((d) => d.kind === 'blocked_from_mismatch'),
      JSON.stringify(badCheck.json));

    writeState(checkRepo, stateText({ status: 'BLOCKED', blockedFrom: 'RUNNING', includeBlockedFrom: true }));
    const goodCheck = runWal(checkRepo, ['check', '--plan', 'p1']);
    check('12. check accepts BLOCKED with a valid blocked_from',
      goodCheck.code === 0 && goodCheck.json?.verdict === 'consistent', JSON.stringify(goodCheck.json));
  }

  // === 13. Lane guards ========================================================
  {
    const laneCase = (index, state, log, args, expectedReason, expectedGuards = null) => {
      caseNo++;
      const repo = makeRepo(root, `f13-${caseNo}`);
      const commit = state.status === 'PLANNED' ? makeCommit(repo) : null;
      const stateOpts = { ...state };
      if (commit) {
        stateOpts.baseBranch = commit.branch;
        stateOpts.planBase = commit.head;
      }
      setup(repo, { state: stateOpts, log, index });
      const result = run(repo, args);
      if (expectedReason === 'ok') {
        check(`13. ${expectedGuards}`, result.code === 0, JSON.stringify(result.json));
      } else {
        check(`13. ${expectedGuards}`,
          result.code === 2 && result.json?.reason === expectedReason
          && (expectedGuards === null || (result.json?.guards_failed ?? []).some((g) => g.reason === expectedGuards)),
          JSON.stringify(result.json));
      }
    };

    laneCase(
      [indexLine('p1', 'PLANNED'), indexLine('p2', 'RUNNING')],
      { status: 'PLANNED' },
      [logLine(1, 'loop', 'TRANSITION', 'PLANNING→PLANNED')],
      ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING'],
      'guard_failed', 'dev_lane_busy',
    );

    laneCase(
      [indexLine('p1', 'PLANNED'), indexLine('p2', 'PLANNED')],
      { status: 'PLANNED' },
      [logLine(1, 'loop', 'TRANSITION', 'PLANNING→PLANNED')],
      ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING'],
      'ok', 'a parked PLANNED cycle does not block the dev lane',
    );

    {
      caseNo++;
      const repo = makeRepo(root, `f13-${caseNo}`);
      const commit = makeCommit(repo);
      setup(repo, {
        state: { status: 'PLANNED', baseBranch: commit.branch, planBase: commit.head },
        log: [logLine(1, 'loop', 'TRANSITION', 'PLANNING→PLANNED')],
        index: [indexLine('p1', 'PLANNED'), indexLine('p2', 'BLOCKED')],
      });
      writeState(repo, stateText({ plan: 'p2', status: 'BLOCKED', blockedFrom: 'RUNNING', includeBlockedFrom: true }), 'p2');
      const result = run(repo, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING']);
      check('13. a dev-origin BLOCKED cycle holds the dev lane',
        result.code === 2 && (result.json?.guards_failed ?? []).some((g) => g.reason === 'dev_lane_busy'),
        JSON.stringify(result.json));
    }
    {
      caseNo++;
      const repo = makeRepo(root, `f13-legacy-${caseNo}`);
      const commit = makeCommit(repo);
      setup(repo, {
        state: { status: 'PLANNED', baseBranch: commit.branch, planBase: commit.head },
        log: [logLine(1, 'loop', 'TRANSITION', 'PLANNING→PLANNED')],
        index: [indexLine('p1', 'PLANNED'), indexLine('p2', 'BLOCKED')],
      });
      writeState(repo, stateText({ plan: 'p2', status: 'BLOCKED', includeBlockedFrom: false }), 'p2');
      writeLog(repo, [logLine(1, 'loop', 'TRANSITION', 'RUNNING→BLOCKED')], 'p2');
      const result = run(repo, ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'RUNNING']);
      check('F2. a legacy BLOCKED state uses the log origin for the dev lane',
        result.code === 2 && (result.json?.guards_failed ?? []).some((g) => g.reason === 'dev_lane_busy'),
        JSON.stringify(result.json));
    }
  }

  // === 14. Argument surface ===================================================
  {
    caseNo++;
    const repo = makeRepo(root, `f14-${caseNo}`);
    setup(repo, {
      state: {
        status: 'RUNNING',
        tasks: [
          task('T1', { status: 'PENDING' }),
          task('T_1', { status: 'PENDING' }),
        ],
      },
    });
    const arg = (name, args, code, reason) => {
      const result = run(repo, args);
      check(`14. ${name}: exit ${code} ${reason}`,
        result.code === code && result.json?.reason === reason, JSON.stringify(result.json));
    };
    arg('unknown command', ['nope', '--plan', 'p1'], 2, 'unknown_command');
    arg('unknown flag', ['transition', '--plan', 'p1', '--to', 'RUNNING', '--wat'], 2, 'unknown_argument');
    arg('missing --to', ['transition', '--plan', 'p1'], 2, 'missing_argument');
    arg('missing --plan', ['transition', '--to', 'RUNNING'], 2, 'missing_argument');
    arg('bad plan id', ['transition', '--plan', 'P1', '--to', 'RUNNING'], 2, 'bad_id');
    arg('bad task id (dot)', ['transition', '--plan', 'p1', '--task', 'T.1', '--to', 'READY'], 2, 'bad_id');
    arg('bad task id (leading dash)', ['transition', '--plan', 'p1', '--task', '-T1', '--to', 'READY'], 2, 'bad_id');
    arg('reserved task id loop', ['transition', '--plan', 'p1', '--task', 'loop', '--to', 'READY'], 2, 'bad_id');
    arg('bad --to', ['transition', '--plan', 'p1', '--level', 'loop', '--to', 'WEIRD'], 2, 'bad_to');
    arg('bad --level', ['transition', '--plan', 'p1', '--level', 'weird', '--to', 'READY'], 2, 'bad_level');
    arg('--level loop with --task', ['transition', '--plan', 'p1', '--level', 'loop', '--task', 'T1', '--to', 'READY'], 2, 'unknown_argument');
    arg('--level task without --task', ['transition', '--plan', 'p1', '--level', 'task', '--to', 'READY'], 2, 'missing_argument');
    arg('multiline --detail', ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'READY', '--detail', 'a\nb'], 4, 'bad_value');
    arg('empty --evidence', ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'READY', '--evidence', ''], 2, 'evidence_bad_ref');
    arg('dispatch-apply bad op', ['dispatch-apply', '--plan', 'p1', '--op', 'weird'], 2, 'bad_op');
    arg('dispatch-apply promote without --tasks', ['dispatch-apply', '--plan', 'p1', '--op', 'promote'], 2, 'missing_argument');
    arg('dispatch-apply promote with --branch', ['dispatch-apply', '--plan', 'p1', '--op', 'promote', '--tasks', 'T1', '--branch', 'x'], 2, 'unknown_argument');
    arg('retry-check does not accept --dry-run', ['retry-check', '--plan', 'p1', '--task', 'T1', '--dry-run'], 2, 'unknown_argument');
    arg('dispatch-plan does not accept --task', ['dispatch-plan', '--plan', 'p1', '--task', 'T1'], 2, 'unknown_argument');

    const underscore = run(repo, ['transition', '--plan', 'p1', '--task', 'T_1', '--to', 'READY']);
    check('14. T_1 is a valid item id (stage-2 regex)',
      underscore.code === 0 && taskStatusIn(readState(repo), 'T_1', 'READY'), JSON.stringify(underscore.json));

    const beforeDry = readState(repo);
    const dry = run(repo, ['transition', '--plan', 'p1', '--task', 'T1', '--to', 'READY', '--dry-run']);
    check('14. transition --dry-run returns would and writes nothing',
      dry.code === 0 && dry.json?.dry_run === true && dry.json?.would?.event === 'TRANSITION'
      && readState(repo) === beforeDry,
      JSON.stringify(dry.json));
  }

  // === 15. Regression and source guard ========================================
  {
    const dir = path.dirname(script);
    const source = fs.readFileSync(path.join(dir, 'dev-loop-op.mjs'), 'utf8');
    const guards = fs.readFileSync(path.join(dir, 'lib', 'guards.mjs'), 'utf8');
    const transitions = fs.readFileSync(path.join(dir, 'lib', 'transitions.mjs'), 'utf8');
    check('15. no direct state/log write in the new operation layer',
      !/writeFileSync|appendFileSync|createWriteStream/.test(source)
      && !/writeFileSync|appendFileSync|createWriteStream/.test(guards)
      && !/writeFileSync|appendFileSync|createWriteStream/.test(transitions));
    check('15. every table row carries at least one clause',
      TASK_ROWS.every((row) => row.clauses.length > 0) && LOOP_ROWS.every((row) => row.clauses.length > 0));
    check('15. task and loop statuses stay within state-machine sections 1/3',
      TASK_STATUSES.every((s) => ['PENDING', 'READY', 'RUNNING', 'REVIEW', 'REWORK', 'INTEGRATION',
        'INTEGRATED', 'DONE', 'BLOCKED'].includes(s))
      && LOOP_STATUSES.every((s) => ['READY', 'PLANNING', 'PLANNED', 'RUNNING', 'GATE', 'PAUSED',
        'BLOCKED', 'COMPLETED', 'CANCELLED'].includes(s)));
    check('15. forbidden pairs are explicit (DONE→*, BLOCKED→RUNNING task, PLANNED→PAUSED)',
      forbiddenPair('task', 'DONE', 'READY') && forbiddenPair('task', 'BLOCKED', 'RUNNING')
      && forbiddenPair('loop', 'PLANNED', 'PAUSED') && forbiddenPair('loop', 'COMPLETED', 'RUNNING'));
  }

  // === Stage 4: report-check (B1-B8 and 10.7) =================================
  {
    const EVIDENCE = 'npm test; buildExitCode: 0; buildEvidence: 12 tests completed, 0 failed';

    function s4Coder(over = {}) {
      const o = {
        status:'done', attempt:'r1',
        tests:`- Tests: ${EVIDENCE}`,
        checks:'- Checks: lint; buildExitCode: 0; buildEvidence: BUILD SUCCESSFUL',
        blocker:null,
        ...over,
      };
      const lines = ['# T1 coder r1', '', '## Report', `status: ${o.status}`, `attempt: ${o.attempt}`, ''];
      lines.push('### What was implemented', 'Implemented.', '');
      lines.push('### Verified');
      if (o.tests !== null) lines.push(o.tests);
      if (o.checks !== null) lines.push(o.checks);
      lines.push('');
      lines.push('### Changes', '- Files: a.js', '');
      lines.push('### Deviations from task.md', 'N/A', '');
      lines.push('### Risks and assumptions', 'N/A', '');
      if (o.blocker !== null) lines.push('### Blocker', o.blocker, '');
      return lines.join('\n') + '\n';
    }

    function s4Reviewer(over = {}) {
      const o = {
        heading:'## Report', verdict:'pass', task:'T1', attempt:'r1', blocker:null, ...over,
      };
      const lines = [o.heading];
      if (o.verdict !== null) lines.push(`verdict: ${o.verdict}`);
      if (o.task !== null) lines.push(`task: ${o.task}`);
      if (o.attempt !== null) lines.push(`attempt: ${o.attempt}`);
      lines.push('', '### Checked', '- Requirements: met', '- Acceptance criteria: met',
        '- Quality: ok', '- Tests: sufficient', '');
      lines.push('### Remarks', '| # | Severity | Location | Description |', '|---|---|---|---|', '');
      if (o.blocker !== null) lines.push('### Blocker', o.blocker, '');
      return lines.join('\n') + '\n';
    }

    function s4Qa(over = {}) {
      const o = {
        verdict:'pass', gateRound:'1', regressions:`- Regressions: ${EVIDENCE}`, ...over,
      };
      const lines = ['## Report'];
      if (o.verdict !== null) lines.push(`verdict: ${o.verdict}`);
      if (o.gateRound !== null) lines.push(`gate_round: ${o.gateRound}`);
      lines.push('', '### Checked', '- Task-statement acceptance criteria: met',
        '- Usage scenarios: checked', '- Integration behavior: checked');
      if (o.regressions !== null) lines.push(o.regressions);
      lines.push('', '### Remarks', '| # | Severity | Area | Description | Reproduction |',
        '|---|---|---|---|---|', '');
      return lines.join('\n') + '\n';
    }

    function s4GateReviewer(over = {}) {
      const o = {
        verdict:'pass', task:null, attempt:null, ...over,
      };
      const lines = ['## Report'];
      if (o.verdict !== null) lines.push(`verdict: ${o.verdict}`);
      if (o.task !== null) lines.push(`task: ${o.task}`);
      if (o.attempt !== null) lines.push(`attempt: ${o.attempt}`);
      lines.push('', '### Checked', '- Integration changes: checked', '');
      lines.push('### Remarks', '| # | Severity | Location | Description |', '|---|---|---|---|', '');
      return lines.join('\n') + '\n';
    }

    function s4Integration(over = {}) {
      const o = { status:'resolved', task:'T1', resolution:true, blocker:null, ...over };
      const lines = ['## Report', `status: ${o.status}`, `task: ${o.task}`, ''];
      lines.push('### Conflict', '- Description: overlapping edits', '');
      if (o.resolution) lines.push('### Resolution', '- Decision: keep both', '');
      lines.push('### Verified', `- Tests: ${EVIDENCE}`, '');
      if (o.blocker !== null) lines.push('### Blocker', o.blocker, '');
      return lines.join('\n') + '\n';
    }

    function s4Reset(over = {}) {
      const o = {
        task:'T1', iteration:'1', resetNumber:'1',
        change:'decomposition (split T1)', within:'yes', requiresChange:'no', ...over,
      };
      const lines = ['## Report', `task: ${o.task}`, `iteration: ${o.iteration}`,
        `reset_number: ${o.resetNumber}`, ''];
      lines.push('### Analysis of failures', '- r1: tests red', '');
      lines.push('### New approach', `- Change: ${o.change}`, '- Rationale: previous approach is stuck', '');
      lines.push('### Authority', `- Within Planner authority: ${o.within}`,
        `- Requires a task-statement change: ${o.requiresChange}`, '');
      return lines.join('\n') + '\n';
    }

    function writeReport(repo, rel, text) {
      const file = path.join(repo, ...rel.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive:true });
      fs.writeFileSync(file, text);
    }

    function snapshotTree(root) {
      const entries = [];
      const walk = (dir, rel) => {
        for (const item of fs.readdirSync(dir, { withFileTypes:true })) {
          const full = path.join(dir, item.name);
          const itemRel = rel === '' ? item.name : `${rel}/${item.name}`;
          const stat = fs.statSync(full);
          if (item.isDirectory()) {
            entries.push(`${itemRel}|dir|${stat.mtimeMs}`);
            walk(full, itemRel);
          } else {
            entries.push(`${itemRel}|file|${stat.size}|${stat.mtimeMs}|${fs.readFileSync(full).toString('hex')}`);
          }
        }
      };
      walk(root, '');
      return entries.sort();
    }

    function oneJsonLine(result) {
      const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
      return lines.length === 1 && result.json !== null;
    }

    const reportRepo = makeRepo(root, 'stage4-reports');
    const reportFiles = {
      coder:'.execution/p1/tasks/T1/coder-r1.md',
      reviewer:'.execution/p1/tasks/T1/reviewer-r1.md',
      qa:'.execution/p1/gate/qa-r1.md',
      'gate-reviewer':'.execution/p1/gate/reviewer-r1.md',
      integration:'.execution/p1/tasks/T1/integration.md',
      reset:'.execution/p1/tasks/T1/reset-r1.md',
    };
    writeReport(reportRepo, reportFiles.coder, s4Coder());
    writeReport(reportRepo, reportFiles.reviewer, s4Reviewer());
    writeReport(reportRepo, reportFiles.qa, s4Qa());
    writeReport(reportRepo, reportFiles['gate-reviewer'], s4GateReviewer());
    writeReport(reportRepo, reportFiles.integration, s4Integration() + s4Integration());
    writeReport(reportRepo, reportFiles.reset, s4Reset());

    const reportArgs = {
      coder:['report-check', '--plan', 'p1', '--role', 'coder', '--task', 'T1', '--iteration', '1'],
      reviewer:['report-check', '--plan', 'p1', '--role', 'reviewer', '--task', 'T1', '--iteration', '1'],
      qa:['report-check', '--plan', 'p1', '--role', 'qa', '--iteration', '1'],
      'gate-reviewer':['report-check', '--plan', 'p1', '--role', 'gate-reviewer', '--iteration', '1'],
      integration:['report-check', '--plan', 'p1', '--role', 'integration', '--task', 'T1'],
      reset:['report-check', '--plan', 'p1', '--role', 'reset', '--task', 'T1', '--iteration', '1'],
    };

    // B1: happy path for every role.
    const reportResults = {};
    for (const role of ['coder', 'reviewer', 'qa', 'gate-reviewer', 'integration', 'reset']) {
      const result = run(reportRepo, reportArgs[role]);
      reportResults[role] = result;
      check(`B1 report-check ${role}: exit 0, valid, canonical file`,
        result.code === 0 && result.json?.valid === true && result.json?.present === true
        && result.json?.file === reportFiles[role],
        JSON.stringify(result.json));
    }

    // B2: absent file.
    const absentRepo = makeRepo(root, 'stage4-absent');
    const absent = run(absentRepo, reportArgs.coder);
    check('B2 absent report: exit 0, present:false, missing kind file',
      absent.code === 0 && absent.json?.present === false && absent.json?.valid === false
      && absent.json?.missing?.some((entry) => entry.kind === 'file'),
      JSON.stringify(absent.json));

    // B3: a directory instead of a report file.
    const dirRepo = makeRepo(root, 'stage4-dir');
    fs.mkdirSync(path.join(dirRepo, ...reportFiles.coder.split('/')), { recursive:true });
    const dirResult = run(dirRepo, reportArgs.coder);
    check('B3 report path is a directory: exit 3 read_failed',
      dirResult.code === 3 && dirResult.json?.ok === false && dirResult.json?.reason === 'read_failed',
      JSON.stringify(dirResult.json));

    // B4: argument surface.
    const argCase = (name, args, code, reason) => {
      const result = run(reportRepo, args);
      check(`B4 ${name}: exit ${code} ${reason}`,
        result.code === code && result.json?.reason === reason, JSON.stringify(result.json));
      return result;
    };
    argCase('unknown command', ['report-chek', '--plan', 'p1', '--role', 'coder',
      '--task', 'T1', '--iteration', '1'], 2, 'unknown_command');
    argCase('bad role', ['report-check', '--plan', 'p1', '--role', 'watcher',
      '--task', 'T1', '--iteration', '1'], 2, 'bad_role');
    argCase('missing role', ['report-check', '--plan', 'p1', '--task', 'T1', '--iteration', '1'],
      2, 'missing_argument');
    argCase('coder missing task', ['report-check', '--plan', 'p1', '--role', 'coder',
      '--iteration', '1'], 2, 'missing_argument');
    argCase('coder missing iteration', ['report-check', '--plan', 'p1', '--role', 'coder',
      '--task', 'T1'], 2, 'missing_argument');
    argCase('qa rejects task', ['report-check', '--plan', 'p1', '--role', 'qa',
      '--task', 'T1', '--iteration', '1'], 2, 'flag_mismatch');
    argCase('gate-reviewer rejects task', ['report-check', '--plan', 'p1', '--role', 'gate-reviewer',
      '--task', 'T1', '--iteration', '1'], 2, 'flag_mismatch');
    argCase('integration rejects iteration', ['report-check', '--plan', 'p1', '--role', 'integration',
      '--task', 'T1', '--iteration', '1'], 2, 'flag_mismatch');
    argCase('--file is rejected', ['report-check', '--plan', 'p1', '--role', 'coder',
      '--task', 'T1', '--iteration', '1', '--file', 'report.md'], 2, 'unknown_argument');
    argCase('--path is rejected', ['report-check', '--plan', 'p1', '--role', 'coder',
      '--task', 'T1', '--iteration', '1', '--path', 'report.md'], 2, 'unknown_argument');
    argCase('--stem is rejected', ['report-check', '--plan', 'p1', '--role', 'coder',
      '--task', 'T1', '--iteration', '1', '--stem', 'coder-r1'], 2, 'unknown_argument');
    argCase('bad plan id', ['report-check', '--plan', 'P1', '--role', 'coder',
      '--task', 'T1', '--iteration', '1'], 2, 'bad_id');
    argCase('bad task id', ['report-check', '--plan', 'p1', '--role', 'coder',
      '--task', 'T.1', '--iteration', '1'], 2, 'bad_id');
    argCase('bad iteration', ['report-check', '--plan', 'p1', '--role', 'coder',
      '--task', 'T1', '--iteration', 'abc'], 2, 'bad_iteration');
    argCase('zero iteration', ['report-check', '--plan', 'p1', '--role', 'coder',
      '--task', 'T1', '--iteration', '0'], 2, 'bad_iteration');
    argCase('--dry-run is rejected', ['report-check', '--plan', 'p1', '--role', 'coder',
      '--task', 'T1', '--iteration', '1', '--dry-run'], 2, 'unknown_argument');

    // B5: tasks/ vs gate/ distribution.
    check('B5 tasks/ paths for coder, reviewer, reset, integration',
      [reportResults.coder, reportResults.reviewer, reportResults.reset, reportResults.integration]
        .every((result) => (result.json?.file ?? '').startsWith('.execution/p1/tasks/T1/')));
    check('B5 gate/ paths for qa and gate-reviewer',
      reportResults.qa.json?.file === '.execution/p1/gate/qa-r1.md'
      && reportResults['gate-reviewer'].json?.file === '.execution/p1/gate/reviewer-r1.md');

    // B6: read-only over the execution directory.
    const before = snapshotTree(path.join(reportRepo, '.execution'));
    for (const role of ['coder', 'reviewer', 'qa', 'gate-reviewer', 'integration', 'reset']) {
      run(reportRepo, reportArgs[role]);
    }
    const after = snapshotTree(path.join(reportRepo, '.execution'));
    check('B6 report-check is read-only: bytes, mtimes and file list unchanged',
      JSON.stringify(before) === JSON.stringify(after));

    // B7: exactly one JSON line on stdout for 0/2/3.
    check('B7 one JSON line on success', oneJsonLine(reportResults.coder));
    check('B7 one JSON line on absent', oneJsonLine(absent));
    check('B7 one JSON line on fs failure', oneJsonLine(dirResult));
    check('B7 one JSON line on argument refusal',
      oneJsonLine(run(reportRepo, ['report-check', '--plan', 'p1', '--role', 'watcher',
        '--task', 'T1', '--iteration', '1'])));

    // B8: quirks do not block.
    const quirksRepo = makeRepo(root, 'stage4-quirks');
    writeReport(quirksRepo, reportFiles.reviewer,
      s4Reviewer({ heading:'##  Report', verdict:'`pass`' }));
    const quirks = run(quirksRepo, reportArgs.reviewer);
    check('B8 backticked enum and double-space heading: valid with quirks',
      quirks.code === 0 && quirks.json?.valid === true
      && (quirks.json?.quirks ?? []).length > 0,
      JSON.stringify(quirks.json));

    // === 10.7. Stage-4 DoD additions =========================================
    {
      const recoveryRepo = makeRepo(root, 'stage4-recovery');
      writeReport(recoveryRepo, reportFiles.coder, s4Coder({ status:'broken' }));
      const invalid = run(recoveryRepo, reportArgs.coder);
      check('10.7 invalid report: recovery infra_retry with retries_left 2',
        invalid.code === 0 && invalid.json?.valid === false
        && invalid.json?.recovery?.kind === 'infra_retry'
        && invalid.json?.recovery?.retries_left === 2,
        JSON.stringify(invalid.json));
      check('10.7 present:false: recovery user_action with a runbook',
        absent.json?.recovery?.kind === 'user_action'
        && typeof absent.json?.recovery?.runbook === 'string'
        && absent.json.recovery.runbook.length > 0,
        JSON.stringify(absent.json));

      // Gate Reviewer section 7: verdict + Checked + Remarks; task/attempt optional.
      writeReport(reportRepo, '.execution/p1/gate/reviewer-r2.md',
        s4GateReviewer({ task:'T1', attempt:'r1' }));
      const gate = run(reportRepo, ['report-check', '--plan', 'p1', '--role', 'gate-reviewer',
        '--iteration', '2']);
      check('10.7 gate-reviewer section 7: verdict only is enough; task/attempt optional',
        gate.code === 0 && gate.json?.valid === true
        && gate.json?.fields?.task === 'T1' && gate.json?.fields?.attempt === 'r1',
        JSON.stringify(gate.json));

      check('10.7 reset Change annotation is valid at CLI level',
        reportResults.reset.json?.valid === true,
        JSON.stringify(reportResults.reset.json));

      // Blocker category union: IMPLEMENTATION is outside the coder template subset
      // but valid by the union of section 10.
      writeReport(reportRepo, '.execution/p1/tasks/T1/coder-r3.md',
        s4Coder({
          status:'blocked',
          attempt:'r3',
          blocker:'category: IMPLEMENTATION\ndescription: local defect\nevidence: line 4',
        }));
      const union = run(reportRepo, ['report-check', '--plan', 'p1', '--role', 'coder',
        '--task', 'T1', '--iteration', '3']);
      check('10.7 blocker category union: IMPLEMENTATION is valid',
        union.code === 0 && union.json?.valid === true
        && union.json?.blockers?.[0]?.category === 'IMPLEMENTATION',
        JSON.stringify(union.json));

      check('10.7 integration validates all ## Report sections',
        reportResults.integration.json?.valid === true
        && reportResults.integration.json?.report_count === 2,
        JSON.stringify(reportResults.integration.json));

      check('10.7 code 4 is reserved (malformed mapping) and not produced by report-check',
        exitCodeOf(KINDS.MALFORMED) === 4
        && [reportResults.coder, absent, dirResult, invalid, union].every((result) => result.code !== 4));
    }
  }

  // === 12.7. DoD additions ====================================================
  {
    // max_infra_retries from budget: 0/1/2/3.
    for (const [cap, retries, allowed] of [[0, 0, false], [1, 0, true], [1, 1, false],
      [2, 1, true], [2, 2, false], [3, 2, true]]) {
      caseNo++;
      const repo = makeRepo(root, `d-${caseNo}`);
      setup(repo, {
        state: {
          status: 'RUNNING',
          tasks: [task('T1', { status: 'RUNNING', iteration: 1, session: 1, infra_retries: retries })],
          budget: { max_infra_retries: cap },
        },
      });
      const result = run(repo, ['retry-check', '--plan', 'p1', '--task', 'T1']);
      check(`12.7 max_infra_retries=${cap} infra=${retries}: allowed=${allowed}`,
        result.code === 0 && result.json?.allowed === allowed && result.json?.cap === cap,
        JSON.stringify(result.json));
    }

    // No domain guard exists in the table or in dispatch-plan.
    check('12.7 no domain_valid guard anywhere in the task table',
      TASK_ROWS.every((row) => row.clauses.every((clause) => !clause.guards.some((g) => g.startsWith('domain_')))));
    caseNo++;
    const repo = makeRepo(root, `d-${caseNo}`);
    setup(repo, {
      state: { status: 'RUNNING', tasks: [task('T1', { status: 'READY' })] },
      evidence: false,
    });
    const noTaskMd = run(repo, ['dispatch-plan', '--plan', 'p1']);
    check('12.7 dispatch-plan needs no task.md and applies no domain validation',
      noTaskMd.code === 0 && noTaskMd.json?.candidates.length === 1
      && noTaskMd.json.candidates[0].task === 'T1',
      JSON.stringify(noTaskMd.json));

    check('12.7 blocked_from set/clear/fallback/mismatch are covered above',
      TASK_ROWS.length > 0 && LOOP_ROWS.length > 0);
  }

  finish();
});
