/**
 * report-parse.mjs — pure markdown report scanner and role validators.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-4.md, sections 3-4 and 10
 * (the 2026-12-11 decisions take priority over sections 0-9).
 *
 * The module is CLI-agnostic: it takes report text and identifiers, returns a
 * plain JSON-serializable verdict. It never touches the filesystem, state.yaml
 * or journals. Technical validity of evidence remains an LLM judgement; this
 * module checks structural presence and consistency only.
 *
 * Hard checks: mandatory fields/sections, enum values, Blocker structure,
 * rule-5 marker co-presence, contradictions determinable inside the report.
 * Advisory checks (not_verified[]): prose label-items, N/A without a reason,
 * missing evidence on non-success claims.
 *
 * Fence-aware: a `## Report` or a field-looking line inside a fenced code block
 * is ignored. BOM is stripped; CRLF/LF/CR line endings are accepted.
 */

export const REPORT_ROLES = Object.freeze([
  'coder', 'reviewer', 'qa', 'gate-reviewer', 'integration', 'reset',
]);

export const BLOCKER_CATEGORIES = Object.freeze([
  'IMPLEMENTATION', 'REVIEW', 'PLAN', 'EXTERNAL',
]);

const RESET_CHANGE_TOKENS = Object.freeze([
  'executor specialization', 'decomposition', 'approach',
]);

const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.*?)\s*$/;
const FIELD_RE = /^\s*(?:\*\*)?([a-z][a-z_]*)(?:\*\*)?\s*:\s*(.+?)\s*$/;
const LOOSE_FIELD_RE = /^\s*(?:\*\*)?([a-z][a-z_]*)(?:\*\*)?\s*:\s*(.*?)\s*$/;
const BULLET_RE = /^\s*[-*+]\s+(.*)$/;
const LABEL_RE = /^\s*(?:\*\*)?([A-Za-z][A-Za-z0-9 /_&-]*?)(?:\*\*)?\s*:\s*([\s\S]*)$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})\s*$/;

const FIELDS_BY_ROLE = Object.freeze({
  coder:['status', 'attempt'],
  reviewer:['verdict', 'task', 'attempt'],
  qa:['verdict', 'gate_round'],
  'gate-reviewer':['verdict', 'task', 'attempt'],
  integration:['status', 'task'],
  reset:['task', 'iteration', 'reset_number'],
});

const SECTION_NAMES = Object.freeze({
  coder:['What was implemented', 'Verified', 'Changes',
    'Deviations from task.md', 'Risks and assumptions'],
  reviewer:['Checked', 'Remarks'],
  qa:['Checked', 'Remarks'],
  'gate-reviewer':['Checked', 'Remarks'],
  integration:['Conflict', 'Verified'],
  reset:['Analysis of failures', 'New approach', 'Authority'],
});

const PROSE_LABELS = Object.freeze({
  reviewer:['Requirements', 'Acceptance criteria', 'Quality', 'Tests'],
  qa:['Task-statement acceptance criteria', 'Usage scenarios', 'Integration behavior'],
});

// --- markdown scanning ---------------------------------------------------------

function cleanHeadingText(text) {
  return String(text).replace(/\s+#+\s*$/, '').trim();
}

function normalizeName(text) {
  let value = String(text).toLowerCase().replace(/\s+/g, ' ').trim();
  value = value.replace(/:\s*$/, '').trim();
  value = value.replace(/\s*\((?:if|when|for)\b[^)]*\)\s*$/, '').trim();
  return value;
}

function scanLines(text) {
  const normalized = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const raw = normalized.split(/\r\n|\n|\r/);
  const records = [];
  let fence = null;
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i];
    if (fence) {
      records.push({ text:line, line:i + 1, inFence:true });
      const close = FENCE_CLOSE_RE.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      continue;
    }
    const open = FENCE_OPEN_RE.exec(line);
    if (open) {
      fence = { char:open[1][0], length:open[1].length };
      records.push({ text:line, line:i + 1, inFence:true });
      continue;
    }
    records.push({ text:line, line:i + 1, inFence:false });
  }
  return records;
}

function collectHeadings(records) {
  const headings = [];
  for (const record of records) {
    if (record.inFence) continue;
    const match = HEADING_RE.exec(record.text);
    if (!match) continue;
    headings.push({
      level:match[1].length,
      text:cleanHeadingText(match[2]),
      raw:record.text.trimEnd(),
      line:record.line,
    });
  }
  return headings;
}

