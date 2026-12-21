/**
 * journal.mjs — parse/format/validate for the two Dev Loop journals.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-0.md, section 3.3.
 * Formats: references/state-schema.md section 4 (log.md, 5 fields) and
 * section 8a (loop-log.md, 4 fields); events: state-schema.md section 4 and
 * batch-schema.md section 8.
 *
 * The library never writes to stdout. appendLine is the only filesystem function;
 * it opens the file in append mode and performs one write.
 */

import fs from 'node:fs';
import { ScriptError, KINDS } from './errors.mjs';

/** Closed list of log.md events (section 4, including the optional WATCHDOG_STOPPED). */
export const LOG_EVENTS = new Set([
  'READINESS_PASSED', 'APPROVAL', 'APPROVAL_DENIED', 'PAUSE_REQUEST', 'CANCEL_REQUEST',
  'FORCED_STOP', 'SESSION_INTERRUPTED', 'PLAN_UPDATED', 'TASK_UPDATED', 'TRANSITION',
  'PLAN_BASE_SHIFT', 'WORKTREE_RECREATED', 'ROOT_RESOLVED', 'INFRA_RETRY', 'BLOCKER_REPORTED', 'UNBLOCK',
  'GATE_ROUND', 'GATE_RESULT', 'PAUSED', 'RESUMED', 'CANCELLED', 'GIT_OP', 'RECOVERY',
  'ROLLBACK', 'RECOVERY_FAILED', 'WATCHDOG_STOPPED',
]);

/** Closed list of loop-log.md events (section 8a and batch-schema.md section 8). */
export const LOOP_EVENTS = new Set([
  'LOOP_STARTED', 'PLAN_READY', 'LOOP_PAUSED', 'LOOP_RESUMED', 'LOOP_BLOCKED',
  'LOOP_UNBLOCKED', 'LOOP_COMPLETED', 'LOOP_CANCELLED', 'RECOVERY_FAILED',
  'CYCLE_REMOVED_EMPTY',
  'BATCH_STARTED', 'ITEM_STARTED', 'ITEM_COMPLETED', 'ITEM_SATISFIED', 'ITEM_BLOCKED',
  'BATCH_BLOCKED', 'BATCH_PAUSED', 'BATCH_RESUMED', 'BATCH_COMPLETED', 'BATCH_CANCELLED',
  'BATCH_REFROZEN',
]);

/** Canonical write stamp: YYYY-MM-DDTHH:mm:ssZ (state-schema.md section 4). */
export const TS_CANONICAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** Tolerant read stamp: canonical or the historical minute precision, Z only. */
export const TS_READ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/;

// Tolerant parse of any ISO-8601-shaped stamp (including offsets and millis);
// validateLog flags anything outside TS_READ_RE, while minute precision stays a
// historical, non-defect form (section 5.23).
const TS_ANY_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;
const SUBJECT_RE = /^(?:loop|[A-Za-z0-9][A-Za-z0-9_-]{0,63})$/;
const LOOP_SUBJECT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PLAN_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function malformed(reason, detail) {
  throw new ScriptError(KINDS.MALFORMED, reason, detail);
}

