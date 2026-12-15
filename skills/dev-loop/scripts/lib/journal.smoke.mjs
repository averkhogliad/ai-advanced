#!/usr/bin/env node
/**
 * Smoke test for scripts/lib/journal.mjs.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-0.md, sections 7.2 and 7.3.
 * Also carries the shared harness self-test (section 7.3): both real smokes are
 * spawned in a subprocess, and a deliberately failing fixture proves exit 1.
 *
 * Run: node scripts/lib/journal.smoke.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ScriptError, KINDS, exitCodeOf,
} from './errors.mjs';
import {
  LOG_EVENTS, LOOP_EVENTS, TS_CANONICAL_RE, TS_READ_RE,
  parseLogLine, parseLoopLine, validateLog, validateLoopLog,
  lastEventId, eventIdIsTaken, nextEventId, formatLogLine, formatLoopLine, appendLine,
} from './journal.mjs';
import {
  check, finish, refusal, tmpFixture, cli, total,
} from './smoke-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function errorOf(fn) {
  return refusal(fn);
}

function malformedWith(name, fn, reason) {
  const err = errorOf(fn);
  const ok = err instanceof ScriptError && err.kind === KINDS.MALFORMED && err.reason === reason;
  check(name, ok, err ? `${err.kind}/${err.reason}: ${err.detail}` : 'no error thrown');
  if (err) check(`${name}: maps to exit 4`, exitCodeOf(err) === 4);
  return err;
}

function refusedWith(name, fn, reason) {
  const err = errorOf(fn);
  const ok = err instanceof ScriptError && err.kind === KINDS.REFUSED && err.reason === reason;
  check(name, ok, err ? `${err.kind}/${err.reason}: ${err.detail}` : 'no error thrown');
  if (err) check(`${name}: maps to exit 2`, exitCodeOf(err) === 2);
  return err;
}

function makeLog(ids) {
  return ids.map((id) => `${id} | 2026-12-10T10:00:00Z | T1 | GIT_OP | x`).join('\n');
}

// --- canonical examples from state-schema.md section 4 -------------------------

const EXAMPLE_LOG = String.raw`12 | 2026-11-01T12:30Z | T1 | TRANSITION | REVIEW→REWORK | iter=2 | reason: 1 BLOCKING remark
13 | 2026-11-01T12:35Z | T2 | BLOCKER_REPORTED | category=EXTERNAL | by=coder
14 | 2026-11-01T12:40Z | loop | PLAN_UPDATED | v2 | changed: T3, T4 | reason: missed dependency
15 | 2026-11-01T12:45Z | T1 | INFRA_RETRY | attempt=2 | session=1 | reason: heartbeat stale 9m (>7m)
16 | 2026-11-01T12:46Z | T1 | SESSION_INTERRUPTED | session=1 | ended: aborted by user | elapsed=9h31m | heartbeat stale 9h27m | worktree: clean
17 | 2026-11-01T13:00Z | loop | APPROVAL | by user`;

const exampleReport = validateLog(EXAMPLE_LOG);
check('examples: all six section-4 lines parse', exampleReport.damaged.length === 0
  && exampleReport.ok === true);
check('examples: last_event_id is 17', exampleReport.last_event_id === 17);
check('examples: minute-precision history is not a flag',
  exampleReport.flags.length === 0);
check('examples: empty_lines is 0', exampleReport.empty_lines === 0);
const transition = parseLogLine(EXAMPLE_LOG.split('\n')[0]);
check('examples: detail keeps embedded separators',
  transition.detail === 'REVIEW→REWORK | iter=2 | reason: 1 BLOCKING remark');
check('examples: the id is numeric', transition.event_id === 12);
check('examples: lastEventId reads the maximum', lastEventId(EXAMPLE_LOG) === 17);
check('examples: eventIdIsTaken finds an existing id', eventIdIsTaken(EXAMPLE_LOG, 16));
check('examples: eventIdIsTaken rejects an absent id', !eventIdIsTaken(EXAMPLE_LOG, 99));

// --- timestamp variants --------------------------------------------------------

const CANON_LINE = '18 | 2026-12-10T10:00:00Z | T1 | GIT_OP | canonical';
const MINUTE_LINE = '19 | 2026-12-10T10:00Z | T1 | GIT_OP | minute';
const OFFSET_LINE = '20 | 2026-12-10T10:00:00+03:00 | T1 | GIT_OP | offset';
const MILLIS_LINE = '21 | 2026-12-10T10:00:00.000Z | T1 | GIT_OP | millis';

const bomReport = validateLog('\uFEFF' + CANON_LINE);
check('bom: a leading BOM at the start of the file is ignored',
  bomReport.ok === true && bomReport.damaged.length === 0
  && bomReport.flags.length === 0 && bomReport.last_event_id === 18);

check('ts: canonical seconds are canonical', parseLogLine(CANON_LINE).ts_canonical === true);
check('ts: minute precision parses as non-canonical', parseLogLine(MINUTE_LINE).ts_canonical === false);
check('ts: an offset parses as non-canonical', parseLogLine(OFFSET_LINE).ts_canonical === false);
check('ts: regexes match the documented contract',
  TS_CANONICAL_RE.test('2026-12-10T10:00:00Z') && !TS_CANONICAL_RE.test('2026-12-10T10:00Z')
  && TS_READ_RE.test('2026-12-10T10:00Z') && !TS_READ_RE.test('2026-12-10T10:00:00+03:00'));

const mixedReport = validateLog([CANON_LINE, MINUTE_LINE, OFFSET_LINE, MILLIS_LINE].join('\n'));
check('ts: mixed report has no structural damage', mixedReport.ok === true && mixedReport.damaged.length === 0);
check('ts: only offset and millis are flagged as non-canonical',
  mixedReport.flags.length === 2
  && mixedReport.flags.every((flag) => flag.reason === 'ts_non_canonical')
  && mixedReport.flags[0].line_no === 3 && mixedReport.flags[1].line_no === 4);

// --- loop-log.md ---------------------------------------------------------------

const LOOP_LOG = [
  '2026-12-10T10:00:00Z | p1 | LOOP_STARTED | statement: demo',
  '2026-12-10T10:01:00Z | 20261210-batch1 | BATCH_STARTED | items: 2',
  '2026-12-10T10:02:00Z | 20261210-batch1 | BATCH_COMPLETED | done: 2',
].join('\n');
const loopReport = validateLoopLog(LOOP_LOG);
check('loop-log: all lines parse', loopReport.ok === true && loopReport.damaged.length === 0);
check('loop-log: closed event list contains the lifecycle events',
  LOOP_EVENTS.has('LOOP_STARTED') && LOOP_EVENTS.has('BATCH_STARTED')
  && LOOP_EVENTS.has('BATCH_COMPLETED') && !LOOP_EVENTS.has('TRANSITION'));
check('loop-log: parseLoopLine reads the four fields',
  parseLoopLine(LOOP_LOG.split('\n')[0]).event === 'LOOP_STARTED'
  && parseLoopLine(LOOP_LOG.split('\n')[0]).plan_id === 'p1');
const loopUnknown = validateLoopLog('2026-12-10T10:00:00Z | p1 | MY_EVENT | x');
check('loop-log: an unknown event is a flag, not damage',
  loopUnknown.ok === true && loopUnknown.flags.some((flag) => flag.reason === 'unknown_event'));
const loopBadPlan = validateLoopLog('2026-12-10T10:00:00Z | Bad Plan | LOOP_STARTED | x');
check('loop-log: a bad plan id is a flag',
  loopBadPlan.ok === true && loopBadPlan.flags.some((flag) => flag.reason === 'bad_plan_id'));

// --- damaged lines, empty lines, strict ids -----------------------------------

const DAMAGED_LOG = [
  '1 | 2026-12-10T10:00:00Z | T1 | GIT_OP | a',
  'broken line',
  '3 | 2026-12-10T10:02:00Z | T1 | GIT_OP | c',
].join('\n');
const damagedReport = validateLog(DAMAGED_LOG);
check('damage: validateLog never throws and reports the break',
  damagedReport.ok === false && damagedReport.damaged.length === 1
  && damagedReport.damaged[0].line_no === 2 && damagedReport.damaged[0].reason === 'bad_line');
check('damage: last_event_id comes from the valid tail', damagedReport.last_event_id === 3);
check('damage: lastEventId ignores the broken line', lastEventId(DAMAGED_LOG) === 3);
check('damage: eventIdIsTaken ignores the broken line',
  eventIdIsTaken(DAMAGED_LOG, 1) && !eventIdIsTaken(DAMAGED_LOG, 2));

// F7: a 3-field line is structurally damaged, and log.md semantic flags are
// independent of loop-log validation.
const shortReport = validateLog('12 | 2026-12-10T10:00:00Z | T1');
check('F7: a 3-field log line is damaged',
  shortReport.ok === false && shortReport.damaged.length === 1
  && shortReport.damaged[0].reason === 'bad_line');
const flaggedLog = [
  '1 | 2026-12-10T10:00:00Z | T1 | MY_EVENT | x',
  '2 | 2026-12-10T10:01:00Z | bad subject | GIT_OP | y',
].join('\n');
const flaggedReport = validateLog(flaggedLog);
check('F7: a log unknown_event is a flag, not damage',
  flaggedReport.ok === true
  && flaggedReport.flags.some((flag) => flag.reason === 'unknown_event' && flag.line_no === 1));
check('F7: a log bad_subject is a flag, not damage',
  flaggedReport.ok === true
  && flaggedReport.flags.some((flag) => flag.reason === 'bad_subject' && flag.line_no === 2));

const EMPTY_LINES = '1 | 2026-12-10T10:00:00Z | T1 | GIT_OP | a\n\n3 | 2026-12-10T10:02:00Z | T1 | GIT_OP | c\n';
const emptyReport = validateLog(EMPTY_LINES);
check('empty lines: counted, not damaged', emptyReport.ok === true && emptyReport.empty_lines === 1);
check('empty lines: a trailing newline is not an empty line',
  validateLog('1 | 2026-12-10T10:00:00Z | T1 | GIT_OP | a\n').empty_lines === 0);

const nonString = validateLog(42);
check('validateLog: a non-string never throws', nonString.ok === false
  && nonString.damaged[0].reason === 'bad_text');
check('validateLoopLog: a non-string never throws', validateLoopLog(42).ok === false);

const edgeWithCr = '1 | 2026-12-10T10:00:00Z | T1 | GIT_OP | x\r\n';
check('ids: trailing CR is tolerated', eventIdIsTaken(edgeWithCr, 1));
const leadingSpace = ' 1 | 2026-12-10T10:00:00Z | T1 | GIT_OP | x\n';
check('ids: a leading space makes the id non-numeric', !eventIdIsTaken(leadingSpace, 1));
malformedWith('ids: a non-integer id is refused', () => eventIdIsTaken(edgeWithCr, 1.5), 'bad_id');
malformedWith('ids: a non-string journal text is refused', () => eventIdIsTaken(42, 1), 'bad_text');
malformedWith('ids: lastEventId requires a string', () => lastEventId(42), 'bad_text');

// --- nextEventId ---------------------------------------------------------------

const log42 = makeLog(Array.from({ length: 42 }, (_, i) => i + 1));
check('next id: 42 + 1 -> 43', nextEventId({ last_applied_event_id: 42, log: log42 }) === 43);
const log43 = makeLog(Array.from({ length: 43 }, (_, i) => i + 1));
refusedWith('next id: an id already in the log is refused',
  () => nextEventId({ last_applied_event_id: 42, log: log43 }), 'id_taken');
check('next id: strict false returns the literal +1',
  nextEventId({ last_applied_event_id: 42, log: log43, strict_uniqueness: false }) === 43);
const logMax42 = makeLog(Array.from({ length: 42 }, (_, i) => i + 1));
check('next id: the orphan case with strict false returns the literal +1',
  nextEventId({ last_applied_event_id: 41, log: logMax42, strict_uniqueness: false }) === 42);
refusedWith('next id: the orphan case with strict true is refused as id_taken',
  () => nextEventId({ last_applied_event_id: 41, log: logMax42 }), 'id_taken');
check('next id: a state ahead of the log is legal',
  nextEventId({ last_applied_event_id: 43, log: logMax42 }) === 44);
refusedWith('next id: strict uniqueness requires the log text',
  () => nextEventId({ last_applied_event_id: 42 }), 'log_required');
check('next id: strict false does not require the log text',
  nextEventId({ last_applied_event_id: 42, strict_uniqueness: false }) === 43);
malformedWith('next id: last_applied_event_id must be numeric',
  () => nextEventId({ last_applied_event_id: '42', log: log42 }), 'bad_last_applied');
malformedWith('next id: a non-string log is malformed',
  () => nextEventId({ last_applied_event_id: 42, log: 42 }), 'bad_text');
malformedWith('next id: strict_uniqueness must be boolean',
  () => nextEventId({ last_applied_event_id: 42, log: log42, strict_uniqueness: 'yes' }), 'bad_strict');

// --- format ---------------------------------------------------------------------

const formatted = formatLogLine({
  event_id: 12,
  ts: '2026-11-01T12:30:00Z',
  subject: 'T1',
  event: 'TRANSITION',
  detail: 'REVIEW→REWORK | iter=2 | reason: 1 BLOCKING remark',
});
check('format: log line is exact',
  formatted === '12 | 2026-11-01T12:30:00Z | T1 | TRANSITION | REVIEW→REWORK | iter=2 | reason: 1 BLOCKING remark');
malformedWith('format: unknown event is refused',
  () => formatLogLine({ event_id: 1, ts: '2026-11-01T12:30:00Z', subject: 'T1', event: 'MY_EVENT', detail: 'x' }),
  'unknown_event');
malformedWith('format: an empty subject is refused',
  () => formatLogLine({ event_id: 1, ts: '2026-11-01T12:30:00Z', subject: '', event: 'GIT_OP', detail: 'x' }),
  'bad_subject');
malformedWith('format: a non-id subject is refused',
  () => formatLogLine({ event_id: 1, ts: '2026-11-01T12:30:00Z', subject: 'bad subject', event: 'GIT_OP', detail: 'x' }),
  'bad_subject');
malformedWith('format: a newline in detail is refused',
  () => formatLogLine({ event_id: 1, ts: '2026-11-01T12:30:00Z', subject: 'T1', event: 'GIT_OP', detail: 'a\nb' }),
  'bad_detail');
malformedWith('format: a non-numeric id is refused',
  () => formatLogLine({ event_id: Number.NaN, ts: '2026-11-01T12:30:00Z', subject: 'T1', event: 'GIT_OP', detail: 'x' }),
  'bad_event_id');
malformedWith('format: a minute stamp is refused for a new write',
  () => formatLogLine({ event_id: 1, ts: '2026-11-01T12:30Z', subject: 'T1', event: 'GIT_OP', detail: 'x' }),
  'bad_timestamp');
malformedWith('F3: an out-of-range log stamp is refused',
  () => formatLogLine({ event_id: 1, ts: '2026-13-40T25:61:61Z', subject: 'T1', event: 'GIT_OP', detail: 'x' }),
  'bad_timestamp');

const loopLine = formatLoopLine({
  ts: '2026-12-10T10:00:00Z', plan_id: 'p1', event: 'LOOP_STARTED', detail: 'statement: demo',
});
check('format: loop line is exact',
  loopLine === '2026-12-10T10:00:00Z | p1 | LOOP_STARTED | statement: demo');
malformedWith('F3: an out-of-range loop stamp is refused',
  () => formatLoopLine({ ts: '2026-13-40T25:61:61Z', plan_id: 'p1', event: 'LOOP_STARTED', detail: 'x' }),
  'bad_timestamp');
malformedWith('format: an unknown loop event is refused',
  () => formatLoopLine({ ts: '2026-12-10T10:00:00Z', plan_id: 'p1', event: 'MY_EVENT', detail: 'x' }),
  'unknown_event');
malformedWith('format: a bad loop plan id is refused',
  () => formatLoopLine({ ts: '2026-12-10T10:00:00Z', plan_id: 'P1', event: 'LOOP_STARTED', detail: 'x' }),
  'bad_plan_id');
malformedWith('format: a loop detail with a newline is refused',
  () => formatLoopLine({ ts: '2026-12-10T10:00:00Z', plan_id: 'p1', event: 'LOOP_STARTED', detail: 'a\nb' }),
  'bad_detail');

check('events: the closed sets are exposed',
  LOG_EVENTS.has('RECOVERY_FAILED') && LOG_EVENTS.has('WATCHDOG_STOPPED')
  && LOG_EVENTS.has('TRANSITION') && LOG_EVENTS.has('ROOT_RESOLVED')
  && LOOP_EVENTS.has('RECOVERY_FAILED'));

// --- appendLine ----------------------------------------------------------------

const LINE3 = '3 | 2026-12-10T10:03:00Z | T1 | GIT_OP | appended';

tmpFixture('dev-loop-journal-smoke-', (dir) => {
  const lf = path.join(dir, 'log.md');
  const originalLf = '1 | 2026-12-10T10:00:00Z | T1 | GIT_OP | a\n2 | 2026-12-10T10:01:00Z | T1 | GIT_OP | b';
  fs.writeFileSync(lf, originalLf);
  appendLine(lf, LINE3);
  check('append: LF old bytes survive and the new line is on its own line',
    fs.readFileSync(lf, 'utf8') === `${originalLf}\n${LINE3}\n`);

  const crlf = path.join(dir, 'loop-log.md');
  const originalCrlf = '1 | 2026-12-10T10:00:00Z | T1 | GIT_OP | a\r\n2 | 2026-12-10T10:01:00Z | T1 | GIT_OP | b';
  fs.writeFileSync(crlf, originalCrlf);
  appendLine(crlf, LINE3);
  check('append: CRLF old bytes survive and the new line uses CRLF',
    fs.readFileSync(crlf, 'utf8') === `${originalCrlf}\r\n${LINE3}\r\n`);

  const fresh = path.join(dir, 'fresh.md');
  appendLine(fresh, LINE3);
  check('append: a missing file is created with the first line',
    fs.readFileSync(fresh, 'utf8') === `${LINE3}\n`);

  const asDirectory = path.join(dir, 'as-directory');
  fs.mkdirSync(asDirectory);
  const dirErr = errorOf(() => appendLine(asDirectory, LINE3));
  check('append: a directory is a failure, not a swallowed error',
    dirErr instanceof ScriptError && dirErr.kind === KINDS.FAILURE && dirErr.reason === 'append_failed');
  check('append: an fs failure maps to exit 3', dirErr && exitCodeOf(dirErr) === 3);

  const missingParent = path.join(dir, 'no-such-dir', 'log.md');
  const parentErr = errorOf(() => appendLine(missingParent, LINE3));
  check('append: a missing parent is a failure',
    parentErr instanceof ScriptError && parentErr.kind === KINDS.FAILURE
    && parentErr.reason === 'append_failed');

  malformedWith('append: a multiline line is refused', () => appendLine(fresh, 'a\nb'), 'multiline');
  malformedWith('append: an empty line is refused', () => appendLine(fresh, ''), 'empty_line');
  malformedWith('append: a bad eol option is refused',
    () => appendLine(fresh, LINE3, { eol: '\r' }), 'bad_eol');
  malformedWith('append: a non-string file is refused', () => appendLine(42, LINE3), 'bad_file');
  malformedWith('append: a non-string line is refused', () => appendLine(fresh, 42), 'bad_line');
});

// --- shared harness self-test (section 7.3) ------------------------------------

let fixtureDir = null;
tmpFixture('dev-loop-harness-', (dir) => {
  fixtureDir = dir;
  check('harness: tmpFixture creates a directory', fs.statSync(dir).isDirectory());
});
check('harness: tmpFixture removes its directory in finally', !fs.existsSync(fixtureDir));

check('harness: refusal returns the thrown error',
  refusal(() => { throw new Error('expected'); }) instanceof Error);
check('harness: refusal returns null on success', refusal(() => {}) === null);

tmpFixture('dev-loop-harness-cli-', (dir) => {
  const script = path.join(dir, 'entry.mjs');
  fs.writeFileSync(script, [
    "console.log('noise before the JSON line');",
    "console.log(JSON.stringify({ ok: true, command: 'fixture' }));",
    'process.exit(0);',
  ].join('\n'));
  const res = cli([], script);
  check('harness: cli parses the last JSON line', res.code === 0 && res.json?.ok === true
    && res.json?.command === 'fixture');

  const harnessUrl = pathToFileURL(path.join(here, 'smoke-harness.mjs')).href;
  const failing = path.join(dir, 'failing-smoke.mjs');
  fs.writeFileSync(failing, [
    `import { check, finish } from ${JSON.stringify(harnessUrl)};`,
    "check('pass', true);",
    "check('fail', false);",
    'finish();',
  ].join('\n'));
  const failed = cli([], failing);
  check('harness: a failing smoke exits 1',
    failed.code === 1 && failed.stdout.includes('1 passed / 1 failed'), failed.stderr.trim());
});

const stateSmoke = path.join(here, 'state-io.smoke.mjs');
const stateRes = cli([], stateSmoke, { env: { ...process.env, DEV_LOOP_SMOKE_CHILD: '1' } });
check('harness: state-io.smoke exits 0', stateRes.code === 0, stateRes.stderr.trim());

if (!process.env.DEV_LOOP_SMOKE_CHILD) {
  const selfRes = cli([], fileURLToPath(import.meta.url), {
    env: { ...process.env, DEV_LOOP_SMOKE_CHILD: '1' },
  });
  check('harness: journal.smoke itself exits 0', selfRes.code === 0, selfRes.stderr.trim());
}

check('harness: counters accumulated assertions', total.passed > 0 && total.failed === 0);

finish();