function collectReports(headings, records) {
  const reports = [];
  for (const heading of headings) {
    if (heading.level !== 2 || normalizeName(heading.text) !== 'report') continue;
    const next = headings.find((candidate) => candidate.line > heading.line && candidate.level <= 2);
    const end = next ? next.line - 1 : records.length;
    reports.push({ index:reports.length + 1, start:heading.line, end, heading });
  }
  return reports;
}

function collectSections(report, records, headings) {
  const inside = headings.filter((heading) => heading.line > report.start
    && heading.line <= report.end && heading.level >= 3);
  const sections = [];
  for (let i = 0; i < inside.length; i++) {
    const heading = inside[i];
    const next = inside.slice(i + 1).find((candidate) => candidate.level <= heading.level);
    const end = next ? next.line - 1 : report.end;
    sections.push({
      name:normalizeName(heading.text),
      raw:heading.text,
      rawLine:heading.raw,
      level:heading.level,
      line:heading.line,
      end,
      body:records.filter((record) => record.line > heading.line && record.line <= end),
    });
  }
  return sections;
}

function recordsBetween(records, from, to) {
  return records.filter((record) => record.line > from && record.line <= to);
}

// --- values, fields, sections --------------------------------------------------

function stripWrapping(value, field, line, report, quirks) {
  let result = String(value).trim();
  if (result.length >= 2 && result.startsWith('`') && result.endsWith('`')) {
    result = result.slice(1, -1);
    quirks.push({ kind:'backticked_value', field, line, report });
  } else if (result.length >= 2
    && ((result.startsWith('"') && result.endsWith('"'))
      || (result.startsWith("'") && result.endsWith("'")))) {
    result = result.slice(1, -1);
    quirks.push({ kind:'quoted_value', field, line, report });
  }
  if (result.length >= 4 && result.startsWith('**') && result.endsWith('**')) {
    result = result.slice(2, -2);
    quirks.push({ kind:'bold_value', field, line, report });
  }
  return result;
}

function parseFields(header, known, reportIndex, quirks) {
  const fields = {};
  const fieldLines = {};
  for (const record of header) {
    if (record.inFence) continue;
    const match = FIELD_RE.exec(record.text);
    if (!match) continue;
    const field = match[1];
    if (!known.includes(field)) {
      quirks.push({ kind:'unknown_field', field, value:match[2], line:record.line, report:reportIndex });
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(fields, field)) {
      quirks.push({ kind:'duplicate_field', field, line:record.line, report:reportIndex });
      continue;
    }
    fields[field] = stripWrapping(match[2], field, record.line, reportIndex, quirks);
    fieldLines[field] = record.line;
  }
  return { fields, fieldLines };
}

function findSection(sections, name) {
  const key = normalizeName(name);
  return sections.find((section) => section.name === key) ?? null;
}

function requireSection(sections, name, reportIndex, missing, quirks) {
  const section = findSection(sections, name);
  if (section === null) {
    missing.push({ kind:'section', name, line:null, report:reportIndex });
    return null;
  }
  if (section.raw !== name) {
    quirks.push({ kind:'section_heading_variant', value:section.rawLine, line:section.line, report:reportIndex });
  }
  return section;
}

function findBlockerSection(sections, reportIndex, quirks) {
  const section = sections.find((candidate) => candidate.name.startsWith('blocker')) ?? null;
  if (section !== null && section.raw.trim() !== 'Blocker') {
    quirks.push({ kind:'blocker_heading_variant', value:section.rawLine, line:section.line, report:reportIndex });
  }
  return section;
}

function requireEnum(fields, fieldLines, field, allow, reportIndex, missing, invalid) {
  if (!Object.prototype.hasOwnProperty.call(fields, field)) {
    missing.push({ kind:'field', name:field, line:null, report:reportIndex });
    return null;
  }
  const value = fields[field];
  if (!allow.includes(value)) {
    invalid.push({ field, value, allow:[...allow], line:fieldLines[field] ?? null, report:reportIndex });
    return null;
  }
  return value;
}

