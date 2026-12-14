// Beta 1, Slice 2, round 2. Codex's check of the first build (Relay RMSG-7f29406a): a plan can continue the owner's
// current project, so its decisions and its selected saved file reach the AIs in their exact words and bytes, bound
// when the owner starts the plan and checked again before approval and before every hand-off. And the cases from the
// read-only review of the first build: a restart holds a task that was about to start, two Claude windows never run
// one task, a goal change stops Codex and tells Claude, Ring Claude again, one check failing two tasks, starting a
// plan approved by the Slice 1 build after the goal changed, and inputs left out of a delivery marked as such. No real
// AI runs: a recorder stands in for the Codex launcher, this file plays the Claude windows, and a fake stands in for
// the project connection (the real reader is src/shared-project.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { openBrain, sameSource } from '../src/brain.js';
import { continuedAssignment } from '../src/shared-project-result.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const DECISION = 'Qualify on the owner\u2019s current Windows PC. A separate laptop is optional.';
const CHECKLIST = '# Qualification checklist\n- [x] Open SPIRALMESH from the desktop\n- [ ] Approve one plan\n- [ ] Restart and compare the receipt\n';

async function until(check, reason, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

function fakeCodex() {
  const runs = [];
  let refusal = null, hold = null;
  return {
    runs,
    refuse(code) { refusal = code; },
    allow() { refusal = null; },
    holdNext() { let release; hold = new Promise(resolve => { release = resolve; }); return release; },
    async prepare({ dataDir }) {
      if (hold) { const wait = hold; hold = null; await wait; }
      if (refusal) throw Object.assign(new Error(refusal), { code: refusal });
      return { async start(options) {
        await options.beforeSpawn?.();
        let finish;
        const completion = new Promise(resolve => { finish = resolve; });
        options.signal?.addEventListener('abort', () => finish({ state: 'stopped' }), { once: true });
        runs.push({ ...options, dataDir, finish, aborted: () => options.signal.aborted });
        return { completion };
      } };
    },
  };
}

// The owner's current project, as the private project connection would answer for it.
function currentProject(dataDir) {
  const taskId = 'T-3456abcd', workspace = 'w'.repeat(32), bindings = { project: 1 };
  const artifacts = [{ id: 'q', path: 'qualification-checklist.md', sha256: sha('Baseline checklist.\n') }];
  const state = { revision: sha('revision 7'), writer: 'seat-claude', up: true, status: 'active', stop: 'unverified',
    decisions: [{ id: 2, text: DECISION, check: 'Open SPIRALMESH on this PC.' }] };
  const config = { taskId, viewAs: 'codex', tokens: { codex: 'C:\\unused-codex', claude: 'C:\\unused-claude' } };
  const root = path.join(dataDir, 'projects', taskId);
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'qualification-checklist.md'), 'Baseline checklist.\n');
  const save = () => writeFileSync(path.join(dataDir, 'shared-project.json'), JSON.stringify(config));
  save();
  const binding = () => sha(JSON.stringify([workspace, taskId, state.revision, bindings, artifacts]));
  const read = async (_, client) => {
    if (!state.up) throw Object.assign(new Error('invalid_token'), { code: 'PROJECT_CONNECTION_UNAVAILABLE' });
    return { ok: true, source: { workspace, seat: 'seat-' + client, bindings }, limits: { stop: state.stop },
      project: { task_id: taskId, title: 'Qualify SPIRALMESH on this PC', goal: 'Qualify the product.', revision: state.revision, status: state.status,
        decisions: state.decisions }, packet_sha256: sha(state.revision + client), work: { writer: state.writer, artifacts } };
  };
  return { taskId, state, config, save, binding, read };
}

async function boot(dataDir, codex, extra = {}) {
  // S10: started with the developer option, so that the stand-in windows of this file, which ask to be rung, are rung.
  const app = await createApp({ demo: true, log: () => {}, beta1: true, claudeRing: true, dataDir, prepareCodexWork: options => codex.prepare(options),
    openClaudeWindow: async () => {}, workWaitMs: 150, ...extra });
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body) => {
    const headers = { cookie: sid, origin: base };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = `continue-key-${++n}-${Date.now()}`; }
    const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json };
  };
  const seat = (client, session = randomBytes(16).toString('hex'), folder = 'brain-work') => {
    const post = async (action, body = {}, headers = {}, prefix = '/api/connector/brain-work/') => {
      const ticket = JSON.parse(readFileSync(path.join(dataDir, folder, client + '.json'), 'utf8'));
      const sessionHeader = folder === 'brain-work' ? 'x-spiralmesh-work-session' : 'x-spiralmesh-project-session';
      const r = await fetch(ticket.origin + prefix + action, { method: 'POST', body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ticket.token, [sessionHeader]: session,
          // Beta 1.1 (R4): this stand-in window asks to be rung, as the bridge's ring mode does on each wait.
          ...(action === 'wait' ? { 'x-spiralmesh-work-ring': '1' } : {}), ...headers } });
      return { status: r.status, json: await r.json() };
    };
    return { post, session };
  };
  return { app, call, seat };
}

function fixture(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-work-r2-'));
  const state = { current: null };
  t.after(async () => { await state.current?.app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  return {
    dataDir,
    async start(codex, extra) { state.current = await boot(dataDir, codex, extra); return state.current; },
    async restart(codex, extra) { await state.current.app.close(); state.current = null; return this.start(codex, extra); },
  };
}

async function approveNew(b, ask) {
  const created = await b.call('POST', '/api/brain/projects', { ask });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const { plan } = created.json;
  const approved = await b.call('POST', `/api/brain/projects/${created.json.project.id}/approve`, { revision: plan.revision, sha256: plan.sha256 });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  return { id: created.json.project.id, plan, approved: approved.json };
}

const codexHeaders = run => ({ 'x-spiralmesh-work-dispatch': run.assignmentId, 'x-spiralmesh-work-token': run.sessionToken });
const passAll = opened => opened.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true }));

