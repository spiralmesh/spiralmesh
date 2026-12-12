// Shared HTTP for adapters: one JSON request with a deadline, a size cap and an error kind the engine can
// act on. The kinds matter for money and for retries:
//   not_sent        the connection was never made; nothing reached the AI
//   rate_limited    the AI refused for a usage or rate limit (HTTP 429)
//   auth_failed     the AI refused the key or the account (HTTP 401, 402, 403)
//   bad_request     the AI refused the request itself (other 4xx)
//   provider_error  the AI service failed after receiving it (5xx, 529, unreadable reply); cost unknown
//   uncertain       no answer in time, or the connection broke after sending; outcome and cost unknown
//   too_large       the reply passed the size cap; cost unknown
// Keys travel only in request headers. Error messages never include headers or request bodies.
import { usageReportOf } from '../usage-reconciliation.js';

export class WorkerError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'WorkerError';
    this.kind = kind;
    this.status = extra.status ?? null;
    this.retryAfterMs = extra.retryAfterMs ?? null;
    this.usage = extra.usage ?? null;
    // A reply the adapter read but could not use names the model, the billing tier and the usage problem it reports, so the
    // engine admits it and applies its price rule before pricing it, as for a usable reply.
    if (extra.reply && typeof extra.reply === 'object') this.reply = readReply(extra.reply);
  }
}

// What a read reply reports about itself, and nothing else: its model, its billing tier (null when it names none), the
// adapter's code for a usage block it could not reconcile, and the report of what that block says (numbers and a fixed code,
// src/usage-reconciliation.js), which the engine reconciles before it settles the reply (Codex's review of 307d56f; the
// adversarial review of e022e21). Every error that carries a read reply carries exactly these.
export function readReply(reply) {
  const report = usageReportOf(reply.usageReport);
  return { model: typeof reply.model === 'string' ? reply.model : null, serviceTier: typeof reply.serviceTier === 'string' ? reply.serviceTier : null,
    ...(typeof reply.usageProblem === 'string' && /^[a-z][a-z_]{0,63}$/.test(reply.usageProblem) ? { usageProblem: reply.usageProblem } : {}),
    ...(report ? { usageReport: report } : {}) };
}

const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'ERR_INVALID_URL']);
export const MAX_REPLY_BYTES = 4_000_000;
export const FAILURE_BODY_BYTES = 65_536;

// One request, never retried. Two options serve only the reviewer qualification runner (src/reviewer-qualification.js):
// expectBody, the exact bytes the request body must equal or nothing is sent, and capture, an object that receives the
// HTTP status, the provider's request id and the reply text as read (a failure body up to FAILURE_BODY_BYTES), never a
// header that carries a credential. Without them the request is the same as before.
export async function requestJson(url, { method = 'POST', headers = {}, body, timeoutMs = 60_000, maxBytes = MAX_REPLY_BYTES, expectBody = null, capture = null } = {}) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (expectBody && (payload === undefined || !Buffer.from(payload, 'utf8').equals(expectBody)))
    throw new WorkerError('not_sent', 'The request differs from its frozen bytes, so nothing was sent.');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { method, headers, body: payload, signal: ac.signal, redirect: 'error' });
  } catch (e) {
    clearTimeout(timer);
    const code = e?.cause?.code ?? e?.code;
    if (e?.name === 'AbortError') throw new WorkerError('uncertain', 'no answer before the deadline');
    if (NOT_SENT_CODES.has(code)) throw new WorkerError('not_sent', 'could not connect (' + code + ')');
    throw new WorkerError('uncertain', 'the connection failed');
  }
  if (capture) {
    capture.status = res.status;
    const id = res.headers.get('request-id');
    if (typeof id === 'string' && /^[\w-]{1,200}$/.test(id)) capture.requestId = id;
  }
  // None of the failure bodies is used. Release the stream before processing trusted status fields.
  if (res.status >= 400) {
    if (capture) { try { capture.text = await readCapped(res, FAILURE_BODY_BYTES); } catch { capture.text = null; } }
    clearTimeout(timer);
    try { await res.body?.cancel(); } catch { /* the connection may already be closed */ }
    const status = res.status;
    if (status === 429) throw new WorkerError('rate_limited', 'usage or rate limit', {status, retryAfterMs:retryAfter(res.headers.get('retry-after'))});
    if (status === 529) throw new WorkerError('overloaded','The service is temporarily overloaded.', {status,retryAfterMs:retryAfter(res.headers.get('retry-after'))});
    if ([401,402,403].includes(status)) throw new WorkerError('auth_failed', 'the key or account was refused', {status});
    if (status < 500) throw new WorkerError('bad_request', 'the request was refused', {status});
    throw new WorkerError('provider_error', 'the service failed', {status});
  }
  let text;
  try {
    text = await readCapped(res, maxBytes);
  } catch (e) {
    clearTimeout(timer);
    if (e instanceof WorkerError) throw e;
    if (e?.name === 'AbortError') throw new WorkerError('uncertain', 'the reply did not finish before the deadline');
    throw new WorkerError('uncertain', 'the reply broke off');
  }
  clearTimeout(timer);
  if (capture) capture.text = text;
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (json === null) throw new WorkerError('provider_error', 'the reply was not JSON', { status: res.status });
  return { status: res.status, json };
}

async function readCapped(res, maxBytes) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* already closed */ }
      throw new WorkerError('too_large', 'the reply was larger than allowed');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

function retryAfter(v) {
  if (!v) return null;
  const seconds = Number(v);
  const ms = Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : Date.parse(v) - Date.now();
  return Number.isSafeInteger(ms) && ms >= 0 ? ms : null;
}

export function joinUrl(base, path) {
  return String(base).replace(/\/+$/, '') + path;
}
