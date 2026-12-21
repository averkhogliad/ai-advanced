/**
 * render.mjs — data and pure renderers of the Dev Loop notification/status texts.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-5.md, sections 4-5 and 12.
 * Canonical sources: commands/index.md (notification format, mandatory events),
 * commands/status.md (report sections), commands/exec.md (EXEC_REJECTED),
 * workflows/dev-loop.md STEP_02 (poll thresholds).
 *
 * This module is data + string building only: no filesystem, no spawning, no
 * stdout. `dev-loop-report.mjs` gathers the facts and calls these functions.
 */

import { ScriptError, KINDS } from './errors.mjs';

function malformed(reason, detail) {
  throw new ScriptError(KINDS.MALFORMED, reason, detail);
}

/**
 * Batch/item id grammar (stage-5 plan, section 12.2; batch-schema.md section 1:
 * `CH-101`). Plan ids stay strict lowercase (`^[a-z0-9][a-z0-9-]{0,63}$`).
 * Stage 7 reuses this constant instead of duplicating it.
 */
export const ITEM_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const PLAN_BATCH_ACTION_COMPLETED = 'for a provider whose contract defines a planning artifact '
  + '(e.g. openspec): yes — archive decision per the provider '
  + '(`../providers/openspec.md`): archive the change or keep it';

/**
 * EVENT_MAP — data mirror of commands/index.md, section "Mandatory notification
 * events". The 21 table rows are stored as 24 separate events (composite rows
 * PAUSED/RESUMED, ITEM_STARTED/ITEM_COMPLETED/ITEM_SATISFIED,
 * BATCH_PAUSED/BATCH_RESUMED are split). `subject` selects the first header
 * field (`plan` or `batch`); `action` is the default `Action required` line,
 * verbatim from the table. The list is closed: a new event is a docs + code
 * delivery (see the doc note).
 */
export const EVENT_MAP = Object.freeze({
  APPROVAL_REQUEST: { subject: 'plan', action: 'yes: consent or refusal' },
  APPROVAL_DENIED: { subject: 'plan', action: 'no' },
  PLAN_READY: {
    subject: 'plan',
    action: 'in `/dev-loop plan`: yes — the cycle is parked; `/dev-loop exec <plan-id>` to run or leave parked. In `/dev-loop exec`: no, informational (RUNNING follows)',
  },
  PLAN_BASE_SHIFT: { subject: 'plan', action: 'no, informational' },
  TASK_STARTED: { subject: 'plan', action: 'no, informational' },
  ATTEMPT_COMPLETE: { subject: 'plan', action: 'no, informational' },
  TASK_BLOCKED: { subject: 'plan', action: 'yes on PLAN/EXTERNAL' },
  LOOP_BLOCKED: { subject: 'plan', action: 'yes' },
  GATE_RESULT: { subject: 'plan', action: 'yes on remarks' },
  COMPLETED: { subject: 'plan', action: PLAN_BATCH_ACTION_COMPLETED },
  PAUSED: { subject: 'plan', action: 'no' },
  RESUMED: { subject: 'plan', action: 'no' },
  CANCELLED: { subject: 'plan', action: 'no' },
  RECOVERY_FAILED: { subject: 'plan', action: 'yes' },
  BATCH_STARTED: { subject: 'batch', action: 'no, informational' },
  ITEM_STARTED: { subject: 'batch', action: 'no, informational' },
  ITEM_COMPLETED: { subject: 'batch', action: 'no, informational' },
  ITEM_SATISFIED: { subject: 'batch', action: 'no, informational' },
  ITEM_BLOCKED: { subject: 'batch', action: 'yes' },
  BATCH_BLOCKED: { subject: 'batch', action: 'yes' },
  BATCH_PAUSED: { subject: 'batch', action: 'no' },
  BATCH_RESUMED: { subject: 'batch', action: 'no' },
  BATCH_COMPLETED: { subject: 'batch', action: 'no' },
  BATCH_CANCELLED: { subject: 'batch', action: 'no' },
});

export const EVENT_NAMES = Object.freeze(Object.keys(EVENT_MAP));

/**
 * ETA constants (stage-5 plan section 4.2, updated by section 12.1):
 * POLL_SEC / CAP_MIN are project config keys (`poll_interval_sec`,
 * `max_poll_lifetime_min`, defaults in references/config.defaults.yaml);
 * FIRST_SEC is dev-loop-fs.mjs FIRST_HEARTBEAT_SEC / state-schema.md section 4a;
 * HB_MIN comes from state.budget.heartbeat_timeout_min, HB_FALLBACK — 7.
 */
export const ETA_DEFAULTS = Object.freeze({
  pollIntervalSec: 75,
  maxPollLifetimeMin: 25,
  firstHeartbeatSec: 300,
  heartbeatFallbackMin: 7,
});

