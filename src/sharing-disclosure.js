// Private storage only. Reconstruct a selection from signed events, never from a report label or a cached task.
import { canonical, receiptProblem } from './share-proof.js';

export function signedHistory(db, share, view, key) {
  const events = view?.events;
  if (!Array.isArray(events) || events.length !== share.revision || view.status?.project !== share.remote ||
      view.status?.revision !== share.revision) return null;
  const rows = db.prepare('SELECT * FROM share_receipts WHERE remote = ? ORDER BY revision').all(share.remote);
  if (rows.length !== events.length) return null;
  let previous = 'GENESIS';
  for (let i=0; i<events.length; i++) {
    const e=events[i], row=rows[i];
    const q={v:1,op:e.op,project:share.remote,operation:e.operation,expected:i,data:e.data};
    if (e.revision!==i+1 || row.revision!==e.revision || e.operation!==row.operation || e.seat!==row.seat ||
        row.op!==e.op) return null;
    const receipt=JSON.parse(row.receipt), saved=JSON.parse(row.request);
    if (canonical(q)!==canonical(saved) && !(row.own && ['contribute','correct','quarantine'].includes(e.op) &&
        Object.keys(e.data).join(',')==='content_hash' && canonical({...q,data:saved.data})===canonical(saved) &&
        !receiptProblem(receipt,saved,{seat:e.seat,app:e.app,key,previous}))) return null;
    if (row.hash!==receipt.receipt_hash || receiptProblem(receipt,q,{seat:e.seat,app:e.app,key,previous})) return null;
    previous=row.hash;
  }
  return events;
}

// C2.1 one-recipient release. One explicitly retained corrected reissue may outlive a refusal of the work.
// A release is information only. It cannot clear a work hold, start a task, or approve a decision.
export function released(events, source, decision) {
  const w=source.data;
  const author=source.seat, target=w.release_to;
  if (source.op!=='report'||w.kind!=='finding'||!target||author===target || !decision?.approval_ref ||
      ![w.decision,w.decision+1].includes(decision.revision)) return false;
  const before=events.slice(0,source.revision-1);
  const old=before[w.assignment-1];
  if (!old || old.op!=='assign'||old.data.task!==w.task||old.data.seat!==author||old.data.decision!==w.decision) return false;
  if (!before.some(e=>e.op==='respond'&&e.seat===target&&e.data.choice==='accept') ||
      !before.some(e=>e.seat===author&&e.op==='report'&&e.data.assignment===w.assignment&&e.data.kind==='accept')) return false;
  const initial=before.findLast(e=>e.op==='decision')?.data;
  if (initial?.approval_ref!==decision.approval_ref || initial?.plan_revision!==decision.plan_revision) return false;
  let reissued=0, accepted=true;
  for(const e of events.slice(source.revision)){
    const d=e.data;
    if (e.op==='control' || (e.op==='revoke'&&[author,target].includes(d.seat)) ||
        (e.op==='withdraw_summary'&&d.excerpt_revision===source.revision) ||
        (e.op==='decision'&&d.approval_ref!==initial.approval_ref)) return false;
    if(d.task!==w.task) continue;
    if(e.op==='milestone'&&d.kind==='finished')return false;
    if(e.op==='assign'){
      if(reissued || w.handoff_context!==true || d.seat!==author || d.action!==old.data.action ||
         d.decision!==w.decision+1) return false;
      reissued=e.revision;accepted=false;
    }
    if(e.op==='report'){
      if(d.kind==='finding')return false;
      if(reissued&&e.seat===author&&d.assignment===reissued&&d.kind==='accept')accepted=true;
      if(d.kind==='decline'&&(!reissued||!accepted))return false;
    }
  }
  return accepted;
}
