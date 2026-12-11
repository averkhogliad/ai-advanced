/**
 * state-io.mjs — tolerant parser/writer for the Dev Loop YAML subset.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-0.md, sections 3.2, 4 and 5.
 * Schemas read here: references/state-schema.md section 3, references/batch-schema.md
 * section 3, references/agent-contracts.md section 11 (micro-state).
 *
 * Design: every physical line is kept verbatim in `doc.lines`; serialization of an
 * untouched document is byte-for-byte. Edits replace/add/remove only the lines they
 * target, then the result is parsed again, so every returned Doc is self-consistent.
 * Node stdlib only; lib output is a return value, never stdout.
 */

import { ScriptError, KINDS } from './errors.mjs';
import { parseDocument, requireVersion } from './yaml-subset.mjs';

export const KIND = Object.freeze({
  STATE: 'state',
  BATCH: 'batch',
  MICRO: 'micro',
  BACKLOG: 'backlog',
  CONFIG: 'config',
});

const KIND_SET = new Set(Object.values(KIND));

function malformed(reason, detail) {
  throw new ScriptError(KINDS.MALFORMED, reason, detail);
}

function refused(reason, detail) {
  throw new ScriptError(KINDS.REFUSED, reason, detail);
}

/** Full git object hash: 40 lowercase hex characters (stage-6 section 13.2). */
export const FULL_GIT_HASH_RE = /^[0-9a-f]{40}$/;

