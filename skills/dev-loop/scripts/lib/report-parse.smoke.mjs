#!/usr/bin/env node
/**
 * Smoke test for scripts/lib/report-parse.mjs.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-4.md, section 6.1 (A1-A14) and
 * section 10.7. Pure fixtures: no filesystem writes, no CLI.
 *
 * Run: node scripts/lib/report-parse.smoke.mjs
 */

import { check, finish } from './smoke-harness.mjs';
import {
  BLOCKER_CATEGORIES, REPORT_ROLES, validateReport,
} from './report-parse.mjs';

const TEST_EVIDENCE = 'npm test; buildExitCode: 0; buildEvidence: 12 tests completed, 0 failed';
const CHECK_EVIDENCE = 'lint; buildExitCode: 0; buildEvidence: BUILD SUCCESSFUL';

function coderReport({
  title = '# T1 coder r1',
  status = 'done',
  attempt = 'r1',
  implemented = true,
  verified = true,
  changes = true,
  deviations = true,
  risks = true,
  tests = `- Tests: ${TEST_EVIDENCE}`,
  checks = `- Checks: ${CHECK_EVIDENCE}`,
  blocker = null,
} = {}) {
  const lines = [];
  if (title !== null) lines.push(title, '');
  lines.push('## Report');
  if (status !== null) lines.push(`status: ${status}`);
  if (attempt !== null) lines.push(`attempt: ${attempt}`);
  lines.push('');
  if (implemented) lines.push('### What was implemented', 'Implemented.', '');
  if (verified) {
    lines.push('### Verified');
    if (tests !== null) lines.push(tests);
    if (checks !== null) lines.push(checks);
    lines.push('');
  }
  if (changes) lines.push('### Changes', '- Files: a.js', '- Branch: exec/T1-r1', '');
  if (deviations) lines.push('### Deviations from task.md', 'N/A', '');
  if (risks) lines.push('### Risks and assumptions', 'N/A', '');
  if (blocker !== null) lines.push('### Blocker', blocker, '');
  return lines.join('\n') + (lines.length ? '\n' : '');
}

function reviewerReport({
  heading = '## Report',
  verdict = 'pass',
  task = 'T1',
  attempt = 'r1',
  checked = true,
  remarks = true,
  labels = true,
  blocker = null,
} = {}) {
  const lines = [heading];
  if (verdict !== null) lines.push(`verdict: ${verdict}`);
  if (task !== null) lines.push(`task: ${task}`);
  if (attempt !== null) lines.push(`attempt: ${attempt}`);
  lines.push('');
  if (checked) {
    lines.push('### Checked');
    if (labels) {
      lines.push('- Requirements: met', '- Acceptance criteria: met', '- Quality: ok', '- Tests: sufficient');
    }
    lines.push('');
  }
  if (remarks) {
    lines.push('### Remarks', '| # | Severity | Location | Description |', '|---|---|---|---|', '');
  }
  if (blocker !== null) lines.push('### Blocker', blocker, '');
  return lines.join('\n') + '\n';
}

function qaReport({
  verdict = 'pass',
  gateRound = '1',
  checked = true,
  remarks = true,
  labels = true,
  regressions = `- Regressions: ${TEST_EVIDENCE}`,
} = {}) {
  const lines = ['## Report'];
  if (verdict !== null) lines.push(`verdict: ${verdict}`);
  if (gateRound !== null) lines.push(`gate_round: ${gateRound}`);
  lines.push('');
  if (checked) {
    lines.push('### Checked');
    if (labels) {
      lines.push('- Task-statement acceptance criteria: met',
        '- Usage scenarios: checked', '- Integration behavior: checked');
    }
    if (regressions !== null) lines.push(regressions);
    lines.push('');
  }
  if (remarks) {
    lines.push('### Remarks', '| # | Severity | Area | Description | Reproduction |', '|---|---|---|---|---|', '');
  }
  return lines.join('\n') + '\n';
}

function gateReviewerReport({
  verdict = 'pass',
  task = null,
  attempt = null,
  checked = true,
  remarks = true,
} = {}) {
  const lines = ['## Report'];
  if (verdict !== null) lines.push(`verdict: ${verdict}`);
  if (task !== null) lines.push(`task: ${task}`);
  if (attempt !== null) lines.push(`attempt: ${attempt}`);
  lines.push('');
  if (checked) lines.push('### Checked', '- Integration changes: checked', '');
  if (remarks) lines.push('### Remarks', '| # | Severity | Location | Description |', '|---|---|---|---|', '');
  return lines.join('\n') + '\n';
}

