#!/usr/bin/env node
/**
 * dev-loop batch stall guard (contract: docs/plans/dev-loop-scripts-stage-7.md,
 * section 12.1 C; canonical behavior: references/batch-schema.md section 4,
 * references/agent-contracts.md section 12).
 *
 * Tracked background process started by the Orchestrator right after
 * `batch-apply --op start`. In a healthy state it prints nothing. A stall is:
 * batch RUNNING, a non-empty PENDING remainder, the last item event in
 * loop-log.md is ITEM_COMPLETED or ITEM_SATISFIED (no ITEM_STARTED after it),
 * silence longer than `batch.stall_timeout_min`, and no fresh item-cycle
 * session state.
 *
 * Exit codes and stdout (one JSON line on exit):
 *   0 — silent stop: {"reason":"batch_paused|batch_terminal|stopped|max_lifetime"}
 *   2 — stall anomaly: {"reason":"batch_stall","batch":...,"item":...,"idle_ms":...}
 *   3 — operating error: {"reason":"stall_error","detail":"..."}
 *
 * The stop file (`<dir>/stall.stop`, created by `dev-loop-note.mjs stop-file
 * --file stall.stop`) is the only file this process deletes. The guard is never
 * a precondition of the batch: a failed start degrades to the reactive protocol.
 *
 * Node stdlib only.
 */

import fs from 'node:fs';
import path from 'node:path';

import { KIND, readData } from './lib/state-io.mjs';
import { parseLoopLine } from './lib/journal.mjs';
import { readConfig } from './lib/batch-io.mjs';

const EXIT_OK = 0;
const EXIT_STALL = 2;
const EXIT_ERROR = 3;
const GRACE_MS = 500;

function fail(detail) {
  process.stdout.write(JSON.stringify({ reason: 'stall_error', detail: String(detail) }) + '\n');
  process.exit(EXIT_ERROR);
}

function exitWith(reason, code, extra = {}) {
  process.stdout.write(JSON.stringify({ reason, ...extra }) + '\n');
  process.exit(code);
}

// --- arguments -----------------------------------------------------------------

const argv = process.argv.slice(2);

function needValue(index, name) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) fail(`missing value for ${name}`);
  return value;
}

function positiveNumber(index, name, fallback) {
  if (argv[index] !== name) return fallback;
  const value = Number(needValue(index, name));
  if (!Number.isFinite(value) || value <= 0) fail(`bad value for ${name}`);
  return value;
}

let dir = null;
let timeoutMin = null;
let pollSec = 60;
let maxLifetimeSec = 21600;
let stopFile = null;

for (let i = 0; i < argv.length; i++) {
  switch (argv[i]) {
    case '--dir': dir = needValue(i, '--dir'); i++; break;
    case '--timeout-min': timeoutMin = positiveNumber(i, '--timeout-min', null); i++; break;
    case '--poll-sec': pollSec = positiveNumber(i, '--poll-sec', pollSec); i++; break;
    case '--max-lifetime-sec': maxLifetimeSec = positiveNumber(i, '--max-lifetime-sec', maxLifetimeSec); i++; break;
    case '--stop-file': stopFile = needValue(i, '--stop-file'); i++; break;
    default: fail(`unknown argument ${argv[i]}`);
  }
}
if (dir === null) {
  fail('missing --dir; usage: node dev-loop-stall.mjs --dir <execution_dir> '
    + '[--timeout-min <n>] [--poll-sec 60] [--max-lifetime-sec 21600] [--stop-file <path>]');
}
dir = path.resolve(dir);
try {
  if (!fs.statSync(dir).isDirectory()) fail(`--dir is not a directory: ${dir}`);
} catch (err) {
  fail(`--dir is unreadable: ${err.message}`);
}
if (stopFile === null) stopFile = path.join(dir, 'stall.stop');

const POLL_MS = Math.round(pollSec * 1000);

function resolvedTimeoutMin() {
  if (timeoutMin !== null) return timeoutMin;
  try {
    const repo = path.dirname(dir);
    return readConfig(repo).stall_timeout_min;
  } catch (err) {
    fail(`config is unreadable: ${err.message}`);
  }
}