function refused(reason, detail) {
  throw new ScriptError(KINDS.REFUSED, reason, detail);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertTimestamp(ts) {
  if (typeof ts !== 'string') malformed('bad_timestamp', 'a timestamp must be a string');
  const m = TS_ANY_RE.exec(ts);
  if (!m) malformed('bad_timestamp', `not an ISO-8601 timestamp: ${ts}`);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] === undefined ? 0 : Number(m[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31
    || hour > 23 || minute > 59 || second > 59) {
    malformed('bad_timestamp', `timestamp fields are out of range: ${ts}`);
  }
  if (m[8] !== 'Z') {
    const [offsetHour, offsetMinute] = m[8].slice(1).split(':').map(Number);
    if (offsetHour > 23 || offsetMinute > 59) {
      malformed('bad_timestamp', `timestamp offset is out of range: ${ts}`);
    }
  }
  return { ts_canonical: TS_CANONICAL_RE.test(ts) };
}

function splitFields(line, separators) {
  const parts = [];
  let rest = line;
  for (let i = 0; i < separators; i++) {
    const index = rest.indexOf(' | ');
    if (index < 0) return null;
    parts.push(rest.slice(0, index));
    rest = rest.slice(index + 3);
  }
  parts.push(rest);
  return parts;
}

function splitJournalLines(text) {
  if (text === '') return [];
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  return lines;
}

function withoutCarriageReturn(line) {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/** Parse one log.md line: `<event_id> | <ISO> | <subject> | <EVENT> | <detail>`. */
export function parseLogLine(line) {
  if (typeof line !== 'string') malformed('bad_line', 'a log line must be a string');
  const raw = withoutCarriageReturn(line);
  const parts = splitFields(raw, 4);
  if (!parts) malformed('bad_line', `a log line must have 5 " | "-separated fields: ${raw}`);
  if (!/^(0|[1-9]\d*)$/.test(parts[0])) {
    malformed('bad_line', `event_id must be a non-negative integer: ${parts[0]}`);
  }
  const eventId = Number(parts[0]);
  if (!Number.isSafeInteger(eventId)) malformed('bad_line', `event_id is out of range: ${parts[0]}`);
  const stamp = assertTimestamp(parts[1]);
  return {
    event_id: eventId,
    ts: parts[1],
    subject: parts[2],
    event: parts[3],
    detail: parts[4],
    ts_canonical: stamp.ts_canonical,
  };
}

/** Parse one loop-log.md line: `<ISO> | <plan-id> | <EVENT> | <detail>`. */
export function parseLoopLine(line) {
  if (typeof line !== 'string') malformed('bad_line', 'a loop-log line must be a string');
  const raw = withoutCarriageReturn(line);
  const parts = splitFields(raw, 3);
  if (!parts) malformed('bad_line', `a loop-log line must have 4 " | "-separated fields: ${raw}`);
  const stamp = assertTimestamp(parts[0]);
  return {
    ts: parts[0],
    plan_id: parts[1],
    event: parts[2],
    detail: parts[3],
    ts_canonical: stamp.ts_canonical,
  };
}

/**
 * Validate a whole log.md. Never throws: damaged lines are collected for the
 * recovery protocol. `ok` reflects structural damage only; flags are semantic
 * defects. Minute-precision historical stamps are not flagged.
 */
export function validateLog(text) {
  const report = { ok: false, damaged: [], flags: [], last_event_id: null, empty_lines: 0 };
  if (typeof text !== 'string') {
    report.damaged.push({ line_no: 0, reason: 'bad_text', raw: '' });
    return report;
  }
  try {
    const lines = splitJournalLines(text);
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      // A leading BOM at the very start of the file is ignored (state-schema.md, section 4).
      if (i === 0 && line.startsWith('\uFEFF')) line = line.slice(1);
      if (line.trim() === '') { report.empty_lines++; continue; }
      let entry;
      try {
        entry = parseLogLine(line);
      } catch (err) {
        report.damaged.push({
          line_no: i + 1,
          reason: err instanceof ScriptError ? err.reason : 'bad_line',
          raw: line,
        });
        continue;
      }
      if (report.last_event_id === null || entry.event_id > report.last_event_id) {
        report.last_event_id = entry.event_id;
      }
      if (!entry.ts_canonical && !TS_READ_RE.test(entry.ts)) {
        report.flags.push({ line_no: i + 1, reason: 'ts_non_canonical', value: entry.ts });
      }
      if (!LOG_EVENTS.has(entry.event)) {
        report.flags.push({ line_no: i + 1, reason: 'unknown_event', value: entry.event });
      }
      if (!SUBJECT_RE.test(entry.subject)) {
        report.flags.push({ line_no: i + 1, reason: 'bad_subject', value: entry.subject });
      }
    }
  } catch (err) {
    report.damaged.push({
      line_no: 0,
      reason: err instanceof ScriptError ? err.reason : 'internal',
      raw: '',
    });
  }
  report.ok = report.damaged.length === 0;
  return report;
}

/** Validate a whole loop-log.md; same damaged/flags policy, no event-id counter. */
export function validateLoopLog(text) {
  const report = { ok: false, damaged: [], flags: [], empty_lines: 0 };
  if (typeof text !== 'string') {
    report.damaged.push({ line_no: 0, reason: 'bad_text', raw: '' });
    return report;
  }
  try {
    const lines = splitJournalLines(text);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim() === '') { report.empty_lines++; continue; }
      let entry;
      try {
        entry = parseLoopLine(line);
      } catch (err) {
        report.damaged.push({
          line_no: i + 1,
          reason: err instanceof ScriptError ? err.reason : 'bad_line',
          raw: line,
        });
        continue;
      }
      if (!entry.ts_canonical && !TS_READ_RE.test(entry.ts)) {
        report.flags.push({ line_no: i + 1, reason: 'ts_non_canonical', value: entry.ts });
      }
      if (!LOOP_EVENTS.has(entry.event)) {
        report.flags.push({ line_no: i + 1, reason: 'unknown_event', value: entry.event });
      }
      if (!PLAN_ID_RE.test(entry.plan_id)
        && !((entry.event.startsWith('BATCH_') || entry.event.startsWith('ITEM_'))
          && LOOP_SUBJECT_RE.test(entry.plan_id))) {
        report.flags.push({ line_no: i + 1, reason: 'bad_plan_id', value: entry.plan_id });
      }
    }
  } catch (err) {
    report.damaged.push({
      line_no: 0,
      reason: err instanceof ScriptError ? err.reason : 'internal',
      raw: '',
    });
  }
  report.ok = report.damaged.length === 0;
  return report;
}