async function ringOf(claude) {
  let ring = null;
  await until(async () => { ring = (await claude.post('wait')).json.ring; return ring; }, 'Claude was not rung.');
  return ring;
}
async function claudeDoes(claude, text, check, verdicts) {
  const ring = await ringOf(claude);
  const opened = (await claude.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json;
  check?.(opened);
  const saved = await claude.post('save', { delivery: opened.delivery, text, ...(opened.save.verdicts ? { verdicts: verdicts?.(opened) ?? passAll(opened) } : {}) },
    { 'x-spiralmesh-work-dispatch': opened.dispatch });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  return { ring, opened, saved: saved.json };
}
async function codexDoes(b, codex, index, text, verdicts, check) {
  await until(() => codex.runs.length > index, 'Codex was not started.');
  const run = codex.runs[index];
  const seat = b.seat('codex');
  const opened = (await seat.post('open', {}, codexHeaders(run))).json;
  assert.ok(opened.delivery, JSON.stringify(opened));
  check?.(opened);
  const saved = await seat.post('save', { delivery: opened.delivery, text, ...(opened.save.verdicts ? { verdicts: verdicts?.(opened) ?? passAll(opened) } : {}) },
    codexHeaders(run));
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  run.finish({ state: 'exited' });
  return { run, opened, saved: saved.json };
}
const view = async (b, id) => (await b.call('GET', `/api/brain/projects/${id}`)).json;

test('continue the current project: its decision and Claude\'s saved file reach Claude and then Codex in exact words and bytes; it is checked before approval and before every hand-off', async t => {
  const f = fixture(t);
  const cp = currentProject(f.dataDir);
  const codex = fakeCodex();
  const b = await f.start(codex, { projectWorkspace: true, readProjectContext: cp.read });

  // Claude saved the checklist in the current project, and its owner selected it for the next AI.
  const project = b.seat('claude', 'c'.repeat(32), 'shared-project');
  assert.equal((await project.post('open', {}, {}, '/api/connector/shared-project/')).status, 200);
  assert.equal((await project.post('propose', { path: 'qualification-checklist.md', text: CHECKLIST }, {}, '/api/connector/shared-project/')).status, 200);
  cp.state.writer = 'seat-codex';
  cp.config.continuation = { from: 'claude', to: 'codex', toSeat: 'seat-codex', revision: cp.state.revision, binding: cp.binding(),
    path: 'qualification-checklist.md', sourceSha256: sha(CHECKLIST), assignment: 'Finish the checklist under the current decision.',
    checks: [{ id: 'pc', kind: 'contains', arg: 'PC' }] };
  cp.save();

  const current = (await b.call('GET', '/api/brain/current-project')).json;
  assert.equal(current.available, true);
  assert.deepEqual(current.project.decisions, [{ id: 2, text: DECISION, check: 'Open SPIRALMESH on this PC.' }]);
  assert.deepEqual([current.project.file.path, current.project.file.sha256, current.project.file.bytes, current.project.file.savedBy],
    ['qualification-checklist.md', sha(CHECKLIST), Buffer.byteLength(CHECKLIST), 'claude']);

  const ask = 'Finish the saved qualification checklist using my current project decision.';
  const from = { taskId: cp.taskId, revision: cp.state.revision, sha256: sha(CHECKLIST) };
  assert.equal((await b.call('POST', '/api/brain/projects', { ask, from: { ...from, sha256: sha('other') } })).json.error, 'CURRENT_PROJECT_CHANGED_REOPEN');
  assert.equal((await b.call('POST', '/api/brain/projects', { ask, from: { ...from, extra: 1 } })).json.error, 'SOURCE_INVALID');
  const created = await b.call('POST', '/api/brain/projects', { ask, from });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const id = created.json.project.id;
  assert.equal(created.json.source.file.text, CHECKLIST);
  assert.deepEqual(created.json.source.decisions.map(item => item.text), [DECISION]);

  // Approval waits until the current project can be read again.
  cp.state.up = false;
  const refused = await b.call('POST', `/api/brain/projects/${id}/approve`, { revision: 1, sha256: created.json.plan.sha256 });
  assert.deepEqual([refused.status, refused.json.error], [503, 'CURRENT_PROJECT_UNAVAILABLE']);
  assert.equal((await view(b, id)).project.status, 'plan_draft', 'nothing was approved');
  cp.state.up = true;
  const approved = await b.call('POST', `/api/brain/projects/${id}/approve`, { revision: 1, sha256: created.json.plan.sha256 });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  assert.equal(approved.json.receipt.source.file.sha256, sha(CHECKLIST));
  assert.deepEqual(approved.json.receipt.source.decisions.map(item => item.text), [DECISION]);
  assert.match(approved.json.decisions[0].text, /continuing your current project "Qualify SPIRALMESH on this PC" \(T-3456abcd, revision [0-9a-f]{8}\) with Claude Code's saved qualification-checklist\.md and its 1 current decision\./);

  const claude = b.seat('claude');
  const checkInputs = opened => {
    const source = opened.inputs[0];
    assert.deepEqual([source.fromCurrentProject, source.path, source.sha256, source.text, source.delivered, source.ai],
      [true, 'qualification-checklist.md', sha(CHECKLIST), CHECKLIST, true, 'claude'], 'the exact saved file');
    assert.deepEqual(opened.currentProject.decisions.map(item => item.text), [DECISION], 'the decision in its own words');
    assert.equal(opened.currentProject.taskId, cp.taskId);
    assert.ok(JSON.stringify(opened).includes(DECISION));
  };
  const brief = await claudeDoes(claude, 'Brief: finish the checklist on this PC.', checkInputs);
  const two = await codexDoes(b, codex, 0, 'Checked: the brief follows the decision to qualify on this PC.', null, opened => {
    checkInputs(opened);
    assert.equal(opened.inputs.find(input => input.task === 'T1').text, 'Brief: finish the checklist on this PC.');
    // The connection goes down before the save that hands out the next task.
    cp.state.up = false;
  });
  assert.equal(two.saved.next.task, 'T3');

  // So nothing is rung for the next task, and the owner sees one line.
  await until(async () => (await view(b, id)).work.tasks[2].state === 'blocked', 'T3 was not held.');
  let v = await view(b, id);
  assert.equal(v.work.tasks[2].reason, 'CURRENT_PROJECT_UNAVAILABLE');
  assert.equal(v.work.dispatches, 2);
  assert.equal((await claude.post('wait')).json.ring, null);
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T3', attempt: 1 })).status, 200);
  await until(async () => (await view(b, id)).work.tasks[2].state === 'blocked', 'T3 was not held again.');
  cp.state.up = true;
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T3', attempt: 1 })).status, 200);
  await claudeDoes(claude, 'The finished checklist, for this PC.', opened => {
    checkInputs(opened);
    // The current project changes before the save that hands out Codex's next task.
    cp.state.decisions = [...cp.state.decisions, { id: 3, text: 'Also qualify on the laptop.' }];
  });

  // So nothing more starts.
  await until(async () => (await view(b, id)).work.tasks[3].state === 'blocked', 'T4 was not held.');
  v = await view(b, id);
  assert.equal(v.work.tasks[3].reason, 'CURRENT_PROJECT_CHANGED');
  assert.equal(codex.runs.length, 1, 'no Codex run for the changed project');
  assert.equal(v.work.dispatches, 3);
  assert.equal(brief.opened.decision.id, approved.json.receipt.decision);
});

test('the owner corrects a decision: the selected file keeps its exact bytes on the new revision, the plan binds the corrected decision, and an older plan is held', async t => {
  const f = fixture(t);
  const cp = currentProject(f.dataDir);
  const codex = fakeCodex();
  const b = await f.start(codex, { projectWorkspace: true, readProjectContext: cp.read });
  const project = b.seat('claude', 'e'.repeat(32), 'shared-project');
  await project.post('open', {}, {}, '/api/connector/shared-project/');
  await project.post('propose', { path: 'qualification-checklist.md', text: CHECKLIST }, {}, '/api/connector/shared-project/');
  const selectedUnder = cp.state.revision;
  cp.state.writer = 'seat-codex';
  cp.config.continuation = { from: 'claude', to: 'codex', toSeat: 'seat-codex', revision: cp.state.revision, binding: cp.binding(),
    path: 'qualification-checklist.md', sourceSha256: sha(CHECKLIST), assignment: 'Change only the heading.', checks: [{ id: 'pc', kind: 'contains', arg: 'PC' }] };
  cp.save();
  const ask = 'Finish the saved qualification checklist using my current project decision.';
  const older = await b.call('POST', '/api/brain/projects', { ask, from: { taskId: cp.taskId, revision: cp.state.revision, sha256: sha(CHECKLIST) } });
  assert.equal(older.status, 200);

  // The owner corrects decision 2 in the current project: a new revision, the old grant no longer applies.
  const corrected = 'Qualify on this Windows PC first (Directive 006). The laptop comes later; the whole team on the laptop is the eventual finish line (Directive 005).';
  cp.state.decisions = [{ id: 4, text: corrected, check: 'Name this PC first.' }];
  cp.state.revision = sha('revision 8');
  const current = (await b.call('GET', '/api/brain/current-project')).json;
  assert.equal(current.available, true);
  assert.equal(current.project.revision, sha('revision 8'));
  assert.deepEqual(current.project.decisions.map(item => item.text), [corrected]);
  assert.deepEqual([current.project.file.sha256, current.project.file.selectedUnder, current.project.file.savedBy], [sha(CHECKLIST), selectedUnder, 'claude'],
    'the same exact bytes, named with the revision they were selected under');

  const stale = await b.call('POST', `/api/brain/projects/${older.json.project.id}/approve`, { revision: 1, sha256: older.json.plan.sha256 });
  assert.deepEqual([stale.status, stale.json.error], [409, 'CURRENT_PROJECT_CHANGED'], 'a plan from before the correction is held');

  // The trial's plan: one Codex task with the literal edit, no Claude check, approved once.
  const made = await b.call('POST', '/api/brain/projects', { ask, from: { taskId: cp.taskId, revision: sha('revision 8'), sha256: sha(CHECKLIST) } });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  const goal = (await b.call('GET', '/api/brain')).json.goal;
  const shaped = await b.call('POST', `/api/brain/projects/${made.json.project.id}/plan`, { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256,
    tasks: [{ id: 'T1', role: 'work', ai: 'codex', title: 'Update the saved qualification-checklist.md to your current decision, exactly as its checks say',
      reason: 'Codex is the next AI your current project named for this checklist.',
      checks: ['The heading line reads exactly: # Shared Brain handoff checklist',
        'In the first checkbox, the words (a separate laptop is optional). become exactly: first. The laptop comes later; the whole team on the laptop is the eventual finish line.',
        'The other two checkboxes and every other byte stay exactly as Claude saved them.'] }], leftOut: [], unchecked: ['T1'] });
  assert.equal(shaped.status, 200, JSON.stringify(shaped.json));
  assert.deepEqual(shaped.json.plan.problems, []);
  const approved = await b.call('POST', `/api/brain/projects/${made.json.project.id}/approve`, { revision: 2, sha256: shaped.json.plan.sha256 });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  await codexDoes(b, codex, 0, CHECKLIST.replace('Qualification checklist', 'Handoff checklist'), null, opened => {
    const input = opened.inputs[0];
    assert.deepEqual([input.fromCurrentProject, input.text, input.sha256, input.selectedUnder], [true, CHECKLIST, sha(CHECKLIST), selectedUnder]);
    assert.deepEqual(opened.currentProject.decisions.map(item => item.text), [corrected]);
    // Codex's security review, priority 2: the decision goes with its check; priority 3: the file is information.
    assert.deepEqual(opened.currentProject.decisions, [{ id: 4, text: corrected, check: 'Name this PC first.' }]);
    assert.deepEqual([input.standing, input.writtenBy.ai, input.writtenBy.stampedBy], ['information', input.ai, 'spiralmesh']);
    assert.deepEqual(opened.authority.information, ['inputs']);
    assert.equal(opened.currentProject.revision, sha('revision 8'));
    assert.ok(!JSON.stringify(opened).includes(DECISION), 'the replaced decision is not delivered as current');
    assert.equal(opened.task.checks[1].includes('(a separate laptop is optional).'), true);
  });
  const receipt = (await b.call('GET', `/api/brain/projects/${made.json.project.id}/work-receipt`)).json;
  assert.equal(receipt.continues.revision, sha('revision 8'));
  assert.equal(receipt.continues.file.selectedUnder, selectedUnder);
  assert.deepEqual(receipt.steps[0].received.currentProject.decisions.map(item => item.text), [corrected]);
  // The screen, the receipt and the delivery agree on the decision and its check (Codex's priority 2).
  assert.deepEqual(receipt.continues.decisions, [{ id: 4, text: corrected, check: 'Name this PC first.' }]);
  assert.deepEqual(receipt.steps[0].received.currentProject.decisions, [{ id: 4, text: corrected, check: 'Name this PC first.' }]);
  assert.deepEqual((await b.call('GET', `/api/brain/projects/${made.json.project.id}`)).json.source.decisions,
    [{ id: 4, text: corrected, check: 'Name this PC first.' }]);

  // A partner's existing chat reads the finished result and its receipt through the guided reader (bin/read-shared-project.mjs),
  // on the owner's read-only completedRead permit for this seat, project and revision (Codex, Relay RMSG-a49a5545).
  const finished = CHECKLIST.replace('Qualification checklist', 'Handoff checklist');
  const reader = fileURLToPath(new URL('../bin/read-shared-project.mjs', import.meta.url));
  const read = args => new Promise(resolve => execFile(process.execPath, [reader, ...args], { windowsHide: true, timeout: 30000 },
    (error, stdout, stderr) => resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr })));
  const readArgs = ['--completed-work', '--data-dir', f.dataDir, '--task', cp.taskId];
  assert.equal((await read(readArgs)).code, 1, 'no permit, no read');
  const permit = { client: 'claude', seat: 'seat-claude', taskId: cp.taskId, revision: sha('revision 8'), project: made.json.project.id,
    receiptId: receipt.receiptId, resultSha256: sha(finished) };
  cp.config.completedRead = permit;
  cp.save();
  const ok = await read(readArgs);
  assert.equal(ok.code, 0, ok.stderr);
  const shown = JSON.parse(ok.stdout);
  assert.deepEqual(shown.decisions.map(item => item.text), [corrected], 'the current decision, in its words');
  assert.equal(shown.task.revision, sha('revision 8'));
  assert.deepEqual([shown.completed.result.text, shown.completed.result.sha256, shown.completed.result.bytes],
    [finished, sha(finished), Buffer.byteLength(finished)], 'the finished file, byte for byte');
  assert.equal(shown.completed.receiptId, receipt.receiptId);
  assert.deepEqual(shown.completed.receipt, receipt, 'the whole stored receipt');
  assert.equal(shown.completed.receiptDownloadSha256, sha(JSON.stringify(receipt, null, 2)));
  for (const [field, value] of [['revision', selectedUnder], ['receiptId', sha('other')], ['seat', 'seat-codex'], ['resultSha256', sha(CHECKLIST)],
    ['project', 'P-00000000']]) {
    cp.config.completedRead = { ...permit, [field]: value };
    cp.save();
    assert.equal((await read(readArgs)).code, 1, 'refused: ' + field);
  }
  cp.config.completedRead = { ...permit, extra: true };
  cp.save();
  assert.equal((await read(readArgs)).code, 1, 'refused: an unknown permit field');
  cp.config.completedRead = permit;
  cp.save();
  const bridge = fileURLToPath(new URL('../bin/terminal-mcp.mjs', import.meta.url));
  const codexRead = await new Promise(resolve => execFile(process.execPath, [bridge, '--shared-project-completed-read', '--client', 'codex', '--data-dir', f.dataDir],
    { windowsHide: true, timeout: 10000 }, error => resolve(error?.code ?? 0)));
  assert.equal(codexRead, 2, 'the completed-work reader is for a Claude chat only');
  assert.equal((await b.call('GET', `/api/brain/projects/${made.json.project.id}`)).json.work.dispatches, 1, 'reading started nothing');

  // Directive 010, part 3: the owner corrects his current project again (revision 9). The completed-work permit on revision 8
  // does not reach revision 9 by itself, and a plan that continues revision 8 is held. He sees the change and carries it into
  // that plan in one approval: every later delivery follows it, and the permit follows his carry; the continuation read ends.
  const second = await b.call('POST', '/api/brain/projects', { ask, from: { taskId: cp.taskId, revision: sha('revision 8'), sha256: sha(CHECKLIST) } });
  assert.equal(second.status, 200, JSON.stringify(second.json));
  const nextId = second.json.project.id;
  const later = 'Qualify on this Windows PC first, then show the laptop plan to the owner.';
  cp.state.decisions = [{ id: 5, text: later, check: 'Name this PC first.' }];
  cp.state.revision = sha('revision 9');
  assert.equal((await read(readArgs)).code, 1, 'a permit on revision 8 does not reach revision 9 by itself');
  const held = await b.call('POST', `/api/brain/projects/${nextId}/approve`, { revision: 1, sha256: second.json.plan.sha256 });
  assert.deepEqual([held.status, held.json.error], [409, 'CURRENT_PROJECT_CHANGED']);
  cp.config.continuationRead = { client: 'claude', seat: 'seat-claude', taskId: cp.taskId, revision: sha('revision 8'), assignmentId: 'a'.repeat(64),
    path: 'qualification-checklist.md', sha256: sha(CHECKLIST) };
  cp.save();
  const preview = (await b.call('GET', `/api/brain/projects/${nextId}/carry`)).json;
  assert.deepEqual([preview.changed, preview.from.revision, preview.current.revision], [true, sha('revision 8'), sha('revision 9')]);
  assert.deepEqual(preview.current.decisions, [{ id: 5, text: later, check: 'Name this PC first.' }]);
  assert.deepEqual(preview.permits.carried.map(item => [item.kind, item.client, item.identity.seat, item.identity.revision]),
    [['completed-work read', 'claude', 'seat-claude', sha('revision 8')]]);
  assert.deepEqual(preview.permits.ending.map(item => [item.kind, item.identity.revision]), [['continuation read', sha('revision 8')]],
    'a continuation permit whose grant gives another assignment is named as ending');
  assert.match(preview.review, /^[a-f0-9]{64}$/);
  // Codex, RMSG-3243e4bb: the carry binds everything the card showed. A permit that changes after the card was shown sends the
  // owner back to the card, and the earlier binding shape is refused.
  delete cp.config.continuationRead;
  cp.save();
  const staleCarry = await b.call('POST', `/api/brain/projects/${nextId}/carry`, { review: preview.review });
  assert.deepEqual([staleCarry.status, staleCarry.json.error], [409, 'CURRENT_PROJECT_CHANGED_REOPEN'], 'a carry from a card that no longer matches writes nothing');
  assert.equal((await b.call('POST', `/api/brain/projects/${nextId}/carry`, { from: { taskId: cp.taskId, revision: sha('revision 9'), sha256: sha(CHECKLIST) } })).json.error, 'CARRY_INVALID');
  assert.equal((await b.call('POST', `/api/brain/projects/${nextId}/carry`, { review: 'x' })).json.error, 'CARRY_INVALID');
  const fresh = (await b.call('GET', `/api/brain/projects/${nextId}/carry`)).json;
  assert.deepEqual([fresh.permits.carried.map(item => item.kind), fresh.permits.ending], [['completed-work read'], []]);
  assert.notEqual(fresh.review, preview.review);
  const carried = await b.call('POST', `/api/brain/projects/${nextId}/carry`, { review: fresh.review });
  assert.equal(carried.status, 200, JSON.stringify(carried.json));
  const carriedDecision = carried.json.decisions.at(-1);
  assert.deepEqual([carriedDecision.kind, carriedDecision.actor], ['work-source-carried', 'owner']);
  assert.match(carriedDecision.text, /^You carried your current project's change into this plan: revision [0-9a-f]{8}, which replaces [0-9a-f]{8}, with its 1 current decision and Claude Code's saved qualification-checklist\.md\.$/);
  assert.deepEqual([carried.json.source.revision, carried.json.source.decisions], [sha('revision 9'), [{ id: 5, text: later, check: 'Name this PC first.' }]]);
  assert.equal(carried.json.integrity.ok, true);
  assert.equal((await b.call('POST', `/api/brain/projects/${nextId}/carry`, { review: fresh.review })).json.error, 'CARRY_NOTHING_CHANGED');
  assert.equal((await b.call('GET', `/api/brain/projects/${nextId}/carry`)).json.changed, false);
  const after = await read(readArgs);
  assert.equal(after.code, 0, after.stderr);
  assert.deepEqual(JSON.parse(after.stdout).decisions.map(item => item.text), [later], 'the permit follows the owner\'s carry');
  // The carried plan approves once, and its first delivery carries the new decision.
  const approvedNext = await b.call('POST', `/api/brain/projects/${nextId}/approve`, { revision: 1, sha256: second.json.plan.sha256 });
  assert.equal(approvedNext.status, 200, JSON.stringify(approvedNext.json));
  const claude = b.seat('claude');
  let ring = null;
  await until(async () => { ring = (await claude.post('wait')).json.ring; return ring; }, 'Claude was not rung for the carried plan.');
  const delivered = await claude.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch });
  assert.equal(delivered.status, 200, JSON.stringify(delivered.json));
  assert.deepEqual([delivered.json.currentProject.revision, delivered.json.currentProject.decisions],
    [sha('revision 9'), [{ id: 5, text: later, check: 'Name this PC first.' }]]);
  assert.equal(delivered.json.project.id, nextId);
});

