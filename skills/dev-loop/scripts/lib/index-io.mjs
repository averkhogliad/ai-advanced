/**
 * index-io.mjs — parser/formatter of `.execution/index.md` lines.
 *
 * Extracted from dev-loop-wal.mjs (stage 1) so the registry grammar has one
 * owner: the WAL `index` command writes with it, and `dev-loop-report.mjs`
 * reads with it (stage 5 plan, section 3.3). Behaviour is unchanged.
 *
 * The registry is not YAML: one line is
 *   `<plan-id> | <status> | <branch> | <created> | <completed>`
 * Fields after the fifth are preserved verbatim in `tail` (ОВ-В3).
 */

import { ScriptError, KINDS } from './errors.mjs';

function malformed(reason, detail) {
  throw new ScriptError(KINDS.MALFORMED, reason, detail);
}

/** Split a text into raw lines carrying their original EOL. */
export function splitRawLines(text) {
  const out = [];
  if (text === '') return out;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\n') continue;
    let end = i;
    let eol = '\n';
    if (end > start && text[end - 1] === '\r') {
      end--;
      eol = '\r\n';
    }
    out.push({ text: text.slice(start, end), eol });
    start = i + 1;
  }
  if (start < text.length) out.push({ text: text.slice(start), eol: '' });
  return out;
}

/** Parse one index line; fewer than five fields is a malformed `bad_line`. */
export function parseIndexLine(line) {
  const parts = [];
  let rest = line;
  for (let i = 0; i < 4; i++) {
    const index = rest.indexOf('|');
    if (index < 0) malformed('bad_line', `index.md line must have 5 fields: ${line}`);
    parts.push(rest.slice(0, index).trim());
    rest = rest.slice(index + 1);
  }
  const next = rest.indexOf('|');
  if (next < 0) {
    parts.push(rest.trim());
    return { fields: parts, tail: '' };
  }
  const completedRaw = rest.slice(0, next);
  parts.push(completedRaw.trim());
  const trailing = completedRaw.slice(completedRaw.trimEnd().length);
  return { fields: parts, tail: trailing + rest.slice(next) };
}

/**
 * Parse the whole registry text. `lines` carries only non-empty rows;
 * `rawLines` keeps every physical line for verbatim rewrites.
 */
export function parseIndexDoc(text) {
  if (typeof text !== 'string') malformed('bad_text', 'parseIndexDoc expects a string');
  const rawLines = splitRawLines(text);
  const lines = [];
  for (const rawLine of rawLines) {
    if (rawLine.text.trim() === '') continue;
    const parsed = parseIndexLine(rawLine.text);
    lines.push({ ...parsed, raw: rawLine });
  }
  return { text, rawLines, lines };
}

/** Render a registry line, preserving the trailing fields of `tail`. */
export function formatIndexLine(fields, tail) {
  return `${fields[0]} | ${fields[1]} | ${fields[2]} | ${fields[3]} | ${fields[4]}${tail}`;
}
