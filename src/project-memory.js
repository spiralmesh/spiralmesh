// OI-0121 • MEMORY_BOUNDARY_V1. The caller authenticates the actor, supplies
// the live grant and holds the Brain transaction. Only resolve() feeds a card.
import { randomBytes } from 'node:crypto';

export const MEMORY_FORMAT = 'spiralmesh-project-memory/1';
export const MEMORY_TRIGGERS = Object.freeze([Object.freeze(['memory_records', 'MEMORY_APPEND_ONLY'])]);
export const MEMORY_KINDS = Object.freeze(['task-fact', 'correction', 'next-action', 'open-question', 'note']);
export const MEMORY_STATEMENT_TYPES = Object.freeze(['observation', 'reported_statement', 'inference', 'unresolved']);
export const MEMORY_ASSERTORS = Object.freeze(['owner', 'spiralmesh', 'claude', 'codex', 'local']);
export const MEMORY_SOURCE_KINDS = Object.freeze(['task_result', 'decision', 'verdict', 'user_statement']);
export const MEMORY_EVENT_KINDS = Object.freeze(['memory-recorded', 'memory-corrected', 'memory-retracted']);
export const MEMORY_LIMITS = Object.freeze({
  contentBytes: 8192, uncertaintyBytes: 1024, sources: 16, sourceRefChars: 200, refsPerCard: 16,
});

export const MEMORY_DDL = `
  CREATE TABLE IF NOT EXISTS memory_records (
    project TEXT NOT NULL, record TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL,
    statement_type TEXT, content TEXT, contentSha256 TEXT, uncertainty TEXT,
    sources TEXT NOT NULL, assertor TEXT NOT NULL, writtenBy TEXT NOT NULL, supersedes TEXT,
    sha256 TEXT NOT NULL, at TEXT NOT NULL, event INTEGER NOT NULL UNIQUE,
    PRIMARY KEY (project, record, version)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS memory_project_events ON memory_records(project, event);`;

const BASE = ['record', 'baseVersion', 'baseSha256'];
const DATA = ['kind', 'statement_type', 'content', 'sources'];
const recordId = s => typeof s === 'string' && /^M-[a-f0-9]{8}$/.test(s);
const projectId = s => typeof s === 'string' && /^P-[a-f0-9]{8}$/.test(s);
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const positive = n => Number.isSafeInteger(n) && n >= 1;
const text = (s, limit) => typeof s === 'string' && s.length > 0 && s.length <= limit &&
  s.isWellFormed() && !s.includes('\0') && Buffer.byteLength(s, 'utf8') <= limit;
const allowed = (actor, kind) => actor === 'owner' ? ['note', 'correction', 'open-question'].includes(kind) :
  actor === 'spiralmesh' && ['task-fact', 'correction', 'next-action', 'open-question'].includes(kind);

// Only plain data can participate in a digest. Never silently omit an extra
// field, invoke a getter, or let canonical JSON turn undefined into null.
function fields(x, required, optional = []) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const proto = Object.getPrototypeOf(x);
  if (proto !== Object.prototype && proto !== null) return false;
  return required.every(key => Object.hasOwn(x, key)) && Reflect.ownKeys(x).every(key => {
    if (!required.includes(key) && !optional.includes(key)) return false;
    const d = Object.getOwnPropertyDescriptor(x, key);
    return d.enumerable && Object.hasOwn(d, 'value') && d.value !== undefined;
  });
}

function list(x, limit) {
  if (!Array.isArray(x) || Object.getPrototypeOf(x) !== Array.prototype ||
      x.length > limit || Reflect.ownKeys(x).length !== x.length + 1) return false;
  for (let i = 0; i < x.length; i++) {
    const d = Object.getOwnPropertyDescriptor(x, i);
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) return false;
  }
  return true;
}