function requireAttempt(fields, fieldLines, iteration, reportIndex, missing, invalid, consistency) {
  if (!Object.prototype.hasOwnProperty.call(fields, 'attempt')) {
    missing.push({ kind:'field', name:'attempt', line:null, report:reportIndex });
    return;
  }
  const value = fields.attempt;
  if (!/^r\d+$/.test(value)) {
    invalid.push({ field:'attempt', value, allow:['r<N>'], line:fieldLines.attempt ?? null, report:reportIndex });
    return;
  }
  if (iteration !== null && value !== `r${iteration}`) {
    consistency.push({
      kind:'attempt_mismatch',
      detail:`attempt ${value} != file r${iteration}`,
      line:fieldLines.attempt ?? null,
      report:reportIndex,
    });
  }
}

function requireTaskField(fields, fieldLines, task, reportIndex, missing, consistency) {
  if (!Object.prototype.hasOwnProperty.call(fields, 'task')) {
    missing.push({ kind:'field', name:'task', line:null, report:reportIndex });
    return;
  }
  if (task !== null && fields.task !== task) {
    consistency.push({
      kind:'task_mismatch',
      detail:`task ${fields.task} != --task ${task}`,
      line:fieldLines.task ?? null,
      report:reportIndex,
    });
  }
}

// --- label items and rule 5 ----------------------------------------------------

function parseLabelItems(body) {
  const items = [];
  let current = null;
  const flush = () => {
    if (current !== null) items.push(current);
    current = null;
  };
  for (const record of body) {
    if (record.inFence) {
      if (current !== null) current.text += `\n${record.text}`;
      continue;
    }
    const bullet = BULLET_RE.exec(record.text);
    if (bullet) {
      flush();
      current = { text:bullet[1], line:record.line };
      continue;
    }
    if (/^\s*#{1,6}\s/.test(record.text)) {
      flush();
      continue;
    }
    if (current !== null) {
      if (record.text.trim() !== '') current.text += ` ${record.text.trim()}`;
      continue;
    }
    if (record.text.trim() === '') continue;
    const field = LOOSE_FIELD_RE.exec(record.text);
    if (field) {
      current = { text:`${field[1]}: ${field[2]}`, line:record.line };
      flush();
    }
  }
  flush();
  return items.map((item) => {
    const label = LABEL_RE.exec(item.text);
    if (!label) return { key:null, label:null, value:item.text.trim(), line:item.line };
    return {
      key:label[1].trim().toLowerCase().replace(/\s+/g, ' '),
      label:label[1].trim(),
      value:label[2].trim(),
      line:item.line,
    };
  }).filter((item) => item.key !== null);
}

function labelMap(body, reportIndex, quirks) {
  const map = new Map();
  for (const item of parseLabelItems(body)) {
    if (map.has(item.key)) {
      quirks.push({ kind:'duplicate_label', label:item.label, line:item.line, report:reportIndex });
      continue;
    }
    map.set(item.key, item);
  }
  return map;
}

function extractToken(text, name) {
  const expression = new RegExp(name + '\\s*:\\s*(?:`([^`]*)`|([^;\\n]+))', 'i');
  const match = expression.exec(text);
  if (!match) return null;
  const value = (match[1] !== undefined ? match[1] : match[2]).trim();
  return value === '' ? null : value;
}

function parseNa(value) {
  const match = /^\s*N\/?A\b([\s\S]*)$/i.exec(value);
  if (!match) return null;
  const reason = match[1].replace(/^[\s.,;:—–-]+/, '').trim();
  return { reason };
}

function rule5Check({ section, label, successClaim, reportIndex, evidence, notVerified, quirks }) {
  if (section === null) return;
  const items = labelMap(section.body, reportIndex, quirks ?? []);
  const item = items.get(label.toLowerCase());
  if (item === undefined) {
    if (successClaim) {
      notVerified.push({ kind:'no_evidence_claim', label, detail:`- ${label}: missing`, line:section.line, report:reportIndex });
    } else {
      notVerified.push({ kind:'marker_missing', label, line:section.line, report:reportIndex });
    }
    return;
  }
  const na = parseNa(item.value);
  if (na !== null) {
    notVerified.push({ kind:'na', label, line:item.line, report:reportIndex });
    if (na.reason === '') {
      notVerified.push({ kind:'na_without_reason', label, line:item.line, report:reportIndex });
    }
    return;
  }
  const buildExitCode = extractToken(item.value, 'buildExitCode');
  const buildEvidence = extractToken(item.value, 'buildEvidence');
  if (buildExitCode !== null && buildEvidence !== null) {
    evidence.push({
      section:section.raw,
      label,
      buildExitCode,
      buildEvidence,
      line:item.line,
      report:reportIndex,
    });
    return;
  }
  const detail = `- ${label}: ${item.value}`;
  if (successClaim) {
    notVerified.push({ kind:'no_evidence_claim', label, detail, line:item.line, report:reportIndex });
    return;
  }
  notVerified.push({
    kind:buildExitCode === null && buildEvidence === null ? 'marker_missing' : 'partial_evidence',
    label,
    detail,
    line:item.line,
    report:reportIndex,
  });
}

