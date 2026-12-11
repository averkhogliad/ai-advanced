/**
 * transitions.mjs — task and loop transition tables of the Dev Loop as data.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-2.md, sections 3, 3.2, 3.4 and 12;
 * canonical behavior: references/state-machine.md sections 2, 4, 5, 6, 7.
 *
 * A row is `{ level, from, to, clauses[] }`. A clause carries the guard names
 * (predicates in guards.mjs), the evidence requirement, the WAL event name and
 * the edit template. The tables are intentionally arrays, not switches: the
 * smoke test enumerates every row and clause.
 *
 * Edit templates use `$task` in paths and `$from`, `$to`, `$iteration_new`,
 * `$session_new`, `$branch`, `$worktree` as values resolved by dev-loop-op.mjs.
 * A missing optional value (branch/worktree) removes that edit.
 *
 * Node stdlib only; no I/O and no mutation here.
 */

export const TASK_STATUSES = Object.freeze([
  'PENDING', 'READY', 'RUNNING', 'REVIEW', 'REWORK', 'INTEGRATION', 'INTEGRATED',
  'DONE', 'BLOCKED',
]);

export const LOOP_STATUSES = Object.freeze([
  'READY', 'PLANNING', 'PLANNED', 'RUNNING', 'GATE', 'PAUSED', 'BLOCKED',
  'COMPLETED', 'CANCELLED',
]);

export const TASK_TERMINAL = Object.freeze(['DONE']);
export const LOOP_TERMINAL = Object.freeze(['COMPLETED', 'CANCELLED']);
export const BLOCKED_ORIGINS = Object.freeze(['RUNNING', 'GATE', 'PLANNING', 'PLANNED']);

const taskStatus = (value) => ({ op: 'set', path: 'tasks[id=$task].status', value });
const loopStatus = (value) => ({ op: 'set', path: 'status', value });
const setBlockedFrom = () => ({ op: 'set', path: 'blocked_from', value: '$from' });
const clearBlockedFrom = () => ({
  op: 'set-null', path: 'blocked_from', reason: 'blocked origin cleared',
});
const clearPausedFrom = () => ({
  op: 'set-null', path: 'paused_from', reason: 'resumed',
});

const clause = (name, guards, event, edits, evidence = false, minEvidence = 1) => ({
  name, guards, event, edits, evidence, minEvidence,
});

/**
 * Task transitions — mirror of state-machine.md section 4 after the stage-2
 * doc fixes (PENDING->BLOCKED, READY->BLOCKED, REVIEW->BLOCKED iteration_limit,
 * plan_update clauses, READY->RUNNING iteration first/keep).
 */