function sourceOK(s) {
  return fields(s, ['source_kind', 'source_ref', 'claimed_assertor']) &&
    MEMORY_SOURCE_KINDS.includes(s.source_kind) && MEMORY_ASSERTORS.includes(s.claimed_assertor) &&
    text(s.source_ref, 4 * MEMORY_LIMITS.sourceRefChars) && !/\p{Cc}/u.test(s.source_ref) &&
    [...s.source_ref].length <= MEMORY_LIMITS.sourceRefChars;
}

function validData(input, actor) {
  const uncertain = ['inference', 'unresolved'].includes(input.statement_type);
  return MEMORY_KINDS.includes(input.kind) && MEMORY_STATEMENT_TYPES.includes(input.statement_type) &&
    text(input.content, MEMORY_LIMITS.contentBytes) &&
    (Object.hasOwn(input, 'uncertainty') ? text(input.uncertainty, MEMORY_LIMITS.uncertaintyBytes) : !uncertain) &&
    (!Object.hasOwn(input, 'assertor') || (MEMORY_ASSERTORS.includes(input.assertor) &&
      (actor !== 'owner' || input.assertor === 'owner'))) &&
    list(input.sources, MEMORY_LIMITS.sources) && input.sources.every(sourceOK);
}

function revisionBody(row) {
  const { project, record, version, kind, statement_type = null, contentSha256 = null, uncertainty = null,
    sources, assertor, writtenBy, supersedes } = row;
  return { format: MEMORY_FORMAT, project, record, version, kind, statement_type, contentSha256,
    uncertainty, sources, assertor, writtenBy, supersedes };
}

// Deliberately narrower than the owner view. Neither content nor uncertainty
// is copied into the append-only audit chain.
function eventBody(row) {
  const { record, version, kind, sha256, assertor, sources, supersedes } = row;
  return { record, version, kind, sha256, assertor, sources, supersedes,
    ...(row.content === undefined ? {} : { statement_type: row.statement_type, contentSha256: row.contentSha256 }) };
}
function decode(raw) {
  const row = { ...raw, sources: JSON.parse(raw.sources),
    supersedes: raw.supersedes === null ? null : JSON.parse(raw.supersedes) };
  for (const key of ['statement_type', 'contentSha256', 'content', 'uncertainty']) {
    if (row[key] === null) delete row[key];
  }
  return row;
}