function advisoryLabels(section, labels, reportIndex, notVerified, quirks) {
  if (section === null) return;
  const items = labelMap(section.body, reportIndex, quirks ?? []);
  for (const label of labels) {
    if (!items.has(label.toLowerCase())) {
      notVerified.push({ kind:'item_missing', label, line:null, report:reportIndex });
    }
  }
}

// --- blocker -------------------------------------------------------------------

function parseBlocker(section, reportIndex, quirks) {
  const parsed = {};
  for (const record of section.body) {
    if (record.inFence) continue;
    const text = record.text.replace(/^\s*[-*+]\s+/, '');
    const match = LOOSE_FIELD_RE.exec(text);
    if (!match) continue;
    const field = match[1];
    if (!['category', 'description', 'evidence'].includes(field)) {
      quirks.push({ kind:'unknown_blocker_field', field, line:record.line, report:reportIndex });
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(parsed, field)) {
      quirks.push({ kind:'duplicate_blocker_field', field, line:record.line, report:reportIndex });
      continue;
    }
    parsed[field] = {
      value:stripWrapping(match[2], field, record.line, reportIndex, quirks),
      line:record.line,
    };
  }
  return parsed;
}

function isEmptyValue(value) {
  return value.trim() === '' || value.trim() === '-';
}

function validateBlocker({ section, required, reportIndex, missing, invalid, blockers, quirks }) {
  if (section === null) {
    if (required) missing.push({ kind:'section', name:'Blocker', line:null, report:reportIndex });
    return;
  }
  const parsed = parseBlocker(section, reportIndex, quirks);
  const entry = {
    category:parsed.category?.value ?? null,
    description:parsed.description?.value ?? null,
    evidence:parsed.evidence?.value ?? null,
    line:parsed.category?.line ?? section.line,
    report:reportIndex,
  };
  blockers.push(entry);
  if (!required) return;
  for (const field of ['category', 'description', 'evidence']) {
    if (!Object.prototype.hasOwnProperty.call(parsed, field)) {
      missing.push({ kind:'field', name:field, section:'Blocker', line:null, report:reportIndex });
      continue;
    }
    if (isEmptyValue(parsed[field].value)) {
      invalid.push({
        field,
        value:parsed[field].value,
        allow:field === 'category' ? [...BLOCKER_CATEGORIES] : undefined,
        reason:'empty_value',
        line:parsed[field].line,
        report:reportIndex,
      });
      continue;
    }
    if (field === 'category' && !BLOCKER_CATEGORIES.includes(parsed[field].value)) {
      invalid.push({
        field,
        value:parsed[field].value,
        allow:[...BLOCKER_CATEGORIES],
        line:parsed[field].line,
        report:reportIndex,
      });
    }
  }
}

// --- role validators -----------------------------------------------------------

function validateCoder(ctx) {
  const { fields, fieldLines, iteration, sections, reportIndex } = ctx;
  const { missing, invalid, consistency, quirks, blockers, evidence, notVerified } = ctx;
  const status = requireEnum(fields, fieldLines, 'status', ['done', 'failed', 'blocked'],
    reportIndex, missing, invalid);
  requireAttempt(fields, fieldLines, iteration, reportIndex, missing, invalid, consistency);
  for (const name of SECTION_NAMES.coder) {
    requireSection(sections, name, reportIndex, missing, quirks);
  }
  const verified = findSection(sections, 'Verified');
  const successClaim = status === 'done';
  rule5Check({
    section:verified, label:'Tests', successClaim, reportIndex, evidence, notVerified, quirks,
  });
  rule5Check({
    section:verified, label:'Checks', successClaim, reportIndex, evidence, notVerified, quirks,
  });
  const blocker = findBlockerSection(sections, reportIndex, quirks);
  validateBlocker({
    section:blocker, required:status === 'blocked', reportIndex, missing, invalid, blockers, quirks,
  });
}

