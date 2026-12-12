// The bounded reviewer qualification runner (src/reviewer-qualification.js), offline. Each test builds its own synthetic
// operator packet with the shipped functions (the reviewer's cloud inputs, request and digest, and the Anthropic adapter's own
// request bytes, captured by a stand-in fetch), never a real packet. The provider is an in-memory stand-in fetch with a dummy
// key: no key, account, provider or native client is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { anthropic, ANTHROPIC_VERSION } from '../src/adapters/models.js';
import { cloudInputs, cloudRequest, requestDigest } from '../src/adapters/cloud-project.js';
import { sourceReviewBundle } from '../src/developer-job.js';
import { developerRequirements, normalizeDeveloperProject, projectCandidate } from '../src/project-router-v2.js';
import { canonical } from '../src/canon.js';
import { createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';
import { openReviewerQualification, qualificationSettings } from '../src/reviewer-qualification.js';
import { setup, PERSON, FAKE_KEY } from './job_helpers.js';

const OPUS = 'claude-opus-5-5', ANTHROPIC = 'https://api.anthropic.com', ENDPOINT = ANTHROPIC + '/v1/messages';
const KEY = FAKE_KEY + '-qualification';
const IDS = ['case-aaa001', 'case-bbb002'];
const REQUEST = 'Export the sum of two inputs.';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// A key-like string: a saved key, or a shape the engine treats as one.
const KEYLIKE = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|\b(?:sk-(?:ant-|proj-|svcacct-|admin-)|xai-|ghp_)[A-Za-z0-9_-]{20,}/;

function projectOf(n, pad) {
  const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js'], commands: [['node', 'test/index.js']],
    changes: [{ request: REQUEST, examples: ['Adding two and three returns five.'] }] };
  return { files: { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': '// synthetic qualification case ' + n + pad + '\nmodule.exports=(a,b)=>a+b;\n',
    'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);" }, request: REQUEST };
}

// The bytes the shipped Anthropic adapter sends for a planned request, captured at the fetch boundary.
async function adapterBytes(planned) {
  const saved = globalThis.fetch;
  let raw = null;
  globalThis.fetch = async (url, opts) => { raw = opts.body; return Response.json({ model: OPUS, content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn',
    usage: { input_tokens: 1, output_tokens: 1, service_tier: 'standard' } }); };
  try { await anthropic.call({ connection: { model: OPUS, baseUrl: ANTHROPIC }, secret: 'synthetic-local-only', ...planned, maxOutputTokens: 8000, timeoutMs: 1000 }); }
  finally { globalThis.fetch = saved; }
  return Buffer.from(raw, 'utf8');
}

// A synthetic operator packet in the layout of Codex's: PAIR-FREEZE.json, order.json, frozen/<id>.wire.json and
// frozen/<id>.inputs.json. Each reservation is computed here from the request bytes: one token per byte plus 1,024 at $4
// and 8,000 output tokens at $20 per million tokens.
async function buildPacket(root, { pad = '' } = {}) {
  await mkdir(path.join(root, 'frozen'), { recursive: true });
  const rows = [];
  for (const [i, id] of IDS.entries()) {
    const project = normalizeDeveloperProject(projectOf(i + 1, pad));
    const content = projectCandidate(project), hash = sha(content);
    const fileHashes = Object.fromEntries(Object.entries(project.files).map(([name, text]) => [name, sha(text)]));
    const execution = { status: 'passed', results: [{ id: 'protected-1', label: 'node test/index.js', status: 'passed', actual: 0 }],
      executions: [{ stdout: '' }], fileHashes };
    const run = { execution, results: execution.results, executions: execution.executions, status: execution.status, evidenceDigest: sha(canonical(execution)) };
    const bundle = sourceReviewBundle(project, { version: 1, content, hash }, 1, run);
    const inputs = cloudInputs({ role: 'reviewer', project, request: project.request, examples: developerRequirements(project).criteria,
      requirementRevision: 1, snapshot: { content, hash }, run, reviewBinding: bundle.binding });
    const planned = cloudRequest(inputs);
    const wire = await adapterBytes(planned);
    await writeFile(path.join(root, 'frozen', id + '.wire.json'), wire);
    await writeFile(path.join(root, 'frozen', id + '.inputs.json'), JSON.stringify(inputs, null, 2) + '\n');
    const bytes = Buffer.byteLength(planned.system) + Buffer.byteLength(planned.user);
    rows.push({ id, binding: bundle.binding, wireFile: 'frozen/' + id + '.wire.json', wireSha256: sha(wire), requestDigest: requestDigest(planned),
      limits: { maxOutputTokens: 8000, overheadTokens: 1024, promptUtf8Bytes: bytes, inputBound: bytes + 1024 }, reservedMicros: (bytes + 1024) * 4 + 8000 * 20 });
  }
  const total = rows.reduce((n, r) => n + r.reservedMicros, 0);
  const freeze = { commit: 'synthetic-test-packet', order: IDS, model: OPUS, endpoint: ENDPOINT, planCallLimit: 2, capMicros: 500000, perOutputLimit: 8000,
    worstCaseCombinedReservedMicros: total, remainingWorstCaseMicros: 500000 - total, rows };
  return writeFreeze(root, freeze);
}
async function writeFreeze(root, freeze) {
  const bytes = Buffer.from(JSON.stringify(freeze, null, 2) + '\n');
  await writeFile(path.join(root, 'PAIR-FREEZE.json'), bytes);
  await writeFile(path.join(root, 'order.json'), JSON.stringify(freeze.order) + '\n');
  return { freeze, freezeSha256: sha(bytes), rows: freeze.rows };
}

const bindingOf = payload => JSON.parse(payload.messages[0].content.slice(0, payload.messages[0].content.lastIndexOf('\n\n'))).reviewBinding;
const passBody = (payload, n) => ({ model: OPUS, content: [{ type: 'text', text: JSON.stringify({ decision: 'pass', findings: [], reviewBinding: bindingOf(payload) }) }],
  stop_reason: 'end_turn', usage: { input_tokens: 2500 + n, output_tokens: 400, service_tier: 'standard' } });
// 2,500 + n input tokens at $4 and 400 output tokens at $20 per million tokens.
const measured = n => (2500 + n) * 4 + 400 * 20;

// A runner over a fresh synthetic packet and data folder. reply(payload, n) gives the n-th response: a body object, or a
// Response. The engine holds one qualifying connection with the dummy key typed in.
async function qualification(t, { reply = passBody, packet = {}, key = true, workers = { anthropic } } = {}) {
  const work = await mkdtemp(path.join(tmpdir(), 'sm-qualification-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const dir = path.join(work, 'packet'), dataDir = path.join(work, 'data');
  const built = await buildPacket(dir, packet);
  const w = setup({ workers: { anthropic } });
  // The owner types the key into the app's connection; without one held, the key is typed and then forgotten.
  const conn = await w.engine.addConnection(PERSON, { kind: 'anthropic', label: 'Anthropic claude-opus-5-5 (cloud reviewer)', model: OPUS, baseUrl: ANTHROPIC,
    key: KEY, capabilities: ['review'], maxOutputTokens: 16000, timeoutMs: 60000 });
  if (!key) await w.engine.forgetKey(PERSON, conn.id);
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    sent.push({ url: String(url), method: opts.method, body: opts.body, headers: opts.headers, redirect: opts.redirect });
    const out = await reply(JSON.parse(opts.body), sent.length);
    return out instanceof Response ? out : Response.json(out, { headers: { 'request-id': 'req_synthetic_' + sent.length } });
  });
  const open = (more = {}) => openReviewerQualification({ dir, freezeSha256: built.freezeSha256, dataDir, engine: w.engine, vault: w.vault,
    workers, clock: w.clock, ...more });
  const runner = await open();
  const folder = path.join(dataDir, 'reviewer-qualification', built.freezeSha256.slice(0, 16));
  const records = async () => Object.fromEntries(await Promise.all((await readdir(folder)).map(async name => [name, await readFile(path.join(folder, name), 'utf8')])));
  return { ...w, conn, dir, dataDir, folder, built, runner, open, sent, records };
}

const refusal = answer => answer.__status === 409 ? answer.payload.reason : 'not refused';

// pin-outputs.py's checks of each dispatch record, against the packet's freeze.
function pinned(built, records) {
  for (const row of built.rows) {
    const dispatch = JSON.parse(records[row.id + '.dispatch.json']);
    assert.deepEqual([dispatch.caseId, dispatch.requestWireSha256, dispatch.reviewBinding, dispatch.endpoint, dispatch.model, dispatch.reservedMicros],
      [row.id, row.wireSha256, row.binding, built.freeze.endpoint, built.freeze.model, row.reservedMicros]);
    for (const kind of ['response', 'outcome']) assert.equal(typeof JSON.parse(records[row.id + '.' + kind + '.json']), 'object');
  }
}

function keyFree(texts) {
  for (const [name, text] of Object.entries(texts)) {
    assert.equal(text.includes(KEY), false, 'the key is in ' + name);
    assert.equal(KEYLIKE.test(text), false, 'a key-like string is in ' + name);
  }
}

test('without both launch settings the runner is not loaded and its routes answer 404; one setting alone stops the launch', async t => {
  assert.equal(qualificationSettings({}), null);
  assert.equal(qualificationSettings({ SPIRALMESH_REVIEWER_QUALIFICATION_DIR: '', SPIRALMESH_REVIEWER_QUALIFICATION_FREEZE_SHA256: ' ' }), null);
  for (const env of [{ SPIRALMESH_REVIEWER_QUALIFICATION_DIR: 'packet' }, { SPIRALMESH_REVIEWER_QUALIFICATION_FREEZE_SHA256: 'a'.repeat(64) },
    { SPIRALMESH_REVIEWER_QUALIFICATION_DIR: 'packet', SPIRALMESH_REVIEWER_QUALIFICATION_FREEZE_SHA256: 'not-a-hash' }])
    assert.throws(() => qualificationSettings(env), /needs both/);
  const settings = qualificationSettings({ SPIRALMESH_REVIEWER_QUALIFICATION_DIR: 'packet', SPIRALMESH_REVIEWER_QUALIFICATION_FREEZE_SHA256: 'AB'.repeat(32) });
  assert.deepEqual([path.isAbsolute(settings.dir), settings.freezeSha256], [true, 'ab'.repeat(32)], 'Get-FileHash prints upper case');
  await assert.rejects(createApp({ demo: true, log: () => {}, reviewerQualification: settings }), /only in the project workspace/);
  const app = await createApp({ demo: true, log: () => {} });
  try {
    const { url, launchUrl } = await app.listen(0);
    const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(url + 'api/reviewer-qualification', { headers: { cookie } })).status, 404);
    const post = await fetch(url + 'api/reviewer-qualification/send', { method: 'POST', body: JSON.stringify({ caseId: IDS[0] }),
      headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'qualification-off-0001' } });
    assert.equal(post.status, 404);
  } finally { await app.close(); }
});

