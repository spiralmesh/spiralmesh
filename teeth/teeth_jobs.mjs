// Teeth check for the job engine, adapters and local service: remove one guard at a time on a scratch copy;
// the tests must fail for every mutant. An unchanged control must pass first, and every anchor must appear
// exactly once. Scratch copies are made writable, so this also runs from a read-only frozen copy.
// Usage: node teeth/teeth_jobs.mjs
import { chmodSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTROL_TEST = 'test/mutation-controls.test.js';
const TESTS = ['test/jobs.test.js', 'test/rules13_jobs.test.js', 'test/adapters.test.js', 'test/server.test.js', 'test/fixes061.test.js', 'test/fixes062.test.js', CONTROL_TEST];
const focused = new Map([
  ['pasted reply passes the independence gate', ['test/fixes061.test.js','a waiting pasted-reply step survives']],
  ['consent never expires', [CONTROL_TEST, 'expired consent requests renewal']],
  ['request claim not looked up', [CONTROL_TEST, 'a completed durable request']],
  ['idempotency conflict ignored', [CONTROL_TEST, 'changing the body under a used HTTP']],
  ['capability not checked at dispatch', [CONTROL_TEST, 'retry refuses a checker']],
  ['late and replaced replies applied', ['test/jobs.test.js', "a replaced AI's reply that arrives"]],
  ['fence ignored while the job runs', ['test/jobs.test.js', "a replaced AI's reply that arrives"]],
]);
const J = 'jobs.js';
const P = 'prices.js';
const SV = 'server.js';
const M = 'adapters/models.js';
const H = 'adapters/http.js';
const C = 'checks.js';
const V = 'vault.js';

// [name, file, [[before, after], ...]]
const MUTANTS = [
  ['control', null, []],
  // who may act
  ['any caller taken as a person', J, [["if (!r || r.ok !== true || typeof r.personId !== 'string') no('NOT_A_PERSON');", "r = { ok: true, personId: r?.personId ?? 'anyone' };"]]],
  ['stale revision accepted', J, [["if (expectedRevision !== job.revision) no('STALE_REVISION', `job is at revision ${job.revision}`);", "if (Number.isSafeInteger(-1)) { /* stale revisions accepted */ }"]]],
  ['revision optional', J, [["if (!Number.isSafeInteger(expectedRevision)) no('REVISION_REQUIRED', 'send the revision you are looking at');", '']]],
  // consent
  ['consent reused', J, [["if (active && active.cardDigest === cardDigest) no('CONSENT_USED');", '']]],
  ['consent to another card accepted', J, [["if (typeof cardDigest !== 'string' || cardDigest !== job.card?.digest || fresh.scopeDigest !== job.card.scopeDigest) no('CONSENT_MISMATCH', 'consent to the card as it is now');", '']]],
  ['changed job keeps its old consent', J, [['if (scopeDigest !== grant.scopeDigest) {', 'if (false) {']]],
  ['consent never expires', J, [['if (now >= Date.parse(grant.expiresAt)) {', 'if (false) {']]],
  ['AI outside the consent continues without asking', J, [['if (!grant || !grant.allowedConnections.includes(conn.id)) {\n        const root = this.#root(job);', 'if (false) {\n        const root = this.#root(job);']]],
  // independence and acceptance
  ['same AI as builder and checker', J, [["if (builder.principalId === checker.principalId) no('CHECKER_NOT_INDEPENDENT', 'the builder and the checker are the same AI');", '']]],
  ['self-review at dispatch and apply', J, [
    ["if (conn.principalId === cur.authorPrincipal) return this.#pause(job, 'CHECKER_NOT_INDEPENDENT', { connectionId: conn.id });", ''],
    ["if (conn.principalId === cur.authorPrincipal) {\n      at.state = 'invalid_output';", "if (false) {\n      at.state = 'invalid_output';"],
  ]],
  ['acceptance without the server checks', J, [["if (verdict === 'pass' && run && run.status === 'passed') {", "if (verdict === 'pass' && run) {"]]],
  ['checker identity includes the address and key', J, [['const principalId = modelKnown ? await digest({ model: modelIdentity }) : await digest({ unverified: id });', 'const principalId = modelKnown ? await digest({ model: modelIdentity, origin, cred: fingerprint }) : await digest({ unverified: id });']]],
  ['model aliases not resolved', P, [["m = m.replace(/[-@](20\\d{6}|20\\d{2}-\\d{2}-\\d{2})$/, '');", '']]],
  ['pasted reply as checker', J, [["if (!checker.modelKnown) no('CHECKER_NOT_INDEPENDENT', 'a pasted reply cannot be verified as a different AI, so it cannot be the checker');", '']]],
  ['pasted reply passes the independence gate', J, [['    if (authorModelKnown === false) return false;\n', ''], ['identity.authorModel && identity.authorModel !== identity.reviewerModel','identity.authorModel !== identity.reviewerModel']]],
  ['route with unknown cost accepted', J, [["for (const c of [builder, checker, ...backups]) if (!this.#bounded(c)) no('ROUTE_NOT_BOUNDED', `${c.label}: ${c.priceSource}`);", '']]],
  ['typed prices trusted for an unpriced model', J, [["if (t) { inUsd = t.inputPerMTok; outUsd = t.outputPerMTok; priceSource = t.source; costBound = 'trusted'; } else { costBound = 'unknown'; priceSource = 'no trusted price for this model at this billing endpoint'; }", "{ inUsd = Number(spec.prices?.inputPerMTok ?? 0); outUsd = Number(spec.prices?.outputPerMTok ?? 0); priceSource = 'typed'; costBound = 'trusted'; }"]]],
  ['home network treated as this computer', J, [["if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)) return 'network';", "if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)) return 'loopback';"]]],
  ['loopback aliases kept apart', J, [["origin = addressClass === 'loopback' ? `${u.protocol}//loopback:${u.port || (u.protocol === 'https:' ? '443' : '80')}` : u.origin;", 'origin = u.origin;']]],
  ['pasted-reply step not saved before it is shown', J, [['    // The attempt and its reservation are on disk before anything can be sent or shown.\n    await this.#save();\n', '']]],
  ['no recheck right before the adapter', J, [
    ["if (!job || !at || at.state !== 'queued') return; // fenced or stopped meanwhile: already released", 'if (!job || !at) return;'],
    ['if (beforeIntent) return cancelUnsent(beforeIntent);',''], ['if (afterIntent) return cancelUnsent(afterIntent);',''],
  ]],
  ['a call queued at restart treated as sent', J, [["if (at && at.state === 'queued') {\n        this.#notDispatched(job, this.#root(job), at, 'the service restarted before this call was sent');", "if (false) {\n        this.#notDispatched(job, this.#root(job), at, 'the service restarted before this call was sent');"]]],
  ['local model bytes not checked at dispatch', J, [['if (bound !== digestNow) {', 'if (false) {']]],
  ['notes sent without being picked', J, [['const lessons = (job.carryForward ?? []).map((l) => ({ id: l.id, criterion: l.criterion, failure: l.failure, fix: l.fix, label: \'INFERRED\', source: `job ${l.fromJob}` }));', 'const lessons = (this.state.projects[job.projectId]?.lessons ?? []).slice(-5).map((l) => ({ id: l.id, criterion: l.criterion, failure: l.failure, fix: l.fix, label: \'INFERRED\', source: `job ${l.fromJob}` }));']]],
  ['notes saved without the card saying so', J, [['    if (job.saveLessons !== true) return;\n', '']]],
  ['zero checks reported as passed checks', J, [['      rule: n > 0\n', '      rule: n >= 0\n']]],
  ['verify ignores the check count', J, [["if (acc.serverChecksRun !== run.results.length) return { ok: false, reason: 'ACCEPTANCE_CHECK_COUNT', trusted: false };", '']]],
  ['verify accepts a second opinion as the acceptance', J, [["if (rv.countsAsIndependent === false) return { ok: false, reason: 'ACCEPTANCE_NOT_INDEPENDENT', trusted: false };", '']]],
  ['request claim not looked up', J, [["if (seen) return seen.route === route && seen.bodyHash === bodyHash ? { state: 'replay', claim: structuredClone(seen) } : { state: 'conflict' };", '']]],
  ['a pass with a blocking finding counts as a pass', J, [["const verdict = v.verdict === 'pass' && !blocking ? 'pass' : 'fail';", 'const verdict = v.verdict;']]],
  ['checker need not propose a fix', J, [["if (typeof f.proposed_fix !== 'string' || !f.proposed_fix.trim()) return this.#badReply(job, root, at, conn, 'no_proposed_fix', 'a checker must propose a fix for every finding');", '']]],
  ['checker without the review capability accepted', J, [["if (!checker.capabilities.includes('review')) no('CONNECTION_LACKS_CAPABILITY', 'checker');", '']]],
  ['capability not checked at dispatch', J, [["if (!conn.capabilities.includes(capability)) return this.#pause(job, 'CONNECTION_LACKS_CAPABILITY', { connectionId: conn.id });", '']]],
  ['capability not checked on continue', J, [["if (!conn.capabilities.includes(capability)) no('CONNECTION_LACKS_CAPABILITY');", '']]],
  // binding of replies
  ['late and replaced replies applied', J, [["const current = at.state === 'sent' && job.roles[at.role]?.epoch === at.epoch && job.status === 'running';", 'const current = true;']]],
  ['fence ignored while the job runs', J, [["const current = at.state === 'sent' && job.roles[at.role]?.epoch === at.epoch && job.status === 'running';", "const current = (at.state === 'sent' || at.state === 'fenced') && job.status === 'running';"]]],
  ['reply need not echo the packet', J, [["if (v.ack !== at.ackToken) return this.#badReply(job, root, at, conn, 'unacknowledged', 'the reply did not echo this packet\\'s ack token');", '']]],
  ['unlabeled claims accepted', J, [['if (cp) return this.#badReply(', 'if (false) return this.#badReply(']]],
  ['callback token not checked', J, [["if (a.length !== b.length || !timingSafeEqual(a, b)) no('BAD_TOKEN');", '']]],
  ['callback not bound to its own job', J, [['const at = job.attempts.find((a) => a.id === attemptId);\n    if (!at) {\n      const owner', 'const at = Object.values(this.state.jobs).flatMap((j) => j.attempts).find((a) => a.id === attemptId);\n    if (!at) {\n      const owner']]],
  ['paste accepted for a settled step', J, [["if (at.state !== 'sent' && at.state !== 'fenced') no('NOT_WAITING');", '']]],
  ['changed model trusted silently', J, [['else if (conn.pin.model !== outcome.model || (conn.pin.digest && outcome.digest && conn.pin.digest !== outcome.digest)) {', 'else if (false) {']]],
  ['restart leaves calls as sent', J, [['if (!at || at.state !== \'sent\') continue;\n      const conn = this.state.connections[at.connectionId];', 'continue;\n      const conn = this.state.connections[at.connectionId];']]],
  // limits and money
  ['no repair bound', J, [['if (root.counters.repairRounds >= root.caps.maxRepairRounds) return this.#disagreement(job, cur, review);', '']]],
  ['repair bound not counted at the root', J, [['if (root.counters.repairRounds >= root.caps.maxRepairRounds) return this.#disagreement(job, cur, review);', 'if ((job.counters ?? { repairRounds: 0 }).repairRounds >= root.caps.maxRepairRounds) return this.#disagreement(job, cur, review);']]],
  ['no call cap', J, [['if (root.counters.calls >= root.caps.maxCalls) {', 'if (false) {']]],
  ['no spend cap', J, [['if (committed + reserved > root.caps.maxCostMicros) {', 'if (false) {']]],
  ['cost clipped to the reservation', J, [['root.counters.spentMicros += actual;', 'root.counters.spentMicros += Math.min(actual, at.reservedMicros);']]],
  ['overrun neither held nor asked', J, [
    ["if (overrun && !CLOSED.includes(job.status) && job.status !== 'stopped') {", 'if (false) {'],
    ['root.counters.overrunHold = true;', ''],
  ]],
  ['refused-before-work calls counted as unknown cost', J, [["const notBilled = !outcome.ok && ['not_sent', 'rate_limited', 'auth_failed', 'bad_request'].includes(outcome.error.kind) && !usage;", 'const notBilled = false;']]],
  // secrets and instructions in data
  ['a saved key in a prompt is sent', J, [['if (this.#secretIn(prompt.system, prompt.user)) {', 'if (false) {']]],
  ['a saved key in a receipt is exported', J, [["if (this.#secretIn(canonical(body))) no('SECRET_IN_TEXT', 'a saved key appears in this record; export refused');", '']]],
  ['a saved key in the job text accepted', J, [["if (this.#secretIn(goal, ...criteria, ...checks.map(c => String(c.arg ?? '')), ...(catalog ? catalogInput.items.flatMap(row => [row.title, row.description]) : []))) no('SECRET_IN_TEXT', 'a saved key appears in the job text');", '']]],
  ['memory instructions not flagged', J, [['const flags = scanText(prompt.user);', 'const flags = [];']]],
  ['vault blind to its own keys', V, [['for (const e of this.entries.values()) if (e.secret.length >= 8 && text.includes(e.secret)) return true;', '']]],
  // stop and records
  ['stop everything skips jobs', J, [["await this.stop(ctx, job.id, reason);", 'continue;']]],
  ['receipt without the answers', J, [['attempts: job.attempts.map((a) => ({ ...attemptView(a), packet: a.packet, output: a.output })),', 'attempts: job.attempts.map(attemptView),']]],
  ['verify ignores candidate bytes', J, [["if ((await sha256Hex(c.content)) !== c.hash) return { ok: false, reason: 'CANDIDATE_HASH', version: c.version, trusted: false };", '']]],
  ['verify ignores the chain', J, [["if (!chain.ok) return { ok: false, reason: 'CHAIN_' + chain.reason, brokenSeq: chain.brokenSeq, trusted: false };", '']]],
  ['verify ignores an unsupported acceptance', J, [["if (!rv || rv.verdict !== 'pass' || rv.candidateHash !== acc.candidateHash || !run || run.status !== 'passed' || run.candidateHash !== acc.candidateHash) return { ok: false, reason: 'ACCEPTANCE_UNSUPPORTED', trusted: false };", '']]],
  ['verify allows self-review', J, [["if (rv.reviewerPrincipal === rv.authorPrincipal) return { ok: false, reason: 'SELF_REVIEW', reviewId: rv.id, trusted: false };", '']]],
  ['contains check always passes', C, [["case 'contains': return content.includes(c.arg) ? ok('found') : bad('not found');", "case 'contains': return ok('found');"]]],
  // adapters
  ['Anthropic call sends temperature', M, [["const body = { model: connection.model, max_tokens: maxOutputTokens, system,", "const body = { model: connection.model, max_tokens: maxOutputTokens, temperature: 1, system,"]]],
  ['OpenAI-compatible call puts the key in the body', M, [["stream: false, [tokenField]: maxOutputTokens,", 'stream: false, [tokenField]: maxOutputTokens, user_key: secret ?? undefined,']]],
  ['no reply size cap', H, [['if (total > maxBytes) {', 'if (false) {']]],
  ['unreachable counted as uncertain', H, [["if (NOT_SENT_CODES.has(code)) throw new WorkerError('not_sent', 'could not connect (' + code + ')');", '']]],
  // local service
  ['no Host check', SV, [["if (!hosts.includes(req.headers.host)) return send(res, 421, { error: 'WRONG_HOST' });", '']]],
  ['no Origin check', SV, [["if (origin && !hosts.map((h) => 'http://' + h).includes(origin)) return send(res, 403, { error: 'ORIGIN_REJECTED' });", '']]],
  ['no session needed', SV, [["if (!sid || !sessions.has(sid)) return send(res, 401, { error: 'NOT_A_PERSON', detail: 'open the launch link printed when the service started' });", '']]],
  ['launch link not checked', SV, [["if (t.length !== want.length || !timingSafeEqual(t, want)) return send(res, 403, { error: 'BAD_LAUNCH_LINK', detail: 'use the link printed when the service started' });", '']]],
  ['idempotency conflict ignored', SV, [["if (claim.state === 'conflict') return send(res, 409, { error: 'IDEMPOTENCY_CONFLICT' });", '']]],
  ['session cookie readable by scripts', SV, [['sm_session_${port}=${sid}; HttpOnly; SameSite=Strict; Path=/', 'sm_session_${port}=${sid}; SameSite=Strict; Path=/']]],
  ['prices not bound to their billing endpoint', P, [["if (!t || !Array.isArray(t.baseUrls) || !t.baseUrls.includes(baseUrl)) return null;", 'if (!t) return null;']]],
  ['AIs off this computer counted as free', J, [["if (baseUrl) {\n      const t = trustedPrice", "if (baseUrl && addressClass !== 'public') {\n      const t = trustedPrice"]]],
  ['Stop on a decision does not reach child jobs', J, [['await this.#stopTree(job, personId, `chose stop on ${d.kind}`);', 'await this.#stopLocked(job, personId, `chose stop on ${d.kind}`);']]],
  ['no spending-hold check at dispatch', J, [["          : root.counters.overrunHold ? 'spending is on hold after an overrun'\n", '']]],
  ['no deadline check at dispatch', J, [["          : this.clock() >= root.counters.startedAt + root.caps.maxMinutes * 60_000 ? 'the time limit passed'\n", '']]],
  ['replaced calls not reconciled at restart', J, [["if (old.settledAt || old.id === job.inflight || old.state !== 'fenced') continue;", 'continue;']]],
  ['Test replaces a pin', J, [['if (served && !conn.pin?.digest) conn.pin = ', 'if (served) conn.pin = ']]],
  ['unpinned local model accepted', J, [["for (const c of [builder, checker, ...backups]) if (c.kind === 'ollama' && !c.pin?.digest) no('MODEL_NOT_PINNED', `${c.label}: click Test so SpiralMesh can pin the exact local model`);", '']]],
  ['dispatch compares the connection pin, not the consented one', J, [['const bound = root.modelPins?.[conn.id] ?? null;', 'const bound = conn.pin?.digest ?? null;']]],
  ['same local bytes count as two checkers at selection', J, [["    if (weightsOf(builder) && weightsOf(builder) === weightsOf(checker)) no('CHECKER_NOT_INDEPENDENT', 'the builder and the checker serve the same local model bytes');\n", '']]],
  ['same local bytes accepted at handoff', J, [["    if (other && pins[other.id] && pins[other.id] === pins[conn.id]) no('CHECKER_NOT_INDEPENDENT', 'that AI serves the same local model bytes as the other role');\n", '']]],
  ['child replay returns the parent', SV, [['if (r.ref?.childId) return engine.view(r.ref.childId);', "if (r.ref?.childId) return engine.view(p.split('/')[3]);"]]],
];

function makeWritable(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    try { chmodSync(p, 0o666); } catch { /* best effort */ }
    if (statSync(p).isDirectory()) { try { chmodSync(p, 0o777); } catch { /* best effort */ } makeWritable(p); }
  }
}