function validateReviewer(ctx) {
  const { fields, fieldLines, iteration, task, sections, reportIndex } = ctx;
  const { missing, invalid, consistency, quirks, blockers, notVerified } = ctx;
  requireEnum(fields, fieldLines, 'verdict', ['pass', 'rework', 'blocked'],
    reportIndex, missing, invalid);
  requireTaskField(fields, fieldLines, task, reportIndex, missing, consistency);
  requireAttempt(fields, fieldLines, iteration, reportIndex, missing, invalid, consistency);
  for (const name of SECTION_NAMES.reviewer) {
    requireSection(sections, name, reportIndex, missing, quirks);
  }
  advisoryLabels(findSection(sections, 'Checked'), PROSE_LABELS.reviewer, reportIndex, notVerified, quirks);
  const blocker = findBlockerSection(sections, reportIndex, quirks);
  validateBlocker({
    section:blocker, required:fields.verdict === 'blocked', reportIndex, missing, invalid, blockers, quirks,
  });
}

function validateQa(ctx) {
  const { fields, fieldLines, iteration, sections, reportIndex } = ctx;
  const { missing, invalid, consistency, quirks, blockers, evidence, notVerified } = ctx;
  const verdict = requireEnum(fields, fieldLines, 'verdict', ['pass', 'fail'],
    reportIndex, missing, invalid);
  if (!Object.prototype.hasOwnProperty.call(fields, 'gate_round')) {
    missing.push({ kind:'field', name:'gate_round', line:null, report:reportIndex });
  } else if (!/^(0|[1-9]\d*)$/.test(fields.gate_round) || Number(fields.gate_round) < 1) {
    invalid.push({
      field:'gate_round',
      value:fields.gate_round,
      allow:['<int >= 1>'],
      line:fieldLines.gate_round ?? null,
      report:reportIndex,
    });
  } else if (iteration !== null && Number(fields.gate_round) !== iteration) {
    consistency.push({
      kind:'gate_round_mismatch',
      detail:`gate_round ${fields.gate_round} != file r${iteration}`,
      line:fieldLines.gate_round ?? null,
      report:reportIndex,
    });
  }
  for (const name of SECTION_NAMES.qa) {
    requireSection(sections, name, reportIndex, missing, quirks);
  }
  advisoryLabels(findSection(sections, 'Checked'), PROSE_LABELS.qa, reportIndex, notVerified, quirks);
  const checked = findSection(sections, 'Checked');
  rule5Check({
    section:checked, label:'Regressions', successClaim:verdict === 'pass', reportIndex, evidence, notVerified, quirks,
  });
  const blocker = findBlockerSection(sections, reportIndex, quirks);
  validateBlocker({
    section:blocker, required:false, reportIndex, missing, invalid, blockers, quirks,
  });
}

function validateGateReviewer(ctx) {
  const { fields, fieldLines, sections, reportIndex } = ctx;
  const { missing, invalid, quirks, blockers } = ctx;
  requireEnum(fields, fieldLines, 'verdict', ['pass', 'fail'], reportIndex, missing, invalid);
  for (const name of SECTION_NAMES['gate-reviewer']) {
    requireSection(sections, name, reportIndex, missing, quirks);
  }
  const blocker = findBlockerSection(sections, reportIndex, quirks);
  validateBlocker({
    section:blocker, required:false, reportIndex, missing, invalid, blockers, quirks,
  });
}

