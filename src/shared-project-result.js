import { createHash } from 'node:crypto';
import { canonical } from './canon.js';
import { runChecks, validateChecks } from './checks.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const hex = /^[a-f0-9]{64}$/;
const fail = code => Object.assign(new Error(code), {code, status:409});

export function prepareResultStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS shared_submissions (
    assignment TEXT NOT NULL, sha256 TEXT NOT NULL, client TEXT NOT NULL, seat TEXT NOT NULL,
    session TEXT NOT NULL, packet TEXT NOT NULL, PRIMARY KEY(assignment,sha256));
    CREATE TABLE IF NOT EXISTS shared_results (
    assignment TEXT PRIMARY KEY, receipt TEXT NOT NULL, text TEXT NOT NULL);`);
}

// Only host-owned configuration selects the input, successor and fixed checks. The
// Connector independently supplies the current writer seat, revision and source file.
export function continuedAssignment(spec, context, binding, files) {
  if (spec == null) return null;
  if (!spec || !['codex','claude'].includes(spec.from) || !['codex','claude'].includes(spec.to) ||
      spec.from === spec.to || typeof spec.assignment !== 'string' || !spec.assignment.trim() ||
      spec.assignment.length > 4000 || !hex.test(spec.revision) || !hex.test(spec.binding) ||
      !hex.test(spec.sourceSha256) || typeof spec.path !== 'string' || typeof spec.toSeat !== 'string' || !spec.toSeat)
    throw fail('PROJECT_CONTINUATION_INVALID');
  if (spec.binding !== binding || spec.revision !== context.project.revision ||
      spec.toSeat !== context.work.writer || !files.some(file => file.path === spec.path)) return null;
  const sourceBinding=spec.sourceBinding ?? binding;
  if (sourceBinding !== binding) {
    const h=spec.sourceHistory;
    if (!hex.test(sourceBinding) || !h || h.workspace !== context.source.workspace || !hex.test(h.revision) ||
        !h.bindings || !Array.isArray(h.artifacts) || !h.artifacts.some(a => a.path === spec.path) ||
        sourceBinding !== sha(JSON.stringify([h.workspace,context.project.task_id,h.revision,h.bindings,h.artifacts])))
      throw fail('PROJECT_SOURCE_HISTORY_INVALID');
  }
  let checks;
  try { checks=validateChecks(spec.checks); } catch { throw fail('PROJECT_CONTINUATION_INVALID'); }
  if (!checks.length) throw fail('PROJECT_CONTINUATION_INVALID');
  const grant = {binding, revision:spec.revision, from:spec.from, to:spec.to, toSeat:spec.toSeat,
    path:spec.path, sourceBinding, sourceSha256:spec.sourceSha256, assignment:spec.assignment, checks};
  return {...grant,assignmentId:sha(canonical(grant))};
}

export function verifiedDraft(db, binding, path, sha256) {
  const row=db.prepare('SELECT path,sha256,text FROM drafts WHERE binding=? AND path=? AND sha256=?').get(binding,path,sha256);
  if (!row || sha(row.text) !== sha256) throw fail('PROJECT_DRAFT_UNAVAILABLE');
  return row;
}

export function recordSubmission(db, grant, client, seat, session, packet, hash) {
  db.prepare(`INSERT OR IGNORE INTO shared_submissions(assignment,sha256,client,seat,session,packet)
    VALUES (?,?,?,?,?,?)`).run(grant.assignmentId,hash,client,seat,session,packet);
}

export function checkedSubmissions(db, grant) {
  if (!grant) return [];
  return db.prepare('SELECT client,sha256 FROM shared_submissions WHERE assignment=? ORDER BY rowid')
    .all(grant.assignmentId).map(row => {
      const file=verifiedDraft(db,grant.binding,grant.path,row.sha256);
      return {client:row.client,path:grant.path,sha256:file.sha256,checks:runChecks(grant.checks,file.text),accepted:false};
    });
}

function verifiedResult(record) {
  const receipt=JSON.parse(record.receipt);
  const {receiptId,...content}=receipt;
  if (sha(canonical(content)) !== receiptId || receipt.assignmentId !== record.assignment ||
      receipt.sha256 !== sha(record.text)) throw fail('PROJECT_RECEIPT_INVALID');
  return {path:receipt.path,sha256:receipt.sha256,text:record.text,receipt};
}

export function readAccepted(db, grant) {
  if (!grant) return null;
  const record=db.prepare('SELECT assignment,text,receipt FROM shared_results WHERE assignment=?').get(grant.assignmentId);
  if (!record) return null;
  const result=verifiedResult(record);
  if (result.path!==grant.path) throw fail('PROJECT_RECEIPT_INVALID');
  return result;
}

// The owner may revisit completed work within the currently authenticated workspace
// and project, including receipts that predate owner-authored assignments.
const scopedResults = `SELECT assignment,text,receipt FROM shared_results
  WHERE json_extract(receipt,'$.workspace')=? AND json_extract(receipt,'$.taskId')=?`;

export function readResultById(db,context,id) {
  if (typeof id!=='string' || !hex.test(id)) return null;
  const record=db.prepare(scopedResults+" AND json_extract(receipt,'$.receiptId')=?")
    .get(context.source.workspace,context.project.task_id,id);
  return record ? verifiedResult(record) : null;
}

export function previousResultSummaries(db,context,grant) {
  const records=db.prepare(scopedResults+' AND assignment!=? ORDER BY rowid DESC')
    .all(context.source.workspace,context.project.task_id,grant?.assignmentId ?? '');
  return records.map(row=>{
    const {receiptId,path,sha256,assignment,acceptedAt,completedAt,decisionSource}=verifiedResult(row).receipt;
    return {receiptId,path,sha256,assignment,decisionSource,...(completedAt?{completedAt}:{acceptedAt})};
  });
}

// One durable record holds both bytes and receipt. Repeated or concurrent approval
// of the same output reopens the original record, including its original timestamp.
export function acceptSubmission(db, grant, context, sha256, automaticApproval=null) {
  const approved=readAccepted(db,grant);
  if (approved) {
    if (approved.sha256 !== sha256) throw fail('PROJECT_RESULT_ALREADY_ACCEPTED');
    return approved;
  }
  const step=db.prepare('SELECT client,seat,session,packet FROM shared_submissions WHERE assignment=? AND sha256=?')
    .get(grant.assignmentId,sha256);
  if (!step || step.client !== grant.to || step.seat !== grant.toSeat) throw fail('PROJECT_SUCCESSOR_SUBMISSION_REQUIRED');
  const file=verifiedDraft(db,grant.binding,grant.path,sha256);
  const checks=runChecks(grant.checks,file.text);
  if (checks.status !== 'passed') {
    // Preserve the submitted bytes and failed checks; an automatic route cannot
    // grant an exception or issue a successful completion receipt for this file.
    if (automaticApproval) return null;
    throw fail('PROJECT_CHECKS_NOT_PASSED');
  }
  const now=new Date().toISOString();
  const content={
    format:automaticApproval?'spiralmesh.shared-project.checked-result.v1':'spiralmesh.shared-project.result.v1',
    taskId:context.project.task_id,workspace:context.source.workspace,
    revision:grant.revision,assignmentId:grant.assignmentId,assignment:grant.assignment,binding:grant.binding,
    path:file.path,sha256,bytes:Buffer.byteLength(file.text),sourceSha256:grant.sourceSha256,sourceBinding:grant.sourceBinding,
    sourceClientDesignatedByOwner:grant.from,successor:step.client,writerSeat:step.seat,successorSession:step.session,
    packetAtSubmission:step.packet,criteria:grant.checks,checks,
    ...(automaticApproval
      ? {decision:'checks_passed',decisionSource:'automatic-checks',completedAt:now,automaticHandoff:automaticApproval}
      : {decision:'accepted',decisionSource:'local_owner',acceptedAt:now})
  };
  const receipt={...content,receiptId:sha(canonical(content))};
  db.prepare('INSERT OR IGNORE INTO shared_results(assignment,receipt,text) VALUES (?,?,?)')
    .run(grant.assignmentId,JSON.stringify(receipt),file.text);
  const result=readAccepted(db,grant);
  if (result.sha256 !== sha256) throw fail('PROJECT_RESULT_ALREADY_ACCEPTED');
  return result;
}
