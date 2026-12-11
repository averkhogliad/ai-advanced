/**
 * guards.mjs — pure guard predicates and dispatch computations of the Dev Loop.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-2.md, sections 2.3, 3.3 and 12;
 * canonical behavior: references/state-machine.md sections 2, 4, 5, 6, 7.
 *
 * Every predicate is a pure function of `ctx` and returns `true` or
 * `{ reason, detail }`. The context is assembled by dev-loop-op.mjs:
 *
 *   {
 *     data,                 // typed state (state-io readData)
 *     task,                 // the task under transition, or null for loop rows
 *     args,                 // { to, branch, worktree, ... }
 *     level,                // 'task' | 'loop'
 *     entries,              // parsed log.md entries (read-only facts)
 *     index,                // [{ plan, status, blocked_from }] of other cycles
 *     preconditionStatuses, // Map<plan-id, status|null>
 *     planBaseHead,         // git rev-parse <base_branch>, or null
 *     originTarget,         // recovered BLOCKED origin target, or null
 *     iterationNew,         // computed entry iteration for launch rows
 *   }
 *
 * No I/O, no mutation, no timestamps.
 */

import { BLOCKED_ORIGINS } from './transitions.mjs';

export const DEFAULT_MAX_INFRA_RETRIES = 2;
const BLOCKER_CATEGORIES = new Set(['IMPLEMENTATION', 'REVIEW', 'PLAN', 'EXTERNAL']);

function fail(reason, detail) {
  return { reason, detail };
}

export function taskById(data, id) {
  return data.tasks.find((task) => task.id === id) ?? null;
}

export function infraCap(data) {
  const cap = data?.budget?.max_infra_retries;
  return Number.isSafeInteger(cap) && cap >= 0 ? cap : DEFAULT_MAX_INFRA_RETRIES;
}

export function iterationFirstOrKeep(task) {
  return Number.isSafeInteger(task?.iteration) && task.iteration > 0 ? task.iteration : 1;
}

export function sessionNext(task) {
  return Number.isSafeInteger(task?.session) && task.session > 0 ? task.session + 1 : 1;
}

export function iterationNext(task) {
  return (Number.isSafeInteger(task?.iteration) ? task.iteration : 0) + 1;
}

/** Resolve `exec/<task-id>-r<N>` and `exec/{{task-id}}-r{{iteration}}` templates. */
export function resolveBranchTemplate(template, { taskId, iteration }) {
  if (typeof template !== 'string' || template === '') return null;
  return template
    .replace(/\{\{\s*task-id\s*\}\}/g, taskId)
    .replace(/\{\{\s*iteration\s*\}\}/g, String(iteration))
    .replace(/<task-id>/g, taskId)
    .replace(/<N>/g, String(iteration))
    .replace(/<iteration>/g, String(iteration));
}

function lastLogEntry(entries, predicate) {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (predicate(entries[i], i)) return entries[i];
  }
  return null;
}

function categoryOf(entry) {
  const match = /(?:^|\s)category=([A-Z]+)/.exec(entry?.detail ?? '');
  return match ? match[1] : null;
}

function taskSubject(ctx) {
  return ctx.level === 'loop' ? 'loop' : ctx.task?.id;
}

/** Category of the last BLOCKER_REPORTED for the subject, or null. */
export function lastBlockerCategory(ctx) {
  const subject = taskSubject(ctx);
  const entry = lastLogEntry(ctx.entries, (item) => (
    item.event === 'BLOCKER_REPORTED' && item.subject === subject
  ));
  if (entry) return categoryOf(entry);
  const blockers = (ctx.data.blockers ?? []).filter((blocker) => blocker.task === subject);
  return blockers.length ? blockers[blockers.length - 1].category : null;
}

function hasUnblockAfterLastBlocker(ctx) {
  const subject = taskSubject(ctx);
  let lastBlockerIndex = -1;
  for (let i = 0; i < ctx.entries.length; i++) {
    const entry = ctx.entries[i];
    if (entry.event === 'BLOCKER_REPORTED' && entry.subject === subject) lastBlockerIndex = i;
  }
  for (let i = lastBlockerIndex + 1; i < ctx.entries.length; i++) {
    const entry = ctx.entries[i];
    if (entry.event === 'UNBLOCK' && entry.subject === subject) return true;
  }
  return false;
}

