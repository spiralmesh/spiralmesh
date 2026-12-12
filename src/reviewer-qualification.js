// The bounded reviewer qualification runner (Codex's blind-pair operator packet, READ-FIRST.md, "Existing app constraint" and
// "When a compatible, reviewed operator is available"; his review of 3dc77f8, decision 5). It exists only when the app is
// launched with SPIRALMESH_REVIEWER_QUALIFICATION_DIR (the operator packet folder) and
// SPIRALMESH_REVIEWER_QUALIFICATION_FREEZE_SHA256 (the SHA-256 of its PAIR-FREEZE.json). It has no customer-facing page.
//
// It sends at most the two frozen reviewer requests of that packet: one case per owner request, the next unused case of
// order.json, and only while no earlier case stopped the run. Before any send it binds the packet (bindPacket): the freeze
// hash, the order, two rows, a two-call plan, the $0.50 cap, the endpoint and model, each frozen body's hash and shape, each
// body rebuilt from its frozen inputs through the shipped cloudRequest, requestDigest and Anthropic body, and each row's
// token limits and reservation by the engine's own formula at the trusted price. A case's intent (CASE-ID.dispatch.json)
// is created exclusively and flushed before any network I/O, and a case with an intent is never sent again: not after a
// refresh, a duplicate request, a crash or a restart. The request goes through the existing Anthropic adapter, with its
// own headers, the key the owner typed into the app for a qualifying connection, and the transport's guard that the body
// equals the frozen bytes; nothing in the path retries. The reply is read by the adapter's own checks, the engine's model
// admission and price rule, and the cloud reviewer turn's review validation, and its usage is reconciled with the frozen
// token limits and with itself (its output breakdown and its usage steps). A clean reply is measured at the trusted price;
// anything else keeps its whole reservation as unknown, or the usage it reported at the trusted price where that is larger.
// A surprise (another model or none, another tier or geography, unpriced, unreconciled or contradictory usage, an overrun, a
// transport failure or an uncertain outcome) stops the run, so the other case is never sent, and a restart never lowers a
// charge already in the ledger or shown by a reply record. A refused or malformed review on a clean reply consumes its slot
// and the run goes on.
//
// Records: <data dir>/reviewer-qualification/<first 16 hex of the freeze hash>/, holding CASE-ID.dispatch.json,
// CASE-ID.response.json and CASE-ID.outcome.json as the packet's pin-outputs.py expects, and the runner's own hash-chained
// ledger.jsonl. The ledger is what counts: it names the SHA-256 of each intent and reply record and of each outcome's
// content, the stop and the charge are read from it, and a record that differs from its entry refuses every further send.
// The one-send guarantee holds for this records folder, so the pair is sent from one data folder only.
//
// No key enters any record, answer, log or error. A reply is screened as its records would be written, with what it
// carried that they leave out: a saved key, or a string shaped like a key (the engine's own screen), anywhere in it, also
// spelled with JSON escapes or sent in a header, holds the reply as a credential and leaves no part of it in the records.
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { cloudRequest, requestDigest } from './adapters/cloud-project.js';
import { anthropicBody } from './adapters/models.js';
import { modelAdmission, tierCovered, trustedPrice } from './prices.js';
import { CLOUD_ROUTE, KEY_SHAPE, promptTokenBound, reservationMicros } from './jobs.js';
import { estimateUsage } from './job-billing.js';
import { limitContradiction, reportedMicros, safeMicros, selfContradiction } from './usage-reconciliation.js';

export const QUALIFICATION_DIR_SETTING = 'SPIRALMESH_REVIEWER_QUALIFICATION_DIR';
export const QUALIFICATION_FREEZE_SETTING = 'SPIRALMESH_REVIEWER_QUALIFICATION_FREEZE_SHA256';
export const QUALIFICATION = Object.freeze({
  kind: CLOUD_ROUTE.reviewer.kind, model: CLOUD_ROUTE.reviewer.model, baseUrl: CLOUD_ROUTE.reviewer.baseUrl,
  endpoint: CLOUD_ROUTE.reviewer.baseUrl + '/v1/messages', replyTier: CLOUD_ROUTE.reviewer.serviceTier,
  planCallLimit: 2, capMicros: 500_000, maxOutputTokens: 8000, serviceTier: 'standard_only', inferenceGeo: 'global',
});
export const RECORDS_FOLDER = 'reviewer-qualification';
const LEDGER = 'ledger.jsonl';
const GENESIS = '0'.repeat(64);
const CASE_ID = /^case-[a-f0-9]{6}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const RECORD = /^(case-[a-f0-9]{6})\.(dispatch|response|outcome)\.json$/;
const BODY_KEYS = JSON.stringify(['model', 'max_tokens', 'system', 'messages', 'inference_geo', 'service_tier']);
const REDACTED = '[redacted: a saved credential]';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const usd = micros => (micros / 1e6).toFixed(6);
const count = n => Number.isSafeInteger(n) && n >= 0;
const namesCacheControl = v => Array.isArray(v) ? v.some(namesCacheControl)
  : Boolean(v && typeof v === 'object' && (Object.hasOwn(v, 'cache_control') || Object.values(v).some(namesCacheControl)));
const SETTLEMENTS = new Set(['settled', 'uncertain']);
// The SHA-256 of an outcome's content (every member but its ledger pointer), as compact JSON. Every value in an outcome is
// plain JSON data, so the content read back from the record gives the same text again.
const contentSha256 = content => sha(Buffer.from(JSON.stringify(content), 'utf8'));
// The fields each ledger event must carry: an intent its reservation; a settlement its charge and its stop.
const entryValid = e => e.event === 'intent' ? count(e.reservedMicros) && e.reservedMicros > 0
  : SETTLEMENTS.has(e.event) && count(e.measuredMicros) && count(e.unknownMicros) && typeof e.stopsRun === 'boolean';