test('both cases are sent in order, each once, as their exact frozen bytes with the adapter\'s own headers; the records bind the freeze', async t => {
  const q = await qualification(t);
  let status = await q.runner.status();
  assert.deepEqual([status.binding, status.order, status.next, status.stopped, status.connection, status.cases.map(c => c.state)],
    [{ ok: true, totalReservedMicros: q.built.freeze.worstCaseCombinedReservedMicros }, IDS, IDS[0], null, { qualifying: 1, keyHeld: true, ready: true }, ['unused', 'unused']]);
  assert.deepEqual(status.cases.map(c => c.reservedMicros), q.built.rows.map(r => r.reservedMicros));
  assert.equal(refusal(await q.runner.send(IDS[1])), 'not_next', 'the order is the packet\'s');
  assert.equal(q.sent.length, 0);
  for (const [i, id] of IDS.entries()) {
    const answer = await q.runner.send(id);
    assert.deepEqual([answer.sent, answer.result, answer.stopsRun, answer.charge.state, answer.charge.measuredMicros, answer.charge.unknownMicros],
      [id, 'review', false, 'measured', measured(i + 1), 0], JSON.stringify(answer));
    const s = q.sent[i];
    assert.deepEqual([s.url, s.method, s.redirect], [ENDPOINT, 'POST', 'error']);
    assert.ok(Buffer.from(s.body, 'utf8').equals(await readFile(path.join(q.dir, 'frozen', id + '.wire.json'))), 'the exact frozen bytes');
    assert.deepEqual(s.headers, { 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': ANTHROPIC_VERSION });
  }
  assert.equal(q.sent.length, 2);
  assert.equal(refusal(await q.runner.send(IDS[1])), 'all_cases_used');
  assert.equal(q.sent.length, 2, 'nothing more is sent');
  status = await q.runner.status();
  assert.deepEqual([status.next, status.stopped, status.cases.map(c => [c.state, c.result]), status.money.measuredMicros, status.money.unknownMicros],
    [null, null, [['settled', 'review'], ['settled', 'review']], measured(1) + measured(2), 0]);
  const records = await q.records();
  assert.deepEqual(Object.keys(records).sort(), [...IDS.flatMap(id => ['dispatch', 'outcome', 'response'].map(kind => id + '.' + kind + '.json')), 'ledger.jsonl'].sort());
  pinned(q.built, records);
  for (const [i, id] of IDS.entries()) {
    const response = JSON.parse(records[id + '.response.json']), outcome = JSON.parse(records[id + '.outcome.json']);
    const raw = JSON.stringify(passBody(JSON.parse(q.sent[i].body), i + 1));
    assert.deepEqual([response.httpStatus, response.requestId, response.body, response.bodySha256, response.reportedModel, response.usage.output_tokens],
      [200, 'req_synthetic_' + (i + 1), raw, sha(raw), OPUS, 400]);
    // The cloud reviewer turn's own normalized review.
    assert.deepEqual([outcome.result, outcome.review.verdict, outcome.review.findings, outcome.review.reviewBinding, outcome.hold, outcome.admission.admitted, outcome.ledger.file],
      ['review', 'pass', [], q.built.rows[i].binding, null, true, 'ledger.jsonl']);
  }
  // The ledger is one hash chain: an intent and a settlement per case; each outcome points at its settlement.
  const lines = records['ledger.jsonl'].trimEnd().split('\n');
  assert.deepEqual(lines.map(l => [JSON.parse(l).caseId, JSON.parse(l).event]), [[IDS[0], 'intent'], [IDS[0], 'settled'], [IDS[1], 'intent'], [IDS[1], 'settled']]);
  lines.forEach((line, i) => assert.equal(JSON.parse(line).prev, i ? sha(lines[i - 1]) : '0'.repeat(64)));
  for (const [i, id] of IDS.entries()) assert.equal(JSON.parse(records[id + '.outcome.json']).ledger.sha256, sha(lines[2 * i + 1]));
  keyFree({ ...records, state: JSON.stringify(q.store.data), status: JSON.stringify(status) });
});

test('a duplicate, a concurrent or a refreshed send of a case makes no second request', async t => {
  const q = await qualification(t);
  const [a, b] = await Promise.all([q.runner.send(IDS[0]), q.runner.send(IDS[0])]);
  assert.deepEqual([a.sent, refusal(b)], [IDS[0], 'busy']);
  assert.equal(refusal(await q.runner.send(IDS[0])), 'case_used');
  const reopened = await q.open();
  const status = await reopened.status();
  assert.deepEqual([status.cases.map(c => c.state), status.next, status.stopped], [['settled', 'unused'], IDS[1], null]);
  assert.equal(refusal(await reopened.send(IDS[0])), 'case_used');
  assert.equal(q.sent.length, 1, 'one request for the case');
  // A deleted intent does not free the case: the ledger still names it, and the records refuse every further send.
  await rm(path.join(q.folder, IDS[0] + '.dispatch.json'));
  const tampered = await q.open();
  assert.deepEqual([(await tampered.status()).problem?.reason, refusal(await tampered.send(IDS[0])), refusal(await tampered.send(IDS[1]))], ['records', 'records', 'records']);
  assert.equal(q.sent.length, 1);
});

test('two runners over the same records, as two app processes would be, cannot both send a case: the exclusive intent stops the second', async t => {
  let calls = 0;
  const q = await qualification(t, { workers: { anthropic: { call: args => { calls++; return anthropic.call(args); } } } });
  const second = await q.open(); // opened before the first send, so it has read no records
  assert.equal((await q.runner.send(IDS[0])).result, 'review');
  assert.equal(refusal(await second.send(IDS[0])), 'case_used');
  assert.deepEqual([calls, q.sent.length], [1, 1]);
  const dispatch = JSON.parse(await readFile(path.join(q.folder, IDS[0] + '.dispatch.json'), 'utf8'));
  assert.equal(dispatch.requestWireSha256, q.built.rows[0].wireSha256, 'the first intent stands');
});

test('a truncated ledger or an edited last line refuses every further send after a reload', async t => {
  const q = await qualification(t);
  assert.equal((await q.runner.send(IDS[0])).result, 'review');
  const file = path.join(q.folder, 'ledger.jsonl'), original = await readFile(file, 'utf8');
  const lines = original.trimEnd().split('\n');
  for (const changed of [lines.slice(0, -1).join('\n') + '\n', [...lines.slice(0, -1), lines.at(-1).replace('"stopsRun":false', '"stopsRun":true')].join('\n') + '\n',
    original.trimEnd()]) {
    await writeFile(file, changed);
    const reopened = await q.open();
    assert.deepEqual([(await reopened.status()).problem?.reason, refusal(await reopened.send(IDS[1]))], ['records', 'records']);
  }
  await writeFile(file, original);
  assert.equal((await (await q.open()).status()).next, IDS[1], 'the original ledger reads as before');
  assert.equal(q.sent.length, 1);
});

// Each record is bound to its ledger entry, and the stop and the charge are read from the ledger (the runner review of
// 3d70aa8, problem 2: an outcome edited to stopsRun false and no unknown charge reopened a stopped run, and the second case
// went out). A record that differs from its entry refuses every further send after a reload; the ledger's charge stands.
const EDITS = {
  'an outcome edited to reopen a run a surprise stopped': ['claude-fable-5-2', 'outcome', o => { o.stopsRun = false; o.charge = { ...o.charge, unknownMicros: 0 }; }],
  'an outcome whose measured charge was edited': [OPUS, 'outcome', o => { o.charge = { ...o.charge, measuredMicros: 0 }; }],
  'an outcome whose hold was edited away': ['claude-fable-5-2', 'outcome', o => { o.hold = null; }],
  'an outcome whose stop alone was edited': ['claude-fable-5-2', 'outcome', o => { o.stopsRun = false; }],
  'an outcome whose unknown charge alone was edited': ['claude-fable-5-2', 'outcome', o => { o.charge = { ...o.charge, unknownMicros: 0 }; }],
  'an outcome whose result was edited': ['claude-fable-5-2', 'outcome', o => { o.result = 'review'; }],
  'an outcome whose charge state was edited': [OPUS, 'outcome', o => { o.charge = { ...o.charge, state: 'unknown' }; }],
  'an outcome whose review was edited': [OPUS, 'outcome', o => { o.review = { ...o.review, verdict: 'fail' }; }],
  'an outcome whose admission was edited': [OPUS, 'outcome', o => { o.admission = { ...o.admission, reported: 'claude-opus-5-5-edited' }; }],
  'a reply record whose status was edited': [OPUS, 'response', r => { r.httpStatus = 201; }],
  'an intent record whose reservation was edited': [OPUS, 'dispatch', d => { d.reservedMicros -= 1; }],
};
for (const [label, [model, kind, edit]] of Object.entries(EDITS)) {
  test(label + ' is caught on reload: every further send is refused and the ledger\'s charge stands', async t => {
    const q = await qualification(t, { reply: (p, n) => ({ ...passBody(p, n), model: n === 1 ? model : OPUS }) });
    const answer = await q.runner.send(IDS[0]);
    assert.equal(answer.stopsRun, model !== OPUS);
    const before = await q.runner.status();
    const file = path.join(q.folder, IDS[0] + '.' + kind + '.json'), original = await readFile(file, 'utf8');
    const value = JSON.parse(original);
    edit(value);
    const changed = JSON.stringify(value, null, 2) + '\n';
    assert.notEqual(changed, original, 'the edit took');
    await writeFile(file, changed);
    const reopened = await q.open();
    const status = await reopened.status();
    assert.deepEqual([status.problem?.reason, status.stopped, status.next], ['records', { caseId: null, reason: 'records' }, null]);
    assert.deepEqual([status.money.measuredMicros, status.money.unknownMicros], [before.money.measuredMicros, before.money.unknownMicros], 'the ledger\'s charge');
    assert.equal(refusal(await reopened.send(IDS[1])), 'records');
    assert.equal(q.sent.length, 1, 'the second case is never sent');
    await writeFile(file, original);
    const restored = await (await q.open()).status();
    assert.deepEqual([restored.problem, restored.next], [null, model === OPUS ? IDS[1] : null], 'the original record reads as before');
  });
}

test('an outcome lost after its settlement reads as uncertain after a reload, and its reply record stays bound', async t => {
  const q = await qualification(t);
  assert.equal((await q.runner.send(IDS[0])).result, 'review');
  await rm(path.join(q.folder, IDS[0] + '.outcome.json'));
  const reserved = q.built.rows[0].reservedMicros;
  let status = await (await q.open()).status();
  assert.deepEqual([status.problem, status.stopped, status.cases[0].state, status.money.unknownMicros, status.money.measuredMicros],
    [null, { caseId: IDS[0], reason: 'uncertain' }, 'uncertain', reserved, 0]);
  const lines = (await readFile(path.join(q.folder, 'ledger.jsonl'), 'utf8')).trimEnd().split('\n').map(l => JSON.parse(l));
  const responseSha256 = sha(await readFile(path.join(q.folder, IDS[0] + '.response.json')));
  assert.deepEqual(lines.map(l => [l.event, l.responseSha256 ?? null]), [['intent', null], ['settled', responseSha256], ['uncertain', responseSha256]]);
  const file = path.join(q.folder, IDS[0] + '.response.json');
  await writeFile(file, (await readFile(file, 'utf8')).replace('"httpStatus": 200', '"httpStatus": 201'));
  assert.notEqual(sha(await readFile(file)), responseSha256, 'the edit took');
  status = await (await q.open()).status();
  assert.equal(status.problem?.reason, 'records');
  assert.equal(q.sent.length, 1);
});

test('an intent whose ledger entry could not be written sends nothing; after a reload the case is uncertain and its intent record is bound', async t => {
  const q = await qualification(t);
  await mkdir(path.join(q.folder, 'ledger.jsonl')); // the ledger cannot be opened for appending
  assert.equal(refusal(await q.runner.send(IDS[0])), 'intent_failed');
  const dispatchFile = path.join(q.folder, IDS[0] + '.dispatch.json');
  assert.deepEqual([q.sent.length, existsSync(dispatchFile), refusal(await q.runner.send(IDS[0]))], [0, true, 'intent_failed']);
  await rm(path.join(q.folder, 'ledger.jsonl'), { recursive: true });
  const reserved = q.built.rows[0].reservedMicros;
  let status = await (await q.open()).status();
  assert.deepEqual([status.problem, status.stopped, status.cases[0].state, status.money.unknownMicros], [null, { caseId: IDS[0], reason: 'uncertain' }, 'uncertain', reserved]);
  const lines = (await readFile(path.join(q.folder, 'ledger.jsonl'), 'utf8')).trimEnd().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => [l.event, l.dispatchSha256, l.responseSha256]), [['uncertain', sha(await readFile(dispatchFile)), null]]);
  const d = JSON.parse(await readFile(dispatchFile, 'utf8'));
  d.reservedMicros -= 1;
  await writeFile(dispatchFile, JSON.stringify(d, null, 2) + '\n');
  status = await (await q.open()).status();
  assert.deepEqual([status.problem?.reason, status.money.unknownMicros], ['records', reserved]);
  assert.equal(q.sent.length, 0);
});