test('a stopped or inactive current project stays readable to its owner, but no plan starts or continues from it', async t => {
  const f = fixture(t);
  const cp = currentProject(f.dataDir);
  const codex = fakeCodex();
  const b = await f.start(codex, { projectWorkspace: true, readProjectContext: cp.read });
  const project = b.seat('claude', 'd'.repeat(32), 'shared-project');
  await project.post('open', {}, {}, '/api/connector/shared-project/');
  await project.post('propose', { path: 'qualification-checklist.md', text: CHECKLIST }, {}, '/api/connector/shared-project/');
  cp.state.writer = 'seat-codex';
  cp.config.continuation = { from: 'claude', to: 'codex', toSeat: 'seat-codex', revision: cp.state.revision, binding: cp.binding(),
    path: 'qualification-checklist.md', sourceSha256: sha(CHECKLIST), assignment: 'Finish the checklist.', checks: [{ id: 'pc', kind: 'contains', arg: 'PC' }] };
  cp.save();
  const from = { taskId: cp.taskId, revision: cp.state.revision, sha256: sha(CHECKLIST) };
  const ask = 'Finish the saved qualification checklist using my current project decision.';
  for (const [field, value] of [['status', 'paused'], ['stop', 'stopped']]) {
    cp.state[field] = value;
    assert.deepEqual((await b.call('GET', '/api/brain/current-project')).json, { available: false, reason: 'CURRENT_PROJECT_STOPPED' }, field);
    const refused = await b.call('POST', '/api/brain/projects', { ask, from });
    assert.deepEqual([refused.status, refused.json.error], [503, 'CURRENT_PROJECT_STOPPED'], field);
    cp.state[field] = field === 'status' ? 'active' : 'unverified';
  }
  const created = await b.call('POST', '/api/brain/projects', { ask, from });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const id = created.json.project.id;
  cp.state.stop = 'stopped';
  const approval = await b.call('POST', `/api/brain/projects/${id}/approve`, { revision: 1, sha256: created.json.plan.sha256 });
  assert.deepEqual([approval.status, approval.json.error], [503, 'CURRENT_PROJECT_STOPPED'], 'no approval from a stopped project');
  cp.state.stop = 'unverified';
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/approve`, { revision: 1, sha256: created.json.plan.sha256 })).status, 200);
  const ring = await ringOf(b.seat('claude'));
  const claude = b.seat('claude');
  const opened = (await claude.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json;
  cp.state.status = 'paused';
  assert.equal((await claude.post('save', { delivery: opened.delivery, text: 'Brief.' }, { 'x-spiralmesh-work-dispatch': opened.dispatch })).status, 200);
  await until(async () => (await view(b, id)).work.tasks[1].state === 'blocked', 'T2 was not held for the stopped project.');
  assert.equal((await view(b, id)).work.tasks[1].reason, 'CURRENT_PROJECT_STOPPED');
  await sleep(200);
  assert.equal(codex.runs.length, 0, 'no Codex run from an inactive project');
});

test('a restart holds a task that was about to start: no Codex run and no bell until the owner continues', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  let b = await f.start(codex);
  const { id } = await approveNew(b, 'Write a short guide to brewing green tea');
  const release = codex.holdNext();
  await claudeDoes(b.seat('claude'), 'Brief.');
  await until(async () => (await view(b, id)).work.tasks[1].state === 'ready', 'T2 did not get ready.');
  b = await f.restart(codex);
  release();
  await sleep(300);
  assert.equal(codex.runs.length, 0, 'the preflight that was under way when SPIRALMESH closed started nothing');
  const v = await view(b, id);
  assert.deepEqual([v.work.tasks[1].state, v.work.tasks[1].reason], ['interrupted', 'WORKSPACE_RESTARTED']);
  assert.equal(v.work.dispatches, 1);
  assert.equal(v.project.status, 'working');
  assert.equal((await b.call('GET', '/api/brain')).json.projects[0].needsYou, true);
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T2', attempt: 1 })).status, 200);
  await codexDoes(b, codex, 0, 'Checked.');
});

test('two Claude windows never run one task; Ring Claude again hands a task to a window again', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  const b = await f.start(codex);
  const { id } = await approveNew(b, 'Write a short guide to brewing green tea');
  const a = b.seat('claude'), other = b.seat('claude');
  const ring = await ringOf(a);
  const opened = (await a.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json;
  // S11: the window is told that the task is open in another window, as it is when it names the hand-off; before, it was
  // told that there was no task.
  assert.equal((await other.post('open')).json.error, 'WORK_OPEN_ELSEWHERE', 'the only open task is held by a live window');
  assert.equal((await other.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json.error, 'WORK_OPEN_ELSEWHERE');
  assert.equal((await other.post('save', { delivery: opened.delivery, text: 'Brief from B.' }, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json.error,
    'WORK_OPEN_ELSEWHERE');
  assert.equal((await other.post('wait')).json.ring, null, 'no second bell for a task a window holds');

  // The owner rings Claude again: the task goes to a listening window, which can then open it.
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/ring`, { task: 'T1', attempt: 1 })).json.decisions.at(-1).kind, 'work-rung-again');
  const again = await ringOf(other);
  assert.equal(again.task, 'T1');
  const reopened = (await other.post('open', {}, { 'x-spiralmesh-work-dispatch': again.dispatch })).json;
  assert.equal((await other.post('save', { delivery: reopened.delivery, text: 'Brief from B.' }, { 'x-spiralmesh-work-dispatch': again.dispatch })).status, 200);
  assert.equal((await a.post('save', { delivery: opened.delivery, text: 'Brief from A.' }, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json.error,
    'WORK_ALREADY_SAVED', 'one task, one saved result');
});

