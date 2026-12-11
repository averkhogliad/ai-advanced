#!/usr/bin/env node
/**
 * Smoke test for scripts/dev-loop-report.mjs.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-5.md, section 7 (fixtures 1-15)
 * and section 12.5. Every fixture lives in a throwaway directory/git repository
 * under the OS temp dir; the test never acts on a real project or a real
 * `.execution/`.
 *
 * Run: node scripts/dev-loop-report.smoke.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  check, finish, tmpFixture, cli,
} from './lib/smoke-harness.mjs';
import { ITEM_RE, EVENT_MAP, EVENT_NAMES } from './lib/render.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(SCRIPT_DIR, 'dev-loop-report.mjs');
const fsScript = path.join(SCRIPT_DIR, 'dev-loop-fs.mjs');
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..');
const OLD = '2020-01-01T00:00:00Z';
const LOG_TS = '2026-12-10T10:00:00Z';
const HB = '2026-12-10T09:58:12Z';
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function run(repo, args, opts = {}) {
  return cli([...args, '--repo', repo], script, { cwd: repo, ...opts });
}

function runFs(repo, args) {
  return cli([...args, '--repo', repo], fsScript, { cwd: repo });
}

function git(repo, args) {
  return spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function makeRepo(root, name, commit = true) {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  let res = git(repo, ['init', '-q', '-b', 'main']);
  if (res.status !== 0) {
    res = git(repo, ['init', '-q']);
    if (res.status !== 0) throw new Error(`git init failed: ${res.stderr.trim()}`);
  }
  if (commit) {
    res = spawnSync('git', [
      '-c', 'user.email=smoke@example.invalid', '-c', 'user.name=Smoke',
      'commit', '--allow-empty', '-q', '-m', 'init',
    ], { cwd: repo, encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`git commit failed: ${res.stderr.trim()}`);
  }
  return repo;
}

function planDir(repo, plan) {
  const dir = path.join(repo, '.execution', plan);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function statePath(repo, plan) {
  return path.join(repo, '.execution', plan, 'state.yaml');
}

function logPath(repo, plan) {
  return path.join(repo, '.execution', plan, 'log.md');
}

function yv(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.join(', ')}]`;
  return String(value);
}

function renderTask(task) {
  const rows = [
    ['id', task.id], ['title', task.title ?? `Task ${task.id}`], ['status', task.status ?? 'PENDING'],
    ['iteration', task.iteration ?? 0], ['session', task.session ?? 0],
    ['infra_retries', task.infra_retries ?? 0], ['branch', task.branch ?? null],
    ['worktree', task.worktree ?? null], ['depends_on', task.depends_on ?? []],
    ['areas', task.areas ?? []], ['resets', task.resets ?? []], ['agent', task.agent ?? null],
  ];
  return rows.map(([key, value], index) => `${index === 0 ? '  - ' : '    '}${key}: ${yv(value)}\n`);
}

function renderBlocker(blocker) {
  const rows = [
    ['id', blocker.id], ['task', blocker.task ?? 'loop'], ['category', blocker.category ?? 'EXTERNAL'],
    ['description', blocker.description ?? 'blocked'], ['reported_by', blocker.reported_by ?? 'reviewer'],
    ['event_id', blocker.event_id ?? 1], ['since', blocker.since ?? OLD],
  ];
  return rows.map(([key, value], index) => `${index === 0 ? '  - ' : '    '}${key}: ${yv(value)}\n`);
}

function stateText(opts = {}) {
  const o = {
    plan: 'p1', status: 'RUNNING', pausedFrom: null, blockedFrom: null, last: 1, updated: OLD,
    heartbeatTimeout: 7, tasks: [], blockers: [], executionDir: null, worktreesRoot: null,
    includeBlockedFrom: true,
  };
  Object.assign(o, opts);
  const lines = [
    'version: 1',
    `plan_id: ${o.plan}`,
    `status: ${o.status}`,
    `paused_from: ${yv(o.pausedFrom)}`,
  ];
  if (o.includeBlockedFrom) lines.push(`blocked_from: ${yv(o.blockedFrom)}`);
  lines.push(
    'plan_version: 1',
    'planning_provider: builtin',
    'planning_ref: null',
    'plan_base: null',
    'precondition_cycles: []',
    'integration:',
    '  strategy: squash',
    '  remote: null',
    'git_templates:',
    '  task_branch: exec/{{task-id}}-r{{iteration}}',
    '  integration_subject: "[<task-id>] <title>"',
    '  finalization_subject: "[<plan-id>] Final integration of execution cycle"',
    `working_branch: exec/${o.plan}`,
    'base_branch: main',
    `worktrees_root: ${yv(o.worktreesRoot ?? `/tmp/${o.plan}`)}`,
    `execution_dir: ${yv(o.executionDir ?? `/repo/.execution/${o.plan}`)}`,
    `last_applied_event_id: ${o.last}`,
    `updated: ${o.updated}`,
    'budget:',
    '  max_parallel: 3',
    '  max_iterations_per_task: 15',
    '  max_gate_rounds: 3',
    '  gate_rounds_used: 0',
  );
  if (o.heartbeatTimeout !== null && o.heartbeatTimeout !== undefined) {
    lines.push(`  heartbeat_timeout_min: ${o.heartbeatTimeout}`);
  } else {
    lines.push('  heartbeat_timeout_min: null');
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
  fs.writeFileSync(path.join(repo, '.execution', 'index.md'), lines.length ? `${lines.join('\n')}\n` : '');
}

function indexLine(plan, status, completed = '-') {
  return `${plan} | ${status} | exec/${plan} | ${OLD} | ${completed}`;
}

function writeMicro(repo, plan, task, stem, session, body) {
  const dir = path.join(repo, '.execution', plan, 'tasks', task);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${stem}-s${session}.state.yaml`),
    `role: ${stem.split('-')[0]}\nattempt: r1\nsession: ${session}\nstatus: running\n`
    + `current_step: ${body.currentStep ?? 'working'}\nlast_heartbeat: ${body.heartbeat ?? HB}\n`
    + 'iteration: 1\nbranch: exec/T1-r1\nworktree: /tmp/wt\n');
}

function writeDispatch(repo, plan, task, stem, session) {
  const dir = path.join(repo, '.execution', plan, 'tasks', task);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'dispatch.json'),
    JSON.stringify({ at: LOG_TS, stem, session }) + '\n');
}

function writeConfig(repo, text) {
  fs.mkdirSync(path.join(repo, 'dev-loop'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'dev-loop', 'config.yaml'), text);
}

function setupIndex(repo, plan, status = 'RUNNING') {
  writeIndex(repo, [indexLine(plan, status)]);
}

function lineCount(text, prefix) {
  return text.split(/\r?\n/).filter((line) => line.startsWith(prefix)).length;
}

function lastLine(res) {
  const lines = String(res.stdout ?? '').trim().split(/\r?\n/).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
}

/**
 * Independent source for F5: parse the mandatory-events table of
 * commands/index.md. The action cell is taken as the last cell so a `|` inside
 * the When column (e.g. `done\|failed\|blocked`) cannot shift it.
 */