// The first case's ledger rewritten with a consistent chain: change(settlement, outcome) edits the settlement and may edit
// the outcome, whose content hash and pointer are then made to match, as a careful hand would.
async function rewriteLedger(q, change) {
  const ledgerFile = path.join(q.folder, 'ledger.jsonl'), outcomeFile = path.join(q.folder, IDS[0] + '.outcome.json');
  const entries = (await readFile(ledgerFile, 'utf8')).trimEnd().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(entries.map(e => e.event), ['intent', 'settled']);
  const o = JSON.parse(await readFile(outcomeFile, 'utf8')), before = JSON.stringify([entries[1], o]);
  change(entries[1], o);
  assert.notEqual(JSON.stringify([entries[1], o]), before, 'the edit took');
  const { ledger, ...content } = o;
  entries[1].outcomeSha256 = sha(JSON.stringify(content));
  let prev = '0'.repeat(64);
  const lines = entries.map(e => { e.prev = prev; const line = JSON.stringify(e); prev = sha(line); return line; });
  await writeFile(ledgerFile, lines.join('\n') + '\n');
  o.ledger.sha256 = prev;
  await writeFile(outcomeFile, JSON.stringify(o, null, 2) + '\n');
}

// Not a fix: the count check an outcome's charge had before is kept on the ledger, which the charge is now read from.
test('a ledger rewritten with consistent hashes but a charge that is not a count refuses every further send', async t => {
  const q = await qualification(t, { reply: (p, n) => ({ ...passBody(p, n), model: n === 1 ? 'claude-fable-5-2' : OPUS }) });
  await q.runner.send(IDS[0]);
  await rewriteLedger(q, (s, o) => { s.unknownMicros = -1; o.charge.unknownMicros = -1; });
  const reopened = await q.open();
  assert.equal((await reopened.status()).problem?.reason, 'records');
  assert.equal(refusal(await reopened.send(IDS[1])), 'records');
  assert.equal(q.sent.length, 1);
});

// A settlement field rewritten in the ledger with a consistent chain, the outcome left as written: the outcome no longer says
// what its settlement says, so every further send is refused, whichever field changed.
const LEDGER_EDITS = {
  'its stop': s => { s.stopsRun = false; },
  'its unknown charge': s => { s.unknownMicros = 0; },
  'its hold': s => { s.hold = null; },
  'its result': s => { s.result = 'review'; },
  'its charge state': s => { s.chargeState = 'measured'; },
  'its measured charge': s => { s.measuredMicros = 1; },
};
for (const [label, change] of Object.entries(LEDGER_EDITS)) {
  test('a settlement whose ' + label.slice(4) + ' was rewritten in the ledger with consistent hashes refuses every further send', async t => {
    const q = await qualification(t, { reply: (p, n) => ({ ...passBody(p, n), model: n === 1 ? 'claude-fable-5-2' : OPUS }) });
    await q.runner.send(IDS[0]);
    await rewriteLedger(q, change);
    const reopened = await q.open();
    assert.deepEqual([(await reopened.status()).problem?.reason, refusal(await reopened.send(IDS[1]))], ['records', 'records']);
    assert.equal(q.sent.length, 1);
  });
}