export const TASK_ROWS = Object.freeze([
  {
    level: 'task', from: 'PENDING', to: 'READY',
    clauses: [clause('default', ['deps_done'], 'TRANSITION', [taskStatus('READY')])],
  },
  {
    level: 'task', from: 'READY', to: 'RUNNING',
    clauses: [clause('default', ['slot_free', 'areas_clear', 'branch_template'], 'TRANSITION', [
      taskStatus('RUNNING'),
      { op: 'set', path: 'tasks[id=$task].iteration', value: '$iteration_new' },
      { op: 'set', path: 'tasks[id=$task].session', value: '$session_new' },
      { op: 'set', path: 'tasks[id=$task].infra_retries', value: 0 },
      { op: 'set', path: 'tasks[id=$task].branch', value: '$branch' },
      { op: 'set', path: 'tasks[id=$task].worktree', value: '$worktree' },
    ])],
  },
  {
    level: 'task', from: 'READY', to: 'BLOCKED',
    clauses: [clause('prelaunch_blocker', ['blocker_recorded'], 'TRANSITION', [
      taskStatus('BLOCKED'),
    ], true)],
  },
  {
    level: 'task', from: 'PENDING', to: 'BLOCKED',
    clauses: [clause('pending_blocker', ['blocker_recorded'], 'TRANSITION', [
      taskStatus('BLOCKED'),
    ], true)],
  },
  {
    level: 'task', from: 'RUNNING', to: 'REVIEW',
    clauses: [clause('coder_done', [], 'TRANSITION', [taskStatus('REVIEW')], true)],
  },
  {
    level: 'task', from: 'RUNNING', to: 'REWORK',
    clauses: [
      clause('coder_failed', ['iteration_lt_max'], 'TRANSITION', [
        taskStatus('REWORK'),
      ], true),
      clause('plan_update', [], 'TRANSITION', [
        taskStatus('REWORK'),
        { op: 'set', path: 'tasks[id=$task].infra_retries', value: 0 },
      ], true),
    ],
  },
  {
    level: 'task', from: 'RUNNING', to: 'BLOCKED',
    clauses: [
      clause('coder_blocked', ['blocker_recorded'], 'TRANSITION', [taskStatus('BLOCKED')], true),
      clause('iteration_limit', ['iteration_ge_max'], 'TRANSITION', [taskStatus('BLOCKED')], true),
      clause('infra_exhausted', ['infra_ge_cap', 'blocker_recorded'], 'TRANSITION', [
        taskStatus('BLOCKED'),
      ], true),
    ],
  },
  {
    level: 'task', from: 'RUNNING', to: 'RUNNING',
    clauses: [clause('infra_retry', ['infra_lt_cap'], 'INFRA_RETRY', [
      { op: 'bump', path: 'tasks[id=$task].infra_retries', n: 1 },
      { op: 'bump', path: 'tasks[id=$task].session', n: 1 },
    ], true)],
  },
  {
    level: 'task', from: 'REVIEW', to: 'REWORK',
    clauses: [
      clause('review_rework', ['iteration_lt_max', 'reset_performed'], 'TRANSITION', [
        taskStatus('REWORK'),
      ], true),
      clause('plan_update', [], 'TRANSITION', [
        taskStatus('REWORK'),
        { op: 'set', path: 'tasks[id=$task].infra_retries', value: 0 },
      ], true),
    ],
  },
  {
    level: 'task', from: 'REVIEW', to: 'BLOCKED',
    clauses: [
      clause('review_blocked', ['blocker_recorded'], 'TRANSITION', [taskStatus('BLOCKED')], true),
      clause('iteration_limit', ['iteration_ge_max'], 'TRANSITION', [taskStatus('BLOCKED')], true),
    ],
  },
  {
    level: 'task', from: 'REVIEW', to: 'INTEGRATION',
    clauses: [clause('review_pass', [], 'TRANSITION', [taskStatus('INTEGRATION')], true)],
  },
  {
    level: 'task', from: 'REWORK', to: 'RUNNING',
    clauses: [clause('default', ['branch_template'], 'TRANSITION', [
      taskStatus('RUNNING'),
      { op: 'bump', path: 'tasks[id=$task].iteration', n: 1 },
      { op: 'set', path: 'tasks[id=$task].session', value: 1 },
      { op: 'set', path: 'tasks[id=$task].infra_retries', value: 0 },
      { op: 'set', path: 'tasks[id=$task].branch', value: '$branch' },
      { op: 'set', path: 'tasks[id=$task].worktree', value: '$worktree' },
    ])],
  },
  {
    level: 'task', from: 'INTEGRATION', to: 'INTEGRATED',
    clauses: [clause('staged_green', [], 'TRANSITION', [taskStatus('INTEGRATED')], true)],
  },
  {
    level: 'task', from: 'INTEGRATION', to: 'REWORK',
    clauses: [
      clause('tests_red', ['iteration_lt_max'], 'TRANSITION', [taskStatus('REWORK')], true),
      clause('plan_update', [], 'TRANSITION', [taskStatus('REWORK')], true),
    ],
  },  {
    level: 'task', from: 'INTEGRATION', to: 'BLOCKED',
    clauses: [clause('integration_unresolved', ['blocker_recorded'], 'TRANSITION', [
      taskStatus('BLOCKED'),
    ], true)],
  },
  {
    level: 'task', from: 'INTEGRATED', to: 'DONE',
    clauses: [clause('integration_pass', [], 'TRANSITION', [taskStatus('DONE')], true)],
  },
  {
    level: 'task', from: 'INTEGRATED', to: 'REWORK',
    clauses: [
      clause('integration_fail', [], 'TRANSITION', [
        taskStatus('REWORK'),
        { op: 'bump', path: 'tasks[id=$task].iteration', n: 1 },
        { op: 'set', path: 'tasks[id=$task].infra_retries', value: 0 },
      ], true),
      clause('plan_update', [], 'TRANSITION', [
        taskStatus('REWORK'),
        { op: 'set', path: 'tasks[id=$task].infra_retries', value: 0 },
      ], true),
    ],
  },
  {
    level: 'task', from: 'INTEGRATED', to: 'BLOCKED',
    clauses: [
      clause('plan_outside', ['blocker_recorded'], 'TRANSITION', [taskStatus('BLOCKED')], true),
      clause('iteration_limit', ['iteration_ge_max'], 'TRANSITION', [taskStatus('BLOCKED')], true),
    ],
  },
  {
    level: 'task', from: 'BLOCKED', to: 'READY',
    clauses: [clause('unblock', ['last_blocker_external', 'unblock_recorded', 'iteration_lt_max'],
      'TRANSITION', [taskStatus('READY')], true)],
  },
]);