function scanEntries(text) {
  if (typeof text !== 'string') malformed('bad_text', 'a journal text must be a string');
  const entries = [];
  for (const line of splitJournalLines(text)) {
    if (line.trim() === '') continue;
    try {
      entries.push(parseLogLine(line));
    } catch { /* a damaged line is not evidence for id primitives */ }
  }
  return entries;
}

export function lastEventId(text) {
  let maximum = null;
  for (const entry of scanEntries(text)) {
    if (maximum === null || entry.event_id > maximum) maximum = entry.event_id;
  }
  return maximum;
}

export function eventIdIsTaken(text, id) {
  if (!Number.isSafeInteger(id) || id < 0) malformed('bad_id', 'event_id must be a non-negative integer');
  return scanEntries(text).some((entry) => entry.event_id === id);
}

/**
 * Allocate the next event id: last_applied_event_id + 1 (state-schema.md
 * section 5, step 5). strict_uniqueness (default true) refuses an id already
 * present in the log; false returns the literal +1 value and leaves the
 * post-ROLLBACK policy to stage 1 (open question ОВ-6).
 */
export function nextEventId(args) {
  if (!isPlainObject(args)) malformed('bad_input', 'nextEventId expects an object');
  if (!Number.isSafeInteger(args.last_applied_event_id) || args.last_applied_event_id < 0) {
    malformed('bad_last_applied', 'last_applied_event_id must be a non-negative safe integer');
  }
  const strict = args.strict_uniqueness === undefined ? true : args.strict_uniqueness;
  if (typeof strict !== 'boolean') malformed('bad_strict', 'strict_uniqueness must be a boolean');
  if (args.log !== undefined && args.log !== null && typeof args.log !== 'string') {
    malformed('bad_text', 'log must be a string when provided');
  }
  if (strict && (args.log === undefined || args.log === null)) {
    refused('log_required', 'strict uniqueness requires the log text');
  }
  const id = args.last_applied_event_id + 1;
  if (!Number.isSafeInteger(id)) malformed('bad_last_applied', 'the next event id is out of range');
  if (strict && eventIdIsTaken(args.log, id)) {
    refused('id_taken', `event_id ${id} is already present in the log`);
  }
  return id;
}