test('a crash after the intent leaves the case uncertain after a reload: its reservation counts as unknown, the run stops and nothing is sent', async t => {
  let calls = 0;
  const q = await qualification(t, { workers: { anthropic: { call: () => { calls++; return new Promise(() => {}); } } } });
  q.runner.send(IDS[0]); // the request is out and never answers: the app stops here
  const intent = path.join(q.folder, IDS[0] + '.dispatch.json');
  for (let i = 0; i < 500 && !(calls && existsSync(intent)); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual([calls, existsSync(intent), existsSync(path.join(q.folder, IDS[0] + '.outcome.json'))], [1, true, false]);
  assert.equal((await q.runner.status()).cases[0].state, 'sending');
  const restarted = await q.open({ workers: { anthropic } });
  let status = await restarted.status();
  const reserved = q.built.rows[0].reservedMicros;
  assert.deepEqual([status.cases.map(c => c.state), status.stopped, status.next, status.money.unknownMicros, status.money.measuredMicros],
    [['uncertain', 'unused'], { caseId: IDS[0], reason: 'uncertain' }, null, reserved, 0]);
  for (const id of IDS) assert.equal(refusal(await restarted.send(id)), 'run_stopped');
  const outcome = JSON.parse(await readFile(path.join(q.folder, IDS[0] + '.outcome.json'), 'utf8'));
  assert.deepEqual([outcome.result, outcome.charge, outcome.stopsRun], ['uncertain', { state: 'unknown', reservedMicros: reserved, measuredMicros: 0, unknownMicros: reserved }, true]);
  // A second reload reads the same state and writes nothing new.
  const ledger = await readFile(path.join(q.folder, 'ledger.jsonl'), 'utf8');
  status = await (await q.open({ workers: { anthropic } })).status();
  assert.deepEqual([status.stopped, status.money.unknownMicros, await readFile(path.join(q.folder, 'ledger.jsonl'), 'utf8')], [{ caseId: IDS[0], reason: 'uncertain' }, reserved, ledger]);
  assert.deepEqual([calls, q.sent.length], [1, 0]);
});

// Each surprise on the first reply: the reply holds, its whole reservation stays counted as unknown, and the second case is
// never sent. [hold reason, the first reply]
const usage = extra => ({ input_tokens: 2501, output_tokens: 400, service_tier: 'standard', ...extra });
const SURPRISES = {
  'another model': ['model_not_admitted', p => ({ ...passBody(p, 1), model: 'claude-fable-5-2' })],
  'no model': ['model_not_admitted', p => { const { model, ...rest } = passBody(p, 1); return rest; }],
  'the priority tier': ['unpriced_billing_tier', p => ({ ...passBody(p, 1), usage: usage({ service_tier: 'priority' }) })],
  'no billing tier': ['tier_not_covered', p => ({ ...passBody(p, 1), usage: usage({ service_tier: undefined }) })],
  'US inference': ['unpriced_billing_tier', p => ({ ...passBody(p, 1), usage: usage({ inference_geo: 'us' }) })],
  'a cache write': ['unpriced_billing_tier', p => ({ ...passBody(p, 1), usage: usage({ cache_creation_input_tokens: 512 }) })],
  'an unpriced usage category': ['usage_unreconciled', p => ({ ...passBody(p, 1), usage: usage({ unlisted_tokens: 25 }) })],
  'a server tool count written as text': ['usage_unreconciled', p => ({ ...passBody(p, 1), usage: usage({ server_tool_use: { web_search_requests: '1' } }) })],
  'no usage': ['tier_not_covered', p => { const { usage: u, ...rest } = passBody(p, 1); return rest; }],
  'more output than the reservation': ['overrun', p => ({ ...passBody(p, 1), usage: usage({ output_tokens: 9000 }) })],
  'a provider failure after sending': ['transport', () => new Response('{"type":"error"}', { status: 500 })],
  'a connection that breaks after sending': ['transport', () => { throw new TypeError('fetch failed'); }],
  'the saved key in the model field': ['credential_in_reply', p => ({ ...passBody(p, 1), model: KEY })],
};
for (const [label, [reason, first]] of Object.entries(SURPRISES)) {
  test('a first reply with ' + label + ' stops the run: the second case is never sent and the first charge stays counted', async t => {
    const q = await qualification(t, { reply: (p, n) => n === 1 ? first(p) : passBody(p, n) });
    const reserved = q.built.rows[0].reservedMicros;
    const answer = await q.runner.send(IDS[0]);
    const overrun = reason === 'overrun';
    assert.deepEqual([answer.hold, answer.stopsRun, answer.charge.state, answer.charge.unknownMicros], [reason, true, overrun ? 'measured' : 'unknown', overrun ? 0 : reserved],
      JSON.stringify(answer));
    if (overrun) assert.ok(answer.charge.measuredMicros === 2501 * 4 + 9000 * 20 && answer.charge.measuredMicros > reserved);
    assert.equal(refusal(await q.runner.send(IDS[1])), 'run_stopped');
    const status = await (await q.open()).status();
    assert.deepEqual([status.stopped, status.next, status.cases[1].state, status.money.unknownMicros], [{ caseId: IDS[0], reason }, null, 'unused', overrun ? 0 : reserved]);
    assert.equal(q.sent.length, 1, 'the second case is never sent');
    const records = await q.records();
    assert.deepEqual(Object.keys(records).filter(n => n.startsWith(IDS[1])), []);
    const outcome = JSON.parse(records[IDS[0] + '.outcome.json']);
    assert.deepEqual([outcome.hold.reason, outcome.stopsRun], [reason, true]);
    if (reason === 'model_not_admitted') assert.deepEqual(outcome.admission.admitted, false);
    const response = JSON.parse(records[IDS[0] + '.response.json']);
    if (reason === 'credential_in_reply')
      assert.deepEqual([response.bodyRedacted, response.reportedModel, response.bodySha256], [true, '[redacted: a saved credential]', null]);
    // The provider's failure body is kept as the diagnostic; a broken connection leaves none.
    if (reason === 'transport') assert.deepEqual([response.httpStatus, response.body, response.transportError],
      label.startsWith('a provider') ? [500, '{"type":"error"}', { kind: 'provider_error', status: 500 }] : [null, null, { kind: 'uncertain', status: null }]);
    keyFree(records);
  });
}

// A key wherever a reply carries it (the runner review of 3d70aa8, problem 1: a key the reply spelled with JSON escapes, or
// sent in a header, reached the records decoded): the reply holds as a credential, the run stops, and no record keeps any
// part of it, read as written, decoded, with its escapes read, or with its raw body read as JSON.
const escapedFirst = s => '\\u' + s.charCodeAt(0).toString(16).padStart(4, '0') + s.slice(1);
const SHAPED = ['sk', 'ant', 'a'.repeat(24)].join('-'); // shaped like a provider key; not the saved key
const raw = (text, headers = {}) => new Response(text, { headers: { 'content-type': 'application/json', 'request-id': 'req_synthetic_1', ...headers } });
const spelled = (body, marker) => raw(JSON.stringify(body).replace(marker, escapedFirst(KEY)));
const KEY_SPOTS = {
  'the saved key spelled with escapes in the model field': p => spelled({ ...passBody(p, 1), model: '@@KEY@@' }, '@@KEY@@'),
  'the saved key spelled with escapes in usage.service_tier': p => spelled({ ...passBody(p, 1), usage: usage({ service_tier: '@@KEY@@' }) }, '@@KEY@@'),
  'the saved key in the request-id header': p => raw(JSON.stringify(passBody(p, 1)), { 'request-id': KEY }),
  'the saved key spelled with escapes inside the review text': p => spelled({ ...passBody(p, 1), content: [{ type: 'text',
    text: JSON.stringify({ decision: 'pass', findings: [], reviewBinding: bindingOf(p), note: '@@KEY@@' }) }] }, '@@KEY@@'),
  'the saved key spelled with escapes in a member only the raw body keeps': p => spelled({ id: '@@KEY@@', ...passBody(p, 1) }, '@@KEY@@'),
  'a string shaped like a provider key in the model field': p => ({ ...passBody(p, 1), model: SHAPED }),
  'a string shaped like a provider key inside the review text': p => ({ ...passBody(p, 1), content: [{ type: 'text',
    text: JSON.stringify({ decision: 'pass', findings: [], reviewBinding: bindingOf(p), note: SHAPED }) }] }),
};
const unescapedJson = s => s.replace(/\\u([0-9a-fA-F]{4})/g, (m, hex) => String.fromCharCode(parseInt(hex, 16)));
const stringsIn = (v, out = []) => {
  if (typeof v === 'string') out.push(v);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); stringsIn(x, out); }
  return out;
};
function keyFreeDeep(records) {
  for (const [name, text] of Object.entries(records)) {
    const values = name.endsWith('.jsonl') ? text.trimEnd().split('\n').map(line => JSON.parse(line)) : [JSON.parse(text)];
    const bodies = values.flatMap(v => { try { return typeof v?.body === 'string' ? [JSON.parse(v.body)] : []; } catch { return []; } });
    for (const s of [text, ...stringsIn(values), ...stringsIn(bodies)])
      for (const form of [s, unescapedJson(s)]) assert.ok(!form.includes(KEY) && !KEYLIKE.test(form), 'a key is in ' + name);
  }
}
for (const [label, first] of Object.entries(KEY_SPOTS)) {
  test('a first reply with ' + label + ' holds as a credential: no record keeps any part of it and the second case is never sent', async t => {
    const q = await qualification(t, { reply: (p, n) => n === 1 ? first(p) : passBody(p, n) });
    const reserved = q.built.rows[0].reservedMicros;
    const answer = await q.runner.send(IDS[0]);
    assert.deepEqual([answer.hold, answer.stopsRun, answer.charge.state, answer.charge.unknownMicros], ['credential_in_reply', true, 'unknown', reserved], JSON.stringify(answer));
    assert.equal(refusal(await q.runner.send(IDS[1])), 'run_stopped');
    const records = await q.records();
    const response = JSON.parse(records[IDS[0] + '.response.json']), outcome = JSON.parse(records[IDS[0] + '.outcome.json']);
    assert.deepEqual([response.httpStatus, response.body, response.bodyRedacted, response.bodySha256, response.requestId, response.reportedModel, response.usage],
      [200, null, true, null, null, '[redacted: a saved credential]', null]);
    assert.deepEqual([outcome.result, outcome.hold.reason, outcome.review, outcome.refusal, outcome.admission],
      ['hold', 'credential_in_reply', null, null, { approved: OPUS, reported: '[redacted: a saved credential]', admitted: false, reason: 'credential' }]);
    const status = await (await q.open()).status();
    assert.deepEqual([status.problem, status.stopped, status.money.unknownMicros], [null, { caseId: IDS[0], reason: 'credential_in_reply' }, reserved]);
    assert.equal(q.sent.length, 1, 'the second case is never sent');
    keyFree(records);
    keyFreeDeep(records);
    keyFreeDeep({ 'status.json': JSON.stringify(status), 'answer.json': JSON.stringify(answer) });
  });
}

test('a request bound to exact bytes is sent as those bytes or not at all, and its exchange is recorded', async t => {
  const { requestJson } = await import('../src/adapters/http.js');
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => { sent.push(opts.body); return Response.json({ ok: 1 }, { headers: { 'request-id': 'req_bound_1' } }); });
  const body = { model: OPUS, max_tokens: 8 }, bytes = Buffer.from(JSON.stringify(body));
  await assert.rejects(requestJson(ENDPOINT, { body, expectBody: Buffer.from(JSON.stringify({ ...body, max_tokens: 9 })) }), e => e.kind === 'not_sent');
  await assert.rejects(requestJson(ENDPOINT, { body: undefined, expectBody: bytes }), e => e.kind === 'not_sent');
  assert.equal(sent.length, 0, 'nothing was sent');
  const capture = {};
  assert.deepEqual((await requestJson(ENDPOINT, { body, expectBody: bytes, capture })).json, { ok: 1 });
  assert.deepEqual([sent, capture], [[bytes.toString('utf8')], { status: 200, requestId: 'req_bound_1', text: '{"ok":1}' }]);
});