const GUARDS = {
  deps_done(ctx) {
    const tasks = new Map(ctx.data.tasks.map((task) => [task.id, task]));
    const missing = [];
    const incomplete = [];
    for (const dep of ctx.task?.depends_on ?? []) {
      const target = tasks.get(dep);
      if (!target) missing.push(dep);
      else if (target.status !== 'DONE') incomplete.push(`${dep}(${target.status})`);
    }
    if (missing.length) return fail('dep_missing', `missing dependencies: ${missing.join(', ')}`);
    if (incomplete.length) return fail('deps_incomplete', `dependencies are not DONE: ${incomplete.join(', ')}`);
    return true;
  },

  slot_free(ctx) {
    const max = Number.isSafeInteger(ctx.data.budget?.max_parallel) ? ctx.data.budget.max_parallel : 3;
    const running = ctx.data.tasks.filter((task) => task.status === 'RUNNING').length;
    if (running >= max) return fail('slot_full', `RUNNING=${running}, max_parallel=${max}`);
    return true;
  },

  areas_clear(ctx) {
    const mine = new Set(ctx.task?.areas ?? []);
    const busy = (ctx.data.tasks ?? [])
      .filter((task) => task.status === 'RUNNING' && task.id !== ctx.task?.id)
      .flatMap((task) => task.areas ?? []);
    const overlap = [...new Set(busy)].filter((area) => mine.has(area));
    if (overlap.length) return fail('areas_conflict', `[${[...mine].join(', ')}] ∩ RUNNING=[${overlap.join(', ')}]`);
    return true;
  },

  iteration_lt_max(ctx) {
    const max = ctx.data.budget?.max_iterations_per_task;
    const iteration = ctx.task?.iteration;
    if (Number.isSafeInteger(max) && Number.isSafeInteger(iteration) && iteration < max) return true;
    return fail('iteration_max', `iteration=${iteration}, max_iterations_per_task=${max}`);
  },

  iteration_ge_max(ctx) {
    const max = ctx.data.budget?.max_iterations_per_task;
    const iteration = ctx.task?.iteration;
    if (Number.isSafeInteger(max) && Number.isSafeInteger(iteration) && iteration >= max) return true;
    return fail('iteration_below_max', `iteration=${iteration}, max_iterations_per_task=${max}`);
  },

  infra_lt_cap(ctx) {
    const cap = infraCap(ctx.data);
    const retries = ctx.task?.infra_retries;
    if (Number.isSafeInteger(retries) && retries < cap) return true;
    return fail('infra_cap_exhausted', `infra_retries=${retries}, max_infra_retries=${cap}`);
  },

  infra_ge_cap(ctx) {
    const cap = infraCap(ctx.data);
    const retries = ctx.task?.infra_retries;
    if (Number.isSafeInteger(retries) && retries >= cap) return true;
    return fail('infra_below_cap', `infra_retries=${retries}, max_infra_retries=${cap}`);
  },

  reset_performed(ctx) {
    const iteration = ctx.task?.iteration;
    if (iteration !== 5 && iteration !== 10) return true;
    const resets = (ctx.task?.resets ?? []).map((value) => String(value));
    if (resets.includes(String(iteration))) return true;
    return fail('reset_required', `a Strategy Reset is required at iteration ${iteration}`);
  },

  branch_template(ctx) {
    if (ctx.args.branch === undefined) return true;
    const template = ctx.data.git_templates?.task_branch;
    const expected = resolveBranchTemplate(template, {
      taskId: ctx.task?.id,
      iteration: ctx.iterationNew ?? ctx.task?.iteration,
    });
    if (expected !== null && ctx.args.branch === expected) return true;
    return fail('branch_template', `branch "${ctx.args.branch}" does not match "${String(template)}" -> "${String(expected)}"`);
  },

  blocker_recorded(ctx) {
    const subject = taskSubject(ctx);
    const blockers = (ctx.data.blockers ?? []).filter((blocker) => blocker.task === subject);
    if (blockers.some((blocker) => BLOCKER_CATEGORIES.has(blocker.category))) return true;
    return fail('blocker_missing', `no recorded blocker for ${subject}`);
  },

  last_blocker_external(ctx) {
    const category = lastBlockerCategory(ctx);
    if (category === null) return fail('blocker_terminal', 'no BLOCKER_REPORTED event for the task');
    if (category !== 'EXTERNAL') {
      return fail('blocker_terminal', `the last blocker category is ${category}, only EXTERNAL is clearable`);
    }
    return true;
  },

  unblock_recorded(ctx) {
    if (hasUnblockAfterLastBlocker(ctx)) return true;
    return fail('unblock_missing', 'no UNBLOCK event after the last BLOCKER_REPORTED');
  },

  tasks_all_done(ctx) {
    if (ctx.data.tasks.length > 0 && ctx.data.tasks.every((task) => task.status === 'DONE')) return true;
    return fail('tasks_not_all_done', 'not every task is DONE');
  },

  no_executable(ctx) {
    const incomplete = ctx.data.tasks.filter((task) => task.status !== 'DONE');
    if (incomplete.length > 0
      && incomplete.every((task) => task.status === 'BLOCKED')
      && !ctx.data.tasks.some((task) => task.status === 'RUNNING')) return true;
    return fail('executable_exists', 'incomplete tasks outside BLOCKED exist');
  },

  preconditions_completed(ctx) {
    for (const plan of ctx.data.precondition_cycles ?? []) {
      const status = ctx.preconditionStatuses?.get(plan) ?? null;
      if (status !== 'COMPLETED') {
        return fail('precondition_incomplete', `precondition cycle ${plan} is ${String(status)}`);
      }
    }
    return true;
  },

  plan_base_intact(ctx) {
    const head = ctx.planBaseHead;
    if (typeof head === 'string' && head !== '' && ctx.data.plan_base === head) return true;
    return fail('plan_base_drift', `plan_base=${String(ctx.data.plan_base)}, base HEAD=${String(head)}`);
  },

  approval_recorded(ctx) {
    if (ctx.entries.some((entry) => entry.event === 'APPROVAL' && entry.subject === 'loop')) return true;
    return fail('approval_missing', 'no APPROVAL event for the loop');
  },

  plan_fixed(ctx) {
    const provider = ctx.data.planning_provider;
    const refRequired = provider !== null && provider !== 'builtin';
    if (ctx.data.plan_base !== null && (!refRequired || ctx.data.planning_ref !== null)) return true;
    return fail('plan_unfixed', 'plan_base must be fixed; planning_ref is required for artifact providers (not builtin)');
  },

  target_is_paused_from(ctx) {
    if (ctx.args.to === ctx.data.paused_from) return true;
    return fail('target_mismatch', `target=${String(ctx.args.to)}, paused_from=${String(ctx.data.paused_from)}`);
  },

  blocked_origin_matches(ctx) {
    const expected = String(ctx.guardArg ?? '');
    if (ctx.originTarget === expected) return true;
    return fail('origin_mismatch', `recovered origin=${String(ctx.originTarget)}, clause target=${expected}`);
  },

  dev_lane_free(ctx) {
    const busy = (ctx.index ?? []).filter((row) => row.plan !== ctx.data.plan_id && (
      ['RUNNING', 'GATE', 'PAUSED'].includes(row.status)
      || (row.status === 'BLOCKED' && ['RUNNING', 'GATE'].includes(row.blocked_from))
    ));
    if (busy.length === 0) return true;
    return fail('dev_lane_busy', `dev lane held by ${busy.map((row) => `${row.plan}(${row.status})`).join(', ')}`);
  },

  planning_lane_free(ctx) {
    const busy = (ctx.index ?? []).filter((row) => row.plan !== ctx.data.plan_id && (
      row.status === 'PLANNING'
      || (row.status === 'BLOCKED' && row.blocked_from === 'PLANNING')
    ));
    if (busy.length === 0) return true;
    return fail('planning_lane_busy', `planning lane held by ${busy.map((row) => `${row.plan}(${row.status})`).join(', ')}`);
  },

  gate_rounds_lt_max(ctx) {
    const used = ctx.data.budget?.gate_rounds_used;
    const max = ctx.data.budget?.max_gate_rounds;
    if (Number.isSafeInteger(used) && Number.isSafeInteger(max) && used < max) return true;
    return fail('gate_rounds_exhausted', `gate_rounds_used=${used}, max_gate_rounds=${max}`);
  },

  gate_rounds_ge_max(ctx) {
    const used = ctx.data.budget?.gate_rounds_used;
    const max = ctx.data.budget?.max_gate_rounds;
    if (Number.isSafeInteger(used) && Number.isSafeInteger(max) && used >= max) return true;
    return fail('gate_rounds_available', `gate_rounds_used=${used}, max_gate_rounds=${max}`);
  },

  unblock_loop(ctx) {
    const active = (ctx.data.blockers ?? []).filter((blocker) => blocker.task === 'loop');
    if (active.length > 0) return fail('blockers_active', `${active.length} loop blocker(s) are still active`);
    const unblock = ctx.entries.some((entry) => entry.event === 'UNBLOCK' && entry.subject === 'loop');
    if (!unblock) return fail('unblock_missing', 'no UNBLOCK event for the loop');
    return true;
  },

  not_terminal(ctx) {
    const terminal = ctx.level === 'loop' ? ['COMPLETED', 'CANCELLED'] : ['DONE'];
    if (!terminal.includes(ctx.from)) return true;
    return fail('terminal_state', `status ${ctx.from} is terminal`);
  },
};

