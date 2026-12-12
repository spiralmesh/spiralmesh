// Every refusal carries one code from this fixed list, so tests and screens can rely on exact codes.

export const CODES = Object.freeze([
  'NOT_A_PERSON', 'NOT_AN_APPROVER', 'NOT_A_RUN_SEAT', 'NO_SUCH_RUN', 'NO_SUCH_STEP', 'NO_SUCH_APPROVAL',
  'BAD_PLAN', 'BAD_SEAT', 'BAD_STEP', 'BAD_TOOL', 'BAD_CHECK', 'BAD_HANDOFF', 'BAD_DISSENT', 'BAD_CONTEXT',
  'BAD_TARGET', 'BAD_OUTCOME',
  'RUN_STOPPED', 'RUN_CLOSED', 'RUN_HELD', 'NOT_HELD', 'PLAN_NOT_APPROVED',
  'STEP_NOT_PENDING', 'STEP_NOT_DONE', 'STEP_NOT_FAILED', 'STEP_NOT_UNCERTAIN', 'STEP_CHANGED', 'EDIT_NEEDS_PERSON',
  'NOT_ASSIGNED_SEAT', 'SEAT_LACKS_TOOL', 'NO_EXECUTOR', 'NO_SUCH_ACTION',
  'TOOL_MISSING', 'TOOL_CHANGED', 'TOOL_NOT_REVIEWED',
  'APPROVAL_NOT_NEEDED', 'APPROVAL_NOT_PENDING', 'APPROVAL_REFUSED', 'REFUSAL_STANDS', 'APPROVAL_EXPIRED',
  'APPROVAL_STALE', 'APPROVAL_USED', 'APPROVAL_REQUIRED',
  'CAP_REACHED',
  'SAME_SEAT_BUILDER_CHECKER', 'CHECKER_NOT_INDEPENDENT', 'CHECK_WRONG_EVIDENCE',
  'STEPS_NOT_FINISHED', 'CLOSE_WITHOUT_CHECK', 'CLOSE_WITH_FAILED_CHECK',
  'UNLABELED_CLAIM', 'CLAIM_WITHOUT_SOURCE',
]);

export class Refused extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'Refused';
    this.code = code;
    this.detail = detail ?? null;
  }
}

export function refuse(code, detail) {
  if (!CODES.includes(code)) throw new Error('UNKNOWN_REFUSAL_CODE ' + code);
  throw new Refused(code, detail);
}