function runTests(dir, name) {
  const filter = focused.get(name);
  const tests = filter ? ['--test-name-pattern=' + filter[1], filter[0]] : TESTS;
  const args = ['--test', '--test-reporter=tap', '--test-timeout=15000', ...tests];
  const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', timeout: 35000, maxBuffer: 2_000_000 });
  const output = r.stdout ?? '';
  if (r.error || r.signal || ![0, 1].includes(r.status) || !/^# tests [1-9]\d*$/m.test(output)) {
    return { state: 'error', detail: r.error?.code ?? r.signal ?? 'incomplete test runner output' };
  }
  if (!/^# cancelled 0$/m.test(output) || /failureType: '(?:testTimeoutFailure|cancelledByParent|testAborted)'/.test(output)) {
    return { state: 'error', detail: 'test runner timed out or cancelled a case' };
  }
  if (r.status === 0) return { state: 'pass', detail: 'exit 0' };
  for (const block of output.split(/^# Subtest: /m).slice(1)) {
    if (!/^not ok \d+/m.test(block) || !/failureType: 'testCodeFailure'/.test(block)) continue;
    // Some inherited tests spell out their expected application refusal in a test helper.
    if (/code: 'ERR_ASSERTION'/.test(block) || /error: ['"]expected [A-Z_]+, (?:but it was allowed|got )/.test(block)) {
      return { state: 'assertion', detail: 'exit 1; assertion: ' + block.split(/\r?\n/, 1)[0] };
    }
  }
  const first = output.match(/^not ok [^\r\n]*/m)?.[0];
  return { state: 'error', detail: 'exit 1 without a test assertion: ' + (first ?? 'unknown') };
}

const results = [];
for (const [name, file, pairs] of MUTANTS) {
  const dir = mkdtempSync(join(tmpdir(), 'teeth-jobs-'));
  try {
    for (const d of ['src', 'test', 'ui', 'bin', 'examples']) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
    writeFileSync(join(dir, 'package.json'), readFileSync(join(ROOT, 'package.json')));
    makeWritable(dir);
    if (file) {
      const p = join(dir, 'src', file);
      let t = readFileSync(p, 'utf8');
      for (const [before, after] of pairs) {
        const n = t.split(before).length - 1;
        if (n !== 1) {
          console.log(`ANCHOR NOT UNIQUE (${n}): ${name}`);
          process.exit(2);
        }
        t = t.replace(before, () => after);
      }
      writeFileSync(p, t);
    }
    const result = runTests(dir, name);
    const expected = result.state === (file ? 'assertion' : 'pass');
    results.push([name, expected]);
    console.log(`${name}: ${result.detail} -> ${expected ? (file ? 'caught' : 'control passes') : 'FAIL'}`);
    if (!file && !expected) break;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const control = results[0][1] === true;
const caught = results.slice(1).filter(([, f]) => f).length;
const total = MUTANTS.length - 1;
console.log(`TEETH ${control && caught === total ? 'PASS' : 'FAIL'}: control ${control ? 'passes' : 'FAILS'}, ${caught}/${total} mutants caught`);
process.exit(control && caught === total ? 0 : 1);