/**
 * Loop transitions — mirror of state-machine.md section 2 after the stage-2
 * doc fixes (blocked_from on entry, clear on exit, kind labels).
 */
export const LOOP_ROWS = Object.freeze([
  {
    level: 'loop', from: 'READY', to: 'PLANNING',
    clauses: [clause('default', ['approval_recorded', 'planning_lane_free'], 'TRANSITION', [
      loopStatus('PLANNING'),
    ])],
  },
  {
    level: 'loop', from: 'PLANNING', to: 'RUNNING',
    clauses: [clause('default', ['plan_fixed', 'dev_lane_free'], 'TRANSITION', [
      loopStatus('RUNNING'),
    ], true)],
  },
  {
    level: 'loop', from: 'PLANNING', to: 'PLANNED',
    clauses: [clause('default', [], 'TRANSITION', [loopStatus('PLANNED')], true)],
  },
  {
    level: 'loop', from: 'PLANNED', to: 'RUNNING',
    clauses: [clause('default', ['preconditions_completed', 'plan_base_intact', 'dev_lane_free'],
      'TRANSITION', [loopStatus('RUNNING')])],
  },
  {
    level: 'loop', from: 'PLANNED', to: 'BLOCKED',
    clauses: [
      clause('gate_exhausted', [], 'TRANSITION', [loopStatus('BLOCKED'), setBlockedFrom()], true),
      clause('planning_problem', [], 'TRANSITION', [loopStatus('BLOCKED'), setBlockedFrom()], true),
    ],
  },
  {
    level: 'loop', from: 'PLANNING', to: 'BLOCKED',
    clauses: [clause('planning_problem', [], 'TRANSITION', [
      loopStatus('BLOCKED'), setBlockedFrom(),
    ], true)],
  },
  {
    level: 'loop', from: 'RUNNING', to: 'GATE',
    clauses: [clause('default', ['tasks_all_done'], 'GATE_ROUND', [
      loopStatus('GATE'),
      { op: 'bump', path: 'budget.gate_rounds_used', n: 1 },
    ])],
  },
  {
    level: 'loop', from: 'RUNNING', to: 'BLOCKED',
    clauses: [clause('no_executable', ['no_executable', 'blocker_recorded'], 'TRANSITION', [
      loopStatus('BLOCKED'),
      setBlockedFrom(),
    ])],
  },
  {
    level: 'loop', from: 'GATE', to: 'COMPLETED',
    clauses: [clause('default', [], 'TRANSITION', [loopStatus('COMPLETED')], true, 2)],
  },
  {
    level: 'loop', from: 'GATE', to: 'RUNNING',
    clauses: [clause('follow_up', ['gate_rounds_lt_max'], 'TRANSITION', [
      loopStatus('RUNNING'),
    ], true)],
  },
  {
    level: 'loop', from: 'GATE', to: 'BLOCKED',
    clauses: [clause('rounds_exhausted', ['gate_rounds_ge_max', 'blocker_recorded'], 'TRANSITION', [
      loopStatus('BLOCKED'),
      setBlockedFrom(),
    ], true)],
  },
  {
    level: 'loop', from: 'RUNNING', to: 'PAUSED',
    clauses: [clause('default', [], 'PAUSED', [
      loopStatus('PAUSED'),
      { op: 'set', path: 'paused_from', value: '$from' },
    ], true)],
  },
  {
    level: 'loop', from: 'GATE', to: 'PAUSED',
    clauses: [clause('default', [], 'PAUSED', [
      loopStatus('PAUSED'),
      { op: 'set', path: 'paused_from', value: '$from' },
    ], true)],
  },
  {
    level: 'loop', from: 'PAUSED', to: 'RUNNING',
    clauses: [clause('default', ['target_is_paused_from', 'dev_lane_free'], 'RESUMED', [
      loopStatus('RUNNING'), clearPausedFrom(),
    ], true)],
  },
  {
    level: 'loop', from: 'PAUSED', to: 'GATE',
    clauses: [clause('default', ['target_is_paused_from'], 'RESUMED', [
      loopStatus('GATE'), clearPausedFrom(),
    ], true)],
  },
  {
    level: 'loop', from: 'BLOCKED', to: 'RUNNING',
    clauses: [clause('default', ['unblock_loop', 'dev_lane_free'], 'RESUMED', [
      loopStatus('RUNNING'), clearBlockedFrom(),
    ], true)],
  },
  {
    level: 'loop', from: 'BLOCKED', to: 'PLANNING',
    clauses: [clause('default', ['blocked_origin_matches:PLANNING', 'unblock_loop'], 'RESUMED', [
      loopStatus('PLANNING'), clearBlockedFrom(),
    ], true)],
  },
  {
    level: 'loop', from: 'BLOCKED', to: 'PLANNED',
    clauses: [clause('default', ['blocked_origin_matches:PLANNED', 'unblock_loop'], 'RESUMED', [
      loopStatus('PLANNED'), clearBlockedFrom(),
    ], true)],
  },
  {
    level: 'loop', from: '*', to: 'CANCELLED',
    clauses: [clause('default', ['not_terminal'], 'CANCELLED', [
      loopStatus('CANCELLED'), clearPausedFrom(), clearBlockedFrom(),
    ], true)],
  },
]);

function matches(row, from, to) {
  return (row.from === from || row.from === '*') && row.to === to;
}

/** All rows of the requested level with a matching from/to pair. */
export function rowsFor(level, from, to) {
  const rows = level === 'task' ? TASK_ROWS : LOOP_ROWS;
  return rows.filter((row) => matches(row, from, to));
}

/** True when the pair is explicitly forbidden for the level. */
export function forbiddenPair(level, from, to) {
  if (level === 'task') {
    if (from === 'DONE') return true;
    if (from === 'BLOCKED' && to === 'RUNNING') return true;
    if (from === 'COMPLETED' || from === 'CANCELLED') return true;
    return false;
  }
  if (from === 'COMPLETED' || from === 'CANCELLED' || from === 'INIT') return true;
  if (from === 'PLANNED' && to === 'PAUSED') return true;
  return false;
}

/** The status sets of the level. */
export function statusesFor(level) {
  return level === 'task' ? TASK_STATUSES : LOOP_STATUSES;
}