const PARAM_RE = /^([a-z_]+):(.+)$/;

/**
 * Evaluate one guard name (`name` or `name:arg`). Returns true or a failure
 * object with `{ guard, reason, detail }`.
 */
export function evaluateGuard(name, ctx) {
  const match = PARAM_RE.exec(name);
  const base = match ? match[1] : name;
  const predicate = GUARDS[base];
  if (!predicate) return { guard: name, reason: 'unknown_guard', detail: `guard ${base} is not implemented` };
  const local = match ? { ...ctx, guardArg: match[2] } : ctx;
  const result = predicate(local);
  if (result === true) return true;
  return { guard: name, reason: result.reason, detail: result.detail };
}

/** Evaluate all guards of a clause; collect every failure, not the first one. */
export function evaluateGuards(names, ctx) {
  const failures = [];
  for (const name of names) {
    const result = evaluateGuard(name, ctx);
    if (result !== true) failures.push(result);
  }
  return failures;
}

// --- dependency graph and dispatch --------------------------------------------

/** Nodes of the PENDING dependency graph that belong to at least one cycle. */
export function dependencyCycleNodes(tasks) {
  const pending = tasks.filter((task) => task.status === 'PENDING');
  const ids = new Set(pending.map((task) => task.id));
  const graph = new Map();
  for (const task of pending) {
    graph.set(task.id, (task.depends_on ?? []).filter((dep) => ids.has(dep)));
  }
  const color = new Map();
  const stack = [];
  const inCycle = new Set();

  function visit(id) {
    if (color.get(id) === 2) return;
    if (color.get(id) === 1) {
      const start = stack.indexOf(id);
      for (let i = start; i < stack.length; i++) inCycle.add(stack[i]);
      return;
    }
    color.set(id, 1);
    stack.push(id);
    for (const dep of graph.get(id) ?? []) visit(dep);
    stack.pop();
    color.set(id, 2);
  }

  for (const id of graph.keys()) visit(id);
  return inCycle;
}

