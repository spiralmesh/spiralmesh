// Route (ii) for SPIRALMESH Beta 1, candidate 4, stages 2 and 3, critique G7 (THE_BRIDGE's rule for item 4: in Beta 1,
// SPIRALMESH starts no Codex process). The older shared-project hand-off (src/shared-project.js) opens in the project
// workspace that Beta 1 runs in, and its launcher once defaulted to the one that starts Codex. In Beta 1 the server now gives
// it a launcher that refuses (BETA1_STARTS_NO_CODEX) before any Codex check or start, and it refuses up front to approve a
// new automatic hand-off, recording nothing (Tally's ruling 3); outside Beta 1 it keeps the launcher it is given. Every
// workspace here is given a stand-in launcher that only records a call, so no Codex program could start even if that rule
// broke. The project connection is a fake, as in test/brain-work-continue.test.js, and the Claude Code and Codex seats of
// the shared project are this test speaking their calls. Invented content only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const DRAFT = '# Qualification checklist (invented)\n- [x] Open SPIRALMESH\n- [ ] Approve one plan\n';

function cleanup(t) {
  const jobs = [];
  t.after(async () => { for (const job of jobs.reverse()) await job(); });
  return job => jobs.push(job);
}
function temp(later) {
  const dir = mkdtempSync(path.join(path.resolve(tmpdir()), 'codex-app-g7-'));
  later(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function until(check, reason, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

// The owner's current project, as the private project connection would answer for it (invented).
function currentProject(dataDir) {
  const taskId = 'T-3456abcd', workspace = 'w'.repeat(32), bindings = { project: 1 };
  const artifacts = [{ id: 'q', path: 'checklist.md', sha256: sha('Baseline checklist.\n') }];
  const state = { revision: sha('revision 7'), writer: 'seat-claude' };
  const config = { taskId, viewAs: 'codex', tokens: { codex: 'C:\\unused-codex', claude: 'C:\\unused-claude' } };
  mkdirSync(path.join(dataDir, 'projects', taskId), { recursive: true });
  writeFileSync(path.join(dataDir, 'projects', taskId, 'checklist.md'), 'Baseline checklist.\n');
  const save = () => writeFileSync(path.join(dataDir, 'shared-project.json'), JSON.stringify(config));
  save();
  const binding = () => sha(JSON.stringify([workspace, taskId, state.revision, bindings, artifacts]));
  const read = async (_, client) => ({ ok: true, source: { workspace, seat: 'seat-' + client, bindings }, limits: { stop: 'unverified' },
    project: { task_id: taskId, title: 'Qualify SPIRALMESH (invented)', goal: 'Qualify the product.', revision: state.revision, status: 'active',
      decisions: [{ id: 2, text: 'Qualify on this PC.' }] }, packet_sha256: sha(state.revision + client), work: { writer: state.writer, artifacts } });
  return { state, config, save, binding, read };
}

// A launcher that only records each call and each start. It never runs a program. With waiting, its preflight answers that
// the Codex sign-in is missing, so an automatic hand-off stays queued and is tried again later.
function standIn({ waiting = false } = {}) {
  const calls = [], starts = [];
  return { calls, starts, async prepare(options) {
    calls.push(options);
    if (waiting) throw Object.assign(Error('stand-in'), { code: 'CODEX_CHATGPT_SIGN_IN_REQUIRED' });
    return { async start(run) { await run.beforeSpawn?.(); starts.push(run.assignmentId); return {}; } };
  } };
}

async function boot(later, dataDir, extra) {
  const app = await createApp({ demo: true, log: () => {}, dataDir, projectWorkspace: true, openClaudeWindow: async () => {}, workWaitMs: 150, ...extra });
  // Closed once: by a test that opens the same folder again, else at the end.
  let closing = null;
  const close = () => (closing ??= app.close());
  later(close);
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body) => {
    const headers = { cookie: sid, origin: base };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = `codex-app-g7-${++n}-${Date.now()}`; }
    const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    return { status: r.status, json: await r.json() };
  };
  // A seat of the shared project, with its own local ticket, as its project tools call.
  const seat = (client, session) => async (action, body = {}) => {
    const ticket = JSON.parse(readFileSync(path.join(dataDir, 'shared-project', client + '.json'), 'utf8'));
    const r = await fetch(ticket.origin + '/api/connector/shared-project/' + action, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-project-session': session } });
    return { status: r.status, json: await r.json() };
  };
  return { call, seat, close };
}

// Claude Code saves a draft in the shared project, and the owner assigns it to Codex: the older hand-off is ready to start.
async function assignToCodex(b, cp) {
  const claude = b.seat('claude', 'c'.repeat(32));
  assert.equal((await claude('open')).status, 200);
  assert.equal((await claude('propose', { path: 'checklist.md', text: DRAFT })).status, 200);
  cp.state.writer = 'seat-codex';
  cp.config.continuation = { from: 'claude', to: 'codex', toSeat: 'seat-codex', revision: cp.state.revision, binding: cp.binding(),
    path: 'checklist.md', sourceSha256: sha(DRAFT), assignment: 'Finish the checklist.', checks: [{ id: 'pc', kind: 'contains', arg: 'PC' }] };
  cp.save();
  const { launch } = (await b.call('GET', '/api/shared-project')).json;
  assert.equal(launch.state, 'ready', JSON.stringify(launch));
  return { launch, start: { assignmentId: launch.assignmentId, revision: launch.revision, path: launch.path, sourceSha256: launch.sourceSha256,
    payer: 'chatgpt-plan' } };
}

// Codex's seat saves a result through the project connection (this test speaks for that seat; no Codex runs), and the owner
// accepts it. The next step would be a new assignment.
async function codexFinishes(b, launch) {
  const codex = b.seat('codex', 'd'.repeat(32));
  assert.equal((await codex('open')).status, 200);
  const result = 'Checked on this PC (invented).';
  assert.equal((await codex('propose', { path: 'checklist.md', text: result })).status, 200);
  const accepted = await b.call('POST', '/api/shared-project/accept', { assignmentId: launch.assignmentId, path: 'checklist.md',
    revision: launch.revision, sha256: sha(result) });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
}

// The owner's approval of one automatic hand-off of a revised task, on the assignment Codex finished.
const approval = launch => ({ previousAssignmentId: launch.assignmentId, revision: launch.revision, path: 'checklist.md',
  sourceSha256: launch.sourceSha256, to: 'codex', payer: 'chatgpt-plan', assignment: 'Finish the checklist once more.',
  checks: [{ id: 'done', kind: 'contains', arg: 'finished now' }] });

test('Route (ii) G7: in Beta 1 the older shared-project hand-off starts no Codex: its Start is refused with BETA1_STARTS_NO_CODEX, approving an automatic hand-off is refused up front with the same code and records nothing, and the launcher it was given is never called', async t => {
  const later = cleanup(t);
  const dataDir = temp(later);
  const cp = currentProject(dataDir);
  const launcher = standIn();
  const b = await boot(later, dataDir, { beta1: true, readProjectContext: cp.read, prepareCodexHandoff: launcher.prepare });
  const { launch, start } = await assignToCodex(b, cp);

  // The owner's Start: refused with its own code, and nothing is recorded as started.
  const refused = await b.call('POST', '/api/shared-project/start-handoff', start);
  assert.deepEqual([refused.status, refused.json], [409, { error: 'BETA1_STARTS_NO_CODEX' }]);
  assert.equal((await b.call('GET', '/api/shared-project')).json.launch.state, 'ready');
  assert.deepEqual(launcher.calls, [], 'no launcher was asked to start Codex');

  // Ruling 3: approving one automatic hand-off is refused up front with the same code, and nothing is recorded: no owner
  // assignment and no approval. Codex has finished and the owner accepted the result first, so outside Beta 1 the same
  // approval would be recorded.
  await codexFinishes(b, launch);
  const before = (await b.call('GET', '/api/shared-project')).json;
  const approved = await b.call('POST', '/api/shared-project/approve-automatic', approval(launch));
  assert.deepEqual([approved.status, approved.json], [409, { error: 'BETA1_STARTS_NO_CODEX' }]);
  await sleep(300);
  const after = (await b.call('GET', '/api/shared-project')).json;
  assert.equal(after.automatic ?? null, null, 'no automatic approval is recorded');
  assert.deepEqual(after, before, 'nothing is recorded');
  assert.deepEqual([launcher.calls, launcher.starts], [[], []], 'no launcher was asked to start Codex');
});

test('Route (ii) G7: an automatic hand-off approved outside Beta 1 and still waiting ends blocked with BETA1_STARTS_NO_CODEX once the same folder opens as Beta 1, and the launcher it was given is never called', async t => {
  const later = cleanup(t);
  const dataDir = temp(later);
  const cp = currentProject(dataDir);
  // Outside Beta 1 the owner approves one automatic hand-off, and it waits: the stand-in says the Codex sign-in is missing.
  const waiting = standIn({ waiting: true });
  const outside = await boot(later, dataDir, { readProjectContext: cp.read, prepareCodexHandoff: waiting.prepare });
  const { launch } = await assignToCodex(outside, cp);
  await codexFinishes(outside, launch);
  const approved = await outside.call('POST', '/api/shared-project/approve-automatic', approval(launch));
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  await until(async () => (await outside.call('GET', '/api/shared-project')).json.automatic?.reason === 'CODEX_CHATGPT_SIGN_IN_REQUIRED',
    'The automatic hand-off did not wait for the sign-in.');
  assert.equal((await outside.call('GET', '/api/shared-project')).json.automatic.state, 'queued');
  assert.ok(waiting.calls.length >= 1, 'the stand-in preflight was asked');
  assert.deepEqual(waiting.starts, []);
  await outside.close();

  // The same folder opens as Beta 1: the waiting hand-off ends blocked with BETA1_STARTS_NO_CODEX, and the launcher this
  // workspace was given is never asked.
  const launcher = standIn();
  const b = await boot(later, dataDir, { beta1: true, readProjectContext: cp.read, prepareCodexHandoff: launcher.prepare });
  await until(async () => (await b.call('GET', '/api/shared-project')).json.automatic?.state === 'blocked', 'The automatic hand-off did not end.');
  const { automatic } = (await b.call('GET', '/api/shared-project')).json;
  assert.deepEqual([automatic.assignmentId, automatic.state, automatic.reason], [approved.json.assignmentId, 'blocked', 'BETA1_STARTS_NO_CODEX']);
  assert.deepEqual([launcher.calls, launcher.starts], [[], []], 'no launcher was asked to start Codex');
});

test('Route (ii) G7 control: outside Beta 1 the older shared-project hand-off still calls the launcher it is given', async t => {
  const later = cleanup(t);
  const dataDir = temp(later);
  const cp = currentProject(dataDir);
  const launcher = standIn();
  const b = await boot(later, dataDir, { readProjectContext: cp.read, prepareCodexHandoff: launcher.prepare });
  const { launch, start } = await assignToCodex(b, cp);
  const started = await b.call('POST', '/api/shared-project/start-handoff', start);
  assert.equal(started.status, 200, JSON.stringify(started.json));
  assert.equal(started.json.state, 'dispatched');
  assert.deepEqual([launcher.calls.length, launcher.starts], [1, [launch.assignmentId]]);
});
