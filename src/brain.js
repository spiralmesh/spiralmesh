// The Beta 1 Shared Brain store (Step 0 teach-back, review mailbox 7055de78; Slice 1: Open, Ask, Plan). It keeps the
// owner's pinned goal, each project's ask, its plan revisions and the owner's decisions on this computer, in one SQLite
// file with an append-only, hash-chained event log, and rewrites a plain JSON copy after every change. It makes no
// network call and runs no AI.
//
// Ember's condition, which THE_BRIDGE accepted (Directive 003), is a build requirement here:
// - data sovereignty: everything stays on this computer, in SQLite plus a plain JSON copy any partner can read;
// - nothing changes silently: a goal or a plan is replaced by a new version, both stay, and every write is an event
//   whose digest chains to the one before it;
// - the actor of every write is set by the service from the channel the request came through, never from its body,
//   and only the owner's own session reaches the routes that set the goal, change a plan or approve one;
// - no surveillance and no automated enforcement: this store holds no AI's private notes, scores no AI and takes no
//   action against any AI.
//
// After Codex's review of 711638e (mailbox 9d490d22): every plan revision names the pinned goal it was made under (its
// version and SHA-256, inside the hashed plan body), an approval is refused while the goal has changed since, and the
// owner confirms the plan under the current goal once (reconcile); a plan with open problems (src/brain-plan.js) cannot
// be approved; receipts from now on carry the goal (format 2), and earlier receipts stay readable as stored.
import { createHash, randomBytes } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { privateDirectory } from './terminal-bridge.js';
import { ROSTER, askItems, backupOnlyIfWorkMoves, isLegacyPlan, makerOf, planAis, planProblems, seatKind, starterPlan, upgradeLegacyTasks,
  validatePlan } from './brain-plan.js';
import { PAYER_TEXT, STALL_MINUTES, WORK_PAYERS, brainWork } from './brain-work.js';
import { brainIntegrity } from './brain-integrity.js';
import { MEMORY_TRIGGERS, projectMemory } from './project-memory.js';

export const PINNED_GOAL = 'Give the AIs you already use a team that remembers what you decided, follows the same rules, ' +
  'finishes the work you asked for, and does not drift. Only you can change that goal.';
const ZERO = '0'.repeat(64);
const HEX64 = /^[a-f0-9]{64}$/;
const PROJECT_ID = /^P-[a-f0-9]{8}$/;
// Fix (a): the approval receipt says, with the names filled in, when a check's backup checks.
const rosterName = (id, roster) => roster.find(ai => ai.id === id)?.name ?? id;
const backupWhen = (task, roster) => rosterName(task.backup, roster) + ' checks only if the work this task checks moves to ' +
  rosterName(task.ai, roster) + ' first, so work is never checked by the AI that did it.';
const DECISION_ID = /^D-[a-f0-9]{8}$/;
const CONTROL = /[\x00-\x09\x0b-\x1f\x7f]/;
// 'claude' and 'codex' are the two seats' local tickets (src/brain-runner.js): a delivery or a saved result came through
// that seat's ticket. That names the channel, not a verified model identity.
// 'local' (interface v1, 2.3) is the local seat: a model on this PC that SPIRALMESH itself runs, one run for one task.
const ACTORS = new Set(['owner', 'spiralmesh', 'claude', 'codex', 'local']);
const sha = text => createHash('sha256').update(text).digest('hex');
const fail = (code, status = 409, detail) => Object.assign(new Error(code), { code, status, ...(detail ? { detail } : {}) });
const plain = row => row ? { ...row } : row;

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value ?? null);
}

// The owner's current project, as the server read it from the project connection (src/server.js currentProjectOf): its
// decisions in their own words and the saved file selected for the next AI. Codex's check of the first Slice 2 build
// (Relay RMSG-7f29406a): a continuation starts from these, bound when the owner starts the plan, not from a blank ask.
const SOURCE_KEYS = ['kind', 'taskId', 'title', 'revision', 'decisions', 'file'];
export function normalizeSource(source) {
  const bad = () => fail('SOURCE_INVALID', 400);
  if (!source || typeof source !== 'object' || Object.keys(source).some(key => !SOURCE_KEYS.includes(key)) ||
      source.kind !== 'connector-project' || !/^T-[a-f0-9]{8}$/.test(source.taskId ?? '') || !HEX64.test(source.revision ?? '') ||
      typeof source.title !== 'string' || !source.title.trim() || source.title.length > 300 || !Array.isArray(source.decisions) ||
      source.decisions.length > 40) throw bad();
  const decisions = source.decisions.map(item => {
    if (!item || typeof item !== 'object' || !['string', 'number'].includes(typeof item.id) || typeof item.text !== 'string' ||
        !item.text.trim() || item.text.length > 4000 || (item.check !== undefined && (typeof item.check !== 'string' || item.check.length > 4000)) ||
        Object.keys(item).some(key => !['id', 'text', 'check'].includes(key))) throw bad();
    return { id: item.id, text: item.text, ...(item.check !== undefined ? { check: item.check } : {}) };
  });
  let file = null;
  if (source.file !== null) {
    const f = source.file;
    if (!f || typeof f !== 'object' || Object.keys(f).some(key => !['path', 'sha256', 'bytes', 'text', 'savedBy', 'selectedUnder'].includes(key)) ||
        (f.selectedUnder !== undefined && !HEX64.test(f.selectedUnder)) ||
        typeof f.path !== 'string' || !f.path || f.path.length > 300 || typeof f.text !== 'string' || !f.text.isWellFormed() ||
        Buffer.byteLength(f.text) > 64 * 1024 || sha(f.text) !== f.sha256 || f.bytes !== Buffer.byteLength(f.text) ||
        !['claude', 'codex'].includes(f.savedBy)) throw bad();
    file = { path: f.path, sha256: f.sha256, bytes: f.bytes, text: f.text, savedBy: f.savedBy, ...(f.selectedUnder ? { selectedUnder: f.selectedUnder } : {}) };
  }
  return { kind: source.kind, taskId: source.taskId, title: source.title, revision: source.revision, decisions, file };
}
// What must still match before work is approved or dispatched: the same project, revision, decisions and saved file, and
// that file's provenance: who saved it and the revision it was selected under (Codex, Relay RMSG-16854f29). An absent
// selectedUnder (a selection from an earlier build) matches only another absent one.
const fileOf = source => (source.file ? [source.file.path, source.file.sha256, source.file.savedBy ?? null, source.file.selectedUnder ?? null] : null);
export function sameSource(a, b) {
  return Boolean(a && b) && a.taskId === b.taskId && a.revision === b.revision && canonical(a.decisions) === canonical(b.decisions) &&
    canonical(fileOf(a)) === canonical(fileOf(b));
}
export const sourceSummary = source => ({ taskId: source.taskId, title: source.title, revision: source.revision, decisions: source.decisions,
  file: source.file ? { path: source.file.path, sha256: source.file.sha256, bytes: source.file.bytes, savedBy: source.file.savedBy,
    ...(source.file.selectedUnder ? { selectedUnder: source.file.selectedUnder } : {}) } : null });