// A refused or malformed review on a clean reply consumes its slot, is measured, and the run goes on to the second case.
const REFUSALS = {
  'a review bound to another version': ['review_rejected', p => ({ ...passBody(p, 1), content: [{ type: 'text', text: JSON.stringify({ decision: 'pass', findings: [], reviewBinding: 'f'.repeat(64) }) }] })],
  'a reply that is not a review': ['review_rejected', p => ({ ...passBody(p, 1), content: [{ type: 'text', text: 'not a review' }] })],
  'a review cut off at the output limit': ['review_rejected', p => ({ ...passBody(p, 1), stop_reason: 'max_tokens' })],
  'the model\'s refusal': ['model_refusal', p => ({ ...passBody(p, 1), content: [], stop_reason: 'refusal' })],
};
for (const [label, [kind, first]] of Object.entries(REFUSALS)) {
  test(label + ' is measured and recorded as a refusal, and the run goes on to the second case', async t => {
    const q = await qualification(t, { reply: (p, n) => n === 1 ? first(p) : passBody(p, n) });
    const answer = await q.runner.send(IDS[0]);
    assert.deepEqual([answer.result, answer.stopsRun, answer.charge.state, answer.charge.measuredMicros], [kind, false, 'measured', measured(1)], JSON.stringify(answer));
    const outcome = JSON.parse(await readFile(path.join(q.folder, IDS[0] + '.outcome.json'), 'utf8'));
    assert.deepEqual([outcome.result, outcome.refusal.kind, outcome.review, outcome.hold], [kind, kind, null, null]);
    assert.equal((await q.runner.status()).next, IDS[1]);
    assert.equal((await q.runner.send(IDS[1])).result, 'review');
    assert.equal(q.sent.length, 2);
  });
}

// Every binding is checked before any send; a mismatch names its reason, writes no intent and sends nothing.
const TAMPERS = {
  'a changed wire byte': ['wire_sha256', async q => {
    const file = path.join(q.dir, 'frozen', IDS[0] + '.wire.json'), bytes = await readFile(file);
    bytes[bytes.length - 3] ^= 1;
    await writeFile(file, bytes);
  }],
  'a wrong freeze hash at launch': ['freeze_hash', async q => ({ freezeSha256: sha('another freeze') })],
  'a changed order': ['order', async q => writeFile(path.join(q.dir, 'order.json'), JSON.stringify([...IDS].reverse()) + '\n')],
  'a reservation that is not the engine\'s': ['reservation', async q => {
    const freeze = structuredClone(q.built.freeze);
    freeze.rows[1].reservedMicros -= 1;
    freeze.worstCaseCombinedReservedMicros -= 1;
    return { freezeSha256: (await writeFreeze(q.dir, freeze)).freezeSha256 };
  }],
  'a frozen body that names cache_control': ['cache_control', async q => {
    const file = path.join(q.dir, 'frozen', IDS[1] + '.wire.json'), body = JSON.parse(await readFile(file, 'utf8'));
    body.messages[0].cache_control = { type: 'ephemeral' };
    const bytes = Buffer.from(JSON.stringify(body));
    await writeFile(file, bytes);
    const freeze = structuredClone(q.built.freeze);
    freeze.rows[1].wireSha256 = sha(bytes);
    return { freezeSha256: (await writeFreeze(q.dir, freeze)).freezeSha256 };
  }],
  'a frozen body that is not the request its inputs rebuild': ['wire_rebuild', async q => {
    const file = path.join(q.dir, 'frozen', IDS[1] + '.wire.json'), body = JSON.parse(await readFile(file, 'utf8'));
    body.system += ' ';
    const bytes = Buffer.from(JSON.stringify(body));
    await writeFile(file, bytes);
    const freeze = structuredClone(q.built.freeze);
    freeze.rows[1].wireSha256 = sha(bytes);
    return { freezeSha256: (await writeFreeze(q.dir, freeze)).freezeSha256 };
  }],
  'frozen inputs that rebuild another request': ['request_digest', async q => {
    const file = path.join(q.dir, 'frozen', IDS[0] + '.inputs.json'), inputs = JSON.parse(await readFile(file, 'utf8'));
    inputs.request += ' ';
    await writeFile(file, JSON.stringify(inputs, null, 2) + '\n');
  }],
  // The token limits a reply's usage is reconciled with must be the request's own (Codex's review of 7701d60, correction 1).
  'an input bound that is not the request\'s': ['limits', async q => {
    const freeze = structuredClone(q.built.freeze);
    freeze.rows[1].limits.inputBound += 1;
    return { freezeSha256: (await writeFreeze(q.dir, freeze)).freezeSha256 };
  }],
  'an output limit that is not the request\'s': ['limits', async q => {
    const freeze = structuredClone(q.built.freeze);
    freeze.rows[0].limits.maxOutputTokens += 1;
    return { freezeSha256: (await writeFreeze(q.dir, freeze)).freezeSha256 };
  }],
  'a row without its token limits': ['limits', async q => {
    const freeze = structuredClone(q.built.freeze);
    delete freeze.rows[0].limits;
    return { freezeSha256: (await writeFreeze(q.dir, freeze)).freezeSha256 };
  }],
};
for (const [label, [reason, tamper]] of Object.entries(TAMPERS)) {
  test(label + ' is refused before any send', async t => {
    const q = await qualification(t);
    const reopen = await tamper(q);
    const runner = reopen ? await q.open(reopen) : q.runner;
    const status = await runner.status();
    assert.deepEqual([status.binding.ok, status.binding.reason, status.next], [false, reason, null], JSON.stringify(status.binding));
    assert.equal(refusal(await runner.send(IDS[0])), reason);
    assert.deepEqual([q.sent.length, existsSync(path.join(runner.folder, IDS[0] + '.dispatch.json'))], [0, false]);
  });
}

test('an over-cap freeze is refused before any send, whatever its own numbers say', async t => {
  const q = await qualification(t, { packet: { pad: ' ' + 'x'.repeat(12000) } });
  assert.ok(q.built.freeze.worstCaseCombinedReservedMicros > 500000, 'each request reserves more than half the cap');
  const status = await q.runner.status();
  assert.deepEqual([status.binding.ok, status.binding.reason], [false, 'over_cap']);
  assert.equal(refusal(await q.runner.send(IDS[0])), 'over_cap');
  assert.equal(q.sent.length, 0);
});

test('without a key held for exactly one qualifying connection nothing is sent and no intent is written', async t => {
  const q = await qualification(t, { key: false });
  assert.deepEqual((await q.runner.status()).connection, { qualifying: 1, keyHeld: false, ready: false });
  assert.equal(refusal(await q.runner.send(IDS[0])), 'no_key');
  await q.engine.addConnection(PERSON, { kind: 'anthropic', label: 'Second', model: OPUS, baseUrl: ANTHROPIC, key: KEY + '-2', capabilities: ['review'] });
  await q.engine.replaceKey(PERSON, q.conn.id, KEY);
  assert.equal(refusal(await q.runner.send(IDS[0])), 'connection_ambiguous');
  assert.deepEqual([q.sent.length, existsSync(path.join(q.folder, IDS[0] + '.dispatch.json'))], [0, false]);
});

test('a frozen request that carries a string shaped like a key is never sent, as the engine never sends such a prompt', async t => {
  const q = await qualification(t, { packet: { pad: ' ' + ['sk', 'proj', 'b'.repeat(24)].join('-') } });
  assert.equal(KEYLIKE.test((await readFile(path.join(q.dir, 'frozen', IDS[0] + '.wire.json'))).toString('utf8')), true, 'the frozen request carries the shape');
  assert.equal((await q.runner.status()).binding.ok, true);
  assert.equal(refusal(await q.runner.send(IDS[0])), 'key_in_request');
  assert.deepEqual([q.sent.length, existsSync(path.join(q.folder, IDS[0] + '.dispatch.json'))], [0, false]);
});