// The usage a reply reports must agree with itself and with its frozen request before it is accepted (Codex's review of
// 7701d60, correction 1). The checks (its output breakdown and usage steps against its counts, with the approved model, and
// its counts against the frozen limits), the price of the usage a held reply reported and the largest safe charge are shared
// with the engine's ordinary Anthropic replies (src/usage-reconciliation.js; Codex's review of 307d56f).

// Every string a value holds, member names included, at any depth.
function stringsOf(value) {
  const out = [], stack = [value];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) for (const x of v) stack.push(x);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); stack.push(x); }
  }
  return out;
}
// A text with its JSON escapes read, so a key a reply spells with escapes (a letter as backslash-u and four hex digits) is
// found as the key it decodes to, also in a body that is not valid JSON.
const JSON_ESCAPES = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const unescapeJson = s => s.replace(/\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g, (m, hex, c) => hex ? String.fromCharCode(parseInt(hex, 16)) : JSON_ESCAPES[c]);

// The launch settings: both, or neither (the runner is then not loaded). One without the other, or a hash that is not 64
// hex digits, stops the launch with the reason. PowerShell's Get-FileHash prints upper case, so case is ignored.
export function qualificationSettings(env) {
  const dir = typeof env[QUALIFICATION_DIR_SETTING] === 'string' ? env[QUALIFICATION_DIR_SETTING].trim() : '';
  const freeze = typeof env[QUALIFICATION_FREEZE_SETTING] === 'string' ? env[QUALIFICATION_FREEZE_SETTING].trim().toLowerCase() : '';
  if (!dir && !freeze) return null;
  if (!dir || !HEX64.test(freeze)) throw Error('The reviewer qualification needs both ' + QUALIFICATION_DIR_SETTING + ' (the operator packet folder) and ' +
    QUALIFICATION_FREEZE_SETTING + ' (the SHA-256 of its PAIR-FREEZE.json).');
  return { dir: path.resolve(dir), freezeSha256: freeze };
}

