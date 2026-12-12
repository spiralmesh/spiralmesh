// Hash-chained receipt log, one per run. Each entry hashes its own body and the previous entry's hash.
// verifyChain names the first broken entry. A cut-off tail can only be caught against a head and count
// kept somewhere else, so verifyChain takes them as an optional anchor and says when none was given.
import { deepFreeze, digest } from './canon.js';

export const GENESIS = '0'.repeat(64);

export class Ledger {
  constructor(clock) {
    this.clock = clock;
    this.list = [];
    this.tail = Promise.resolve();
  }

  // Appends run one after another, so each entry sees the finished entry before it. A failed append
  // (a value JSON cannot carry) adds nothing and does not block the appends after it.
  append(type, runId, data) {
    const data2 = structuredClone(data ?? {});
    const job = this.tail.then(async () => {
      const prev = this.list.length ? this.list[this.list.length - 1].hash : GENESIS;
      const body = { seq: this.list.length + 1, at: new Date(this.clock()).toISOString(), type, runId, data: data2, prev };
      const hash = await digest(body);
      const entry = deepFreeze({ ...body, hash });
      this.list.push(entry);
      return entry;
    });
    this.tail = job.catch(() => undefined);
    return job;
  }

  entries() {
    return this.list.map((e) => structuredClone(e));
  }

  head() {
    const n = this.list.length;
    return { count: n, head: n ? this.list[n - 1].hash : GENESIS };
  }
}

export async function verifyChain(entries, anchor) {
  if (!Array.isArray(entries)) return { ok: false, brokenSeq: 0, reason: 'NOT_A_LIST' };
  let prev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || typeof e !== 'object' || e.seq !== i + 1) return { ok: false, brokenSeq: i + 1, reason: 'SEQ' };
    if (e.prev !== prev) return { ok: false, brokenSeq: e.seq, reason: 'PREV' };
    const { hash, ...body } = e;
    let actual;
    try {
      actual = await digest(body);
    } catch {
      return { ok: false, brokenSeq: e.seq, reason: 'NOT_JSON' };
    }
    if (actual !== hash) return { ok: false, brokenSeq: e.seq, reason: 'HASH' };
    prev = hash;
  }
  if (anchor) {
    if (anchor.count !== entries.length) return { ok: false, brokenSeq: entries.length + 1, reason: 'COUNT' };
    if (anchor.head !== prev) return { ok: false, brokenSeq: entries.length, reason: 'HEAD' };
    return { ok: true, count: entries.length, head: prev, tail: 'anchored' };
  }
  return { ok: true, count: entries.length, head: prev, tail: 'not anchored' };
}
