/**
 * smoke-runner.mjs — shared smoke-test runner for the Dev Loop scripts.
 *
 * Self-test: the `runner:` checks in `lib/journal.smoke.mjs`. It folds the common
 * patterns of dev-loop-fs.smoke.mjs and watchdog.smoke.mjs into one module.
 * Imported by every smoke suite except `dev-loop-fs.smoke.mjs` and
 * `watchdog.smoke.mjs`.
 *
 * Exports:
 *   check(name, cond, detail) — count and report one assertion;
 *   refusal(fn)               — run fn and return the thrown error, or null;
 *   tmpFixture(prefix, fn)    — mkdtemp in the OS temp dir; fn(dir) runs in a
 *                               try/finally that best-effort removes the dir;
 *                               without fn the directory path is returned;
 *   cli(args, entry, opts)    — spawn a node CLI entry and parse its last
 *                               non-empty stdout line as JSON;
 *   total, failures           — accumulated counters and failed names;
 *   finish()                  — print `N passed / M failed`, exit 0/1.
 *
 * process.exit is only reached from finish(), i.e. from a smoke entry point.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const total = { passed: 0, failed: 0 };
export const failures = [];

export function check(name, cond, detail = '') {
  const label = String(name);
  if (cond) {
    total.passed++;
    console.log(`ok   ${label}`);
    return true;
  }
  total.failed++;
  failures.push(label);
  console.log(`FAIL ${label}${detail ? `: ${detail}` : ''}`);
  return false;
}

export function refusal(fn) {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
}

/**
 * Create a throwaway directory under the OS temp dir. With a callback the
 * directory is best-effort removed in a finally block; without one the caller
 * owns the returned path.
 */
export function tmpFixture(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'dev-loop-smoke-'));
  if (typeof fn !== 'function') return dir;
  try {
    return fn(dir);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* best effort */ }
  }
}

/**
 * Run a node CLI entry: `node <entry> ...args`. The last non-empty stdout line
 * is parsed as JSON (the one-JSON-line convention of the scripts).
 */
export function cli(args, entry, opts = {}) {
  const res = spawnSync(process.execPath, [entry, ...args], {
    cwd: opts.cwd || process.cwd(),
    encoding: 'utf8',
    timeout: opts.timeout || 30000,
    env: opts.env || process.env,
  });
  const stdout = res.stdout ?? '';
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  const lastLine = lines.length ? lines[lines.length - 1] : '';
  let json = null;
  try {
    json = JSON.parse(lastLine);
  } catch { /* reported through json === null */ }
  return {
    code: res.status,
    signal: res.signal,
    error: res.error ? String(res.error.message || res.error) : null,
    stdout,
    stderr: res.stderr ?? '',
    lastLine,
    json,
  };
}

export function finish() {
  console.log(`\n${total.passed} passed / ${total.failed} failed`);
  process.exit(total.failed === 0 ? 0 : 1);
}