// Reads and binds the operator packet. Returns { ok: true, order, rows, totalMicros, rates, tariff } or
// { ok: false, reason, detail }. Each row carries the frozen wire bytes the send must equal.
export async function bindPacket(dir, freezeSha256, prices) {
  const refuse = (reason, detail) => ({ ok: false, reason, detail });
  const read = async name => { try { return await fsp.readFile(path.join(dir, ...name.split('/'))); } catch { return null; } };
  const json = bytes => { try { return JSON.parse(bytes.toString('utf8')); } catch { return undefined; } };
  const freezeBytes = await read('PAIR-FREEZE.json');
  if (!freezeBytes) return refuse('freeze_unreadable', 'PAIR-FREEZE.json could not be read from the packet folder.');
  if (sha(freezeBytes) !== freezeSha256) return refuse('freeze_hash', 'PAIR-FREEZE.json does not have the SHA-256 given at launch.');
  const freeze = json(freezeBytes);
  if (!freeze || typeof freeze !== 'object' || !Array.isArray(freeze.rows) || !Array.isArray(freeze.order))
    return refuse('freeze_shape', 'PAIR-FREEZE.json is not a freeze with an order and rows.');
  const orderBytes = await read('order.json');
  const order = orderBytes ? json(orderBytes) : undefined;
  if (!Array.isArray(order) || order.length !== 2 || new Set(order).size !== 2 || !order.every(id => typeof id === 'string' && CASE_ID.test(id)) ||
      JSON.stringify(order) !== JSON.stringify(freeze.order)) return refuse('order', 'order.json must name the freeze\'s two cases in the freeze\'s order.');
  if (freeze.rows.length !== 2 || freeze.rows.some((row, i) => !row || typeof row !== 'object' || row.id !== order[i]))
    return refuse('rows', 'The freeze must have exactly two rows, in the order of order.json.');
  if (freeze.planCallLimit !== QUALIFICATION.planCallLimit) return refuse('plan_call_limit', 'The freeze must allow exactly two calls.');
  if (freeze.capMicros !== QUALIFICATION.capMicros) return refuse('cap', 'The freeze must cap the pair at $0.500000.');
  if (freeze.endpoint !== QUALIFICATION.endpoint) return refuse('endpoint', 'The freeze must name ' + QUALIFICATION.endpoint + '.');
  if (freeze.model !== QUALIFICATION.model) return refuse('model', 'The freeze must name ' + QUALIFICATION.model + '.');
  const tariff = trustedPrice(prices, QUALIFICATION.kind, QUALIFICATION.model, QUALIFICATION.baseUrl);
  if (!tariff) return refuse('price', 'This release has no trusted price for ' + QUALIFICATION.model + ' at ' + QUALIFICATION.baseUrl + '.');
  const rates = { inMicrosPerMTok: Math.round(tariff.inputPerMTok * 1e6), outMicrosPerMTok: Math.round(tariff.outputPerMTok * 1e6) };
  const rows = [];
  for (const row of freeze.rows) {
    const id = row.id, wireFile = 'frozen/' + id + '.wire.json';
    if (row.wireFile !== wireFile) return refuse('wire_file', id + ': the frozen body must be ' + wireFile + '.');
    const wire = await read(wireFile);
    if (!wire) return refuse('wire_file', id + ': ' + wireFile + ' could not be read.');
    if (typeof row.wireSha256 !== 'string' || sha(wire) !== row.wireSha256) return refuse('wire_sha256', id + ': ' + wireFile + ' does not have its frozen SHA-256.');
    const body = json(wire);
    if (namesCacheControl(body)) return refuse('cache_control', id + ': the frozen body names cache_control.');
    if (!body || typeof body !== 'object' || Array.isArray(body) || JSON.stringify(Object.keys(body)) !== BODY_KEYS ||
        body.model !== QUALIFICATION.model || body.max_tokens !== QUALIFICATION.maxOutputTokens || body.service_tier !== QUALIFICATION.serviceTier ||
        body.inference_geo !== QUALIFICATION.inferenceGeo || typeof body.system !== 'string' || !Array.isArray(body.messages) ||
        body.messages.length !== 1 || JSON.stringify(Object.keys(body.messages[0] ?? {})) !== '["role","content"]' ||
        body.messages[0].role !== 'user' || typeof body.messages[0].content !== 'string')
      return refuse('wire_body', id + ': the frozen body is not one ' + QUALIFICATION.model + ' request for 8,000 output tokens on ' +
        QUALIFICATION.serviceTier + ' with ' + QUALIFICATION.inferenceGeo + ' inference.');
    const inputsBytes = await read('frozen/' + id + '.inputs.json');
    const inputs = inputsBytes ? json(inputsBytes) : undefined;
    let planned = null;
    try { if (inputs?.role === 'reviewer') planned = cloudRequest(inputs); } catch { planned = null; }
    if (!planned) return refuse('inputs', id + ': frozen/' + id + '.inputs.json is not one set of approved reviewer inputs.');
    if (typeof row.requestDigest !== 'string' || requestDigest(planned) !== row.requestDigest)
      return refuse('request_digest', id + ': the request rebuilt from its frozen inputs does not have the frozen digest.');
    if (typeof row.binding !== 'string' || !HEX64.test(row.binding) || inputs.reviewBinding !== row.binding)
      return refuse('review_binding', id + ': the frozen inputs do not carry the row\'s review binding.');
    const rebuilt = Buffer.from(JSON.stringify(anthropicBody({ model: QUALIFICATION.model }, planned.system, planned.user, QUALIFICATION.maxOutputTokens)), 'utf8');
    if (!rebuilt.equals(wire)) return refuse('wire_rebuild', id + ': the adapter\'s body for the frozen inputs differs from the frozen bytes.');
    // The row's token limits are the request's own: the engine's input bound for its prompt and the frozen body's output
    // limit. Each reply's usage is reconciled with them, and the reservation is computed from them.
    const limits = { inputBound: promptTokenBound(planned), maxOutputTokens: QUALIFICATION.maxOutputTokens };
    if (row.limits?.inputBound !== limits.inputBound || row.limits?.maxOutputTokens !== limits.maxOutputTokens)
      return refuse('limits', id + ': the row\'s token limits must be the request\'s input bound of ' + limits.inputBound + ' and output limit of ' + limits.maxOutputTokens + '.');
    const reservedMicros = reservationMicros(limits.inputBound, limits.maxOutputTokens, rates);
    if (row.reservedMicros !== reservedMicros)
      return refuse('reservation', id + ': the row reserves ' + row.reservedMicros + ' micro-dollars; the engine\'s formula gives ' + reservedMicros + '.');
    rows.push({ id, wire, wireSha256: row.wireSha256, inputs, planned, requestDigest: row.requestDigest, binding: row.binding, limits, reservedMicros });
  }
  const totalMicros = rows.reduce((n, r) => n + r.reservedMicros, 0);
  if (totalMicros > QUALIFICATION.capMicros) return refuse('over_cap', 'The two reservations total $' + usd(totalMicros) + ', over the $' + usd(QUALIFICATION.capMicros) + ' cap.');
  if (freeze.worstCaseCombinedReservedMicros !== totalMicros) return refuse('total', 'The freeze\'s combined reservation differs from its rows.');
  return { ok: true, order, rows, totalMicros, rates, tariff };
}

// Writes a new file (one that already exists is refused), flushes it and returns the SHA-256 of its bytes.
async function writeExclusive(file, value) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8');
  const handle = await fsp.open(file, 'wx');
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  return sha(bytes);
}

