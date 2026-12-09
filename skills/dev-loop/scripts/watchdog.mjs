#!/usr/bin/env node
/**
 * dev-loop watchdog (design: references/state-schema.md, section 4a;
 * variant A — passive ticker).
 *
 * Passive liveness ticker for one Dev Loop cycle. Started by the Orchestrator as a
 * long-running background process; in a healthy state prints nothing. On exit the
 * harness delivers the completion notification (with stdout) to the Orchestrator
 * session, which runs its standard liveness audit and routes per
 * references/state-machine.md (section 5.2). The watchdog is instrumentation:
 * its report is evidence, not a decision.
 *
 * Exit codes and stdout (one JSON line in every case):
 *   0 — silent stop (terminal/paused/blocked cycle, stop file, max lifetime):
 *       {"reason": "plan_completed|plan_paused|plan_blocked|plan_cancelled|
 *                   stopped|max_lifetime"}
 *   2 — liveness anomaly:
 *       {"reason": "heartbeat_stale|first_heartbeat_missing", "child": <relpath>,
 *        "detail": <facts>, "elapsed_ms": <ms silence / ms since dispatch>}
 *   3 — operating error: {"reason": "watchdog_error", "detail": "..."}
 *
 * Only node stdlib. No dependencies. Not a cycle participant: it never writes to
 * .execution/ except deleting its own stop file (references/state-schema.md, ownership).
 */

import fs from 'node:fs';
import path from 'node:path';

const EXIT_OK = 0;
const EXIT_ANOMALY = 2;
const EXIT_ERROR = 3;
const GRACE = 500; // generic mtime/timer slack, ms

function fail(detail) {
  console.log(JSON.stringify({ reason: 'watchdog_error', detail: String(detail) }));
  process.exit(EXIT_ERROR);
}

// --- arguments -----------------------------------------------------------------

const argv = process.argv.slice(2);
function needValue(i, name) {
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) fail(`missing value for ${name}`);
  return v;
}
function numArg(i, name, def) {
  if (argv[i] !== name) return def;
  const v = Number(needValue(i, name));
  if (!Number.isFinite(v) || v <= 0) fail(`bad value for ${name}`);
  return v;
}

let dir = null;
let firstSec = 300;
let timeoutMin = null; // resolved from state.yaml budget, fallback 7
let timeoutSecOverride = null; // test convenience
let pollSec = 15;
let maxLifetimeSec = 21600;
let stopFile = null;

for (let i = 0; i < argv.length; i++) {
  switch (argv[i]) {
    case '--dir': dir = needValue(i, '--dir'); i++; break;
    case '--first-sec': firstSec = numArg(i, '--first-sec', firstSec); i++; break;
    case '--timeout-min': timeoutMin = numArg(i, '--timeout-min', timeoutMin ?? 7); i++; break;
    case '--timeout-sec': timeoutSecOverride = numArg(i, '--timeout-sec', null); i++; break;
    case '--poll-sec': pollSec = numArg(i, '--poll-sec', pollSec); i++; break;
    case '--max-lifetime-sec': maxLifetimeSec = numArg(i, '--max-lifetime-sec', maxLifetimeSec); i++; break;
    case '--stop-file': stopFile = needValue(i, '--stop-file'); i++; break;
    default: fail(`unknown argument ${argv[i]}`);
  }
}
if (!dir) fail('missing --dir; ' + 'usage: node watchdog.mjs --dir <execution_dir> [--first-sec 300] [--timeout-min 7] [--timeout-sec N] [--poll-sec 15] [--max-lifetime-sec N] [--stop-file <path>]');
if (stopFile === null) stopFile = path.join(dir, 'watchdog.stop');

const POLL_MS = Math.round(pollSec * 1000);

function exitWith(reason, code, extra = {}) {
  console.log(JSON.stringify({ reason, ...extra }));
  process.exit(code);
}

// --- reading helpers -----------------------------------------------------------

/** Cycle status: the first `status:` line at column 0 of state.yaml. */
function cycleStatus(stateText) {
  const m = stateText.match(/^status:\s*([A-Z_]+)/m);
  return m ? m[1] : null;
}

/** budget.heartbeat_timeout_min of state.yaml, if present. */
function heartbeatTimeoutFromState(stateText) {
  const m = stateText.match(/^\s*heartbeat_timeout_min:\s*(\d+)\s*$/m);
  return m ? Number(m[1]) : null;
}

