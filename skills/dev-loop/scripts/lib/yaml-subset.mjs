/**
 * yaml-subset.mjs — raw-line scanner of the Dev Loop YAML subset.
 *
 * Internal helper of state-io.mjs; the public contract is
 * docs/plans/dev-loop-scripts-stage-0.md, sections 3.2 and 5. This module owns
 * verbatim RawLines, scalar parsing and the recursive map/list scanner. It knows
 * nothing about state/batch/micro descriptors; the caller passes the allowed
 * top-level key set.
 */

import { ScriptError, KINDS } from './errors.mjs';

function malformed(reason, detail) {
  throw new ScriptError(KINDS.MALFORMED, reason, detail);
}

// --- raw lines and scalars -----------------------------------------------------

function splitLines(text) {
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

function isSkippable(text) {
  const t = text.trim();
  return t === '' || t.startsWith('#');
}

function nextContent(lines, index) {
  let i = index;
  while (i < lines.length && isSkippable(lines[i].text)) i++;
  return i;
}

function indentOf(text) {
  const leading = /^[ \t]*/.exec(text)[0];
  if (leading.includes('\t')) {
    malformed('bad_indent', `tab character in indentation: ${JSON.stringify(text)}`);
  }
  return leading.length;
}

function splitComment(text) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return { value: text.slice(0, i).trimEnd(), comment: text.slice(i).trimEnd() };
    }
  }
  return { value: text.trimEnd(), comment: null };
}