/**
 * Compute dependency promotions and rejections for dispatch-plan.
 * `promotions` — PENDING tasks whose existing dependencies are all DONE.
 * `rejected`   — { task, reason: dep_missing|dep_cycle, detail }.
 */
export function computePromotions(data) {
  const tasks = new Map(data.tasks.map((task) => [task.id, task]));
  const pending = data.tasks.filter((task) => task.status === 'PENDING');
  const cycleNodes = dependencyCycleNodes(data.tasks);
  const promotions = [];
  const rejected = [];

  for (const task of pending) {
    if (cycleNodes.has(task.id)) {
      rejected.push({ task: task.id, reason: 'dep_cycle', detail: 'the PENDING dependency graph contains a cycle' });
      continue;
    }
    const missing = [];
    const incomplete = [];
    for (const dep of task.depends_on ?? []) {
      const target = tasks.get(dep);
      if (!target) missing.push(dep);
      else if (target.status !== 'DONE') incomplete.push(`${dep}(${target.status})`);
    }
    if (missing.length) {
      rejected.push({ task: task.id, reason: 'dep_missing', detail: `missing dependencies: ${missing.join(', ')}` });
      continue;
    }
    if (incomplete.length) continue;
    promotions.push({ task: task.id, depends_on: [...(task.depends_on ?? [])] });
  }
  return { promotions, rejected };
}