export function projectMemory({ db, append, sha, canonical, fail }) {
  db.exec(MEMORY_DDL);
  const insert = db.prepare(`INSERT INTO memory_records
    (project, record, version, kind, statement_type, content, contentSha256, uncertainty, sources,
     assertor, writtenBy, supersedes, sha256, at, event) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const find = db.prepare('SELECT 1 FROM memory_records WHERE project = ? AND record = ?');
  // Compare persisted text bytes too. A decoder that stops at an embedded
  // NUL must not make a damaged row appear identical to its old value.
  const rowsFor = 'SELECT *, CAST(content AS BLOB) AS rawText, CAST(uncertainty AS BLOB) AS rawUncertainty ' +
    'FROM memory_records WHERE project = ?';
  const allRows = db.prepare(rowsFor + ' ORDER BY event');
  const oneRecord = db.prepare(rowsFor + ' AND record = ? ORDER BY event');
  const events = 'SELECT seq, project, actor, kind, at, body FROM events WHERE project = ? AND kind IN (?,?,?)';
  const allEvents = db.prepare(events);
  const oneEvents = db.prepare(events + " AND json_extract(body, '$.record') = ?");
  const invalid = () => fail('MEMORY_ROW_INVALID', 500);
  const badInput = () => fail('MEMORY_INPUT_INVALID', 400);
  const unknown = () => fail('MEMORY_REF_UNKNOWN', 404);

  // Check the records in both directions. A spurious highest version must
  // not win, and losing the latest row must not resurrect its predecessor.
  // With a record filter, fetch only that record's rows and audit entries.
  function inspect(project, record, problem) {
    const chains = new Map();
    const problems = new Set();
    function report(id, version, reason) {
      const key = project + '/' + (recordId(id) ? id : '?') + '/' + (positive(version) ? version : '?');
      if (problems.has(key + ':' + reason)) return;
      problems.add(key + ':' + reason);
      problem('memory_records', key, reason);
    }
    const rows = record ? oneRecord.all(project, record) : allRows.all(project);
    const audit = record ? oneEvents.all(project, ...MEMORY_EVENT_KINDS, record) : allEvents.all(project, ...MEMORY_EVENT_KINDS);
    const bySeq = new Map(audit.map(e => [e.seq, e]));
    for (const { rawText, rawUncertainty, ...raw } of rows) {
      const event = bySeq.get(raw.event);
      bySeq.delete(raw.event);
      const issue = reason => report(raw.record, raw.version, reason);
      let row;
      try { row = decode(raw); } catch { issue('differs'); continue; }
      const chain = chains.get(row.record) ?? [];
      const previous = chain.at(-1);
      const tomb = row.content === undefined;
      const expectedKind = tomb ? 'memory-retracted' : previous ? 'memory-corrected' : 'memory-recorded';
      if (!projectId(row.project) || !recordId(row.record) || !MEMORY_KINDS.includes(row.kind) ||
          !positive(row.event) || !row.at || (tomb
            ? row.writtenBy !== 'owner' || row.assertor !== 'owner' || !list(row.sources, 0) ||
              row.contentSha256 !== undefined || row.statement_type !== undefined || row.uncertainty !== undefined
            : !allowed(row.writtenBy, row.kind) || !validData(row, row.writtenBy))) issue('differs');
      if (row.version !== chain.length + 1 || (previous
        ? previous.content === undefined || previous.kind !== row.kind ||
          canonical(row.supersedes) !== canonical({ version: previous.version, sha256: previous.sha256 })
        : tomb || row.supersedes !== null || raw.supersedes !== null)) issue('order');
      if ((!tomb && sha(row.content) !== row.contentSha256) || (!tomb && !Buffer.from(row.content).equals(rawText)) ||
          (row.uncertainty !== undefined && !Buffer.from(row.uncertainty).equals(rawUncertainty)) ||
          sha(canonical(revisionBody(row))) !== row.sha256) issue('digest');
      if (!event || event.kind !== expectedKind || event.project !== row.project ||
          event.actor !== row.writtenBy || event.at !== row.at) issue('event');
      else if (event.body !== canonical(eventBody(row))) issue('differs');
      chain.push(row);
      chains.set(row.record, chain);
    }
    for (const e of bySeq.values()) {
      let body;
      try { body = JSON.parse(e.body); } catch { /* report an unidentifiable event without exposing text */ }
      report(body?.record, body?.version, 'count');
    }
    return { chains, ok: problems.size === 0 };
  }

  function checked(project, record) {
    try {
      const { chains, ok } = inspect(project, record, () => {});
      if (ok) return chains;
    } catch { /* Malformed storage is never forwarded to a reader. */ }
    throw invalid();
  }
  function versions(project, record) {
    if (!recordId(record)) throw unknown();
    const chain = checked(project, record).get(record);
    if (!chain) throw unknown();
    return chain;
  }

  function write(operation, actor, project, input) {
    const fresh = operation === 'record';
    const tomb = operation === 'retract';
    if (actor !== 'owner' && (actor !== 'spiralmesh' || tomb)) throw fail('MEMORY_ACTOR_REFUSED', 403);
    if (!projectId(project) || !fields(input, tomb ? BASE : fresh ? DATA : [...BASE, ...DATA],
      tomb ? [] : ['assertor', 'uncertainty'])) throw badInput();
    if (!fresh && (!recordId(input.record) || !positive(input.baseVersion) || !digest(input.baseSha256))) throw badInput();
    if (!tomb) {
      if (!validData(input, actor)) throw badInput();
      if (!allowed(actor, input.kind)) throw fail('MEMORY_ACTOR_REFUSED', 403);
    }

    // The caller takes BEGIN IMMEDIATE before we read the head. Without it
    // the event and its row could commit separately. Never begin or commit here.
    if (!db.isTransaction) throw invalid();
    let record, previous;
    if (fresh) {
      do { record = 'M-' + randomBytes(4).toString('hex'); } while (find.get(project, record));
    } else {
      record = input.record;
      previous = versions(project, record).at(-1);
      if (previous.content === undefined) throw fail('MEMORY_RETRACTED');
      if (previous.version !== input.baseVersion || previous.sha256 !== input.baseSha256)
        throw fail('MEMORY_VERSION_CONFLICT');
      if (!tomb && previous.kind !== input.kind) throw badInput();
    }
    const version = previous ? previous.version + 1 : 1;
    const row = {
      project, record, version, kind: tomb ? previous.kind : input.kind,
      writtenBy: actor, assertor: !tomb && Object.hasOwn(input, 'assertor') ? input.assertor : actor,
      sources: tomb ? [] : input.sources.map(s => ({ ...s })),
      supersedes: previous ? { version: previous.version, sha256: previous.sha256 } : null,
    };
    if (!tomb) {
      row.statement_type = input.statement_type;
      row.content = input.content;
      row.contentSha256 = sha(row.content);
      if (Object.hasOwn(input, 'uncertainty')) row.uncertainty = input.uncertainty;
    }
    row.sha256 = sha(canonical(revisionBody(row)));
    const kind = tomb ? 'memory-retracted' : fresh ? 'memory-recorded' : 'memory-corrected';
    const { seq, at } = append(actor, kind, project, eventBody(row));
    insert.run(project, record, version, row.kind, row.statement_type ?? null, row.content ?? null,
      row.contentSha256 ?? null, row.uncertainty ?? null, canonical(row.sources), row.assertor, actor,
      row.supersedes ? canonical(row.supersedes) : null, row.sha256, at, seq);
    return { record, version, sha256: row.sha256, ...(tomb ? {} : { contentSha256: row.contentSha256 }), event: seq };
  }

  const status = row => row.content === undefined ? 'retracted' : 'current';
  return {
    record: (actor, project, input) => write('record', actor, project, input),
    correct: (actor, project, input) => write('correct', actor, project, input),
    retract: (actor, project, input) => write('retract', actor, project, input),
    current(project) {
      return Array.from(checked(project).values(), chain => {
        const head = chain.at(-1);
        return { ...head, status: status(head), versions: chain.length };
      });
    },
    history(project, record) {
      const chain = versions(project, record);
      return chain.map((row, i) => ({ ...row, status: i === chain.length - 1 ? status(row) : 'superseded' }));
    },
    resolve(project, refs) {
      const seen = new Set();
      if (!list(refs, MEMORY_LIMITS.refsPerCard)) throw fail('MEMORY_REFS_INVALID', 400);
      for (const ref of refs) {
        if (!fields(ref, ['record', 'version', 'sha256']) || !recordId(ref.record) ||
            !positive(ref.version) || !digest(ref.sha256) || seen.has(ref.record)) throw fail('MEMORY_REFS_INVALID', 400);
        seen.add(ref.record);
      }
      return refs.map(ref => {
        const head = versions(project, ref.record).at(-1);
        if (head.version !== ref.version || head.content === undefined) throw fail('MEMORY_REF_NOT_CURRENT');
        if (head.sha256 !== ref.sha256) throw fail('MEMORY_REF_DIGEST');
        // Never spread a storage row into worker data.
        return { record: head.record, version: head.version, sha256: head.sha256, kind: head.kind,
          statement_type: head.statement_type, content: head.content, standing: 'information',
          writtenBy: { actor: head.writtenBy, assertor: head.assertor, stampedBy: 'spiralmesh' },
          ...(head.uncertainty === undefined ? {} : { uncertainty: head.uncertainty }) };
      });
    },
    integrity(project, { problem }) {
      return inspect(project, null, problem).ok;
    },
    exportRows() {
      return { memoryRecords: db.prepare('SELECT * FROM memory_records ORDER BY event').all().map(decode) };
    },
  };
}