// A directory cannot be opened for flushing on Windows; there the flushed file is the durable intent.
async function syncDirectory(dir) {
  if (process.platform === 'win32') return;
  const handle = await fsp.open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

// Opens the runner for one packet and loads its records. engine supplies the connections, the admission table and the
// prices; vault the owner's typed key; workers the Anthropic adapter.
export async function openReviewerQualification({ dir, freezeSha256, dataDir, engine, vault, workers, clock = Date.now }) {
  const runner = new ReviewerQualification({ dir, freezeSha256, dataDir, engine, vault, workers, clock });
  await runner.load();
  return runner;
}

class ReviewerQualification {
  // #busy is taken in the same tick as the request arrives, so two sends never run at once; #inFlight names the case whose
  // intent is on disk and whose reply has not settled yet.
  #busy = false;
  #inFlight = null;
  constructor({ dir, freezeSha256, dataDir, engine, vault, workers, clock }) {
    Object.assign(this, { dir, freezeSha256, engine, vault, workers, clock });
    this.relativeFolder = RECORDS_FOLDER + '/' + freezeSha256.slice(0, 16);
    this.folder = path.join(dataDir, RECORDS_FOLDER, freezeSha256.slice(0, 16));
    this.cases = new Map();
    this.ledger = [];
    this.problem = null;
    this.binding = { ok: false, reason: 'not_loaded', detail: 'The packet has not been read yet.' };
  }

  #iso() { return new Date(this.clock()).toISOString(); }
  #file(id, kind) { return path.join(this.folder, id + '.' + kind + '.json'); }
  #case(id) {
    if (!this.cases.has(id)) this.cases.set(id, { dispatch: null, response: null, outcome: null, digests: { dispatch: null, response: null, outcome: null } });
    return this.cases.get(id);
  }
  // A case is used once any record or ledger entry names it.
  #used(id) { const c = this.cases.get(id); return Boolean(c?.dispatch || c?.response || c?.outcome || this.ledger.some(e => e.caseId === id)); }
  // Every used case, in the packet's order where the packet binds.
  #ids() {
    const named = [...(this.binding.ok ? this.binding.order : []), ...this.cases.keys(), ...this.ledger.map(e => e.caseId)];
    return [...new Set(named)].filter(id => this.#used(id));
  }
  // A case's intent entry, and its last settlement (settled, or uncertain after a restart): its stop and its charge are read
  // from the ledger, never from a record file.
  #intent(id) { return this.ledger.find(e => e.caseId === id && e.event === 'intent') ?? null; }
  #settlement(id) { return this.ledger.findLast(e => e.caseId === id && SETTLEMENTS.has(e.event)) ?? null; }
  // A case's reservation: its intent entry's, else its bound freeze row's, else its intent record's (an intent written just
  // before a stop, with no ledger entry, while the packet does not bind).
  #reservation(id) {
    const intent = this.#intent(id);
    if (intent && count(intent.reservedMicros) && intent.reservedMicros > 0) return intent.reservedMicros;
    const row = this.binding.ok ? this.binding.rows.find(r => r.id === id) : null;
    if (row) return row.reservedMicros;
    const d = this.cases.get(id)?.dispatch;
    return d && typeof d === 'object' && count(d.reservedMicros) && d.reservedMicros > 0 ? d.reservedMicros : null;
  }

  // A saved key, or a string shaped like a key, anywhere in the values: in every string and member name, as written and
  // with its JSON escapes read.
  #secretIn(...values) {
    return values.some(value => stringsOf(value).some(s => [s, unescapeJson(s)].some(t => this.vault.containsSecret(t) || KEY_SHAPE.test(t))));
  }

  // Writes one record exclusively and keeps the SHA-256 of its bytes. A record that would carry a key is never written.
  async #record(id, kind, value) {
    if (this.#secretIn(value)) throw Object.assign(Error('A record would carry a saved key, so it was not written.'), { code: 'KEY_IN_RECORD' });
    const sha256 = await writeExclusive(this.#file(id, kind), value);
    const c = this.#case(id);
    c[kind] = value;
    c.digests[kind] = sha256;
    return sha256;
  }

  async #append(entry) {
    const line = JSON.stringify({ seq: this.ledger.length + 1, at: this.#iso(), ...entry, prev: this.ledger.at(-1)?.sha256 ?? GENESIS });
    const handle = await fsp.open(path.join(this.folder, LEDGER), 'a');
    try { await handle.writeFile(line + '\n'); await handle.sync(); } finally { await handle.close(); }
    const sha256 = sha(Buffer.from(line, 'utf8'));
    this.ledger.push({ ...JSON.parse(line), sha256 });
    return { file: LEDGER, seq: this.ledger.length, sha256 };
  }

  // Reads the records. An intent without an outcome is uncertain: its slot is used, its whole reservation is counted
  // unknown (or the usage its reply record reports, or its settlement's charge, where one counts more), an outcome saying so
  // is written, and the run stops. Inconsistent records refuse every further send.
  async load() {
    this.binding = await bindPacket(this.dir, this.freezeSha256, this.engine.prices);
    await fsp.mkdir(this.folder, { recursive: true });
    const fail = detail => { this.problem ??= { reason: 'records', detail }; };
    let text = '';
    try { text = await fsp.readFile(path.join(this.folder, LEDGER), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') fail('The ledger could not be read.'); }
    // A ledger that ends inside a line (an append cut short) refuses every further send, and every complete line before that
    // line is still read, so a settlement already flushed stays counted (the runner review of the corrections to 7701d60).
    if (text && !text.endsWith('\n')) fail('The ledger ends inside a line.');
    const complete = text.slice(0, text.lastIndexOf('\n') + 1);
    if (complete) {
      let prev = GENESIS;
      for (const [i, line] of complete.slice(0, -1).split('\n').entries()) {
        let entry = null;
        try { entry = JSON.parse(line); } catch { /* reported below */ }
        if (!entry || entry.seq !== i + 1 || entry.prev !== prev || !CASE_ID.test(String(entry.caseId)) || !entryValid(entry)) {
          fail('The ledger chain is broken at line ' + (i + 1) + '.');
          break;
        }
        prev = sha(Buffer.from(line, 'utf8'));
        this.ledger.push({ ...entry, sha256: prev });
      }
    }
    for (const name of (await fsp.readdir(this.folder)).sort()) {
      const m = RECORD.exec(name);
      if (!m) continue;
      let bytes = null, value = null;
      try { bytes = await fsp.readFile(path.join(this.folder, name)); value = JSON.parse(bytes.toString('utf8')); } catch { /* unreadable */ }
      const c = this.#case(m[1]);
      c[m[2]] = value && typeof value === 'object' && value.caseId === m[1] ? value : 'unreadable';
      c.digests[m[2]] = bytes ? sha(bytes) : null;
    }
    for (const entry of this.ledger) if (!this.cases.get(entry.caseId)?.dispatch) fail('The ledger names ' + entry.caseId + ', which has no intent record.');
    for (const [id, c] of this.cases) {
      if (!c.dispatch && (c.response || c.outcome)) fail(id + ' has a reply or outcome record without its intent.');
      if (!this.#recordsBound(id)) fail(id + ' has a record whose SHA-256 is not the one its ledger entry names.');
      if (c.outcome === 'unreadable' || (c.outcome && !this.#outcomeValid(id, c.outcome))) fail(id + ' has an outcome record that does not match the ledger.');
    }
    const order = this.binding.ok ? this.binding.order : null;
    if (order && order.some((id, i) => this.#used(id) && order.slice(0, i).some(earlier => !this.#used(earlier))))
      fail('A later case has records while an earlier one has none.');
    if (order && [...this.cases.keys()].some(id => !order.includes(id))) fail('The records name a case outside the packet.');
    // Inconsistent records are left as they are: every send is refused and an open intent's reservation counts as unknown.
    if (this.problem) return;
    for (const [id, c] of this.cases) {
      if (!c.dispatch || c.outcome) continue;
      const reservedMicros = this.#reservation(id);
      if (reservedMicros === null) { fail(id + ' has an unreadable intent.'); continue; }
      await this.#uncertain(id, reservedMicros);
    }
  }

  // Each record has the SHA-256 its ledger entries name: the intent entry names the intent record, and the last settlement
  // names the reply record (or none) and, when a restart wrote it, the intent record it found.
  #recordsBound(id) {
    const c = this.cases.get(id), intent = this.#intent(id), s = this.#settlement(id);
    if (intent && intent.dispatchSha256 !== c.digests.dispatch) return false;
    if (s && s.dispatchSha256 != null && s.dispatchSha256 !== c.digests.dispatch) return false;
    return !s || (s.responseSha256 ?? null) === c.digests.response;
  }

  // An outcome record is the one the last settlement of its case names: it points at that entry, its content (every member
  // but that pointer) has the SHA-256 the entry names, and it says what the entry says (result, hold, charge and stop), so
  // neither the record nor the ledger's fields can change alone.
  #outcomeValid(id, o) {
    const s = this.#settlement(id);
    if (!s || o.ledger?.file !== LEDGER || this.ledger[o.ledger.seq - 1] !== s || o.ledger.sha256 !== s.sha256) return false;
    const { ledger, ...content } = o;
    return contentSha256(content) === s.outcomeSha256 && o.result === s.result && (o.hold?.reason ?? null) === (s.hold ?? null) &&
      o.stopsRun === s.stopsRun && Boolean(o.charge) && o.charge.state === s.chargeState && o.charge.measuredMicros === s.measuredMicros &&
      o.charge.unknownMicros === s.unknownMicros;
  }

  // An uncertain case counts what a case without a settlement counts (#unsettled), unless a settlement already in the ledger
  // counts at least as much: that settlement's charge (measured or unknown) is kept as it was, so a restart never lowers a
  // recorded charge (Codex's review of 7701d60, correction 2). An intent with no settlement and no reply record keeps its
  // reservation.
  async #uncertain(id, reservedMicros) {
    const c = this.#case(id), s = this.#settlement(id), floor = Math.max(reservedMicros, this.#unsettled(id));
    const charge = s && s.measuredMicros + s.unknownMicros >= floor
      ? { state: s.chargeState, reservedMicros, measuredMicros: s.measuredMicros, unknownMicros: s.unknownMicros }
      : { state: 'unknown', reservedMicros, measuredMicros: 0, unknownMicros: floor };
    const outcome = { format: 'spiralmesh.reviewer-qualification.outcome.v1', caseId: id, freezeSha256: this.freezeSha256, result: 'uncertain',
      review: null, refusal: null, hold: { reason: 'uncertain', detail: 'The app stopped after this case\'s intent was recorded and before its outcome was. ' +
        'The request may have been sent. Nothing is sent again.' }, admission: null,
      charge, stopsRun: true, settledAt: this.#iso() };
    const ledger = await this.#append({ caseId: id, event: 'uncertain', result: 'uncertain', hold: 'uncertain', chargeState: charge.state, measuredMicros: charge.measuredMicros,
      unknownMicros: charge.unknownMicros, stopsRun: true, dispatchSha256: c.digests.dispatch, responseSha256: c.digests.response, outcomeSha256: contentSha256(outcome) });
    await this.#record(id, 'outcome', { ...outcome, ledger });
  }

  // The first used case whose settlement stops the run, or that has no settlement and is not being sent (uncertain).
  #stopped() {
    if (this.problem) return { caseId: null, reason: this.problem.reason };
    for (const id of this.#ids()) {
      const s = this.#settlement(id);
      if (s?.stopsRun) return { caseId: id, reason: s.hold ?? s.result };
      if (!s && this.#inFlight !== id) return { caseId: id, reason: 'uncertain' };
    }
    return null;
  }

  // What a used case without a settlement counts: its whole reservation, or the usage its reply record reports at the
  // trusted price where that is larger (a reply read and recorded before its settlement could be written or flushed; the
  // runner review of the corrections to 7701d60). Only counts are read from the record, and they only ever raise the figure.
  // A transport failure's record is not read, as when it settles: no reply was read and its failure body is never used.
  #unsettled(id) {
    const reserved = this.#reservation(id) ?? 0, response = this.cases.get(id)?.response;
    return this.binding.ok && response && typeof response === 'object' && !response.transportError
      ? Math.max(reserved, reportedMicros(response.usage, this.binding)) : reserved;
  }

  // The counted charge, from the ledger: each settlement's measured and unknown amounts, and for a used case without one what
  // #unsettled counts (in flight while it is being sent, unknown otherwise).
  #money() {
    let measured = 0, unknown = 0, inFlight = 0;
    for (const id of this.#ids()) {
      const s = this.#settlement(id);
      if (s) { measured += s.measuredMicros; unknown += s.unknownMicros; continue; }
      const r = this.#unsettled(id);
      if (this.#inFlight === id) inFlight += r; else unknown += r;
    }
    const committed = measured + unknown + inFlight;
    return { capMicros: QUALIFICATION.capMicros, measuredMicros: measured, unknownMicros: unknown, inFlightMicros: inFlight, committedMicros: committed,
      remainingMicros: QUALIFICATION.capMicros - committed, capUsd: usd(QUALIFICATION.capMicros), measuredUsd: usd(measured), unknownUsd: usd(unknown),
      inFlightUsd: usd(inFlight), remainingUsd: usd(QUALIFICATION.capMicros - committed) };
  }

  // The qualifying connections: the owner's Anthropic claude-opus-5-5 reviewer at its billing endpoint with a trusted price.
  // Exactly one of them must hold a key now.
  #connection() {
    const all = Object.values(this.engine.state.connections ?? {}).filter(c => c && !c.removed && c.kind === QUALIFICATION.kind &&
      c.model === QUALIFICATION.model && c.baseUrl === QUALIFICATION.baseUrl && c.costBound === 'trusted' &&
      Array.isArray(c.capabilities) && c.capabilities.includes('review'));
    const keyed = all.filter(c => typeof c.keyHandle === 'string' && typeof this.vault?.holds === 'function' && this.vault.holds(c.keyHandle));
    return { qualifying: all.length, keyed: keyed.length, connection: keyed.length === 1 ? keyed[0] : null,
      problem: keyed.length === 1 ? null : keyed.length ? 'connection_ambiguous' : 'no_key' };
  }

  // What the owner reads before each send. It reads the packet again, so a change on disk shows before anything is sent.
  // recordsPath is the full records folder: the one-send guarantee holds for it alone, so the owner checks it before each send.
  async status() {
    this.binding = await bindPacket(this.dir, this.freezeSha256, this.engine.prices);
    const bound = this.binding, ids = bound.ok ? bound.order : this.#ids().sort();
    const stopped = this.#stopped(), conn = this.#connection();
    return {
      format: 'spiralmesh.reviewer-qualification.status.v1', freezeSha256: this.freezeSha256, records: this.relativeFolder, recordsPath: this.folder,
      endpoint: QUALIFICATION.endpoint, model: QUALIFICATION.model, planCallLimit: QUALIFICATION.planCallLimit,
      capMicros: QUALIFICATION.capMicros, maxOutputTokens: QUALIFICATION.maxOutputTokens,
      binding: bound.ok ? { ok: true, totalReservedMicros: bound.totalMicros } : { ok: false, reason: bound.reason, detail: bound.detail },
      order: bound.ok ? bound.order : null,
      cases: ids.map(id => {
        const c = this.cases.get(id), s = this.#settlement(id);
        const reservedMicros = bound.ok ? bound.rows.find(r => r.id === id).reservedMicros : this.#reservation(id);
        return { caseId: id, reservedMicros,
          state: this.#inFlight === id ? 'sending' : s ? (s.result === 'uncertain' ? 'uncertain' : 'settled') : c?.dispatch ? 'uncertain' : this.#used(id) ? 'used' : 'unused',
          ...(s ? { result: s.result, stopsRun: s.stopsRun, charge: { state: s.chargeState, reservedMicros, measuredMicros: s.measuredMicros, unknownMicros: s.unknownMicros },
            ...(s.hold ? { hold: s.hold } : {}) } : {}) };
      }),
      next: bound.ok && !this.#busy && !stopped ? bound.order.find(id => !this.#used(id)) ?? null : null,
      stopped, problem: this.problem, sending: this.#inFlight,
      money: this.#money(),
      connection: { qualifying: conn.qualifying, keyHeld: conn.keyed > 0, ready: !conn.problem },
    };
  }

  // Sends one case: the next unused one, named by the owner. A refusal sends nothing and names its reason.
  async send(caseId) {
    if (this.#busy) return refused('busy', 'A case is being sent now. Read the status when it has settled.');
    this.#busy = true;
    let answer;
    try { answer = await this.#send(caseId); } finally { this.#busy = false; this.#inFlight = null; }
    return answer.__status ? answer : { ...answer, status: await this.status() };
  }

  async #send(caseId) {
    if (typeof caseId !== 'string' || !CASE_ID.test(caseId)) return refused('case', 'Name the case to send, as the status lists it.');
    if (this.problem) return refused(this.problem.reason, this.problem.detail);
    const bound = this.binding = await bindPacket(this.dir, this.freezeSha256, this.engine.prices);
    if (!bound.ok) return refused(bound.reason, bound.detail);
    const stopped = this.#stopped();
    if (stopped) return refused('run_stopped', 'The run stopped at ' + (stopped.caseId ?? 'its records') + ' (' + stopped.reason + '). Nothing more is sent.');
    const next = bound.order.find(id => !this.#used(id));
    if (!next) return refused('all_cases_used', 'Both cases have been sent.');
    if (caseId !== next) return refused(this.#used(caseId) ? 'case_used' : 'not_next', 'The next case is ' + next + '.');
    const row = bound.rows.find(r => r.id === caseId);
    const money = this.#money();
    if (money.committedMicros + row.reservedMicros > QUALIFICATION.capMicros)
      return refused('over_cap', 'Counted $' + usd(money.committedMicros) + ' plus this reservation of $' + usd(row.reservedMicros) + ' would pass the $' + usd(QUALIFICATION.capMicros) + ' cap.');
    const worker = this.workers?.[QUALIFICATION.kind];
    if (!worker || typeof worker.call !== 'function') return refused('no_adapter', 'This app has no Anthropic adapter.');
    const conn = this.#connection();
    if (conn.problem) return refused(conn.problem, conn.problem === 'no_key'
      ? 'Type the key into the app for the Anthropic claude-opus-5-5 reviewer connection first.'
      : 'More than one qualifying Anthropic connection holds a key. Forget the key of every one but the one to use.');
    let secret = null;
    try { secret = await this.vault.use(conn.connection.keyHandle); } catch { secret = null; }
    if (typeof secret !== 'string' || !secret) return refused('no_key', 'The connection\'s key is not held now. Type it into the app again.');
    // The engine refuses to send a prompt that carries a saved key or a string shaped like one; so does the runner.
    if (this.#secretIn(row.wire.toString('utf8'))) {
      secret = null;
      return refused('key_in_request', 'A saved key, or a string shaped like a key, appears in the frozen request; nothing was sent.');
    }
    const dispatch = { format: 'spiralmesh.reviewer-qualification.dispatch.v1', caseId, endpoint: QUALIFICATION.endpoint, model: QUALIFICATION.model,
      requestWireSha256: row.wireSha256, reviewBinding: row.binding, reservedMicros: row.reservedMicros, requestDigest: row.requestDigest,
      maxOutputTokens: QUALIFICATION.maxOutputTokens, freezeSha256: this.freezeSha256, order: bound.order.indexOf(caseId) + 1,
      connectionId: conn.connection.id, intentAt: this.#iso() };
    // The intent, durable before any network I/O. Once its file exists the case is never sent again. Its ledger entry names
    // the intent record's SHA-256.
    try {
      this.#inFlight = caseId;
      const dispatchSha256 = await this.#record(caseId, 'dispatch', dispatch);
      await syncDirectory(this.folder);
      await this.#append({ caseId, event: 'intent', reservedMicros: row.reservedMicros, requestWireSha256: row.wireSha256, dispatchSha256 });
    } catch (e) {
      secret = null;
      this.#inFlight = null;
      if (e?.code === 'EEXIST') { this.#case(caseId).dispatch ??= 'unreadable'; return refused('case_used', caseId + ' already has an intent. Nothing was sent.'); }
      this.#case(caseId).dispatch ??= dispatch;
      this.problem = { reason: 'intent_failed', detail: 'The intent for ' + caseId + ' could not be completed, so nothing was sent; its slot stays used.' };
      return refused('intent_failed', this.problem.detail);
    }
    // Exactly one call through the existing adapter, bound to the frozen bytes.
    const capture = {};
    let reply = null, error = null;
    try {
      reply = await worker.call({ connection: conn.connection, secret, system: row.planned.system, user: row.planned.user,
        maxOutputTokens: QUALIFICATION.maxOutputTokens, timeoutMs: conn.connection.timeoutMs, expectBody: row.wire, capture,
        cloudTurn: { inputs: structuredClone(row.inputs), requestDigest: row.requestDigest, ack: row.wireSha256.slice(0, 16),
          admit: model => modelAdmission(this.engine.reportedModels, QUALIFICATION.kind, QUALIFICATION.model, model).admitted,
          tierCovered: tier => tierCovered(QUALIFICATION.replyTier, tier) } });
    } catch (e) {
      error = e;
    } finally {
      secret = null;
    }
    try {
      return await this.#settle(caseId, row, bound, reply, error, capture);
    } catch {
      this.problem = { reason: 'record_failed', detail: 'The reply to ' + caseId + ' could not be recorded in full. Its settled charge stays counted; where no ' +
        'settlement was recorded, its whole reservation, or the usage its reply record reports where that is larger, stays counted as unknown. Nothing more is sent.' };
      return refused('record_failed', this.problem.detail);
    }
  }

  // Reads one reply as the engine would and records it. The records are screened as they would be written, together with
  // what the reply carried that they leave out (the adapter's reads and an error's own words): a saved key, or a string
  // shaped like one, anywhere in them, as written or spelled with JSON escapes, in the body or in the request-id header,
  // holds the reply as a credential, and both records are then written in a form that keeps no part of the reply.
  async #settle(caseId, row, bound, reply, error, capture) {
    const raw = typeof capture.text === 'string' ? capture.text : null;
    let parsed = null;
    try { parsed = raw === null ? null : JSON.parse(raw); } catch { parsed = null; }
    // What the reply reports about itself, read by the adapter: its model, billing tier and usage problem.
    const read = reply ?? error?.reply ?? null;
    const admission = read ? modelAdmission(this.engine.reportedModels, QUALIFICATION.kind, QUALIFICATION.model, read.model) : null;
    let hold = null, refusal = null, review = null, measuredMicros = null;
    if (!read) hold = { reason: 'transport', kind: error?.kind ?? 'unknown', status: error?.status ?? null,
      detail: error?.kind === 'not_sent' ? 'The transport reports that nothing reached the provider. The charge stays counted until the statement shows it.'
        : 'No reply was read. The request may have reached the provider.' };
    else if (!admission.admitted) hold = { reason: 'model_not_admitted', detail: 'The reply reported ' + (typeof read.model === 'string' ? 'another model' : 'no model') + ', so nothing from it was used.' };
    else if (error?.kind === 'unpriced_billing_tier') hold = { reason: 'unpriced_billing_tier', detail: 'The reply reported a tier, speed, geography, cache or server tool outside the standard tariff.' };
    else if (!tierCovered(QUALIFICATION.replyTier, read.serviceTier)) hold = { reason: 'tier_not_covered', detail: 'The reply reported ' + (read.serviceTier ? 'another billing tier' : 'no billing tier') + '.' };
    else {
      // Admitted and on the covered tier: its content is read by the cloud reviewer turn, and kept even when its charge holds.
      const usage = reply ? reply.usage : error?.usage ?? null;
      if (reply?.stopReason === 'refusal') refusal = { kind: 'model_refusal', detail: 'The model ended its reply with a refusal.' };
      else if (reply) review = JSON.parse(reply.text);
      else if (error?.kind === 'review_rejected') refusal = { kind: 'review_rejected', detail: error.message };
      else hold = { reason: 'unexpected', kind: error?.kind ?? 'unknown', detail: 'The adapter could not use the reply.' };
      if (!hold && (read.usageProblem || !usage)) hold = { reason: 'usage_unreconciled', problem: read.usageProblem ?? 'missing', detail: 'The reported usage could not be reconciled with the trusted price.' };
      // Usage that contradicts itself is never measured. Usage that agrees with itself and prices past the reservation is a
      // measured overrun. Usage within the reservation that passes a frozen limit is not reconciled either. A contradiction
      // holds the reply, its charge stays unknown and the run stops.
      const contradicts = problem => ({ reason: 'usage_unreconciled', problem, detail: 'The reported usage contradicts the frozen request or itself (' + problem.replaceAll('_', ' ') + ').' });
      const self = hold ? null : selfContradiction(usage, parsed?.usage, QUALIFICATION.model);
      if (self) hold = contradicts(self);
      else if (!hold) {
        // A price past the safe integers is kept at the largest one, so its ledger entry stays a count that a reload reads.
        measuredMicros = safeMicros(estimateUsage({ prices: bound.rates }, usage, bound.tariff).actual);
        if (measuredMicros > row.reservedMicros) hold = { reason: 'overrun', detail: 'The measured charge passed this case\'s reservation.' };
        else {
          const limit = limitContradiction(usage, row.limits);
          if (limit) {
            hold = contradicts(limit);
            measuredMicros = null;
          }
        }
      }
    }
    // A clean reply is measured at the trusted price. Anything else keeps its whole reservation as unknown, or the usage the
    // reply reported at the trusted price where that is larger.
    const unknown = { state: 'unknown', reservedMicros: row.reservedMicros, measuredMicros: 0,
      unknownMicros: Math.max(row.reservedMicros, read ? reportedMicros(parsed?.usage, bound) : 0) };
    let charge = measuredMicros !== null
      ? { state: 'measured', reservedMicros: row.reservedMicros, measuredMicros, unknownMicros: 0,
        basis: 'reported usage at the trusted price, ' + bound.tariff.inputPerMTok + ' USD input and ' + bound.tariff.outputPerMTok + ' USD output per million tokens' }
      : unknown;
    const receivedAt = this.#iso();
    let response = { format: 'spiralmesh.reviewer-qualification.response.v1', caseId, httpStatus: capture.status ?? null, requestId: capture.requestId ?? null,
      body: raw, bodyRedacted: false, bodySha256: raw === null ? null : sha(Buffer.from(raw, 'utf8')),
      reportedModel: typeof parsed?.model === 'string' ? parsed.model : null,
      usage: parsed?.usage && typeof parsed.usage === 'object' ? parsed.usage : null,
      transportError: read ? null : { kind: error?.kind ?? 'unknown', status: error?.status ?? null }, receivedAt };
    let admitted = admission ? { approved: QUALIFICATION.model, reported: read.model ?? null, admitted: admission.admitted,
      ...(admission.admitted ? { basis: admission.basis } : { reason: admission.reason }) } : null;
    if (this.#secretIn(response, admitted, hold, refusal, review, reply, error?.reply, error?.usage, error?.kind, error?.message)) {
      hold = { reason: 'credential_in_reply', detail: 'A saved key, or a string shaped like a key, appeared in the reply. Nothing from it was used and no part of it is recorded.' };
      refusal = null;
      review = null;
      // Its charge stays unknown and is never counted below its measured charge or the usage it reported: only numbers are
      // kept from it, never its text.
      charge = { ...unknown, unknownMicros: Math.max(unknown.unknownMicros, measuredMicros ?? 0) };
      admitted = { approved: QUALIFICATION.model, reported: REDACTED, admitted: false, reason: 'credential' };
      response = { format: response.format, caseId, httpStatus: Number.isSafeInteger(capture.status) ? capture.status : null, requestId: null,
        body: null, bodyRedacted: true, bodySha256: null, reportedModel: REDACTED, usage: null, transportError: null, receivedAt };
    }
    const stopsRun = Boolean(hold);
    const result = hold ? (hold.reason === 'transport' ? 'transport_failure' : 'hold') : review ? 'review' : refusal.kind;
    // The reply record, then the settlement that names its SHA-256 and the outcome's content SHA-256 and carries the stop and
    // the charge, then the outcome with its pointer to that settlement.
    const responseSha256 = await this.#record(caseId, 'response', response);
    const outcome = { format: 'spiralmesh.reviewer-qualification.outcome.v1', caseId, freezeSha256: this.freezeSha256, result, review, refusal, hold,
      admission: admitted, charge, stopsRun, settledAt: this.#iso() };
    const ledger = await this.#append({ caseId, event: 'settled', result, hold: hold?.reason ?? null, chargeState: charge.state,
      measuredMicros: charge.measuredMicros, unknownMicros: charge.unknownMicros, stopsRun, responseSha256, outcomeSha256: contentSha256(outcome) });
    await this.#record(caseId, 'outcome', { ...outcome, ledger });
    this.#inFlight = null;
    return { sent: caseId, result, stopsRun, charge, ...(hold ? { hold: hold.reason } : {}) };
  }
}

function refused(reason, detail) {
  return { __status: 409, payload: { error: 'QUALIFICATION_REFUSED', reason, detail } };
}