export function isFullGitHash(value) {
  return typeof value === 'string' && FULL_GIT_HASH_RE.test(value);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// --- descriptors ---------------------------------------------------------------

const scalar = (key, def = null) => ({ key, type: 'scalar', default: def });
const list = (key) => ({ key, type: 'list', default: [] });
const map = (key, fields) => ({ key, type: 'map', fields });
const items = (key, itemFields) => ({ key, type: 'items', itemFields });

const TASK_ITEM_DESC = [
  scalar('id'), scalar('title'), scalar('status'), scalar('iteration'), scalar('session'),
  scalar('infra_retries'), scalar('branch'), scalar('worktree'), list('depends_on'),
  list('areas'), list('resets'), scalar('agent'),
];

const BLOCKER_ITEM_DESC = [
  scalar('id'), scalar('task'), scalar('category'), scalar('description'),
  scalar('reported_by'), scalar('event_id'), scalar('since'),
];

const BATCH_ITEM_DESC = [
  scalar('id'), scalar('title'), scalar('statement'), scalar('status'),
  list('requires'), scalar('plan_id'), scalar('result'),
];

const STATE_DESC = [
  scalar('version', 1),
  scalar('plan_id'),
  scalar('status'),
  scalar('paused_from'),
  scalar('blocked_from'),
  scalar('plan_version'),
  scalar('planning_provider'),
  scalar('planning_ref'),
  scalar('plan_base'),
  list('precondition_cycles'),
  map('integration', [scalar('strategy'), scalar('remote')]),
  map('git_templates', [
    scalar('task_branch'), scalar('integration_subject'), scalar('finalization_subject'),
  ]),
  scalar('working_branch'),
  scalar('base_branch'),
  scalar('worktrees_root'),
  scalar('execution_dir'),
  scalar('last_applied_event_id'),
  scalar('updated'),
  map('budget', [
    scalar('max_parallel'), scalar('max_iterations_per_task'), scalar('max_gate_rounds'),
    scalar('gate_rounds_used'), scalar('heartbeat_timeout_min'), scalar('max_infra_retries', 2),
  ]),
  items('tasks', TASK_ITEM_DESC),
  items('blockers', BLOCKER_ITEM_DESC),
];

const BATCH_DESC = [
  scalar('version', 1),
  scalar('batch_id'),
  scalar('status'),
  scalar('paused_from'),
  scalar('source'),
  scalar('integration_strategy'),
  scalar('on_item_failure'),
  scalar('updated'),
  items('items', BATCH_ITEM_DESC),
];

const MICRO_DESC = [
  scalar('role'), scalar('attempt'), scalar('session'), scalar('status'),
  scalar('current_step'), scalar('last_heartbeat'), scalar('iteration'),
  scalar('branch'), scalar('worktree'),
];

/**
 * Builtin backlog (batch-schema.md section 1). The file is a root-level list;
 * parseDoc normalises it into the virtual `entry` list so edits address
 * `entry[id=<item>].status|plan_id` (stage-7 plan, section 3). `status` is
 * optional: a queue file uses the same entry shape without backlog semantics.
 */
const BACKLOG_ITEM_DESC = [
  scalar('id'), scalar('title'), scalar('statement'), scalar('status'),
  list('requires'), scalar('plan_id'),
];

const BACKLOG_DESC = [items('entry', BACKLOG_ITEM_DESC)];

/**
 * Project config (state-schema.md section 3a, stage-7 plan section 6). Only the
 * keys the batch layer consumes are typed: deeper `git`/`providers` blocks are
 * skipped by the YAML subset scanner and remain documentation-only here.
 */
const CONFIG_DESC = [
  map('planning', [scalar('provider')]),
  map('integration', [scalar('strategy'), scalar('remote')]),
  map('batch', [scalar('on_item_failure'), scalar('stall_timeout_min')]),
  scalar('poll_interval_sec'),
  scalar('max_poll_lifetime_min'),
];

/**
 * Micro-state status enumeration (agent-contracts.md, section 11). `stopped` is
 * the final stop signal (pause/cancel), terminal like done/failed/blocked but
 * without the report requirement (stage-3 plan, section 10.1).
 */
export const MICRO_STATUSES = Object.freeze([
  'running', 'done', 'failed', 'blocked', 'stopped',
]);
const MICRO_STATUS_SET = new Set(MICRO_STATUSES);

const DESCRIPTORS = {
  [KIND.STATE]: STATE_DESC,
  [KIND.BATCH]: BATCH_DESC,
  [KIND.MICRO]: MICRO_DESC,
  [KIND.BACKLOG]: BACKLOG_DESC,
  [KIND.CONFIG]: CONFIG_DESC,
};

const KNOWN_TOP = {
  [KIND.STATE]: new Set(STATE_DESC.map((d) => d.key)),
  [KIND.BATCH]: new Set(BATCH_DESC.map((d) => d.key)),
  [KIND.MICRO]: new Set(MICRO_DESC.map((d) => d.key)),
  [KIND.BACKLOG]: new Set(BACKLOG_DESC.map((d) => d.key)),
  [KIND.CONFIG]: new Set(CONFIG_DESC.map((d) => d.key)),
};

// --- parser boundary ----------------------------------------------------------
// Raw-line scanning lives in yaml-subset.mjs; descriptors, typed reads and edits
// stay here (state-io.mjs) so the public contract is unchanged.

/**
 * Backlog is a root-level list; the scanner expects a map root. The virtual
 * `entry:` header plus a two-space indent is reversible byte-for-byte in
 * serializeDoc, so untouched backlog lines stay verbatim.
 */
function wrapBacklog(text) {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const body = source.split('\n').map((line) => (line === '' ? line : `  ${line}`)).join('\n');
  return `entry:\n${body}`;
}

function unwrapBacklog(doc) {
  let out = '';
  for (let i = 0; i < doc.lines.length; i++) {
    if (i === 0) continue;
    const line = doc.lines[i];
    const text = line.text.startsWith('  ') ? line.text.slice(2) : line.text;
    out += text + line.eol;
  }
  return out;
}

/**
 * Parse a text into a verbatim document model. An empty document is accepted as
 * the seed for `editDoc(..., { canonical: true })`; readData still requires a
 * version for state/batch documents.
 */
export function parseDoc(text, kind) {
  if (typeof text !== 'string') malformed('bad_text', 'parseDoc expects a string');
  if (!KIND_SET.has(kind)) malformed('unknown_kind', `unknown document kind: ${String(kind)}`);
  const bom = kind === KIND.BACKLOG && text.startsWith('\uFEFF');
  const source = kind === KIND.BACKLOG ? wrapBacklog(text) : text;
  const doc = parseDocument(source, kind, KNOWN_TOP[kind]);
  if (bom) doc.bom = true;
  return doc;
}

export function serializeDoc(doc) {
  assertDoc(doc);
  if (doc.kind === KIND.BACKLOG) {
    return `${doc.bom ? '\uFEFF' : ''}${unwrapBacklog(doc)}`;
  }
  let out = '';
  for (const line of doc.lines) out += line.text + line.eol;
  return out;
}

function assertDoc(doc) {
  if (!isPlainObject(doc) || !KIND_SET.has(doc.kind) || !Array.isArray(doc.lines) || !isPlainObject(doc.root)) {
    malformed('bad_doc', 'expected a document returned by parseDoc');
  }
  for (const line of doc.lines) {
    if (!isPlainObject(line) || typeof line.text !== 'string'
      || (line.eol !== '' && line.eol !== '\n' && line.eol !== '\r\n')) {
      malformed('bad_doc', 'a RawLine must carry text and a valid EOL');
    }
  }
}

// --- typed reads ---------------------------------------------------------------

function scalarOf(field, key) {
  if (!field) return null;
  if (field.value.type !== 'scalar') malformed('bad_shape', `"${key}" must be a scalar`);
  return field.value.value;
}

function listScalarsOf(field, key) {
  if (!field) return [];
  const value = field.value;
  if (value.type === 'scalar') {
    if (value.value === null) return [];
    malformed('bad_shape', `"${key}" must be a list`);
  }
  if (value.type !== 'seq') malformed('bad_shape', `"${key}" must be a list`);
  if (value.inline) return value.values.map((v) => v.value);
  malformed('bad_shape', `"${key}" must be an inline list of scalars`);
}

function mapOf(field, key, keys) {
  const out = {};
  if (!field) {
    for (const k of keys) out[k] = null;
    return out;
  }
  if (field.value.type === 'scalar' && field.value.value === null) {
    for (const k of keys) out[k] = null;
    return out;
  }
  if (field.value.type !== 'map') malformed('bad_shape', `"${key}" must be a map`);
  for (const k of keys) out[k] = scalarOf(field.value.entries.get(k), `${key}.${k}`);
  return out;
}

function itemData(item, key, itemDesc) {
  const out = {};
  for (const d of itemDesc) {
    const field = item.entries.get(d.key);
    if (d.type === 'scalar') out[d.key] = scalarOf(field, `${key}.${d.key}`);
    else if (d.type === 'list') out[d.key] = listScalarsOf(field, `${key}.${d.key}`);
    else malformed('bad_shape', `"${key}.${d.key}" has an unsupported item field type`);
  }
  return out;
}

function itemsOf(field, key, itemDesc) {
  if (!field) return [];
  const value = field.value;
  if (value.type === 'scalar' && value.value === null) return [];
  if (value.type !== 'seq') malformed('bad_shape', `"${key}" must be a list`);
  if (value.inline) {
    if (value.values.length === 0) return [];
    malformed('bad_shape', `"${key}" must be a block list of maps`);
  }
  return value.items.map((item) => itemData(item, key, itemDesc));
}

function readState(doc) {
  const get = (key) => doc.root.entries.get(key);
  return {
    version: scalarOf(get('version'), 'version'),
    plan_id: scalarOf(get('plan_id'), 'plan_id'),
    status: scalarOf(get('status'), 'status'),
    paused_from: scalarOf(get('paused_from'), 'paused_from'),
    blocked_from: scalarOf(get('blocked_from'), 'blocked_from'),
    plan_version: scalarOf(get('plan_version'), 'plan_version'),
    planning_provider: scalarOf(get('planning_provider'), 'planning_provider'),
    planning_ref: scalarOf(get('planning_ref'), 'planning_ref'),
    plan_base: scalarOf(get('plan_base'), 'plan_base'),
    precondition_cycles: listScalarsOf(get('precondition_cycles'), 'precondition_cycles'),
    integration: mapOf(get('integration'), 'integration', ['strategy', 'remote']),
    git_templates: mapOf(get('git_templates'), 'git_templates',
      ['task_branch', 'integration_subject', 'finalization_subject']),
    working_branch: scalarOf(get('working_branch'), 'working_branch'),
    base_branch: scalarOf(get('base_branch'), 'base_branch'),
    worktrees_root: scalarOf(get('worktrees_root'), 'worktrees_root'),
    execution_dir: scalarOf(get('execution_dir'), 'execution_dir'),
    last_applied_event_id: scalarOf(get('last_applied_event_id'), 'last_applied_event_id'),
    updated: scalarOf(get('updated'), 'updated'),
    budget: stateBudget(doc),
    tasks: itemsOf(get('tasks'), 'tasks', TASK_ITEM_DESC),
    blockers: itemsOf(get('blockers'), 'blockers', BLOCKER_ITEM_DESC),
  };
}

/**
 * Budget map with the stage-2 additive default: `max_infra_retries` is 2 when
 * the key is absent from an older cycle file, but an explicit null stays null
 * (the caller applies the same default for the runtime guard).
 */
function stateBudget(doc) {
  const field = doc.root.entries.get('budget');
  const budget = mapOf(field, 'budget', [
    'max_parallel', 'max_iterations_per_task', 'max_gate_rounds',
    'gate_rounds_used', 'heartbeat_timeout_min', 'max_infra_retries',
  ]);
  if (budget.max_infra_retries === null) {
    const mapNode = field && field.value.type === 'map' ? field.value : null;
    if (!mapNode || !mapNode.entries.has('max_infra_retries')) budget.max_infra_retries = 2;
  }
  return budget;
}

function readBatch(doc) {
  const get = (key) => doc.root.entries.get(key);
  return {
    version: scalarOf(get('version'), 'version'),
    batch_id: scalarOf(get('batch_id'), 'batch_id'),
    status: scalarOf(get('status'), 'status'),
    paused_from: scalarOf(get('paused_from'), 'paused_from'),
    source: scalarOf(get('source'), 'source'),
    integration_strategy: scalarOf(get('integration_strategy'), 'integration_strategy'),
    on_item_failure: scalarOf(get('on_item_failure'), 'on_item_failure'),
    updated: scalarOf(get('updated'), 'updated'),
    items: itemsOf(get('items'), 'items', BATCH_ITEM_DESC),
  };
}

function microStatusOf(field, key) {
  const value = scalarOf(field, key);
  if (value === null) return null;
  if (typeof value !== 'string' || !MICRO_STATUS_SET.has(value)) {
    malformed('bad_status', `"${key}" must be one of ${MICRO_STATUSES.join(' | ')}`);
  }
  return value;
}

function readMicro(doc) {
  const get = (key) => doc.root.entries.get(key);
  return {
    role: scalarOf(get('role'), 'role'),
    attempt: scalarOf(get('attempt'), 'attempt'),
    session: scalarOf(get('session'), 'session'),
    status: microStatusOf(get('status'), 'status'),
    current_step: scalarOf(get('current_step'), 'current_step'),
    last_heartbeat: scalarOf(get('last_heartbeat'), 'last_heartbeat'),
    iteration: scalarOf(get('iteration'), 'iteration'),
    branch: scalarOf(get('branch'), 'branch'),
    worktree: scalarOf(get('worktree'), 'worktree'),
  };
}

function readBacklog(doc) {
  return { entries: itemsOf(doc.root.entries.get('entry'), 'entry', BACKLOG_ITEM_DESC) };
}

function readConfig(doc) {
  const get = (key) => doc.root.entries.get(key);
  return {
    planning: mapOf(get('planning'), 'planning', ['provider']),
    integration: mapOf(get('integration'), 'integration', ['strategy', 'remote']),
    batch: mapOf(get('batch'), 'batch', ['on_item_failure', 'stall_timeout_min']),
    poll_interval_sec: scalarOf(get('poll_interval_sec'), 'poll_interval_sec'),
    max_poll_lifetime_min: scalarOf(get('max_poll_lifetime_min'), 'max_poll_lifetime_min'),
  };
}

export function readData(kind, text) {
  if (typeof text !== 'string') malformed('bad_text', 'readData expects a text');
  if (!KIND_SET.has(kind)) malformed('unknown_kind', `unknown document kind: ${String(kind)}`);
  const doc = parseDoc(text, kind);
  requireVersion(doc);
  if (kind === KIND.STATE) return readState(doc);
  if (kind === KIND.BATCH) return readBatch(doc);
  if (kind === KIND.BACKLOG) return readBacklog(doc);
  if (kind === KIND.CONFIG) return readConfig(doc);
  return readMicro(doc);
}

// --- paths ---------------------------------------------------------------------

function parsePath(expr) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth < 0) malformed('bad_path', `unbalanced brackets in path: ${expr}`);
    } else if (ch === '.' && depth === 0) {
      parts.push(parsePathPart(expr.slice(start, i), expr));
      start = i + 1;
    }
  }
  if (depth !== 0) malformed('bad_path', `unbalanced brackets in path: ${expr}`);
  parts.push(parsePathPart(expr.slice(start), expr));
  return parts;
}

