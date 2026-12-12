// Key vault. A key goes in once and comes back only to an adapter making that person's call. The browser,
// prompts, records and receipts only ever see a handle. containsSecret lets the engine refuse any text that
// carries a saved key, and redact hides keys in log lines.
//
// MemoryVault keeps keys for this run only; after a restart the person enters them again.
// FileVault keeps them encrypted at rest (AES-256-GCM, key from scrypt over a passphrase the person sets in an
// environment variable). The passphrase is never written anywhere by this code.
import { randomBytes, createHmac, scrypt, createCipheriv, createDecipheriv } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';

export class MemoryVault {
  constructor() {
    this.entries = new Map();
    this.hmacKey = randomBytes(32);
  }

  async put(kind, secret) {
    if (typeof secret !== 'string' || secret.length < 8) throw new Error('VAULT_BAD_SECRET');
    const handle = 'key-' + randomBytes(9).toString('hex');
    this.entries.set(handle, { kind: String(kind), secret, addedAt: new Date().toISOString() });
    await this.persist();
    return handle;
  }

  async has(handle) { return this.entries.has(handle); }

  // The same answer without waiting, for views that must say whether a key is usable now. A memory-only vault comes
  // back empty after a restart while saved connections still name their old handles.
  holds(handle) { return typeof handle === 'string' && this.entries.has(handle); }

  async use(handle) { return this.entries.get(handle)?.secret ?? null; }

  async remove(handle) {
    this.entries.delete(handle);
    await this.persist();
  }

  // Same key, same fingerprint, so two connections on one key show as one principal. Not reversible.
  async fingerprint(handle) {
    const e = this.entries.get(handle);
    return e ? createHmac('sha256', this.hmacKey).update(e.secret).digest('hex').slice(0, 32) : null;
  }

  list() {
    return [...this.entries].map(([handle, e]) => ({ handle, kind: e.kind, addedAt: e.addedAt }));
  }

  containsSecret(text) {
    if (typeof text !== 'string' || !text) return false;
    for (const e of this.entries.values()) if (e.secret.length >= 8 && text.includes(e.secret)) return true;
    return false;
  }

  redact(text) {
    let t = String(text);
    for (const e of this.entries.values()) if (e.secret.length >= 8) t = t.split(e.secret).join('[hidden key]');
    return t;
  }

  async persist() { /* memory only */ }
}

const scryptAsync = (pass, salt) => new Promise((res, rej) => scrypt(pass, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(k))));

export class FileVault extends MemoryVault {
  static async open(file, passphrase) {
    if (typeof passphrase !== 'string' || passphrase.length < 12) throw new Error('VAULT_PASSPHRASE_TOO_SHORT');
    const v = new FileVault();
    v.file = file;
    let raw = null;
    try { raw = await fsp.readFile(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (raw) {
      const box = JSON.parse(raw);
      if (box.format !== 'spiralmesh.vault.v1') throw new Error('VAULT_FORMAT');
      v.salt = Buffer.from(box.salt, 'base64');
      v.key = await scryptAsync(passphrase, v.salt);
      let plain;
      try {
        const d = createDecipheriv('aes-256-gcm', v.key, Buffer.from(box.iv, 'base64'));
        d.setAuthTag(Buffer.from(box.tag, 'base64'));
        plain = Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8');
      } catch {
        throw new Error('VAULT_WRONG_PASSPHRASE');
      }
      const inner = JSON.parse(plain);
      v.hmacKey = Buffer.from(inner.hmacKey, 'base64');
      v.entries = new Map(inner.entries);
    } else {
      v.salt = randomBytes(16);
      v.key = await scryptAsync(passphrase, v.salt);
      await v.persist();
    }
    return v;
  }

  async persist() {
    if (!this.file) return;
    const inner = JSON.stringify({ hmacKey: this.hmacKey.toString('base64'), entries: [...this.entries] });
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([c.update(inner, 'utf8'), c.final()]);
    const box = { format: 'spiralmesh.vault.v1', cipher: 'aes-256-gcm', kdf: 'scrypt N=32768 r=8 p=1', salt: this.salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp-' + randomBytes(4).toString('hex');
    const fh = await fsp.open(tmp, 'w');
    try { await fh.writeFile(JSON.stringify(box)); await fh.sync(); } finally { await fh.close(); }
    await fsp.rename(tmp, this.file);
  }
}