/** Build a log.md line; new writes always use the canonical second-precision stamp. */
export function formatLogLine(args) {
  if (!isPlainObject(args)) malformed('bad_input', 'formatLogLine expects an object');
  if (!Number.isSafeInteger(args.event_id) || args.event_id < 0) {
    malformed('bad_event_id', 'event_id must be a non-negative safe integer');
  }
  if (typeof args.ts !== 'string') {
    malformed('bad_timestamp', 'a new log stamp must be a string');
  }
  if (!assertTimestamp(args.ts).ts_canonical) {
    malformed('bad_timestamp', `a new log stamp must match ${TS_CANONICAL_RE.source}: ${args.ts}`);
  }
  if (typeof args.subject !== 'string' || !SUBJECT_RE.test(args.subject)) {
    malformed('bad_subject', `subject must be "loop" or a task id: ${String(args.subject)}`);
  }
  if (typeof args.event !== 'string' || !LOG_EVENTS.has(args.event)) {
    malformed('unknown_event', `event is not in the closed log.md list: ${String(args.event)}`);
  }
  if (typeof args.detail !== 'string') malformed('bad_detail', 'detail must be a string');
  if (/[\r\n]/.test(args.detail)) malformed('bad_detail', 'detail must not contain a line break');
  return `${args.event_id} | ${args.ts} | ${args.subject} | ${args.event} | ${args.detail}`;
}

/** Build a loop-log.md line; new writes always use the canonical stamp. */
export function formatLoopLine(args) {
  if (!isPlainObject(args)) malformed('bad_input', 'formatLoopLine expects an object');
  if (typeof args.ts !== 'string') {
    malformed('bad_timestamp', 'a new loop-log stamp must be a string');
  }
  if (!assertTimestamp(args.ts).ts_canonical) {
    malformed('bad_timestamp', `a new loop-log stamp must match ${TS_CANONICAL_RE.source}: ${args.ts}`);
  }
  const subjectKind = args.subject_kind === undefined ? 'plan' : args.subject_kind;
  if (subjectKind !== 'plan' && subjectKind !== 'batch') {
    malformed('bad_subject_kind', 'subject_kind must be plan or batch');
  }
  if (subjectKind === 'batch') {
    if (typeof args.plan_id !== 'string' || !LOOP_SUBJECT_RE.test(args.plan_id)) {
      malformed('bad_subject', `a batch subject must match ${LOOP_SUBJECT_RE.source}: ${String(args.plan_id)}`);
    }
  } else if (typeof args.plan_id !== 'string' || !PLAN_ID_RE.test(args.plan_id)) {
    malformed('bad_plan_id', `plan_id must match ${PLAN_ID_RE.source}: ${String(args.plan_id)}`);
  }
  if (typeof args.event !== 'string' || !LOOP_EVENTS.has(args.event)) {
    malformed('unknown_event', `event is not in the closed loop-log list: ${String(args.event)}`);
  }
  if (typeof args.detail !== 'string') malformed('bad_detail', 'detail must be a string');
  if (/[\r\n]/.test(args.detail)) malformed('bad_detail', 'detail must not contain a line break');
  return `${args.ts} | ${args.plan_id} | ${args.event} | ${args.detail}`;
}

function progressField(value, name) {
  if (typeof value !== 'string') malformed('bad_field', `${name} must be a string`);
  const trimmed = value.trim();
  if (trimmed === '') malformed('bad_field', `${name} must not be empty`);
  if (trimmed.includes('|') || /[\r\n\u2028\u2029]/.test(trimmed)) {
    malformed('bad_field', `${name} must not contain "|" or a line break`);
  }
  return trimmed;
}