function parsePathPart(text, expr) {
  const m = /^([A-Za-z0-9_][A-Za-z0-9_-]*)(?:\[([^\]]+)\])?$/.exec(text);
  if (!m) malformed('bad_path', `invalid path segment "${text}" in ${expr}`);
  return {
    name: m[1],
    sel: m[2] === undefined ? null : parseSelector(m[2], expr),
  };
}

function parseSelector(text, expr) {
  if (/^(0|[1-9]\d*)$/.test(text)) return { type: 'index', index: Number(text), raw: text };
  if (text.startsWith('id=') && text.length > 3) return { type: 'id', id: text.slice(3), raw: text };
  malformed('bad_path', `unsupported selector [${text}] in ${expr}`);
}

function resolvePath(doc, parts, forEdit) {
  const fail = (detail) => {
    if (forEdit) refused('no_target', detail);
    return null;
  };
  let node = doc.root;
  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi];
    if (!node || (node.type !== 'map' && node.type !== 'item')) {
      return fail(`path segment "${part.name}" has no map parent`);
    }
    const field = node.entries.get(part.name);
    if (!field) return fail(`path segment "${part.name}" was not found`);
    if (part.sel) {
      if (field.value.type !== 'seq') return fail(`path segment "${part.name}" is not a list`);
      const seq = field.value;
      if (seq.inline) {
        let index = -1;
        if (part.sel.type === 'index') index = part.sel.index;
        else index = seq.values.findIndex((v) => String(v.value) === part.sel.id);
        if (index < 0 || index >= seq.values.length) {
          return fail(`list element [${part.sel.raw}] was not found`);
        }
        if (pi !== parts.length - 1) return fail('a scalar list element has no child fields');
        return { type: 'inline-item', field, seq, index, value: seq.values[index] };
      }
      let item;
      if (part.sel.type === 'index') item = seq.items[part.sel.index];
      else item = seq.items.find((it) => String(scalarOf(it.entries.get('id'), 'id')) === part.sel.id);
      if (!item) return fail(`list element [${part.sel.raw}] was not found`);
      if (pi === parts.length - 1) return { type: 'item', field, seq, item };
      node = item;
      continue;
    }
    if (pi === parts.length - 1) return { type: 'field', field };
    if (field.value.type === 'map') { node = field.value; continue; }
    return fail(`path segment "${part.name}" is not a map`);
  }
  return fail('empty path');
}