function integrationReport({
  status = 'resolved',
  task = 'T1',
  conflict = true,
  resolution = true,
  verified = true,
  tests = `- Tests: ${TEST_EVIDENCE}`,
  blocker = null,
} = {}) {
  const lines = ['## Report'];
  if (status !== null) lines.push(`status: ${status}`);
  if (task !== null) lines.push(`task: ${task}`);
  lines.push('');
  if (conflict) lines.push('### Conflict', '- Description: overlapping edits', '- Sides: T1, T2', '');
  if (resolution) lines.push('### Resolution', '- Decision: keep both', '- Commits: abc123', '');
  if (verified) {
    lines.push('### Verified');
    if (tests !== null) lines.push(tests);
    lines.push('');
  }
  if (blocker !== null) lines.push('### Blocker', blocker, '');
  return lines.join('\n') + '\n';
}

function resetReport({
  task = 'T1',
  iteration = '1',
  resetNumber = '1',
  analysis = true,
  newApproach = true,
  authority = true,
  change = 'approach',
  within = 'yes',
  requiresChange = 'no',
} = {}) {
  const lines = ['## Report'];
  if (task !== null) lines.push(`task: ${task}`);
  if (iteration !== null) lines.push(`iteration: ${iteration}`);
  if (resetNumber !== null) lines.push(`reset_number: ${resetNumber}`);
  lines.push('');
  if (analysis) lines.push('### Analysis of failures', '- r1: tests red', '');
  if (newApproach) {
    lines.push('### New approach');
    if (change !== null) lines.push(`- Change: ${change}`);
    lines.push('- Rationale: previous approach is stuck', '');
  }
  if (authority) {
    lines.push('### Authority');
    if (within !== null) lines.push(`- Within Planner authority: ${within}`);
    if (requiresChange !== null) lines.push(`- Requires a task-statement change: ${requiresChange}`);
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

function run(text, role, { task = 'T1', iteration = 1 } = {}) {
  return validateReport({ text, role, task, iteration });
}

function hasEntry(entries, predicate) {
  return entries.some(predicate);
}

// === A1. coder happy ==========================================================
{
  const result = run(coderReport(), 'coder');
  check('A1 coder happy: valid, two evidence entries, no missing/not_verified/quirks',
    result.valid === true && result.evidence.length === 2
    && result.missing.length === 0 && result.invalid_values.length === 0
    && result.consistency.length === 0 && result.not_verified.length === 0
    && result.quirks.length === 0,
    JSON.stringify(result));
}

// === A2. coder failed without rule-5 triples ==================================
{
  const result = run(coderReport({ status:'failed', tests:null, checks:null }), 'coder');
  const markerMissing = result.not_verified.filter((entry) => entry.kind === 'marker_missing');
  check('A2 coder failed without triples: valid, marker_missing x2 advisory',
    result.valid === true && markerMissing.length === 2
    && markerMissing.every((entry) => ['Tests', 'Checks'].includes(entry.label)),
    JSON.stringify(result));
}

// === A3. blocked with/without Blocker =========================================
{
  const blocker = 'category: EXTERNAL\ndescription: no repository access\nevidence: HTTP 403';
  const withBlocker = run(coderReport({ status:'blocked', blocker }), 'coder');
  check('A3 blocked with a correct Blocker: valid, blocker parsed',
    withBlocker.valid === true && withBlocker.blockers.length === 1
    && withBlocker.blockers[0].category === 'EXTERNAL',
    JSON.stringify(withBlocker));
  const without = run(coderReport({ status:'blocked' }), 'coder');
  check('A3 blocked without Blocker: missing section Blocker, invalid',
    without.valid === false
    && hasEntry(without.missing, (entry) => entry.kind === 'section' && entry.name === 'Blocker'),
    JSON.stringify(without));
}

// === A4. every required field and section missing =============================
{
  for (const field of ['status', 'attempt']) {
    const options = { [field]:null };
    const result = run(coderReport(options), 'coder');
    check(`A4 coder without ${field}: missing field, invalid`,
      result.valid === false
      && hasEntry(result.missing, (entry) => entry.kind === 'field' && entry.name === field),
      JSON.stringify(result));
  }
  const sections = [
    ['implemented', 'What was implemented'],
    ['verified', 'Verified'],
    ['changes', 'Changes'],
    ['deviations', 'Deviations from task.md'],
    ['risks', 'Risks and assumptions'],
  ];
  for (const [flag, name] of sections) {
    const result = run(coderReport({ [flag]:false }), 'coder');
    check(`A4 coder without section ${name}: missing section, invalid`,
      result.valid === false
      && hasEntry(result.missing, (entry) => entry.kind === 'section' && entry.name === name),
      JSON.stringify(result));
  }
}

// === A5. enum garbage =========================================================
{
  for (const value of ['DONE', 'in-progress']) {
    const result = run(coderReport({ status:value }), 'coder');
    check(`A5 coder status ${value}: invalid_values with allow list`,
      result.valid === false
      && hasEntry(result.invalid_values, (entry) => entry.field === 'status'
        && entry.value === value && entry.allow.includes('done')),
      JSON.stringify(result));
  }
  for (const value of ['2', 'r']) {
    const result = run(coderReport({ attempt:value }), 'coder');
    check(`A5 coder attempt ${value}: invalid_values`,
      result.valid === false
      && hasEntry(result.invalid_values, (entry) => entry.field === 'attempt' && entry.value === value),
      JSON.stringify(result));
  }
}

// === A6. rule-5 halves ========================================================
{
  for (const tests of ['- Tests: npm test; buildExitCode: 0', '- Tests: npm test; buildEvidence: BUILD SUCCESSFUL']) {
    const done = run(coderReport({ tests }), 'coder');
    check(`A6 done with a half of the pair: no_evidence_claim invalid (${tests.slice(0, 25)})`,
      done.valid === false
      && hasEntry(done.not_verified, (entry) => entry.kind === 'no_evidence_claim' && entry.label === 'Tests'),
      JSON.stringify(done));
    const failed = run(coderReport({ status:'failed', tests }), 'coder');
    check(`A6 failed with a half of the pair: not_verified, still valid (${tests.slice(0, 25)})`,
      failed.valid === true
      && hasEntry(failed.not_verified, (entry) => entry.kind === 'partial_evidence' && entry.label === 'Tests'),
      JSON.stringify(failed));
  }
}

// === A7. N/A with and without a reason =======================================
{
  const withReason = run(coderReport({ tests:'- Tests: N/A — no runnable tests in this repository' }), 'coder');
  check('A7 N/A with a reason: na advisory, no na_without_reason, valid',
    withReason.valid === true
    && hasEntry(withReason.not_verified, (entry) => entry.kind === 'na' && entry.label === 'Tests')
    && !hasEntry(withReason.not_verified, (entry) => entry.kind === 'na_without_reason'),
    JSON.stringify(withReason));
  const withoutReason = run(coderReport({ tests:'- Tests: N/A' }), 'coder');
  check('A7 N/A without a reason: na + na_without_reason, valid',
    withoutReason.valid === true
    && hasEntry(withoutReason.not_verified, (entry) => entry.kind === 'na')
    && hasEntry(withoutReason.not_verified, (entry) => entry.kind === 'na_without_reason'),
    JSON.stringify(withoutReason));
}

// === A8. reviewer =============================================================
{
  const pass = run(reviewerReport(), 'reviewer');
  check('A8 reviewer pass with an empty Remarks table: valid',
    pass.valid === true && pass.fields.verdict === 'pass', JSON.stringify(pass));

  const rework = run(reviewerReport({ verdict:'rework' }), 'reviewer');
  check('A8 reviewer rework: valid', rework.valid === true, JSON.stringify(rework));

  const blocker = 'category: REVIEW\ndescription: broken contract\nevidence: line 12';
  const blocked = run(reviewerReport({ verdict:'blocked', blocker }), 'reviewer');
  check('A8 reviewer blocked with Blocker: valid, blocker parsed',
    blocked.valid === true && blocked.blockers.length === 1
    && blocked.blockers[0].category === 'REVIEW', JSON.stringify(blocked));

  const blockedWithout = run(reviewerReport({ verdict:'blocked' }), 'reviewer');
  check('A8 reviewer blocked without Blocker: missing section Blocker',
    blockedWithout.valid === false
    && hasEntry(blockedWithout.missing, (entry) => entry.kind === 'section' && entry.name === 'Blocker'),
    JSON.stringify(blockedWithout));

  const garbage = run(reviewerReport({ verdict:'PASS' }), 'reviewer');
  check('A8 reviewer garbage verdict: invalid_values',
    garbage.valid === false
    && hasEntry(garbage.invalid_values, (entry) => entry.field === 'verdict' && entry.value === 'PASS'),
    JSON.stringify(garbage));

  const mismatch = run(reviewerReport({ task:'T2' }), 'reviewer', { task:'T1' });
  check('A8 reviewer task mismatch: consistency task_mismatch',
    mismatch.valid === false
    && hasEntry(mismatch.consistency, (entry) => entry.kind === 'task_mismatch'),
    JSON.stringify(mismatch));
}

// === A9. QA ===================================================================
{
  const pass = run(qaReport(), 'qa');
  check('A9 QA pass with Regressions evidence: valid',
    pass.valid === true && pass.evidence.length === 1, JSON.stringify(pass));

  const fail = run(qaReport({ verdict:'fail', regressions:null }), 'qa');
  check('A9 QA fail without Regressions: valid, marker_missing advisory',
    fail.valid === true
    && hasEntry(fail.not_verified, (entry) => entry.kind === 'marker_missing' && entry.label === 'Regressions'),
    JSON.stringify(fail));

  const missingRound = run(qaReport({ gateRound:null }), 'qa');
  check('A9 QA without gate_round: missing field',
    missingRound.valid === false
    && hasEntry(missingRound.missing, (entry) => entry.kind === 'field' && entry.name === 'gate_round'),
    JSON.stringify(missingRound));

  const badRound = run(qaReport({ gateRound:'abc' }), 'qa');
  check('A9 QA gate_round non-number: invalid_values',
    badRound.valid === false
    && hasEntry(badRound.invalid_values, (entry) => entry.field === 'gate_round'),
    JSON.stringify(badRound));

  const roundMismatch = run(qaReport({ gateRound:'2' }), 'qa', { iteration:1 });
  check('A9 QA gate_round != file: consistency',
    roundMismatch.valid === false
    && hasEntry(roundMismatch.consistency, (entry) => entry.kind === 'gate_round_mismatch'),
    JSON.stringify(roundMismatch));

  const noEvidence = run(qaReport({ regressions:null }), 'qa');
  check('A9 QA pass without Regressions: no_evidence_claim invalid',
    noEvidence.valid === false
    && hasEntry(noEvidence.not_verified, (entry) => entry.kind === 'no_evidence_claim'
      && entry.label === 'Regressions'),
    JSON.stringify(noEvidence));
}

// === A10. Gate Reviewer =======================================================
{
  const minimum = run(gateReviewerReport(), 'gate-reviewer');
  check('A10 gate-reviewer minimum (verdict + Checked + Remarks): valid',
    minimum.valid === true && minimum.missing.length === 0, JSON.stringify(minimum));

  const optional = run(gateReviewerReport({ task:'T1', attempt:'r1' }), 'gate-reviewer');
  check('A10 gate-reviewer with optional task/attempt: parsed, valid',
    optional.valid === true && optional.fields.task === 'T1' && optional.fields.attempt === 'r1',
    JSON.stringify(optional));
}

// === A11. integration =========================================================
{
  const resolved = run(integrationReport(), 'integration');
  check('A11 integration resolved: valid, one report',
    resolved.valid === true && resolved.report_count === 1
    && Array.isArray(resolved.fields) && resolved.fields[0].report === 1,
    JSON.stringify(resolved));

  const withoutResolution = run(integrationReport({ resolution:false }), 'integration');
  check('A11 resolved without Resolution: missing section',
    withoutResolution.valid === false
    && hasEntry(withoutResolution.missing, (entry) => entry.kind === 'section' && entry.name === 'Resolution'),
    JSON.stringify(withoutResolution));

  const unresolvedWithoutBlocker = run(integrationReport({ status:'unresolved', resolution:false }), 'integration');
  check('A11 unresolved without Blocker: missing section',
    unresolvedWithoutBlocker.valid === false
    && hasEntry(unresolvedWithoutBlocker.missing, (entry) => entry.kind === 'section' && entry.name === 'Blocker'),
    JSON.stringify(unresolvedWithoutBlocker));

  const incompleteBlocker = run(integrationReport({
    status:'unresolved', resolution:false, blocker:'category: PLAN\ndescription: plan gap',
  }), 'integration');
  check('A11 Blocker without category/evidence where category is present: missing evidence only',
    incompleteBlocker.valid === false
    && hasEntry(incompleteBlocker.missing, (entry) => entry.kind === 'field' && entry.name === 'evidence'),
    JSON.stringify(incompleteBlocker));

  const missingCategory = run(integrationReport({
    status:'unresolved', resolution:false, blocker:'description: plan gap\nevidence: plan.md line 4',
  }), 'integration');
  check('A11 Blocker without category: missing category',
    missingCategory.valid === false
    && hasEntry(missingCategory.missing, (entry) => entry.kind === 'field' && entry.name === 'category'),
    JSON.stringify(missingCategory));

  const resolutionUnexpected = run(integrationReport({ status:'unresolved', blocker:'category: PLAN\ndescription: gap\nevidence: fact' }), 'integration');
  check('A11 unresolved with Resolution: consistency resolution_unexpected',
    resolutionUnexpected.valid === false
    && hasEntry(resolutionUnexpected.consistency, (entry) => entry.kind === 'resolution_unexpected'),
    JSON.stringify(resolutionUnexpected));

  const two = run(integrationReport() + integrationReport(), 'integration');
  check('A11 two re-entry sections: both valid, per-report attribution',
    two.valid === true && two.report_count === 2
    && two.fields.length === 2 && two.fields[1].report === 2
    && two.evidence.length === 2
    && two.evidence[0].report === 1 && two.evidence[1].report === 2,
    JSON.stringify(two));

  const oneBroken = run(integrationReport() + integrationReport({ conflict:false }), 'integration');
  check('A11 one broken re-entry: invalid with report:2 attribution',
    oneBroken.valid === false
    && hasEntry(oneBroken.missing, (entry) => entry.report === 2 && entry.name === 'Conflict'),
    JSON.stringify(oneBroken));
}

// === A12. reset ===============================================================
{
  const happy = run(resetReport(), 'reset');
  check('A12 reset happy: valid', happy.valid === true, JSON.stringify(happy));

  const badIteration = run(resetReport({ iteration:'x' }), 'reset');
  check('A12 reset iteration garbage: invalid_values',
    badIteration.valid === false
    && hasEntry(badIteration.invalid_values, (entry) => entry.field === 'iteration'),
    JSON.stringify(badIteration));

  const badResetNumber = run(resetReport({ resetNumber:'3' }), 'reset');
  check('A12 reset_number garbage: invalid_values',
    badResetNumber.valid === false
    && hasEntry(badResetNumber.invalid_values, (entry) => entry.field === 'reset_number'),
    JSON.stringify(badResetNumber));

  const badChange = run(resetReport({ change:'refactor' }), 'reset');
  check('A12 Change enum garbage: invalid_values',
    badChange.valid === false
    && hasEntry(badChange.invalid_values, (entry) => entry.field === 'Change'),
    JSON.stringify(badChange));

  const annotated = run(resetReport({ change:'decomposition (split T1)' }), 'reset');
  check('A12 Change with an annotation (10.5): valid',
    annotated.valid === true, JSON.stringify(annotated));

  const requiresChange = run(resetReport({ requiresChange:'yes' }), 'reset');
  check('A12 Requires-change yes: advisory plan_blocker_required, still valid',
    requiresChange.valid === true
    && hasEntry(requiresChange.consistency, (entry) => entry.kind === 'plan_blocker_required'
      && entry.advisory === true),
    JSON.stringify(requiresChange));

  const taskMismatch = run(resetReport({ task:'T2' }), 'reset', { task:'T1' });
  check('A12 reset task mismatch: consistency',
    taskMismatch.valid === false
    && hasEntry(taskMismatch.consistency, (entry) => entry.kind === 'task_mismatch'),
    JSON.stringify(taskMismatch));
}

// === A13. report format =======================================================
{
  const absent = run('# T1 coder r1\n\nNo report here.\n', 'coder');
  check('A13 no ## Report: report_count 0, missing section, invalid',
    absent.report_count === 0 && absent.valid === false
    && hasEntry(absent.missing, (entry) => entry.kind === 'section' && entry.name === 'Report'),
    JSON.stringify(absent));

  const duplicate = run(reviewerReport() + reviewerReport(), 'reviewer');
  check('A13 duplicate Report for reviewer: invalid duplicate_report consistency',
    duplicate.report_count === 2 && duplicate.valid === false
    && hasEntry(duplicate.consistency, (entry) => entry.kind === 'duplicate_report'),
    JSON.stringify(duplicate));

  const fenced = '```markdown\n## Report\nverdict: pass\n```\n\n' + reviewerReport();
  const fencedResult = run(fenced, 'reviewer');
  check('A13 ## Report inside a fence is not a duplicate: valid, report_count 1',
    fencedResult.valid === true && fencedResult.report_count === 1, JSON.stringify(fencedResult));

  const spaced = run(reviewerReport({ heading:'##  Report' }), 'reviewer');
  check('A13 ##  Report: tolerated with a quirk, valid',
    spaced.valid === true
    && hasEntry(spaced.quirks, (entry) => entry.kind === 'report_heading_variant'),
    JSON.stringify(spaced));

  const blockerVariant = run(coderReport({
    status:'blocked',
    blocker:'category: PLAN\ndescription: plan gap\nevidence: plan.md line 4',
  }).replace('### Blocker', '### Blocker (if blocked)'), 'coder');
  check('A13 ### Blocker (if blocked): accepted with a quirk, valid',
    blockerVariant.valid === true
    && hasEntry(blockerVariant.quirks, (entry) => entry.kind === 'blocker_heading_variant'),
    JSON.stringify(blockerVariant));

  const crlf = `\uFEFF${coderReport().replace(/\n/g, '\r\n')}`;
  const bom = run(crlf, 'coder');
  check('A13 BOM + CRLF: valid', bom.valid === true, JSON.stringify(bom));
}

// === A14. Blocker validation ==================================================
{
  const badCategory = run(coderReport({
    status:'blocked',
    blocker:'category: PROCESS\ndescription: gap\nevidence: fact',
  }), 'coder');
  check('A14 Blocker category outside the union: invalid_values with the union',
    badCategory.valid === false
    && hasEntry(badCategory.invalid_values, (entry) => entry.field === 'category'
      && entry.value === 'PROCESS'
      && BLOCKER_CATEGORIES.every((category) => entry.allow.includes(category))),
    JSON.stringify(badCategory));

  const noCategory = run(coderReport({
    status:'blocked',
    blocker:'description: gap\nevidence: fact',
  }), 'coder');
  check('A14 Blocker without category: missing field',
    noCategory.valid === false
    && hasEntry(noCategory.missing, (entry) => entry.kind === 'field' && entry.name === 'category'),
    JSON.stringify(noCategory));

  const emptyDescription = run(coderReport({
    status:'blocked',
    blocker:'category: PLAN\ndescription: -\nevidence: fact',
  }), 'coder');
  check('A14 Blocker description "-": invalid empty_value',
    emptyDescription.valid === false
    && hasEntry(emptyDescription.invalid_values, (entry) => entry.field === 'description'
      && entry.reason === 'empty_value'),
    JSON.stringify(emptyDescription));

  const emptyEvidence = run(coderReport({
    status:'blocked',
    blocker:'category: PLAN\ndescription: gap\nevidence:',
  }), 'coder');
  check('A14 Blocker empty evidence: invalid empty_value',
    emptyEvidence.valid === false
    && hasEntry(emptyEvidence.invalid_values, (entry) => entry.field === 'evidence'
      && entry.reason === 'empty_value'),
    JSON.stringify(emptyEvidence));
}

// === Role surface =============================================================
{
  check('roles: all six report roles are known',
    REPORT_ROLES.length === 6 && ['coder', 'reviewer', 'qa', 'gate-reviewer', 'integration', 'reset']
      .every((role) => REPORT_ROLES.includes(role)));
  check('roles: blocker union matches section 10',
    JSON.stringify(BLOCKER_CATEGORIES) === JSON.stringify(['IMPLEMENTATION', 'REVIEW', 'PLAN', 'EXTERNAL']));
}

finish();
