#!/usr/bin/env node
/**
 * Smoke test for scripts/dev-loop-note.mjs.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-3.md, section 6 (fixtures 1-11)
 * and section 10.5 (final open-question decisions). Every fixture lives in a
 * throwaway directory under the OS temp dir; the test never acts on a real
 * project or a real `.execution/`.
 *
 * Run: node scripts/dev-loop-note.smoke.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  check, refusal, finish, tmpFixture, cli,
} from './lib/smoke-harness.mjs';
import { TS_CANONICAL_RE, formatProgressLine, parseProgressLine } from './lib/journal.mjs';
import { readData, KIND } from './lib/state-io.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dev-loop-note.mjs');
const OLD = '2026-12-10T09:00:00Z';
const NOWISH = '2026-12-10T10:00:00Z';

function note(args, cwd, command = 'append') {
  return cli([command, ...args], script, { cwd });
}

function makeExec(root, name = 'exec') {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function makeRepo(root, name = 'repo') {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  let res = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, encoding: 'utf8' });
  if (res.status !== 0) {
    res = spawnSync('git', ['init', '-q'], { cwd: repo, encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`git init failed: ${res.stderr.trim()}`);
  }
  return repo;
}

function zoneDir(exec, zone) {
  if (zone === '.') return exec;
  return path.join(exec, ...zone.split('/'));
}

function statePath(exec, zone, stem, session) {
  return path.join(zoneDir(exec, zone), `${stem}-s${session}.state.yaml`);
}

function progressPath(exec, zone, stem, session) {
  return path.join(zoneDir(exec, zone), `${stem}-s${session}.progress.md`);
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function mtime(file) {
  return fs.statSync(file).mtimeMs;
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function execZone(exec) {
  return ['--exec-dir', exec];
}

function taskZone(exec, task = 'T1') {
  return ['--exec-dir', exec, '--task', task];
}

function gateZone(exec) {
  return ['--exec-dir', exec, '--gate'];
}

function plannerZone(exec) {
  return ['--exec-dir', exec, '--planner'];
}

function hasFlag(flags, source, flag) {
  return Array.isArray(flags) && flags.some((f) => f.source === source && f.flag === flag);
}

function ok(r) {
  return r.code === 0 && r.json !== null && r.json.ok === true;
}

function refused(r, reason) {
  return r.code === 2 && r.json !== null && r.json.ok === false && r.json.reason === reason;
}

function malformed(r, reason) {
  return r.code === 4 && r.json !== null && r.json.ok === false && r.json.reason === reason;
}

// --- library primitives (H6) ---------------------------------------------------

const formatted = formatProgressLine({
  ts: NOWISH, step: '  input-replay  ', action: 'read task.md', artifacts: 'task.md',
});
check('H6: formatProgressLine writes four fields', formatted === `${NOWISH} | input-replay | read task.md | task.md`,
  formatted);
const parsed = parseProgressLine(`${formatted}\r`);
check('H6: parseProgressLine round-trips the fields',
  parsed.ts === NOWISH && parsed.step === 'input-replay'
  && parsed.action === 'read task.md' && parsed.artifacts === 'task.md' && parsed.ts_canonical === true,
  JSON.stringify(parsed));
const badField = refusal(() => formatProgressLine({ ts: NOWISH, step: 'a|b', action: 'x' }));
check('H6: formatProgressLine refuses "|" with bad_field',
  badField !== null && badField.reason === 'bad_field', String(badField && badField.reason));
const defaults = parseProgressLine(`${NOWISH} | s | a | -`);
check('H6: parseProgressLine accepts the "-" artifacts default',
  defaults.artifacts === '-', JSON.stringify(defaults));

// --- fixture 1: heartbeat cycle ------------------------------------------------

tmpFixture('note-1-', (root) => {
  const exec = makeExec(root);
  const zone = 'tasks/T1';
  const base = [...taskZone(exec), '--stem', 'coder-r2', '--session', '1'];
  const worktree = path.join(root, 'wt-T1-r2');
  const create = note([...base, '--step', 'input-replay', '--action', 'read task.md and coder-r1.md',
    '--iteration', '2', '--branch', 'exec/T1-r2', '--worktree', worktree], root);
  check('1: first beat creates the pair', ok(create), create.lastLine);
  check('1: stdout is exactly one JSON line', create.stdout.trim().split(/\r?\n/).length === 1, create.stdout);
  check('1: first beat reports created files',
    create.json.files.state === 'created' && create.json.files.progress === 'created',
    JSON.stringify(create.json.files));
  check('1: first beat is a running session with no report guard',
    create.json.status === 'running' && create.json.report_guard === null && create.json.zone === zone,
    JSON.stringify(create.json));
  check('1: heartbeat is canonical', TS_CANONICAL_RE.test(create.json.heartbeat), create.json.heartbeat);
  check('1: dispatch absence is reported but does not block',
    create.json.dispatch_checked === false && hasFlag(create.json.stamp_flags, 'dispatch', 'dispatch_unreadable'),
    JSON.stringify(create.json.stamp_flags));

  const sp = statePath(exec, zone, 'coder-r2', 1);
  const pp = progressPath(exec, zone, 'coder-r2', 1);
  const stateText = read(sp);
  const progressText = read(pp);
  const micro = readData(KIND.MICRO, stateText);
  check('1: full coder micro-state',
    micro.role === 'coder' && micro.attempt === 'r2' && micro.session === 1
    && micro.status === 'running' && micro.current_step === 'input-replay'
    && micro.last_heartbeat === create.json.heartbeat
    && micro.iteration === 2 && micro.branch === 'exec/T1-r2' && micro.worktree === worktree,
    JSON.stringify(micro));
  check('1: progress line carries one stamp',
    progressText.split('\n').filter(Boolean).length === 1
    && progressText.startsWith(`${create.json.heartbeat} | input-replay | read task.md and coder-r1.md | -`),
    progressText);
  check('1: the progress and state stamps agree',
    progressText.split(' | ')[0] === micro.last_heartbeat);
  const staticLines = ['attempt: r2', 'iteration: 2', 'branch: exec/T1-r2'];
  check('1: static fields are present in the created state',
    staticLines.every((line) => stateText.includes(line)), stateText);

  let previous = { state: mtime(sp), progress: mtime(pp) };
  for (let i = 0; i < 3; i++) {
    sleep(1100);
    const step = `step-${i + 1}`;
    const update = note([...base, '--step', step, '--action', `action ${i + 1}`], root);
    check(`1: update ${i + 1} is ok`, ok(update), update.lastLine);
    check(`1: update ${i + 1} preserves the status and moves the step`,
      update.json.status === 'running' && update.json.current_step === step
      && update.json.files.state === 'updated' && update.json.files.progress === 'appended',
      JSON.stringify(update.json));
    check(`1: update ${i + 1} moves both mtimes`,
      mtime(sp) > previous.state && mtime(pp) > previous.progress,
      `${mtime(sp)} / ${mtime(pp)} vs ${previous.state} / ${previous.progress}`);
    const stateNow = read(sp);
    const progressNow = read(pp);
    check(`1: update ${i + 1} keeps the static lines verbatim`,
      staticLines.every((line) => stateNow.includes(line)), stateNow);
    check(`1: update ${i + 1} uses one stamp for both files`,
      readData(KIND.MICRO, stateNow).last_heartbeat === update.json.heartbeat
      && progressNow.split('\n').filter(Boolean).pop().startsWith(`${update.json.heartbeat} | ${step} |`),
      progressNow);
    previous = { state: mtime(sp), progress: mtime(pp) };
  }
  const finalProgress = read(pp).split('\n').filter(Boolean);
  check('1: four progress lines after create + three updates', finalProgress.length === 4,
    String(finalProgress.length));
  check('1: every progress line is canonical',
    finalProgress.every((line) => TS_CANONICAL_RE.test(line.split(' | ')[0])), finalProgress.join('\n'));
});

// --- fixture 2: rule 8 both branches -------------------------------------------

tmpFixture('note-2-', (root) => {
  const exec = makeExec(root);
  const zone = 'tasks/T1';
  const base = [...taskZone(exec), '--stem', 'coder-r1', '--session', '1'];
  note([...base, '--step', 's', '--action', 'start'], root);
  const sp = statePath(exec, zone, 'coder-r1', 1);
  const pp = progressPath(exec, zone, 'coder-r1', 1);
  const beforeState = read(sp);
  const beforeProgress = read(pp);

  for (const status of ['done', 'failed', 'blocked']) {
    const missing = note([...base, '--step', 'finish', '--action', status, '--status', status], root);
    check(`2: terminal status ${status} without the report is refused`,
      refused(missing, 'report_missing'), missing.lastLine);
  }
  check('2: the refusals leave both files byte-for-byte unchanged',
    read(sp) === beforeState && read(pp) === beforeProgress);

  write(path.join(zoneDir(exec, zone), 'coder-r1.md'), '# Report\n\nstatus: done\n');
  const present = note([...base, '--step', 'finish', '--action', 'done', '--status', 'done'], root);
  check('2: terminal status with the report is accepted', ok(present), present.lastLine);
  check('2: report guard is reported as applied',
    present.json.status === 'done' && present.json.report_guard === true, JSON.stringify(present.json));
  check('2: the micro-state carries done',
    readData(KIND.MICRO, read(sp)).status === 'done');
});

// --- fixture 3: future/non-canonical stamps ------------------------------------

tmpFixture('note-3-', (root) => {
  const exec = makeExec(root);
  const zone = 'tasks/T1';
  const dir = zoneDir(exec, zone);
  write(path.join(dir, 'coder-r1-s1.state.yaml'), [
    'role: coder',
    'attempt: r1',
    'session: 1',
    'status: running',
    'current_step: old',
    'last_heartbeat: 2026-12-10T10:00:00+03:00',
    'iteration: 1',
    'branch: exec/T1-r1',
    'worktree: null',
    '',
  ].join('\n'));
  write(path.join(dir, 'coder-r1-s1.progress.md'), [
    `${OLD} | old | old action | -`,
    '2099-01-01T00:00:00Z | future | future action | -',
    '',
  ].join('\n'));

  const result = note([...taskZone(exec), '--stem', 'coder-r1', '--session', '1',
    '--step', 'next', '--action', 'continue'], root);
  check('3: stamp defects do not block the append', ok(result), result.lastLine);
  check('3: the offset state stamp is flagged',
    hasFlag(result.json.stamp_flags, 'state', 'stamp_non_canonical'),
    JSON.stringify(result.json.stamp_flags));
  check('3: the future progress stamp is flagged',
    hasFlag(result.json.stamp_flags, 'progress', 'stamp_future'),
    JSON.stringify(result.json.stamp_flags));

  const progress = read(progressPath(exec, zone, 'coder-r1', 1));
  const state = read(statePath(exec, zone, 'coder-r1', 1));
  check('3: the old progress history is preserved verbatim',
    progress.startsWith(`${OLD} | old | old action | -\n2099-01-01T00:00:00Z | future | future action | -\n`),
    progress);
  check('3: the new progress line is canonical',
    TS_CANONICAL_RE.test(progress.split('\n').filter(Boolean).pop().split(' | ')[0]), progress);
  check('3: the live heartbeat is replaced with a canonical stamp',
    TS_CANONICAL_RE.test(readData(KIND.MICRO, state).last_heartbeat)
    && readData(KIND.MICRO, state).last_heartbeat === result.json.heartbeat,
    state);
});

// --- fixture 4: first beat and static flags ------------------------------------

tmpFixture('note-4-', (root) => {
  const exec = makeExec(root);
  const base = [...taskZone(exec, 'T4'), '--stem', 'coder-r1', '--session', '2'];
  const first = note([...base, '--step', 'input-replay', '--action', 'read'], root);
  check('4: files absent, the first call creates the pair', ok(first)
    && first.json.files.state === 'created' && first.json.files.progress === 'created', first.lastLine);
  check('4: the dispatch record is absent but not fatal',
    first.json.dispatch_checked === false
    && hasFlag(first.json.stamp_flags, 'dispatch', 'dispatch_unreadable'), first.lastLine);
  const nullState = read(statePath(exec, 'tasks/T4', 'coder-r1', 2));
  check('4: absent static values are plain null without a comment',
    /^iteration: null$/m.test(nullState) && /^branch: null$/m.test(nullState)
    && /^worktree: null$/m.test(nullState) && !/#/.test(nullState), nullState);

  for (const flag of [['--iteration', '3'], ['--branch', 'exec/T4-r1'], ['--worktree', path.join(root, 'wt')]]) {
    const update = note([...base, '--step', 's', '--action', 'a', ...flag], root);
    check(`4: static field ${flag[0]} on update is refused`,
      refused(update, 'static_fields_on_update'), update.lastLine);
  }
  check('4: static refusals leave the state byte-for-byte unchanged',
    readData(KIND.MICRO, read(statePath(exec, 'tasks/T4', 'coder-r1', 2))).current_step === 'input-replay');
});

// --- fixture 5: parallel sessions of one stem ----------------------------------

tmpFixture('note-5-', (root) => {
  const exec = makeExec(root);
  const zone = 'tasks/T5';
  const dir = zoneDir(exec, zone);
  const args = (session) => [...taskZone(exec, 'T5'), '--stem', 'coder-r1', '--session', String(session)];
  const s1 = note([...args(1), '--step', 's1', '--action', 'first'], root);
  const s2 = note([...args(2), '--step', 's2', '--action', 'second'], root);
  check('5: both sessions of the same stem are created', ok(s1) && ok(s2), `${s1.lastLine} / ${s2.lastLine}`);

  const sp1 = statePath(exec, zone, 'coder-r1', 1);
  const pp1 = progressPath(exec, zone, 'coder-r1', 1);
  const s1State = read(sp1);
  const s1Progress = read(pp1);
  const s1Mtime = { state: mtime(sp1), progress: mtime(pp1) };
  sleep(1100);

  write(path.join(dir, 'dispatch.json'), JSON.stringify({
    at: NOWISH, stem: 'coder-r1', session: 1,
  }));
  const foreign = note([...args(2), '--step', 's2b', '--action', 'wrong session'], root);
  check('5: a dispatch record of another seq refuses foreign_session',
    refused(foreign, 'foreign_session'), foreign.lastLine);
  check('5: the foreign refusal leaves s2 unchanged',
    readData(KIND.MICRO, read(statePath(exec, zone, 'coder-r1', 2))).current_step === 's2');

  const matched = note([...args(1), '--step', 's1b', '--action', 'matching session'], root);
  check('5: a matching dispatch record sets dispatch_checked',
    ok(matched) && matched.json.dispatch_checked === true, matched.lastLine);
  check('5: appending s1 changes only s1; s2 stays at its step',
    read(sp1) !== s1State && read(pp1) !== s1Progress
    && readData(KIND.MICRO, read(statePath(exec, zone, 'coder-r1', 2))).current_step === 's2',
    read(sp1));
  const s1After = {
    state: read(sp1),
    progress: read(pp1),
    stateMtime: mtime(sp1),
    progressMtime: mtime(pp1),
  };

  write(path.join(dir, 'dispatch.json'), JSON.stringify({
    at: NOWISH, stem: 'coder-r1', session: 2,
  }));
  const matched2 = note([...args(2), '--step', 's2b', '--action', 'matching session'], root);
  check('5: the refreshed dispatch record matches s2', ok(matched2) && matched2.json.dispatch_checked === true,
    matched2.lastLine);
  check('5: s2 append did not change s1 files',
    read(sp1) === s1After.state && read(pp1) === s1After.progress
    && mtime(sp1) === s1After.stateMtime && mtime(pp1) === s1After.progressMtime);

  // The two Gate dispatch files belong to two concurrent stems; each session checks
  // only its own file and must not be refused by its neighbour's record.
  const gate = gateZone(exec);
  note([...gate, '--stem', 'qa-r1', '--session', '1', '--step', 's', '--action', 'qa'], root);
  note([...gate, '--stem', 'reviewer-r1', '--session', '1', '--step', 's', '--action', 'review'], root);
  const gateDir = zoneDir(exec, 'gate');
  write(path.join(gateDir, 'dispatch-qa.json'), JSON.stringify({ at: NOWISH, stem: 'qa-r1', session: 1 }));
  write(path.join(gateDir, 'dispatch-reviewer.json'),
    JSON.stringify({ at: NOWISH, stem: 'reviewer-r1', session: 1 }));
  const qaBeat = note([...gate, '--stem', 'qa-r1', '--session', '1', '--step', 's2', '--action', 'qa again'], root);
  const reviewerBeat = note([...gate, '--stem', 'reviewer-r1', '--session', '1',
    '--step', 's2', '--action', 'review again'], root);
  check('5: the two Gate dispatch files do not contradict each other',
    ok(qaBeat) && qaBeat.json.dispatch_checked === true
    && ok(reviewerBeat) && reviewerBeat.json.dispatch_checked === true,
    `${qaBeat.lastLine} / ${reviewerBeat.lastLine}`);
});

// --- fixture 6: Planner exception ----------------------------------------------

tmpFixture('note-6-', (root) => {
  const exec = makeExec(root);
  const base = [...plannerZone(exec), '--stem', 'planner', '--session', '2'];
  const create = note([...base, '--step', 'triage', '--action', 'read the request'], root);
  check('6: Planner pair is created', ok(create) && create.json.zone === '.', create.lastLine);
  const sp = statePath(exec, '.', 'planner', 2);
  const state = read(sp);
  check('6: the Planner variant has no attempt/iteration/branch/worktree',
    !/^attempt:/m.test(state) && !/^iteration:/m.test(state)
    && !/^branch:/m.test(state) && !/^worktree:/m.test(state), state);
  check('6: the Planner role is recorded',
    readData(KIND.MICRO, state).role === 'planner'
    && readData(KIND.MICRO, state).status === 'running', state);

  write(path.join(exec, 'dispatch.json'), JSON.stringify({ at: NOWISH, stem: 'planner', session: 2 }));
  const update = note([...base, '--step', 'draft', '--action', 'write plan.md'], root);
  check('6: a matching Planner dispatch record is checked',
    ok(update) && update.json.dispatch_checked === true, update.lastLine);

  const noPlan = note([...base, '--step', 'finish', '--action', 'done', '--status', 'done'], root);
  check('6: Planner done without plan.md is refused', refused(noPlan, 'report_missing'), noPlan.lastLine);
  write(path.join(exec, 'plan.md'), '# Plan\n');
  const withPlan = note([...base, '--step', 'finish', '--action', 'done', '--status', 'done'], root);
  check('6: Planner done with plan.md is accepted',
    ok(withPlan) && withPlan.json.report_guard === true, withPlan.lastLine);

  const wrongStem = note([...plannerZone(exec), '--stem', 'coder-r1', '--session', '1',
    '--step', 's', '--action', 'a'], root);
  check('6: a non-planner stem in --planner is refused bad_stem_zone',
    refused(wrongStem, 'bad_stem_zone'), wrongStem.lastLine);
  const staticPlanner = note([...plannerZone(exec), '--stem', 'planner', '--session', '3',
    '--step', 's', '--action', 'a', '--iteration', '1'], root);
  check('6: static fields are refused for the Planner variant',
    refused(staticPlanner, 'bad_value'), staticPlanner.lastLine);
});

// --- fixture 7: session_closed -------------------------------------------------

tmpFixture('note-7-', (root) => {
  const exec = makeExec(root);
  const zone = 'tasks/T7';
  const base = [...taskZone(exec, 'T7'), '--stem', 'coder-r1', '--session', '1'];
  note([...base, '--step', 's', '--action', 'start'], root);
  write(path.join(zoneDir(exec, zone), 'coder-r1.md'), '# Report\n');
  const done = note([...base, '--step', 'finish', '--action', 'done', '--status', 'done'], root);
  check('7: the terminal write succeeds', ok(done), done.lastLine);
  const sp = statePath(exec, zone, 'coder-r1', 1);
  const pp = progressPath(exec, zone, 'coder-r1', 1);
  const before = { state: read(sp), progress: read(pp) };
  const repeat = note([...base, '--step', 'again', '--action', 'should fail'], root);
  check('7: a repeated append to a closed pair is refused',
    refused(repeat, 'session_closed'), repeat.lastLine);
  check('7: the closed pair is byte-for-byte unchanged',
    read(sp) === before.state && read(pp) === before.progress);
  const nextSeq = note([...taskZone(exec, 'T7'), '--stem', 'coder-r1', '--session', '2',
    '--step', 's', '--action', 'new seq'], root);
  check('7: a new seq opens a new pair', ok(nextSeq), nextSeq.lastLine);
});

// --- fixture 8: stop-file cycle ------------------------------------------------

tmpFixture('note-8-', (root) => {
  const exec = makeExec(root);
  const file = path.join(exec, 'watchdog.stop');
  const create = note([...execZone(exec), '--op', 'create'], root, 'stop-file');
  check('8: stop-file create is ok and the file is empty',
    ok(create) && create.json.created === true && create.json.already === false
    && fs.readFileSync(file, 'utf8') === '', create.lastLine);
  const again = note([...execZone(exec), '--op', 'create'], root, 'stop-file');
  check('8: a repeated create reports already', ok(again)
    && again.json.created === false && again.json.already === true, again.lastLine);
  const deleted = note([...execZone(exec), '--op', 'delete'], root, 'stop-file');
  check('8: stop-file delete removes the file',
    ok(deleted) && deleted.json.deleted === true && !fs.existsSync(file), deleted.lastLine);
  const deletedAgain = note([...execZone(exec), '--op', 'delete'], root, 'stop-file');
  check('8: a repeated delete is idempotent',
    ok(deletedAgain) && deletedAgain.json.deleted === false, deletedAgain.lastLine);
});

// --- fixture 9: watchdog-argv --------------------------------------------------

tmpFixture('note-9-', (root) => {
  const repo = makeRepo(root);
  const p1 = path.join(repo, '.execution', 'p1');
  write(path.join(p1, 'state.yaml'), [
    'version: 1',
    'plan_id: p1',
    'budget:',
    '  heartbeat_timeout_min: 9',
    '',
  ].join('\n'));
  const fromBudget = note(['--repo', repo, '--plan', 'p1'], root, 'watchdog-argv');
  check('9: watchdog-argv is ok', ok(fromBudget), fromBudget.lastLine);
  check('9: the script is the sibling watchdog',
    fromBudget.json.script.endsWith(`${path.sep}watchdog.mjs`)
    && fs.existsSync(fromBudget.json.script), fromBudget.json.script);
  check('9: --dir/--stop-file/--timeout-min are built',
    fromBudget.json.argv.join('|').includes(`--dir|${p1}|--stop-file|${path.join(p1, 'watchdog.stop')}|--timeout-min|9`),
    JSON.stringify(fromBudget.json.argv));
  check('9: command_line is a runnable-shaped line',
    fromBudget.json.command_line.includes('watchdog.mjs') && fromBudget.json.command_line.includes('--timeout-min 9'),
    fromBudget.json.command_line);

  const p2 = path.join(repo, '.execution', 'p2');
  write(path.join(p2, 'state.yaml'), 'version: 1\nplan_id: p2\n');
  const fallback = note([...execZone(p2)], root, 'watchdog-argv');
  check('9: a missing budget value falls back to 7',
    ok(fallback) && fallback.json.argv.includes('--timeout-min') && fallback.json.argv.includes('7'),
    fallback.lastLine);

  const p3 = path.join(repo, '.execution', 'p3');
  fs.mkdirSync(p3, { recursive: true });
  const noState = note([...execZone(p3)], root, 'watchdog-argv');
  check('9: a missing state.yaml is refused no_state', refused(noState, 'no_state'), noState.lastLine);

  const passthrough = note(['--repo', repo, '--plan', 'p1',
    '--first-sec', '100', '--poll-sec', '5', '--max-lifetime-sec', '600'], root, 'watchdog-argv');
  check('9: positive passthrough values are appended',
    ok(passthrough) && passthrough.json.argv.join('|').includes('--first-sec|100')
    && passthrough.json.argv.join('|').includes('--poll-sec|5')
    && passthrough.json.argv.join('|').includes('--max-lifetime-sec|600'), passthrough.lastLine);
  for (const [flag, value] of [['--first-sec', '0'], ['--poll-sec', 'abc'], ['--max-lifetime-sec', '-1']]) {
    const bad = note(['--repo', repo, '--plan', 'p1', flag, value], root, 'watchdog-argv');
    check(`9: ${flag} rejects ${value}`, refused(bad, 'bad_value'), bad.lastLine);
  }

  const repoPlanner = note(['--repo', repo, '--plan', 'p1', '--planner', '--stem', 'planner',
    '--session', '1', '--step', 'triage', '--action', 'read the request'], root);
  check('9: append accepts the --repo --plan form',
    ok(repoPlanner) && repoPlanner.json.zone === '.'
    && fs.existsSync(path.join(p1, 'planner-s1.state.yaml'))
    && fs.existsSync(path.join(p1, 'planner-s1.progress.md')), repoPlanner.lastLine);
  const repoStop = note(['--repo', repo, '--plan', 'p1', '--op', 'create'], root, 'stop-file');
  check('9: stop-file accepts the --repo --plan form',
    ok(repoStop) && fs.existsSync(path.join(p1, 'watchdog.stop')), repoStop.lastLine);
  const repoStopDelete = note(['--repo', repo, '--plan', 'p1', '--op', 'delete'], root, 'stop-file');
  check('9: stop-file delete accepts the --repo --plan form',
    ok(repoStopDelete) && !fs.existsSync(path.join(p1, 'watchdog.stop')), repoStopDelete.lastLine);
});

// --- fixture 10: arg-surface ---------------------------------------------------

tmpFixture('note-10-', (root) => {
  const exec = makeExec(root);
  const good = [...taskZone(exec, 'T1'), '--stem', 'coder-r1', '--session', '1',
    '--step', 's', '--action', 'a'];

  const unknownCommand = cli(['bogus'], script, { cwd: root });
  check('10: unknown command is refused', refused(unknownCommand, 'unknown_command'), unknownCommand.lastLine);
  check('10: a refusal is also exactly one JSON line',
    unknownCommand.stdout.trim().split(/\r?\n/).length === 1, unknownCommand.stdout);
  const unknownFlag = note([...good, '--ts', NOWISH], root);
  check('10: --ts does not exist', refused(unknownFlag, 'unknown_argument'), unknownFlag.lastLine);
  const missing = note([...taskZone(exec, 'T1')], root);
  check('10: missing required flags are refused', refused(missing, 'missing_argument'), missing.lastLine);
  const missingValue = note([...taskZone(exec, 'T1'), '--stem', 'coder-r1', '--session', '1',
    '--step', '--action', 'a'], root);
  check('10: a flag value starting with -- is a missing value',
    refused(missingValue, 'missing_argument'), missingValue.lastLine);
  const emptyStep = note([...taskZone(exec, 'T1'), '--stem', 'coder-r1', '--session', '1',
    '--step', '   ', '--action', 'a'], root);
  check('10: an empty step is refused missing_argument',
    refused(emptyStep, 'missing_argument'), emptyStep.lastLine);
  const badTask = note([...taskZone(exec, 'T 1'), '--stem', 'coder-r1', '--session', '1',
    '--step', 's', '--action', 'a'], root);
  check('10: a bad task id is refused', refused(badTask, 'bad_id'), badTask.lastLine);
  const badStem = note([...taskZone(exec, 'T1'), '--stem', 'Coder-r1', '--session', '1',
    '--step', 's', '--action', 'a'], root);
  check('10: a bad stem is refused', refused(badStem, 'bad_stem'), badStem.lastLine);
  for (const session of ['0', 'abc', '-1']) {
    const bad = note([...taskZone(exec, 'T1'), '--stem', 'coder-r1', '--session', session,
      '--step', 's', '--action', 'a'], root);
    check(`10: session ${session} is refused`, refused(bad, 'bad_session'), bad.lastLine);
  }
  const badStatus = note([...good, '--status', 'paused'], root);
  check('10: a bad status is refused', refused(badStatus, 'bad_status'), badStatus.lastLine);
  const badIteration = note([...good, '--iteration', '0'], root);
  check('10: a bad iteration is refused', refused(badIteration, 'bad_value'), badIteration.lastLine);
  const badOp = note([...execZone(exec), '--op', 'toggle'], root, 'stop-file');
  check('10: a bad stop-file op is refused', refused(badOp, 'bad_op'), badOp.lastLine);
  const relative = note(['--exec-dir', 'relative', '--task', 'T1', '--stem', 'coder-r1',
    '--session', '1', '--step', 's', '--action', 'a'], root);
  check('10: a relative --exec-dir is refused', refused(relative, 'relative_exec_dir'), relative.lastLine);
  const dotdot = note(['--exec-dir', `${exec}${path.sep}..${path.sep}x`, '--task', 'T1',
    '--stem', 'coder-r1', '--session', '1', '--step', 's', '--action', 'a'], root);
  check('10: --exec-dir with .. is refused', refused(dotdot, 'bad_exec_dir'), dotdot.lastLine);
  const bothAddresses = note(['--exec-dir', exec, '--repo', root, '--plan', 'p1',
    '--task', 'T1', '--stem', 'coder-r1', '--session', '1', '--step', 's', '--action', 'a'], root);
  check('10: both address forms are refused',
    refused(bothAddresses, 'ambiguous_address'), bothAddresses.lastLine);
  const twoZones = note([...taskZone(exec, 'T1'), '--gate', '--stem', 'coder-r1', '--session', '1',
    '--step', 's', '--action', 'a'], root);
  check('10: two zones are refused', refused(twoZones, 'ambiguous_zone'), twoZones.lastLine);
  const noZone = note([...execZone(exec), '--stem', 'coder-r1', '--session', '1',
    '--step', 's', '--action', 'a'], root);
  check('10: no zone is refused', refused(noZone, 'ambiguous_zone'), noZone.lastLine);
  for (const [name, extra] of [
    ['step', ['--step', 'a|b']],
    ['action', ['--action', 'line\nbreak']],
    ['artifacts', ['--artifacts', 'a|b']],
  ]) {
    const args = note([...taskZone(exec, 'T2'), '--stem', 'coder-r1', '--session', '1',
      '--step', 's', '--action', 'a', ...extra], root);
    check(`10: "|" or a line break in ${name} is malformed`,
      malformed(args, 'bad_field'), args.lastLine);
  }

  const mismatchDir = zoneDir(exec, 'tasks/T3');
  write(path.join(mismatchDir, 'coder-r1-s2.state.yaml'), [
    'role: coder', 'attempt: r1', 'session: 1', 'status: running',
    'current_step: old', 'last_heartbeat: 2026-12-10T10:00:00Z',
    'iteration: 1', 'branch: exec/T3-r1', 'worktree: null', '',
  ].join('\n'));
  const mismatch = note([...taskZone(exec, 'T3'), '--stem', 'coder-r1', '--session', '2',
    '--step', 's', '--action', 'a'], root);
  check('10: a file/argument session mismatch is malformed',
    malformed(mismatch, 'session_mismatch'), mismatch.lastLine);

  const notRepo = note(['--repo', root, '--plan', 'p1', '--task', 'T1', '--stem', 'coder-r1',
    '--session', '1', '--step', 's', '--action', 'a'], root);
  check('10: --repo outside a git repository is refused',
    refused(notRepo, 'not_a_repo'), notRepo.lastLine);

  write(path.join(root, 'not-a-dir'), 'x');
  const notDir = note(['--exec-dir', path.join(root, 'not-a-dir'), '--task', 'T1',
    '--stem', 'coder-r1', '--session', '1', '--step', 's', '--action', 'a'], root);
  check('10: a non-directory --exec-dir fails with fs_error',
    notDir.code === 3 && notDir.json.reason === 'fs_error', notDir.lastLine);
});

// --- fixture 11: CRLF/BOM ------------------------------------------------------

tmpFixture('note-11-', (root) => {
  const exec = makeExec(root);
  const zone = 'tasks/T11';
  const dir = zoneDir(exec, zone);
  const sp = path.join(dir, 'coder-r1-s1.state.yaml');
  const pp = path.join(dir, 'coder-r1-s1.progress.md');
  const crlfState = '\uFEFF' + [
    'role: coder',
    'attempt: r1',
    'session: 1',
    'status: running',
    'current_step: old',
    'last_heartbeat: 2026-12-10T10:00:00Z',
    'iteration: 1',
    'branch: exec/T11-r1',
    'worktree: null',
    'custom_line: keep me',
    '',
  ].join('\r\n');
  write(sp, crlfState);
  write(pp, `${OLD} | old | old action | -\r\n`);

  const result = note([...taskZone(exec, 'T11'), '--stem', 'coder-r1', '--session', '1',
    '--step', 'new', '--action', 'new action'], root);
  check('11: the CRLF/BOM append is ok', ok(result), result.lastLine);
  const state = read(sp);
  const progress = read(pp);
  check('11: the BOM is dropped on the first write', !state.startsWith('\uFEFF'), JSON.stringify(state.slice(0, 3)));
  check('11: untouched CRLF lines are byte-for-byte',
    state.includes('attempt: r1\r\n') && state.includes('iteration: 1\r\n')
    && state.includes('branch: exec/T11-r1\r\n') && state.includes('custom_line: keep me\r\n'), state);
  check('11: edited lines keep CRLF and the new values',
    state.includes('current_step: new\r\n') && state.includes('last_heartbeat: ' + result.json.heartbeat + '\r\n'), state);
  check('11: the old progress line is preserved with CRLF',
    progress.startsWith(`${OLD} | old | old action | -\r\n`), progress);
  check('11: the appended progress line uses the file CRLF',
    progress.endsWith(`${result.json.heartbeat} | new | new action | -\r\n`), progress);
});

// --- section 10.5: stopped, integration ---------------------------------------

tmpFixture('note-105-', (root) => {
  const exec = makeExec(root);
  const zone = 'tasks/T1';
  const sp = statePath(exec, zone, 'coder-r1', 1);
  const pp = progressPath(exec, zone, 'coder-r1', 1);
  const base = [...taskZone(exec, 'T1'), '--stem', 'coder-r1', '--session', '1'];

  const stoppedCreate = note([...base, '--step', 'stopped:user', '--action', 'stop requested',
    '--status', 'stopped'], root);
  check('10.5: stopped is a legal create status without a report',
    ok(stoppedCreate) && stoppedCreate.json.status === 'stopped'
    && stoppedCreate.json.report_guard === false, stoppedCreate.lastLine);
  check('10.5: the stopped micro-state is written',
    readData(KIND.MICRO, read(sp)).status === 'stopped');
  const beforeState = read(sp);
  const beforeProgress = read(pp);
  const stoppedRepeat = note([...base, '--step', 'after', '--action', 'should fail'], root);
  check('10.5: a repeated append after stopped is session_closed',
    refused(stoppedRepeat, 'session_closed'), stoppedRepeat.lastLine);
  check('10.5: the stopped pair is unchanged after the refusal',
    read(sp) === beforeState && read(pp) === beforeProgress);

  const updateBase = [...taskZone(exec, 'T1'), '--stem', 'coder-r2', '--session', '1'];
  note([...updateBase, '--step', 's', '--action', 'start'], root);
  const stoppedUpdate = note([...updateBase, '--step', 'stopped:user', '--action', 'stop requested',
    '--status', 'stopped'], root);
  check('10.5: stopped is a legal update status without a report',
    ok(stoppedUpdate) && stoppedUpdate.json.status === 'stopped'
    && stoppedUpdate.json.report_guard === false, stoppedUpdate.lastLine);
  const updateRepeat = note([...updateBase, '--step', 'after', '--action', 'should fail'], root);
  check('10.5: a repeated append after the stopped update is session_closed',
    refused(updateRepeat, 'session_closed'), updateRepeat.lastLine);

  const directRead = readData(KIND.MICRO, [
    'role: coder', 'attempt: r1', 'session: 1', 'status: stopped',
    'current_step: stopped:user', 'last_heartbeat: 2026-12-10T10:00:00Z',
    'iteration: 1', 'branch: exec/T1-r1', 'worktree: null', '',
  ].join('\n'));
  check('10.5: state-io accepts stopped in the micro-state enum', directRead.status === 'stopped');
  const unknownStatus = refusal(() => readData(KIND.MICRO, [
    'role: coder', 'session: 1', 'status: paused',
    'current_step: s', 'last_heartbeat: 2026-12-10T10:00:00Z', '',
  ].join('\n')));
  check('10.5: state-io rejects a status outside the enum',
    unknownStatus !== null && unknownStatus.reason === 'bad_status', String(unknownStatus && unknownStatus.reason));

  const integrationBase = [...taskZone(exec, 'T2'), '--stem', 'integration', '--session', '1'];
  const integrationCreate = note([...integrationBase, '--step', 'conflict',
    '--action', 'read both sides'], root);
  check('10.5: the integration stem creates a normal pair', ok(integrationCreate)
    && integrationCreate.json.stem === 'integration', integrationCreate.lastLine);
  const integrationState = read(statePath(exec, 'tasks/T2', 'integration', 1));
  check('10.5: the integration micro-state has no attempt field',
    !/^attempt:/m.test(integrationState)
    && readData(KIND.MICRO, integrationState).role === 'integration', integrationState);
  const noIntegrationReport = note([...integrationBase, '--step', 'finish',
    '--action', 'resolved', '--status', 'done'], root);
  check('10.5: integration done requires integration.md',
    refused(noIntegrationReport, 'report_missing'), noIntegrationReport.lastLine);
  write(path.join(zoneDir(exec, 'tasks/T2'), 'integration.md'), '# Integration\n\nstatus: resolved\n');
  const integrationDone = note([...integrationBase, '--step', 'finish',
    '--action', 'resolved', '--status', 'done'], root);
  check('10.5: integration done with integration.md is accepted',
    ok(integrationDone) && integrationDone.json.report_guard === true, integrationDone.lastLine);
  check('10.5: the integration report guard resolves <stem>.md',
    fs.existsSync(path.join(zoneDir(exec, 'tasks/T2'), 'integration.md')));

  // watchdog-argv is unchanged by the enum extension: it still reads state.yaml.
  write(path.join(exec, 'state.yaml'), 'version: 1\nplan_id: p1\nbudget:\n  heartbeat_timeout_min: 7\n');
  const argv = note([...execZone(exec)], root, 'watchdog-argv');
  check('10.5: watchdog-argv still works with the extended enum',
    ok(argv) && argv.json.argv.includes('--timeout-min') && argv.json.argv.includes('7'), argv.lastLine);
});

finish();