function validateIntegration(ctx) {
  const { fields, fieldLines, task, sections, reportIndex } = ctx;
  const { missing, invalid, consistency, quirks, blockers, evidence, notVerified } = ctx;
  const status = requireEnum(fields, fieldLines, 'status', ['resolved', 'unresolved'],
    reportIndex, missing, invalid);
  requireTaskField(fields, fieldLines, task, reportIndex, missing, consistency);
  for (const name of SECTION_NAMES.integration) {
    requireSection(sections, name, reportIndex, missing, quirks);
  }
  const resolution = findSection(sections, 'Resolution');
  if (status === 'resolved') {
    if (resolution === null) {
      missing.push({ kind:'section', name:'Resolution', line:null, report:reportIndex });
    }
  } else if (status === 'unresolved' && resolution !== null) {
    consistency.push({
      kind:'resolution_unexpected',
      detail:'Resolution section present with status unresolved',
      line:resolution.line,
      report:reportIndex,
    });
  }
  const verified = findSection(sections, 'Verified');
  rule5Check({
    section:verified, label:'Tests', successClaim:status === 'resolved', reportIndex, evidence, notVerified, quirks,
  });
  const blocker = findBlockerSection(sections, reportIndex, quirks);
  validateBlocker({
    section:blocker, required:status === 'unresolved', reportIndex, missing, invalid, blockers, quirks,
  });
}

