import {createHash} from 'node:crypto';
import {canonical} from './canon.js';
import {validateChecks} from './checks.js';
import {checkedSubmissions, readAccepted, verifiedDraft} from './shared-project-result.js';

const fail = (code,status=409) => Object.assign(new Error(code),{code,status});
const hex = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');

export function prepareOwnerAssignments(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS shared_owner_assignments (
    base TEXT NOT NULL, previous TEXT NOT NULL, id TEXT NOT NULL UNIQUE,
    instruction TEXT NOT NULL, checks TEXT NOT NULL, PRIMARY KEY (base,previous)
  )`);
}

function authoredGrant(base, previous, assignment, checks) {
  const {assignmentId, ...scope} = base;
  const grant = {...scope, previousAssignmentId:previous, assignment, checks};
  return {...grant, assignmentId:digest(grant)};
}

// The host grant determines the source, writer, seat and revision on every read.
// A changed or withdrawn host grant cannot inherit tasks from the previous grant.
export function currentOwnerAssignment(db,base) {
  if (!base) return null;
  const row = db.prepare('SELECT previous,id,instruction,checks FROM shared_owner_assignments WHERE base=? ORDER BY rowid DESC LIMIT 1')
    .get(base.assignmentId);
  if (!row) return base;
  const grant = authoredGrant(base,row.previous,row.instruction,JSON.parse(row.checks));
  if (grant.assignmentId!==row.id) throw fail('PROJECT_ASSIGNMENT_INVALID');
  return grant;
}

function failedSubmission(db,grant) {
  if (!grant || !db.prepare('SELECT 1 FROM shared_auto_approvals WHERE assignment=?').get(grant.assignmentId)) return null;
  const submitted=checkedSubmissions(db,grant);
  return submitted.length===1 && submitted[0].checks.status==='failed' ? submitted[0] : null;
}

// A failed check has no successful receipt. Keep the exact scoped proposal and
// evidence available when a person assigns revised work after that failure.
export function previousFailedAssignments(db,base,current) {
  if (!base) return [];
  const rows=db.prepare(`SELECT a.*,p.approval_id FROM shared_owner_assignments a
    JOIN shared_auto_approvals p ON p.assignment=a.id
    WHERE a.base=? AND a.id!=? AND EXISTS (SELECT 1 FROM shared_submissions s WHERE s.assignment=a.id)
      AND NOT EXISTS (SELECT 1 FROM shared_results r WHERE r.assignment=a.id) ORDER BY a.rowid DESC`)
    .all(base.assignmentId,current?.assignmentId ?? '');
  return rows.flatMap(row=>{
    const grant=authoredGrant(base,row.previous,row.instruction,JSON.parse(row.checks));
    if (grant.assignmentId!==row.id) throw fail('PROJECT_ASSIGNMENT_INVALID');
    const failure=failedSubmission(db,grant);
    if (!failure) return [];
    const {text}=verifiedDraft(db,grant.binding,grant.path,failure.sha256);
    return [{assignmentId:grant.assignmentId,approvalId:row.approval_id,assignment:grant.assignment,
      path:grant.path,sha256:failure.sha256,checks:failure.checks,text}];
  });
}

export function assignmentInput(body) {
  if (!body || Object.keys(body).sort().join(',')!=='assignment,checks,path,previousAssignmentId,revision,sourceSha256,to' ||
      body.to!=='codex' || ![body.previousAssignmentId,body.revision,body.sourceSha256].every(v=>typeof v==='string' && hex.test(v)) ||
      typeof body.path!=='string' || typeof body.assignment!=='string' || !body.assignment.trim() ||
      !body.assignment.isWellFormed() || body.assignment.length>4000 || !Array.isArray(body.checks) ||
      !body.checks.length || body.checks.length>20 || !body.checks.some(c=>c?.kind==='contains'))
    throw fail('INVALID_PROJECT_ASSIGNMENT',400);
  for (const c of body.checks) {
    if (!c || Object.keys(c).sort().join(',')!=='arg,id,kind' ||
        typeof c.id!=='string' || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(c.id) ||
        !['contains','not_contains'].includes(c.kind) || typeof c.arg!=='string' || !c.arg.trim() || !c.arg.isWellFormed())
      throw fail('INVALID_PROJECT_ASSIGNMENT',400);
  }
  try { return {...body,assignment:body.assignment.trim(),checks:validateChecks(body.checks)}; }
  catch { throw fail('INVALID_PROJECT_ASSIGNMENT',400); }
}

// Caller holds BEGIN IMMEDIATE. Compare against the durable current assignment again,
// because separate owner tabs or processes may have read the same completed result.
export function saveOwnerAssignment(db,base,input) {
  const prior=currentOwnerAssignment(db,base);
  if (!prior || prior.from!=='claude' || prior.to!==input.to || prior.path!==input.path ||
      prior.sourceSha256!==input.sourceSha256 || prior.revision!==input.revision || prior.assignmentId!==input.previousAssignmentId)
    throw fail('PROJECT_CHANGED_REOPEN');
  if (!readAccepted(db,prior)) {
    if (!failedSubmission(db,prior)) throw fail('PROJECT_PREVIOUS_RESULT_REQUIRED');
    if (prior.assignment===input.assignment && canonical(prior.checks)===canonical(input.checks))
      throw fail('PROJECT_REVISED_TASK_REQUIRED');
  }
  const grant=authoredGrant(base,prior.assignmentId,input.assignment,input.checks);
  db.prepare('INSERT INTO shared_owner_assignments (base,previous,id,instruction,checks) VALUES (?,?,?,?,?)')
    .run(base.assignmentId,prior.assignmentId,grant.assignmentId,grant.assignment,JSON.stringify(grant.checks));
  return {assignmentId:grant.assignmentId};
}