test('the local API: owner-only routes; one case per request; a repeated request reads the status and never sends again', async t => {
  const work = await mkdtemp(path.join(tmpdir(), 'sm-qualification-api-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const dir = path.join(work, 'packet'), dataDir = path.join(work, 'data');
  const built = await buildPacket(dir);
  const sent = [];
  const app = await createApp({ dataDir, projectWorkspace: true, store: new MemoryStore(), log: () => {}, workers: { anthropic },
    reviewerQualification: { dir, freezeSha256: built.freezeSha256 } });
  try {
    const { url, launchUrl } = await app.listen(0);
    const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
    const call = async (method, p, body, headers = {}) => {
      const r = await fetch(url + p.slice(1), { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, json: await r.json() };
    };
    assert.equal((await fetch(url + 'api/reviewer-qualification')).status, 401, 'no session, no status');
    assert.equal((await call('POST', '/api/reviewer-qualification/send', { caseId: IDS[0] })).status, 400, 'an idempotency key is required');
    assert.equal((await call('GET', '/api/reviewer-qualification', null, { 'sec-fetch-site': 'cross-site' })).status, 403);
    const add = await call('POST', '/api/connections', { kind: 'anthropic', label: 'Anthropic claude-opus-5-5 (cloud reviewer)', model: OPUS, baseUrl: ANTHROPIC,
      key: KEY, capabilities: ['review'], maxOutputTokens: 16000, timeoutMs: 60000 }, { 'idempotency-key': 'qualification-api-conn' });
    assert.equal(add.status, 200);
    // Calls to the app itself go out as usual; the provider is the stand-in.
    const local = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', async (u, opts) => {
      if (!String(u).startsWith('https://')) return local(u, opts);
      sent.push(opts.body);
      return Response.json(passBody(JSON.parse(opts.body), sent.length));
    });
    let status = await call('GET', '/api/reviewer-qualification');
    assert.deepEqual([status.status, status.json.next, status.json.connection.ready], [200, IDS[0], true]);
    assert.equal((await call('POST', '/api/reviewer-qualification/send', { caseId: IDS[0], extra: 1 }, { 'idempotency-key': 'qualification-api-0000' })).status, 400);
    const first = await call('POST', '/api/reviewer-qualification/send', { caseId: IDS[0] }, { 'idempotency-key': 'qualification-api-0001' });
    assert.deepEqual([first.status, first.json.sent, first.json.result, first.json.status.next], [200, IDS[0], 'review', IDS[1]]);
    const replay = await call('POST', '/api/reviewer-qualification/send', { caseId: IDS[0] }, { 'idempotency-key': 'qualification-api-0001' });
    assert.deepEqual([replay.status, replay.json.next, replay.json.cases[0].state], [200, IDS[1], 'settled'], 'a repeat reads the status');
    const again = await call('POST', '/api/reviewer-qualification/send', { caseId: IDS[0] }, { 'idempotency-key': 'qualification-api-0002' });
    assert.deepEqual([again.status, again.json.reason], [409, 'case_used']);
    assert.equal(sent.length, 1);
    status = await call('GET', '/api/reviewer-qualification');
    assert.deepEqual([status.json.money.measuredMicros, status.json.money.unknownMicros, status.json.records], [measured(1), 0, 'reviewer-qualification/' + built.freezeSha256.slice(0, 16)]);
    // The full records folder, which the owner checks before each send: the one-send guarantee holds for this folder alone.
    assert.equal(status.json.recordsPath, path.join(dataDir, 'reviewer-qualification', built.freezeSha256.slice(0, 16)));
    keyFree({ status: JSON.stringify(status.json), first: JSON.stringify(first.json) });
  } finally { await app.close(); }
});

// Codex's review of 7701d60, correction 1. The usage a reply reports must agree with its frozen request (the row's input bound
// and output limit) and with itself (thinking tokens are a portion of the billed output) before its review is accepted or the
// next case is sent. A contradiction holds the review and stops the run; the charge counted is at least the whole
// reservation and at least the reported usage at the trusted price ($4 input and $20 output per million tokens), and nothing
// more is sent, also after a reload. [problem, the first reply's usage given the row's limits, and where it is not its input
// and output at the trusted price, the liability its own counts report]
const atTrustedPrice = u => u.input_tokens * 4 + u.output_tokens * 20;
// The runner review of the corrections to 7701d60, problem 2: a usage step (usage.iterations, which the adapter admits with
// one entry) must be the reply's own message, with the top level's counts. The frozen request asks for no fallback, advisor,
// compaction, tool or cache. withStep(fields) is one such step, changed by fields (a field given as undefined is left out).
const TOP = { input_tokens: 2000, output_tokens: 300 };
const withStep = fields => ({ ...TOP, iterations: [{ type: 'message', ...TOP, ...fields }] });
const STEP = 'iteration_contradicts_usage';
const CONTRADICTIONS = {
  '8,001 output tokens against the limit of 8,000, with 1 input token': ['output_exceeds_limit', () => ({ input_tokens: 1, output_tokens: 8001 })],
  '301 thinking tokens within 300 billed output tokens': ['thinking_exceeds_output',
    () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: { thinking_tokens: 301 } })],
  'an input count one above the frozen input bound': ['input_exceeds_bound', limits => ({ input_tokens: limits.inputBound + 1, output_tokens: 400 })],
  'thinking tokens written as text': ['thinking_exceeds_output', () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: { thinking_tokens: '280' } })],
  'a negative thinking count': ['thinking_exceeds_output', () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: { thinking_tokens: -1 } })],
  'a fractional thinking count': ['thinking_exceeds_output', () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: { thinking_tokens: 2.5 } })],
  'a null thinking count': ['thinking_exceeds_output', () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: { thinking_tokens: null } })],
  'an output breakdown that is a list': ['output_details_malformed', () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: [{ thinking_tokens: 280 }] })],
  'an output breakdown that is text': ['output_details_malformed', () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: 'thinking 280' })],
  // The review of 0.8.8-beta.8: a member of the output breakdown other than its thinking count that is not a count, and an
  // unlisted block holding a count, a category no price here covers. Each was measured and the run went on.
  'an output breakdown member written as text': ['output_details_malformed',
    () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: { thinking_tokens: 280, unlisted_tokens: '5' } })],
  'an output breakdown member given as null': ['output_details_malformed',
    () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: { thinking_tokens: 280, unlisted_tokens: null } })],
  'an unlisted usage block with a count': ['unpriced_category', () => ({ input_tokens: 2000, output_tokens: 300, cache_creation_24h: { ephemeral_24h_input_tokens: 512 } })],
  // The output a reply reports includes its thinking tokens, so a larger thinking count is priced as output while the reply
  // is unreconciled (the runner review of the corrections to 7701d60, minor 3): 2,000 input and 50,000 output tokens, $1.008.
  '50,000 thinking tokens within 300 billed output tokens': ['thinking_exceeds_output',
    () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: { thinking_tokens: 50000 } }), 2000 * 4 + 50000 * 20],
  'a usage step with 9,000 output tokens beside 300': [STEP, () => withStep({ output_tokens: 9000 }), 2000 * 4 + 9000 * 20],
  'a usage step with 50,000 output tokens beside 300': [STEP, () => withStep({ output_tokens: 50000 }), 2000 * 4 + 50000 * 20],
  'a usage step with 30,000 input tokens beside 2,000': [STEP, () => withStep({ input_tokens: 30000 }), 30000 * 4 + 300 * 20],
  'a usage step without its counts': [STEP, () => withStep({ input_tokens: undefined, output_tokens: undefined })],
  'a fallback step from another model': [STEP, () => withStep({ type: 'fallback_message', model: 'claude-fable-5-2' })],
  'an advisor step from another model with 9,000 input and 8,000 output tokens': [STEP,
    () => withStep({ type: 'advisor_message', model: 'claude-fable-5-2', input_tokens: 9000, output_tokens: 8000 }), 9000 * 4 + 8000 * 20],
  'a compaction step': [STEP, () => withStep({ type: 'compaction' })],
  'a message step naming another model': [STEP, () => withStep({ model: 'claude-sonnet-5-5' })],
  'a usage step without a type': [STEP, () => withStep({ type: undefined })],
  'a usage step that is not an object': [STEP, () => ({ ...TOP, iterations: ['message'] })],
  'a usage step with 301 thinking tokens within its 300 output tokens': [STEP, () => withStep({ output_tokens_details: { thinking_tokens: 301 } }), 2000 * 4 + 301 * 20],
  'a usage step with a cache read': [STEP, () => withStep({ cache_read_input_tokens: 512 })],
  // The review of 0.8.8-beta.8: a step's cache counts, which the provider's step schema types as whole numbers, written as
  // text or given as null, and a block or list a step holds that holds a count. Each was measured and the run went on.
  'a usage step with a cache read written as text': [STEP, () => withStep({ cache_read_input_tokens: '512' })],
  'a usage step with a cache write count given as null': [STEP, () => withStep({ cache_creation_input_tokens: null })],
  'a usage step with an unlisted block holding a count': [STEP, () => withStep({ web_fetch_usage: { requests: 3 } })],
  'a usage step with a list holding a count': [STEP, () => withStep({ unlisted: [25] })],
  'a usage step with a cache write': [STEP, () => withStep({ cache_creation: { ephemeral_5m_input_tokens: 512 } })],
  'a usage step with a server tool request': [STEP, () => withStep({ server_tool_use: { web_search_requests: 1 } })],
  'a usage step with an unlisted count': [STEP, () => withStep({ unlisted_tokens: 25 })],
  'a usage step on the priority tier': [STEP, () => withStep({ service_tier: 'priority' })],
  'a usage step at fast speed': [STEP, () => withStep({ speed: 'fast' })],
  'a usage step with US inference': [STEP, () => withStep({ inference_geo: 'us' })],
  // Usage that contradicts itself is held before the overrun check, so it is never measured: a reply priced past its
  // reservation whose thinking, or whose usage step, reports more output holds unreconciled at that larger liability.
  '9,000 thinking tokens within 8,000 output tokens beside 25,000 input tokens': ['thinking_exceeds_output',
    () => ({ input_tokens: 25000, output_tokens: 8000, output_tokens_details: { thinking_tokens: 9000 } }), 25000 * 4 + 9000 * 20],
  'a usage step with 9,000 output tokens beside a top level of 25,000 input and 8,000 output tokens': [STEP,
    () => ({ input_tokens: 25000, output_tokens: 8000, iterations: [{ type: 'message', input_tokens: 25000, output_tokens: 9000 }] }), 25000 * 4 + 9000 * 20],
};
for (const [label, [problem, usageOf, liability]] of Object.entries(CONTRADICTIONS)) {
  test('a first reply reporting ' + label + ' is a held review that stops the run, counted at no less than its reservation or its priced usage', async t => {
    const q = await qualification(t, { reply: (p, n) => n === 1 ? { ...passBody(p, 1), usage: { service_tier: 'standard', ...usageOf(q.built.rows[0].limits) } } : passBody(p, n) });
    const reserved = q.built.rows[0].reservedMicros, reported = usageOf(q.built.rows[0].limits);
    const priced = liability ?? atTrustedPrice(reported), counted = Math.max(reserved, priced);
    const answer = await q.runner.send(IDS[0]);
    assert.deepEqual([answer.result, answer.hold, answer.stopsRun, answer.charge.state, answer.charge.measuredMicros, answer.charge.unknownMicros],
      ['hold', 'usage_unreconciled', true, 'unknown', 0, counted], JSON.stringify(answer));
    assert.ok(answer.charge.unknownMicros >= reserved && answer.charge.unknownMicros >= priced);
    const outcome = JSON.parse(await readFile(path.join(q.folder, IDS[0] + '.outcome.json'), 'utf8'));
    assert.deepEqual([outcome.result, outcome.hold.reason, outcome.hold.problem, outcome.review.verdict, outcome.stopsRun], ['hold', 'usage_unreconciled', problem, 'pass', true]);
    assert.equal(refusal(await q.runner.send(IDS[1])), 'run_stopped');
    const reopened = await q.open();
    const status = await reopened.status();
    assert.deepEqual([status.problem, status.stopped, status.next, status.cases[1].state, status.money.measuredMicros, status.money.unknownMicros],
      [null, { caseId: IDS[0], reason: 'usage_unreconciled' }, null, 'unused', 0, counted]);
    assert.equal(refusal(await reopened.send(IDS[1])), 'run_stopped');
    assert.equal(q.sent.length, 1, 'the second case is never sent');
  });
}