/**
 * Build a session progress line `<ISO> | step | action | artifacts`
 * (agent-contracts.md, section 11). New writes always use the canonical
 * second-precision stamp. The field edges are trimmed; `artifacts` defaults
 * to `-`. Contract: docs/plans/dev-loop-scripts-stage-3.md, section 3.1.
 */
export function formatProgressLine(args) {
  if (!isPlainObject(args)) malformed('bad_input', 'formatProgressLine expects an object');
  if (typeof args.ts !== 'string') malformed('bad_timestamp', 'a new progress stamp must be a string');
  if (!assertTimestamp(args.ts).ts_canonical) {
    malformed('bad_timestamp', `a new progress stamp must match ${TS_CANONICAL_RE.source}: ${args.ts}`);
  }
  const step = progressField(args.step, 'step');
  const action = progressField(args.action, 'action');
  const artifacts = args.artifacts === undefined || args.artifacts === null
    ? '-' : progressField(args.artifacts, 'artifacts');
  return `${args.ts} | ${step} | ${action} | ${artifacts}`;
}

/**
 * Parse a session progress line. Tolerant read of the stamp: any ISO-8601 shape
 * is accepted and `ts_canonical` tells whether it matches the write format.
 * Exactly four `" | "`-separated fields; any field with an extra `|` is refused.
 */
export function parseProgressLine(line) {
  if (typeof line !== 'string') malformed('bad_line', 'a progress line must be a string');
  const raw = withoutCarriageReturn(line);
  const parts = splitFields(raw, 3);
  if (!parts) malformed('bad_line', `a progress line must have 4 " | "-separated fields: ${raw}`);
  const stamp = assertTimestamp(parts[0]);
  return {
    ts: parts[0],
    step: progressField(parts[1], 'step'),
    action: progressField(parts[2], 'action'),
    artifacts: parts[3] === '' ? '-' : progressField(parts[3], 'artifacts'),
    ts_canonical: stamp.ts_canonical,
  };
}

function detectEol(content) {
  if (!content || content.length === 0) return '\n';
  if (content.endsWith('\r\n')) return '\r\n';
  if (content.endsWith('\n')) return '\n';
  const index = content.lastIndexOf('\n');
  if (index > 0 && content[index - 1] === '\r') return '\r\n';
  return '\n';
}

/**
 * Append one journal line. The file is opened in append mode and written once.
 * Existing bytes are never rewritten; a missing final EOL of the previous line
 * is added before the new line, using the file's own EOL style.
 */
export function appendLine(file, line, opts = {}) {
  if (typeof file !== 'string' || file.trim() === '') malformed('bad_file', 'file must be a non-empty path');
  if (typeof line !== 'string') malformed('bad_line', 'line must be a string');
  if (line === '') malformed('empty_line', 'line must not be empty');
  if (/[\r\n]/.test(line)) malformed('multiline', 'line must not contain a line break');
  if (!isPlainObject(opts)) malformed('bad_options', 'opts must be an object');
  let eol = opts.eol;
  if (eol !== undefined && eol !== '\n' && eol !== '\r\n') {
    malformed('bad_eol', 'opts.eol must be "\\n" or "\\r\\n"');
  }

  let existing = null;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw new ScriptError(KINDS.FAILURE, 'append_failed', `${err.code || 'error'}: ${err.message}`);
    }
  }
  if (eol === undefined) eol = detectEol(existing);
  const prefix = existing && existing.length > 0 && !existing.endsWith('\n') ? eol : '';
  const payload = prefix + line + eol;

  try {
    fs.appendFileSync(file, payload, { encoding: 'utf8' });
  } catch (err) {
    throw new ScriptError(KINDS.FAILURE, 'append_failed', `${err.code || 'error'}: ${err.message}`);
  }
}