test('a goal change stops Codex\'s run and tells the Claude window; keeping the plan starts both again under the new decision', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  const b = await f.start(codex);
  const { id } = await approveNew(b, 'Write a short guide to brewing green tea');
  await claudeDoes(b.seat('claude'), 'Brief.');
  await until(() => codex.runs.length === 1, 'Codex was not started.');
  const changed = await b.call('POST', '/api/brain/goal', { text: 'Ship the tea guide this week. Only you can change that goal.', baseVersion: 1 });
  assert.equal(changed.status, 200);
  await until(() => codex.runs[0].aborted(), 'Codex was not stopped.');
  let v = await view(b, id);
  assert.equal(v.work.paused, true);
  assert.deepEqual([v.work.tasks[1].state, v.work.tasks[1].reason], ['interrupted', 'GOAL_CHANGED']);
  const goal = (await b.call('GET', '/api/brain')).json.goal;
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/confirm-goal`, { goalVersion: goal.version, goalSha256: goal.sha256 })).status, 200);
  await codexDoes(b, codex, 1, 'Checked under the new goal.', null, opened => {
    assert.equal(opened.decision.kind, 'work-goal-confirmed');
    assert.equal(opened.goal.version, 2);
  });

  // A Claude window holding paused work is told to stop.
  const window = b.seat('claude');
  const ring = await ringOf(window);
  assert.equal((await window.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch })).status, 200);
  assert.equal((await b.call('POST', '/api/brain/goal', { text: 'Ship it next week instead. Only you can change that goal.', baseVersion: 2 })).status, 200);
  const notice = (await window.post('wait')).json.notice;
  assert.equal(notice.kind, 'stop');
  assert.match(notice.text, /^SPIRALMESH: the owner changed the goal, so this work is paused until the owner confirms the plan\. Stop work on task 3 and do not save it\.$/);
  v = await view(b, id);
  assert.equal(v.work.paused, true);
  const now = (await b.call('GET', '/api/brain')).json.goal;
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/confirm-goal`, { goalVersion: now.version, goalSha256: now.sha256 })).status, 200);
  const fresh = await ringOf(window);
  assert.equal(fresh.task, 'T3', 'the window is rung again for the task it held');
});

