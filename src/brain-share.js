// OI-0146, item 6 (Tally): Share with my AI partners. One SPIRALMESH project, shared through the Connector by the frozen
// oi-0146/1 contract (Codex's contract.md, sha256 63772411...). The PC stays the source of work and decisions; the
// Connector keeps a limited copy that each partner sees only in part. Nothing is shared until the owner turns sharing on
// for a project and confirms a preview of the exact data and of who will see it, and each later item is previewed and
// confirmed the same way, except a milestone of a handed-off task, which mirrors a real event on an assignment its holder
// accepted (Codex, RMSG-06ac9ad6), and the hold mirror: a hold SPIRALMESH made on a task this desktop handed out goes as a
// concern on that task's action, and the owner's lift as its resolve (7a with C1). A partner's report is information: it
// changes no decision, task, file, permission or Stop, and nothing here starts any work.
//
// What goes out goes in order, one write at a time, after a status read that carries no payload: controls first, then
// content, and content only while sharing is active (Stop and a lapsed window hold it until the owner resumes). A write
// is bound to the epoch, decision, assignment, audience and revision it was confirmed on. When the revision moved, it
// goes on top of the owner's own later writes only; a partner's update in between means the owner looks again, never a
// silent rebase. A write whose answer was lost is looked up by its operation before anything else is sent.
//
// The store of this module (share.sqlite, beside the brain's store in its private folder, never inside it) keeps the
// signed Connector receipts apart from the brain's local receipts, each one checked against the pinned Connector key and
// chained to the one before. transport is the only way out: call(tool, input) gives the reply, or throws an Error whose
// code is one of the contract's codes (a refusal: nothing was written), or any other error (unknown: the write may or
// may not have been written). Without a transport and a pinned key nothing can travel, and the screen says so.
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { privateDirectory } from './terminal-bridge.js';
import { canonical, isId, receiptProblem, shareText, SHARE_CONTRACT } from './share-proof.js';
import { released, signedHistory } from './sharing-disclosure.js';

export const SHARE_CODES = Object.freeze(['NOT_FOUND', 'INVALID', 'STALE', 'CONFLICT', 'PAUSED', 'RESTRICTED', 'UNAVAILABLE', 'LIMIT']);
export const SHARE_ROLES = Object.freeze(['worker', 'reviewer']);
// Exact sentences, never assembled from a project or a partner's notes.
const BRIEFS = Object.freeze([
  {
    "label": "Tea for Two (fictional recipe card)",
    "worker": "Draft a short fictional tea card for two people. Include the total water and number of tea bags.",
    "reviewer": "Independently check the fictional tea card for two against the shared serving sizes and tea bag count. Flag any mismatch."
  },
  {
    "label": "Short how-to guide",
    "worker": "Draft a short step-by-step guide from the instructions the owner chooses to share. Flag any missing steps.",
    "reviewer": "Independently compare a proposed how-to guide with the shared instructions. Flag missing steps and unclear wording."
  }
].map(b => Object.freeze(b)));
const offeredBrief = (role, brief) => SHARE_ROLES.includes(role) && BRIEFS.some(b => b[role] === brief);
// The milestones of a handed-off task, each sent only for a real event on the assignment its holder accepted.
export const SHARE_MILESTONES = Object.freeze(['approved', 'saved', 'checked', 'finished']);
// S2: the steps the app mirrors from real local events, in this order, each at most once per assignment. C1 checks
// neither the order nor a repeat (it takes both), so this desktop does. No approved goes: SPIRALMESH has no per-task
// approval to mirror (Codex, RMSG-35bb9bc0, Q3).
const CHAIN = Object.freeze(['saved', 'checked', 'finished']);
// Controls go before content. A stop, a resume, an off and a revoke each move the Connector's epoch (C1 projects.ts).
const CONTROLS = new Set(['create', 'control', 'revoke', 'renew']);
const EPOCH_MOVES = new Set(['create', 'control', 'revoke']);
// What the owner previews and confirms, as against the controls and the mirrors.
const CORTEX = new Set(['contribute','correct','quarantine']);
const CONTENT = new Set(['invite', 'decision', 'assign', ...CORTEX]);
// 7a with C1, the hold mirror (contract rule 4, "The host mirrors an action concern"; Codex, RMSG-bcb88f6d): a hold
// SPIRALMESH made on a task this desktop handed out goes as a concern on the action of that task, so the Connector refuses
// a milestone and a partner's progress or result on it while held; the owner's lift goes as its resolve. Each goes once,
// after the controls and before anything else, and Stop does not end it: it waits for the owner's resume. Only the kind
// travels, never an AI's words: the Connector shows its own neutral line for a concern, and LIFTED_LINE for a resolve.
const GUARDS = new Set(['concern', 'resolve']);
const HOLDING = Object.freeze(['missing_authorization', 'safety']);
const LIFTED_LINE = 'The owner lifted this hold on the PC.';
const LOCAL_TASK = /^T[1-9][0-9]?$/;
const LOCAL_PROJECT = /^P-[a-f0-9]{8}$/;
const SEAT_NAME = /^[A-Za-z0-9][A-Za-z0-9 -]{0,31}$/;
const OPEN = "('queued', 'unknown')";
const STALE_TRIES = 3;
const LEASE_MS = 30_000;
const opensLease = (op, data) => op === 'create' || op === 'renew' || (op === 'control' && data.mode === 'resume');
const fail = (code, status = 409) => Object.assign(new Error(code), { code, status });
const ours = error => typeof error?.code === 'string' && error.code.startsWith('SHARE_');
const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
const fresh = kind => kind + '_' + randomBytes(16).toString('hex');

const DDL = `
  CREATE TABLE IF NOT EXISTS shares (remote TEXT PRIMARY KEY, project TEXT NOT NULL, seat TEXT NOT NULL, app TEXT NOT NULL,
    state TEXT NOT NULL, epoch INTEGER NOT NULL, revision INTEGER NOT NULL, mode TEXT NOT NULL, until INTEGER NOT NULL,
    stop_revision INTEGER, decision INTEGER NOT NULL, view TEXT, at TEXT NOT NULL) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS shares_current ON shares(project) WHERE state <> 'ended';
  CREATE TABLE IF NOT EXISTS share_ids (remote TEXT NOT NULL, kind TEXT NOT NULL, local TEXT NOT NULL, id TEXT NOT NULL UNIQUE,
    PRIMARY KEY (remote, kind, local)) STRICT;
  CREATE TABLE IF NOT EXISTS share_names (remote TEXT NOT NULL, seat TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (remote, seat)) STRICT;
  CREATE TABLE IF NOT EXISTS share_outbox (operation TEXT PRIMARY KEY, remote TEXT NOT NULL, seq INTEGER NOT NULL, op TEXT NOT NULL,
    data TEXT NOT NULL, expected INTEGER NOT NULL, epoch INTEGER NOT NULL, decision INTEGER NOT NULL, assignment INTEGER,
    audience TEXT NOT NULL, preview TEXT, state TEXT NOT NULL, why TEXT, at TEXT NOT NULL, sent TEXT, done TEXT) STRICT;
  CREATE TABLE IF NOT EXISTS share_receipts (remote TEXT NOT NULL, revision INTEGER NOT NULL, operation TEXT NOT NULL UNIQUE,
    seat TEXT NOT NULL, op TEXT NOT NULL, request TEXT NOT NULL, receipt TEXT NOT NULL, hash TEXT NOT NULL, own INTEGER NOT NULL,
    at TEXT NOT NULL, PRIMARY KEY (remote, revision)) STRICT;
  CREATE TABLE IF NOT EXISTS share_marks (remote TEXT NOT NULL, seq INTEGER NOT NULL, mark INTEGER NOT NULL, PRIMARY KEY (remote, seq)) STRICT;
  CREATE TABLE IF NOT EXISTS share_mirrors (remote TEXT NOT NULL, assignment INTEGER NOT NULL, kind TEXT NOT NULL, event INTEGER NOT NULL,
    seq INTEGER NOT NULL, PRIMARY KEY (remote, assignment, kind)) STRICT;`;