// OI-0132 (THE_BRIDGE's repair order of 2026-12-10): the files the owner picks for a project, so his AI team can read
// them. His page reads each picked file in the browser's own file chooser and sends its bytes; the server opens no path,
// so there is no folder to escape from. Text only, small, and bound once, when he asks: every AI gets these exact bytes,
// whatever happens to the file on disk afterwards. A name is a label the owner and the AIs see; it is never opened.
export const OWNER_FILES = Object.freeze({ max: 12, fileBytes: 32 * 1024, totalBytes: 64 * 1024, nameChars: 120 });
const FILE_NAME = /^[^\x00-\x1f\x7f<>:"/\\|?*]+$/;
// Control characters a text file does not hold (tab, line feed, form feed and carriage return are text).
const NOT_TEXT = /[\x00-\x08\x0b\x0e-\x1f\x7f]/;
// A name holds no character that does not show on screen (the rule of security review F05).
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
export function normalizeFiles(files) {
  const bad = (code, name) => fail(code, 400, name);
  if (!Array.isArray(files) || !files.length) throw bad('FILES_INVALID');
  if (files.length > OWNER_FILES.max) throw bad('FILES_TOO_MANY');
  const seen = new Set();
  let total = 0;
  return files.map((item, i) => {
    const place = 'file ' + (i + 1);
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).sort().join(',') !== 'base64,name' ||
        typeof item.name !== 'string' || typeof item.base64 !== 'string') throw bad('FILES_INVALID', place);
    const name = item.name;
    if (!name.isWellFormed() || name !== name.trim() || !name.length || name.length > OWNER_FILES.nameChars || !FILE_NAME.test(name) ||
        UNSEEN.test(name) || /^\.+$/.test(name) || name.endsWith('.')) throw bad('FILE_NAME_INVALID', place);
    if (seen.has(name.toLowerCase())) throw bad('FILE_NAME_TWICE', name);
    seen.add(name.toLowerCase());
    if (item.base64.length > Math.ceil(OWNER_FILES.fileBytes / 3) * 4) throw bad('FILE_TOO_BIG', name);
    if (!BASE64.test(item.base64)) throw bad('FILES_INVALID', name);
    const data = Buffer.from(item.base64, 'base64');
    if (!data.length) throw bad('FILE_EMPTY', name);
    if (data.length > OWNER_FILES.fileBytes) throw bad('FILE_TOO_BIG', name);
    total += data.length;
    if (total > OWNER_FILES.totalBytes) throw bad('FILES_TOO_BIG');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { throw bad('FILE_NOT_TEXT', name); }
    if (NOT_TEXT.test(text)) throw bad('FILE_NOT_TEXT', name);
    if (!text.trim()) throw bad('FILE_EMPTY', name);
    return { name, sha256: sha(data), bytes: data.length, data, text };
  });
}

const titleOf = ask => {
  const first = ask.split('\n').find(text => text.trim()).trim().replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, '');
  return first.length <= 80 ? first : first.slice(0, 77).replace(/\s+\S*$/, '') + '...';
};

// The event chain: every event links to the one before it and its digest recomputes. The Shared Brain checks it before
// every action (src/brain-integrity.js); the Brain Guardian (bin/brain-guardian.mjs) reads it on a read-only connection.
export function chainOf(db) {
  let prev = ZERO;
  let count = 0;
  for (const event of db.prepare('SELECT * FROM events ORDER BY seq').all()) {
    count += 1;
    if (event.seq !== count || event.prev !== prev) return { ok: false, events: count, brokenAt: event.seq };
    let body;
    try { body = JSON.parse(event.body); } catch { return { ok: false, events: count, brokenAt: event.seq }; }
    const digest = sha(prev + '\n' + canonical({ seq: event.seq, at: event.at, actor: event.actor, kind: event.kind,
      project: event.project, body }));
    if (digest !== event.sha256) return { ok: false, events: count, brokenAt: event.seq };
    prev = digest;
  }
  return { ok: true, events: count, head: prev };
}