/**
 * Narrow project-config reader: only the two ETA keys, top-level, integer
 * values. Everything else in dev-loop/config.yaml belongs to stage 7's config
 * descriptor and is ignored here. A missing key keeps its default.
 */
export function parseEtaConfig(text) {
  if (typeof text !== 'string') malformed('bad_text', 'config text must be a string');
  const out = {
    pollIntervalSec: ETA_DEFAULTS.pollIntervalSec,
    maxPollLifetimeMin: ETA_DEFAULTS.maxPollLifetimeMin,
  };
  const seen = new Set();
  const keys = {
    poll_interval_sec: 'pollIntervalSec',
    max_poll_lifetime_min: 'maxPollLifetimeMin',
  };
  for (const line of text.split(/\r?\n/)) {
    const match = /^(poll_interval_sec|max_poll_lifetime_min)\s*:\s*([^#]*?)\s*(?:#.*)?$/.exec(line);
    if (!match) continue;
    const [, key, raw] = match;
    if (seen.has(key)) malformed('duplicate_key', `duplicate config key: ${key}`);
    seen.add(key);
    const value = raw.trim();
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
      malformed('bad_value', `${key} must be a positive integer: ${value}`);
    }
    out[keys[key]] = Number(value);
  }
  return out;
}

export function dash(value) {
  return value === null || value === undefined || value === '' ? '-' : String(value);
}

/** Markdown table cell: escape column separators; a cell is always one line. */
export function cell(value) {
  return String(value === null || value === undefined || value === '' ? '-' : value)
    .replace(/\|/g, '\\|')
    .replace(/[\r\n]+/g, ' ');
}

export function renderProgressTable(rows) {
  const lines = [
    '| ID | status | iteration | session | agent | current_step | last_heartbeat |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const row of rows) {
    lines.push(`| ${row.map(cell).join(' | ')} |`);
  }
  return lines.join('\n');
}

/**
 * ETA block of the next auto-audit (stage-5 plan section 4.2, verbatim).
 * `hbMin` is the effective budget.heartbeat_timeout_min; `hbFallbackMin` is
 * always ETA_DEFAULTS.heartbeatFallbackMin and is named in the text.
 */
export function renderEta({
  pollSec = ETA_DEFAULTS.pollIntervalSec,
  capMin = ETA_DEFAULTS.maxPollLifetimeMin,
  firstSec = ETA_DEFAULTS.firstHeartbeatSec,
  hbMin = ETA_DEFAULTS.heartbeatFallbackMin,
  hbFallbackMin = ETA_DEFAULTS.heartbeatFallbackMin,
} = {}) {
  return `Ближайший автоаудит — в пределах poll_interval_sec = ${pollSec} c от текущего тика;
суммарное окно активной фазы ограничено max_poll_lifetime_min = ${capMin} мин
(workflows/dev-loop.md STEP_02). Тихая смерть сессии обнаруживается аудитом/watchdog:
первый heartbeat ≤ ${firstSec} c, stale > ${hbMin} мин (budget.heartbeat_timeout_min
из state.yaml; fallback ${hbFallbackMin} мин).`;
}

/** Full notification text (stage-5 plan section 5.1). */
export function renderNotify({
  id, status, event, lines, actionRequired, eta = null, progress = null,
}) {
  const out = [`LOOP ${id} | ${status} | ${event}`, ...lines, `Action required: ${actionRequired}`];
  if (eta !== null) out.push('', eta);
  if (progress !== null) out.push('', progress);
  return out.join('\n');
}

/** EXEC_REJECTED text (stage-5 plan section 5.3; exec.md section EXEC_REJECTED). */
export function renderExecRejected({ plan, status, progress, eta = null }) {
  const out = [
    `LOOP ${plan} | ${status} | EXEC_REJECTED`,
    `/dev-loop exec отклонён: dev-lane занят циклом ${plan} (${status}). Повторный exec`,
    'не создаёт второй цикл и ничего не запускает; текущий цикл уже выполняется.',
    'Для отчёта: /dev-loop status. Результаты текущих задач придут автоматически',
    '(следующий автоаудит — см. ETA ниже).',
    'Action required: no',
    '',
    progress,
  ];
  if (eta !== null) out.push('', eta);
  return out.join('\n');
}

/** Batch block of `/dev-loop status` (stage-5 plan section 5.4). */
export function renderBatchBlock(batch) {
  const lines = ['### Batch'];
  if (batch && batch.unreadable) {
    lines.push(`batch.yaml (unreadable: ${batch.unreadable})`);
    return lines.join('\n');
  }
  const data = batch;
  const items = data.items ?? [];
  const done = items.filter((item) => item.status === 'DONE').length;
  const satisfied = items.filter((item) => item.status === 'SATISFIED').length;
  const blocked = items.filter((item) => item.status === 'BLOCKED').length;
  const pending = items.filter((item) => item.status === 'PENDING').length;
  const byId = new Map(items.map((item) => [item.id, item]));
  const next = items.find((item) => item.status === 'PENDING'
    && (item.requires ?? []).every((id) => ['DONE', 'SATISFIED'].includes(byId.get(id)?.status)))
    ?? items.find((item) => item.status === 'PENDING');
  const nextPos = next ? items.indexOf(next) + 1 : null;
  lines.push(
    `batch ${dash(data.batch_id)} — ${dash(data.status)} | source: ${dash(data.source)}`
    + ` | integration_strategy: ${dash(data.integration_strategy)}`
    + ` | on_item_failure: ${dash(data.on_item_failure)}`,
  );
  lines.push(`queue: done ${done}` + (satisfied > 0 ? ` / satisfied ${satisfied}` : '')
    + ` / blocked ${blocked} / pending ${pending} of ${items.length}; `
    + (next ? `next: ${next.id} (pos ${nextPos}/${items.length})` : 'next: -'));
  lines.push('| id | title | status | plan_id | result |');
  lines.push('|---|---|---|---|---|');
  for (const item of items) {
    lines.push(`| ${[item.id, item.title, item.status, item.plan_id, item.result].map(cell).join(' | ')} |`);
  }
  return lines.join('\n');
}

/** Cycle block of `/dev-loop status` (stage-5 plan section 5.4). */
export function renderCycleStatus({
  plan, data, progress, activeAgents, blockers, events, git, fsCheck, batch = null,
}) {
  const out = [
    `## Dev Loop status — ${plan}`,
    `status: ${dash(data.status)} | plan_version: ${dash(data.plan_version)}`
    + ` | gate_rounds_used: ${dash(data.budget ? data.budget.gate_rounds_used : null)}`
    + ` | paused_from: ${data.paused_from === null || data.paused_from === undefined ? 'null' : data.paused_from}`
    + ` | updated: ${dash(data.updated)}`,
  ];
  if (batch !== null) out.push('', batch);

  out.push('', '### Tasks', progress);

  out.push('', '### Active agents');
  if (activeAgents.length === 0) out.push('none');
  else {
    out.push('| stem | session | status | current_step | last_heartbeat |');
    out.push('|---|---|---|---|---|');
    for (const row of activeAgents) {
      out.push(`| ${[row.stem, row.session, row.status, row.current_step, row.last_heartbeat].map(cell).join(' | ')} |`);
    }
  }

  out.push('', '### Blockers');
  if (blockers.length === 0) out.push('Blockers: none');
  else {
    out.push('| id | task | category | description | reported_by | since | event_id |');
    out.push('|---|---|---|---|---|---|---|');
    for (const row of blockers) {
      out.push(`| ${[row.id, row.task, row.category, row.description, row.reported_by, row.since, row.event_id].map(cell).join(' | ')} |`);
    }
  }

  out.push('', '### Last 10 events (log.md)');
  if (events.length === 0) out.push('log.md: no events');
  else {
    out.push('| event_id | ts | subject | event | detail |');
    out.push('|---|---|---|---|---|');
    for (const row of events) {
      out.push(`| ${[row.event_id, row.ts, row.subject, row.event, row.detail].map(cell).join(' | ')} |`);
    }
  }

  out.push('', '### Git', ...git);
  out.push('', '### fs-check', fsCheck);
  return out.join('\n');
}

/** Parked/completed/archived listing (stage-5 plan section 5.5). */
export function renderParkedStatus({
  batch = null, parked, completed, archived, archivedUnreadable = [],
}) {
  const out = ['## Dev Loop status'];
  if (batch !== null) out.push('', batch);

  out.push('', '### Parked PLANNED cycles (index.md)');
  if (parked.length === 0) out.push('no parked PLANNED cycles');
  else {
    out.push('| plan-id | plan_version | planning_ref | precondition_cycles |');
    out.push('|---|---|---|---|');
    for (const row of parked) {
      out.push(`| ${[row.plan_id, row.plan_version, row.planning_ref, row.precondition_cycles].map(cell).join(' | ')} |`);
    }
  }

  out.push('', '### Completed cycles (index.md)');
  if (completed.length === 0) out.push('none');
  else {
    out.push('| plan-id | completed |');
    out.push('|---|---|');
    for (const row of completed) out.push(`| ${[row.plan_id, row.completed].map(cell).join(' | ')} |`);
  }

  out.push('', '### Archived batches (batch-history/)');
  if (archived.length === 0 && archivedUnreadable.length === 0) out.push('none');
  else {
    if (archived.length > 0) {
      out.push('| batch-id | updated | items |');
      out.push('|---|---|---|');
      for (const row of archived) out.push(`| ${[row.batch_id, row.updated, row.items].map(cell).join(' | ')} |`);
    }
    for (const row of archivedUnreadable) out.push(`(${row.batch_id} (unreadable: ${row.reason}))`);
  }
  return out.join('\n');
}