test('one check failing two tasks twice: one owner decision sends both back', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  const b = await f.start(codex);
  const ask = 'Things to do:\n- write the launch email\n- write the thank-you note';
  const { id, plan } = await approveNew(b, ask);
  assert.deepEqual(plan.tasks.map(task => `${task.id}:${task.role}:${task.ai}`), ['T1:brief:claude', 'T2:check:codex', 'T3:work:claude', 'T4:work:claude', 'T5:check:codex']);
  const claude = b.seat('claude');
  const failBoth = opened => opened.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: v.check !== 1, ...(v.check === 1 ? { note: 'Not to the brief yet.' } : {}) }));
  await claudeDoes(claude, 'Brief.');
  await codexDoes(b, codex, 0, 'Brief checked.');
  await claudeDoes(claude, 'Launch email, try 1.');
  await claudeDoes(claude, 'Thank-you note, try 1.');
  await codexDoes(b, codex, 1, 'Both fail check 1.', failBoth);
  await claudeDoes(claude, 'Launch email, try 2.', opened => {
    const notes = opened.inputs.find(input => input.notesForThisTask);
    assert.equal(notes.task, 'T5');
    assert.deepEqual(notes.verdicts.filter(v => !v.passed).map(v => [v.task, v.check, v.note]), [['T3', 1, 'Not to the brief yet.'], ['T4', 1, 'Not to the brief yet.']],
      'the returned work gets the failed checks and their notes');
  });
  await claudeDoes(claude, 'Thank-you note, try 2.');
  await codexDoes(b, codex, 2, 'Both still fail check 1.', failBoth);
  const stuck = await view(b, id);
  assert.deepEqual(stuck.work.tasks.filter(task => task.state === 'blocked').map(task => [task.id, task.reason]), [['T3', 'CHECK_FAILED:T5'], ['T4', 'CHECK_FAILED:T5']]);
  const sent = await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T3', attempt: 2 });
  assert.equal(sent.status, 200);
  assert.equal(sent.json.decisions.at(-1).text, 'You sent tasks 3 and 4 back for another try, after the check in task 5 failed.');
  assert.deepEqual(sent.json.work.tasks.slice(2).map(task => [task.id, task.state, task.attempt]), [['T3', 'ready', 3], ['T4', 'waiting', 3], ['T5', 'waiting', 3]]);
});