// OI-0137: roster is the list of AIs this Shared Brain knows, each with its maker (src/brain-plan.js). It is a value
// handed in, so that a seat can join by becoming available and so that a test can name a second AI of one maker.
// Left out, it is the built-in roster.
export function openBrain(dataDir, { mayExecute = () => true, clock = () => new Date().toISOString(), roster = ROSTER, rehearsal = false, participants = false } = {}) {
  // An eligible plan slot is an invitation, never evidence of a live connection. The keeper's private
  // identity is not a worker account. Only the pinned Gemma-based local service can take this role.
  const localInvites = participants === true && !rehearsal && roster === ROSTER;
  if (localInvites) roster = Object.freeze(ROSTER.map(item => item.id !== 'local' ? item :
    Object.freeze({ ...item, name: 'Ember via Ollama (invite)', available: true, invitationOnly: true, maker: 'google' })));
  const displayPayer = payer => rehearsal ? {payer:'simulation',text:'Offline sample. No provider account or bill.'} : {payer,text:PAYER_TEXT[payer]};
  if (!Array.isArray(roster) || !roster.length || roster.some(ai => !ai || typeof ai.id !== 'string' || !ai.id))
    throw Object.assign(new Error('BRAIN_ROSTER_INVALID'), { code: 'BRAIN_ROSTER_INVALID', status: 500 });
  const dir = dataDir ? privateDirectory(dataDir, 'brain') : null;
  const db = new DatabaseSync(dir ? path.join(dir, 'brain.sqlite') : ':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL,
      project TEXT, body TEXT NOT NULL, prev TEXT NOT NULL, sha256 TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'EVENTS_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'EVENTS_APPEND_ONLY'); END;
    CREATE TABLE IF NOT EXISTS goals (version INTEGER PRIMARY KEY, text TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL,
      event INTEGER NOT NULL, replaced_at TEXT);
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, title TEXT NOT NULL, ask TEXT NOT NULL, created_at TEXT NOT NULL,
      status TEXT NOT NULL, event INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS plans (project TEXT NOT NULL, revision INTEGER NOT NULL, source TEXT NOT NULL, body TEXT NOT NULL,
      sha256 TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, state TEXT NOT NULL, event INTEGER NOT NULL,
      PRIMARY KEY (project, revision));
    CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, project TEXT, kind TEXT NOT NULL, text TEXT NOT NULL,
      at TEXT NOT NULL, actor TEXT NOT NULL, event INTEGER NOT NULL, receipt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS project_sources (project TEXT PRIMARY KEY, body TEXT NOT NULL, sha256 TEXT NOT NULL, at TEXT NOT NULL,
      event INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS project_sources_no_update BEFORE UPDATE ON project_sources BEGIN SELECT RAISE(ABORT, 'SOURCES_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS project_sources_no_delete BEFORE DELETE ON project_sources BEGIN SELECT RAISE(ABORT, 'SOURCES_APPEND_ONLY'); END;
    CREATE TABLE IF NOT EXISTS project_source_versions (project TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, sha256 TEXT NOT NULL,
      at TEXT NOT NULL, event INTEGER NOT NULL, PRIMARY KEY (project, version));
    CREATE TRIGGER IF NOT EXISTS project_source_versions_no_update BEFORE UPDATE ON project_source_versions BEGIN SELECT RAISE(ABORT, 'SOURCES_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS project_source_versions_no_delete BEFORE DELETE ON project_source_versions BEGIN SELECT RAISE(ABORT, 'SOURCES_APPEND_ONLY'); END;
    CREATE TABLE IF NOT EXISTS project_files (project TEXT NOT NULL, position INTEGER NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL,
      bytes INTEGER NOT NULL, data BLOB NOT NULL, at TEXT NOT NULL, event INTEGER NOT NULL, PRIMARY KEY (project, position));
    CREATE TRIGGER IF NOT EXISTS project_files_no_update BEFORE UPDATE ON project_files BEGIN SELECT RAISE(ABORT, 'PROJECT_FILES_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS project_files_no_delete BEFORE DELETE ON project_files BEGIN SELECT RAISE(ABORT, 'PROJECT_FILES_APPEND_ONLY'); END;`);

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* the failed statement may already have ended the transaction */ }
      throw error;
    }
  }

  function append(actor, kind, project, body) {
    if (!ACTORS.has(actor)) throw fail('BRAIN_ACTOR_UNKNOWN', 500);
    const last = db.prepare('SELECT seq, sha256 FROM events ORDER BY seq DESC LIMIT 1').get();
    const seq = (last?.seq ?? 0) + 1;
    const prev = last?.sha256 ?? ZERO;
    const at = clock();
    const digest = sha(prev + '\n' + canonical({ seq, at, actor, kind, project, body }));
    db.prepare('INSERT INTO events (seq, at, actor, kind, project, body, prev, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(seq, at, actor, kind, project, canonical(body), prev, digest);
    return { seq, at, prev, sha256: digest };
  }

  function verifyChain() { return chainOf(db); }

  // Interface v1, section 5: the project's memory (src/project-memory.js, written by Codex to MEMORY_BOUNDARY_V1). The
  // module makes its own table and nothing else. Its two append-only triggers are made here, with the same words as
  // every other append-only table of this store, because the history check knows each trigger by its exact text and
  // holds new work on one it does not know (src/brain-integrity.js). Every write to the memory happens inside this
  // store's own transaction, called from src/brain-work.js.
  const memory = projectMemory({ db, append, sha, canonical, fail });
  for (const [table, message] of MEMORY_TRIGGERS)
    for (const op of ['update', 'delete'])
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_${op} BEFORE ${op.toUpperCase()} ON ${table} BEGIN SELECT RAISE(ABORT, '${message}'); END;`);

  const owner = actor => { if (actor !== 'owner') throw fail('OWNER_ONLY', 403); };
  // Directive 010 item 3: each AI shows the product it runs on, with a name it chose beside it once the owner sets one.
  // A label only: it changes no seat, permission, payer or record of who did what. Ember's name is her own.
  const PRODUCTS = Object.freeze({ claude: 'Claude Code', codex: 'Codex', ember: 'Ollama', local: 'Local model' });
  const OWN_NAMES = Object.freeze({ ember: 'Ember' });
  const CHOSEN = /^[A-Za-z][A-Za-z0-9' -]{0,23}$/;
  const namesOf = () => {
    const row = db.prepare("SELECT body FROM events WHERE kind = 'ai-names-set' ORDER BY seq DESC LIMIT 1").get();
    return row ? JSON.parse(row.body).names : {};
  };
  const labelOf = (ai, names = namesOf()) => { const name = names[ai] ?? OWN_NAMES[ai]; return (PRODUCTS[ai] ?? ai) + (name ? ` (${name})` : ''); };
  const labels = () => { const names = namesOf(); return Object.fromEntries(Object.keys(PRODUCTS).map(ai => [ai, labelOf(ai, names)])); };
  const currentGoal = () => plain(db.prepare('SELECT version, text, at, actor FROM goals ORDER BY version DESC LIMIT 1').get());
  const goalBinding = () => { const goal = currentGoal(); return { version: goal.version, sha256: sha(goal.text) }; };
  const currentPlan = id => db.prepare('SELECT * FROM plans WHERE project = ? ORDER BY revision DESC LIMIT 1').get(id);
  const sameGoal = (a, b) => Boolean(a && b && a.version === b.version && a.sha256 === b.sha256);
  // Codex's recheck of 3cdd962 (mailbox c56547a9): a write that binds a plan to the goal carries the goal the owner's
  // screen showed, and it is compared inside the write's own transaction. A stale screen writes nothing.
  const SHOWN = ['goalVersion', 'goalSha256'];
  const hasShown = body => Number.isInteger(body.goalVersion) && typeof body.goalSha256 === 'string' && HEX64.test(body.goalSha256);
  const checkShown = body => {
    const goal = goalBinding();
    if (body.goalVersion !== goal.version || body.goalSha256 !== goal.sha256) throw fail('GOAL_CHANGED_REOPEN');
    return goal;
  };

  // The source a plan continues: the latest version the owner carried forward, or the one bound when it was asked.
  const sourceOf = id => {
    const row = db.prepare('SELECT body, sha256 FROM project_source_versions WHERE project = ? ORDER BY version DESC LIMIT 1').get(id) ??
      db.prepare('SELECT body, sha256 FROM project_sources WHERE project = ?').get(id);
    if (!row) return null;
    if (sha(row.body) !== row.sha256) throw fail('SOURCE_INVALID', 500);
    return JSON.parse(row.body);
  };

  // OI-0132: the files the owner gave a project, in the order he picked them. Each is checked against its recorded
  // SHA-256 as it is read, and its text is the file's own bytes read as UTF-8.
  const filesOf = id => db.prepare('SELECT position, name, sha256, bytes, data FROM project_files WHERE project = ? ORDER BY position').all(id)
    .map(row => {
      const data = Buffer.from(row.data);
      if (sha(data) !== row.sha256 || data.length !== row.bytes) throw fail('PROJECT_FILE_INVALID', 500);
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { throw fail('PROJECT_FILE_INVALID', 500); }
      return { position: row.position, name: row.name, sha256: row.sha256, bytes: row.bytes, text };
    });
  // The list a screen or a receipt shows: what the rows say, with no file read, so a project on hold still opens. The
  // integrity check judges the rows.
  const fileList = id => db.prepare('SELECT name, sha256, bytes FROM project_files WHERE project = ? ORDER BY position').all(id).map(plain);

  function getProject(id) {
    if (typeof id !== 'string' || !PROJECT_ID.test(id)) throw fail('PROJECT_NOT_FOUND', 404);
    const project = db.prepare('SELECT id, title, ask, created_at AS createdAt, status FROM projects WHERE id = ?').get(id);
    if (!project) throw fail('PROJECT_NOT_FOUND', 404);
    return plain(project);
  }

  // The plan body that is hashed: the tasks, the owner's two plain choices, and the goal it was made under.
  function insertPlan(id, revision, source, plan, actor) {
    const body = canonical(plan);
    const digest = sha(body);
    const event = append(actor, 'plan-proposed', id, { revision, source, sha256: digest, plan });
    db.prepare("INSERT INTO plans (project, revision, source, body, sha256, at, actor, state, event) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?)")
      .run(id, revision, source, body, digest, event.at, actor, event.seq);
  }

  function exportJson() {
    if (!dir) return;
    const parsed = (rows, key) => rows.map(row => ({ ...row, [key]: JSON.parse(row[key]) }));
    const data = {
      format: 'spiralmesh-brain/1',
      note: 'A plain copy of this Shared Brain, rewritten after every change. brain.sqlite next to it is the working store.',
      exportedAt: clock(),
      goals: db.prepare('SELECT * FROM goals ORDER BY version').all().map(plain),
      projects: db.prepare('SELECT * FROM projects ORDER BY created_at, id').all().map(plain),
      plans: parsed(db.prepare('SELECT project, revision, source, sha256, at, actor, state, event, body FROM plans ORDER BY project, revision').all(), 'body'),
      decisions: parsed(db.prepare('SELECT * FROM decisions ORDER BY event').all(), 'receipt'),
      events: parsed(db.prepare('SELECT * FROM events ORDER BY seq').all(), 'body'),
      projectSources: parsed(db.prepare('SELECT * FROM project_sources ORDER BY event').all(), 'body'),
      projectSourceVersions: parsed(db.prepare('SELECT * FROM project_source_versions ORDER BY event').all(), 'body'),
      projectFiles: db.prepare('SELECT project, position, name, sha256, bytes, at, event, data FROM project_files ORDER BY event, position').all()
        .map(({ data, ...row }) => ({ ...row, text: Buffer.from(data).toString('utf8') })),
      ...(work ? work.exportRows() : {}),
      ...memory.exportRows(),
      chain: verifyChain(),
    };
    const file = path.join(dir, 'brain.json');
    // The plain copy follows the store. If it cannot be written now (a full disk, a file held open by another program),
    // the change is already committed in brain.sqlite and the next change rewrites the copy; nothing fails for it.
    try {
      writeFileSync(file + '.tmp', JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      renameSync(file + '.tmp', file);
    } catch { /* see above */ }
  }

  let work = null;
  if (!db.prepare('SELECT 1 FROM goals LIMIT 1').get()) {
    tx(() => {
      const event = append('spiralmesh', 'goal-set', null, { version: 1, text: PINNED_GOAL, note: 'The starting goal. Only the owner changes it.' });
      db.prepare('INSERT INTO goals (version, text, at, actor, event) VALUES (1, ?, ?, ?, ?)').run(PINNED_GOAL, event.at, 'spiralmesh', event.seq);
    });
    exportJson();
  }

  function projectView(id) {
    const project = getProject(id);
    const current = currentPlan(id);
    const body = JSON.parse(current.body);
    const items = askItems(project.ask);
    const draft = current.state === 'draft';
    const legacy = isLegacyPlan(body);
    const goalCurrent = sameGoal(body.goal, goalBinding());
    const workView = work.view(id);
    // Keep simulated roles distinct in the owner's view, including after a restart. Leave
    // the internal route checks and recorded dispatch history unchanged.
    if (rehearsal && workView?.payers) {
      for (const ai of Object.keys(workView.payers)) workView.payers[ai] = displayPayer();
      for (const task of workView.tasks) if (task.dispatch) {
        task.dispatch.route = 'offline-simulation';
        delete task.dispatch.code;
      }
    }
    // S11 (R6): a run keeps the payers its approval bound; a run approved under Beta 1 keeps claude-plan. The plan card names
    // those same payers, so the plan card and the Who pays line of one screen never name two. A plan is not changed once it
    // is approved (revisePlan and its two siblings refuse), so a project's run is always the run of the plan shown here. A
    // plan with no run yet names what an approval would bind today.
    const bound = workView?.payers ?? null;
    const payerOf = ai => bound?.[ai]?.payer ?? WORK_PAYERS[ai];
    return {
      project,
      source: sourceOf(id),
      files: fileList(id),
      askItems: items,
      plan: { revision: current.revision, source: current.source, sha256: current.sha256, at: current.at, actor: current.actor,
        state: current.state, tasks: body.tasks, leftOut: body.leftOut ?? [], unchecked: body.unchecked ?? [], goal: body.goal ?? null,
        legacy, goalCurrent, problems: draft && !legacy ? planProblems(body, items, roster) : [],
        // Fix (a): the checks whose backup checks only if the work under them moves (src/brain-plan.js).
        onlyIfWorkMoves: legacy ? [] : body.tasks.filter(task => backupOnlyIfWorkMoves(body, task)).map(task => task.id),
        payers: Object.fromEntries(planAis(body).filter(ai => WORK_PAYERS[ai])
          .map(ai => [ai, displayPayer(payerOf(ai))])), stall: STALL_MINUTES },
      revisions: db.prepare('SELECT revision, source, sha256, at, actor, state FROM plans WHERE project = ? ORDER BY revision').all(id).map(plain),
      // Each with its replacement link, when it replaced a decision or was replaced (src/brain-work.js decisionsOf).
      decisions: (linked => db.prepare('SELECT id, kind, text, at, actor, event FROM decisions WHERE project = ? ORDER BY event').all(id)
        .map(row => ({ ...plain(row), ...linked.get(row.id) })))(new Map(work.decisions(id).map(item => [item.id,
        { ...(item.replaces ? { replaces: item.replaces } : {}), ...(item.replacedBy ? { replacedBy: item.replacedBy } : {}) }]))),
      work: workView,
      integrity: (({ ok, problems, more }) => ({ ok, problems, more }))(integrity(id)),
      roster: sourceOf(id) && localInvites ? ROSTER : roster,
      labels: labels(),
    };
  }

  // Codex's security review, priority 1: an approval, a hand-off, a delivery and a saved result each first check that the
  // records they read still match their history (src/brain-integrity.js). A mismatch holds new work; Stop never waits.
  const integrity = brainIntegrity({ db, sha, canonical, verifyChain, sourceSummary,
    memoryIntegrity: (project, tools) => memory.integrity(project, tools) });
  const holdIfBroken = id => { if (!integrity(id).ok) throw fail('BRAIN_INTEGRITY_HOLD'); };
  work = brainWork({ mayExecute, rehearsal, localInvites, db, tx, append, clock, sha, canonical, fail, getProject, currentGoal, goalBinding, sameGoal, checkShown, exportJson, sourceOf,
    integrity, sameSource, sourceSummary, labelOf, filesOf, makerOf: id => makerOf(id, roster), memory, kindOf: id => seatKind(id, roster) });
  try { work.recover(); }
  catch (error) {
    // A store whose records no longer match their history still opens, so the owner can see it, stop the work and read
    // the saved files; new work stays held (src/brain-integrity.js). On a store that checks out, the error is real.
    if (integrity('*').ok) throw error;
  }

  return {
    exportFile: dir ? path.join(dir, 'brain.json') : null,

    view() {
      const goal = currentGoal();
      const checked = integrity('*');
      return {
        goal: { ...goal, sha256: sha(goal.text) },
        goalVersions: db.prepare('SELECT version, at, actor, replaced_at AS replacedAt FROM goals ORDER BY version').all().map(plain),
        projects: db.prepare('SELECT id, title, created_at AS createdAt, status FROM projects ORDER BY created_at DESC, id').all()
          .map(row => {
            const held = checked.projects[row.id] === false;
            // Route (ii) (Tally's ruling F2): codexChat is the number of a Codex task that waits for the line the person
            // types in a Codex chat, so Home can name the task and give the line. A held project offers no line: no chat
            // can open its task while it is held. Its work records are not read here either, so a record that another program
            // damaged lists the project On hold instead of failing Home (the fix-up review's blocking item). Beta 1.1
            // (ruling R5): claudeLine is the same for a Claude Code task that waits for the line typed in a Claude Code window.
            const owed = !held && row.status === 'working' ? work.needsOwner(row.id) : false;
            return { ...row, held, needsYou: held || Boolean(owed), ...(!held && owed?.why === 'codex-chat' ? { codexChat: owed.task, codexCode: owed.code } : {}),
              ...(!held && owed?.why === 'claude-line' ? { claudeLine: owed.task, claudeCode: owed.code } : {}) };
          }),
        roster,
        names: namesOf(),
        labels: labels(),
        chain: checked.chain,
        integrity: { ok: checked.ok, problems: checked.problems, more: checked.more },
      };
    },

    // The owner sets or clears the name each working AI chose, shown beside its product. Labels only.
    setNames(body, actor) {
      owner(actor);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !body.names ||
          typeof body.names !== 'object' || Array.isArray(body.names) || !Object.keys(body.names).length ||
          Object.keys(body.names).some(ai => !['claude', 'codex'].includes(ai)) ||
          Object.values(body.names).some(name => name !== null && !(typeof name === 'string' && CHOSEN.test(name.trim()))))
        throw fail('NAMES_INVALID', 400);
      const next = { ...namesOf() };
      for (const [ai, name] of Object.entries(body.names)) { if (name === null) delete next[ai]; else next[ai] = name.trim(); }
      tx(() => append(actor, 'ai-names-set', null, { names: next }));
      exportJson();
      return { names: next, labels: labels() };
    },

    project: projectView,

    setGoal(body, actor) {
      owner(actor);
      if (!body || typeof body !== 'object' || typeof body.text !== 'string' || !Number.isInteger(body.baseVersion) ||
          Object.keys(body).some(key => !['text', 'baseVersion'].includes(key))) throw fail('GOAL_INVALID', 400);
      const text = body.text.replace(/\r\n/g, '\n').trim();
      if (text.length < 10 || text.length > 600 || CONTROL.test(text)) throw fail('GOAL_INVALID', 400);
      tx(() => {
        const current = currentGoal();
        if (current.version !== body.baseVersion) throw fail('GOAL_CHANGED_REOPEN');
        if (current.text === text) throw fail('GOAL_UNCHANGED', 400);
        const version = current.version + 1;
        const event = append(actor, 'goal-changed', null, { version, text, replaces: current.version });
        db.prepare('UPDATE goals SET replaced_at = ? WHERE version = ?').run(event.at, current.version);
        db.prepare('INSERT INTO goals (version, text, at, actor, event) VALUES (?, ?, ?, ?, ?)').run(version, text, event.at, actor, event.seq);
      });
      exportJson();
      return this.view();
    },

    // source: the owner's current project as the server read it (never request text); null for a new project.
    // files (OI-0132): the files the owner picked for his AI team, as his page read them; bound here, once.
    createProject(body, actor, source = null) {
      owner(actor);
      if (!body || typeof body !== 'object' || typeof body.ask !== 'string' || Object.keys(body).some(key => !['ask', 'files'].includes(key)))
        throw fail('ASK_INVALID', 400);
      const ask = body.ask.replace(/\r\n/g, '\n').trim();
      if (ask.length < 3 || ask.length > 4000 || CONTROL.test(ask)) throw fail('ASK_INVALID', 400);
      const bound = source === null ? null : normalizeSource(source);
      const given = body.files === undefined ? [] : normalizeFiles(body.files);
      const id = 'P-' + randomBytes(4).toString('hex');
      const plan = validatePlan(starterPlan(ask, roster), askItems(ask), roster);
      tx(() => {
        const title = titleOf(ask);
        const event = append(actor, 'project-asked', id, { title, ask });
        db.prepare("INSERT INTO projects (id, title, ask, created_at, status, event) VALUES (?, ?, ?, ?, 'plan_draft', ?)")
          .run(id, title, ask, event.at, event.seq);
        if (bound) {
          const body = canonical(bound);
          const bind = append(actor, 'project-continues', id, sourceSummary(bound));
          db.prepare('INSERT INTO project_sources (project, body, sha256, at, event) VALUES (?, ?, ?, ?, ?)').run(id, body, sha(body), bind.at, bind.seq);
        }
        if (given.length) {
          const gave = append(actor, 'project-files-given', id, { files: given.map(({ name, sha256, bytes }) => ({ name, sha256, bytes })) });
          const insert = db.prepare('INSERT INTO project_files (project, position, name, sha256, bytes, data, at, event) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
          given.forEach((file, i) => insert.run(id, i + 1, file.name, file.sha256, file.bytes, file.data, gave.at, gave.seq));
        }
        insertPlan(id, 1, 'spiralmesh-starter', { ...plan, goal: goalBinding() }, 'spiralmesh');
      });
      exportJson();
      return projectView(id);
    },

    // An owner edit is stored under the goal the owner sees now. A well-formed plan is stored even with problems; the
    // screen shows them and approval waits until they are resolved.
    revisePlan(id, body, actor) {
      owner(actor);
      if (!body || typeof body !== 'object' || !Number.isInteger(body.baseRevision) || !hasShown(body) ||
          Object.keys(body).some(key => !['baseRevision', 'tasks', 'leftOut', 'unchecked', ...SHOWN].includes(key))) throw fail('PLAN_INVALID', 400);
      const project = getProject(id);
      const plan = validatePlan({ tasks: body.tasks, leftOut: body.leftOut ?? [], unchecked: body.unchecked ?? [] }, askItems(project.ask), roster);
      tx(() => {
        if (getProject(id).status !== 'plan_draft') throw fail('PLAN_APPROVED_CHANGE_LATER');
        const current = currentPlan(id);
        if (current.revision !== body.baseRevision) throw fail('PLAN_CHANGED_REOPEN');
        if (isLegacyPlan(JSON.parse(current.body))) throw fail('PLAN_NEEDS_UPGRADE');
        const next = { ...plan, goal: checkShown(body) };
        if (sha(canonical(next)) === current.sha256) throw fail('PLAN_UNCHANGED', 400);
        db.prepare("UPDATE plans SET state = 'replaced' WHERE project = ? AND revision = ?").run(id, current.revision);
        insertPlan(id, current.revision + 1, 'owner-edit', next, actor);
      });
      exportJson();
      return projectView(id);
    },

    // The owner confirms the same tasks under the goal as it is now, after the goal changed. One new revision, logged.
    reconcilePlan(id, body, actor) {
      owner(actor);
      if (!body || typeof body !== 'object' || !Number.isInteger(body.baseRevision) || !hasShown(body) ||
          Object.keys(body).some(key => !['baseRevision', ...SHOWN].includes(key))) throw fail('PLAN_INVALID', 400);
      tx(() => {
        const project = getProject(id);
        if (project.status !== 'plan_draft') throw fail('PLAN_APPROVED_CHANGE_LATER');
        const current = currentPlan(id);
        if (current.revision !== body.baseRevision) throw fail('PLAN_CHANGED_REOPEN');
        const old = JSON.parse(current.body);
        if (isLegacyPlan(old)) throw fail('PLAN_NEEDS_UPGRADE');
        const goal = checkShown(body);
        if (sameGoal(old.goal, goal)) throw fail('PLAN_UNCHANGED', 400);
        const same = validatePlan({ tasks: old.tasks, leftOut: old.leftOut ?? [], unchecked: old.unchecked ?? [] }, askItems(project.ask), roster);
        db.prepare("UPDATE plans SET state = 'replaced' WHERE project = ? AND revision = ?").run(id, current.revision);
        insertPlan(id, current.revision + 1, 'owner-reconcile', { ...same, goal }, actor);
      });
      exportJson();
      return projectView(id);
    },

    // A draft from the first Slice 1 candidate becomes one new editable revision: the same wording, ids and roles added,
    // bound to the goal the owner's screen shows. The old revision stays in the history as replaced.
    upgradePlan(id, body, actor) {
      owner(actor);
      if (!body || typeof body !== 'object' || !Number.isInteger(body.baseRevision) || !hasShown(body) ||
          Object.keys(body).some(key => !['baseRevision', ...SHOWN].includes(key))) throw fail('PLAN_INVALID', 400);
      tx(() => {
        const project = getProject(id);
        if (project.status !== 'plan_draft') throw fail('PLAN_APPROVED_CHANGE_LATER');
        const current = currentPlan(id);
        if (current.revision !== body.baseRevision) throw fail('PLAN_CHANGED_REOPEN');
        const old = JSON.parse(current.body);
        if (!isLegacyPlan(old)) throw fail('PLAN_NOT_LEGACY', 400);
        const goal = checkShown(body);
        const plan = validatePlan({ tasks: upgradeLegacyTasks(old.tasks), leftOut: [], unchecked: [] }, askItems(project.ask), roster);
        db.prepare("UPDATE plans SET state = 'replaced' WHERE project = ? AND revision = ?").run(id, current.revision);
        insertPlan(id, current.revision + 1, 'owner-upgrade', { ...plan, goal }, actor);
      });
      exportJson();
      return projectView(id);
    },

    approvePlan(id, body, actor) {
      owner(actor);
      if (!body || typeof body !== 'object' || !Number.isInteger(body.revision) || typeof body.sha256 !== 'string' ||
          !HEX64.test(body.sha256) || Object.keys(body).length !== 2) throw fail('APPROVAL_INVALID', 400);
      const receipt = tx(() => {
        const project = getProject(id);
        holdIfBroken(id);
        if (project.status !== 'plan_draft') throw fail('PLAN_ALREADY_APPROVED');
        const current = currentPlan(id);
        if (current.revision !== body.revision || current.sha256 !== body.sha256) throw fail('PLAN_CHANGED_REOPEN');
        const plan = JSON.parse(current.body);
        if (isLegacyPlan(plan)) throw fail('PLAN_NEEDS_UPGRADE');
        const goal = goalBinding();
        if (!sameGoal(plan.goal, goal)) throw fail('GOAL_CHANGED_RECONCILE');
        const items = askItems(project.ask);
        if (!plan.leftOut || planProblems(plan, items, roster).length) throw fail('PLAN_HAS_PROBLEMS');
        if (planAis(plan).includes('local') && (!roster.find(item => item.id === 'local')?.available || (localInvites && sourceOf(id))))
          throw fail('LOCAL_SEAT_NOT_JOINED');
        const decision = 'D-' + randomBytes(4).toString('hex');
        const tasks = plan.tasks.length;
        const source = sourceOf(id);
        const files = fileList(id);
        const text = `You approved plan revision ${current.revision} (${tasks} tasks) under goal version ${goal.version}` +
          (source ? `, continuing your current project "${source.title}" (${source.taskId}, revision ${source.revision.slice(0, 8)})` +
            (source.file ? ` with ${labelOf(source.file.savedBy)}'s saved ${source.file.path}` : '') +
            ` and its ${source.decisions.length} current decision${source.decisions.length === 1 ? '' : 's'}.` : '.') +
          (files.length ? ` Your AI team may read the ${files.length} file${files.length === 1 ? '' : 's'} you gave this project.` : '');
        const event = append(actor, 'plan-approved', id, { decision, revision: current.revision, sha256: current.sha256, goal, text,
          ...(source ? { source: sourceSummary(source) } : {}), ...(files.length ? { files } : {}) });
        const payers = Object.fromEntries(planAis(plan).map(ai => [ai, WORK_PAYERS[ai]]));
        const backed = plan.tasks.some(task => task.backup);
        // Slice 2: the one approval covers the plan's tasks, in order, under these payers, and nothing outside them.
        const made = { format: 'spiralmesh-brain-receipt/3', kind: 'plan-approved', decision, project: { id, title: project.title },
          goal, plan: { revision: current.revision, sha256: current.sha256, tasks },
          leftOut: plan.leftOut.map(n => ({ line: n, text: items[n - 1] })),
          unchecked: plan.unchecked.map(taskId => ({ task: plan.tasks.findIndex(task => task.id === taskId) + 1,
            title: plan.tasks.find(task => task.id === taskId).title })),
          ...(rehearsal ? { simulation:true } : {}),
          payers: Object.fromEntries(Object.entries(payers).map(([ai, payer]) => [ai, displayPayer(payer)])),
          ...(backed ? { backups: plan.tasks.map((task, i) => ({ task: i + 1, ai: task.ai, backup: task.backup ?? null,
            ...(backupOnlyIfWorkMoves(plan, task) ? { onlyIfWorkMovesTo: task.ai, when: backupWhen(task, roster) } : {}) })),
            stall: STALL_MINUTES } : {}),
          ...(source ? { source: sourceSummary(source) } : {}),
          ...(files.length ? { files } : {}),
          approvedBy: actor, approvedAt: event.at, event: { seq: event.seq, sha256: event.sha256, prev: event.prev },
          note: rehearsal ? 'Offline practice. All roles and checks are simulated. Each sample step waits for you. No AI account is used or billed.' :
            'Approving starts the tasks in this plan, in order, and nothing outside it. A check that fails sends the work back to its ' +
            'author once; after that the work waits for you. Stop is on the project screen.' + (backed ? ' If an AI stalls, the backup named on ' +
            'that task takes the same task under this approval; a check is never done by the author of the work it checks.' : '') };
        db.prepare("UPDATE plans SET state = 'approved' WHERE project = ? AND revision = ?").run(id, current.revision);
        db.prepare("UPDATE projects SET status = 'approved' WHERE id = ?").run(id);
        db.prepare('INSERT INTO decisions (id, project, kind, text, at, actor, event, receipt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(decision, id, 'plan-approved', text, event.at, actor, event.seq, JSON.stringify(made));
        made.work = work.begin(id, current, plan, decision, actor);
        if (rehearsal) made.work.payers = Object.fromEntries(Object.keys(payers).map(ai => [ai, 'simulation']));
        db.prepare('UPDATE decisions SET receipt = ? WHERE id = ?').run(JSON.stringify(made), decision);
        return made;
      });
      exportJson();
      return { ...projectView(id), receipt };
    },

    receipt(id, decisionId) {
      getProject(id);
      if (typeof decisionId !== 'string' || !DECISION_ID.test(decisionId)) throw fail('RECEIPT_NOT_FOUND', 404);
      const row = db.prepare('SELECT receipt FROM decisions WHERE id = ? AND project = ?').get(decisionId, id);
      if (!row) throw fail('RECEIPT_NOT_FOUND', 404);
      return JSON.parse(row.receipt);
    },

    // Slice 2: the work the approval started (src/brain-work.js). The runner uses work; the owner's routes use the rest.
    work,
    startWork(id, body, actor) { const out = work.startApproved(id, body, actor); return { ...projectView(id), started: out }; },
    retryWork(id, body, actor) { work.retry(id, body, actor); return projectView(id); },
    stopWork(id, body, actor) {
      if (!body || typeof body !== 'object' || Object.keys(body).length) throw fail('WORK_STOP_INVALID', 400);
      work.stop(id, actor);
      return projectView(id);
    },
    confirmWorkGoal(id, body, actor) { work.confirmGoal(id, body, actor); return projectView(id); },
    resumeWork(id, body, actor) { work.resume(id, body, actor); return projectView(id); },
    answerWorkAsk(id, body, actor) { work.answerAsk(id, body, actor); return projectView(id); },
    // OI-0146 item 7a: the basis for lifting one hold, shown to the owner once, and the lifting itself.
    workHoldBasis(id, body, actor) { const holdBasis = work.holdBasis(id, body, actor); return { ...projectView(id), holdBasis }; },
    liftWorkHold(id, body, actor) { work.liftHold(id, body, actor); return projectView(id); },
    decideWork(id, body, actor) { const out = work.decideWork(id, body, actor); return { ...projectView(id), ended: out.ended }; },
    ringClaudeAgain(id, body, actor) { work.ringClaudeAgain(id, body, actor); return projectView(id); },
    moveWorkGroup(id, body, actor) { work.moveGroup(id, body, actor); return projectView(id); },
    workReceipt(id) { getProject(id); return work.receipt(id); },
    sourceOf(id) { getProject(id); return sourceOf(id); },
    // source: the owner's current project as the server read it again (never request text), after his screen showed it.
    carrySource(id, source, actor, permits = null) { owner(actor); work.carry(id, normalizeSource(source), actor, permits); return projectView(id); },
    // Has the owner carried his current project (taskId) from revision `from` to `to`, through one or more carries? A read
    // permit on `from` is honored on `to` only then (src/shared-project.js readCompleted). A store that fails its integrity
    // check carries nothing.
    revisionCarried(taskId, from, to) {
      if (from === to) return true;
      if (!integrity().ok) return false;
      const edges = db.prepare("SELECT body FROM events WHERE kind = 'work-source-carried'").all().map(row => JSON.parse(row.body))
        .filter(body => body.source?.taskId === taskId).map(body => [body.replaces?.revision, body.source?.revision]);
      const seen = new Set([from]);
      const queue = [from];
      while (queue.length) {
        const at = queue.shift();
        for (const [a, b] of edges) if (a === at && !seen.has(b)) { if (b === to) return true; seen.add(b); queue.push(b); }
      }
      return false;
    },
    workFile(id, task, attempt) { return work.file(id, task, attempt); },

    // Interface v1, section 5: the project's memory. The owner's notes, corrections and retractions, and his view of
    // every record (src/brain-work.js). No seat reaches these.
    memoryNote(id, body, actor) { return work.memoryNote(id, body, actor); },
    memoryCorrect(id, body, actor) { return work.memoryCorrect(id, body, actor); },
    memoryRetract(id, body, actor) { return work.memoryRetract(id, body, actor); },
    memoryView(id, actor) { return work.memoryView(id, actor); },

    // Interface v1, section 3: the owner's selection of what one task's card holds for one recipient (src/brain-work.js).
    localInvites,
    participantCard(id, action, body, actor) {
      owner(actor);
      if (!localInvites || !['preview-card', 'select-card'].includes(action)) throw fail('LOCAL_SEAT_NOT_JOINED');
      return work.participantCard(id, action, body, actor);
    },
    cardPreview(id, body, actor) { return work.cardPreview(id, body, actor); },
    selectCard(id, body, actor) { const selected = work.selectCard(id, body, actor); return { ...projectView(id), selected }; },
    withdrawCardSelection(id, body, actor) { const withdrawn = work.withdrawCardSelection(id, body, actor); return { ...projectView(id), withdrawn }; },

    verify: verifyChain,
    integrity,
    close() { db.close(); },
  };
}