function nodeValue(node) {
  if (!node) return null;
  if (node.type === 'scalar') return node.value;
  if (node.type === 'map' || node.type === 'item') {
    const out = {};
    for (const field of node.fields) out[field.key] = nodeValue(field.value);
    return out;
  }
  if (node.type === 'seq') {
    if (node.inline) return node.values.map((v) => v.value);
    return node.items.map((item) => nodeValue(item));
  }
  return null;
}

export function getPath(doc, pathExpr) {
  assertDoc(doc);
  if (typeof pathExpr !== 'string' || pathExpr.trim() === '') {
    malformed('bad_path', 'path must be a non-empty string');
  }
  const target = resolvePath(doc, parsePath(pathExpr), false);
  if (!target) return null;
  if (target.type === 'field') return nodeValue(target.field.value);
  if (target.type === 'item') return nodeValue(target.item);
  if (target.type === 'inline-item') return target.value.value;
  return null;
}

// --- formatting ----------------------------------------------------------------

function formatScalar(value) {
  if (value === null) return 'null';
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      malformed('bad_value', 'a scalar number must be a non-negative safe integer');
    }
    return String(value);
  }
  if (typeof value !== 'string') {
    malformed('bad_value', `unsupported scalar type: ${Array.isArray(value) ? 'array' : typeof value}`);
  }
  if (value.includes('\n') || value.includes('\r')
      || value.includes('\u2028') || value.includes('\u2029')) {
    malformed('bad_value', 'a scalar must not contain a line break');
  }
  if (value === '') return "''";
  const mustQuote = value.startsWith('[') || value.startsWith('{')
    || value.startsWith('|') || value.startsWith('>')
    || value.includes(': ') || /\s#/.test(value)
    || value.includes("'") || value.includes('"')
    || value.trim() !== value
    || value.startsWith('#')
    || value === 'null' || value === '~'
    || value === 'true' || value === 'false'
    || /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value);
  return mustQuote ? `'${value.replace(/'/g, "''")}'` : value;
}