// The controls: usage that agrees with the request and with itself is measured, and the run goes on to the second case.
const AGREEING = {
  '280 thinking tokens within 300 billed output tokens': () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: { thinking_tokens: 280 } }),
  'thinking tokens equal to the billed output tokens': () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: { thinking_tokens: 300 } }),
  'an output breakdown with no thinking count': () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: {} }),
  'an output breakdown given as null': () => ({ input_tokens: 2000, output_tokens: 300, output_tokens_details: null }),
  'input at the frozen input bound and output at the limit': limits => ({ input_tokens: limits.inputBound, output_tokens: limits.maxOutputTokens }),
  'a usage step equal to the top level': () => withStep({}),
  'a usage step naming the approved model, with no cache or tool count, the standard tier and speed, global inference and its thinking within its output':
    () => ({ ...withStep({ model: OPUS, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
      server_tool_use: { web_search_requests: 0 }, service_tier: 'standard', speed: 'standard', inference_geo: 'global', output_tokens_details: { thinking_tokens: 280 } }),
    output_tokens_details: { thinking_tokens: 280 } }),
  'an empty list of usage steps': () => ({ ...TOP, iterations: [] }),
  // The controls of the review of 0.8.8-beta.8: zeros in an unlisted block, and in a block and a list a usage step holds, and
  // another count within the output breakdown.
  'an unlisted usage block holding zeros': () => ({ ...TOP, cache_creation_24h: { ephemeral_24h_input_tokens: 0 } }),
  'a usage step holding a block and a list of zeros': () => withStep({ web_fetch_usage: { requests: 0 }, unlisted: [0] }),
  'an output breakdown with another count beside 280 thinking tokens': () => ({ ...TOP, output_tokens_details: { thinking_tokens: 280, unlisted_tokens: 5 } }),
};
for (const [label, usageOf] of Object.entries(AGREEING)) {
  test('a first reply reporting ' + label + ' is measured and the run goes on to the second case', async t => {
    const q = await qualification(t, { reply: (p, n) => n === 1 ? { ...passBody(p, 1), usage: { service_tier: 'standard', ...usageOf(q.built.rows[0].limits) } } : passBody(p, n) });
    const answer = await q.runner.send(IDS[0]);
    const micros = atTrustedPrice(usageOf(q.built.rows[0].limits));
    assert.ok(micros <= q.built.rows[0].reservedMicros);
    assert.deepEqual([answer.result, answer.stopsRun, answer.charge.state, answer.charge.measuredMicros, answer.charge.unknownMicros], ['review', false, 'measured', micros, 0],
      JSON.stringify(answer));
    assert.equal((await q.runner.send(IDS[1])).result, 'review');
    assert.equal(q.sent.length, 2);
  });
}

// A reply held for another reason whose reported usage prices past the reservation counts that larger figure as unknown: a
// known liability is never counted below (the same correction). Every reported number that is not negative is priced: a
// fraction, a count reported alone, and a number past the safe integers (at the largest safe integer) included; text is no
// number, and a count written as text leaves only the other count, here below the reservation. A reply that carried a key
// keeps nothing from its text, and its counts are still priced (the runner review of the corrections to 7701d60, minors 4
// and 5). [hold reason, the first reply, the count, or null for the reservation alone]
const LARGE = { input_tokens: 25000, output_tokens: 8000, service_tier: 'standard' }; // $0.26 at the trusted price
const LARGE_HOLDS = {
  'US inference and $0.26 of usage': ['unpriced_billing_tier', p => ({ ...passBody(p, 1), usage: { ...LARGE, inference_geo: 'us' } }), 260000],
  'another model and $0.26 of usage': ['model_not_admitted', p => ({ ...passBody(p, 1), model: 'claude-fable-5-2', usage: LARGE }), 260000],
  'an unpriced usage category and $0.26 of usage': ['usage_unreconciled', p => ({ ...passBody(p, 1), usage: { ...LARGE, unlisted_tokens: 25 } }), 260000],
  'its input count written as text beside 8,000 output tokens': ['usage_unreconciled', p => ({ ...passBody(p, 1), usage: { ...LARGE, input_tokens: '25000' } }), null],
  'its output count written as text beside 25,000 input tokens': ['usage_unreconciled', p => ({ ...passBody(p, 1), usage: { ...LARGE, output_tokens: '8000' } }), null],
  'its input count a fraction beside 8,000 output tokens': ['usage_unreconciled', p => ({ ...passBody(p, 1), usage: { ...LARGE, input_tokens: 25000.5 } }), 100002 + 160000],
  'an input count of 60,000 reported alone': ['usage_unreconciled', p => ({ ...passBody(p, 1), usage: { service_tier: 'standard', input_tokens: 60000 } }), 240000],
  'an output count past the safe integers': ['usage_unreconciled', p => ({ ...passBody(p, 1), usage: { ...LARGE, output_tokens: 1e20 } }), Number.MAX_SAFE_INTEGER],
  'the saved key in the model field and $0.26 of usage': ['credential_in_reply', p => ({ ...passBody(p, 1), model: KEY, usage: LARGE }), 260000],
  'a string shaped like a key in a member only the raw body keeps, and a $0.26 overrun': ['credential_in_reply',
    p => ({ ...passBody(p, 1), note: SHAPED, usage: LARGE }), 260000],
};
for (const [label, [reason, first, priced]] of Object.entries(LARGE_HOLDS)) {
  test('a first reply with ' + label + ' stops the run and counts ' + (priced !== null ? 'its reported usage at the trusted price' : 'its reservation alone'), async t => {
    const q = await qualification(t, { reply: (p, n) => n === 1 ? first(p) : passBody(p, n) });
    const reserved = q.built.rows[0].reservedMicros, counted = priced ?? reserved;
    assert.ok(atTrustedPrice(LARGE) === 260000 && atTrustedPrice(LARGE) > reserved);
    const answer = await q.runner.send(IDS[0]);
    assert.deepEqual([answer.hold, answer.stopsRun, answer.charge.state, answer.charge.measuredMicros, answer.charge.unknownMicros], [reason, true, 'unknown', 0, counted],
      JSON.stringify(answer));
    const status = await (await q.open()).status();
    assert.deepEqual([status.stopped, status.money.unknownMicros, status.money.committedMicros], [{ caseId: IDS[0], reason }, counted, counted]);
    assert.equal(refusal(await (await q.open()).send(IDS[1])), 'run_stopped');
    assert.equal(q.sent.length, 1, 'the second case is never sent');
    keyFree(await q.records());
  });
}

// Codex's review of 7701d60, correction 2. A first reply priced at $0.26 (25,000 input and 8,000 output tokens at the
// trusted price) passes its reservation and settles as a measured overrun. A reload never lowers a settled charge: when the
// outcome record could not be written after the settlement was flushed, or was left incomplete, the $0.26 and the stop
// stand. An intent with no settlement keeps its whole reservation, or the $0.26 its reply record shows where that record was
// written (the runner review of the corrections to 7701d60, minor 6). The clean write is the control.
const OVERRUN = p => ({ ...passBody(p, 1), usage: usage({ input_tokens: 25000, output_tokens: 8000 }) });
const OVERRUN_MICROS = 260000;
// Opening a file goes wrong wherever plan(file, flags, n) says so, n counting the opens of that file with those flags, as on
// a full disk: 'fail' (the open fails with no space left), 'torn' (half the bytes are written, then no space is left) or
// 'unflushed' (the bytes are written and the flush fails).
async function faultOpen(t, plan) {
  const fsp = (await import('node:fs/promises')).default;
  const open = fsp.open, seen = new Map();
  const noSpace = () => Object.assign(Error('no space left on the simulated volume'), { code: 'ENOSPC' });
  return t.mock.method(fsp, 'open', async (file, flags, ...rest) => {
    const key = String(file) + '|' + flags, n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    const fault = plan(String(file), flags, n);
    if (fault === 'fail') throw noSpace();
    const handle = await open(file, flags, ...rest);
    if (fault === 'torn') return { writeFile: async data => { const bytes = Buffer.from(data); await handle.writeFile(bytes.subarray(0, bytes.length >> 1)); throw noSpace(); },
      sync: () => handle.sync(), close: () => handle.close() };
    if (fault === 'unflushed') return { writeFile: data => handle.writeFile(data), close: () => handle.close(),
      sync: async () => { throw Object.assign(Error('the simulated volume could not flush'), { code: 'EIO' }); } };
    return handle;
  });
}
const outcomeWrite = (file, flags) => file.endsWith(IDS[0] + '.outcome.json') && flags === 'wx';
const ledgerAppend = (file, flags) => file.endsWith('ledger.jsonl') && flags === 'a';
const ledgerOf = async q => (await readFile(path.join(q.folder, 'ledger.jsonl'), 'utf8')).trimEnd().split('\n').map(l => JSON.parse(l));

test('the control: a $0.26 overrun whose records were all written keeps $0.26 and its stop after a reload', async t => {
  const q = await qualification(t, { reply: (p, n) => n === 1 ? OVERRUN(p) : passBody(p, n) });
  const answer = await q.runner.send(IDS[0]);
  assert.deepEqual([answer.hold, answer.stopsRun, answer.charge.state, answer.charge.measuredMicros, answer.charge.unknownMicros], ['overrun', true, 'measured', OVERRUN_MICROS, 0]);
  assert.ok(OVERRUN_MICROS > q.built.rows[0].reservedMicros);
  const reopened = await q.open();
  const status = await reopened.status();
  assert.deepEqual([status.problem, status.stopped, status.money.measuredMicros, status.money.unknownMicros, status.money.committedMicros],
    [null, { caseId: IDS[0], reason: 'overrun' }, OVERRUN_MICROS, 0, OVERRUN_MICROS]);
  assert.equal(refusal(await reopened.send(IDS[1])), 'run_stopped');
  assert.deepEqual((await ledgerOf(q)).map(e => e.event), ['intent', 'settled']);
  assert.equal(q.sent.length, 1);
});

