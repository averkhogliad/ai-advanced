#!/usr/bin/env node
/**
 * utc-now.mjs — canonical UTC stamp for the Dev Loop UTC protocol
 * (references/state-schema.md, section 4, Timestamp protocol;
 * agent-contracts.md, section 11, rule 6).
 *
 * Prints exactly one line to stdout: the current UTC moment in
 * `YYYY-MM-DDTHH:mm:ssZ`. The agent passes the line unchanged into
 * `last_heartbeat`, progress/state entries and log.md WAL events.
 *
 * The stamp is derived from the epoch (Date.now()) only: the local clock
 * offset never enters the computation, so the known local-clock defect
 * (a UTC+3 wall time written with a literal `Z`, see
 * .execution/reports/future-dated-heartbeats-2026-11-30.md in running
 * projects) cannot reproduce. This is a command for agents, so the script
 * takes no arguments: unknown arguments are rejected, there is no "other
 * mode" to fall into.
 *
 * Node stdlib only. No dependencies. Exit codes:
 *   0 — success: stdout carries exactly one stamp line;
 *   3 — operating error: the reason on stderr, stdout stays empty
 *       (nothing is available for pasting).
 */

const EXIT_ERROR = 3;
const STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function fail(detail) {
  console.error(`utc-now: ${detail}`);
  process.exit(EXIT_ERROR);
}

// Any argument is a misuse: the canonical command has no options.
const extra = process.argv.slice(2);
if (extra.length > 0) {
  fail(`unknown argument ${extra.join(' ')}; usage: node utc-now.mjs`);
}

/** Two-digit form of a non-negative integer below 100. */
function pad(n) {
  return String(n).padStart(2, '0');
}

/** epoch ms -> `YYYY-MM-DDTHH:mm:ssZ`, or null when the parts are not valid. */
function stamp(ms) {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const s = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`;
  return STAMP_RE.test(s) ? s : null;
}

const s = stamp(Date.now());
if (s === null) fail('current time did not produce a valid stamp');
console.log(s);