function formatInlineScalar(value) {
  if (typeof value === 'string' && (value.includes('\u2028') || value.includes('\u2029'))) {
    malformed('bad_value', 'a scalar must not contain a line break');
  }
  if (typeof value === 'string' && (value.includes(',') || value.includes('[') || value.includes(']'))) {
    return `'${value.replace(/'/g, "''")}'`;
  }
  return formatScalar(value);
}

function formatInlineList(values) {
  return `[${values.map((value) => formatInlineScalar(value)).join(', ')}]`;
}

function normalizeReason(reason) {
  if (reason === undefined) return null;
  if (typeof reason !== 'string') malformed('bad_reason', 'reason must be a string');
  if (/[\r\n]/.test(reason)) malformed('bad_reason', 'reason must not contain a line break');
  return reason.trim() || null;
}

function isScalarValue(value) {
  return value === null || typeof value === 'string'
    || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

function joinLines(lines) {
  let out = '';
  for (const line of lines) out += line.text + line.eol;
  return out;
}

function reparseEdited(doc, lines) {
  const text = joinLines(lines);
  if (doc.kind === KIND.BACKLOG) {
    const next = parseDocument(text, doc.kind, KNOWN_TOP[doc.kind]);
    if (doc.bom) next.bom = true;
    return next;
  }
  return parseDoc(text, doc.kind);
}

function insertLinesAt(lines, index, newLines, eol) {
  if (index > 0 && index <= lines.length) {
    const prev = lines[index - 1];
    if (prev.eol === '') prev.eol = eol;
  }
  lines.splice(index, 0, ...newLines);
}

function insertionEol(doc, index) {
  if (index > 0 && index <= doc.lines.length) {
    const prev = doc.lines[index - 1];
    if (prev.eol) return prev.eol;
  }
  if (index < doc.lines.length && doc.lines[index].eol) return doc.lines[index].eol;
  return doc.eol || '\n';
}

function itemDescFor(kind, key) {
  if (kind === KIND.STATE && key === 'tasks') return TASK_ITEM_DESC;
  if (kind === KIND.STATE && key === 'blockers') return BLOCKER_ITEM_DESC;
  if (kind === KIND.BATCH && key === 'items') return BATCH_ITEM_DESC;
  if (kind === KIND.BACKLOG && key === 'entry') return BACKLOG_ITEM_DESC;
  return null;
}

function formatFieldValue(value) {
  if (Array.isArray(value)) return formatInlineList(value);
  if (isPlainObject(value)) malformed('bad_value', 'nested maps inside list items are not supported');
  return formatScalar(value);
}

function formatItemLines(item, itemIndent, fieldIndent, itemDesc, eol) {
  if (!isPlainObject(item)) malformed('bad_item', 'a block-list item must be an object');
  const keys = [];
  if (itemDesc) {
    for (const d of itemDesc) {
      if (Object.prototype.hasOwnProperty.call(item, d.key)) keys.push(d.key);
    }
  }
  for (const key of Object.keys(item)) if (!keys.includes(key)) keys.push(key);
  if (keys.length === 0) malformed('bad_item', 'an item must have at least one field');
  if (itemDesc && itemDesc.some((d) => d.key === 'id')
    && !Object.prototype.hasOwnProperty.call(item, 'id')) {
    malformed('bad_item', 'a list item requires an id');
  }
  return keys.map((key, index) => ({
    text: `${index === 0 ? `${' '.repeat(itemIndent)}- ` : ' '.repeat(fieldIndent)}${key}: ${formatFieldValue(item[key])}`,
    eol,
  }));
}

// --- edits ---------------------------------------------------------------------

function resolveInsertTarget(doc, parts) {
  let node = doc.root;
  let parentKey = null;
  for (let pi = 0; pi < parts.length - 1; pi++) {
    const part = parts[pi];
    if (!node || (node.type !== 'map' && node.type !== 'item')) return null;
    const field = node.entries.get(part.name);
    if (!field) return null;
    if (part.sel) {
      if (field.value.type !== 'seq') return null;
      const seq = field.value;
      let item;
      if (part.sel.type === 'index') item = seq.items[part.sel.index];
      else item = seq.items.find((it) => String(scalarOf(it.entries.get('id'), 'id')) === part.sel.id);
      if (!item) return null;
      node = item;
      parentKey = part.name;
    } else {
      if (field.value.type !== 'map') return null;
      node = field.value;
      parentKey = null;
    }
  }
  if (!node || node.type !== 'item' || parts[parts.length - 1].sel) return null;
  const key = parts[parts.length - 1].name;
  if (node.entries.has(key)) return null;
  const descriptor = itemDescFor(doc.kind, parentKey);
  if (!descriptor || !descriptor.some((d) => d.key === key && d.type === 'scalar')) return null;
  return { item: node, key };
}

function insertItemScalar(doc, lines, edit) {
  const target = resolveInsertTarget(doc, parsePath(edit.path));
  if (!target) return false;
  const { item, key } = target;
  const indent = item.fields.length ? item.fields[0].indent : item.indent + 2;
  const index = item.endLine;
  const eol = insertionEol(doc, index);
  const keepNoTrailingEol = index >= doc.lines.length && doc.lines.length > 0
    && doc.lines[doc.lines.length - 1].eol === '';
  const newLine = { text: `${' '.repeat(indent)}${key}: null`, eol: keepNoTrailingEol ? '' : eol };
  insertLinesAt(lines, index, [newLine], eol);
  return true;
}

function applySet(doc, lines, edit, isNull) {
  let target = resolvePath(doc, parsePath(edit.path), false);
  if (!target && edit.allowInsert === true) {
    if (insertItemScalar(doc, lines, edit)) {
      const next = reparseEdited(doc, lines);
      const nextLines = next.lines.map((line) => ({ text: line.text, eol: line.eol }));
      lines.length = 0;
      lines.push(...nextLines);
      return applySet(next, lines, edit, isNull);
    }
    if (/^[A-Za-z0-9_]+$/.test(edit.path)) {
      const descriptor = DESCRIPTORS[doc.kind].find((d) => d.key === edit.path && d.type === 'scalar');
      if (descriptor) {
        const current = reparseEdited(doc, lines);
        const inserted = insertTopLevel(current, descriptor, new Map());
        const insertedLines = inserted.lines.map((line) => ({ text: line.text, eol: line.eol }));
        lines.length = 0;
        lines.push(...insertedLines);
        return applySet(inserted, lines, edit, isNull);
      }
    }
  }
  target = resolvePath(doc, parsePath(edit.path), true);
  if (!target || target.type !== 'field' || target.field.value.type !== 'scalar') {
    refused('no_target', `set target is not a scalar: ${edit.path}`);
  }
  const field = target.field;
  let value;
  if (isNull) {
    value = null;
  } else {
    if (!Object.prototype.hasOwnProperty.call(edit, 'value')) {
      malformed('bad_value', `set "${edit.path}" requires a value`);
    }
    value = edit.value;
    if (Array.isArray(value) || isPlainObject(value)) {
      refused('no_target', `set accepts a scalar; use append/replace for lists and maps: ${edit.path}`);
    }
    if (!isScalarValue(value)) {
      malformed('bad_value', `set accepts null, a string or a non-negative safe integer: ${edit.path}`);
    }
  }
  const reason = normalizeReason(edit.reason);
  const line = lines[field.line];
  if (!line) malformed('bad_doc', `line ${field.line + 1} is missing`);
  const isNullWrite = isNull || value === null;
  if (isNullWrite) {
    // A targeted null write canonically spells null, even when the previous
    // semantic value was null via `~`. A reason rewrites/creates the comment.
    if (field.value.raw === 'null' && !reason) return;
    const comment = reason
      ? `  # ${reason}`
      : (field.value.value === null && field.comment ? `  ${field.comment}` : '');
    line.text = `${field.prefix}${field.key}: null${comment}`;
    return;
  }
  if (field.value.value === value) return;
  line.text = `${field.prefix}${field.key}: ${formatScalar(value)}${reason ? `  # ${reason}` : ''}`;
}

function applyAppend(doc, lines, edit) {
  const target = resolvePath(doc, parsePath(edit.path), true);
  if (!target || target.type !== 'field') {
    refused('no_target', `append target is not a list: ${edit.path}`);
  }
  if (!Object.prototype.hasOwnProperty.call(edit, 'item')) {
    malformed('bad_item', `append "${edit.path}" requires an item`);
  }
  const field = target.field;
  const value = field.value;
  const item = edit.item;
  const reason = normalizeReason(edit.reason);
  const descriptor = itemDescFor(doc.kind, field.key);

  if (value.type === 'scalar' && value.value === null) {
    if (!isPlainObject(item)) malformed('bad_item', 'a block-list item must be an object');
    const linesOut = lines;
    const header = linesOut[field.line];
    header.text = `${field.prefix}${field.key}:${field.comment ? `  ${field.comment}` : ''}`;
    const eol = insertionEol(doc, field.line + 1);
    const itemIndent = field.indent + 2;
    const fieldIndent = itemIndent + 2;
    const block = formatItemLines(item, itemIndent, fieldIndent, descriptor, eol);
    insertLinesAt(linesOut, field.line + 1, block, eol);
    return;
  }

  if (value.type === 'seq' && value.inline) {
    if (isPlainObject(item) || Array.isArray(item)) {
      if (!isPlainObject(item)) malformed('bad_item', 'a block-list item must be an object');
      if (value.values.length > 0) {
        refused('no_target', `cannot convert a non-empty inline list to a block list: ${edit.path}`);
      }
      const header = lines[field.line];
      header.text = `${field.prefix}${field.key}:${field.comment ? `  ${field.comment}` : ''}`;
      const eol = insertionEol(doc, field.line + 1);
      const itemIndent = field.indent + 2;
      const fieldIndent = itemIndent + 2;
      const block = formatItemLines(item, itemIndent, fieldIndent, descriptor, eol);
      insertLinesAt(lines, field.line + 1, block, eol);
      return;
    }
    const values = value.values.map((v) => v.value).concat([item]);
    const comment = reason ? `  # ${reason}` : (field.comment ? `  ${field.comment}` : '');
    lines[field.line].text = `${field.prefix}${field.key}: ${formatInlineList(values)}${comment}`;
    return;
  }

  if (value.type === 'seq' && !value.inline) {
    if (!isPlainObject(item)) malformed('bad_item', 'a block-list item must be an object');
    const itemIndent = value.items.length ? value.items[0].indent : field.indent + 2;
    const fieldIndent = value.items.length && value.items[0].fields.length
      ? value.items[0].fields[0].indent
      : itemIndent + 2;
    const eol = insertionEol(doc, value.endLine);
    const block = formatItemLines(item, itemIndent, fieldIndent, descriptor, eol);
    insertLinesAt(lines, value.endLine, block, eol);
    return;
  }

  refused('no_target', `append target is not a list: ${edit.path}`);
}

function applyRemove(doc, lines, edit) {
  const target = resolvePath(doc, parsePath(edit.path), true);
  if (target && target.type === 'item') {
    lines.splice(target.item.line, target.item.endLine - target.item.line);
    return;
  }
  if (target && target.type === 'inline-item') {
    const values = target.seq.values.map((v) => v.value);
    values.splice(target.index, 1);
    const field = target.field;
    lines[field.line].text = `${field.prefix}${field.key}: ${formatInlineList(values)}`
      + (field.comment ? `  ${field.comment}` : '');
    return;
  }
  refused('no_target', `remove target is not a list element: ${edit.path}`);
}

function applyReplace(doc, lines, edit) {
  const target = resolvePath(doc, parsePath(edit.path), true);
  if (!target || target.type !== 'item') {
    refused('no_target', `replace target is not a list item: ${edit.path}`);
  }
  if (!Object.prototype.hasOwnProperty.call(edit, 'item') || !isPlainObject(edit.item)) {
    malformed('bad_item', `replace "${edit.path}" requires an item object`);
  }
  const item = target.item;
  const descriptor = itemDescFor(doc.kind, target.field.key);
  const itemIndent = item.indent;
  const fieldIndent = item.fields.length ? item.fields[0].indent : itemIndent + 2;
  const eol = insertionEol(doc, item.line);
  const block = formatItemLines(edit.item, itemIndent, fieldIndent, descriptor, eol);
  lines.splice(item.line, item.endLine - item.line, ...block);
}

function applyEdit(doc, edit) {
  if (!isPlainObject(edit)) malformed('bad_edit', 'an edit must be an object');
  const op = edit.op;
  if (op !== 'set' && op !== 'set-null' && op !== 'replace' && op !== 'append' && op !== 'remove') {
    refused('no_target', `unknown edit operation: ${String(op)}`);
  }
  if (typeof edit.path !== 'string' || edit.path.trim() === '') {
    malformed('bad_path', 'an edit requires a non-empty path');
  }
  const lines = doc.lines.map((line) => ({ text: line.text, eol: line.eol }));
  if (op === 'set') applySet(doc, lines, edit, false);
  else if (op === 'set-null') applySet(doc, lines, edit, true);
  else if (op === 'append') applyAppend(doc, lines, edit);
  else if (op === 'remove') applyRemove(doc, lines, edit);
  else applyReplace(doc, lines, edit);
  const text = joinLines(lines);
  if (text === joinLines(doc.lines)) return doc;
  // Backlog lines are stored in the virtual `entry:` form; re-parsing them as
  // user input would wrap them a second time (and lose the BOM marker).
  return reparseEdited(doc, lines);
}

// --- canonical fresh write -----------------------------------------------------

function hasContent(doc) {
  return doc.lines.some((line) => line.text.trim() !== '');
}

function commentFor(path, reasons) {
  const reason = reasons.get(path);
  return reason ? `  # ${reason}` : '';
}

function canonicalFieldLines(d, indent, reasons, eol) {
  const pad = ' '.repeat(indent);
  if (d.type === 'scalar' || d.type === 'list' || d.type === 'items') {
    const value = d.type === 'scalar'
      ? (d.default === undefined ? null : d.default)
      : '[]';
    const rendered = d.type === 'scalar' ? formatScalar(value) : value;
    return [{ text: `${pad}${d.key}: ${rendered}${commentFor(d.key, reasons)}`, eol }];
  }
  const out = [{ text: `${pad}${d.key}:${commentFor(d.key, reasons)}`, eol }];
  for (const sub of d.fields) {
    const value = sub.default === undefined ? null : sub.default;
    out.push({
      text: `${pad}  ${sub.key}: ${formatScalar(value)}${commentFor(`${d.key}.${sub.key}`, reasons)}`,
      eol,
    });
  }
  return out;
}

function canonicalText(kind, reasons) {
  const lines = [];
  for (const d of DESCRIPTORS[kind]) lines.push(...canonicalFieldLines(d, 0, reasons, '\n'));
  return joinLines(lines);
}

function collectReasons(edits) {
  const reasons = new Map();
  for (const edit of edits) {
    if (!isPlainObject(edit) || typeof edit.path !== 'string') continue;
    if (edit.op === 'set-null' || (edit.op === 'set' && edit.value === null)) {
      if (typeof edit.reason === 'string') {
        const reason = edit.reason.trim();
        if (reason && !/[\r\n]/.test(reason)) reasons.set(edit.path, reason);
      }
    }
  }
  return reasons;
}

function topLevelInsertIndex(doc, key) {
  const order = DESCRIPTORS[doc.kind].map((d) => d.key);
  const pos = order.indexOf(key);
  for (const field of doc.root.fields) {
    const fieldPos = order.indexOf(field.key);
    if (fieldPos > pos) return field.line;
  }
  let best = null;
  for (const field of doc.root.fields) {
    const fieldPos = order.indexOf(field.key);
    if (fieldPos >= 0 && fieldPos < pos) best = field;
  }
  if (!best) return 0;
  const index = doc.root.fields.indexOf(best);
  if (index + 1 < doc.root.fields.length) return doc.root.fields[index + 1].line;
  return doc.lines.length;
}

function insertTopLevel(doc, d, reasons) {
  const lines = doc.lines.map((line) => ({ text: line.text, eol: line.eol }));
  const index = topLevelInsertIndex(doc, d.key);
  const eol = insertionEol(doc, index);
  const block = canonicalFieldLines(d, 0, reasons, eol);
  insertLinesAt(lines, index, block, eol);
  return parseDoc(joinLines(lines), doc.kind);
}

function mapInsertIndex(mapNode, key, order, lineCount) {
  const pos = order.indexOf(key);
  for (const field of mapNode.fields) {
    const fieldPos = order.indexOf(field.key);
    if (fieldPos > pos) return field.line;
  }
  let best = null;
  for (const field of mapNode.fields) {
    const fieldPos = order.indexOf(field.key);
    if (fieldPos >= 0 && fieldPos < pos) best = field;
  }
  if (!best) return mapNode.line + 1;
  const index = mapNode.fields.indexOf(best);
  if (index + 1 < mapNode.fields.length) return mapNode.fields[index + 1].line;
  return mapNode.endLine <= lineCount ? mapNode.endLine : lineCount;
}

function insertMapChildren(doc, d, reasons) {
  let current = doc;
  let field = current.root.entries.get(d.key);
  if (!field) return current;

  if (field.value.type === 'scalar' && field.value.value === null) {
    const lines = current.lines.map((line) => ({ text: line.text, eol: line.eol }));
    const header = lines[field.line];
    header.text = `${field.prefix}${field.key}:${field.comment ? `  ${field.comment}` : ''}`;
    const childIndent = field.indent + 2;
    const index = field.line + 1;
    const eol = insertionEol(current, index);
    const block = d.fields.map((sub) => ({
      text: `${' '.repeat(childIndent)}${sub.key}: ${formatScalar(sub.default === undefined ? null : sub.default)}`
        + commentFor(`${d.key}.${sub.key}`, reasons),
      eol,
    }));
    insertLinesAt(lines, index, block, eol);
    return parseDoc(joinLines(lines), current.kind);
  }

  if (field.value.type !== 'map') return current;
  for (const sub of d.fields) {
    field = current.root.entries.get(d.key);
    if (!field || field.value.type !== 'map') break;
    if (field.value.entries.has(sub.key)) continue;
    const lines = current.lines.map((line) => ({ text: line.text, eol: line.eol }));
    const childIndent = field.value.fields.length ? field.value.fields[0].indent : field.indent + 2;
    const index = mapInsertIndex(field.value, sub.key, d.fields.map((x) => x.key), current.lines.length);
    const eol = insertionEol(current, index);
    const child = {
      text: `${' '.repeat(childIndent)}${sub.key}: ${formatScalar(sub.default === undefined ? null : sub.default)}`
        + commentFor(`${d.key}.${sub.key}`, reasons),
      eol,
    };
    insertLinesAt(lines, index, [child], eol);
    current = parseDoc(joinLines(lines), current.kind);
  }
  return current;
}

function canonicalize(doc, edits) {
  const reasons = collectReasons(edits);
  if (!hasContent(doc)) return parseDoc(canonicalText(doc.kind, reasons), doc.kind);
  let current = doc;
  for (const d of DESCRIPTORS[current.kind]) {
    if (!current.root.entries.has(d.key)) current = insertTopLevel(current, d, reasons);
    if (d.type === 'map') current = insertMapChildren(current, d, reasons);
  }
  return current;
}

/**
 * Apply edits to a document. Returns a new { doc, text }; the input doc is not
 * mutated. `opts.canonical` fills missing descriptor fields in canonical order
 * (fresh state.yaml / batch.yaml / micro-state creation).
 */
export function editDoc(doc, edits, opts = {}) {
  assertDoc(doc);
  if (!Array.isArray(edits)) malformed('bad_edits', 'edits must be an array');
  if (!isPlainObject(opts)) malformed('bad_options', 'opts must be an object');
  const canonical = opts.canonical === undefined ? false : opts.canonical;
  if (typeof canonical !== 'boolean') malformed('bad_options', 'opts.canonical must be a boolean');

  let current = doc;
  if (canonical) current = canonicalize(current, edits);
  else if (!hasContent(current) && edits.length > 0) {
    refused('empty_doc', 'the document is empty; pass { canonical: true } to create a fresh document');
  }
  for (const edit of edits) current = applyEdit(current, edit);
  return { doc: current, text: serializeDoc(current) };
}