test('a plan approved by the Slice 1 build starts under the goal the owner sees now, in one decision', () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-work-legacy-'));
  try {
    let brain = openBrain(dataDir);
    const made = brain.createProject({ ask: 'Write a short guide to brewing green tea' }, 'owner');
    const id = made.project.id;
    brain.approvePlan(id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
    brain.close();
    // The state a Slice 1 approval left: an approved plan, no work and no work-started event (the Slice 1 build never
    // wrote one). The tail event goes with its trigger lifted; openBrain puts the trigger back exactly as it was.
    // Deleting the work rows alone, with the event still in the history, is a mismatch the integrity check holds
    // (test/brain-integrity.test.js).
    const db = new DatabaseSync(path.join(dataDir, 'brain', 'brain.sqlite'));
    assert.equal(db.prepare('SELECT kind FROM events ORDER BY seq DESC LIMIT 1').get().kind, 'work-started');
    db.exec(`DROP TRIGGER events_no_delete; DELETE FROM events WHERE kind = 'work-started';
      DELETE FROM work_tasks; DELETE FROM work_runs; UPDATE projects SET status = 'approved';`);
    db.close();
    brain = openBrain(dataDir);
    assert.equal(brain.project(id).work.state, 'not_started');
    assert.equal(brain.integrity(id).ok, true, 'genuine Slice 1 data passes the integrity check');
    const goal = brain.setGoal({ text: 'Ship the tea guide this week. Only you can change that goal.', baseVersion: 1 }, 'owner').goal;
    const shown = { goalVersion: goal.version, goalSha256: goal.sha256 };
    assert.throws(() => brain.startWork(id, { revision: 1, sha256: made.plan.sha256 }, 'owner'), { code: 'WORK_START_INVALID' });
    assert.throws(() => brain.startWork(id, { revision: 1, sha256: made.plan.sha256, goalVersion: 1, goalSha256: sha('x') }, 'owner'), { code: 'GOAL_CHANGED_REOPEN' });
    const started = brain.startWork(id, { revision: 1, sha256: made.plan.sha256, ...shown }, 'owner');
    assert.equal(started.project.status, 'working');
    assert.equal(started.work.paused, false);
    assert.equal(started.decisions.at(-1).text, 'You started the work for plan revision 1 (4 tasks) under goal version 2; the plan was approved under goal version 1 by an earlier build.');
    assert.deepEqual(brain.work.readyTasks().map(task => task.task), ['T1']);
    brain.close();
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('inputs left out of a delivery are marked delivered: false there and in the receipt; the brief and the work under review are always carried', () => {
  const brain = openBrain(null);
  try {
    const made = brain.createProject({ ask: 'Things to do:\n- write part one\n- write part two\n- write part three\n- write part four' }, 'owner');
    const id = made.project.id;
    brain.approvePlan(id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
    const work = brain.work;
    const big = n => (n + ': ' + 'x'.repeat(30 * 1024)).slice(0, 30 * 1024);
    let tokens = 0;
    const deliveries = {};
    while (work.readyTasks().length) {
      const ready = work.readyTasks()[0];
      const token = sha(String(++tokens));
      const d = work.reserve(ready, ready.ai === 'codex' ? { route: 'codex-exec', tokenHash: sha(token) } : { route: 'claude-session' });
      const auth = ready.ai === 'codex' ? { dispatch: d.id, tokenHash: sha(token) } : { dispatch: d.id, session: 'one', holderAlive: () => false };
      const opened = work.open(ready.ai, auth);
      deliveries[ready.task] = opened;
      const text = opened.task.role === 'check' ? 'Checked.' : big(ready.task);
      work.save(ready.ai, auth, { delivery: opened.delivery, text, ...(opened.save.verdicts ? { verdicts: passAll(opened) } : {}) });
    }
    const last = deliveries.T6;
    assert.deepEqual(last.inputs.map(input => [input.task, input.delivered]), [['T1', true], ['T2', true], ['T3', false], ['T4', false], ['T5', true]]);
    assert.equal(last.inputs.find(input => input.task === 'T3').text, null);
    assert.ok(deliveries.T7.inputs.filter(input => input.underReview).every(input => input.delivered), 'every file under review is carried');
    const receipt = brain.workReceipt(id);
    const step = receipt.steps.find(item => item.task === 'T6');
    assert.deepEqual(step.received.inputs.map(input => [input.task, input.delivered]), [['T1', true], ['T2', true], ['T3', false], ['T4', false], ['T5', true]]);
    assert.equal(receipt.runs.length, receipt.dispatches);
  } finally { brain.close(); }
});

test('the selected file is the same selection only with the same provenance: who saved it and the revision it was selected under', () => {
  const file = { path: 'qualification-checklist.md', sha256: sha(CHECKLIST), bytes: Buffer.byteLength(CHECKLIST), text: CHECKLIST, savedBy: 'claude',
    selectedUnder: sha('revision 7') };
  const source = { kind: 'connector-project', taskId: 'T-3456abcd', title: 'Qualify SPIRALMESH on this PC', revision: sha('revision 7'),
    decisions: [{ id: 2, text: DECISION, check: 'Open SPIRALMESH on this PC.' }], file };
  const legacy = { ...source, file: { ...file, selectedUnder: undefined } };
  delete legacy.file.selectedUnder;
  assert.equal(sameSource(source, structuredClone(source)), true, 'unchanged');
  assert.equal(sameSource(source, { ...source, file: { ...file, savedBy: 'codex' } }), false, 'the same bytes, saved by another AI');
  assert.equal(sameSource(source, { ...source, file: { ...file, selectedUnder: sha('revision 8') } }), false, 'selected under another revision');
  assert.equal(sameSource(source, legacy), false, 'a selection with no revision against one with a revision');
  assert.equal(sameSource(legacy, structuredClone(legacy)), true, 'two earlier-build selections without a revision');
});

test('over HTTP: the same bytes under a different provenance hold approval and the hand-off; the unchanged selection runs (Codex RMSG-16854f29)', async t => {
  const f = fixture(t);
  const cp = currentProject(f.dataDir);
  const codex = fakeCodex();
  const b = await f.start(codex, { projectWorkspace: true, readProjectContext: cp.read });
  const project = b.seat('claude', 'c'.repeat(32), 'shared-project');
  assert.equal((await project.post('open', {}, {}, '/api/connector/shared-project/')).status, 200);
  assert.equal((await project.post('propose', { path: 'qualification-checklist.md', text: CHECKLIST }, {}, '/api/connector/shared-project/')).status, 200);
  // The owner's selection names who saved the file and who continues; the same bytes can be named as saved by either AI.
  const select = from => {
    const to = from === 'claude' ? 'codex' : 'claude';
    cp.state.writer = 'seat-' + to;
    cp.config.continuation = { from, to, toSeat: 'seat-' + to, revision: cp.state.revision, binding: cp.binding(),
      path: 'qualification-checklist.md', sourceSha256: sha(CHECKLIST), assignment: 'Finish the checklist under the current decision.',
      checks: [{ id: 'pc', kind: 'contains', arg: 'PC' }] };
    cp.save();
  };
  select('claude');
  const ask = 'Finish the saved qualification checklist using my current project decision.';
  const created = await b.call('POST', '/api/brain/projects', { ask, from: { taskId: cp.taskId, revision: cp.state.revision, sha256: sha(CHECKLIST) } });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const id = created.json.project.id;
  assert.equal(created.json.source.file.savedBy, 'claude');

  // The same bytes, now recorded as saved by Codex: not the selection the owner started from. Approval holds.
  select('codex');
  const now = (await b.call('GET', '/api/brain/current-project')).json;
  assert.deepEqual([now.project.file.sha256, now.project.file.savedBy], [sha(CHECKLIST), 'codex']);
  const held = await b.call('POST', `/api/brain/projects/${id}/approve`, { revision: 1, sha256: created.json.plan.sha256 });
  assert.deepEqual([held.status, held.json.error], [409, 'CURRENT_PROJECT_CHANGED']);
  assert.equal((await b.call('GET', `/api/brain/projects/${id}`)).json.project.status, 'plan_draft', 'nothing was approved');

  // The unchanged selection approves, and Claude's first task runs.
  select('claude');
  const approved = await b.call('POST', `/api/brain/projects/${id}/approve`, { revision: 1, sha256: created.json.plan.sha256 });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  const claude = b.seat('claude');
  let ring = null;
  await until(async () => { ring = (await claude.post('wait')).json.ring; return ring; }, 'Claude was not rung.');
  const opened = await claude.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch });
  assert.equal(opened.status, 200, JSON.stringify(opened.json));

  // While Claude works, the selection's provenance changes again: the hand-off to Codex holds before anything starts.
  select('codex');
  const saved = await claude.post('save', { delivery: opened.json.delivery, text: 'Brief: finish the checklist on this PC.' },
    { 'x-spiralmesh-work-dispatch': opened.json.dispatch });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  const taskTwo = async () => (await b.call('GET', `/api/brain/projects/${id}`)).json.work.tasks.find(task => task.id === 'T2');
  await until(async () => (await taskTwo())?.reason === 'CURRENT_PROJECT_CHANGED', 'The hand-off to Codex was not held.');
  assert.equal((await taskTwo()).state, 'blocked');
  assert.equal(codex.runs.length, 0, 'no Codex run on a changed selection');

  // With the selection the owner started from, the owner starts the task again and it runs.
  select('claude');
  const retried = await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T2', attempt: 1 });
  assert.equal(retried.status, 200, JSON.stringify(retried.json));
  await until(() => codex.runs.length === 1, 'The unchanged selection did not run.');
});

test('a continuation read follows the owner\'s carry while the same seat, assignment and selected input stay eligible (Codex, RMSG-3243e4bb)', async t => {
  const f = fixture(t);
  const cp = currentProject(f.dataDir);
  const codex = fakeCodex();
  const b = await f.start(codex, { projectWorkspace: true, readProjectContext: cp.read });
  const project = b.seat('claude', 'f'.repeat(32), 'shared-project');
  assert.equal((await project.post('open', {}, {}, '/api/connector/shared-project/')).status, 200);
  assert.equal((await project.post('propose', { path: 'qualification-checklist.md', text: CHECKLIST }, {}, '/api/connector/shared-project/')).status, 200);
  cp.state.writer = 'seat-codex';
  cp.config.continuation = { from: 'claude', to: 'codex', toSeat: 'seat-codex', revision: cp.state.revision, binding: cp.binding(),
    path: 'qualification-checklist.md', sourceSha256: sha(CHECKLIST), assignment: 'Finish the checklist under the current decision.',
    checks: [{ id: 'pc', kind: 'contains', arg: 'PC' }] };
  const context = await cp.read(null, 'claude');
  const grant = continuedAssignment(cp.config.continuation, context, cp.binding(), context.work.artifacts);
  const permit = { client: 'claude', seat: 'seat-claude', taskId: cp.taskId, revision: cp.state.revision, assignmentId: grant.assignmentId,
    path: 'qualification-checklist.md', sha256: sha(CHECKLIST) };
  cp.config.continuationRead = permit;
  cp.save();
  const reader = fileURLToPath(new URL('../bin/read-shared-project.mjs', import.meta.url));
  const read = () => new Promise(resolve => execFile(process.execPath, [reader, '--current-assignment', '--data-dir', f.dataDir, '--task', cp.taskId],
    { windowsHide: true, timeout: 30000 }, (error, stdout, stderr) => resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr })));
  const before = await read();
  assert.equal(before.code, 0, before.stderr);
  assert.equal(JSON.parse(before.stdout).task.revision, sha('revision 7'));
  const made = await b.call('POST', '/api/brain/projects', { ask: 'Finish the saved qualification checklist using my current project decision.',
    from: { taskId: cp.taskId, revision: cp.state.revision, sha256: sha(CHECKLIST) } });
  assert.equal(made.status, 200, JSON.stringify(made.json));

  // The owner corrects his decision (revision 8): the read stops until he carries the change, then follows it.
  const corrected = 'Qualify on this Windows PC first.';
  cp.state.decisions = [{ id: 4, text: corrected, check: 'Name this PC first.' }];
  cp.state.revision = sha('revision 8');
  assert.equal((await read()).code, 1, 'not carried yet');
  const preview = (await b.call('GET', `/api/brain/projects/${made.json.project.id}/carry`)).json;
  assert.deepEqual(preview.permits.carried.map(item => item.kind), ['continuation read']);
  assert.equal((await b.call('POST', `/api/brain/projects/${made.json.project.id}/carry`, { review: preview.review })).status, 200);
  const after = await read();
  assert.equal(after.code, 0, after.stderr);
  const shown = JSON.parse(after.stdout);
  assert.deepEqual([shown.task.revision, shown.decisions.map(item => item.text), shown.draft.sha256], [sha('revision 8'), [corrected], sha(CHECKLIST)]);

  // Only the same seat, assignment and selected input: a changed grant, another seat or a revoked permit ends it.
  cp.config.continuation = { ...cp.config.continuation, assignment: 'Rewrite the checklist from scratch.' };
  cp.save();
  assert.equal((await read()).code, 1, 'a changed grant ends the carried read');
  cp.config.continuation = { ...cp.config.continuation, assignment: 'Finish the checklist under the current decision.' };
  cp.config.continuationRead = { ...permit, seat: 'seat-codex' };
  cp.save();
  assert.equal((await read()).code, 1, 'another seat');
  cp.config.continuationRead = permit;
  cp.save();
  assert.equal((await read()).code, 0, 'the same grant, seat and input read again');
  delete cp.config.continuationRead;
  cp.save();
  assert.equal((await read()).code, 1, 'a revoked permit ends it');
  // A further correction the owner has not carried is not followed.
  cp.config.continuationRead = permit;
  cp.state.decisions = [{ id: 6, text: 'Qualify on this Windows PC first, then on the laptop.', check: 'Name this PC first.' }];
  cp.state.revision = sha('revision 9');
  cp.save();
  assert.equal((await read()).code, 1, 'revision 9 is not carried');
  // Codex, RMSG-374d9d4a: a second, decision-only carry keeps the same eligible reader on the card, and the card's digest binds
  // each permit's identity, so a seat replaced under the same client sends the owner back to the card.
  const second = (await b.call('GET', `/api/brain/projects/${made.json.project.id}/carry`)).json;
  assert.deepEqual(second.permits.carried.map(item => [item.kind, item.identity.seat, item.identity.revision]), [['continuation read', 'seat-claude', sha('revision 7')]]);
  cp.config.continuationRead = { ...permit, seat: 'seat-claude-2' };
  cp.save();
  const reseated = (await b.call('GET', `/api/brain/projects/${made.json.project.id}/carry`)).json;
  assert.notEqual(reseated.review, second.review, 'another seat, another digest');
  assert.equal((await b.call('POST', `/api/brain/projects/${made.json.project.id}/carry`, { review: second.review })).json.error, 'CURRENT_PROJECT_CHANGED_REOPEN');
  cp.config.continuationRead = permit;
  cp.save();
  assert.equal((await b.call('GET', `/api/brain/projects/${made.json.project.id}/carry`)).json.review, second.review);
  assert.equal((await b.call('POST', `/api/brain/projects/${made.json.project.id}/carry`, { review: second.review })).status, 200);
  const twice = await read();
  assert.equal(twice.code, 0, twice.stderr);
  assert.deepEqual([JSON.parse(twice.stdout).task.revision, JSON.parse(twice.stdout).draft.sha256], [sha('revision 9'), sha(CHECKLIST)]);
  // A grant that no longer gives the permit's assignment is named as ending on the next card.
  cp.config.continuation = { ...cp.config.continuation, assignment: 'Rewrite the checklist from scratch.' };
  cp.state.revision = sha('revision 10');
  cp.save();
  const ending = (await b.call('GET', `/api/brain/projects/${made.json.project.id}/carry`)).json;
  assert.deepEqual([ending.permits.carried, ending.permits.ending.map(item => item.kind)], [[], ['continuation read']]);
});