// [the fault plan, whether the settlement reached the ledger, and what is counted before and after a reload: 'measured' (the
// settled $0.26), 'reply' (the $0.26 the reply record shows, as unknown) or 'reserve' (the whole reservation, as unknown)]
const WRITE_FAILURES = {
  'the outcome record cannot be written after the settlement is flushed': [(file, flags) => outcomeWrite(file, flags) ? 'fail' : null, true, 'measured'],
  'the reply record cannot be written, before any settlement': [(file, flags) => file.endsWith(IDS[0] + '.response.json') && flags === 'wx' ? 'fail' : null, false, 'reserve'],
  'the settlement cannot be appended after the reply record is written': [(file, flags, n) => ledgerAppend(file, flags) && n === 2 ? 'fail' : null, false, 'reply'],
  'the settlement is written but cannot be flushed after the reply record is written': [(file, flags, n) => ledgerAppend(file, flags) && n === 2 ? 'unflushed' : null, true, 'measured'],
};
const KEPT = { measured: 'the settled $0.26', reply: 'the $0.26 its reply record shows', reserve: 'its whole reservation' };
for (const [label, [plan, settled, kept]] of Object.entries(WRITE_FAILURES)) {
  test('a $0.26 overrun where ' + label + ' keeps ' + KEPT[kept] + ' and the stop after a reload', async t => {
    const q = await qualification(t, { reply: (p, n) => n === 1 ? OVERRUN(p) : passBody(p, n) });
    const reserved = q.built.rows[0].reservedMicros, total = kept === 'reserve' ? reserved : OVERRUN_MICROS;
    const failing = await faultOpen(t, plan);
    assert.equal(refusal(await q.runner.send(IDS[0])), 'record_failed');
    failing.mock.restore();
    let status = await q.runner.status();
    assert.deepEqual([status.problem?.reason, status.money.committedMicros], ['record_failed', total], 'before the reload');
    const reopened = await q.open();
    status = await reopened.status();
    const charge = kept === 'measured' ? { state: 'measured', reservedMicros: reserved, measuredMicros: OVERRUN_MICROS, unknownMicros: 0 }
      : { state: 'unknown', reservedMicros: reserved, measuredMicros: 0, unknownMicros: total };
    assert.deepEqual([status.problem, status.stopped, status.next, status.cases[0].state, status.cases[0].charge, status.money.committedMicros],
      [null, { caseId: IDS[0], reason: 'uncertain' }, null, 'uncertain', charge, total]);
    assert.equal(refusal(await reopened.send(IDS[1])), 'run_stopped');
    // The reload's uncertain settlement carries the settled charge, or where nothing was settled the reply record's $0.26 or
    // the reservation, and its outcome says the same.
    const entries = await ledgerOf(q);
    assert.deepEqual(entries.map(e => [e.event, e.chargeState ?? null, e.measuredMicros ?? null, e.unknownMicros ?? null]),
      [['intent', null, null, null], ...(settled ? [['settled', 'measured', OVERRUN_MICROS, 0]] : []), ['uncertain', charge.state, charge.measuredMicros, charge.unknownMicros]]);
    const responseFile = path.join(q.folder, IDS[0] + '.response.json');
    assert.equal(entries.at(-1).responseSha256, existsSync(responseFile) ? sha(await readFile(responseFile)) : null, 'the reply record, if any, is bound');
    const outcome = JSON.parse(await readFile(path.join(q.folder, IDS[0] + '.outcome.json'), 'utf8'));
    assert.deepEqual([outcome.result, outcome.stopsRun, outcome.charge], ['uncertain', true, charge]);
    // A second reload reads the same state and writes nothing new.
    const ledger = await readFile(path.join(q.folder, 'ledger.jsonl'), 'utf8');
    status = await (await q.open()).status();
    assert.deepEqual([status.stopped, status.money.committedMicros, await readFile(path.join(q.folder, 'ledger.jsonl'), 'utf8')],
      [{ caseId: IDS[0], reason: 'uncertain' }, total, ledger]);
    assert.equal(q.sent.length, 1, 'the second case is never sent');
  });
}

// The runner review of the corrections to 7701d60, problem 1: a ledger that ends inside a line (an append cut short, as on a
// full disk) refuses every further send, and every complete line before that line is still read, so the settled $0.26 stays
// counted; where the cut line is the settlement itself, the $0.26 the reply record shows is counted.
// [how the line is cut, and whether the $0.26 counted after a reload is the settled (measured) one]
const TORN = {
  'the first reload\'s uncertain line, after the outcome record could not be written': [async (t, q) => {
    let faults = await faultOpen(t, (file, flags) => outcomeWrite(file, flags) ? 'fail' : null);
    assert.equal(refusal(await q.runner.send(IDS[0])), 'record_failed');
    faults.mock.restore();
    // The first reload, on the same full volume: its uncertain line is cut in half, and the reload fails.
    faults = await faultOpen(t, (file, flags) => ledgerAppend(file, flags) ? 'torn' : null);
    await assert.rejects(q.open(), e => e.code === 'ENOSPC');
    faults.mock.restore();
  }, true],
  'a line after the settlement, left half written': [async (t, q) => {
    assert.equal((await q.runner.send(IDS[0])).hold, 'overrun');
    const file = path.join(q.folder, 'ledger.jsonl'), text = await readFile(file, 'utf8'), last = text.trimEnd().split('\n').at(-1);
    await writeFile(file, text + last.slice(0, last.length >> 1));
  }, true],
  'the settlement line itself, after the reply record was written': [async (t, q) => {
    const faults = await faultOpen(t, (file, flags, n) => ledgerAppend(file, flags) && n === 2 ? 'torn' : null);
    assert.equal(refusal(await q.runner.send(IDS[0])), 'record_failed');
    faults.mock.restore();
  }, false],
};
for (const [label, [cut, settled]] of Object.entries(TORN)) {
  test('a $0.26 overrun whose ledger ends inside ' + label + ' keeps $0.26 after every reload and refuses every further send', async t => {
    const q = await qualification(t, { reply: (p, n) => n === 1 ? OVERRUN(p) : passBody(p, n) });
    await cut(t, q);
    const ledger = await readFile(path.join(q.folder, 'ledger.jsonl'), 'utf8');
    assert.ok(ledger.length && !ledger.endsWith('\n'), 'the ledger ends inside a line');
    for (const reload of [1, 2]) {
      const reopened = await q.open();
      const status = await reopened.status();
      assert.deepEqual([status.problem?.reason, status.stopped, status.next, status.money.measuredMicros, status.money.unknownMicros, status.money.committedMicros],
        ['records', { caseId: null, reason: 'records' }, null, settled ? OVERRUN_MICROS : 0, settled ? 0 : OVERRUN_MICROS, OVERRUN_MICROS], 'reload ' + reload);
      assert.equal(refusal(await reopened.send(IDS[1])), 'records');
      assert.equal(await readFile(path.join(q.folder, 'ledger.jsonl'), 'utf8'), ledger, 'a reload writes nothing');
    }
    assert.equal(q.sent.length, 1, 'the second case is never sent');
  });
}

// A provider failure is a transport failure: no reply was read and its failure body is never used, so it keeps its whole
// reservation when it settles, and a reload that finds its settlement without an outcome counts the same, whatever usage
// the failure body names.
test('a provider failure whose body names $0.26 of usage keeps its reservation when it settles and after a reload that finds no outcome', async t => {
  const q = await qualification(t, { reply: (p, n) => n === 1 ? new Response(JSON.stringify({ type: 'error', usage: LARGE }), { status: 500 }) : passBody(p, n) });
  const reserved = q.built.rows[0].reservedMicros;
  const failing = await faultOpen(t, (file, flags) => outcomeWrite(file, flags) ? 'fail' : null);
  assert.equal(refusal(await q.runner.send(IDS[0])), 'record_failed');
  failing.mock.restore();
  assert.equal((await q.runner.status()).money.committedMicros, reserved, 'before the reload');
  const status = await (await q.open()).status();
  assert.deepEqual([status.problem, status.stopped, status.cases[0].charge, status.money.committedMicros],
    [null, { caseId: IDS[0], reason: 'uncertain' }, { state: 'unknown', reservedMicros: reserved, measuredMicros: 0, unknownMicros: reserved }, reserved]);
  assert.deepEqual((await ledgerOf(q)).map(e => [e.event, e.result ?? null, e.unknownMicros ?? null]),
    [['intent', null, null], ['settled', 'transport_failure', reserved], ['uncertain', 'uncertain', reserved]]);
  assert.equal(q.sent.length, 1, 'the second case is never sent');
});

// The runner review of the corrections to 7701d60, minor 5: a measured charge past the safe integers is kept at the largest
// one, so its settlement stays a count that a reload reads, and the stop and the charge stand.
test('an overrun priced past the safe integers keeps the largest safe charge and its stop after a reload', async t => {
  const q = await qualification(t, { reply: (p, n) => n === 1 ? { ...passBody(p, 1), usage: usage({ input_tokens: 1, output_tokens: 900_000_000_000_000 }) } : passBody(p, n) });
  const answer = await q.runner.send(IDS[0]);
  assert.deepEqual([answer.hold, answer.charge.state, answer.charge.measuredMicros, answer.charge.unknownMicros], ['overrun', 'measured', Number.MAX_SAFE_INTEGER, 0]);
  const reopened = await q.open();
  const status = await reopened.status();
  assert.deepEqual([status.problem, status.stopped, status.money.measuredMicros, status.money.unknownMicros],
    [null, { caseId: IDS[0], reason: 'overrun' }, Number.MAX_SAFE_INTEGER, 0]);
  assert.equal(refusal(await reopened.send(IDS[1])), 'run_stopped');
  assert.equal(q.sent.length, 1, 'the second case is never sent');
});

for (const [label, cut] of Object.entries({ 'cut short': text => text.slice(0, Math.floor(text.length / 2)), 'left empty': () => '' })) {
  test('a $0.26 overrun whose outcome record was ' + label + ' keeps the ledger\'s $0.26 after a reload and refuses every further send', async t => {
    const q = await qualification(t, { reply: (p, n) => n === 1 ? OVERRUN(p) : passBody(p, n) });
    await q.runner.send(IDS[0]);
    const file = path.join(q.folder, IDS[0] + '.outcome.json');
    await writeFile(file, cut(await readFile(file, 'utf8')));
    const reopened = await q.open();
    const status = await reopened.status();
    assert.deepEqual([status.problem?.reason, status.money.measuredMicros, status.money.committedMicros], ['records', OVERRUN_MICROS, OVERRUN_MICROS]);
    assert.equal(refusal(await reopened.send(IDS[1])), 'records');
    assert.equal(q.sent.length, 1);
  });
}