function splitKeyValue(content) {
  const m = /^([A-Za-z0-9_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/.exec(content);
  if (!m) return null;
  const { value, comment } = splitComment(m[2] ?? '');
  return { key: m[1], value, comment };
}

function parseScalar(text) {
  const raw = text.trim();
  if (raw === '') return { type: 'scalar', value: null, raw, quoted: false };
  if (raw[0] === "'") {
    let out = '';
    let i = 1;
    for (;;) {
      if (i >= raw.length) malformed('unterminated_quote', `unterminated single-quoted scalar: ${raw}`);
      const ch = raw[i];
      if (ch === "'") {
        if (raw[i + 1] === "'") { out += "'"; i += 2; continue; }
        if (i !== raw.length - 1) malformed('bad_scalar', `trailing characters after a quoted scalar: ${raw}`);
        return { type: 'scalar', value: out, raw, quoted: true };
      }
      out += ch;
      i++;
    }
  }
  if (raw[0] === '"') {
    let out = '';
    let i = 1;
    for (;;) {
      if (i >= raw.length) malformed('unterminated_quote', `unterminated double-quoted scalar: ${raw}`);
      const ch = raw[i];
      if (ch === '\\') {
        const nxt = raw[i + 1];
        if (nxt === undefined) malformed('unterminated_quote', `unterminated double-quoted scalar: ${raw}`);
        if (nxt === '"' || nxt === '\\' || nxt === '/') out += nxt;
        else if (nxt === 'n') out += '\n';
        else if (nxt === 't') out += '\t';
        else malformed('bad_scalar', `unsupported escape \\${nxt} in ${raw}`);
        i += 2;
        continue;
      }
      if (ch === '"') {
        if (i !== raw.length - 1) malformed('bad_scalar', `trailing characters after a quoted scalar: ${raw}`);
        return { type: 'scalar', value: out, raw, quoted: true };
      }
      out += ch;
      i++;
    }
  }
  if (raw === 'null' || raw === '~') return { type: 'scalar', value: null, raw, quoted: false };
  if (/^(0|[1-9]\d*)$/.test(raw)) return { type: 'scalar', value: Number(raw), raw, quoted: false };
  return { type: 'scalar', value: raw, raw, quoted: false };
}

function splitInlineValues(inner) {
  const parts = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inSingle) {
      current += ch;
      if (ch === "'") {
        if (inner[i + 1] === "'") { current += inner[++i]; }
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      current += ch;
      if (ch === '\\') { if (i + 1 < inner.length) current += inner[++i]; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") { inSingle = true; current += ch; continue; }
    if (ch === '"') { inDouble = true; current += ch; continue; }
    if (ch === ',') {
      if (current.trim() === '') malformed('bad_inline_list', `empty element in inline list: [${inner}]`);
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() === '') malformed('bad_inline_list', `empty element in inline list: [${inner}]`);
  parts.push(current.trim());
  return parts;
}

function parseInlineSeq(text, line) {
  const raw = text.trim();
  if (!raw.startsWith('[') || !raw.endsWith(']')) {
    malformed('bad_inline_list', `an inline list must be closed with ]: ${raw}`);
  }
  const inner = raw.slice(1, -1).trim();
  const values = inner === '' ? [] : splitInlineValues(inner).map((part) => parseScalar(part));
  return { type: 'seq', inline: true, values, items: [], line, endLine: line + 1 };
}

// --- parser --------------------------------------------------------------------

function skipBlock(lines, start) {
  let i = start + 1;
  while (i < lines.length) {
    if (isSkippable(lines[i].text)) { i++; continue; }
    if (indentOf(lines[i].text) === 0) break;
    i++;
  }
  return i;
}

function parseField(lines, i, keyIndent, depth, textOverride) {
  const physical = lines[i].text;
  const prefix = physical.slice(0, keyIndent);
  const content = textOverride === undefined ? physical.slice(keyIndent) : textOverride;
  const kv = splitKeyValue(content);
  if (!kv) malformed('bad_line', `expected "key: value" at line ${i + 1}: ${content}`);
  const key = kv.key;
  const valueText = kv.value;
  const comment = kv.comment;
  if (valueText.startsWith('|') || valueText.startsWith('>')) {
    malformed('unsupported_block_scalar', `block scalar is not supported for "${key}" at line ${i + 1}`);
  }

  let value;
  if (valueText === '') {
    const j = nextContent(lines, i + 1);
    let child = null;
    if (j < lines.length) {
      const childIndent = indentOf(lines[j].text);
      if (childIndent > keyIndent) child = { j, childIndent };
    }
    if (!child) {
      value = { type: 'scalar', value: null, raw: '', quoted: false, line: i, endLine: i + 1 };
    } else {
      const childText = lines[child.j].text.slice(child.childIndent);
      if (childText === '-' || childText.startsWith('- ')) {
        if (depth >= 2) malformed('nested_too_deep', `a block list is too deep for "${key}" at line ${child.j + 1}`);
        value = parseSeq(lines, child.j, child.childIndent, i);
      } else {
        if (depth >= 2) malformed('nested_too_deep', `a nested map is too deep for "${key}" at line ${child.j + 1}`);
        value = parseMap(lines, child.j, child.childIndent, depth + 1, i);
      }
    }
  } else if (valueText.startsWith('[')) {
    value = parseInlineSeq(valueText, i);
  } else {
    value = { ...parseScalar(valueText), line: i, endLine: i + 1 };
  }

  return {
    key,
    indent: keyIndent,
    prefix,
    line: i,
    endLine: value.endLine ?? i + 1,
    value,
    comment,
    rawValue: valueText,
  };
}

function parseMap(lines, start, indent, depth, headerLine) {
  const node = { type: 'map', fields: [], entries: new Map(), line: headerLine, endLine: start };
  let i = start;
  let end = start;
  for (;;) {
    const j = nextContent(lines, i);
    if (j >= lines.length) break;
    const ind = indentOf(lines[j].text);
    if (ind < indent) break;
    if (ind > indent) malformed('unexpected_indent', `unexpected indentation at line ${j + 1}`);
    const content = lines[j].text.slice(ind);
    if (content === '-' || content.startsWith('- ')) {
      malformed('unexpected_content', `unexpected list item at line ${j + 1}`);
    }
    if (!splitKeyValue(content)) malformed('bad_line', `expected "key: value" at line ${j + 1}: ${content}`);
    const field = parseField(lines, j, ind, depth);
    if (node.entries.has(field.key)) malformed('duplicate_key', `duplicate key "${field.key}" at line ${j + 1}`);
    node.fields.push(field);
    node.entries.set(field.key, field);
    end = field.endLine;
    i = field.endLine;
  }
  node.endLine = end;
  return node;
}

function addItemField(item, field) {
  if (item.entries.has(field.key)) {
    malformed('duplicate_key', `duplicate key "${field.key}" at line ${field.line + 1}`);
  }
  item.fields.push(field);
  item.entries.set(field.key, field);
}

function parseItem(lines, start, itemIndent) {
  const content = lines[start].text.slice(itemIndent);
  const after = content === '-' ? '' : content.slice(2);
  const item = {
    type: 'item', indent: itemIndent, line: start, endLine: start + 1,
    fields: [], entries: new Map(),
  };
  let i = start;
  let fieldIndent = itemIndent + 2;

  if (after.trim() !== '') {
    const field = parseField(lines, start, fieldIndent, 2, after);
    addItemField(item, field);
    item.endLine = field.endLine;
    i = field.endLine;
  } else {
    const j = nextContent(lines, start + 1);
    if (j < lines.length) {
      const ind = indentOf(lines[j].text);
      if (ind > itemIndent) fieldIndent = ind;
    }
  }

  for (;;) {
    const j = nextContent(lines, i);
    if (j >= lines.length) break;
    const ind = indentOf(lines[j].text);
    if (ind <= itemIndent) break;
    if (ind !== fieldIndent) {
      if (ind > fieldIndent) malformed('nested_too_deep', `unexpected nested content at line ${j + 1}`);
      malformed('unexpected_indent', `inconsistent item indentation at line ${j + 1}`);
    }
    const c = lines[j].text.slice(ind);
    if (c === '-' || c.startsWith('- ')) {
      malformed('unexpected_content', `unexpected list item at line ${j + 1}`);
    }
    if (!splitKeyValue(c)) malformed('bad_line', `expected "key: value" at line ${j + 1}: ${c}`);
    const field = parseField(lines, j, ind, 2);
    addItemField(item, field);
    item.endLine = field.endLine;
    i = field.endLine;
  }
  return item;
}

function parseSeq(lines, start, itemIndent, headerLine) {
  const node = { type: 'seq', inline: false, values: [], items: [], line: headerLine, endLine: start };
  let i = start;
  let end = start;
  for (;;) {
    const j = nextContent(lines, i);
    if (j >= lines.length) break;
    const ind = indentOf(lines[j].text);
    if (ind < itemIndent) break;
    if (ind > itemIndent) malformed('unexpected_indent', `unexpected indentation at line ${j + 1}`);
    const content = lines[j].text.slice(ind);
    if (content !== '-' && !content.startsWith('- ')) {
      malformed('unexpected_content', `expected a list item at line ${j + 1}: ${content}`);
    }
    const item = parseItem(lines, j, itemIndent);
    node.items.push(item);
    end = item.endLine;
    i = item.endLine;
  }
  node.endLine = end === start ? headerLine + 1 : end;
  return node;
}

function parseRoot(lines, kind, knownTop) {
  const root = { type: 'map', fields: [], entries: new Map(), line: -1, endLine: 0 };
  let i = 0;
  for (;;) {
    const j = nextContent(lines, i);
    if (j >= lines.length) break;
    const ind = indentOf(lines[j].text);
    if (ind !== 0) malformed('unexpected_indent', `a top-level key is expected at line ${j + 1}`);
    const content = lines[j].text;
    const kv = splitKeyValue(content);
    if (!kv) {
      i = skipBlock(lines, j);
      continue;
    }
    if (!knownTop.has(kv.key)) {
      i = skipBlock(lines, j);
      continue;
    }
    const field = parseField(lines, j, 0, 1);
    if (root.entries.has(field.key)) malformed('duplicate_key', `duplicate key "${field.key}" at line ${j + 1}`);
    root.fields.push(field);
    root.entries.set(field.key, field);
    i = field.endLine;
  }
  return root;
}

function makeDoc(kind, lines, root) {
  let eol = '\n';
  for (const line of lines) {
    if (line.eol) { eol = line.eol; break; }
  }
  return { kind, eol, lines, fields: root.fields, root };
}

export function requireVersion(doc) {
  if (doc.kind === 'micro' || doc.kind === 'backlog' || doc.kind === 'config') return;
  const field = doc.root.entries.get('version');
  if (!field) malformed('version_missing', `version is required for a ${doc.kind} document`);
  if (field.value.type !== 'scalar' || field.value.value !== 1) {
    const actual = field.value.type === 'scalar' ? field.value.raw : 'a complex value';
    malformed('version_unknown', `unsupported ${doc.kind} version: ${actual}`);
  }
}

export function parseDocument(text, kind, knownTop) {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const lines = splitLines(source);
  if (lines.every((line) => line.text.trim() === '')) {
    return makeDoc(kind, lines, { type: 'map', fields: [], entries: new Map(), line: -1, endLine: 0 });
  }
  const root = parseRoot(lines, kind, knownTop);
  const doc = makeDoc(kind, lines, root);
  requireVersion(doc);
  return doc;
}
