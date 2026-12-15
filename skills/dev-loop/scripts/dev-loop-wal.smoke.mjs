#!/usr/bin/env node
/**
 * Smoke test for scripts/dev-loop-wal.mjs.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-1.md, section 7 (fixtures 1-15).
 * Every fixture lives in a throwaway git repository under the OS temp dir; the
 * test never acts on a real project or on a real `.execution/` directory.
 *
 * Run: node scripts/dev-loop-wal.smoke.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  check, finish, tmpFixture, cli,
} from './lib/smoke-harness.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dev-loop-wal.mjs');
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const OLD = '2020-01-01T00:00:00Z';
const LOG_TS = '2026-12-10T10:00:00Z';

function run(repo, args) {
  return cli([...args, '--repo', repo], script, { cwd: repo });
}

function makeRepo(root, name) {
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  const res = spawnSync('git', ['init', '-q'], { cwd: repo, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git init failed: ${res.stderr.trim()}`);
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

function renderTask(task, eol) {
  const rows = [
    ['id', task.id],
    ['title', task.title ?? 'Task'],
    ['status', task.status ?? 'PENDING'],
    ['iteration', task.iteration ?? 0],
    ['session', task.session ?? 0],
    ['infra_retries', task.infra_retries ?? 0],
    ['branch', task.branch ?? null],
    ['worktree', task.worktree ?? null],
    ['depends_on', task.depends_on ?? []],
    ['areas', task.areas ?? []],
    ['resets', task.resets ?? []],
    ['agent', task.agent ?? null],
  ];
  return rows.map(([key, value], index) => `${index === 0 ? '  - ' : '    '}${key}: ${yv(value)}${eol}`);
}

function renderBlocker(blocker, eol) {
  const rows = [
    ['id', blocker.id],
    ['task', blocker.task ?? 'loop'],
    ['category', blocker.category ?? 'EXTERNAL'],
    ['description', blocker.description ?? 'blocked'],
    ['reported_by', blocker.reported_by ?? 'reviewer'],
    ['event_id', blocker.event_id ?? 0],
    ['since', blocker.since ?? OLD],
  ];
  return rows.map(([key, value], index) => `${index === 0 ? '  - ' : '    '}${key}: ${yv(value)}${eol}`);
}

function stateText({
  plan = 'p1', status = 'RUNNING', last = 42, updated = OLD,
  tasks = [], blockers = [], extraTop = null, eol = '\n',
  blockedFrom = undefined, maxInfraRetries = undefined,
} = {}) {
  const lines = [
    'version: 1',
    `plan_id: ${plan}`,
    `status: ${status}`,
    'paused_from: null',
  ];
  if (blockedFrom !== undefined) lines.push(`blocked_from: ${yv(blockedFrom)}`);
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
    '  task_branch: exec/<task-id>-r<N>',
    '  integration_subject: "[<task-id>] <title>"',
    '  finalization_subject: "[<plan-id>] Final integration of execution cycle"',
    `working_branch: exec/${plan}`,
    'base_branch: main',
    `worktrees_root: /tmp/${plan}`,
    `execution_dir: /repo/.execution/${plan}`,
    `last_applied_event_id: ${last}`,
    `updated: ${updated}`,
    'budget:',
    '  max_parallel: 3',
    '  max_iterations_per_task: 15',
    '  max_gate_rounds: 3',
    '  gate_rounds_used: 0',
    '  heartbeat_timeout_min: 7',
  );
  if (maxInfraRetries !== undefined) lines.push(`  max_infra_retries: ${maxInfraRetries}`);
  if (extraTop !== null) lines.push(extraTop);
  lines.push('tasks:');
  for (const task of tasks) lines.push(...renderTask(task, ''));
  lines.push('blockers:');
  for (const blocker of blockers) lines.push(...renderBlocker(blocker, ''));
  return lines.join(eol) + eol;
}

function writeState(repo, plan, text) {
  planDir(repo, plan);
  fs.writeFileSync(statePath(repo, plan), text);
}

function writeLog(repo, plan, lines, eol = '\n') {
  planDir(repo, plan);
  fs.writeFileSync(logPath(repo, plan), lines.map((line) => line + eol).join(''));
}

function readState(repo, plan) {
  return fs.readFileSync(statePath(repo, plan), 'utf8');
}

function readLog(repo, plan) {
  return fs.readFileSync(logPath(repo, plan), 'utf8');
}

function logLine(id, subject, event, detail = '-', ts = LOG_TS) {
  return `${id} | ${ts} | ${subject} | ${event} | ${detail}`;
}

function logIds(text) {
  return text.split(/\r?\n/).filter(Boolean).map((line) => Number(line.split(' | ')[0]));
}

function fullFrom(repo, plan, overrides = {}) {
  const base = {
    plan_id: plan,
    status: 'READY',
    paused_from: null,
    plan_version: 1,
    planning_provider: 'builtin',
    planning_ref: null,
    plan_base: null,
    precondition_cycles: [],
    integration: { strategy: 'squash', remote: null },
    git_templates: {
      task_branch: 'exec/<task-id>-r<N>',
      integration_subject: '[<task-id>] <title>',
      finalization_subject: '[<plan-id>] Final integration of execution cycle',
    },
    working_branch: `exec/${plan}`,
    base_branch: 'main',
    worktrees_root: `/tmp/${plan}`,
    execution_dir: path.join(repo, '.execution', plan),
    budget: {
      max_parallel: 3,
      max_iterations_per_task: 15,
      max_gate_rounds: 3,
      gate_rounds_used: 0,
      heartbeat_timeout_min: 7,
    },
    tasks: [{
      id: 'T1', title: 'Task one', status: 'PENDING', iteration: 0, session: 0,
      infra_retries: 0, branch: null, worktree: null, depends_on: [], areas: [],
      resets: [], agent: 'backend',
    }],
    blockers: [],
  };
  return { ...base, ...overrides };
}

tmpFixture('dev-loop-wal-smoke-', (root) => {
  // --- 1. happy full WAL cycle -------------------------------------------------
  {
    const repo = makeRepo(root, 's1');
    planDir(repo, 'p1');
    const from = {
      plan_id: 'p1',
      status: 'READY',
      paused_from: null,
      plan_version: 1,
      planning_provider: 'builtin',
      planning_ref: null,
      plan_base: null,
      precondition_cycles: [],
      integration: { strategy: 'squash', remote: null },
      git_templates: {
        task_branch: 'exec/<task-id>-r<N>',
        integration_subject: '[<task-id>] <title>',
        finalization_subject: '[<plan-id>] Final integration of execution cycle',
      },
      working_branch: 'exec/p1',
      base_branch: 'main',
      worktrees_root: '/tmp/p1',
      execution_dir: path.join(repo, '.execution', 'p1'),
      budget: {
        max_parallel: 3,
        max_iterations_per_task: 15,
        max_gate_rounds: 3,
        gate_rounds_used: 0,
        heartbeat_timeout_min: 7,
      },
      tasks: [{
        id: 't1', title: 'Task one', status: 'REVIEW', iteration: 1, session: 1,
        infra_retries: 0, branch: 'exec/t1-r1', worktree: '/tmp/p1/t1-r1',
        depends_on: [], areas: ['src'], resets: [], agent: 'backend',
      }],
      blockers: [{
        id: 'b0', task: 't1', category: 'EXTERNAL', description: 'old blocker',
        reported_by: 'reviewer', event_id: 1, since: OLD,
      }],
    };
    const created = run(repo, ['state-write', '--plan', 'p1', '--from', JSON.stringify(from)]);
    const createdText = readState(repo, 'p1');
    check('1. state-write: exit 0, created, canonical last=0',
      created.code === 0 && created.json?.created === true && TS_RE.test(created.json?.updated || '')
      && createdText.startsWith('version: 1\n') && /last_applied_event_id: 0\n/.test(createdText),
      JSON.stringify(created.json));

    const appended = run(repo, ['append', '--plan', 'p1', '--event', 'READINESS_PASSED']);
    check('1. append: event id 1 and state bump',
      appended.code === 0 && appended.json?.event_id === 1
      && appended.json?.state?.last_applied_event_id === 1 && TS_RE.test(appended.json?.ts || '')
      && appended.json?.ts === appended.json?.state?.updated,
      JSON.stringify(appended.json));
    check('1. append: the log line has the section 4 shape',
      readLog(repo, 'p1').split('\n')[0] === `1 | ${appended.json.ts} | loop | READINESS_PASSED | -`);

    const blockerItem = JSON.stringify({
      id: 'b1', task: 't1', category: 'EXTERNAL', description: 'upstream',
      reported_by: 'reviewer',
    });
    const applied = run(repo, [
      'apply-state', '--plan', 'p1', '--task', 't1', '--event', 'TRANSITION',
      '--detail', 'REVIEW→REWORK | iter=2',
      '--set', 'tasks[id=t1].status=REWORK',
      '--bump', 'tasks[id=t1].iteration',
      '--append', 'blockers', '--item', blockerItem,
      '--remove', 'blockers[id=b0]',
    ]);
    check('1. apply-state: exit 0 with four edits and id 2',
      applied.code === 0 && applied.json?.event_id === 2
      && applied.json?.edits_applied?.length === 4
      && applied.json?.state?.['tasks[id=t1].status'] === 'REWORK',
      JSON.stringify(applied.json));
    const appliedText = readState(repo, 'p1');
    check('1. apply-state: status, bumped iteration, replaced blocker',
      /status: REWORK\n/.test(appliedText) && /iteration: 2\n/.test(appliedText)
      && !appliedText.includes('id: b0') && /id: b1\n/.test(appliedText)
      && /event_id: 2\n/.test(appliedText) && /since: /.test(appliedText));
    const secondLine = readLog(repo, 'p1').split('\n')[1];
    check('1. apply-state: the log detail carries the ops= suffix',
      secondLine.startsWith(`2 | ${applied.json.ts} | t1 | TRANSITION | REVIEW→REWORK | iter=2 | ops=`)
      && secondLine.includes('"op":"bump"') && secondLine.includes('"op":"remove"'));

    const checked = run(repo, ['check', '--plan', 'p1']);
    check('1. check: consistent after the full cycle',
      checked.code === 0 && checked.json?.verdict === 'consistent'
      && checked.json?.consistent === true && checked.json?.last_log_event_id === 2,
      JSON.stringify(checked.json));
  }

  // --- 2. break between append and state ---------------------------------------
  {
    const repo = makeRepo(root, 's2');
    writeState(repo, 'p1', stateText({
      last: 42,
      tasks: [{ id: 'T1', title: 'Task one', status: 'REVIEW', iteration: 1 }],
    }));
    writeLog(repo, 'p1', [
      logLine(43, 'T1', 'TRANSITION', 'x | ops=[{"op":"set","path":"tasks[id=T1].status","value":"REWORK"}]'),
      logLine(44, 'loop', 'PAUSED', 'x | ops=[{"op":"set","path":"status","value":"PAUSED"}]'),
    ]);
    const checked = run(repo, ['check', '--plan', 'p1']);
    check('2. check: incomplete with pending 43,44',
      checked.code === 0 && checked.json?.verdict === 'incomplete'
      && JSON.stringify(checked.json?.pending?.map((entry) => entry.event_id)) === '[43,44]',
      JSON.stringify(checked.json));
    const stateMtime = fs.statSync(statePath(repo, 'p1')).mtimeMs;
    const logMtime = fs.statSync(logPath(repo, 'p1')).mtimeMs;
    run(repo, ['check', '--plan', 'p1']);
    check('2. check: read-only, file mtimes are unchanged',
      fs.statSync(statePath(repo, 'p1')).mtimeMs === stateMtime
      && fs.statSync(logPath(repo, 'p1')).mtimeMs === logMtime);

    const recovered = run(repo, ['recover', '--plan', 'p1']);
    const after = readState(repo, 'p1');
    check('2. recover: automatic rebuild applies both events',
      recovered.code === 0 && recovered.json?.mode === 'rebuild'
      && recovered.json?.event_id === 44 && recovered.json?.events_added === 0
      && /status: PAUSED\n/.test(after) && /status: REWORK\n/.test(after)
      && /last_applied_event_id: 44\n/.test(after) && TS_RE.test(recovered.json?.state?.updated || ''),
      JSON.stringify(recovered.json));
    check('2. recover: the log is not duplicated', logIds(readLog(repo, 'p1')).length === 2);

    const again = run(repo, ['recover', '--plan', 'p1']);
    check('2. recover: a second call is an idempotent no-op',
      again.code === 0 && again.json?.verdict === 'consistent' && again.json?.events_added === 0,
      JSON.stringify(again.json));
    check('2. check: consistent after recovery',
      run(repo, ['check', '--plan', 'p1']).json?.verdict === 'consistent');
  }

  // --- 3. compensating ROLLBACK (a guard no longer holds) ----------------------
  {
    const repo = makeRepo(root, 's3');
    writeState(repo, 'p1', stateText({
      last: 42,
      tasks: [{ id: 'T1', title: 'Task one', status: 'REVIEW', iteration: 1 }],
    }));
    writeLog(repo, 'p1', [
      logLine(43, 'loop', 'RECOVERY', 'x | ops=[{"op":"remove","path":"blockers[id=B999]"}]'),
      logLine(44, 'loop', 'PAUSED', 'x | ops=[{"op":"set","path":"status","value":"PAUSED"}]'),
    ]);
    const recovered = run(repo, ['recover', '--plan', 'p1']);
    const text = readState(repo, 'p1');
    const lines = readLog(repo, 'p1').trim().split('\n');
    check('3. recover: automatic rollback appends id 45',
      recovered.code === 0 && recovered.json?.mode === 'rollback'
      && recovered.json?.event_id === 45 && lines.length === 3
      && lines[2].startsWith('45 | ') && lines[2].includes('| ROLLBACK |')
      && lines[2].includes('43, 44'),
      JSON.stringify(recovered.json));
    check('3. recover: state fields are untouched, last=45',
      /status: RUNNING\n/.test(text) && /status: REVIEW\n/.test(text)
      && /last_applied_event_id: 45\n/.test(text) && TS_RE.test(recovered.json?.state?.updated || ''));

    const next = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    check('3. append: orphan ids are burned, the next id is 46',
      next.code === 0 && next.json?.event_id === 46,
      JSON.stringify(next.json));
  }

  // --- 4. duplicate id / orphan after ROLLBACK --------------------------------
  {
    const repo = makeRepo(root, 's4');
    writeState(repo, 'p1', stateText({ last: 42 }));
    writeLog(repo, 'p1', [logLine(43, 'loop', 'PAUSED', 'hand-written')]);
    const refused = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    check('4. append: a pending id is refused with incomplete_state',
      refused.code === 2 && refused.json?.reason === 'incomplete_state', JSON.stringify(refused.json));

    const recovered = run(repo, ['recover', '--plan', 'p1', '--mode', 'rollback']);
    check('4. recover rollback: the compensating event takes id 44',
      recovered.code === 0 && recovered.json?.event_id === 44
      && /last_applied_event_id: 44\n/.test(readState(repo, 'p1')),
      JSON.stringify(recovered.json));

    const next = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    const ids = logIds(readLog(repo, 'p1'));
    check('4. append: id 45 and no duplicate ids',
      next.code === 0 && next.json?.event_id === 45
      && ids.length === new Set(ids).size && ids.join(',') === '43,44,45',
      JSON.stringify(next.json));
  }

  // --- 5. broken state.yaml ----------------------------------------------------
  {
    const repo = makeRepo(root, 's5');
    const broken = 'version: 1\nplan_id: p1\nstatus: RUNNING\nstatus: GATE\n';
    writeState(repo, 'p1', broken);
    const checked = run(repo, ['check', '--plan', 'p1']);
    check('5. check: duplicate_key yields verdict unreadable',
      checked.code === 0 && checked.json?.verdict === 'unreadable'
      && checked.json?.defects?.some((defect) => defect.kind === 'state_unreadable' && defect.reason === 'duplicate_key'),
      JSON.stringify(checked.json));

    const append = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    const apply = run(repo, ['apply-state', '--plan', 'p1', '--event', 'PAUSED', '--set', 'status=PAUSED']);
    const recover = run(repo, ['recover', '--plan', 'p1']);
    check('5. mutations: append/apply-state are malformed, recover refuses state_unreadable',
      append.code === 4 && append.json?.reason === 'duplicate_key'
      && apply.code === 4 && apply.json?.reason === 'duplicate_key'
      && recover.code === 2 && recover.json?.reason === 'state_unreadable',
      `${JSON.stringify(append.json)} ${JSON.stringify(apply.json)} ${JSON.stringify(recover.json)}`);
    check('5. mutations: state bytes are untouched and no log is created',
      readState(repo, 'p1') === broken && !fs.existsSync(logPath(repo, 'p1')));

    const versioned = 'version: 2\nplan_id: p1\nstatus: RUNNING\n';
    fs.writeFileSync(statePath(repo, 'p1'), versioned);
    const badVersion = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    const versionCheck = run(repo, ['check', '--plan', 'p1']);
    check('5. check: version_unknown is reported as unreadable, append is 4',
      badVersion.code === 4 && badVersion.json?.reason === 'version_unknown'
      && versionCheck.json?.verdict === 'unreadable'
      && versionCheck.json?.defects?.some((defect) => defect.reason === 'version_unknown'),
      JSON.stringify(badVersion.json));

    writeState(repo, 'p1', stateText({ last: 1 }));
    writeLog(repo, 'p1', ['garbage line']);
    const damagedLog = run(repo, ['check', '--plan', 'p1']);
    check('5. check: a wholly damaged log is unreadable',
      damagedLog.code === 0 && damagedLog.json?.verdict === 'unreadable'
      && damagedLog.json?.defects?.some((defect) => defect.kind === 'log_unreadable'),
      JSON.stringify(damagedLog.json));
  }

  // --- 6. state lags by N; explicit rebuild fails in the middle ----------------
  {
    const repo = makeRepo(root, 's6');
    writeState(repo, 'p1', stateText({ last: 42 }));
    writeLog(repo, 'p1', [
      logLine(43, 'loop', 'PAUSED', 'x | ops=[{"op":"set","path":"status","value":"PAUSED"}]'),
      logLine(44, 'loop', 'RECOVERY', 'x | ops=[{"op":"remove","path":"blockers[id=B999]"}]'),
      logLine(45, 'loop', 'RESUMED', 'x | ops=[{"op":"set","path":"status","value":"RUNNING"}]'),
    ]);
    const beforeLog = readLog(repo, 'p1');
    const rebuilt = run(repo, ['recover', '--plan', 'p1', '--mode', 'rebuild']);
    check('6. recover rebuild: a failing middle event aborts with no_target',
      rebuilt.code === 2 && rebuilt.json?.reason === 'no_target', JSON.stringify(rebuilt.json));
    check('6. recover rebuild: the in-memory walk writes nothing',
      /last_applied_event_id: 42\n/.test(readState(repo, 'p1'))
      && /status: RUNNING\n/.test(readState(repo, 'p1'))
      && readLog(repo, 'p1') === beforeLog);
  }

  // --- 7. events without ops= (legacy / hand-written) --------------------------
  {
    const repo = makeRepo(root, 's7');
    writeState(repo, 'p1', stateText({ last: 42 }));
    writeLog(repo, 'p1', [logLine(43, 'loop', 'PAUSED', 'hand-written prose')]);
    const auto = run(repo, ['recover', '--plan', 'p1']);
    const rebuild = run(repo, ['recover', '--plan', 'p1', '--mode', 'rebuild']);
    check('7. recover: auto and explicit rebuild refuse undecidable',
      auto.code === 2 && auto.json?.reason === 'undecidable'
      && rebuild.code === 2 && rebuild.json?.reason === 'undecidable',
      `${JSON.stringify(auto.json)} ${JSON.stringify(rebuild.json)}`);
    check('7. recover: nothing changed before the rollback',
      /last_applied_event_id: 42\n/.test(readState(repo, 'p1')));

    const rolled = run(repo, ['recover', '--plan', 'p1', '--mode', 'rollback', '--detail', 'legacy prose event']);
    const last = readLog(repo, 'p1').trim().split('\n').pop();
    check('7. recover rollback: the reason is written into the ROLLBACK detail',
      rolled.code === 0 && rolled.json?.event_id === 44
      && last.includes('reason: legacy prose event') && last.includes('43'),
      JSON.stringify(rolled.json));
  }

  // --- 8. marker cycle ---------------------------------------------------------
  {
    const repo = makeRepo(root, 's8');
    planDir(repo, 'p1');
    const written = run(repo, ['marker', '--plan', 'p1', '--op', 'write', '--command', 'exec', '--args', 'plan p1']);
    check('8. marker write: schema, plan, stamp and digest',
      written.code === 0 && written.json?.marker?.schema === 1
      && written.json?.marker?.plan_id === 'p1' && TS_RE.test(written.json?.marker?.started_at || '')
      && /^sha256:[0-9a-f]{64}$/.test(written.json?.marker?.args_digest || ''),
      JSON.stringify(written.json));

    const same = run(repo, ['marker', '--plan', 'p1', '--op', 'check', '--args', 'plan p1']);
    const other = run(repo, ['marker', '--plan', 'p1', '--op', 'check', '--args', 'plan p2']);
    const noArgs = run(repo, ['marker', '--plan', 'p1', '--op', 'check']);
    check('8. marker check: present, digest match/mismatch/null',
      same.code === 0 && same.json?.present === true && same.json?.digest_match === true
      && other.json?.digest_match === false && noArgs.json?.digest_match === null,
      `${JSON.stringify(same.json)} ${JSON.stringify(other.json)}`);

    const overwritten = run(repo, ['marker', '--plan', 'p1', '--op', 'write', '--command', 'plan', '--args', 'x']);
    check('8. marker write: the marker is overwritten',
      overwritten.code === 0 && overwritten.json?.marker?.command === 'plan',
      JSON.stringify(overwritten.json));

    const foreign = {
      schema: 1, command: 'exec', plan_id: 'p2', started_at: OLD, args_digest: 'sha256:x',
    };
    fs.writeFileSync(path.join(repo, '.execution', 'p1', 'command-launch.marker'), JSON.stringify(foreign));
    const foreignCheck = run(repo, ['marker', '--plan', 'p1', '--op', 'check']);
    const foreignDelete = run(repo, ['marker', '--plan', 'p1', '--op', 'delete']);
    check('8. marker: a foreign plan_id is refused',
      foreignCheck.code === 2 && foreignCheck.json?.reason === 'foreign_marker'
      && foreignDelete.code === 2 && foreignDelete.json?.reason === 'foreign_marker',
      `${JSON.stringify(foreignCheck.json)} ${JSON.stringify(foreignDelete.json)}`);

    fs.unlinkSync(path.join(repo, '.execution', 'p1', 'command-launch.marker'));
    run(repo, ['marker', '--plan', 'p1', '--op', 'write', '--command', 'exec']);
    const deleted = run(repo, ['marker', '--plan', 'p1', '--op', 'delete']);
    const again = run(repo, ['marker', '--plan', 'p1', '--op', 'delete']);
    check('8. marker delete: idempotent',
      deleted.code === 0 && deleted.json?.deleted === true
      && again.code === 0 && again.json?.deleted === false
      && !fs.existsSync(path.join(repo, '.execution', 'p1', 'command-launch.marker')),
      `${JSON.stringify(deleted.json)} ${JSON.stringify(again.json)}`);
  }

  // --- 9. index.md / loop-log.md ----------------------------------------------
  {
    const repo = makeRepo(root, 's9');
    writeState(repo, 'p1', stateText({ last: 7 }));
    const created = run(repo, ['index', '--plan', 'p1', '--op', 'create', '--status', 'RUNNING', '--branch', 'exec/p1']);
    const indexText = fs.readFileSync(path.join(repo, '.execution', 'index.md'), 'utf8');
    const fields = indexText.trim().split('|').map((field) => field.trim());
    check('9. index create: five fields with a created stamp and completed "-"',
      created.code === 0 && fields.length === 5 && fields[0] === 'p1'
      && fields[1] === 'RUNNING' && fields[2] === 'exec/p1'
      && TS_RE.test(fields[3]) && fields[4] === '-',
      indexText);

    const duplicate = run(repo, ['index', '--plan', 'p1', '--op', 'create', '--status', 'RUNNING', '--branch', 'exec/p1']);
    check('9. index create: a duplicate plan-id is malformed',
      duplicate.code === 4 && duplicate.json?.reason === 'entry_exists');

    const updated = run(repo, ['index', '--plan', 'p1', '--op', 'update', '--status', 'COMPLETED', '--completed']);
    const updatedText = fs.readFileSync(path.join(repo, '.execution', 'index.md'), 'utf8');
    const updatedFields = updatedText.trim().split('|').map((field) => field.trim());
    check('9. index update: status and completed stamp replace the row',
      updated.code === 0 && updatedFields[1] === 'COMPLETED'
      && TS_RE.test(updatedFields[4]) && updatedFields[3] === fields[3],
      updatedText);

    const missing = run(repo, ['index', '--plan', 'p9', '--op', 'update', '--status', 'RUNNING']);
    check('9. index update: a missing entry is refused', missing.code === 2 && missing.json?.reason === 'no_cycle_entry');

    const extraLine = `p2 | RUNNING | exec/p2 | ${OLD} | - | keep me\n`;
    fs.writeFileSync(path.join(repo, '.execution', 'index.md'), indexText + extraLine);
    const extra = run(repo, ['index', '--plan', 'p2', '--op', 'update', '--status', 'PAUSED']);
    const extraText = fs.readFileSync(path.join(repo, '.execution', 'index.md'), 'utf8');
    check('9. index update: fields after the fifth are preserved verbatim',
      extra.code === 0 && extraText.includes('p2 | PAUSED | exec/p2 |') && extraText.includes('| keep me'),
      extraText);

    fs.writeFileSync(path.join(repo, '.execution', 'index.md'), 'broken line\n');
    const badLine = run(repo, ['index', '--plan', 'p1', '--op', 'update', '--status', 'RUNNING']);
    check('9. index: a line without five fields is bad_line', badLine.code === 4 && badLine.json?.reason === 'bad_line');

    const stateBefore = readState(repo, 'p1');
    const loopStarted = run(repo, ['append', '--journal', 'loop-log', '--plan', 'p1', '--event', 'LOOP_STARTED', '--detail', 'start']);
    const batchStarted = run(repo, ['append', '--journal', 'loop-log', '--plan', 'p1', '--subject', '20261210-batch1', '--event', 'BATCH_STARTED', '--detail', 'open']);
    const loopText = fs.readFileSync(path.join(repo, '.execution', 'loop-log.md'), 'utf8');
    const loopLines = loopText.trim().split(/\r?\n/);
    const loopFields = loopLines[0].split(' | ');
    check('9. loop-log: both closed-list events are appended with four fields',
      loopStarted.code === 0 && batchStarted.code === 0 && loopLines.length === 2
      && loopFields.length === 4 && loopFields[1] === 'p1'
      && loopFields[2] === 'LOOP_STARTED' && TS_RE.test(loopFields[0])
      && loopLines[1].includes('| 20261210-batch1 | BATCH_STARTED |'),
      loopText);

    const unknown = run(repo, ['append', '--journal', 'loop-log', '--plan', 'p1', '--event', 'NOPE']);
    check('9. loop-log: an event outside the closed list is refused and nothing is added',
      unknown.code === 2 && unknown.json?.reason === 'unknown_event'
      && fs.readFileSync(path.join(repo, '.execution', 'loop-log.md'), 'utf8') === loopText);

    const subjectOnLog = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED', '--subject', 'p2']);
    check('9. append: --subject is loop-log only', subjectOnLog.code === 2 && subjectOnLog.json?.reason === 'unknown_argument');
    check('9. loop-log: state.yaml is not bumped', readState(repo, 'p1') === stateBefore);
  }

  // --- 10. verification step 7 and a failed state write -----------------------
  {
    const repo = makeRepo(root, 's10');
    writeState(repo, 'p1', stateText({ last: 0 }));
    const tmpDir = `${statePath(repo, 'p1')}.tmp`;
    fs.mkdirSync(tmpDir);
    const failed = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    check('10. append: a failed state write is exit 3 state_write_failed',
      failed.code === 3 && failed.json?.reason === 'state_write_failed', JSON.stringify(failed.json));
    check('10. append: state is byte-identical and the log line exists',
      /last_applied_event_id: 0\n/.test(readState(repo, 'p1')) && logIds(readLog(repo, 'p1')).length === 1);

    const checked = run(repo, ['check', '--plan', 'p1']);
    check('10. check: the started mutation is pending',
      checked.json?.verdict === 'incomplete' && checked.json?.pending?.[0]?.event_id === 1);

    fs.rmdirSync(tmpDir);
    const recovered = run(repo, ['recover', '--plan', 'p1', '--mode', 'rollback', '--detail', 'state write failed']);
    check('10. recover rollback: closes the pending append and removes the temp path',
      recovered.code === 0 && recovered.json?.event_id === 2
      && /last_applied_event_id: 2\n/.test(readState(repo, 'p1'))
      && !fs.existsSync(tmpDir),
      JSON.stringify(recovered.json));
  }

  // --- 11. byte integrity ------------------------------------------------------
  {
    const repo = makeRepo(root, 's11');
    const crlf = [
      'version: 1',
      'plan_id: p1',
      'status: RUNNING  # cycle status',
      'paused_from: ~',
      'custom_note: keep me',
      'last_applied_event_id: 1',
      `updated: ${OLD}`,
    ].join('\r\n') + '\r\n';
    planDir(repo, 'p1');
    fs.writeFileSync(statePath(repo, 'p1'), crlf);
    fs.writeFileSync(logPath(repo, 'p1'), `1 | ${LOG_TS} | loop | READINESS_PASSED | -\r\n`);
    const applied = run(repo, ['apply-state', '--plan', 'p1', '--event', 'PLAN_UPDATED', '--set', 'status=GATE', '--detail', 'v2']);
    const text = readState(repo, 'p1');
    check('11. state: the mutation preserves CRLF, ~, unknown keys and other comments',
      applied.code === 0 && text.includes('\r\n') && !text.includes('\n\n')
      && text.includes('paused_from: ~\r\n') && text.includes('custom_note: keep me\r\n')
      && text.includes('status: GATE\r\n'), text);
    check('11. log: existing bytes are intact and the new line keeps the file EOL',
      readLog(repo, 'p1').startsWith(`1 | ${LOG_TS} | loop | READINESS_PASSED | -\r\n2 | `)
      && readLog(repo, 'p1').endsWith('\r\n'));

    const bom = `\uFEFFversion: 1\nplan_id: p2\nstatus: RUNNING\nlast_applied_event_id: 0\nupdated: ${OLD}\n`;
    planDir(repo, 'p2');
    fs.writeFileSync(statePath(repo, 'p2'), bom);
    const appended = run(repo, ['append', '--plan', 'p2', '--event', 'PAUSED']);
    const written = readState(repo, 'p2');
    check('11. BOM: read is accepted and the write has no BOM',
      appended.code === 0 && !written.startsWith('\uFEFF') && written.startsWith('version: 1\n'),
      JSON.stringify(appended.json));
  }

  // --- 12. cross references state <-> log --------------------------------------
  {
    const repo = makeRepo(root, 's12');
    writeState(repo, 'p1', stateText({
      last: 2,
      tasks: [
        { id: 'T1', title: 'One', status: 'REVIEW' },
        { id: 'T1', title: 'Duplicate', status: 'REVIEW' },
      ],
      blockers: [
        { id: 'B1', task: 'T1', category: 'EXTERNAL', event_id: 99 },
        { id: 'B2', task: 'T9', category: 'EXTERNAL', event_id: 1 },
      ],
    }));
    writeLog(repo, 'p1', [
      logLine(1, 'loop', 'READINESS_PASSED', '-'),
      logLine(2, 'loop', 'APPROVAL', 'by user'),
    ]);
    const checked = run(repo, ['check', '--plan', 'p1']);
    const kinds = new Set((checked.json?.defects || []).map((defect) => defect.kind));
    check('12. check: duplicate task id and both broken blocker references are defects',
      checked.code === 0 && checked.json?.verdict === 'inconsistent'
      && kinds.has('duplicate_task_id') && kinds.has('blocker_event_missing')
      && kinds.has('blocker_task_missing'), JSON.stringify(checked.json));
  }

  // --- 13. timestamp policy ----------------------------------------------------
  {
    const repo = makeRepo(root, 's13');
    writeState(repo, 'p1', stateText({ last: 0, updated: OLD }));
    const appended = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    check('13. append: ts and updated are canonical and the state stamp is fresh',
      appended.code === 0 && TS_RE.test(appended.json?.ts || '')
      && TS_RE.test(appended.json?.state?.updated || '')
      && appended.json?.state?.updated === appended.json?.ts
      && !readState(repo, 'p1').includes(`updated: ${OLD}`),
      JSON.stringify(appended.json));

    const forbidden = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED', '--ts', '2020-01-01T00:00:00Z']);
    check('13. append: --ts is an unknown argument (no stamp flags exist)',
      forbidden.code === 2 && forbidden.json?.reason === 'unknown_argument');

    const applied = run(repo, ['apply-state', '--plan', 'p1', '--event', 'PLAN_UPDATED', '--set', 'status=GATE']);
    const recovered = run(repo, ['recover', '--plan', 'p1', '--mode', 'rollback']);
    check('13. apply-state/recover: every reported stamp is canonical',
      applied.code === 0 && TS_RE.test(applied.json?.ts || '')
      && recovered.code === 0 && TS_RE.test(recovered.json?.state?.updated || ''),
      `${JSON.stringify(applied.json)} ${JSON.stringify(recovered.json)}`);
  }

  // --- 14. argument surface ----------------------------------------------------
  {
    const repo = makeRepo(root, 's14');
    writeState(repo, 'p1', stateText({ last: 0 }));
    planDir(repo, 'p2');

    check('14. arguments: unknown command', (() => {
      const res = cli(['bogus'], script, { cwd: repo });
      return res.code === 2 && res.json?.reason === 'unknown_command';
    })());
    const unknownFlag = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED', '--path', 'x']);
    check('14. arguments: unknown flag', unknownFlag.code === 2 && unknownFlag.json?.reason === 'unknown_argument');
    const missing = run(repo, ['append', '--plan', 'p1']);
    check('14. arguments: missing --event', missing.code === 2 && missing.json?.reason === 'missing_argument');
    const badPlan = run(repo, ['append', '--plan', '../x', '--event', 'PAUSED']);
    const badUpperPlan = run(repo, ['append', '--plan', 'P1', '--event', 'PAUSED']);
    const badTask = run(repo, ['append', '--plan', 'p1', '--task', 'bad/id', '--event', 'PAUSED']);
    check('14. arguments: bad plan-id and task-id',
      badPlan.code === 2 && badPlan.json?.reason === 'bad_id'
      && badUpperPlan.code === 2 && badUpperPlan.json?.reason === 'bad_id'
      && badTask.code === 2 && badTask.json?.reason === 'bad_id');
    const badEdits = run(repo, ['apply-state', '--plan', 'p1', '--event', 'PAUSED', '--set', 'tasks[id=T1].resets=[1,2']);
    check('14. arguments: a broken list value is bad_edits',
      badEdits.code === 4 && badEdits.json?.reason === 'bad_edits', JSON.stringify(badEdits.json));
    const badListPath = run(repo, ['apply-state', '--plan', 'p1', '--event', 'PAUSED', '--set', 'tasks[id=T1].resets={"a":1}']);
    check('14. arguments: a JSON object on an item list is bad_edits',
      badListPath.code === 4 && badListPath.json?.reason === 'bad_edits', JSON.stringify(badListPath.json));
    const noEdits = run(repo, ['apply-state', '--plan', 'p1', '--event', 'PAUSED', '--edits', '[]']);
    check('14. arguments: --edits is not part of the public CLI',
      noEdits.code === 2 && noEdits.json?.reason === 'unknown_argument');
    const badJournal = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED', '--journal', 'weird']);
    check('14. arguments: a bad journal value', badJournal.code === 2 && badJournal.json?.reason === 'bad_journal');
    const pathArgument = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED', '--state', 'x']);
    check('14. arguments: a path argument is never accepted', pathArgument.code === 2 && pathArgument.json?.reason === 'unknown_argument');
    const badMode = run(repo, ['recover', '--plan', 'p1', '--mode', 'weird']);
    check('14. arguments: a bad recover mode', badMode.code === 2 && badMode.json?.reason === 'bad_mode');
    const multiline = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED', '--detail', 'a\nb']);
    check('14. arguments: a multiline --detail is malformed', multiline.code === 4 && multiline.json?.reason === 'bad_value');
    const fromSystemField = run(repo, ['state-write', '--plan', 'p2', '--from', '{"version":2}']);
    check('14. arguments: --from must not carry version', fromSystemField.code === 4 && fromSystemField.json?.reason === 'bad_value');
    const leadingZero = run(repo, ['apply-state', '--plan', 'p1', '--event', 'PAUSED', '--set', 'budget.max_parallel=09']);
    check('14. arguments: a leading zero on a numeric field is bad_value (ОВ-5)',
      leadingZero.code === 4 && leadingZero.json?.reason === 'bad_value', JSON.stringify(leadingZero.json));
    const badItemType = run(repo, ['apply-state', '--plan', 'p1', '--event', 'BLOCKER_REPORTED', '--append', 'blockers', '--item', JSON.stringify({
      id: 'b1', task: 't1', category: 'EXTERNAL', description: 'x', reported_by: 'reviewer', event_id: '42',
    })]);
    check('14. arguments: an item field of the wrong type is bad_item',
      badItemType.code === 4 && badItemType.json?.reason === 'bad_item', JSON.stringify(badItemType.json));
    const equalsInValue = run(repo, ['apply-state', '--plan', 'p1', '--event', 'PLAN_UPDATED', '--set', 'status=RUNNING=GATE']);
    check('14. arguments: --set splits at the first top-level "=" only',
      equalsInValue.code === 0 && /status: RUNNING=GATE\n/.test(readState(repo, 'p1')),
      JSON.stringify(equalsInValue.json));
    const upperTask = run(repo, ['append', '--plan', 'p1', '--task', 'T1', '--event', 'PAUSED', '--detail=--free']);
    check('14. arguments: uppercase task id is a valid subject and --flag=value works',
      upperTask.code === 0 && upperTask.json?.subject === 'T1'
      && readLog(repo, 'p1').trim().split('\n').pop().endsWith('| T1 | PAUSED | --free'),
      JSON.stringify(upperTask.json));
  }

  // --- 15. RECOVERY_FAILED whitelist ------------------------------------------
  {
    const repo = makeRepo(root, 's15');
    const broken = 'version: 1\nplan_id: p1\nstatus: RUNNING\nstatus: GATE\n';
    writeState(repo, 'p1', broken);
    const first = run(repo, ['append', '--plan', 'p1', '--event', 'RECOVERY_FAILED', '--detail', 'state unreadable']);
    const second = run(repo, ['append', '--plan', 'p1', '--event', 'RECOVERY_FAILED', '--detail', 'still unreadable']);
    check('15. append RECOVERY_FAILED: log-only while state is unreadable',
      first.code === 0 && first.json?.event_id === 1 && first.json?.state_unreadable === true
      && second.code === 0 && second.json?.event_id === 2
      && readState(repo, 'p1') === broken
      && logIds(readLog(repo, 'p1')).join(',') === '1,2',
      `${JSON.stringify(first.json)} ${JSON.stringify(second.json)}`);

    const other = run(repo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    check('15. append: any other event on an unreadable state is malformed and adds nothing',
      other.code === 4 && other.json?.reason === 'duplicate_key'
      && logIds(readLog(repo, 'p1')).join(',') === '1,2');
  }

  // --- 16. state-write validation, inline lists, forbidden paths ----------------
  {
    const repo = makeRepo(root, 's16');
    planDir(repo, 'p1');
    const base = fullFrom(repo, 'p1');

    const badIntegration = run(repo, ['state-write', '--plan', 'p1', '--from', JSON.stringify({
      ...base, integration: { strategy: 'squash', remote: null, bogus: 1 },
    })]);
    check('16. state-write: an unknown integration key is unknown_item_field',
      badIntegration.code === 4 && badIntegration.json?.reason === 'unknown_item_field'
      && !fs.existsSync(statePath(repo, 'p1')), JSON.stringify(badIntegration.json));

    const badBudget = run(repo, ['state-write', '--plan', 'p1', '--from', JSON.stringify({
      ...base, budget: { ...base.budget, bogus: 1 },
    })]);
    check('16. state-write: an unknown budget key is unknown_item_field',
      badBudget.code === 4 && badBudget.json?.reason === 'unknown_item_field');

    const badTemplates = run(repo, ['state-write', '--plan', 'p1', '--from', JSON.stringify({
      ...base, git_templates: { ...base.git_templates, bogus: 'x' },
    })]);
    check('16. state-write: an unknown git_templates key is unknown_item_field',
      badTemplates.code === 4 && badTemplates.json?.reason === 'unknown_item_field');

    const minimal = run(repo, ['state-write', '--plan', 'p1', '--from', '{"plan_id":"p1","status":"READY"}']);
    check('16. state-write: a missing mandatory field is bad_from',
      minimal.code === 4 && minimal.json?.reason === 'bad_from'
      && !fs.existsSync(statePath(repo, 'p1')), JSON.stringify(minimal.json));

    planDir(repo, 'p4');
    const noRoot = fullFrom(repo, 'p4');
    delete noRoot.worktrees_root;
    const missingRoot = run(repo, ['state-write', '--plan', 'p4', '--from', JSON.stringify(noRoot)]);
    check('16. state-write: worktrees_root is mandatory',
      missingRoot.code === 4 && missingRoot.json?.reason === 'bad_from'
      && !fs.existsSync(statePath(repo, 'p4')), JSON.stringify(missingRoot.json));

    const nullLists = fullFrom(repo, 'p1');
    nullLists.precondition_cycles = null;
    nullLists.tasks[0].depends_on = null;
    nullLists.tasks[0].areas = null;
    nullLists.tasks[0].resets = null;
    const created = run(repo, ['state-write', '--plan', 'p1', '--from', JSON.stringify(nullLists)]);
    const createdText = readState(repo, 'p1');
    check('16. state-write: null item lists are written as empty lists',
      created.code === 0 && /depends_on: \[\]\n/.test(createdText)
      && /areas: \[\]\n/.test(createdText) && /resets: \[\]\n/.test(createdText)
      && /precondition_cycles: \[\]\n/.test(createdText),
      JSON.stringify(created.json));
    check('16. check: the canonical state with PENDING tasks is consistent',
      run(repo, ['check', '--plan', 'p1']).json?.verdict === 'consistent');

    const inline = run(repo, ['apply-state', '--plan', 'p1', '--task', 'T1', '--event', 'TASK_UPDATED',
      '--set', 'tasks[id=T1].resets=[5]']);
    const inlineText = readState(repo, 'p1');
    check('16. apply-state: --set replaces an item inline list with validated JSON',
      inline.code === 0 && /resets: \[5\]\n/.test(inlineText)
      && Array.isArray(inline.json?.edits_applied?.[0]?.value)
      && inline.json.edits_applied[0].value[0] === 5,
      JSON.stringify(inline.json));
    check('16. check: consistent after the inline-list replace',
      run(repo, ['check', '--plan', 'p1']).json?.verdict === 'consistent');

    const listNull = run(repo, ['apply-state', '--plan', 'p1', '--task', 'T1', '--event', 'TASK_UPDATED',
      '--set', 'tasks[id=T1].resets=null']);
    check('16. apply-state: --set list=null writes an empty list',
      listNull.code === 0 && /resets: \[\]\n/.test(readState(repo, 'p1')),
      JSON.stringify(listNull.json));

    const scalarBrackets = run(repo, ['apply-state', '--plan', 'p1', '--task', 'T1', '--event', 'TASK_UPDATED',
      '--set', 'tasks[id=T1].title=[WIP] Foo', '--set', 'tasks[id=T1].agent={backend}']);
    const scalarText = readState(repo, 'p1');
    check('16. apply-state: scalar values starting with [ or { are not JSON lists',
      scalarBrackets.code === 0 && /title: '\[WIP\] Foo'\n/.test(scalarText)
      && /agent: '\{backend\}'\n/.test(scalarText),
      `${JSON.stringify(scalarBrackets.json)} ${scalarText}`);
    check('16. check: consistent after scalar-bracket values',
      run(repo, ['check', '--plan', 'p1']).json?.verdict === 'consistent');

    const subjectScalar = run(repo, ['apply-state', '--plan', 'p1', '--event', 'PLAN_UPDATED',
      '--set', 'git_templates.integration_subject=[<task-id>] <title>']);
    check('16. apply-state: a bracketed integration_subject stays a scalar',
      subjectScalar.code === 0
      && /integration_subject: '\[<task-id>\] <title>'\n/.test(readState(repo, 'p1')),
      JSON.stringify(subjectScalar.json));

    const logBefore = readLog(repo, 'p1');
    const stateBefore = readState(repo, 'p1');
    for (const forbidden of [
      'plan_id=p9',
      'last_applied_event_id=999',
      'updated=1999-01-01T00:00:00Z',
      'version=2',
      'tasks[id=T1].id=T2',
    ]) {
      const res = run(repo, ['apply-state', '--plan', 'p1', '--event', 'PAUSED', '--set', forbidden]);
      check(`16. apply-state: forbidden path ${forbidden.split('=')[0]}`,
        res.code === 2 && res.json?.reason === 'forbidden_path', JSON.stringify(res.json));
    }
    check('16. apply-state: forbidden paths change nothing',
      readLog(repo, 'p1') === logBefore && readState(repo, 'p1') === stateBefore);

    const nullAppend = run(repo, ['apply-state', '--plan', 'p1', '--task', 'T2', '--event', 'TASK_UPDATED',
      '--append', 'tasks', '--item', JSON.stringify({
        id: 'T2', title: 'Two', status: 'PENDING', depends_on: null, areas: null, resets: null,
      })]);
    const nullAppendText = readState(repo, 'p1');
    check('16. apply-state: --append accepts null list fields as empty lists',
      nullAppend.code === 0 && /id: T2\n/.test(nullAppendText)
      && (nullAppendText.match(/depends_on: \[\]/g) || []).length >= 2,
      JSON.stringify(nullAppend.json));

    const zeroLog = readLog(repo, 'p1');
    const zeroAppend = run(repo, ['apply-state', '--plan', 'p1', '--event', 'BLOCKER_REPORTED', '--append', 'blockers', '--item', JSON.stringify({
      id: 'b1', task: 'loop', category: 'EXTERNAL', description: 'x', reported_by: 'reviewer', event_id: 0,
    })]);
    check('16. apply-state: blocker event_id 0 is bad_item and changes nothing',
      zeroAppend.code === 4 && zeroAppend.json?.reason === 'bad_item'
      && readLog(repo, 'p1') === zeroLog, JSON.stringify(zeroAppend.json));

    planDir(repo, 'p2');
    const blockerMissingId = fullFrom(repo, 'p2', {
      blockers: [{ id: 'b1', task: 'loop', category: 'EXTERNAL', description: 'x', reported_by: 'reviewer' }],
    });
    const badBlocker = run(repo, ['state-write', '--plan', 'p2', '--from', JSON.stringify(blockerMissingId)]);
    check('16. state-write: a blocker without event_id is bad_item',
      badBlocker.code === 4 && badBlocker.json?.reason === 'bad_item'
      && !fs.existsSync(statePath(repo, 'p2')), JSON.stringify(badBlocker.json));

    const zeroBlocker = fullFrom(repo, 'p2', {
      blockers: [{
        id: 'b1', task: 'loop', category: 'EXTERNAL', description: 'x',
        reported_by: 'reviewer', event_id: 0,
      }],
    });
    const badZeroBlocker = run(repo, ['state-write', '--plan', 'p2', '--from', JSON.stringify(zeroBlocker)]);
    check('16. state-write: blocker event_id 0 is bad_item',
      badZeroBlocker.code === 4 && badZeroBlocker.json?.reason === 'bad_item'
      && !fs.existsSync(statePath(repo, 'p2')), JSON.stringify(badZeroBlocker.json));

    const goodBlocker = fullFrom(repo, 'p2', {
      blockers: [{
        id: 'b1', task: 'loop', category: 'EXTERNAL', description: 'x',
        reported_by: 'reviewer', event_id: 1,
      }],
    });
    const createdBlocker = run(repo, ['state-write', '--plan', 'p2', '--from', JSON.stringify(goodBlocker)]);
    check('16. state-write: a blocker with event_id is accepted and since is stamped',
      createdBlocker.code === 0 && /event_id: 1\n/.test(readState(repo, 'p2'))
      && /since: 20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ\n/.test(readState(repo, 'p2')),
      JSON.stringify(createdBlocker.json));

    planDir(repo, 'p3');
    fs.writeFileSync(statePath(repo, 'p3'), 'version: 1\nplan_id: p3\nstatus: RUNNING\n');
    const missing = run(repo, ['check', '--plan', 'p3']);
    check('16. check: missing mandatory state fields are reported',
      missing.code === 0 && missing.json?.verdict === 'inconsistent'
      && missing.json?.defects?.some((defect) => defect.kind === 'missing_field' && defect.path === 'updated')
      && missing.json?.defects?.some((defect) => defect.kind === 'missing_field' && defect.path === 'last_applied_event_id'),
      JSON.stringify(missing.json));

    const p3Before = readState(repo, 'p3');
    const p3Recover = run(repo, ['recover', '--plan', 'p3']);
    check('16. recover: missing mandatory fields are an inconsistent no-op',
      p3Recover.code === 0 && p3Recover.json?.verdict === 'inconsistent'
      && p3Recover.json?.defects?.some((defect) => defect.kind === 'missing_field' && defect.path === 'updated')
      && readState(repo, 'p3') === p3Before,
      JSON.stringify(p3Recover.json));

    planDir(repo, 'p5');
    const p5From = fullFrom(repo, 'p5', { status: 'PLANNED', tasks: [] });
    const p5Created = run(repo, ['state-write', '--plan', 'p5', '--from', JSON.stringify(p5From)]);
    const p5NullRoot = readState(repo, 'p5').replace(/^worktrees_root:.*$/m, 'worktrees_root: null');
    fs.writeFileSync(statePath(repo, 'p5'), p5NullRoot);
    const p5Check = run(repo, ['check', '--plan', 'p5']);
    check('16. check: worktrees_root null is legal while PLANNED',
      p5Created.code === 0 && p5Check.code === 0 && p5Check.json?.verdict === 'consistent'
      && !(p5Check.json?.defects ?? []).some((defect) => defect.kind === 'missing_field'),
      JSON.stringify(p5Check.json));

    planDir(repo, 'p6');
    const p6From = fullFrom(repo, 'p6', { status: 'RUNNING', tasks: [] });
    const p6Created = run(repo, ['state-write', '--plan', 'p6', '--from', JSON.stringify(p6From)]);
    const p6NullRoot = readState(repo, 'p6').replace(/^worktrees_root:.*$/m, 'worktrees_root: null');
    fs.writeFileSync(statePath(repo, 'p6'), p6NullRoot);
    const p6Check = run(repo, ['check', '--plan', 'p6']);
    check('16. check: worktrees_root becomes mandatory from RUNNING on',
      p6Created.code === 0 && p6Check.code === 0 && p6Check.json?.verdict === 'inconsistent'
      && p6Check.json?.defects?.some((defect) => defect.kind === 'missing_field' && defect.path === 'worktrees_root'),
      JSON.stringify(p6Check.json));

    planDir(repo, 'p7');
    const p7From = fullFrom(repo, 'p7', { status: 'PLANNED', tasks: [] });
    const p7Created = run(repo, ['state-write', '--plan', 'p7', '--from', JSON.stringify(p7From)]);
    const p7NullRoot = readState(repo, 'p7').replace(/^worktrees_root:.*$/m, 'worktrees_root: null');
    fs.writeFileSync(statePath(repo, 'p7'), p7NullRoot);
    const p7Root = path.join(root, 'p7-root');
    const p7Resolved = run(repo, ['apply-state', '--plan', 'p7', '--event', 'ROOT_RESOLVED',
      '--set', `worktrees_root=${p7Root}`, '--detail', `root=${p7Root} | base_type=temp`]);
    const p7State = readState(repo, 'p7');
    const p7Log = readLog(repo, 'p7');
    const p7Check = run(repo, ['check', '--plan', 'p7']);
    check('16. apply-state: ROOT_RESOLVED fixes worktrees_root on a PLANNED cycle',
      p7Created.code === 0 && p7Resolved.code === 0 && p7Resolved.json?.event === 'ROOT_RESOLVED'
      && p7State.includes(p7Root)
      && p7Log.split('\n').some((line) => line.includes(' | ROOT_RESOLVED | ') && line.includes(' | ops='))
      && p7Check.code === 0 && p7Check.json?.verdict === 'consistent',
      JSON.stringify(p7Resolved.json));
  }

  // --- 17. damaged/BOM journals, lost tail, pending+damaged verdict -------------
  {
    const damagedRepo = makeRepo(root, 's17a');
    writeState(damagedRepo, 'p1', stateText({ last: 2 }));
    writeLog(damagedRepo, 'p1', [
      logLine(1, 'loop', 'READINESS_PASSED', '-'),
      logLine(2, 'loop', 'APPROVAL', 'by user'),
      '3 | not a valid line',
    ]);
    const damagedAppend = run(damagedRepo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    check('17. append: a damaged tail id is burned, not reused',
      damagedAppend.code === 0 && damagedAppend.json?.event_id === 4
      && readLog(damagedRepo, 'p1').trim().split('\n').pop().startsWith('4 | ')
      && (readLog(damagedRepo, 'p1').match(/^3 \| /gm) || []).length === 1,
      JSON.stringify(damagedAppend.json));

    const bomRepo = makeRepo(root, 's17b');
    writeState(bomRepo, 'p1', stateText({ last: 1 }));
    writeLog(bomRepo, 'p1', [`\uFEFF${logLine(1, 'loop', 'READINESS_PASSED', '-')}`]);
    const bomBefore = run(bomRepo, ['check', '--plan', 'p1']);
    const bomAppend = run(bomRepo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    const bomAfter = run(bomRepo, ['check', '--plan', 'p1']);
    check('17. append: a BOM journal line is parsed and its id is not reused',
      bomBefore.json?.verdict === 'consistent'
      && !(bomBefore.json?.defects ?? []).some((defect) => defect.kind === 'damaged')
      && bomAppend.code === 0 && bomAppend.json?.event_id === 2
      && logIds(readLog(bomRepo, 'p1')).includes(2)
      && !(bomAfter.json?.defects ?? []).some((defect) => defect.kind === 'damaged')
      && bomAfter.json?.verdict === 'consistent',
      JSON.stringify(bomAppend.json));

    const garbageRepo = makeRepo(root, 's17c');
    writeState(garbageRepo, 'p1', stateText({ last: 0 }));
    writeLog(garbageRepo, 'p1', ['garbage line']);
    const garbageState = readState(garbageRepo, 'p1');
    const garbageLog = readLog(garbageRepo, 'p1');
    const garbageRecover = run(garbageRepo, ['recover', '--plan', 'p1']);
    check('17. recover: a wholly damaged journal is not consistent and is not rewritten',
      garbageRecover.code === 0 && garbageRecover.json?.verdict === 'inconsistent'
      && garbageRecover.json?.consistent === false
      && readState(garbageRepo, 'p1') === garbageState
      && readLog(garbageRepo, 'p1') === garbageLog,
      JSON.stringify(garbageRecover.json));

    const lostRepo = makeRepo(root, 's17d');
    writeState(lostRepo, 'p1', stateText({ last: 5 }));
    writeLog(lostRepo, 'p1', [
      logLine(1, 'loop', 'READINESS_PASSED', '-'),
      logLine(2, 'loop', 'APPROVAL', 'by user'),
    ]);
    const lostState = readState(lostRepo, 'p1');
    const lostAppend = run(lostRepo, ['append', '--plan', 'p1', '--event', 'RECOVERY_FAILED', '--detail', 'log tail lost']);
    check('17. append RECOVERY_FAILED: log-only when the state is ahead of the log',
      lostAppend.code === 0 && lostAppend.json?.event_id === 6
      && lostAppend.json?.tail_lost === true && lostAppend.json?.state === null
      && readState(lostRepo, 'p1') === lostState
      && logIds(readLog(lostRepo, 'p1')).join(',') === '1,2,6',
      JSON.stringify(lostAppend.json));

    const pendingRepo = makeRepo(root, 's17e');
    writeState(pendingRepo, 'p1', stateText({ last: 2 }));
    writeLog(pendingRepo, 'p1', [logLine(3, 'loop', 'PAUSED', 'x'), 'not a line']);
    const pendingCheck = run(pendingRepo, ['check', '--plan', 'p1']);
    check('17. check: pending plus only damaged lines is incomplete, not inconsistent',
      pendingCheck.code === 0 && pendingCheck.json?.verdict === 'incomplete'
      && pendingCheck.json?.pending?.[0]?.event_id === 3
      && pendingCheck.json?.defects?.some((defect) => defect.kind === 'damaged'),
      JSON.stringify(pendingCheck.json));

    const spacedRepo = makeRepo(root, 's17f');
    writeState(spacedRepo, 'p1', stateText({ last: 2 }));
    writeLog(spacedRepo, 'p1', [
      logLine(1, 'loop', 'READINESS_PASSED', '-'),
      logLine(2, 'loop', 'APPROVAL', 'by user'),
      ' 3 | damaged with leading space',
    ]);
    const spacedAppend = run(spacedRepo, ['append', '--plan', 'p1', '--event', 'PAUSED']);
    check('17. append: a leading-space damaged id is burned, not reused',
      spacedAppend.code === 0 && spacedAppend.json?.event_id === 4
      && readLog(spacedRepo, 'p1').trim().split('\n').pop().startsWith('4 | ')
      && (readLog(spacedRepo, 'p1').match(/^\s+3 \| /gm) || []).length === 1,
      JSON.stringify(spacedAppend.json));
  }

  // --- 18. corrupt marker delete, index edge cases ----------------------------
  {
    const repo = makeRepo(root, 's18');
    planDir(repo, 'p1');
    const markerPath = path.join(repo, '.execution', 'p1', 'command-launch.marker');
    fs.writeFileSync(markerPath, '{ not json');
    const corruptDelete = run(repo, ['marker', '--plan', 'p1', '--op', 'delete']);
    check('18. marker delete: a corrupt JSON marker is deleted',
      corruptDelete.code === 0 && corruptDelete.json?.deleted === true
      && !fs.existsSync(markerPath), JSON.stringify(corruptDelete.json));

    const markerEqualsWrite = run(repo, ['marker', '--plan=p1', '--op=write', '--command=exec', '--args=--resend']);
    const markerEqualsCheck = run(repo, ['marker', '--plan=p1', '--op=check', '--args=--resend']);
    check('18. marker: --args=--text is accepted and digested',
      markerEqualsWrite.code === 0 && markerEqualsCheck.json?.digest_match === true,
      JSON.stringify(markerEqualsCheck.json));

    const create = run(repo, ['index', '--plan', 'p1', '--op', 'create', '--status', 'RUNNING', '--branch', 'exec/p1']);
    check('18. index create: explicit status and branch succeed', create.code === 0);
    const completedCreate = run(repo, ['index', '--plan', 'p1', '--op', 'create', '--status', 'RUNNING', '--branch', 'exec/p1', '--completed']);
    check('18. index create: --completed is refused', completedCreate.code === 2
      && completedCreate.json?.reason === 'unknown_argument');
    const missingBranch = run(repo, ['index', '--plan', 'p2', '--op', 'create', '--status', 'RUNNING']);
    check('18. index create: a missing branch is missing_argument',
      missingBranch.code === 2 && missingBranch.json?.reason === 'missing_argument');

    const indexFile = path.join(repo, '.execution', 'index.md');
    fs.writeFileSync(indexFile, [
      `p3 | RUNNING | exec/p3 | ${OLD} | -|keep`,
      `p4 | RUNNING | exec/p4 | ${OLD} | - | keep me`,
      '',
    ].join('\n'));
    const noSpace = run(repo, ['index', '--plan=p3', '--op=update', '--status=PAUSED']);
    const space = run(repo, ['index', '--plan=p4', '--op=update', '--status=PAUSED']);
    const indexText = fs.readFileSync(indexFile, 'utf8');
    check('18. index update: >5 fields are preserved byte-for-byte',
      noSpace.code === 0 && space.code === 0
      && indexText.includes(`p3 | PAUSED | exec/p3 | ${OLD} | -|keep`)
      && indexText.includes(`p4 | PAUSED | exec/p4 | ${OLD} | - | keep me`),
      indexText);

    const equalsFlag = run(repo, ['index', '--plan=p3', '--op=update', '--status=COMPLETED']);
    check('18. index update: --flag=value is accepted',
      equalsFlag.code === 0 && fs.readFileSync(indexFile, 'utf8').includes('p3 | COMPLETED |'));
  }

  // --- 19. blocked_from: set/clear, status consistency -------------------------
  {
    const repo = makeRepo(root, 's19');
    writeState(repo, 'p1', stateText({ status: 'RUNNING', last: 1 }));
    writeLog(repo, 'p1', [logLine(1, 'loop', 'READINESS_PASSED', '-')]);
    const set = run(repo, ['apply-state', '--plan', 'p1', '--event', 'TRANSITION', '--set', 'blocked_from=RUNNING']);
    check('19. blocked_from set on a legacy state inserts the field atomically',
      set.code === 0 && /^blocked_from: RUNNING$/m.test(readState(repo, 'p1')),
      JSON.stringify(set.json));

    const clear = run(repo, ['apply-state', '--plan', 'p1', '--event', 'UNBLOCK',
      '--setnull', 'blocked_from', '--reason', 'blocked origin cleared']);
    check('19. blocked_from clear writes canonical null with the reason',
      clear.code === 0
      && /^blocked_from: null  # blocked origin cleared$/m.test(readState(repo, 'p1')),
      JSON.stringify(clear.json));

    writeState(repo, 'p1', stateText({ status: 'RUNNING', last: 1, blockedFrom: 'RUNNING' }));
    writeLog(repo, 'p1', [logLine(1, 'loop', 'READINESS_PASSED', '-')]);
    const runningWithOrigin = run(repo, ['check', '--plan', 'p1']);
    check('19. check flags a non-BLOCKED status with blocked_from set',
      runningWithOrigin.code === 0 && runningWithOrigin.json?.verdict === 'inconsistent'
      && (runningWithOrigin.json?.defects ?? []).some((d) => d.kind === 'blocked_from_mismatch'),
      JSON.stringify(runningWithOrigin.json));

    writeState(repo, 'p1', stateText({ status: 'BLOCKED', last: 1, blockedFrom: null }));
    writeLog(repo, 'p1', [logLine(1, 'loop', 'READINESS_PASSED', '-')]);
    const blockedWithout = run(repo, ['check', '--plan', 'p1']);
    check('19. check flags BLOCKED with blocked_from null',
      blockedWithout.code === 0 && blockedWithout.json?.verdict === 'inconsistent'
      && (blockedWithout.json?.defects ?? []).some((d) => d.kind === 'blocked_from_mismatch'),
      JSON.stringify(blockedWithout.json));

    writeState(repo, 'p1', stateText({ status: 'BLOCKED', last: 1, includeBlockedFrom: false }));
    writeLog(repo, 'p1', [logLine(1, 'loop', 'TRANSITION', 'RUNNING→BLOCKED')]);
    const legacyCheck = run(repo, ['check', '--plan', 'p1']);
    check('F2. legacy BLOCKED without the field and with a log origin is consistent + INFO warning',
      legacyCheck.code === 0 && legacyCheck.json?.verdict === 'consistent'
      && (legacyCheck.json?.warnings ?? []).some((w) => w.flag === 'blocked_from_missing_legacy'),
      JSON.stringify(legacyCheck.json));
    const legacyRecover = run(repo, ['recover', '--plan', 'p1']);
    check('F2. recover no-pending accepts the same legacy state as consistent',
      legacyRecover.code === 0 && legacyRecover.json?.verdict === 'consistent',
      JSON.stringify(legacyRecover.json));

    writeState(repo, 'p1', stateText({ status: 'BLOCKED', last: 1, blockedFrom: 'RUNNING' }));
    writeLog(repo, 'p1', [logLine(1, 'loop', 'TRANSITION', 'PLANNING→BLOCKED')]);
    const explicitMismatch = run(repo, ['check', '--plan', 'p1']);
    check('F2. an explicit blocked_from that disagrees with the log is inconsistent',
      explicitMismatch.code === 0 && explicitMismatch.json?.verdict === 'inconsistent'
      && (explicitMismatch.json?.defects ?? []).some((d) => d.kind === 'blocked_from_mismatch'),
      JSON.stringify(explicitMismatch.json));
    const explicitRecover = run(repo, ['recover', '--plan', 'p1']);
    check('F2. recover no-pending does not hide an explicit blocked_from mismatch',
      explicitRecover.code === 0 && explicitRecover.json?.verdict === 'inconsistent'
      && (explicitRecover.json?.defects ?? []).some((d) => d.kind === 'blocked_from_mismatch'),
      JSON.stringify(explicitRecover.json));

    writeState(repo, 'p1', stateText({ status: 'BLOCKED', last: 1, blockedFrom: 'PLANNING' }));
    writeLog(repo, 'p1', [logLine(1, 'loop', 'READINESS_PASSED', '-')]);
    const blockedWith = run(repo, ['check', '--plan', 'p1']);
    check('19. check accepts BLOCKED with a valid blocked_from',
      blockedWith.code === 0 && blockedWith.json?.verdict === 'consistent',
      JSON.stringify(blockedWith.json));

    writeState(repo, 'p1', stateText({ status: 'BLOCKED', last: 1, blockedFrom: 'WEIRD' }));
    writeLog(repo, 'p1', [logLine(1, 'loop', 'READINESS_PASSED', '-')]);
    const badOrigin = run(repo, ['check', '--plan', 'p1']);
    check('19. check flags an unknown blocked_from value',
      badOrigin.code === 0 && (badOrigin.json?.defects ?? []).some((d) => d.kind === 'bad_blocked_from'),
      JSON.stringify(badOrigin.json));
  }

  // --- 20. budget.max_infra_retries: canonical default and override ------------
  {
    const repo = makeRepo(root, 's20');
    planDir(repo, 'p1');
    planDir(repo, 'p2');
    const createdDefault = run(repo, ['state-write', '--plan', 'p1', '--from', JSON.stringify(fullFrom(repo, 'p1'))]);
    const defaultText = readState(repo, 'p1');
    check('20. state-write writes canonical blocked_from null and max_infra_retries 2',
      createdDefault.code === 0
      && /^blocked_from: null$/m.test(defaultText)
      && /^  max_infra_retries: 2$/m.test(defaultText),
      JSON.stringify(createdDefault.json));

    const overridden = fullFrom(repo, 'p2');
    overridden.budget = { ...overridden.budget, max_infra_retries: 1 };
    const createdOverride = run(repo, ['state-write', '--plan', 'p2', '--from', JSON.stringify(overridden)]);
    check('20. state-write preserves an explicit max_infra_retries',
      createdOverride.code === 0 && /^  max_infra_retries: 1$/m.test(readState(repo, 'p2')),
      JSON.stringify(createdOverride.json));

    planDir(repo, 'p3');
    const withBlockedFrom = fullFrom(repo, 'p3');
    withBlockedFrom.blocked_from = null;
    const createdBlockedFrom = run(repo, ['state-write', '--plan', 'p3', '--from', JSON.stringify(withBlockedFrom)]);
    check('F7. state-write --from accepts blocked_from null',
      createdBlockedFrom.code === 0 && /^blocked_from: null$/m.test(readState(repo, 'p3')),
      JSON.stringify(createdBlockedFrom.json));

    planDir(repo, 'p4');
    const invalidBlockedFrom = fullFrom(repo, 'p4');
    invalidBlockedFrom.blocked_from = 'RUNNING';
    const createdInvalid = run(repo, ['state-write', '--plan', 'p4', '--from', JSON.stringify(invalidBlockedFrom)]);
    check('F7. state-write --from rejects blocked_from on a non-BLOCKED creation',
      createdInvalid.code === 4 && createdInvalid.json?.reason === 'bad_from',
      JSON.stringify(createdInvalid.json));

    const bumped = run(repo, ['apply-state', '--plan', 'p1', '--event', 'TRANSITION',
      '--set', 'budget.max_infra_retries=3']);
    writeLog(repo, 'p1', [logLine(1, 'loop', 'READINESS_PASSED', '-')]);
    const checked = run(repo, ['check', '--plan', 'p1']);
    check('20. max_infra_retries accepts a non-negative integer override',
      bumped.code === 0 && /^  max_infra_retries: 3$/m.test(readState(repo, 'p1'))
      && checked.code === 0 && checked.json?.verdict === 'consistent',
      JSON.stringify(checked.json));

    const zero = run(repo, ['apply-state', '--plan', 'p1', '--event', 'TRANSITION',
      '--set', 'budget.max_infra_retries=0']);
    check('20. max_infra_retries=0 is a valid budget value', zero.code === 0,
      JSON.stringify(zero.json));

    const bad = run(repo, ['apply-state', '--plan', 'p1', '--event', 'TRANSITION',
      '--set', 'budget.max_infra_retries=abc']);
    check('20. a non-numeric max_infra_retries is bad_value',
      bad.code === 4 && bad.json?.reason === 'bad_value', JSON.stringify(bad.json));

    const leadingZero = run(repo, ['apply-state', '--plan', 'p1', '--event', 'TRANSITION',
      '--set', 'budget.max_infra_retries=09']);
    check('20. a leading zero max_infra_retries is bad_value',
      leadingZero.code === 4 && leadingZero.json?.reason === 'bad_value', JSON.stringify(leadingZero.json));
  }

  // --- 21. cancel append on an inconsistent journal ----------------------------
  {
    const repo = makeRepo(root, 's21');
    writeState(repo, 'p1', stateText({ status: 'RUNNING', last: 3 }));
    writeLog(repo, 'p1', [
      logLine(1, 'loop', 'READINESS_PASSED', '-'),
      logLine(1, 'loop', 'APPROVAL', 'by user'),
      '3 | not a valid line',
    ]);
    const before = run(repo, ['check', '--plan', 'p1']);
    const cancelAppend = run(repo, ['append', '--plan', 'p1', '--event', 'CANCEL_REQUEST']);
    check('21. append CANCEL_REQUEST proceeds on an inconsistent journal',
      before.code === 0 && before.json?.verdict === 'inconsistent'
      && (before.json?.defects ?? []).some((defect) => defect.kind === 'duplicate_id')
      && (before.json?.defects ?? []).some((defect) => defect.kind === 'damaged')
      && cancelAppend.code === 0 && cancelAppend.json?.event_id === 4
      && cancelAppend.json?.event_id > 3
      && readLog(repo, 'p1').trim().split('\n').pop().startsWith('4 | '),
      `${JSON.stringify(before.json)} ${JSON.stringify(cancelAppend.json)}`);
  }

  finish();
});
