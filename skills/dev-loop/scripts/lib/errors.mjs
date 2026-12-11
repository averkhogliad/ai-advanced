/**
 * errors.mjs — error contract of the Dev Loop library layer.
 *
 * Contract: docs/plans/dev-loop-scripts-stage-0.md, section 3.1.
 * Exit-code mapping follows the plan decision D3: 0 ok, 2 refusal/guard,
 * 3 failure, 4 malformed input. This hierarchy is for the lib modules of
 * stages 1-7; the existing `Refused` interface of dev-loop-fs.mjs stays as is.
 */

export const KINDS = Object.freeze({
  REFUSED: 'refused',
  FAILURE: 'failure',
  MALFORMED: 'malformed',
});

export const EXIT = Object.freeze({
  OK: 0,
  REFUSED: 2,
  FAILURE: 3,
  MALFORMED: 4,
});

/**
 * kind: 'refused'   — a guard/condition stopped the operation; nothing changed (exit 2)
 *       'failure'   — a started operation broke (exit 3)
 *       'malformed' — input does not match a known format (exit 4)
 * reason: machine-readable code (`bad_indent`, `duplicate_key`, `version_unknown`, ...).
 * detail: human-readable explanation.
 */
export class ScriptError extends Error {
  constructor(kind, reason, detail = '') {
    super(`${reason}: ${detail}`);
    this.name = 'ScriptError';
    this.kind = kind;
    this.reason = reason;
    this.detail = detail;
  }
}

export function isScriptError(err) {
  return err instanceof ScriptError;
}

/** kind -> exit code (REFUSED -> 2, FAILURE -> 3, MALFORMED -> 4; anything else -> 3). */
export function exitCodeOf(kindOrError) {
  const kind = typeof kindOrError === 'string'
    ? kindOrError
    : (kindOrError && typeof kindOrError === 'object' ? kindOrError.kind : undefined);
  switch (kind) {
    case KINDS.REFUSED: return EXIT.REFUSED;
    case KINDS.MALFORMED: return EXIT.MALFORMED;
    case KINDS.FAILURE: return EXIT.FAILURE;
    default: return EXIT.FAILURE;
  }
}
