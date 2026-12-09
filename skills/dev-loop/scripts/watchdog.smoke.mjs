#!/usr/bin/env node
/**
 * Smoke test for scripts/watchdog.mjs (state-schema.md, section 4a).
 * Builds throwaway .execution-like fixtures in the OS temp dir, runs the watchdog
 * with tiny thresholds, asserts exit code + reason of the final JSON line.
 * Run: node scripts/watchdog.smoke.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const watchdog = path.join(here, 'watchdog.mjs');

const state = (status) => `version: 1
plan_id: fixture
status: ${status}
paused_from: null
plan_version: 1
planning_provider: builtin
working_branch: exec/fixture
base_branch: main
execution_dir: <fixture>
last_applied_event_id: 1
updated: 2026-11-27T00:00:00Z

budget:
  max_parallel: 3
  max_iterations_per_task: 15
  max_gate_rounds: 3
  gate_rounds_used: 0
  heartbeat_timeout_min: 7

tasks:
  - id: T1
    title: fixture
    status: RUNNING
    iteration: 1
    session: 1
    infra_retries: 0
`;

let failures = 0;
const total = { passed: 0, failed: 0 };

function run(name, planStatus, build, args, expectCode, expectReason, extraCheck) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-smoke-'));
  try {
    fs.writeFileSync(path.join(root, 'state.yaml'), state(planStatus));
    build(root);
    const res = spawnSync(process.execPath, [watchdog, '--dir', root, ...args], {
      encoding: 'utf8',
      timeout: 30000,
    });
    const lines = (res.stdout ?? '').trim().split(/\r?\n/).filter(Boolean);
    const last = lines[lines.length - 1] ?? '';
    let json = null;
    try { json = JSON.parse(last); } catch {}
    const problems = [];
    if (res.status !== expectCode) problems.push(`exit ${res.status} != ${expectCode}`);
    if (!json || json.reason !== expectReason) problems.push(`reason "${json?.reason}" != "${expectReason}" (stdout: ${last})`);
    extraCheck?.(problems, root, json);
    if (problems.length) {
      total.failed++;
      failures++;
      console.log(`FAIL ${name}: ${problems.join('; ')}`);
    } else {
      total.passed++;
      console.log(`ok   ${name}`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const dispatch = (msAgo, stem, session) => ({ at: new Date(Date.now() - msAgo).toISOString(), stem, session });
const writeDispatch = (dirPath, spec) => fs.writeFileSync(path.join(dirPath, 'dispatch.json'), JSON.stringify(spec));
const runningState = () => 'role: coder\nattempt: r1\nsession: 1\nstatus: running\ncurrent_step: working\nlast_heartbeat: ' + new Date().toISOString() + '\n';

const T = ['--poll-sec', '0.1', '--first-sec', '2'];

// 1. healthy child, nothing wrong -> stays silent until max lifetime
run('healthy/keeps silent until max lifetime', 'RUNNING',
  (root) => {
    const t = path.join(root, 'tasks', 'T1');
    fs.mkdirSync(t, { recursive: true });
    writeDispatch(t, dispatch(500, 'coder-r1', 1));
    fs.writeFileSync(path.join(t, 'coder-r1-s1.state.yaml'), runningState());
  },
  [...T, '--timeout-sec', '1', '--max-lifetime-sec', '1.2'],
  0, 'max_lifetime');

// 2. stale heartbeat (old mtime, status running) -> exit 2
run('stale heartbeat -> exit 2', 'RUNNING',
  (root) => {
    const t = path.join(root, 'tasks', 'T1');
    fs.mkdirSync(t, { recursive: true });
    writeDispatch(t, dispatch(30000, 'coder-r1', 1));
    const f = path.join(t, 'coder-r1-s1.state.yaml');
    fs.writeFileSync(f, runningState());
    const o = Date.now() - 30000;
    fs.utimesSync(f, new Date(o), new Date(o));
  },
  [...T, '--timeout-sec', '5', '--max-lifetime-sec', '30'],
  2, 'heartbeat_stale');

// 3. first heartbeat missing (dispatch old, no session files) -> exit 2
run('first heartbeat missing -> exit 2', 'RUNNING',
  (root) => {
    const t = path.join(root, 'tasks', 'T1');
    fs.mkdirSync(t, { recursive: true });
    writeDispatch(t, dispatch(5000, 'coder-r1', 1));
  },
  [...T, '--timeout-sec', '300', '--max-lifetime-sec', '30'],
  2, 'first_heartbeat_missing');

// 4. superseded old session is not watched (no dispatch) -> silent until max lifetime
run('superseded old session is not watched', 'RUNNING',
  (root) => {
    const t = path.join(root, 'tasks', 'T1');
    fs.mkdirSync(t, { recursive: true });
    const f = path.join(t, 'coder-r1-s1.state.yaml'); // interrupted session, stale running status
    fs.writeFileSync(f, runningState());
    const o = Date.now() - 60000;
    fs.utimesSync(f, new Date(o), new Date(o));
  },
  [...T, '--timeout-sec', '1', '--max-lifetime-sec', '1.2'],
  0, 'max_lifetime');

// 5. old seq of same stem does not mask a missing first heartbeat of the new seq
run('dispatch seq 2 with only old seq-1 files -> exit 2', 'RUNNING',
  (root) => {
    const t = path.join(root, 'tasks', 'T1');
    fs.mkdirSync(t, { recursive: true });
    const f = path.join(t, 'coder-r1-s1.state.yaml'); // superseded session of the same stem
    fs.writeFileSync(f, runningState());
    const o = Date.now() - 60000;
    fs.utimesSync(f, new Date(o), new Date(o));
    writeDispatch(t, dispatch(5000, 'coder-r1', 2)); // s2 dispatched, nothing written yet
  },
  [...T, '--timeout-sec', '300', '--max-lifetime-sec', '30'],
  2, 'first_heartbeat_missing');

// 6. stop file -> exit 0, file removed by the watchdog
run('stop file -> exit 0 stopped, removed', 'RUNNING',
  (root) => {
    const t = path.join(root, 'tasks', 'T1');
    fs.mkdirSync(t, { recursive: true });
    writeDispatch(t, dispatch(500, 'coder-r1', 1));
    fs.writeFileSync(path.join(t, 'coder-r1-s1.state.yaml'), runningState());
    fs.writeFileSync(path.join(root, 'watchdog.stop'), '');
  },
  [...T, '--timeout-sec', '1', '--max-lifetime-sec', '30'],
  0, 'stopped',
  (problems, root) => {
    if (fs.existsSync(path.join(root, 'watchdog.stop'))) problems.push('stop file was not removed');
  });

// 7. paused cycle -> exit 0 without touching children
run('paused cycle -> exit 0', 'PAUSED', () => {},
  [...T, '--timeout-sec', '1', '--max-lifetime-sec', '30'],
  0, 'plan_paused');

// 8. completed cycle -> exit 0
run('completed cycle -> exit 0', 'COMPLETED', () => {},
  [...T, '--timeout-sec', '1', '--max-lifetime-sec', '30'],
  0, 'plan_completed');

// 9. unreadable dir -> exit 3
run('bad dir -> exit 3', 'RUNNING',
  (root) => { fs.unlinkSync(path.join(root, 'state.yaml')); },
  [...T],
  3, 'watchdog_error');

// 10. report file present + stale state file -> silent (the 2026-12-09
//     cycle false-fired heartbeat_stale on reviewer-r1 with verdict: pass)
run('report present overrides stale state -> silent', 'RUNNING',
  (root) => {
    const t = path.join(root, 'tasks', 'T1');
    fs.mkdirSync(t, { recursive: true });
    writeDispatch(t, dispatch(30000, 'reviewer-r1', 1));
    const f = path.join(t, 'reviewer-r1-s1.state.yaml');
    fs.writeFileSync(f, runningState());
    const o = Date.now() - 30000;
    fs.utimesSync(f, new Date(o), new Date(o));
    // the authoritative report is on file — the session is done regardless of
    // the stale session state.yaml the Orchestrator has not updated yet
    fs.writeFileSync(path.join(t, 'reviewer-r1.md'), '## Report\nverdict: pass\n');
  },
  [...T, '--timeout-sec', '5', '--max-lifetime-sec', '1.2'],
  0, 'max_lifetime');

console.log(`\n${total.passed} passed, ${total.failed} failed`);
process.exit(failures ? 1 : 0);