// --- readings ------------------------------------------------------------------

function readBatch() {
  const file = path.join(dir, 'batch.yaml');
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    fail(`batch.yaml is unreadable: ${err.message}`);
  }
}

function readLoopEntries() {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, 'loop-log.md'), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    fail(`loop-log.md is unreadable: ${err.message}`);
  }
  const entries = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.trim() === '') continue;
    try {
      entries.push(parseLoopLine(line));
    } catch { /* a damaged journal line is not stall evidence */ }
  }
  return entries;
}

function walkStateFiles(root) {
  const out = [];
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile() && /-s\d+\.state\.yaml$/.test(entry.name)) out.push(abs);
    }
  };
  walk(root);
  return out;
}

function hasFreshSession(batch) {
  const now = Date.now();
  const timeoutMs = resolvedTimeoutMin() * 60000;
  for (const item of batch.items) {
    if (item.status !== 'RUNNING' || typeof item.plan_id !== 'string') continue;
    const planDir = path.join(dir, item.plan_id);
    for (const file of walkStateFiles(planDir)) {
      try {
        if (fs.statSync(file).mtimeMs > now - timeoutMs) return true;
      } catch { /* a vanished file is not fresh evidence */ }
    }
  }
  return false;
}

function nextPending(batch) {
  const byId = new Map(batch.items.map((item) => [item.id, item]));
  return batch.items.find((item) => item.status === 'PENDING'
    && (item.requires ?? []).every((id) => byId.get(id)
      && (byId.get(id).status === 'DONE' || byId.get(id).status === 'SATISFIED')))
    ?? batch.items.find((item) => item.status === 'PENDING')
    ?? null;
}

// ----------------------------------------------------------------- main loop ---

const startMs = Date.now();

function tick() {
  // The stop file is consumed on every path: a stale stall.stop must never make
  // the next guard exit immediately.
  if (fs.existsSync(stopFile)) {
    try {
      fs.unlinkSync(stopFile);
    } catch (err) {
      if (err.code !== 'ENOENT') fail(`stall.stop is not removable: ${err.message}`);
    }
    exitWith('stopped', EXIT_OK);
  }

  const text = readBatch();
  if (text === null) exitWith('batch_terminal', EXIT_OK);

  let batch;
  try {
    batch = readData(KIND.BATCH, text);
  } catch (err) {
    fail(`batch.yaml does not parse: ${err.message}`);
  }
  if (batch.status === 'PAUSED') exitWith('batch_paused', EXIT_OK);
  if (batch.status !== 'RUNNING') exitWith('batch_terminal', EXIT_OK);

  const timeoutMs = resolvedTimeoutMin() * 60000;
  const pending = batch.items.filter((item) => item.status === 'PENDING');
  if (pending.length > 0) {
    const entries = readLoopEntries().filter((entry) => entry.plan_id === batch.batch_id);
    let last = null;
    for (const entry of entries) {
      if (entry.event === 'ITEM_STARTED' || entry.event === 'ITEM_COMPLETED'
        || entry.event === 'ITEM_SATISFIED' || entry.event === 'ITEM_BLOCKED') {
        last = entry;
      }
    }
    if (last && (last.event === 'ITEM_COMPLETED' || last.event === 'ITEM_SATISFIED')) {
      const stamp = Date.parse(last.ts);
      if (!Number.isFinite(stamp)) fail(`the last ITEM_COMPLETED stamp is unreadable: ${last.ts}`);
      const idleMs = Date.now() - stamp;
      if (idleMs > timeoutMs + GRACE_MS && !hasFreshSession(batch)) {
        const next = nextPending(batch);
        if (next) {
          exitWith('batch_stall', EXIT_STALL, {
            batch: batch.batch_id,
            item: next.id,
            idle_ms: Math.round(idleMs),
          });
        }
      }
    }
  }

  if (Date.now() - startMs > maxLifetimeSec * 1000) exitWith('max_lifetime', EXIT_OK);
}

setInterval(tick, POLL_MS);
tick();
