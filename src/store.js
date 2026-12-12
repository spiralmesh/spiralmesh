// Job storage. FileStore writes the whole state to a new file, flushes it to disk and renames it over the
// old one, so a crash leaves either the previous state or the next one, never half of one. Saves run one
// after another in call order. MemoryStore keeps a copy in memory for tests.
import { promises as fsp } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

export class MemoryStore {
  constructor() { this.data = null; this.saves = 0; }
  async load() { return this.data ? structuredClone(this.data) : null; }
  async save(state) { this.data = structuredClone(state); this.saves += 1; }
}

export class FileStore {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'state.json');
    this.tail = Promise.resolve();
    this.saves = 0;
  }

  async load() {
    try {
      const raw = await fsp.readFile(this.file, 'utf8');
      const s = JSON.parse(raw);
      if (s.format !== 'spiralmesh.state.v1') throw new Error('STATE_FORMAT');
      return s;
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }

  save(state) {
    const text = JSON.stringify(state);
    const job = this.tail.then(async () => {
      await fsp.mkdir(this.dir, { recursive: true, mode:0o700 });
      const tmp = this.file + '.tmp-' + randomBytes(4).toString('hex');
      const fh = await fsp.open(tmp, 'wx', 0o600);
      try { await fh.writeFile(text); await fh.sync(); } finally { await fh.close(); }
      await fsp.rename(tmp, this.file);
      this.saves += 1;
    });
    this.tail = job.catch(() => undefined);
    return job;
  }
}