/** Returns [{rel, abs, mtimeMs}] for regular files under root (recursive). */
function walk(root, base = root, out = []) {
  let entries;
  try { entries = fs.readdirSync(base, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return out; throw err; }
  for (const e of entries) {
    const abs = path.join(base, e.name);
    if (e.isDirectory()) {
      if (['plan-history', 'node_modules', '.git'].includes(e.name)) continue;
      walk(root, abs, out);
    } else if (e.isFile()) {
      let st;
      try { st = fs.statSync(abs); } catch (err) { if (err.code === 'ENOENT') continue; throw err; }
      out.push({ rel: path.relative(root, abs).split(path.sep).join('/'), abs, mtimeMs: st.mtimeMs });
    }
  }
  return out;
}

/**
 * Session files of one dispatched group: `<stem>-s<seq>.state.yaml|.progress.md`,
 * e.g. stem `coder-r2`: coder-r2-s1.state.yaml; stem `planner`: planner-s1.state.yaml;
 * stem `reviewer-r1-integration`: reviewer-r1-integration-s1.state.yaml.
 */
const SESSION_FILE = /^(?:.*\/)?(.+)-s(\d+)\.(state\.yaml|progress\.md)$/;
const DISPATCH_FILE = /^dispatch(?:-[a-z-]+)?\.json$/;
// Files whose mtime never signals child activity.
const PROTECTED = new Set(['state.yaml', 'log.md', 'plan.md', 'task.md', 'index.md']);

// Stems whose authoritative report is `<stem>.md` in the same directory.
// A present report means the session finished; the watchdog must not declare
// it stale even when the session's state.yaml lags behind (the 2026-12-09
// cycle produced exactly this false positive on reviewer-r1).
const REPORT_STEM_RE = /^(coder|reviewer|qa)-r\d+$/;
function reportForStem(stem) {
  return REPORT_STEM_RE.test(stem) ? `${stem}.md` : null;
}

function anomaly(obj) {
  console.log(JSON.stringify(obj));
  process.exit(EXIT_ANOMALY);
}

// --- audit ---------------------------------------------------------------------

/**
 * Two checks, dispatched groups only (a directory counts when it holds a
 * `dispatch[-role].json` written by Orchestrator at launch; stems of finished or
 * interrupted attempts stay out of scope):
 *
 * 1. heartbeat_stale — the dispatched session's newest activity (mtime of its
 *    state/progress files) is older than the heartbeat timeout. mtime is the primary
 *    signal so that malformed heartbeats (offsets, placeholders — see the UTC
 *    protocol, agent-contracts.md) cannot produce false negatives.
 * 2. first_heartbeat_missing — the dispatch is older than firstSec and the dispatched
 *    session (seq from the dispatch record) has written no session file yet.
 *
 * dispatch(-role).json fields: { at, stem, session } — `at` ISO-8601 UTC `Z`
 * (agent-contracts.md, UTC protocol), `stem` the `<role>-rN` group (planner: `planner`),
 * `session` the seq the Orchestrator launches.
 */
function audit(files, nowMs, timeoutMs, firstMs) {
  const groups = new Map(); // "<dir>/<stem>" -> { dir, stem, files: [{seq, mtimeMs, abs, isState}] }
  for (const f of files) {
    const m = f.rel.match(SESSION_FILE);
    if (!m) continue;
    const dirName = path.posix.dirname(f.rel) === '.' ? '' : path.posix.dirname(f.rel);
    const key = `${dirName}/${m[1]}`;
    const g = groups.get(key) ?? { dir: dirName, stem: m[1], files: [] };
    g.files.push({ seq: Number(m[2]), mtimeMs: f.mtimeMs, abs: f.abs, isState: m[3] === 'state.yaml' });
    groups.set(key, g);
  }

  const byDir = new Map();
  for (const f of files) {
    const dirName = path.posix.dirname(f.rel) === '.' ? '' : path.posix.dirname(f.rel);
    if (!byDir.has(dirName)) byDir.set(dirName, []);
    byDir.get(dirName).push(f);
  }

  for (const [dirName, dirFiles] of byDir) {
    const dispatches = dirFiles.filter(f => DISPATCH_FILE.test(path.posix.basename(f.rel)));

    for (const d of dispatches) {
      let spec;
      try { spec = JSON.parse(fs.readFileSync(d.abs, 'utf8')); }
      catch (err) { if (err.code !== 'ENOENT') throw err; continue; }
      const atMs = Date.parse(spec.at);
      if (!Number.isFinite(atMs) || !spec.stem) continue; // malformed dispatch is an Orchestrator defect, not a child hang

      // A present authoritative report (`<stem>.md` for coder/reviewer/qa stems)
      // means the session finished. The Orchestrator will pick up the report on
      // its next step; the watchdog must not raise a stale heartbeat on it.
      const reportName = reportForStem(spec.stem);
      if (reportName && dirFiles.some(f => path.posix.basename(f.rel) === reportName)) continue;

      const g = groups.get(`${dirName}/${spec.stem}`);
      const seqs = g ? g.files.map(f => f.seq) : [];

      // The dispatched session's own files: the seq recorded in the dispatch decides —
      // files of an older seq belong to an already-superseded session of the same stem
      // and are never mistaken for the active one.
      const activeFiles = spec.session !== undefined
        ? (g?.files.filter(f => f.seq === spec.session) ?? [])
        : (g?.files.filter(f => f.mtimeMs > atMs + GRACE) ?? []);

      if (activeFiles.length === 0) {
        const ageMs = nowMs - atMs;
        // only when no file of the stem exists at all (or the dispatched seq is the
        // first one) is "still nothing" evidence of a missing first heartbeat; if older
        // session files exist without a matching seq, skip conservatively — the
        // Orchestrator's own between-calls audit covers that case.
        const watchable = spec.session !== undefined ? !seqs.includes(spec.session) : seqs.length === 0;
        if (watchable && ageMs > firstMs + GRACE) {
          anomaly({
            reason: 'first_heartbeat_missing',
            child: dirName.split('/').pop() || dirName || '.',
            detail: `dispatch ${Math.round(ageMs / 1000)}s ago, session ${spec.session === undefined ? 'file' : `-s${spec.session}`} of stem "${spec.stem}" wrote nothing yet (threshold ${Math.round(firstMs / 1000)}s)`,
            elapsed_ms: Math.round(ageMs),
            first_beat_s: Math.round(firstMs / 1000),
          });
        }
        continue;
      }

      let live = false;
      let lastActivity = 0;
      for (const f of activeFiles) {
        lastActivity = Math.max(lastActivity, f.mtimeMs);
        if (f.isState && !live) {
          try {
            live = /\bstatus:\s*running\b/.test(fs.readFileSync(f.abs, 'utf8'));
          } catch (err) { if (err.code !== 'ENOENT') throw err; }
        }
      }
      if (!live) continue; // session already reported (done/failed/blocked) — not watched

      const silenceMs = nowMs - lastActivity;
      if (silenceMs > timeoutMs + GRACE) {
        anomaly({
          reason: 'heartbeat_stale',
          child: dirName ? `${dirName}/${spec.stem}` : spec.stem,
          detail: `silence ${Math.round(silenceMs / 1000)}s > timeout ${Math.round(timeoutMs / 1000)}s (mtime-based, ${activeFiles.length} active file(s))`,
          elapsed_ms: Math.round(silenceMs),
          timeout_s: Math.round(timeoutMs / 1000),
        });
      }
    }
  }
}

// ----------------------------------------------------------------- main loop ---

const startMs = Date.now();

function tick() {
  let stateText;
  try {
    stateText = fs.readFileSync(path.join(dir, 'state.yaml'), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') exitWith('plan_cancelled', EXIT_OK); // plan dir removed mid-run
    fail(err);
  }

  const status = cycleStatus(stateText);
  if (status === 'COMPLETED') exitWith('plan_completed', EXIT_OK);
  if (status === 'PAUSED') exitWith('plan_paused', EXIT_OK);
  if (status === 'BLOCKED') exitWith('plan_blocked', EXIT_OK);
  if (status === 'CANCELLED') exitWith('plan_cancelled', EXIT_OK);

  // stop file (created by pause/cancel before the stop timeout)
  if (fs.existsSync(stopFile)) {
    try { fs.unlinkSync(stopFile); } catch (err) { if (err.code !== 'ENOENT') fail(err); }
    exitWith('stopped', EXIT_OK);
  }

  const timeoutMinResolved = timeoutMin ?? heartbeatTimeoutFromState(stateText) ?? 7;
  const timeoutMs = timeoutSecOverride !== null ? timeoutSecOverride * 1000 : timeoutMinResolved * 60000;
  const firstMs = firstSec * 1000;

  let files;
  try { files = walk(dir); } catch (err) { fail(err); }

  audit(files, Date.now(), timeoutMs, firstMs);

  if (Date.now() - startMs > maxLifetimeSec * 1000) exitWith('max_lifetime', EXIT_OK);
}

try {
  fs.accessSync(path.join(dir, 'state.yaml')); // fail fast on a wrong --dir
} catch (err) {
  fail(`state.yaml unreadable under --dir ${dir}: ${err.message}`);
}

setInterval(tick, POLL_MS);
tick();