function changeTokenIsValid(value) {
  const text = value.trim();
  return RESET_CHANGE_TOKENS.some((token) => text === token
    || (text.startsWith(token) && /^[\s([{.,;:!?—–-]/.test(text.slice(token.length, token.length + 1))));
}

function validateReset(ctx) {
  const { fields, fieldLines, iteration, task, sections, reportIndex } = ctx;
  const { missing, invalid, consistency, quirks } = ctx;
  requireTaskField(fields, fieldLines, task, reportIndex, missing, consistency);
  if (!Object.prototype.hasOwnProperty.call(fields, 'iteration')) {
    missing.push({ kind:'field', name:'iteration', line:null, report:reportIndex });
  } else if (!/^(0|[1-9]\d*)$/.test(fields.iteration) || Number(fields.iteration) < 1) {
    invalid.push({
      field:'iteration',
      value:fields.iteration,
      allow:['<int>'],
      line:fieldLines.iteration ?? null,
      report:reportIndex,
    });
  } else if (iteration !== null && Number(fields.iteration) !== iteration) {
    consistency.push({
      kind:'iteration_mismatch',
      detail:`iteration ${fields.iteration} != file r${iteration}`,
      line:fieldLines.iteration ?? null,
      report:reportIndex,
    });
  }
  requireEnum(fields, fieldLines, 'reset_number', ['1', '2'], reportIndex, missing, invalid);
  for (const name of SECTION_NAMES.reset) {
    requireSection(sections, name, reportIndex, missing, quirks);
  }

  const newApproach = findSection(sections, 'New approach');
  if (newApproach !== null) {
    const items = labelMap(newApproach.body, reportIndex, quirks);
    const change = items.get('change');
    if (change === undefined) {
      missing.push({ kind:'item', name:'Change', section:'New approach', line:null, report:reportIndex });
    } else if (!changeTokenIsValid(change.value)) {
      invalid.push({
        field:'Change',
        value:change.value,
        allow:[...RESET_CHANGE_TOKENS],
        line:change.line,
        report:reportIndex,
      });
    }
  }

  const authority = findSection(sections, 'Authority');
  if (authority !== null) {
    const items = labelMap(authority.body, reportIndex, quirks);
    const within = items.get('within planner authority');
    if (within === undefined) {
      missing.push({
        kind:'item', name:'Within Planner authority', section:'Authority', line:null, report:reportIndex,
      });
    } else if (within.value !== 'yes' && within.value !== 'no') {
      invalid.push({
        field:'Within Planner authority',
        value:within.value,
        allow:['yes', 'no'],
        line:within.line,
        report:reportIndex,
      });
    }
    const change = items.get('requires a task-statement change');
    if (change === undefined) {
      missing.push({
        kind:'item',
        name:'Requires a task-statement change',
        section:'Authority',
        line:null,
        report:reportIndex,
      });
    } else if (change.value !== 'yes' && change.value !== 'no') {
      invalid.push({
        field:'Requires a task-statement change',
        value:change.value,
        allow:['yes', 'no'],
        line:change.line,
        report:reportIndex,
      });
    } else if (change.value === 'yes') {
      consistency.push({
        kind:'plan_blocker_required',
        detail:'Requires a task-statement change: yes -> PLAN blocker escalation',
        line:change.line,
        report:reportIndex,
        advisory:true,
      });
    }
  }
}

const VALIDATORS = Object.freeze({
  coder:validateCoder,
  reviewer:validateReviewer,
  qa:validateQa,
  'gate-reviewer':validateGateReviewer,
  integration:validateIntegration,
  reset:validateReset,
});

// --- public entry --------------------------------------------------------------

function recoveryForInvalid() {
  return {
    kind:'infra_retry',
    retries_left:2,
    runbook:'Record the report as not verified and route the blocker; re-dispatch the role '
      + 'while budget.max_infra_retries allows (cap default 2), otherwise escalate to the user.',
  };
}

/**
 * Validate one report text.
 *
 * Input: { text, role, task = null, iteration = null }.
 * Output: the report-check verdict without command/plan/file fields.
 */
export function validateReport({ text, role, task = null, iteration = null }) {
  if (!REPORT_ROLES.includes(role)) {
    throw new TypeError(`unknown report role: ${String(role)}`);
  }
  const records = scanLines(String(text));
  const headings = collectHeadings(records);
  const reports = collectReports(headings, records);

  const result = {
    present:true,
    report_count:reports.length,
    report_line:reports[0]?.start ?? null,
    valid:false,
    fields:role === 'integration' ? [] : {},
    missing:[],
    invalid_values:[],
    consistency:[],
    blockers:[],
    evidence:[],
    not_verified:[],
    quirks:[],
  };

  if (reports.length === 0) {
    result.missing.push({ kind:'section', name:'Report', line:null, report:null });
    result.recovery = recoveryForInvalid();
    return result;
  }

  if (role !== 'integration' && reports.length > 1) {
    for (const extra of reports.slice(1)) {
      result.consistency.push({
        kind:'duplicate_report',
        detail:`role ${role} allows one ## Report section`,
        line:extra.start,
        report:extra.index,
      });
    }
  }

  const selected = role === 'integration' ? reports : reports.slice(0, 1);
  for (const report of selected) {
    if (report.heading.raw.trim() !== '## Report') {
      result.quirks.push({
        kind:'report_heading_variant',
        value:report.heading.raw.trim(),
        line:report.start,
        report:report.index,
      });
    }
    const sections = collectSections(report, records, headings);
    const firstSection = sections.find((section) => section.level >= 3);
    const headerEnd = firstSection ? firstSection.line - 1 : report.end;
    const header = recordsBetween(records, report.start, headerEnd);
    const { fields, fieldLines } = parseFields(header, FIELDS_BY_ROLE[role], report.index, result.quirks);
    const ctx = {
      fields,
      fieldLines,
      task,
      iteration,
      sections,
      reportIndex:report.index,
      missing:result.missing,
      invalid:result.invalid_values,
      consistency:result.consistency,
      quirks:result.quirks,
      blockers:result.blockers,
      evidence:result.evidence,
      notVerified:result.not_verified,
    };
    VALIDATORS[role](ctx);
    if (role === 'integration') result.fields.push({ report:report.index, ...fields });
    else result.fields = fields;
  }

  if (role === 'coder') {
    const titles = headings.filter((heading) => heading.level === 1);
    if (titles.length === 0) {
      result.missing.push({ kind:'title', name:'# <ID> coder r<N>', line:null, report:1 });
    } else if (!titles.some((heading) => /coder\s+r\d+/i.test(heading.text))) {
      result.quirks.push({
        kind:'title_variant',
        value:titles[0].raw,
        line:titles[0].line,
        report:1,
      });
    }
  }

  const advisoryConsistency = result.consistency.every((entry) => entry.advisory === true);
  result.valid = result.report_count >= 1
    && result.missing.length === 0
    && result.invalid_values.length === 0
    && advisoryConsistency
    && !result.not_verified.some((entry) => entry.kind === 'no_evidence_claim');
  if (!result.valid) result.recovery = recoveryForInvalid();
  return result;
}

/** Build the present:false verdict for a missing report file. */
export function absentReport() {
  return {
    present:false,
    report_count:0,
    report_line:null,
    valid:false,
    fields:{},
    missing:[{ kind:'file', name:'report', line:null, report:null }],
    invalid_values:[],
    consistency:[],
    blockers:[],
    evidence:[],
    not_verified:[],
    quirks:[],
    recovery:{
      kind:'user_action',
      runbook:'Create the report file at the expected path, then run report-check again.',
    },
  };
}