/**
 * Full dispatch-plan computation: promotions, greedy candidates under slots and
 * areas, rejected list and a route hint. No task.md read, no domain check
 * (stage-2 decision 12.1).
 */
export function computeDispatch(data) {
  const { promotions, rejected } = computePromotions(data);
  const max = Number.isSafeInteger(data.budget?.max_parallel) ? data.budget.max_parallel : 3;
  const running = data.tasks.filter((task) => task.status === 'RUNNING');
  let slots = Math.max(0, max - running.length);
  const occupied = new Set(running.flatMap((task) => task.areas ?? []));
  const promoIds = new Set(promotions.map((promotion) => promotion.task));
  const pool = data.tasks.filter((task) => task.status === 'READY' || promoIds.has(task.id));
  const candidates = [];

  for (const task of pool) {
    if (slots <= 0) {
      rejected.push({ task: task.id, reason: 'slot_full', detail: `RUNNING=${running.length}, max_parallel=${max}` });
      continue;
    }
    const mine = task.areas ?? [];
    const overlap = mine.filter((area) => occupied.has(area));
    if (overlap.length) {
      rejected.push({
        task: task.id, reason: 'areas_conflict',
        detail: `[${mine.join(', ')}] ∩ RUNNING=[${overlap.join(', ')}]`,
      });
      continue;
    }
    const iteration = iterationFirstOrKeep(task);
    candidates.push({
      task: task.id,
      branch: resolveBranchTemplate(data.git_templates?.task_branch, { taskId: task.id, iteration }),
      agent: task.agent,
      areas: [...mine],
      iteration_new: iteration,
      session_new: sessionNext(task),
    });
    slots--;
    for (const area of mine) occupied.add(area);
  }

  const incomplete = data.tasks.filter((task) => task.status !== 'DONE');
  let route;
  if (candidates.length > 0) route = 'launches_possible';
  else if (running.length > 0) route = 'waiting_active';
  else if (data.tasks.length > 0 && data.tasks.every((task) => task.status === 'DONE')) route = 'all_done';
  else if (incomplete.length > 0 && incomplete.every((task) => task.status === 'BLOCKED')) route = 'all_blocked';
  else route = 'waiting_dependencies';

  return { promotions, candidates, rejected, route };
}

/** Validate a blocked_from value and map it to the resume target. */
export function resumeTargetFromOrigin(origin) {
  if (origin === 'RUNNING' || origin === 'GATE') return 'RUNNING';
  if (origin === 'PLANNING') return 'PLANNING';
  if (origin === 'PLANNED') return 'PLANNED';
  return null;
}

export function isBlockedOrigin(value) {
  return BLOCKED_ORIGINS.includes(value);
}

/** Last `<STATUS>→BLOCKED` transition of the loop in log.md. */
export function logBlockedOrigin(entries) {
  const entry = lastLogEntry(entries, (item) => (
    item.event === 'TRANSITION' && item.subject === 'loop'
    && /→BLOCKED\b/.test(item.detail ?? '')
  ));
  if (!entry) return null;
  const match = /(?:^|\s)([A-Z]+)→BLOCKED\b/.exec(entry.detail ?? '');
  return match ? { origin: match[1], event_id: entry.event_id } : null;
}
