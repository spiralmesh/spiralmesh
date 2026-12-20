// OI-0146, item 6 (Tally): the desktop's own checks for the oi-0146/1 contract (Codex's frozen contract.md, sha256
// 63772411...): the text rule a shared line must meet before the owner's preview, and the check of a Connector receipt
// for a project write. Written from the contract and from reading Codex's Connector C1 (project-schema.ts,
// project-proof.ts, receipts.ts at 0e8a318), never imported from it: the desktop checks with its own code, against a
// Connector key the owner pinned separately, never a key that a reply names. A receipt that passes proves that the
// Connector signed this write of this request by this seat; it says nothing about a model, a person or an effect.
import { createHash, createPublicKey, verify } from 'node:crypto';

export const SHARE_CONTRACT = 'oi-0146/1';
export const SHARE_SERVICE = 'ARTICLE 11 AI Connector';
const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');

// Sorted keys, no spaces, safe integers only (receipts.ts canonical). The body a receipt signs is this text of it.
export function canonical(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw Error('CANONICAL_NUMBER');
    if (value === undefined) throw Error('CANONICAL_UNDEFINED');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
  return '{' + keys.map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

// The ids of the contract: a literal prefix, an underscore and 32 lowercase hex digits.
export const ID = Object.freeze({ project: 'p', seat: 's', invite: 'i', task: 't', action: 'x', case: 'c', operation: 'o' });
export const isId = (kind, value) => typeof value === 'string' && new RegExp('^' + ID[kind] + '_[0-9a-f]{32}$').test(value);

// N2 of my C1 review: the Connector refuses a line that breaks this rule, so the owner is never shown a line that
// would be refused. One line of 3 to 240 characters of plain words: letters, numbers, spaces and plain punctuation, with
// a letter; no word with a dot inside (a file name, e.g.), no 8 hex characters together (a task code, or a date written
// 20261215), no run of 33 letters, digits or hyphens, no percent code, no bearer word, nothing that looks like a log
// line, no space at either end. Slashes, links, quotes of code and line breaks fail the character list. The
// Connector screens for secrets and private matters too; that screen is its own, and a refusal there sends nothing.
const PROSE = /^[\p{L}\p{M}\p{N} ,.!?;:()'’"“”‘–—+%-]+$/u;
const DOTTED = /\.[\p{L}\p{M}\p{N}-]/u;
const TASK_CODE = /\b[0-9a-f]{8}\b/i;
const LONG_RUN = /[a-z0-9-]{33,}|%[a-f0-9]{2}/i;
const BEARER = /\bbearer\s+\S+/i;
const LOG_LINE = /(?:^\d{2,4}[-:]\d{2}[-:]\d{2}|^(?:DEBUG|TRACE|WARN|INFO|ERROR|FATAL)\b\s*[:-]|\b(?:stack trace|traceback|log entry)\b)/i;
export function shareText(value) {
  if (typeof value !== 'string' || value.length > 480 || value !== value.trim()) return false;
  const count = [...value].length;
  if (count < 3 || count > 240 || !PROSE.test(value)) return false;
  const folded = value.normalize('NFKC');
  return PROSE.test(folded) && /\p{L}/u.test(folded) && !DOTTED.test(folded) && !TASK_CODE.test(folded) &&
    !LONG_RUN.test(folded) && !BEARER.test(folded) && !LOG_LINE.test(folded);
}

export const keyIdFor = x => 'k_' + sha('ed25519:' + x).slice(0, 16);
// Each project's receipts sit on their own chain (project-proof.ts projectChain), named by this reference.
export const ownerRefFor = project => sha('spiralmesh-owner:' + 'oi-0146/1/'.padEnd(201, '-') + project).slice(0, 32);

const RECEIPT_KEYS = ['body', 'created_at', 'key_id', 'receipt_hash', 'receipt_id', 'seq', 'signature'];

// null when the receipt is the Connector's signed record of exactly this request, written by this seat through this
// app, at the revision after request.expected, on this project's chain after previous (when given); otherwise the
// first check that failed. key is the pinned public key: { kty: 'OKP', crv: 'Ed25519', x, kid }.
export function receiptProblem(receipt, request, { seat, app, key, previous }) {
  try {
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
        Object.keys(receipt).sort().join(',') !== RECEIPT_KEYS.join(',')) return 'RECEIPT_SHAPE';
    const b = receipt.body;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return 'RECEIPT_SHAPE';
    const stamp = b.project_write;
    if (!key || key.kty !== 'OKP' || key.crv !== 'Ed25519' || typeof key.x !== 'string' || key.kid !== keyIdFor(key.x)) return 'KEY_NOT_PINNED';
    if (b.v !== 1 || b.service !== SHARE_SERVICE || b.action !== 'project.write') return 'RECEIPT_KIND';
    if (b.written_by !== seat || b.subject !== request.project) return 'RECEIPT_SUBJECT';
    if (b.subject_version !== request.expected + 1 || b.seq !== b.subject_version || b.seq !== receipt.seq) return 'RECEIPT_REVISION';
    if (b.created_at !== receipt.created_at || b.receipt_id !== receipt.receipt_id || b.key_id !== receipt.key_id) return 'RECEIPT_WRAPPER';
    if (b.key_id !== key.kid) return 'RECEIPT_KEY';
    if (b.owner_ref !== ownerRefFor(request.project)) return 'RECEIPT_CHAIN';
    if ((previous !== undefined && b.prev_hash !== previous) || (receipt.seq === 1 && b.prev_hash !== 'GENESIS')) return 'RECEIPT_PREVIOUS';
    if (!stamp || typeof stamp !== 'object' || stamp.operation !== request.operation || stamp.op !== request.op || stamp.app !== app ||
        !Number.isSafeInteger(stamp.epoch) || typeof stamp.salt !== 'string' || !/^[a-f0-9]{32}$/.test(stamp.salt)) return 'RECEIPT_STAMP';
    // A host can audit a redacted project event without retaining the contributor's text.
    // A redacted stub never authenticates actual words. Visible words are checked separately.
    const stub = ['contribute','correct','quarantine','verify'].includes(request.op) &&
      request.v===1 && Object.keys(request).sort().join(',')==='data,expected,op,operation,project,v' &&
      Object.keys(request.data).join(',')==='content_hash';
    if (stub ? !/^[a-f0-9]{64}$/.test(b.content_hash) || b.content_hash !== request.data.content_hash
             : b.content_hash !== sha(stamp.salt + ':' + canonical(request))) return 'RECEIPT_REQUEST';
    const text = canonical(b);
    if (sha(text) !== receipt.receipt_hash) return 'RECEIPT_HASH';
    const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key.x }, format: 'jwk' });
    if (typeof receipt.signature !== 'string' || !/^[A-Za-z0-9_-]+$/.test(receipt.signature)) return 'RECEIPT_SIGNATURE';
    return verify(null, Buffer.from(text, 'utf8'), publicKey, Buffer.from(receipt.signature, 'base64url')) ? null : 'RECEIPT_SIGNATURE';
  } catch {
    return 'RECEIPT_SHAPE';
  }
}