function parseNotificationDoc() {
  const file = path.resolve(SCRIPT_DIR, '..', 'commands', 'index.md');
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const map = new Map();
  let inTable = false;
  for (const line of lines) {
    if (!inTable) {
      if (line.trim() === '| Event | When | Action required |') inTable = true;
      continue;
    }
    if (!line.startsWith('|')) break;
    if (/^\|\s*-{3}/.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map((value) => value.trim());
    if (cells.length < 3) continue;
    const eventCell = cells[0];
    const action = cells[cells.length - 1].replace(/\\\|/g, '|');
    for (const event of eventCell.split('/').map((value) => value.trim())) {
      if (event !== '') map.set(event, action);
    }
  }
  return map;
}

tmpFixture('dev-loop-report-smoke-', (root) => {
  // --- 1. full RUNNING cycle ------------------------------------------------
  {
    const repo = makeRepo(root, 's1');
    const plan = 'st1';
    const base = path.join(root, 's1-wt');
    writeConfig(repo, `git:\n  worktrees_root: ${base}\n`);
    const resolved = runFs(repo, ['root-resolve', '--plan', plan]);
    const rootPath = resolved.json?.root;
    check('1. root-resolve prepared a real cycle root', resolved.code === 0 && typeof rootPath === 'string',
      JSON.stringify(resolved.json));
    const wt = {};
    for (const [task, iteration] of [['t3', 1], ['t4', 1], ['t5', 2], ['t6', 1]]) {
      const added = runFs(repo, ['worktree-add', '--plan', plan, '--task', task, '--iteration', String(iteration)]);
      check(`1. worktree-add ${task}`, added.code === 0 && typeof added.json?.path === 'string',
        JSON.stringify(added.json));
      wt[task] = added.json?.path;
    }
    const tasks = [
      { id: 't1', status: 'PENDING' },
      { id: 't2', status: 'READY' },
      {
        id: 't3', status: 'RUNNING', iteration: 1, session: 1, branch: 'exec/t3-r1',
        worktree: wt.t3, agent: 'backend', areas: ['src/auth'],
      },
      {
        id: 't4', status: 'REVIEW', iteration: 1, session: 1, branch: 'exec/t4-r1',
        worktree: wt.t4, agent: 'backend', areas: ['src/auth'],
      },
      {
        id: 't5', status: 'REWORK', iteration: 2, session: 1, branch: 'exec/t5-r2',
        worktree: wt.t5, agent: 'backend', areas: ['src/auth'],
      },
      {
        id: 't6', status: 'INTEGRATION', iteration: 1, session: 1, branch: 'exec/t6-r1',
        worktree: wt.t6, agent: 'backend', areas: ['src/auth'],
      },
      { id: 't7', status: 'DONE', iteration: 1, session: 1, branch: 'exec/t7-r1', agent: 'backend' },
      { id: 't8', status: 'BLOCKED', iteration: 1, session: 1, agent: 'backend' },
    ];
    writeState(repo, stateText({
      plan,
      status: 'RUNNING',
      last: 15,
      worktreesRoot: rootPath,
      executionDir: path.join(repo, '.execution', plan),
      tasks,
      blockers: [
        {
          id: 'B1', task: 't8', category: 'EXTERNAL', description: 'no access',
          reported_by: 'coder', event_id: 14, since: LOG_TS,
        },
        {
          id: 'B2', task: 'loop', category: 'PLAN', description: 'scope gap',
          reported_by: 'reviewer', event_id: 15, since: LOG_TS,
        },
      ],
    }), plan);
    writeLog(repo, Array.from({ length: 15 }, (_, index) => logLine(
      index + 1, 'loop', 'TRANSITION', index === 14 ? 'final step' : `step ${index + 1}`,
    )), plan);
    setupIndex(repo, plan, 'RUNNING');
    writeDispatch(repo, plan, 't3', 'coder-r1', 1);
    writeMicro(repo, plan, 't3', 'coder-r1', 1, { currentStep: 'implementing', heartbeat: HB });
    writeDispatch(repo, plan, 't4', 'reviewer-r1', 1);
    writeMicro(repo, plan, 't4', 'reviewer-r1', 1, { currentStep: 'reviewing', heartbeat: HB });
    writeMicro(repo, plan, 't5', 'coder-r2', 1, { currentStep: 'rework', heartbeat: HB });
    writeMicro(repo, plan, 't6', 'integration', 1, { currentStep: 'merging', heartbeat: HB });

    const res = run(repo, ['status', '--plan', plan]);
    const text = res.stdout.replace(/\r\n/g, '\n');
    check('1. status: exit 0', res.code === 0, JSON.stringify(res.json));
    check('1. status: header status line',
      text.includes(`status: RUNNING | plan_version: 1 | gate_rounds_used: 0 | paused_from: null | updated: ${OLD}`));
    const headings = [
      '## Dev Loop status — st1', '### Tasks', '### Active agents', '### Blockers',
      '### Last 10 events (log.md)', '### Git', '### fs-check',
    ];
    const positions = headings.map((heading) => text.indexOf(heading));
    check('1. status: sections in canonical order',
      positions.every((position) => position >= 0)
      && positions.every((position, index) => index === 0 || position > positions[index - 1]),
      JSON.stringify(positions));
    check('1. status: progress table header', text.includes(
      '| ID | status | iteration | session | agent | current_step | last_heartbeat |\n'
      + '|---|---|---|---|---|---|---|',
    ));
    check('1. status: PENDING row has N/A columns',
      text.includes('| t1 | PENDING | - | - | - | - | - |'));
    check('1. status: RUNNING row uses dispatch micro-state',
      text.includes(`| t3 | RUNNING | 1 | 1 | backend | implementing | ${HB} |`));
    check('1. status: REVIEW row uses dispatch micro-state',
      text.includes(`| t4 | REVIEW | 1 | 1 | backend | reviewing | ${HB} |`));
    check('1. status: active agents include the running task session',
      text.includes('| coder-r1 | 1 | running | implementing |')
      && !text.includes('| reviewer-r1 | 1 | running |'),
      text.slice(text.indexOf('### Active agents'), text.indexOf('### Blockers')));
    check('1. status: blockers table contains task and loop blockers',
      text.includes('| B1 | t8 | EXTERNAL | no access | coder |')
      && text.includes('| B2 | loop | PLAN | scope gap | reviewer |'));
    check('1. status: log tail keeps exactly 10 rows',
      lineCount(text, '| ') > 0
      && (text.match(/^\| \d+ \| 2026-12-10T10:00:00Z \| loop \| TRANSITION \|/gm) || []).length === 10);
    check('1. status: tail starts at event 6 and ends at 15',
      text.includes('| 6 | 2026-12-10T10:00:00Z | loop | TRANSITION | step 6 |')
      && text.includes('| 15 | 2026-12-10T10:00:00Z | loop | TRANSITION | final step |'));
    check('1. status: git facts from the real repo',
      text.includes('working branch: exec/st1 | base branch: main')
      && text.includes(`@ exec/t3-r1`) && text.includes(`@ exec/t4-r1`));
    check('1. status: fs-check ok', text.includes('### fs-check\nok: no violations'));
    const noPlan = run(repo, ['status']);
    check('1. status: one lane holder resolves the cycle without --plan',
      noPlan.code === 0
      && noPlan.stdout.includes('## Dev Loop status — st1')
      && noPlan.stdout.includes('### Tasks')
      && !noPlan.stdout.includes('### Parked PLANNED cycles'), noPlan.stdout);
  }

  // --- 2. active batch: batch block first, then the item cycle ---------------
  {
    const repo = makeRepo(root, 's2');
    const plan = 'bt1';
    const batch = `version: 1
batch_id: b2
status: RUNNING
paused_from: null
source: builtin-backlog
integration_strategy: squash
on_item_failure: continue
updated: ${OLD}
items:
  - id: CH-101
    title: First
    statement: first statement
    status: PENDING
    requires: []
    plan_id: ~
    result: ~
  - id: CH-102
    title: Second
    statement: second statement
    status: RUNNING
    requires: [CH-101]
    plan_id: ${plan}
    result: ~
  - id: CH-103
    title: Third
    statement: third statement
    status: DONE
    requires: []
    plan_id: bt-done
    result: a1b2c3 (base)
  - id: CH-104
    title: Fourth
    statement: fourth statement
    status: BLOCKED
    requires: []
    plan_id: bt-blocked
    result: external access
`;
    fs.mkdirSync(path.join(repo, '.execution'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.execution', 'batch.yaml'), batch);
    writeState(repo, stateText({
      plan,
      last: 2,
      executionDir: path.join(repo, '.execution', plan),
      tasks: [{ id: 'T1', status: 'PENDING' }],
    }), plan);
    writeLog(repo, [logLine(1, 'loop', 'READINESS_PASSED'), logLine(2, 'loop', 'APPROVAL')], plan);
    writeIndex(repo, [indexLine(plan, 'RUNNING')]);

    const res = run(repo, ['status']);
    const text = res.stdout.replace(/\r\n/g, '\n');
    check('2. status: exit 0', res.code === 0, JSON.stringify(res.json));
    check('2. status: batch header and queue line',
      text.includes('batch b2 — RUNNING | source: builtin-backlog | integration_strategy: squash | on_item_failure: continue')
      && text.includes('queue: done 1 / blocked 1 / pending 1 of 4; next: CH-101 (pos 1/4)'));
    check('2. status: per-item table',
      text.includes('| CH-104 | Fourth | BLOCKED | bt-blocked | external access |')
      && text.includes('| CH-102 | Second | RUNNING | bt1 | - |'));
    check('2. status: batch block precedes the full cycle block',
      text.indexOf('### Batch') >= 0 && text.indexOf('### Batch') < text.indexOf('### Tasks')
      && text.startsWith('## Dev Loop status — bt1'));
  }

  // --- 3. parked PLANNED + completed + archived ------------------------------
  {
    const repo = makeRepo(root, 's3');
    for (const plan of ['pk1', 'pk2']) {
      writeState(repo, stateText({
        plan,
        status: 'PLANNED',
        last: 0,
        executionDir: path.join(repo, '.execution', plan),
        tasks: [],
      }).replace('plan_version: 1', plan === 'pk1' ? 'plan_version: 2' : 'plan_version: 1')
        .replace('planning_ref: null', plan === 'pk1' ? 'planning_ref: change-1' : 'planning_ref: null')
        .replace('precondition_cycles: []', plan === 'pk1' ? 'precondition_cycles: [pc1, pc2]' : 'precondition_cycles: []'),
      plan);
    }
    writeIndex(repo, [
      indexLine('pk1', 'PLANNED'),
      indexLine('pk2', 'PLANNED'),
      indexLine('cp1', 'COMPLETED', '2026-12-01T10:00:00Z'),
    ]);
    fs.mkdirSync(path.join(repo, '.execution', 'batch-history'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.execution', 'batch-history', 'b-arch.yaml'), `version: 1
batch_id: b-arch
status: COMPLETED
paused_from: null
source: file:queue.yaml
integration_strategy: squash
on_item_failure: continue
updated: 2026-12-02T10:00:00Z
items:
  - id: CH-1
    title: One
    statement: one
    status: DONE
    requires: []
    plan_id: q1
    result: a1b2c3
  - id: CH-2
    title: Two
    statement: two
    status: DONE
    requires: []
    plan_id: q2
    result: d4e5f6
`);
    fs.writeFileSync(path.join(repo, '.execution', 'batch-history', 'b-bad.yaml'), 'version: 2\nbatch_id: b-bad\n');

    const res = run(repo, ['status']);
    const text = res.stdout.replace(/\r\n/g, '\n');
    check('3. status: parked listing exit 0', res.code === 0, JSON.stringify(res.json));
    check('3. status: parked table reads state fields',
      text.includes('| pk1 | 2 | change-1 | pc1, pc2 |')
      && text.includes('| pk2 | 1 | - | - |'));
    check('3. status: completed table', text.includes('| cp1 | 2026-12-01T10:00:00Z |'));
    check('3. status: archived batch row', text.includes('| b-arch | 2026-12-02T10:00:00Z | 2 |'));
    check('3. status: unreadable archive is a fact line',
      text.includes('(b-bad (unreadable: version_unknown))'));
    check('3. status: no cycle sections in parked mode',
      !text.includes('### Tasks') && !text.includes('### Git') && !text.includes('### fs-check'));
  }

  // --- 4. active batch, no lane holder --------------------------------------
  {
    const repo = makeRepo(root, 's4');
    fs.mkdirSync(path.join(repo, '.execution'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.execution', 'batch.yaml'), `version: 1
batch_id: b4
status: PAUSED
paused_from: RUNNING
source: builtin-backlog
integration_strategy: squash
on_item_failure: continue
updated: ${OLD}
items:
  - id: CH-201
    title: Queued
    statement: queued
    status: PENDING
    requires: []
    plan_id: ~
    result: ~
`);
    writeState(repo, stateText({
      plan: 'pk4',
      status: 'PLANNED',
      last: 0,
      executionDir: path.join(repo, '.execution', 'pk4'),
      tasks: [],
    }), 'pk4');
    writeIndex(repo, [indexLine('pk4', 'PLANNED')]);
    const res = run(repo, ['status']);
    const text = res.stdout.replace(/\r\n/g, '\n');
    check('4. status: batch + parked listing',
      res.code === 0 && text.includes('### Batch') && text.includes('### Parked PLANNED cycles')
      && text.includes('| pk4 | 1 | - | - |') && !text.includes('### Tasks'));
  }

  // --- 5. refusals of status ------------------------------------------------
  {
    const repo = makeRepo(root, 's5a');
    writeState(repo, stateText({ plan: 'p1', last: 1 }).replace('version: 1', 'version: 2'));
    const badState = run(repo, ['status', '--plan', 'p1']);
    check('5. status: version 2 is malformed', badState.code === 4 && badState.json?.reason === 'version_unknown',
      JSON.stringify(badState.json));
  }
  {
    const repo = makeRepo(root, 's5b');
    writeIndex(repo, ['broken line']);
    const badIndex = run(repo, ['status']);
    check('5. status: a broken index line is malformed', badIndex.code === 4 && badIndex.json?.reason === 'bad_line',
      JSON.stringify(badIndex.json));
  }
  {
    const repo = makeRepo(root, 's5c');
    const missing = run(repo, ['status', '--plan', 'missing']);
    check('5. status: unknown --plan is no_state', missing.code === 2 && missing.json?.reason === 'no_state');
  }
  {
    const repo = makeRepo(root, 's5d');
    writeIndex(repo, [indexLine('a1', 'RUNNING'), indexLine('a2', 'GATE')]);
    const ambiguous = run(repo, ['status']);
    check('5. status: >1 lane holder is lane_ambiguous',
      ambiguous.code === 2 && ambiguous.json?.reason === 'lane_ambiguous', JSON.stringify(ambiguous.json));
  }
  {
    // F1: PLANNING-origin BLOCKED is not a dev-lane holder.
    const repo = makeRepo(root, 's5f1a');
    writeState(repo, stateText({
      plan: 'a1', status: 'RUNNING', last: 1,
      executionDir: path.join(repo, '.execution', 'a1'), tasks: [],
    }), 'a1');
    writeState(repo, stateText({
      plan: 'b1', status: 'BLOCKED', blockedFrom: 'PLANNING', last: 1,
      executionDir: path.join(repo, '.execution', 'b1'), tasks: [],
    }), 'b1');
    writeIndex(repo, [indexLine('a1', 'RUNNING'), indexLine('b1', 'BLOCKED')]);
    const status = run(repo, ['status']);
    check('F1. status: RUNNING + BLOCKED(PLANNING) is not lane_ambiguous',
      status.code === 0 && status.stdout.includes('## Dev Loop status — a1')
      && status.stdout.includes('### Tasks') && !status.stdout.includes('— b1'),
      status.stdout);
    const rejected = run(repo, ['exec-rejected', '--plan', 'b1']);
    check('F1. exec-rejected: BLOCKED(PLANNING) is not_lane_holder',
      rejected.code === 2 && rejected.json?.reason === 'not_lane_holder', JSON.stringify(rejected.json));
  }
  {
    // F1: dev-origin BLOCKED holds the dev lane.
    const repo = makeRepo(root, 's5f1b');
    writeState(repo, stateText({
      plan: 'b2', status: 'BLOCKED', blockedFrom: 'RUNNING', last: 1,
      executionDir: path.join(repo, '.execution', 'b2'), tasks: [],
    }), 'b2');
    writeIndex(repo, [indexLine('b2', 'BLOCKED')]);
    const status = run(repo, ['status']);
    check('F1. status: BLOCKED(RUNNING) is the dev-lane holder',
      status.code === 0 && status.stdout.includes('## Dev Loop status — b2')
      && status.stdout.includes('### Tasks'), status.stdout);
    const rejected = run(repo, ['exec-rejected', '--plan', 'b2']);
    check('F1. exec-rejected: BLOCKED(RUNNING) is accepted',
      rejected.code === 0 && rejected.stdout.startsWith('LOOP b2 | BLOCKED | EXEC_REJECTED'));
  }
  {
    // F1 fallback: no blocked_from field -> last log <STATUS>→BLOCKED.
    const repo = makeRepo(root, 's5f1c');
    writeState(repo, stateText({
      plan: 'b3', status: 'BLOCKED', includeBlockedFrom: false, last: 1,
      executionDir: path.join(repo, '.execution', 'b3'), tasks: [],
    }), 'b3');
    writeLog(repo, [logLine(1, 'loop', 'TRANSITION', 'RUNNING→BLOCKED')], 'b3');
    writeIndex(repo, [indexLine('b3', 'BLOCKED')]);
    const rejected = run(repo, ['exec-rejected', '--plan', 'b3']);
    check('F1. exec-rejected: legacy BLOCKED origin falls back to the log',
      rejected.code === 0 && rejected.stdout.startsWith('LOOP b3 | BLOCKED | EXEC_REJECTED'),
      JSON.stringify(rejected.json));
    const planning = makeRepo(root, 's5f1d');
    writeState(planning, stateText({
      plan: 'b4', status: 'BLOCKED', includeBlockedFrom: false, last: 1,
      executionDir: path.join(planning, '.execution', 'b4'), tasks: [],
    }), 'b4');
    writeLog(planning, [logLine(1, 'loop', 'TRANSITION', 'PLANNING→BLOCKED')], 'b4');
    writeIndex(planning, [indexLine('b4', 'BLOCKED')]);
    const planningReject = run(planning, ['exec-rejected', '--plan', 'b4']);
    check('F1. exec-rejected: PLANNING-origin log fallback is not_lane_holder',
      planningReject.code === 2 && planningReject.json?.reason === 'not_lane_holder');
  }
  {
    const repo = makeRepo(root, 's5e');
    writeState(repo, stateText({
      plan: 'p5e',
      last: 1,
      executionDir: '/wrong/execution/dir',
      tasks: [],
    }), 'p5e');
    const violations = run(repo, ['status', '--plan', 'p5e']);
    check('5. status: fs-check violations are rendered, exit 0',
      violations.code === 0 && violations.stdout.includes('violations: ')
      && violations.stdout.includes('execution_dir in state.yaml is not'), violations.stdout);
  }
  {
    const repo = makeRepo(root, 's5f');
    writeState(repo, stateText({
      plan: 'p5f',
      last: 1,
      executionDir: path.join(repo, '.execution', 'p5f'),
      tasks: [],
    }), 'p5f');
    const copy = path.join(root, 's5f-skill');
    fs.mkdirSync(copy, { recursive: true });
    fs.copyFileSync(script, path.join(copy, 'dev-loop-report.mjs'));
    fs.cpSync(path.join(SCRIPT_DIR, 'lib'), path.join(copy, 'lib'), { recursive: true });
    const broken = cli(['status', '--plan', 'p5f', '--repo', repo], path.join(copy, 'dev-loop-report.mjs'), { cwd: repo });
    check('5. status: fs-check spawn failure is exit 3 spawn_failed',
      broken.code === 3 && broken.json?.reason === 'spawn_failed', JSON.stringify(broken.json));
  }
  {
    // F4: git itself cannot start -> failure, not a silent "(n/a)".
    const repo = makeRepo(root, 's5g');
    writeState(repo, stateText({
      plan: 'p5g', last: 1,
      executionDir: path.join(repo, '.execution', 'p5g'), tasks: [],
    }), 'p5g');
    const emptyPath = path.join(root, 's5g-empty-path');
    fs.mkdirSync(emptyPath, { recursive: true });
    const env = { ...process.env, PATH: emptyPath, Path: emptyPath };
    const spawnFail = run(repo, ['status', '--plan', 'p5g'], { env });
    check('F4. status: git spawn error is exit 3 spawn_failed',
      spawnFail.code === 3 && spawnFail.json?.reason === 'spawn_failed', JSON.stringify(spawnFail.json));
  }
  {
    // F4: a directory that is not a repository stays a rendered fact.
    const repo = path.join(root, 's5g-nongit');
    fs.mkdirSync(repo, { recursive: true });
    writeState(repo, stateText({
      plan: 'p5n', last: 1,
      executionDir: path.join(repo, '.execution', 'p5n'), tasks: [],
    }), 'p5n');
    const res = run(repo, ['status', '--plan', 'p5n']);
    check('F4. status: non-repository renders (n/a), exit 0',
      res.code === 0 && res.stdout.includes('(n/a: not a git repo)')
      && res.stdout.includes('(not_a_repo — '), res.stdout);
  }

  // --- 6. read-only ---------------------------------------------------------
  {
    const repo = makeRepo(root, 's6');
    const plan = 'p6';
    const base = path.join(root, 's6-wt');
    writeConfig(repo, `git:\n  worktrees_root: ${base}\n`);
    runFs(repo, ['root-resolve', '--plan', plan]);
    const added = runFs(repo, ['worktree-add', '--plan', plan, '--task', 'T1', '--iteration', '1']);
    writeState(repo, stateText({
      plan,
      last: 1,
      worktreesRoot: added.json?.root ?? path.join(base, plan),
      executionDir: path.join(repo, '.execution', plan),
      tasks: [{
        id: 'T1', status: 'RUNNING', iteration: 1, session: 1,
        branch: 'exec/T1-r1', worktree: added.json?.path, agent: 'backend',
      }],
    }), plan);
    writeLog(repo, [logLine(1, 'loop', 'TRANSITION')], plan);
    writeDispatch(repo, plan, 'T1', 'coder-r1', 1);
    writeMicro(repo, plan, 'T1', 'coder-r1', 1, { currentStep: 'working' });

    const snapshot = () => {
      const map = {};
      const walk = (dir) => {
        for (const name of fs.readdirSync(dir).sort()) {
          const file = path.join(dir, name);
          const stat = fs.statSync(file);
          if (stat.isDirectory()) {
            map[`${file}/`] = { mtimeMs: stat.mtimeMs };
            walk(file);
          } else {
            map[file] = {
              mtimeMs: stat.mtimeMs,
              size: stat.size,
              hash: fs.readFileSync(file).toString('base64'),
            };
          }
        }
      };
      walk(repo);
      return map;
    };
    const before = snapshot();
    run(repo, ['status', '--plan', plan]);
    run(repo, ['status']);
    run(repo, ['notify', '--event', 'TASK_STARTED', '--plan', plan, '--line', 'started']);
    run(repo, ['progress-table', '--plan', plan]);
    run(repo, ['exec-rejected', '--plan', plan]);
    const after = snapshot();
    check('6. read-only: whole fixture repo bytes and mtimes unchanged',
      JSON.stringify(before) === JSON.stringify(after));
  }
  {
    const repo = makeRepo(root, 's6empty');
    const res = run(repo, ['status']);
    check('6. read-only: an empty repo does not create .execution',
      res.code === 0 && !fs.existsSync(path.join(repo, '.execution')), res.stdout);
  }

  // --- 7. every event of the canonical table --------------------------------
  {
    const repo = makeRepo(root, 's7');
    writeState(repo, stateText({ plan: 'p1', last: 1, tasks: [] }));
    writeIndex(repo, [indexLine('p1', 'RUNNING')]);
    const docMap = parseNotificationDoc();
    check('7. doc: commands/index.md lists 23 events', docMap.size === 23, String(docMap.size));
    const drift = [];
    for (const [event, action] of docMap) {
      const spec = EVENT_MAP[event];
      const expectedSubject = event.startsWith('BATCH_') || event.startsWith('ITEM_') ? 'batch' : 'plan';
      if (!spec || spec.action !== action || spec.subject !== expectedSubject) drift.push(event);
    }
    check('7. EVENT_MAP matches commands/index.md 1:1 (23 pairs)',
      drift.length === 0 && EVENT_NAMES.length === docMap.size
      && EVENT_NAMES.every((event) => docMap.has(event)), drift.join(', '));
    let allOk = true;
    for (const [event, action] of docMap) {
      const expectedSubject = event.startsWith('BATCH_') || event.startsWith('ITEM_') ? 'batch' : 'plan';
      const args = expectedSubject === 'batch'
        ? ['notify', '--event', event, '--batch', 'b1', '--status', 'RUNNING', '--line', `essence ${event}`]
        : ['notify', '--event', event, '--plan', 'p1', '--status', 'RUNNING', '--line', `essence ${event}`];
      const res = run(repo, args);
      const id = expectedSubject === 'batch' ? 'b1' : 'p1';
      const ok = res.code === 0
        && res.stdout.split(/\r?\n/)[0] === `LOOP ${id} | RUNNING | ${event}`
        && res.stdout.includes(`\nessence ${event}\n`)
        && res.stdout.includes(`Action required: ${action}\n`);
      if (!ok) {
        allOk = false;
        check(`7. notify ${event}`, false, res.stdout);
      }
    }
    check('7. notify: all 23 events render header, essence and doc Action required', allOk);
  }

  // --- 8. notify overrides, batch header, ETA config/overrides --------------
  {
    const repo = makeRepo(root, 's8');
    writeState(repo, stateText({
      plan: 'p1', last: 1, heartbeatTimeout: 12,
      tasks: [{ id: 'T1', status: 'RUNNING', iteration: 1, session: 1, agent: 'backend' }],
    }));
    writeDispatch(repo, 'p1', 'T1', 'coder-r1', 1);
    writeMicro(repo, 'p1', 'T1', 'coder-r1', 1, { currentStep: 'working' });

    const implicit = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--plan', 'p1', '--line', 'started',
    ]);
    check('8. notify: --status omitted reads state.yaml',
      implicit.code === 0 && implicit.stdout.startsWith('LOOP p1 | RUNNING | TASK_STARTED'));
    check('8. notify: no ETA/progress without --eta/--with-progress',
      implicit.code === 0 && !implicit.stdout.includes('Ближайший автоаудит')
      && !implicit.stdout.includes('| ID | status |'));

    const override = run(repo, [
      'notify', '--event', 'TASK_BLOCKED', '--plan', 'p1', '--status', 'RUNNING',
      '--line', 'blocked on access', '--action-required', 'decide on access',
    ]);
    check('8. notify: --action-required replaces the default',
      override.code === 0 && override.stdout.includes('Action required: decide on access')
      && !override.stdout.includes('yes on PLAN/EXTERNAL'));

    const itemProgress = run(repo, [
      'notify', '--event', 'ITEM_STARTED', '--batch', 'CH-101', '--plan', 'p1', '--status', 'RUNNING',
      '--line', 'item started', '--with-progress',
    ]);
    check('8. notify: ITEM_* accepts --plan for the progress table',
      itemProgress.code === 0
      && itemProgress.stdout.includes('| ID | status | iteration | session | agent | current_step | last_heartbeat |'));
    const batchProgress = run(repo, [
      'notify', '--event', 'BATCH_STARTED', '--batch', 'b1', '--plan', 'p1', '--status', 'RUNNING',
      '--line', 'batch started', '--with-progress',
    ]);
    check('8. notify: BATCH_* ignores --with-progress',
      batchProgress.code === 0 && !batchProgress.stdout.includes('| ID | status |'));

    const etaDefault = run(repo, [
      'notify', '--event', 'ATTEMPT_COMPLETE', '--plan', 'p1', '--line', 'done', '--eta',
    ]);
    check('8. ETA: defaults 75/25/300 and heartbeat from state budget',
      etaDefault.code === 0
      && etaDefault.stdout.includes('poll_interval_sec = 75 c')
      && etaDefault.stdout.includes('max_poll_lifetime_min = 25 мин')
      && etaDefault.stdout.includes('≤ 300 c')
      && etaDefault.stdout.includes('stale > 12 мин')
      && etaDefault.stdout.includes('fallback 7 мин'), etaDefault.stdout);

    writeState(repo, stateText({
      plan: 'p1', last: 1, heartbeatTimeout: null, tasks: [],
    }));
    const etaFallback = run(repo, [
      'notify', '--event', 'ATTEMPT_COMPLETE', '--plan', 'p1', '--line', 'done', '--eta',
    ]);
    check('8. ETA: heartbeat fallback 7 when budget field is absent',
      etaFallback.code === 0 && etaFallback.stdout.includes('stale > 7 мин')
      && etaFallback.stdout.includes('fallback 7 мин'));

    writeConfig(repo, 'poll_interval_sec: 30\nmax_poll_lifetime_min: 10\n');
    const etaConfig = run(repo, [
      'notify', '--event', 'ATTEMPT_COMPLETE', '--plan', 'p1', '--line', 'done', '--eta',
    ]);
    check('8. ETA: config keys poll_interval_sec / max_poll_lifetime_min are read',
      etaConfig.code === 0 && etaConfig.stdout.includes('poll_interval_sec = 30 c')
      && etaConfig.stdout.includes('max_poll_lifetime_min = 10 мин'));

    const etaOverride = run(repo, [
      'notify', '--event', 'ATTEMPT_COMPLETE', '--plan', 'p1', '--line', 'done', '--eta',
      '--poll-sec', '10', '--poll-cap-min', '5',
    ]);
    check('8. ETA: --poll-sec/--poll-cap-min override config',
      etaOverride.code === 0 && etaOverride.stdout.includes('poll_interval_sec = 10 c')
      && etaOverride.stdout.includes('max_poll_lifetime_min = 5 мин'));

    writeConfig(repo, 'poll_interval_sec: 0\n');
    const etaBad = run(repo, [
      'notify', '--event', 'ATTEMPT_COMPLETE', '--plan', 'p1', '--line', 'done', '--eta',
    ]);
    check('8. ETA: a non-positive config value is malformed',
      etaBad.code === 4 && etaBad.json?.reason === 'bad_value', JSON.stringify(etaBad.json));

    check('12.2 ITEM_RE accepts CH-101 and rejects plan-like strictness only at assertId',
      ITEM_RE.test('CH-101') && !ITEM_RE.test('bad/id'));
    const upperPlan = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--plan', 'P1', '--status', 'RUNNING', '--line', 'x',
    ]);
    check('12.2 plan-id stays strict lowercase: P1 is bad_id',
      upperPlan.code === 2 && upperPlan.json?.reason === 'bad_id');
    const batchId = run(repo, [
      'notify', '--event', 'ITEM_STARTED', '--batch', 'CH-101', '--status', 'RUNNING', '--line', 'x',
    ]);
    check('12.2 batch-id CH-101 is accepted', batchId.code === 0,
      JSON.stringify(batchId.json));
  }

  // --- 9. notify refusals ---------------------------------------------------
  {
    const repo = makeRepo(root, 's9');
    writeState(repo, stateText({ plan: 'p1', last: 1, tasks: [] }));
    const unknown = run(repo, [
      'notify', '--event', 'NOPE', '--plan', 'p1', '--status', 'RUNNING', '--line', 'x',
    ]);
    check('9. notify: unknown event is refused with the allowed list',
      unknown.code === 2 && unknown.json?.reason === 'unknown_event'
      && unknown.json?.detail.includes('TASK_STARTED'));
    const noEssence = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--plan', 'p1', '--status', 'RUNNING',
    ]);
    check('9. notify: zero essence lines is missing_essence',
      noEssence.code === 2 && noEssence.json?.reason === 'missing_essence');
    const tooMany = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--plan', 'p1', '--status', 'RUNNING',
      '--line', '1', '--line', '2', '--line', '3', '--line', '4',
    ]);
    check('9. notify: four essence lines is refused', tooMany.code === 2 && tooMany.json?.reason === 'bad_value');
    const newline = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--plan', 'p1', '--status', 'RUNNING',
      '--line', 'one\ntwo',
    ]);
    check('9. notify: a line break in --line is bad_value',
      newline.code === 2 && newline.json?.reason === 'bad_value');
    const emptyStatus = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--plan', 'p1', '--status', '', '--line', 'x',
    ]);
    check('9. notify: an empty --status is bad_value',
      emptyStatus.code === 2 && emptyStatus.json?.reason === 'bad_value');
    const blankStatus = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--plan', 'p1', '--status', '   ', '--line', 'x',
    ]);
    check('9. notify: a whitespace-only --status is bad_value',
      blankStatus.code === 2 && blankStatus.json?.reason === 'bad_value');
    const pipeStatus = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--plan', 'p1', '--status', 'RUN|NING', '--line', 'x',
    ]);
    check('9. notify: a pipe in --status is bad_value',
      pipeStatus.code === 2 && pipeStatus.json?.reason === 'bad_value');
    const noPlan = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--status', 'RUNNING', '--line', 'x',
    ]);
    check('9. notify: cycle event without --plan is missing_argument',
      noPlan.code === 2 && noPlan.json?.reason === 'missing_argument');
    const noBatch = run(repo, [
      'notify', '--event', 'BATCH_STARTED', '--status', 'RUNNING', '--line', 'x',
    ]);
    check('9. notify: batch event without --batch is missing_argument',
      noBatch.code === 2 && noBatch.json?.reason === 'missing_argument');
    const batchNoProgress = run(repo, [
      'notify', '--event', 'BATCH_STARTED', '--batch', 'b1', '--status', 'RUNNING',
      '--line', 'x', '--with-progress',
    ]);
    check('9. notify: --with-progress without --plan is ignored for a batch event',
      batchNoProgress.code === 0 && !batchNoProgress.stdout.includes('| ID | status |'));
    const noStateNoStatus = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--plan', 'missing', '--line', 'x',
    ]);
    check('9. notify: no status and no state is no_state',
      noStateNoStatus.code === 2 && noStateNoStatus.json?.reason === 'no_state');
    const emptyLine = run(repo, [
      'notify', '--event', 'TASK_STARTED', '--plan', 'p1', '--status', 'RUNNING', '--line', '   ',
    ]);
    check('9. notify: an empty --line is bad_value',
      emptyLine.code === 2 && emptyLine.json?.reason === 'bad_value');
  }

  // --- 10. exec-rejected with live RUNNING ----------------------------------
  {
    const repo = makeRepo(root, 's10');
    writeState(repo, stateText({
      plan: 'p1', last: 1, heartbeatTimeout: 7,
      tasks: [{ id: 'T1', status: 'RUNNING', iteration: 1, session: 1, agent: 'backend' }],
    }));
    writeDispatch(repo, 'p1', 'T1', 'coder-r1', 1);
    writeMicro(repo, 'p1', 'T1', 'coder-r1', 1, { currentStep: 'implementing', heartbeat: HB });
    const progress = '| ID | status | iteration | session | agent | current_step | last_heartbeat |\n'
      + '|---|---|---|---|---|---|---|\n'
      + `| T1 | RUNNING | 1 | 1 | backend | implementing | ${HB} |`;
    const eta = `Ближайший автоаудит — в пределах poll_interval_sec = 75 c от текущего тика;
суммарное окно активной фазы ограничено max_poll_lifetime_min = 25 мин
(workflows/dev-loop.md STEP_02). Тихая смерть сессии обнаруживается аудитом/watchdog:
первый heartbeat ≤ 300 c, stale > 7 мин (budget.heartbeat_timeout_min
из state.yaml; fallback 7 мин).`;
    const expected = `LOOP p1 | RUNNING | EXEC_REJECTED
/dev-loop exec отклонён: dev-lane занят циклом p1 (RUNNING). Повторный exec
не создаёт второй цикл и ничего не запускает; текущий цикл уже выполняется.
Для отчёта: /dev-loop status. Результаты текущих задач придут автоматически
(следующий автоаудит — см. ETA ниже).
Action required: no

${progress}

${eta}`;
    const res = run(repo, ['exec-rejected', '--plan', 'p1']);
    check('10. exec-rejected: full text is verbatim',
      res.code === 0 && res.stdout.replace(/\r\n/g, '\n').trimEnd() === expected,
      res.stdout);
    const noEta = run(repo, ['exec-rejected', '--plan', 'p1', '--no-eta']);
    check('10. exec-rejected: --no-eta removes the ETA block',
      noEta.code === 0
      && noEta.stdout.replace(/\r\n/g, '\n').trimEnd()
        === expected.slice(0, expected.indexOf('\n\nБлижайший автоаудит')));
  }

  // --- 11. exec-rejected without live sessions and other lane statuses ------
  {
    const repo = makeRepo(root, 's11');
    writeState(repo, stateText({
      plan: 'p1',
      status: 'RUNNING',
      last: 1,
      tasks: [{ id: 'T1', status: 'DONE', iteration: 1, session: 1 }],
    }));
    const noLive = run(repo, ['exec-rejected', '--plan', 'p1']);
    check('11. exec-rejected: no live RUNNING means no ETA',
      noLive.code === 0 && !noLive.stdout.includes('Ближайший автоаудит')
      && noLive.stdout.includes('(RUNNING)'));
    for (const status of ['GATE', 'PAUSED', 'BLOCKED']) {
      writeState(repo, stateText({
        plan: 'p1', status, last: 1,
        blockedFrom: status === 'BLOCKED' ? 'RUNNING' : null,
        tasks: [{ id: 'T1', status: 'DONE', iteration: 1, session: 1 }],
      }));
      const res = run(repo, ['exec-rejected', '--plan', 'p1']);
      check(`11. exec-rejected: status ${status} is interpolated`,
        res.code === 0 && res.stdout.startsWith(`LOOP p1 | ${status} | EXEC_REJECTED`)
        && res.stdout.includes(`циклом p1 (${status})`));
    }
  }

  // --- 12. exec-rejected for a non-lane cycle -------------------------------
  {
    const repo = makeRepo(root, 's12');
    writeState(repo, stateText({
      plan: 'p1', status: 'PLANNED', last: 0, tasks: [],
    }));
    const res = run(repo, ['exec-rejected', '--plan', 'p1']);
    check('12. exec-rejected: PLANNED is not_lane_holder',
      res.code === 2 && res.json?.reason === 'not_lane_holder', JSON.stringify(res.json));
  }

  // --- 13. progress-table ---------------------------------------------------
  {
    const repo = makeRepo(root, 's13');
    writeState(repo, stateText({
      plan: 'p1', last: 1,
      tasks: [
        { id: 'T1', status: 'RUNNING', iteration: 2, session: 1, agent: 'backend' },
        { id: 'T2', status: 'REVIEW', iteration: 1, session: 2, agent: 'backend' },
        { id: 'T3', status: 'PENDING' },
        { id: 'T4', status: 'DONE', iteration: 1, session: 1, agent: 'backend' },
        { id: 'T5', status: 'RUNNING', iteration: 1, session: 1, agent: 'backend' },
        { id: 'T6', status: 'DONE', iteration: 1, session: 1, agent: 'backend' },
        { id: 'T7', status: 'BLOCKED', iteration: 1, session: 1, agent: 'backend' },
        { id: 'T8', status: 'INTEGRATED', iteration: 1, session: 1, agent: 'backend' },
      ],
    }));
    const tasksDir = path.join(repo, '.execution', 'p1', 'tasks');
    writeDispatch(repo, 'p1', 'T1', 'coder-r2', 1);
    writeMicro(repo, 'p1', 'T1', 'coder-r2', 1, { currentStep: 'running checks', heartbeat: HB });
    fs.mkdirSync(path.join(tasksDir, 'T2'), { recursive: true });
    fs.writeFileSync(path.join(tasksDir, 'T2', 'reviewer-r1-s1.state.yaml'),
      'role: reviewer\nattempt: r1\nsession: 1\nstatus: done\ncurrent_step: old\n'
      + `last_heartbeat: ${OLD}\n`);
    const older = new Date(Date.now() - 60000);
    fs.utimesSync(path.join(tasksDir, 'T2', 'reviewer-r1-s1.state.yaml'), older, older);
    fs.writeFileSync(path.join(tasksDir, 'T2', 'reviewer-r1-s2.state.yaml'),
      'role: reviewer\nattempt: r1\nsession: 2\nstatus: running\ncurrent_step: new\n'
      + `last_heartbeat: ${HB}\n`);
    fs.mkdirSync(path.join(tasksDir, 'T5'), { recursive: true });
    fs.writeFileSync(path.join(tasksDir, 'T5', 'coder-r1-s1.state.yaml'),
      'role: coder\nattempt: r1\nsession: 1\nstatus: nonsense\ncurrent_step: x\n'
      + `last_heartbeat: ${HB}\n`);
    for (const [task, status, step] of [
      ['T6', 'done', 'final checks'],
      ['T7', 'blocked', 'waiting'],
      ['T8', 'running', 'integration review'],
    ]) {
      fs.mkdirSync(path.join(tasksDir, task), { recursive: true });
      fs.writeFileSync(path.join(tasksDir, task, `coder-r1-s1.state.yaml`),
        `role: coder\nattempt: r1\nsession: 1\nstatus: ${status}\ncurrent_step: ${step}\n`
        + `last_heartbeat: ${HB}\n`);
    }

    const all = run(repo, ['progress-table', '--plan', 'p1']);
    const text = all.stdout.replace(/\r\n/g, '\n');
    check('13. progress-table: exit 0 and header', all.code === 0 && text.startsWith(
      '| ID | status | iteration | session | agent | current_step | last_heartbeat |\n'
      + '|---|---|---|---|---|---|---|',
    ));
    const order = ['| T1 |', '| T2 |', '| T3 |', '| T4 |', '| T5 |', '| T6 |', '| T7 |', '| T8 |']
      .map((marker) => text.indexOf(marker));
    check('13. progress-table: rows follow tasks[] order',
      order.every((position) => position >= 0)
      && order.every((position, index) => index === 0 || position > order[index - 1]));
    check('13. progress-table: dispatch.json wins',
      text.includes(`| T1 | RUNNING | 2 | 1 | backend | running checks | ${HB} |`));
    check('13. progress-table: fallback picks the newest micro-state',
      text.includes(`| T2 | REVIEW | 1 | 2 | backend | new | ${HB} |`));
    check('13. progress-table: absent micro-state renders dashes',
      text.includes('| T3 | PENDING | - | - | - | - | - |')
      && text.includes('| T4 | DONE | 1 | 1 | backend | - | - |'));
    check('13. progress-table: malformed micro-state is marked, not fatal',
      text.includes('| T5 | RUNNING | 1 | 1 | backend | - (# malformed: bad_status) | - |'));
    check('F3. progress-table: stale micro-state of DONE/BLOCKED is suppressed',
      text.includes('| T6 | DONE | 1 | 1 | backend | - | - |')
      && text.includes('| T7 | BLOCKED | 1 | 1 | backend | - | - |'));
    check('F3. progress-table: INTEGRATED keeps the integration-review session',
      text.includes(`| T8 | INTEGRATED | 1 | 1 | backend | integration review | ${HB} |`));

    const filtered = run(repo, ['progress-table', '--plan', 'p1', '--task', 'T2']);
    check('13. progress-table: --task filters',
      filtered.code === 0 && filtered.stdout.includes('| T2 |')
      && !filtered.stdout.includes('| T1 |')
      && filtered.stdout.trim().split(/\r?\n/).length === 3,
      JSON.stringify(filtered.stdout));
    const multi = run(repo, ['progress-table', '--plan', 'p1', '--task', 'T3', '--task', 'T1']);
    check('13. progress-table: several --task values keep state order',
      multi.code === 0 && multi.stdout.indexOf('| T1 |') < multi.stdout.indexOf('| T3 |'));
  }

  // --- 14. arg-surface and output contract ----------------------------------
  {
    const repo = makeRepo(root, 's14');
    writeState(repo, stateText({ plan: 'p1', last: 1, tasks: [] }));
    const unknownCommand = run(repo, ['frobnicate']);
    check('14. arg-surface: unknown command',
      unknownCommand.code === 2 && unknownCommand.json?.reason === 'unknown_command');
    const layout = run(repo, ['status', '--layout', 'json']);
    check('14. arg-surface: --layout json does not exist',
      layout.code === 2 && layout.json?.reason === 'unknown_argument');
    const fileFlag = run(repo, ['status', '--file', 'x']);
    check('14. arg-surface: a managed file path is not an argument',
      fileFlag.code === 2 && fileFlag.json?.reason === 'unknown_argument');
    const missing = run(repo, ['progress-table']);
    check('14. arg-surface: missing --plan',
      missing.code === 2 && missing.json?.reason === 'missing_argument');
    const badPlan = run(repo, ['status', '--plan', 'P1']);
    check('14. arg-surface: uppercase plan-id is bad_id',
      badPlan.code === 2 && badPlan.json?.reason === 'bad_id');
    const badBatch = run(repo, [
      'notify', '--event', 'ITEM_STARTED', '--batch', 'bad/id', '--status', 'RUNNING', '--line', 'x',
    ]);
    check('14. arg-surface: bad batch-id is bad_id',
      badBatch.code === 2 && badBatch.json?.reason === 'bad_id');
    const badTask = run(repo, ['progress-table', '--plan', 'p1', '--task', 'bad/id']);
    check('14. arg-surface: bad task-id is bad_id',
      badTask.code === 2 && badTask.json?.reason === 'bad_id');
    const dryRun = run(repo, ['status', '--dry-run']);
    check('14. arg-surface: --dry-run does not exist',
      dryRun.code === 2 && dryRun.json?.reason === 'unknown_argument');

    const ok = run(repo, ['status', '--plan', 'p1']);
    check('14. output: success is rendered text (not one JSON line)',
      ok.code === 0 && ok.stdout.includes('## Dev Loop status — p1') && ok.json === null);
    const refusal = run(repo, ['status', '--plan', 'missing']);
    const refusalLines = refusal.stdout.trim().split(/\r?\n/).filter(Boolean);
    check('14. output: refusal is exactly one JSON line',
      refusal.code === 2 && refusalLines.length === 1 && refusal.json !== null
      && refusal.json.ok === false && typeof refusal.json.reason === 'string');
  }

  // --- 15. regression of the accepted stages --------------------------------
  {
    const suites = [
      ['dev-loop-op.smoke.mjs', 227],
      ['dev-loop-note.smoke.mjs', 133],
      ['dev-loop-wal.smoke.mjs', 131],
      ['lib/state-io.smoke.mjs', 150],
      ['lib/journal.smoke.mjs', 106],
      ['lib/report-parse.smoke.mjs', 62],
      ['dev-loop-fs.smoke.mjs', 185],
      ['watchdog.smoke.mjs', 10],
    ];
    let allOk = true;
    for (const [entry, expected] of suites) {
      const res = spawnSync(process.execPath, [path.join(SCRIPT_DIR, entry)], {
        cwd: REPO_ROOT, encoding: 'utf8', timeout: 420000,
      });
      const marker = lastLine(res);
      const ok = res.status === 0
        && (marker === `${expected} passed / 0 failed` || marker === `${expected} passed, 0 failed`);
      if (!ok) {
        allOk = false;
        check(`15. regression ${entry}`, false, `exit=${res.status} marker=${marker}`);
      }
    }
    check('15. regression: accepted-stage smoke suites are green', allOk);
  }
});

finish();