// local (S2, src/server.js): the brain's own history, read only. local.mark() is the number of its newest event and
// local.events(project) the real events a handed-off task can mirror (src/brain-work.js milestoneEvents). Without it no
// mirror is ever due. local.intact(project) says whether the project's records still match their history
// (src/brain-integrity.js), and local.held(project) lists the tasks SPIRALMESH holds (7a). No step is due or sent
// while the records do not match; a held task is not handed out, and its steps wait until the owner lifts the hold.
// When the brain cannot say, the steps wait on this PC. local.holds(project) lists every hold with the lift that ended
// it (src/brain-work.js holds), for the hold mirror; without it, or from records that do not match, no concern and no
// resolve goes.
// seats (Q2, Codex RMSG-35bb9bc0, "Known seat only"): the partner seats this desktop already knows, [{ seat, name }], as
// a list or a function giving one, from the source the app is given (synthetic choices offline). An invitation goes
// only to one of them: no seat is learned from a view and no seat code is typed. Without a source none is known.
export function openShare(dataDir, { transport = null, key = null, now = () => new Date(), local = null, seats = null, hosted = false } = {}) {
  const db = new DatabaseSync(path.join(privateDirectory(dataDir, 'brain'), 'share.sqlite'));
  // Keep the same operator's working directory from being reopened under weaker
  // rehearsal / developer checks. Older local projects with no shared copy can opt
  // in. Never send a legacy or simulated project's identifiers to a hosted account.
  try {
    db.exec('BEGIN IMMEDIATE');
    const table = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    const marked = table('share_hosted_profile');
    if (marked && (!hosted || db.prepare('SELECT profile FROM share_hosted_profile').get()?.profile !== 'H1'))
      throw fail('SHARE_PROFILE_MISMATCH',403);
    if (hosted && !marked) {
      if (table('shares') && db.prepare('SELECT 1 FROM shares LIMIT 1').get()) throw fail('SHARE_PROFILE_MISMATCH',403);
      db.exec("CREATE TABLE share_hosted_profile(profile TEXT PRIMARY KEY CHECK(profile='H1')) STRICT;" +
        "INSERT INTO share_hosted_profile VALUES ('H1')");
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  db.exec(DDL);
  db.exec("CREATE TABLE IF NOT EXISTS share_plans (remote TEXT, plan INTEGER, receipt TEXT, alias TEXT UNIQUE, PRIMARY KEY(remote,plan)) STRICT;" +
    "CREATE TABLE IF NOT EXISTS share_confirmed (remote TEXT, seq INTEGER, binding TEXT, digest TEXT, PRIMARY KEY(remote,seq)) STRICT;" +
    "CREATE TABLE IF NOT EXISTS share_pauses (project TEXT PRIMARY KEY) STRICT;");
  const disconnected = project => Boolean(db.prepare('SELECT 1 FROM share_pauses WHERE project=?').get(project));
  const known = () => {
    const list = typeof seats === 'function' ? seats() : seats;
    return (Array.isArray(list) ? list : []).filter(k => isId('seat', k?.seat) && SEAT_NAME.test(k?.name ?? ''))
      .map(k => ({ seat: k.seat, name: k.name }));
  };
  const stamp = () => now().toISOString();
  const previews = new Map();
  const locks = new Map();
  // Hosted credentials and execution grants live only in this process. A reopened store is history.
  let session = null;
  const grants = new Map();
  const unreachable = new Set();
  const ready = () => Boolean(transport && key && (!hosted || (session && (!session.expiresAt || now().getTime() < session.expiresAt))));
  const matches = share => !hosted || (ready() && (!share || (share.seat === session.seat && share.app === session.app)));
  const hasGrant = share => {
    const grant = grants.get(share.remote);
    return Boolean(matches(share) && grant && grant.until > now().getTime() &&
      performance.now() < grant.deadline && !unreachable.has(share.remote));
  };
  function interrupt(remote) {
    grants.delete(remote);
    unreachable.add(remote);
    // A lost answer is looked up by operation. It must never become a fresh approval on reconnect.
    drop({ remote }, item => opensLease(item.op, JSON.parse(item.data)) || CONTENT.has(item.op), 'INTERRUPTED');
  }
  function setSession(next) {
    if (!hosted) throw fail('SHARE_OFF');
    if (next === session) return;
    previews.clear();
    grants.clear();
    for (const {remote} of db.prepare("SELECT remote FROM shares WHERE state <> 'ended'").all()) interrupt(remote);
    session = transport = key = seats = null;
    if (!next) return;
    if (!isId('seat', next.seat) || !/^a_[a-f0-9]{32}$/.test(next.app) || !next.shareKey ||
        typeof next.shareTransport?.call !== 'function') throw fail('SHARE_NOT_HOST', 403);
    session = next;
    transport = next.shareTransport;
    key = next.shareKey;
    seats = next.shareSeats;
  }
  const owner = actor => { if (actor !== 'owner') throw fail('SHARE_OWNER_ONLY', 403); };
  const current = project => db.prepare("SELECT * FROM shares WHERE project = ? AND state <> 'ended'").get(project) ??
    db.prepare('SELECT * FROM shares WHERE project = ? ORDER BY at DESC, rowid DESC LIMIT 1').get(project) ?? null;
  const reread = share => db.prepare('SELECT * FROM shares WHERE remote = ?').get(share.remote);
  const live = project => {
    const share = current(project);
    if (!share || share.state === 'ended') throw fail('SHARE_OFF');
    return share;
  };
  const viewOf = share => (share?.view ? JSON.parse(share.view) : null);
  // A refusal keeps its contract code; any other failure means the Connector could not be reached, or its answer was
  // lost: the write may or may not have been written.
  const call = async (tool, input) => {
    const start = session;
    try {
      if (hosted && (!ready() || (input.project && !matches(reread({remote:input.project})))))
        throw fail('SHARE_NOT_HOST', 403);
      if (input.project && db.prepare('SELECT 1 FROM shares JOIN share_pauses USING(project) WHERE remote=?').get(input.project))
        throw Error('Disconnected exercise');
      const result = await transport.call(tool, input);
      if (hosted && (start !== session || !ready())) throw Error('Session ended');
      return result;
    } catch (error) {
      if (hosted && input.project && start === session && (!SHARE_CODES.includes(error?.code) ||
          ['UNAVAILABLE', 'PAUSED', 'RESTRICTED'].includes(error.code))) interrupt(input.project);
      if (ours(error) && error.status) throw error;
      if (SHARE_CODES.includes(error?.code) && start === session) throw error;
      throw Object.assign(new Error('SHARE_UNREACHABLE'), { unreachable: true });
    }
  };
  // Sharing as this PC knows it: a Stop or an Off pressed here counts at once, before the Connector has it.
  const modeNow = share => {
    if (!share || share.state === 'ended' || share.state === 'ending') return 'off';
    if (share.state === 'stopping') return 'stop';
    return share.mode === 'active' && share.until * 1000 <= now().getTime() ? 'expired' : share.mode;
  };

  // The opaque id the Connector knows for a local task, the action of that task, a hold (its case) or the owner's lift
  // of it (its basis), made once per shared copy.
  function idFor(share, kind, local) {
    const row = db.prepare('SELECT id FROM share_ids WHERE remote = ? AND kind = ? AND local = ?').get(share.remote, kind, local);
    if (row) return row.id;
    const id = fresh(({ task: 't', case: 'c', basis: 'o' })[kind] ?? 'x');
    db.prepare('INSERT INTO share_ids (remote, kind, local, id) VALUES (?, ?, ?, ?)').run(share.remote, kind, local, id);
    return id;
  }
  // The same id when one was made, without making one.
  const idOf = (share, kind, local) => db.prepare('SELECT id FROM share_ids WHERE remote = ? AND kind = ? AND local = ?')
    .get(share.remote, kind, String(local))?.id ?? null;
  const localOf = (share, id) => db.prepare('SELECT local FROM share_ids WHERE remote = ? AND id = ?').get(share.remote, id)?.local ?? null;
  const nameOf = (share, seat) => db.prepare('SELECT name FROM share_names WHERE remote = ? AND seat = ?').get(share.remote, seat)?.name ?? null;
  const members = share => (viewOf(share)?.members ?? []).filter(m => m.role !== 'host').map(m =>
    hosted && m.state === 'invited' && Number.isSafeInteger(m.offer_until) && m.offer_until * 1000 <= now().getTime()
      ? {...m, state:'expired'} : m);
  // A seat whose revoke the owner confirmed counts as gone at once, before the Connector has the revoke.
  const revoking = (share, seat) => db.prepare(`SELECT data FROM share_outbox WHERE remote = ? AND op = 'revoke' AND state IN ${OPEN}`)
    .all(share.remote).some(row => JSON.parse(row.data).seat === seat);
  const active = (share, seat) => members(share).some(m => m.seat === seat && m.state === 'active') && !revoking(share, seat);
  // Q2: a seat this PC knows now. Nothing new goes to any other.
  const knows = seat => known().some(k => k.seat === seat);
  // S2 and 7a, as the brain says now. A record it cannot read counts as not matching, a hold it cannot read as held.
  const intact = project => { try { return local.intact(project) === true; } catch { return false; } };
  const holds = project => { try { const list = local.held(project); return Array.isArray(list) ? new Set(list) : null; } catch { return null; } };
  // Whether the brain holds this local task now: its records do not match, SPIRALMESH holds it (7a), or the brain cannot
  // say. Its steps then wait on this PC, and it is not handed out. A share opened without the brain's history asks nothing.
  function waits(project, task) {
    if (!local) return false;
    if (!intact(project)) return true;
    const held = holds(project);
    return !held || held.has(task);
  }
  const holderOf = (share, task) => (viewOf(share)?.tasks ?? []).find(t => t.task === task) ?? null;
  // The assignments whose finish this desktop wrote: only the host writes milestones, so its own receipts hold them all.
  const finishedOf = share => new Set(db.prepare("SELECT request FROM share_receipts WHERE remote = ? AND own = 1 AND op = 'milestone'")
    .all(share.remote).map(row => JSON.parse(row.request).data).filter(d => d.kind === 'finished').map(d => d.assignment));

  // S2. Each task this desktop handed out, by its newest assignment (an assignment is the revision of its assign write),
  // with the mark of the local history when the owner confirmed that handoff: only events after it are on that
  // assignment. A mark is kept by the place of the write in the queue, which a resend under a new operation keeps.
  function handed(share) {
    const latest = new Map();
    for (const row of db.prepare(`SELECT r.revision, r.request, m.mark FROM share_receipts r
      LEFT JOIN share_outbox o ON o.operation = r.operation LEFT JOIN share_marks m ON m.remote = o.remote AND m.seq = o.seq
      WHERE r.remote = ? AND r.own = 1 AND r.op = 'assign' ORDER BY r.revision`).all(share.remote)) {
      const data = JSON.parse(row.request).data;
      latest.set(data.task, { assignment: row.revision, task: data.task, decision: data.decision, mark: row.mark ?? null });
    }
    return [...latest.values()];
  }
  // The steps of one assignment queued so far: each with the local event it mirrors and the fate of its write.
  const mirrorsOf = (share, assignment) => new Map(db.prepare(`SELECT m.kind, m.event, o.state FROM share_mirrors m
    LEFT JOIN share_outbox o ON o.remote = m.remote AND o.seq = m.seq WHERE m.remote = ? AND m.assignment = ?`)
    .all(share.remote, assignment).map(row => [row.kind, row]));
  // What is due, judged on this PC alone: for each task handed out on the plan now shared, the next steps of saved,
  // checked and finished whose real local events came after its handoff was sent and after the step before. A check
  // counts only when every verdict it gave on the task passed (C1's milestone has no outcome, so a failed check is not
  // told); a task no check covers goes from saved to finished once the project finished. A step goes at most once, and
  // when one of them did not go (Stop, Off, a revoke, a refusal) the rest of that assignment never goes. A Stop ends the
  // steps of every task handed out before it, sent or not: Resume never brings them back, and a new handoff starts
  // again. Whether the holder accepted is judged later, on what the Connector shows when the queue reads it.
  function due(share, events) {
    const out = [];
    // Nothing is due from records that do not match their history: the brain holds new work on them.
    if (!intact(share.project)) return out;
    const held = holds(share.project);
    if (!held) return out;
    const stops = db.prepare("SELECT revision, request FROM share_receipts WHERE remote = ? AND own = 1 AND op = 'control'").all(share.remote)
      .filter(row => JSON.parse(row.request).data.mode === 'stop').map(row => row.revision);
    for (const a of handed(share)) {
      if (a.mark === null || a.decision !== share.decision || stops.some(revision => revision > a.assignment)) continue;
      const task = localOf(share, a.task);
      // 7a: the steps of a task SPIRALMESH holds wait, and go after the owner lifts the hold if they are still due.
      if (held.has(task)) continue;
      const done = mirrorsOf(share, a.assignment);
      if ([...done.values()].some(m => !['queued', 'unknown', 'committed'].includes(m.state))) continue;
      let after = a.mark;
      for (const kind of CHAIN) {
        if (done.has(kind)) { after = done.get(kind).event; continue; }
        const finish = events.find(e => e.kind === 'finished' && e.seq > after);
        const event = kind === 'finished' ? finish
          : events.find(e => e.task === task && e.kind === kind && e.seq > after && (kind === 'saved' || e.passed === true));
        if (event) { out.push({ assignment: a.assignment, task: a.task, kind, event: event.seq }); after = event.seq; continue; }
        if (kind === 'checked' && finish) continue;
        break;
      }
    }
    return out;
  }
  // Queue what is due, on the Connector's view just read: only on the current assignment its holder accepted.
  function queueMirrors(share) {
    for (const m of due(share, local.events(share.project))) {
      const held = holderOf(share, m.task);
      if (!held || held.assignment !== m.assignment || held.accepted !== true || held.decision !== share.decision) continue;
      // Nothing goes to a holder the owner revoked here, or whose seat this PC no longer knows (Q2).
      if (!active(share, held.seat)) continue;
      if (!knows(held.seat)) continue;
      if (finishedOf(share).has(m.assignment)) continue;
      const operation = enqueue(share, 'milestone', { task: m.task, assignment: m.assignment, decision: share.decision, kind: m.kind },
        { assignment: m.assignment });
      const { seq } = db.prepare('SELECT seq FROM share_outbox WHERE operation = ?').get(operation);
      db.prepare('INSERT INTO share_mirrors (remote, assignment, kind, event, seq) VALUES (?, ?, ?, ?, ?)')
        .run(share.remote, m.assignment, m.kind, m.event, seq);
    }
  }

  // 7a with C1, the hold mirror. Whether this desktop handed the task out on this shared copy: an assign of it the
  // Connector confirmed. The action of a task stays the same across its assignments, so one handoff is enough.
  const handedOut = (share, task) => {
    const id = idOf(share, 'task', task);
    return Boolean(id) && db.prepare("SELECT request FROM share_receipts WHERE remote = ? AND own = 1 AND op = 'assign'").all(share.remote)
      .some(row => JSON.parse(row.request).data.task === id);
  };
  // The fate so far of the hold mirror's write for one case: committed, waiting (queued, unknown or not yet proven),
  // refused, or null when none went and none waits (a write ended before it went counts as none).
  function guardState(share, op, caseId) {
    const states = db.prepare('SELECT state, data FROM share_outbox WHERE remote = ? AND op = ?').all(share.remote, op)
      .filter(row => JSON.parse(row.data).case_id === caseId).map(row => row.state);
    if (states.includes('committed')) return 'committed';
    if (states.some(state => ['queued', 'unknown', 'unverified'].includes(state))) return 'waiting';
    if (states.some(state => ['refused', 'stale'].includes(state))) return 'refused';
    return null;
  }
  // The holds the brain lists now, or null when it cannot say. Only from records that match their history: a hold or a
  // lift the brain cannot vouch for sends nothing.
  function holdsNow(share) {
    if (!local?.holds || !intact(share.project)) return null;
    try { const list = local.holds(share.project); return Array.isArray(list) ? list : null; } catch { return null; }
  }
  // What of the hold mirror is due, judged on this PC alone: for each hold on a task handed out on this shared copy, its
  // concern while the hold stands, unless one went or waits; once the owner lifted the hold, its resolve after its
  // concern went, unless one went or waits. A hold lifted before its concern went sends neither.
  function dueHolds(share) {
    const out = [];
    for (const h of holdsNow(share) ?? []) {
      if (!Number.isSafeInteger(h?.hold) || !HOLDING.includes(h.kind) || !LOCAL_TASK.test(h.task ?? '') || !handedOut(share, h.task)) continue;
      const caseId = idOf(share, 'case', h.hold);
      const concern = caseId ? guardState(share, 'concern', caseId) : null;
      if (h.lifted === null || h.lifted === undefined) {
        if (!concern) out.push({ op: 'concern', hold: h.hold, task: h.task, kind: h.kind });
      } else if (concern === 'committed' && Number.isSafeInteger(h.lifted) && !guardState(share, 'resolve', caseId)) {
        out.push({ op: 'resolve', hold: h.hold, task: h.task, lifted: h.lifted });
      }
    }
    return out;
  }
  function queueHolds(share) {
    for (const g of dueHolds(share)) {
      const action = idOf(share, 'action', g.task);
      if (!action) continue;
      if (g.op === 'concern') enqueue(share, 'concern', { case_id: idFor(share, 'case', String(g.hold)), action, kind: g.kind });
      else enqueue(share, 'resolve', { case_id: idOf(share, 'case', g.hold), basis: idFor(share, 'basis', String(g.lifted)), summary: LIFTED_LINE });
    }
  }
  // The action a case of the hold mirror is on, from its concern.
  const actionOfCase = (share, caseId) => db.prepare("SELECT data FROM share_outbox WHERE remote = ? AND op = 'concern'").all(share.remote)
    .map(row => JSON.parse(row.data)).find(data => data.case_id === caseId)?.action ?? null;
  // Whether the Connector holds the action of this local task on a concern of this desktop that it has not resolved yet.
  // The task's steps wait until the resolve went, as the Connector would refuse them.
  function restrictedThere(share, task) {
    const action = task ? idOf(share, 'action', task) : null;
    if (!action) return false;
    return db.prepare("SELECT data FROM share_outbox WHERE remote = ? AND op = 'concern' AND state = 'committed'").all(share.remote)
      .map(row => JSON.parse(row.data)).some(data => data.action === action && guardState(share, 'resolve', data.case_id) !== 'committed');
  }
  // Why a queued write of the hold mirror may no longer go, or null. It goes whatever happened since it was queued (a
  // Stop, a revoke, a new plan), as long as it is still true here: a concern while its hold stands, a resolve once the
  // owner lifted the hold and its concern went, each once, and only from records that match their history.
  function guardWhy(share, item, data) {
    const hold = Number(db.prepare("SELECT local FROM share_ids WHERE remote = ? AND kind = 'case' AND id = ?").get(share.remote, data.case_id)?.local);
    const h = (holdsNow(share) ?? []).find(found => found?.hold === hold);
    if (!h) return 'RECORDS';
    const others = db.prepare('SELECT state, data FROM share_outbox WHERE remote = ? AND op = ? AND seq <> ?').all(share.remote, item.op, item.seq)
      .filter(row => JSON.parse(row.data).case_id === data.case_id);
    if (others.some(row => row.state === 'committed')) return 'REPEAT';
    const lifted = Number.isSafeInteger(h.lifted);
    if (item.op === 'concern') return lifted ? 'LIFTED' : null;
    if (!lifted) return 'NOT_LIFTED';
    return guardState(share, 'concern', data.case_id) === 'committed' ? null : 'ORDER';
  }

  // Every seat that sees the project's current decision once it has accepted: the members who have, the ones invited, and
  // the ones whose invitation waits to be sent.
  function circle(share) {
    const seats = new Set(members(share).filter(m => m.state === 'active' || m.state === 'invited').map(m => m.seat));
    for (const row of db.prepare(`SELECT data FROM share_outbox WHERE remote = ? AND op = 'invite' AND state IN ${OPEN}`).all(share.remote))
      seats.add(JSON.parse(row.data).seat);
    return [...seats].sort();
  }
  // Who sees a write, besides the host: an invitation, an assignment and a revoke their one seat; a milestone the holder
  // of its task; a concern and its resolve the seat that holds their action now (C1 shows a concern only on the actions
  // of a seat's own tasks); a decision and the project's status every seat of the circle.
  function audienceOf(share, op, data) {
    if (op === 'create' || op === 'quarantine') return [];
    if (CORTEX.has(op)) return members(share).filter(m=>m.state==='active').map(m=>m.seat).sort();
    if (op === 'invite' || op === 'assign' || op === 'revoke') return [data.seat];
    if (op === 'milestone') return [holderOf(share, data.task)?.seat].filter(Boolean);
    if (GUARDS.has(op)) {
      const action = op === 'concern' ? data.action : actionOfCase(share, data.case_id);
      const task = action ? localOf(share, action) : null;
      return [holderOf(share, task ? idOf(share, 'task', task) : null)?.seat].filter(Boolean);
    }
    return circle(share);
  }

  // Never derive a cloud alias from a private plan, path, task code or approval digest.
  function bindingPlan(share, create = false) {
    if (!local?.approval) return null;
    const proof = local.approval(share.project);
    if (!proof && !hosted && !local.requireApproval) return null; // ordinary legacy decision only
    if (!proof || !intact(share.project)) throw fail('SHARE_APPROVAL_STALE');
    const receipt = sha(canonical(proof.receipt));
    const plan = proof.receipt.plan.revision;
    if (create) db.prepare('INSERT OR IGNORE INTO share_plans VALUES (?,?,?,?)').run(share.remote,plan,receipt,fresh('a'));
    const old = db.prepare('SELECT * FROM share_plans WHERE remote=? AND plan=?').get(share.remote,plan);
    if (!old || old.receipt!==receipt) throw fail('SHARE_APPROVAL_STALE');
    return { approval_ref:old.alias, plan_revision:plan, scope:sha(canonical(proof)) };
  }
  function authentic(share) {
    const events=signedHistory(db,share,viewOf(share),key);
    if (!events) throw fail('SHARE_SOURCE_STALE');
    return events;
  }
  // A report, a locally remembered status and a sign-in are never grants. Only a signed
  // lease operation by this host, checked against the current online projection, counts.
  // Keep both limits so rolling the PC clock backwards cannot prolong a checked lease.
  function observe(share) {
    if (!hosted || !matches(share)) return;
    const events = authentic(share);
    const status = viewOf(share).status;
    unreachable.delete(share.remote);
    if (modeNow(share) !== 'active') { grants.delete(share.remote); return; }
    const event = events.findLast(e => opensLease(e.op, e.data));
    if (!event || event.seat !== share.seat || event.app !== share.app) throw fail('SHARE_STATUS_INVALID', 502);
    const grant = JSON.parse(db.prepare('SELECT receipt FROM share_receipts WHERE operation = ?').get(event.operation).receipt);
    const issued = Date.parse(grant.created_at);
    const until = status.until * 1000;
    const remaining = until - now().getTime();
    if (!Number.isFinite(issued) || until > issued + LEASE_MS || remaining > LEASE_MS ||
        events.some(e => e.revision > event.revision && e.op === 'control'))
      throw fail('SHARE_STATUS_INVALID', 502);
    const prior = grants.get(share.remote);
    const deadline = performance.now() + remaining;
    grants.set(share.remote, { operation:event.operation, until, deadline:prior?.operation === event.operation ?
      Math.min(prior.deadline, deadline) : deadline });
  }
  function canExecute(project) {
    if (!hosted) return true;
    const share = current(project);
    if (!share || share.state === 'ended') return true;
    if (!hasGrant(share) || disconnected(project) || modeNow(share) !== 'active' || share.state !== 'on') return false;
    // During a deliberate renewal, only the old grant remains in force until proof arrives.
    if (db.prepare("SELECT 1 FROM share_outbox WHERE remote=? AND state IN ('queued','unknown','unverified') AND op IN ('control','revoke','concern','resolve')").get(share.remote))
      return false;
    if (local && (!holdsNow(share) || dueHolds(share).length)) return false;
    return !viewOf(share)?.concerns?.some(c => c.restricted && !c.resolved);
  }
  // New consequential actions require a live read. This path cannot send a queued item,
  // renew, launch a worker or resume a stopped project.
  async function readyForWork(project) {
    if (!hosted) return true;
    const share = current(project);
    if (!share || share.state === 'ended') return true;
    if (!matches(share) || disconnected(project) || modeNow(share) !== 'active') return false;
    return exclusive(project, async () => {
      try {
        if (db.prepare("SELECT 1 FROM share_outbox WHERE remote=? AND state IN ('unknown','unverified')").get(share.remote))
          return false; // Only explicit sync may reconcile a lost or unverifiable answer.
        await readView(share);
        await verifyEvents(reread(share));
        observe(reread(share));
        return current(project)?.remote === share.remote && canExecute(project);
      } catch {
        interrupt(share.remote);
        return false;
      }
    });
  }
  function sourceFor(share, data, plan) {
    const events=authentic(share);
    const src=events[data.excerpt_revision-1];
    const decision=events.findLast(e=>e.op==='decision');
    const seat=data.excerpt_from;
    if (!src || !plan || !decision || canonical(decision.data)!==canonical(viewOf(share).decision) ||
        decision.seat!==share.seat || decision.data.approval_ref!==plan.approval_ref ||
        decision.data.plan_revision!==plan.plan_revision || decision.data.revision!==data.decision ||
        !active(share,seat)||!active(share,data.seat)||!knows(seat)||!knows(data.seat)||
        src.seat!==seat||src.data.release_to!==data.seat||src.data.task!==data.task||
        src.data.summary!==data.summary||!released(events,src,decision.data)||
        events[src.data.assignment-1]?.data.action!==data.action) throw fail('SHARE_RELEASE_INVALID');
    return src;
  }
  function reviewScope(share, write) {
    if (CORTEX.has(write.op)) {
      if (!intact(share.project)) throw fail('SHARE_SOURCE_STALE');
      const audience=audienceOf(share,write.op,write.data);
      if (audience.some(s=>!knows(s)||!active(share,s))) throw fail('SHARE_SEAT_NOT_KNOWN');
      const events=authentic(share);
      if (write.data.target && !events.some(e=>e.operation===write.data.target &&
          ['contribute','correct'].includes(e.op) && (write.op==='quarantine'||e.seat===share.seat)))
        throw fail('SHARE_SOURCE_STALE');
      return {remote:share.remote,revision:share.revision,audience};
    }
    if (!['decision','assign'].includes(write.op)) return null;
    const plan=bindingPlan(share);
    const data=write.data;
    if (write.op==='assign' && plan) {
      const decision=viewOf(share)?.decision;
      const saved=db.prepare("SELECT c.binding FROM share_confirmed c JOIN share_outbox o USING(remote,seq) WHERE c.remote=? AND o.op='decision' AND o.state='committed' ORDER BY o.seq DESC LIMIT 1").get(share.remote);
      if (!saved || JSON.parse(saved.binding).plan.scope!==plan.scope || decision?.approval_ref!==plan.approval_ref ||
          decision.plan_revision!==plan.plan_revision || decision.revision!==data.decision ||
          !planHasTask(share,localOf(share,data.task))) throw fail('SHARE_APPROVAL_STALE');
    }
    if(write.op==='decision' && (data.approval_ref!==plan?.approval_ref || data.plan_revision!==plan?.plan_revision))
      throw fail('SHARE_APPROVAL_STALE');
    if (data.excerpt_from || data.excerpt_revision) {
      const src=sourceFor(share,data,plan);
      return {plan,revision:share.revision,author:src.app,source:src.operation,remote:share.remote,
        roster:known().filter(k=>[src.seat,data.seat].includes(k.seat)),audience:circle(share)};
    }
    // A plain handoff is addressed to just its recipient. Revoking an unrelated seat
    // must not cancel it. Decisions and author-selected releases retain their wider checks.
    return plan ? {plan,remote:share.remote,audience:audienceOf(share,write.op,data)} : null;
  }
  function planHasTask(share,task) {
    return local.approval(share.project)?.tasks.includes(task);
  }
  const boundDigest = (share, op, data, audience, binding, preview) =>
    sha(canonical({project:share.project,remote:share.remote,op,data,audience,binding,preview}));
  // The write a preview names, built here from the owner's own words and this project's ids, never from a page's text.
  function buildWrite(share, ask) {
    const op = ask?.op;
    if (op === 'create') {
      if (share && share.state !== 'ended') throw fail('SHARE_ON_ALREADY');
      return { op, data: {} };
    }
    if (!share || share.state === 'ended') throw fail('SHARE_OFF');
    if (CORTEX.has(op)) {
      if (op!=='contribute' && !isId('operation',ask.target)) throw fail('SHARE_ASK_INVALID',400);
      if (op==='quarantine') {
        if (ask.reason !== undefined && (!hosted || ask.reason !== 'security')) throw fail('SHARE_ASK_INVALID',400);
        return {op,data:{target:ask.target,...(ask.reason ? {reason:ask.reason} : {})}};
      }
      if (!shareText(ask.summary) || !shareText(ask.source) || [...ask.source].length>120) throw fail('SHARE_TEXT_REFUSED',400);
      return {op,data:{summary:ask.summary,source:ask.source,audience:'project',...(op==='correct'?{target:ask.target}:{})}};
    }
    if (op === 'invite') {
      if (!isId('seat', ask.seat) || ask.seat === share.seat || !SHARE_ROLES.includes(ask.role) || !SEAT_NAME.test(ask.name ?? ''))
        throw fail('SHARE_ASK_INVALID', 400);
      if (!known().some(k => k.seat === ask.seat && (!(hosted || local?.requireApproval) || ask.name===k.name))) throw fail('SHARE_SEAT_NOT_KNOWN');
      if (circle(share).includes(ask.seat) || members(share).some(m => m.seat === ask.seat && m.state !== 'expired')) throw fail('SHARE_SEAT_KNOWN');
      if (ask.reply_seconds !== undefined && (!hosted || session?.reply_seconds !== 300 || ask.reply_seconds !== 300))
        throw fail('SHARE_ASK_INVALID', 400);
      if (ask.brief !== undefined && (!hosted || session?.invite_briefs !== 1 || !offeredBrief(ask.role, ask.brief)))
        throw fail('SHARE_ASK_INVALID', 400);
      return { op, data: { seat: ask.seat, invite: fresh('i'), role: ask.role,
        ...(ask.brief !== undefined ? {brief:ask.brief} : {}),
        ...(ask.reply_seconds === 300 ? {reply_seconds:300} : {}) }, name: ask.name };
    }
    if (op === 'decision') {
      if (!shareText(ask.summary)) throw fail('SHARE_TEXT_REFUSED', 400);
      // Q2: every seat that would see the plan is one this PC knows. The Connector shows the plan to every member, so a
      // member whose seat is not known is removed first, never left out of the audience shown.
      if (circle(share).some(seat => !knows(seat))) throw fail('SHARE_SEAT_NOT_KNOWN');
      const plan=bindingPlan(share,true);
      return { op, data: { revision: share.decision + 1, summary: ask.summary,
        ...(plan ? {plan_revision:plan.plan_revision,approval_ref:plan.approval_ref} : {}) } };
    }
    if (op === 'assign') {
      if (!LOCAL_TASK.test(ask.task ?? '') || !isId('seat', ask.seat) || !shareText(ask.summary)) throw fail('SHARE_ASK_INVALID', 400);
      if (!share.decision) throw fail('SHARE_DECISION_FIRST');
      if (!active(share, ask.seat)) throw fail('SHARE_SEAT_NOT_ACTIVE');
      if (!knows(ask.seat)) throw fail('SHARE_SEAT_NOT_KNOWN');
      // 7a: a task SPIRALMESH holds is not handed out.
      if (waits(share.project, ask.task)) throw fail('SHARE_TASK_HELD');
      const selected=Object.hasOwn(ask,'excerpt_from')||Object.hasOwn(ask,'excerpt_revision');
      if (selected && (!isId('seat',ask.excerpt_from)||!Number.isSafeInteger(ask.excerpt_revision)||ask.excerpt_revision<1))
        throw fail('SHARE_RELEASE_INVALID');
      const data={task:idFor(share,'task',ask.task),action:idFor(share,'action',ask.task),seat:ask.seat,
        decision:share.decision,summary:ask.summary,...(selected?{excerpt_from:ask.excerpt_from,excerpt_revision:ask.excerpt_revision}:{})};
      if (!selected && (viewOf(share)?.events??[]).some(e=>e.op==='report'&&e.data.release_to&&
          e.data.summary.normalize('NFKC')===data.summary.normalize('NFKC'))) throw fail('SHARE_RELEASE_INVALID');
      return {op,data};
    }
    if (op === 'control') {
      if (!['resume', 'off'].includes(ask.mode)) throw fail('SHARE_ASK_INVALID', 400);
      return { op, data: { mode: ask.mode } };
    }
    if (op === 'revoke') {
      if (!members(share).some(m => m.seat === ask.seat && (m.state === 'active' || m.state === 'invited')) || revoking(share, ask.seat))
        throw fail('SHARE_SEAT_NOT_ACTIVE');
      return { op, data: { seat: ask.seat } };
    }
    if (op === 'renew') {
      if (hosted && modeNow(share) !== 'active') throw fail('SHARE_PAUSED');
      return { op, data: {} };
    }
    throw fail('SHARE_ASK_INVALID', 400);
  }
  const bindingOf = (share, write) => ({ remote: share?.remote ?? null, epoch: share?.epoch ?? 0, decision: share?.decision ?? 0,
    ...(hosted ? { until:share?.until ?? 0, revision:share?.revision ?? 0 } : {}),
    ...(write.op === 'assign' ? { assignment: holderOf(share, write.data.task)?.assignment ?? null } : {}),
    mode: modeNow(share), audience: audienceOf(share, write.op, write.data), scope:reviewScope(share,write) });

  // The owner's preview: exactly what travels, who sees it, and until when partners can read. An invitation also shows
  // what the seat will see once it accepts. It is built on the Connector's latest status when the Connector answers. The
  // owner confirms this digest; a preview whose project changed meanwhile is refused at confirmation.
  async function preview(project, ask, actor) {
    owner(actor);
    if (!LOCAL_PROJECT.test(project ?? '')) throw fail('SHARE_ASK_INVALID', 400);
    if (!ready()) throw fail('SHARE_NO_CONNECTOR', 503);
    const requestSession = session;
    let share = current(project);
    if (hosted && share?.state !== 'ended' && !matches(share)) throw fail('SHARE_NOT_HOST',403);
    if (share && share.state !== 'ended' && share.revision > 0) {
      try { await readView(share); share = reread(share); }
      catch (error) {
        if (ours(error)) throw error;
        if (hosted && !(ask?.op === 'revoke' || (ask?.op === 'control' && ask.mode === 'off'))) throw fail('SHARE_OFFLINE',503);
      }
    }
    if (hosted && (requestSession !== session || !ready())) throw fail('SHARE_NO_CONNECTOR',503);
    const write = buildWrite(share, ask);
    if (hosted && CONTENT.has(write.op) && !hasGrant(share)) throw fail('SHARE_PAUSED');
    if (hosted && write.op === 'control' && write.data.mode === 'resume' &&
        share.state !== 'stopped' && modeNow(share) !== 'expired') throw fail('SHARE_PAUSED');
    if (CONTENT.has(write.op) && modeNow(share) !== 'active') throw fail('SHARE_PAUSED');
    const binding = bindingOf(share, write);
    const names=[...binding.audience,...(write.data.excerpt_from?[write.data.excerpt_from]:[])];
    const plan=binding.scope?.plan;
    const shown = { contract: SHARE_CONTRACT, project, op: write.op, data: write.data, audience: binding.audience, until: share?.until ?? null,
      names:Object.fromEntries(names.map(seat=>[seat,(share&&nameOf(share,seat))??write.name??null])),
      ...(plan?{approval_ref:plan.approval_ref,plan_revision:plan.plan_revision}:{}),
      ...(write.op==='assign'?{task:ask.task,decision_summary:viewOf(share)?.decision?.summary??null}:{}),
      ...(write.op === 'invite' ? { seesOnAccepting: { decision: viewOf(share)?.decision ?? null } } : {}) };
    // A new look never revives a cancelled browser confirmation, even if the wording looks the same.
    const digest = sha(canonical({shown,binding,nonce:fresh('n')}));
    if (!previews.has(project)) previews.set(project, new Map());
    previews.get(project).set(digest, structuredClone({ write, binding, ...(hosted ? { deadline:performance.now() + LEASE_MS } : {}) }));
    return { preview: digest, ...shown };
  }

  async function confirm(project, body, actor) {
    owner(actor);
    const held = previews.get(project)?.get(body?.preview);
    if (!held) throw fail('SHARE_PREVIEW_UNKNOWN');
    previews.get(project).delete(body.preview);
    const share = current(project);
    if (hosted && (performance.now() >= held.deadline || !ready() || (CONTENT.has(held.write.op) && !hasGrant(share)) ||
        (share?.state !== 'ended' && !matches(share)))) throw fail('SHARE_PREVIEW_STALE');
    if (canonical(bindingOf(share, held.write)) !== canonical(held.binding)) throw fail('SHARE_PREVIEW_STALE');
    const { op, data } = held.write;
    // Q2 and 7a, judged again at the confirmation: a seat this PC no longer knows gets nothing new, and a task
    // SPIRALMESH holds now is not handed out.
    if ((op === 'invite' || op === 'assign') && !knows(data.seat)) throw fail('SHARE_SEAT_NOT_KNOWN');
    if (op === 'decision' && circle(share).some(seat => !knows(seat))) throw fail('SHARE_SEAT_NOT_KNOWN');
    if (op === 'assign' && waits(share.project, localOf(share, data.task))) throw fail('SHARE_TASK_HELD');
    if (op === 'create') await turnOn(project);
    else {
      if (op === 'invite') db.prepare('INSERT OR REPLACE INTO share_names (remote, seat, name) VALUES (?, ?, ?)').run(share.remote, data.seat, held.write.name);
      // Off and revoke act on this PC first: what may no longer go never leaves it, connected or not.
      if (op === 'control' && data.mode === 'off') {
        drop(share, item => item.op !== 'revoke', 'OFF');
        db.prepare("UPDATE shares SET state = 'ending' WHERE remote = ?").run(share.remote);
      }
      // A revoke never ends the hold mirror: it restricts, and carries no words.
      if (op === 'revoke') drop(share, item => !CONTROLS.has(item.op) && !GUARDS.has(item.op) && JSON.parse(item.audience).includes(data.seat), 'REVOKED');
      const operation = enqueue(reread(share), op, data, { preview: body.preview });
      if (held.binding.scope) {
        const {seq}=db.prepare('SELECT seq FROM share_outbox WHERE operation=?').get(operation);
        const scope=held.binding.scope;
        db.prepare('INSERT INTO share_confirmed VALUES (?,?,?,?)').run(share.remote,seq,canonical(scope),
          boundDigest(share,op,data,held.binding.audience,scope,body.preview));
      }
      // S2: the owner's scope for the handoff starts here. Only local events after this mark can reach its holder.
      if (op === 'assign' && local) {
        const { seq } = db.prepare('SELECT seq FROM share_outbox WHERE operation = ?').get(operation);
        db.prepare('INSERT INTO share_marks (remote, seq, mark) VALUES (?, ?, ?)').run(share.remote, seq, local.mark());
      }
    }
    return sync(project);
  }

  // Sharing starts only on the owner's confirmation, and only when the Connector names this desktop the host.
  async function turnOn(project) {
    let me;
    try { me = await call('project_read', { v: 1, op: 'whoami' }); } catch (error) { throw error.unreachable ? fail('SHARE_OFFLINE', 503) : error; }
    if (me?.host !== true || !isId('seat', me.seat) || !/^a_[0-9a-f]{32}$/.test(me.app ?? '')) throw fail('SHARE_NOT_HOST', 403);
    if (!matches(me)) throw fail('SHARE_NOT_HOST',403);
    const remote = fresh('p');
    db.prepare(`INSERT INTO shares (remote, project, seat, app, state, epoch, revision, mode, until, stop_revision, decision, view, at)
      VALUES (?, ?, ?, ?, 'on', 0, 0, 'none', 0, NULL, 0, NULL, ?)`).run(remote, project, me.seat, me.app, stamp());
    enqueue(reread({ remote }), 'create', {}, {});
  }

  function enqueue(share, op, data, { preview = null, assignment = null } = {}) {
    const seq = (db.prepare('SELECT max(seq) AS n FROM share_outbox WHERE remote = ?').get(share.remote)?.n ?? 0) + 1;
    const operation = fresh('o');
    db.prepare(`INSERT INTO share_outbox (operation, remote, seq, op, data, expected, epoch, decision, assignment, audience, preview,
      state, why, at, sent, done) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', NULL, ?, NULL, NULL)`)
      .run(operation, share.remote, seq, op, JSON.stringify(data), share.revision, share.epoch, share.decision, assignment,
        JSON.stringify(audienceOf(share, op, data)), preview, stamp());
    return operation;
  }
  const close = (operation, state, why = null) =>
    db.prepare('UPDATE share_outbox SET state = ?, why = ?, done = ? WHERE operation = ?').run(state, why, stamp(), operation);
  // Never sent: what may no longer go. A write already out keeps its fate (it may have been written), but if it turns
  // out never written, it is not sent again.
  function drop(share, which, why) {
    for (const item of db.prepare(`SELECT * FROM share_outbox WHERE remote = ? AND state IN ${OPEN}`).all(share.remote)) {
      if (!which(item)) continue;
      if (item.state === 'queued') close(item.operation, 'invalidated', why);
      else db.prepare('UPDATE share_outbox SET why = ? WHERE operation = ?').run(why, item.operation);
    }
  }

  // Stop works at once on this PC, connected or not: queued content, a queued resume and a queued renewal will never be
  // sent, and the stop goes out before anything else at the next connection. Resume never brings back what Stop ended.
  // The hold mirror waits instead, and goes first after the owner's resume.
  async function stop(project, actor) {
    owner(actor);
    if (hosted) previews.delete(project);
    const share = live(project);
    grants.delete(share.remote);
    drop(share, item => (!CONTROLS.has(item.op) && !GUARDS.has(item.op)) || (hosted && item.op === 'create') || item.op === 'renew' ||
      (item.op === 'control' && JSON.parse(item.data).mode === 'resume'), 'STOPPED');
    if (modeNow(share) !== 'stop' && modeNow(share) !== 'off') {
      db.prepare("UPDATE shares SET state = 'stopping' WHERE remote = ?").run(share.remote);
      enqueue(reread(share), 'control', { mode: 'stop' }, {});
    }
    return sync(project);
  }

  // S2, the app's one way to mirror (src/server.js, after work is saved, an AI reports, or the owner lifts a hold): when a
  // step or the hold mirror is due on what this PC holds, the queue reads the Connector, queues it there (queueHolds,
  // queueMirrors) and sends it; otherwise nothing is called. Only while sharing is on here.
  async function mirror(project) {
    const share = current(project);
    if (!share || share.state !== 'on' || modeNow(share) !== 'active' || !ready() || !local || !matches(share)) return null;
    if (!due(share, local.events(project)).length && !dueHolds(share).length) return null;
    return sync(project);
  }
  // The projects whose sharing is on here.
  const projects = () => db.prepare("SELECT project FROM shares WHERE state = 'on' ORDER BY project").all().map(row => row.project);

  // A milestone of a handed-off task mirrors a real event, and only on the current assignment its holder accepted, as
  // the Connector shows it now.
  async function milestone(project, task, kind) {
    let share = live(project);
    if (!CHAIN.includes(kind) || !LOCAL_TASK.test(task ?? '')) throw fail('SHARE_ASK_INVALID', 400);
    if (ready() && share.revision > 0) {
      try { await readView(share); share = reread(share); } catch (error) { if (ours(error)) throw error; }
    }
    const id = db.prepare("SELECT id FROM share_ids WHERE remote = ? AND kind = 'task' AND local = ?").get(share.remote, task)?.id;
    const held = id ? holderOf(share, id) : null;
    if (!held || held.accepted !== true || held.decision !== share.decision) throw fail('SHARE_NOT_ACCEPTED');
    if (finishedOf(share).has(held.assignment)) throw fail('SHARE_TASK_FINISHED');
    if (modeNow(share) !== 'active') throw fail('SHARE_PAUSED');
    enqueue(share, 'milestone', { task: id, assignment: held.assignment, decision: share.decision, kind }, { assignment: held.assignment });
    return sync(project);
  }

  // Why a queued item may no longer go, or null, judged on the Connector's status read just before the send.
  function ineligible(share, item, status) {
    const data = JSON.parse(item.data);
    if (hosted && opensLease(item.op, data) && (share.revision !== item.expected || share.epoch !== item.epoch ||
        now().getTime() - Date.parse(item.at) >= LEASE_MS || Date.parse(item.at) > now().getTime())) return 'INTERRUPTED';
    if (item.op === 'create') return share.revision === 0 ? null : 'CREATED';
    if (status.mode === 'off') return 'OFF';
    if (item.op === 'control') {
      if (data.mode === 'stop') return status.mode === 'active' || status.mode === 'expired' ? null : 'NOT_ACTIVE';
      if (data.mode === 'resume') return status.mode === 'stop' || status.mode === 'expired' ? null : 'NOT_STOPPED';
      return null;
    }
    if (item.op === 'revoke') return members(share).some(m => m.seat === data.seat && (m.state === 'active' || m.state === 'invited')) ? null : 'NOT_A_MEMBER';
    if (item.op === 'renew') return status.mode === 'active' ? null : 'NOT_ACTIVE';
    if (GUARDS.has(item.op)) return guardWhy(share, item, data);
    if (item.op==='assign'||item.op==='decision'||CORTEX.has(item.op)) {
      const confirmed=db.prepare('SELECT * FROM share_confirmed WHERE remote=? AND seq=?').get(share.remote,item.seq);
      if (CORTEX.has(item.op) || confirmed || data.excerpt_from || data.excerpt_revision || data.approval_ref || local?.requireApproval) {
        try {
          if (!confirmed) return 'UNCONFIRMED';
          const scope=reviewScope(share,{op:item.op,data});
          if (canonical(scope)!==confirmed.binding ||
              boundDigest(share,item.op,data,JSON.parse(item.audience),scope,item.preview)!==confirmed.digest)
            return 'DISCLOSURE_CHANGED';
        } catch {return 'SOURCE_CHANGED';}
      }
    }
    // Content. A stop or an off since it was queued ends it; so does the revoke of a seat it was meant for.
    if (status.epoch !== item.epoch) {
      const since = db.prepare('SELECT op, request FROM share_receipts WHERE remote = ? AND own = 1 AND revision > ? ORDER BY revision')
        .all(share.remote, item.expected).map(row => ({ op: row.op, data: JSON.parse(row.request).data }));
      const audience = JSON.parse(item.audience);
      for (const c of since) {
        if (c.op === 'control' && c.data.mode !== 'resume') return 'STOPPED';
        if (c.op === 'revoke' && audience.includes(c.data.seat)) return 'REVOKED';
      }
      if (status.epoch !== item.epoch + since.filter(c => EPOCH_MOVES.has(c.op)).length) return 'EPOCH';
    }
    // Never a wider audience than the owner saw: a seat may have left since, none may have come, except one the owner
    // invited after this item was queued, whose own preview showed what it would see.
    const later = new Set(db.prepare("SELECT data FROM share_outbox WHERE remote = ? AND op = 'invite' AND seq > ? AND state NOT IN ('refused', 'invalidated', 'stale')")
      .all(share.remote, item.seq).map(row => JSON.parse(row.data).seat));
    const allowed = new Set(JSON.parse(item.audience));
    if (audienceOf(share, item.op, data).some(seat => !allowed.has(seat) && !later.has(seat))) return 'AUDIENCE';
    // Q2, at every delivery: no content goes to a seat this PC does not know now.
    if (audienceOf(share, item.op, data).some(seat => !knows(seat))) return 'NOT_KNOWN';
    if (item.op === 'invite') {
      if (data.brief !== undefined && (!hosted || session?.invite_briefs !== 1 || !offeredBrief(data.role, data.brief))) return 'INVITATION_CHANGED';
      return null;
    }
    if (item.op === 'decision') return data.revision === share.decision + 1 ? null : 'DECISION';
    if (item.decision !== share.decision) return 'DECISION';
    if (item.op === 'assign') {
      // Check again just before sending, including after a restart or a STALE reply.
      // Assignment numbers are Connector revisions. Never rebase an older handoff
      // over a newer holder, even when both writes came from the owner's seat.
      if (holderOf(share, data.task)?.assignment > item.expected) return 'ASSIGNMENT';
      if (!active(share, data.seat)) return 'REVOKED';
      const task = localOf(share, data.task);
      if (!task || waits(share.project, task) || restrictedThere(share, task)) return 'RESTRICTED';
    }
    if (item.op === 'milestone') {
      const held = holderOf(share, data.task);
      if (!held || held.accepted !== true || held.assignment !== item.assignment) return 'ASSIGNMENT';
      // A holder whose revoke the owner confirmed here gets nothing more, whatever the task card still says.
      if (!active(share, held.seat)) return 'REVOKED';
      if (finishedOf(share).has(item.assignment)) return 'FINISHED';
      // In order and once, which C1 does not check (S2): a step goes once; checked and finished only after a saved the
      // Connector confirmed; finished never after a checked of that assignment that did not go.
      const steps = db.prepare("SELECT seq, data, state FROM share_outbox WHERE remote = ? AND op = 'milestone' AND assignment = ? AND seq <> ?")
        .all(share.remote, item.assignment, item.seq).map(row => ({ seq: row.seq, state: row.state, kind: JSON.parse(row.data).kind }));
      const went = kind => steps.some(step => step.kind === kind && step.state === 'committed');
      if (went(data.kind)) return 'REPEAT';
      if (data.kind !== 'saved' && !went('saved')) return 'ORDER';
      if (data.kind === 'finished' && !went('checked') && steps.some(step => step.kind === 'checked' && step.seq < item.seq)) return 'ORDER';
      return null;
    }
    return null;
  }

  const requestOf = (share, item) => ({ v: 1, op: item.op, project: share.remote, operation: item.operation, expected: item.expected,
    data: JSON.parse(item.data) });
  const code = error => (SHARE_CODES.includes(error?.code) ? error.code : null);

  // A committed write is kept only with a receipt this desktop checked against the pinned key. One that does not pass
  // stops the queue: the Connector wrote something this PC cannot prove.
  function keep(share, item, reply) {
    const request = requestOf(share, item);
    const previous = db.prepare('SELECT hash FROM share_receipts WHERE remote = ? AND revision = ?').get(share.remote, request.expected)?.hash;
    const problem = receiptProblem(reply?.receipt, request, { seat: share.seat, app: share.app, key, previous });
    if (problem) { close(item.operation, 'unverified', problem); throw fail('SHARE_' + problem, 502); }
    db.prepare(`INSERT INTO share_receipts (remote, revision, operation, seat, op, request, receipt, hash, own, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`).run(share.remote, reply.receipt.seq, item.operation, share.seat, item.op,
      JSON.stringify(request), JSON.stringify(reply.receipt), reply.receipt.receipt_hash, stamp());
    close(item.operation, 'committed');
    db.prepare('UPDATE shares SET revision = max(revision, ?), decision = max(decision, ?) WHERE remote = ?')
      .run(reply.receipt.seq, item.op === 'decision' ? request.data.revision : 0, share.remote);
  }

  // The Connector's status and view, kept unless an older answer arrives after a newer one.
  function remember(share, status) {
    if (!status || !Number.isSafeInteger(status.revision) || status.project !== share.remote) throw fail('SHARE_STATUS_INVALID', 502);
    if (hosted && (!matches(share) || status.role !== 'host' || status.membership !== 'active' ||
        !Number.isSafeInteger(status.epoch) || !Number.isSafeInteger(status.until) ||
        !['active', 'expired', 'stop', 'off'].includes(status.mode) ||
        (status.mode === 'stop' && !Number.isSafeInteger(status.stop_revision)))) throw fail('SHARE_STATUS_INVALID',502);
    if (status.revision < reread(share).revision) return false;
    db.prepare(`UPDATE shares SET revision = ?, epoch = ?, mode = ?, until = ?, stop_revision = ?,
      state = CASE WHEN ? = 'off' THEN 'ended' WHEN state = 'ending' THEN 'ending' WHEN ? = 'stop' THEN 'stopped'
        WHEN state = 'stopping' THEN 'stopping' ELSE 'on' END
      WHERE remote = ?`).run(status.revision, status.epoch, status.mode, status.until, status.stop_revision ?? null,
      status.mode, status.mode, share.remote);
    return true;
  }
  async function readView(share) {
    const view = await call('project_read', { v: 1, op: 'view', project: share.remote });
    if (hosted && (!Array.isArray(view?.events) || !Array.isArray(view?.concerns) || !Array.isArray(view?.members) ||
        view.events.length !== view.status?.revision || !view.members.some(m => m.seat === share.seat && m.role === 'host' && m.state === 'active')))
      throw fail('SHARE_STATUS_INVALID',502);
    if (remember(share, view?.status))
      db.prepare('UPDATE shares SET view = ?, decision = max(decision, ?) WHERE remote = ?')
        .run(JSON.stringify(view), view.decision?.revision ?? 0, share.remote);
    else if (hosted) throw fail('SHARE_SOURCE_STALE');
  }

  // Send what may still go, after reading the Connector's status and members (no payload goes out to learn whether it
  // may). First the fate of each write whose answer was lost, looked up by its operation: found, it is that same signed
  // receipt; not found, it was never written, and it waits in the queue again unless Stop, Off or a revoke ended it
  // meanwhile. A write whose receipt did not pass is looked up the same way, and until its receipt passes nothing else
  // is sent. Then one queued item at a time, controls first, the queue read again at each step, so a Stop pressed
  // during a send goes next. After each write the Connector confirms, its view is read again, so every item is judged
  // on what the Connector shows now, a handoff or a finish this PC just wrote included. An item the Connector still
  // calls stale after three looks never goes round and round: a control waits for the next connection, a previewed
  // write goes back to the owner to look again, a mirror ends refused.
  async function flush(project) {
    let share = current(project);
    if (!share || share.state === 'ended' || !ready()) return;
    if (!matches(share)) throw fail('SHARE_NOT_HOST',403);
    let status = { mode: 'none', epoch: 0, revision: 0 };
    let view = null;
    const look = async () => { await readView(share); share = reread(share); view = viewOf(share); status = view.status; };
    const settled = async () => { share = reread(share); await look(); };
    if (share.revision > 0) await look();
    for (const item of db.prepare("SELECT * FROM share_outbox WHERE remote = ? AND state IN ('unknown', 'unverified') ORDER BY seq").all(share.remote)) {
      let found;
      try {
        found = await call('project_read', { v: 1, op: 'receipt', project: share.remote, operation: item.operation });
      } catch (error) {
        if (code(error) !== 'NOT_FOUND') throw error;
        if (item.state === 'unverified') throw fail('SHARE_RECEIPT_MISSING', 502);
        const why = db.prepare('SELECT why FROM share_outbox WHERE operation=?').get(item.operation).why;
        if (why || (hosted && opensLease(item.op, JSON.parse(item.data)))) close(item.operation, 'invalidated', why ?? 'INTERRUPTED');
        else db.prepare("UPDATE share_outbox SET state = 'queued' WHERE operation = ?").run(item.operation);
        // A Stop or an Off pressed during the lookup counts before anything is judged on this row.
        share = reread(share);
        continue;
      }
      keep(share, item, found);
      await settled();
    }
    // Sharing ended here before the shared copy was ever written: there is nothing at the Connector to end.
    if (share.revision === 0 && !db.prepare(`SELECT 1 FROM share_outbox WHERE remote = ? AND op = 'create' AND state IN ${OPEN}`).get(share.remote)) {
      for (const item of db.prepare("SELECT operation FROM share_outbox WHERE remote = ? AND state = 'queued'").all(share.remote))
        close(item.operation, 'invalidated', 'NEVER_CREATED');
      db.prepare("UPDATE shares SET state = 'ended' WHERE remote = ?").run(share.remote);
      return;
    }
    // S2: the steps due on a handed-off task join the queue, judged on the view just read, only while sharing is on; and
    // again after each write the Connector confirms, so a resume sends what waited for it. The hold mirror joins first.
    const mirrors = () => {
      if (local && share.revision > 0 && share.state === 'on' && status.mode === 'active' && modeNow(share) === 'active') { queueHolds(share); queueMirrors(share); }
    };
    mirrors();
    // A step waits here, queued, while the project's records do not match their history, SPIRALMESH holds its task, or
    // the Connector holds its action on this desktop's concern; it goes, if it still may, once they match again, the
    // owner lifts the hold and its resolve went. The hold mirror goes after the controls and before anything else.
    const stepWaits = item => {
      const task = localOf(share, JSON.parse(item.data).task);
      return waits(share.project, task) || restrictedThere(share, task);
    };
    const next = () => db.prepare(`SELECT * FROM share_outbox WHERE remote = ? AND state = 'queued'
      ORDER BY CASE WHEN ? AND (op = 'revoke' OR (op = 'control' AND json_extract(data,'$.mode') IN ('stop','off'))) THEN -1
      WHEN op IN ('create', 'control', 'revoke', 'renew') THEN 0 WHEN op IN ('concern', 'resolve') THEN 1 ELSE 2 END, seq`)
      .all(share.remote, hosted ? 1 : 0).find(item => item.op !== 'milestone' || !stepWaits(item));
    const tries = new Map();
    let verifiedRevision = null;
    for (let item = next(); item; item = next()) {
      const why = ineligible(share, item, status);
      // A revoke issued directly on the Connector may be new to this PC. Before
      // deciding whether it cancels this handoff, verify the missing receipts.
      // Re-select the queue after awaiting them so Stop still goes first. A change
      // that the verified history cannot explain still blocks delivery.
      if (why === 'EPOCH' && item.op === 'assign' && verifiedRevision !== share.revision) {
        await verifyEvents(share);
        verifiedRevision = share.revision;
        continue;
      }
      if (why) { close(item.operation, 'invalidated', why); continue; }
      // Content waits while sharing is stopped or its window lapsed, until the owner resumes.
      if (!CONTROLS.has(item.op) && status.mode !== 'active') return;
      // A Stop or an Off pressed on this PC holds content at once, before the Connector has it.
      if (!CONTROLS.has(item.op) && modeNow(reread(share)) !== 'active') return;
      if (hosted && CONTENT.has(item.op) && !hasGrant(share)) {
        close(item.operation,'invalidated','INTERRUPTED');
        continue;
      }
      // A failed guard is not permission to skip a restriction and deliver the next task.
      if (hosted && !CONTROLS.has(item.op) && !GUARDS.has(item.op) && local &&
          (!holdsNow(share) || dueHolds(share).length)) return;
      if (item.expected !== share.revision) {
        // The owner looks again when a partner wrote since: a previewed write is never rebased over a partner's update.
        if (CONTENT.has(item.op) && (view?.events ?? []).some(e => e.revision > item.expected && e.seat !== share.seat)) {
          close(item.operation, 'stale', 'PARTNER_UPDATES');
          continue;
        }
        const operation = fresh('o');
        db.prepare('UPDATE share_outbox SET operation = ?, expected = ?, epoch = ? WHERE operation = ?')
          .run(operation, share.revision, share.epoch, item.operation);
        item = db.prepare('SELECT * FROM share_outbox WHERE operation = ?').get(operation);
      }
      db.prepare("UPDATE share_outbox SET state = 'unknown', sent = ? WHERE operation = ?").run(stamp(), item.operation);
      let reply;
      try {
        reply = await call('project_write', requestOf(share, item));
      } catch (error) {
        const refused = code(error);
        if (!refused) throw error;
        if (hosted && (refused === 'PAUSED' || refused === 'STALE') &&
            (opensLease(item.op, JSON.parse(item.data)) || (refused === 'PAUSED' && CONTENT.has(item.op)))) {
          close(item.operation, 'invalidated', 'INTERRUPTED');
          await look();
          continue;
        }
        if (refused === 'STALE' || refused === 'PAUSED') {
          db.prepare("UPDATE share_outbox SET state = 'queued' WHERE operation = ?").run(item.operation);
          if (refused === 'PAUSED') return;
          tries.set(item.seq, (tries.get(item.seq) ?? 0) + 1);
          if (tries.get(item.seq) > STALE_TRIES) {
            if (CONTROLS.has(item.op)) return;
            if (CONTENT.has(item.op)) close(item.operation, 'stale', 'CONNECTOR_STALE');
            else close(item.operation, 'refused', 'STALE');
          }
          await look();
          continue;
        }
        close(item.operation, 'refused', refused);
        continue;
      }
      keep(share, item, reply);
      await settled();
      mirrors();
    }
  }

  // Every event of the shared copy, each with a receipt this desktop checked, chained from the first without a gap.
  async function verifyEvents(share) {
    for (const event of viewOf(share)?.events ?? []) {
      const kept = db.prepare('SELECT operation FROM share_receipts WHERE remote = ? AND revision = ?').get(share.remote, event.revision);
      if (kept) {
        if (kept.operation !== event.operation) throw fail('SHARE_RECEIPT_HISTORY', 502);
        continue;
      }
      const found = await call('project_read', { v: 1, op: 'receipt', project: share.remote, operation: event.operation });
      const request = { v: 1, op: event.op, project: share.remote, operation: event.operation, expected: event.revision - 1, data: event.data };
      const previous = db.prepare('SELECT hash FROM share_receipts WHERE remote = ? AND revision = ?').get(share.remote, event.revision - 1)?.hash;
      const problem = receiptProblem(found?.receipt, request, { seat: event.seat, app: event.app, key, previous });
      if (problem) throw fail('SHARE_' + problem, 502);
      db.prepare(`INSERT INTO share_receipts (remote, revision, operation, seat, op, request, receipt, hash, own, at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(share.remote, event.revision, event.operation, event.seat, event.op,
        JSON.stringify(request), JSON.stringify(found.receipt), found.receipt.receipt_hash, event.seat === share.seat ? 1 : 0, stamp());
    }
    let before = 'GENESIS';
    let revision = 0;
    for (const row of db.prepare('SELECT revision, receipt, hash FROM share_receipts WHERE remote = ? ORDER BY revision').all(share.remote)) {
      if (row.revision !== ++revision) throw fail('SHARE_RECEIPT_GAP', 502);
      if (JSON.parse(row.receipt).body.prev_hash !== before) throw fail('SHARE_RECEIPT_CHAIN', 502);
      before = row.hash;
    }
  }

  // One sync at a time per project. Offline, the queue keeps what may still go and the screen says so; a receipt
  // that does not pass is a problem, never offline.
  function exclusive(project, task) {
    const before = locks.get(project) ?? Promise.resolve();
    const run = before.then(task);
    const settled = run.catch(() => {});
    locks.set(project, settled);
    settled.then(() => { if (locks.get(project) === settled) locks.delete(project); });
    return run;
  }
  function sync(project) {
    return exclusive(project, async () => {
      let trouble = null;
      try {
        await flush(project);
        const share = current(project);
        if (share && share.revision > 0 && ready() && matches(share)) {
          await readView(share);
          await verifyEvents(reread(share));
          observe(reread(share));
        }
      } catch (error) {
        const share = current(project);
        if (hosted && share) interrupt(share.remote);
        trouble = error?.unreachable ? { offline: true } : ours(error) ? { problem: error.code }
          : { problem: code(error) ? 'SHARE_CONNECTOR_' + code(error) : 'SHARE_INTERNAL' };
      }
      return { ...state(project), ...(trouble ?? {}) };
    });
  }

  // A write that a partner's update overtook, shown again to the owner as a fresh preview of the same words.
  async function again(project, operation, actor) {
    owner(actor);
    const share = live(project);
    const item = db.prepare("SELECT * FROM share_outbox WHERE operation = ? AND remote = ? AND state = 'stale'").get(operation, share.remote);
    if (!item) throw fail('SHARE_ITEM_UNKNOWN', 404);
    const data = JSON.parse(item.data);
    const ask = CORTEX.has(item.op) ? {op:item.op,...data} : item.op === 'invite' ? { op: 'invite', seat: data.seat, role: data.role, name: nameOf(share, data.seat),
      ...(data.brief !== undefined ? {brief:data.brief} : {}),
      ...(data.reply_seconds === 300 ? {reply_seconds:300} : {}) }
      : item.op === 'decision' ? { op: 'decision', summary: data.summary }
        : { op: 'assign', task: localOf(share, data.task), seat: data.seat, summary: data.summary,
          ...(data.excerpt_from ? {excerpt_from:data.excerpt_from,excerpt_revision:data.excerpt_revision} : {}) };
    const shown = await preview(project, ask, actor);
    close(item.operation, 'invalidated', 'LOOKED_AGAIN');
    return shown;
  }

  // The screen's picture. Pending stays pending until the Connector confirms it with a receipt this desktop checked.
  function state(project) {
    const share = current(project);
    const connector = ready() && (share?.state === 'ended' || matches(share));
    const flags=local?.requireApproval?{rehearsal:local.rehearsal===true,requiresApproval:true,disconnected:disconnected(project),revision:0}:{};
    if (hosted) Object.assign(flags, {
      hosted:true, requiresApproval:true, workAuthorized:canExecute(project),
      ...(connector && session?.invite_briefs === 1 ? {invite_briefs: BRIEFS} : {}),
      ...(connector && session?.reply_seconds === 300 ? {reply_seconds:300} : {}),
      disconnected:!connector || disconnected(project) || unreachable.has(share?.remote),
      stopConfirmed:false, ...(connector ? {known:known().filter(k=>k.seat!==session.seat)} : {}),
    });
    if (!share) return { project, sharing: 'off', connector,...flags };
    // A different signed-in account does not inherit a cached project view. Keep a
    // local Stop available while the owner switches back to the original account.
    if (hosted && session && !matches(share)) return { ...flags, project, connector:false,
      sharing:share.state, mode:modeNow(share), until:share.until, known:[], wrongAccount:true };
    const view = viewOf(share);
    if (hosted && share.state === 'stopped' && share.stop_revision) {
      const stop = db.prepare('SELECT request FROM share_receipts WHERE remote=? AND revision=? AND op=? AND own=1')
        .get(share.remote, share.stop_revision, 'control');
      // share_receipts contains only writes verified against the pinned key.
      flags.stopConfirmed = Boolean(stop && JSON.parse(stop.request).data.mode === 'stop');
      flags.stopRevision = share.stop_revision;
    }
    const said = (view?.events ?? []).filter(e => (e.op === 'report' || e.op === 'respond') && e.seat !== share.seat).map(e => ({
      revision: e.revision, seat: e.seat, app: e.app, name: nameOf(share, e.seat), op: e.op, kind: e.data.kind ?? e.data.choice,
      said: e.data.summary ?? e.data.statement ?? null, writer: e.data.writer ?? null, task: e.data.task ? localOf(share, e.data.task) : null }));
    const events=view?.events??[];
    for(const item of said) {
      const e=events.find(v=>v.revision===item.revision);
      if (!e?.data.release_to) continue;
      item.release_to=e.data.release_to;
      item.handoff_context=e.data.handoff_context===true;
      item.withdrawn=events.some(v=>v.op==='withdraw_summary'&&v.data.excerpt_revision===item.revision);
      item.delivered=events.some(v=>v.op==='assign'&&v.data.excerpt_revision===item.revision);
      item.available=false;
      if (!item.withdrawn && !item.delivered && modeNow(share)==='active' && !waits(project,item.task)) {
        try {
          reviewScope(share,{op:'assign',data:{task:e.data.task,action:idOf(share,'action',item.task),
            decision:share.decision,seat:item.release_to,excerpt_from:e.seat,excerpt_revision:e.revision,summary:item.said}});
          item.available=true;
        } catch {} // History survives, permission does not.
      }
    }
    return {
      ...flags,project, connector, sharing: share.state, remote: share.remote, revision: share.revision, epoch: share.epoch, mode: modeNow(share),
      until: share.until, decision: view?.decision ?? null,
      members: members(share).map(m => {
        const item = { ...m, name:nameOf(share,m.seat) };
        if (hosted && revoking(share,m.seat)) item.removalPending=true;
        // Show the extra time only for this host’s explicitly confirmed
        // invitation. A deadline in a view is never a grant to work.
        if (hosted && item.reply_until !== undefined) {
          const invitation=events.findLast(e=>e.op==='invite' && e.data.seat===m.seat);
          const record=invitation && db.prepare('SELECT request,receipt FROM share_receipts WHERE remote=? AND operation=? AND own=1 AND op=?')
            .get(share.remote,invitation.operation,'invite');
          const request=record && JSON.parse(record.request);
          if (!record || item.state!=='invited' || item.removalPending || request.data.reply_seconds!==300 ||
              request.data.seat!==m.seat || request.data.role!==m.role || !Number.isSafeInteger(item.reply_until) ||
              item.reply_until!==item.offer_until || item.reply_until!==Math.floor(Date.parse(JSON.parse(record.receipt).created_at)/1000)+300)
            delete item.reply_until;
        }
        if (hosted && item.ack !== undefined && !events.some(e => e.op === 'ack_stop' && e.seat === item.seat &&
            e.data.stop_revision === item.ack && db.prepare('SELECT 1 FROM share_receipts WHERE operation=? AND seat=? AND remote=?')
              .get(e.operation, item.seat, share.remote))) delete item.ack;
        return item;
      }),
      // The seats an invitation may go to (Q2): the known ones, less this desktop's own.
      known: connector || !hosted ? known().filter(k => k.seat !== share.seat) : [],
      tasks: (view?.tasks ?? []).map(t => ({ ...t, local: localOf(share, t.task), name: nameOf(share, t.seat),
        declined:events.some(e=>e.op==='report'&&e.data.assignment===t.assignment&&e.data.kind==='decline'),
        restricted:(view?.concerns??[]).some(c=>c.action===t.action&&c.restricted) })),
      // Each concern as the Connector shows it, with its local task, and whether it is this desktop's own hold mirror; for
      // one of those, how its lift fares here (committed, waiting, refused or null when none went or waits).
      concerns: (view?.concerns ?? []).map(c => {
        const own = Boolean(db.prepare("SELECT 1 FROM share_ids WHERE remote = ? AND kind = 'case' AND id = ?").get(share.remote, c.case_id));
        return { ...c, local: localOf(share, c.action), own, ...(own ? { lift: guardState(share, 'resolve', c.case_id) } : {}) };
      }),
      said,
      // Each write with the audience the owner confirmed and, once the Connector has it, its receipt.
      outbox: db.prepare(`SELECT o.operation, o.seq, o.op, o.data, o.audience, o.state, o.why, o.at, o.sent, o.done, r.hash AS receipt
        FROM share_outbox o LEFT JOIN share_receipts r ON r.operation = o.operation WHERE o.remote = ? ORDER BY o.seq`)
        .all(share.remote).map(row => ({ ...row, data: CORTEX.has(row.op) ? {} : JSON.parse(row.data), audience: JSON.parse(row.audience) })),
      receipts: db.prepare('SELECT revision, operation, seat, op, hash, own FROM share_receipts WHERE remote = ? ORDER BY revision')
        .all(share.remote).map(row => ({ ...row, own: row.own === 1 })),
    };
  }

  // Read through the project's authenticated gate on every request. Never index or cache
  // contributor text locally. No read performs a sync, retries pending work or runs a tool.
  async function cortex(project,b,actor) {
    owner(actor);
    const start=live(project);
    const currentProject=()=> {
      const row=live(project);
      if (!ready() || (hosted && !hasGrant(row)) || modeNow(row)!=='active' || row.remote!==start.remote || row.revision!==b.revision ||
          !intact(project) || disconnected(project)) throw fail('SHARE_SOURCE_STALE');
      return row;
    };
    if (!b || Object.keys(b).some(k=>!['revision','query'].includes(k)) ||
        (b.query!==undefined && (!shareText(b.query)||b.query.length>120))) throw fail('SHARE_ASK_INVALID',400);
    const events=authentic(currentProject());
    let result;
    try { result=await call('project_read',{v:1,op:'cortex',project:start.remote,...(b.query?{query:b.query}:{})}); }
    catch {throw fail('SHARE_OFFLINE',503);}
    const row=currentProject();
    if (result?.status?.mode!=='active' || result.status.revision!==row.revision || result.status.project!==row.remote)
      throw fail('SHARE_SOURCE_STALE');
    const verify = x => {
      const e=events[x.revision-1];
      const saved=db.prepare('SELECT receipt FROM share_receipts WHERE remote=? AND revision=?').get(row.remote,x.revision);
      const r=saved && JSON.parse(saved.receipt);
      if (!e || !r || x.seat!==e.seat || x.app!==e.app || x.operation!==e.operation || x.op!==e.op ||
          x.receipt_id!==r.receipt_id || !shareText(x.data?.summary) || !shareText(x.data?.source) ||
          receiptProblem(r,{v:1,op:e.op,project:row.remote,operation:e.operation,expected:e.revision-1,data:x.data},
            {seat:e.seat,app:e.app,key})) throw fail('SHARE_RECEIPT_HISTORY',502);
      return {operation:e.operation,seat:e.seat,app:e.app,author:e.seat===row.seat?'You':nameOf(row,e.seat),
        own:e.seat===row.seat,summary:x.data.summary,source:x.data.source,at:r.created_at,receipt:r.receipt_hash};
    };
    const show=(x,approved)=>{
      const item=verify(x);
      if (!['contribute','correct'].includes(x.op) || x.data.audience!=='project') throw fail('SHARE_SOURCE_STALE');
      if (approved) {
        item.review=verify(x.review);
        if (x.review.op!=='verify'||x.review.data.target!==item.operation || item.review.app===item.app ||
            item.review.seat===item.seat) throw fail('SHARE_SOURCE_STALE');
      }
      return {...item,history:x.history,project:row.remote,status:approved?'verified':'unverified'};
    };
    return {discussion:result.discussion.map(x=>show(x,false)),verified:result.verified.map(x=>show(x,true))};
  }

  function setDisconnected(project, flag) {
    if (!local?.requireApproval) throw fail('SHARE_OFF');
    if (flag) db.prepare('INSERT OR IGNORE INTO share_pauses VALUES (?)').run(project);
    else db.prepare('DELETE FROM share_pauses WHERE project=?').run(project);
    return state(project);
  }
  return { cortex, preview, confirm, stop, milestone, mirror, projects, again, sync, state, setDisconnected,
    setSession, canExecute, readyForWork, close: () => db.close() };
}
