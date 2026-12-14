// Route (ii) for SPIRALMESH Beta 1, candidate 4, stage 2 (THE_BRIDGE's item 4): what src/server.js does for it. In Beta 1
// the server gives the Shared Brain runner no Codex launcher, so Codex works in a chat in the person's own Codex app (the
// codex-app route) and SPIRALMESH starts no Codex process; the Shared Brain view says which route Codex works on; and the
// owner's route POST /api/brain/codex-folder makes the SPIRALMESH Codex folder. No AI runs here: no Codex or Claude Code
// program is started, and the profile folder is always a temporary folder, never the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { codexWorkProject, connectorPaths } from '../src/connector-setup.js';

const ROUTE = '/api/brain/codex-folder';

// One cleanup list per test, run last in, first out (node:test runs its after hooks in the order they were added).
function cleanup(t) {
  const jobs = [];
  t.after(async () => { for (const job of jobs.reverse()) await job(); });
  return job => jobs.push(job);
}
function temp(later, prefix = 'codex-app-server-') {
  const parent = path.resolve(tmpdir());
  const dir = mkdtempSync(path.join(parent, prefix));
  later(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Every file under a folder, at any depth.
const filesUnder = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : entry.isFile() ? [path.join(dir, entry.name)] : []);

async function until(check, reason, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

// A Beta 1 workspace and the owner's calls: his session and this page's origin, unless a test asks otherwise (origin null
// sends none), and a fresh request key unless a test names one.
async function boot(later, extra) {
  const app = await createApp({ demo: true, log: () => {}, beta1: true, openClaudeWindow: async () => {}, workWaitMs: 150, ...extra });
  later(() => app.close());
  const { url, launchUrl, port } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body, { origin = base, key } = {}) => {
    const headers = { cookie: sid, ...(origin === null ? {} : { origin }) };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = key ?? `codex-app-server-${++n}-${Date.now()}`; }
    const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json, headers: r.headers };
  };
  return { app, base, port, sid, call };
}

// A one-task plan for Codex, with Claude Code as its backup, approved once by the owner.
async function approveCodexTask(call, ask = 'Write a packing list for a weekend trip') {
  const made = await call('POST', '/api/brain/projects', { ask });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  const id = made.json.project.id;
  const goal = (await call('GET', '/api/brain')).json.goal;
  const revised = await call('POST', `/api/brain/projects/${id}/plan`, { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256,
    tasks: [{ id: 'T1', role: 'work', ai: 'codex', backup: 'claude', title: 'Write the list', reason: 'Codex writes the list.',
      checks: ['It names every item once.'] }], leftOut: [], unchecked: ['T1'] });
  assert.equal(revised.status, 200, JSON.stringify(revised.json));
  const approved = await call('POST', `/api/brain/projects/${id}/approve`, { revision: revised.json.plan.revision, sha256: revised.json.plan.sha256 });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  return id;
}

test('Route (ii) server: Beta 1 gives the Shared Brain runner no Codex launcher, so the view says codex-app and a Codex task waits for a Codex chat; a test that passes a Codex launcher stays on codex-exec', async t => {
  const later = cleanup(t);
  const profile = temp(later, 'codex-app-profile-');
  const b = await boot(later, { dataDir: temp(later), profileDir: profile });
  // Beta 1.1 (R3): the view also says whether the workspace runs with the developer option for the Claude Code ring.
  assert.deepEqual((await b.call('GET', '/api/brain')).json.live, { claudeWindows: 0, claudeRingWindows: 0, claudeUnheld: [], codexRunning: 0, codexRoute: 'codex-app', claudeRing: false, claudePending: null });
  // Ruling 2: on the codex-app route the view names the SPIRALMESH Codex folder before the owner presses its button.
  assert.deepEqual((await b.call('GET', '/api/brain')).json.codexFolder, { folder: path.join(profile, 'SPIRALMESH Codex'), exists: false, ready: false });
  // A Codex task is handed over on the codex-app route and waits there: nothing starts Codex.
  const id = await approveCodexTask(b.call);
  await until(async () => (await b.call('GET', `/api/brain/projects/${id}`)).json.work.tasks[0].state === 'dispatched', 'Task 1 was not handed over.');
  await sleep(300);
  const view = (await b.call('GET', `/api/brain/projects/${id}`)).json;
  assert.deepEqual([view.work.tasks[0].ai, view.work.tasks[0].state, view.work.tasks[0].dispatch.route, view.work.tasks[0].dispatch.state],
    ['codex', 'dispatched', 'codex-app', 'reserved']);
  assert.deepEqual([view.live.codexRoute, view.live.codexRunning], ['codex-app', 0]);
  assert.equal((await b.call('GET', '/api/brain')).json.live.codexRoute, 'codex-app');

  // Control: the tests and journeys that pass a stand-in Codex launcher (prepareCodexWork) keep the codex-exec route. This
  // stand-in starts nothing, and no task asks for it here.
  const asked = [];
  const exec = await boot(later, { dataDir: temp(later), profileDir: profile, prepareCodexWork: async options => {
    asked.push(options);
    throw Object.assign(Error('stand-in'), { code: 'CODEX_PREFLIGHT_FAILED' });
  } });
  assert.equal((await exec.call('GET', '/api/brain')).json.live.codexRoute, 'codex-exec');
  assert.equal((await exec.call('GET', '/api/brain')).json.codexFolder, null, 'no Codex folder on the codex-exec route');
  assert.deepEqual(asked, []);
  // A review window has no runner, so its view has no live state.
  const review = await boot(later, { dataDir: temp(later), offlineOnly: true, profileDir: profile });
  assert.equal((await review.call('GET', '/api/brain')).json.live, null);
  assert.equal((await review.call('GET', '/api/brain')).json.codexFolder, null);
});

test('Route (ii) server: POST /api/brain/codex-folder needs the owner\'s session, this page\'s origin, a request key and {confirmed:true}; it makes the SPIRALMESH Codex folder once, and the same file again is fine', async t => {
  const later = cleanup(t);
  const dataDir = temp(later);
  const profile = temp(later, 'codex-app-profile-');
  const b = await boot(later, { dataDir, profileDir: profile });
  const folder = path.join(profile, 'SPIRALMESH Codex');
  const project = codexWorkProject(connectorPaths({ dataDir, home: profile }));
  const post = headers => fetch(b.base + ROUTE, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{"confirmed":true}' });
  const shown = async () => (await b.call('GET', '/api/brain')).json.codexFolder;
  // Ruling 2: the owner sees the folder's path before he presses the button, and that it does not exist yet.
  assert.deepEqual(await shown(), { folder, exists: false, ready: false });

  // No session: refused before anything else.
  const bare = await post({ origin: b.base, 'idempotency-key': 'codex-folder-bare' });
  assert.deepEqual([bare.status, (await bare.json()).error], [401, 'NOT_A_PERSON']);
  // Another origin, or none: refused.
  for (const origin of [null, 'http://localhost:' + b.port, 'https://example.invalid', 'null']) {
    const other = await b.call('POST', ROUTE, { confirmed: true }, { origin });
    assert.deepEqual([other.status, other.json.error], [403, 'ORIGIN_REJECTED'], String(origin));
  }
  // No request key: refused.
  const keyless = await post({ cookie: b.sid, origin: b.base });
  assert.deepEqual([keyless.status, (await keyless.json()).error], [400, 'IDEMPOTENCY_KEY_REQUIRED']);
  // Not confirmed, or anything beside the confirmation: refused, and nothing is written.
  for (const body of [{}, { confirmed: false }, { confirmed: 'true' }, { confirmed: true, folder: 'C:\\elsewhere' }, [true], 'confirmed']) {
    const refused = await b.call('POST', ROUTE, body);
    assert.deepEqual([refused.status, refused.json], [400, { error: 'SETUP_CONSENT' }], JSON.stringify(body));
  }
  assert.deepEqual(readdirSync(profile), []);

  // Confirmed: one new folder with one file, the setup's exact text. This workspace's data folder is not the default one, so
  // the file names the flag form of the work bridge with that folder.
  const made = await b.call('POST', ROUTE, { confirmed: true }, { key: 'codex-folder-first' });
  assert.deepEqual([made.status, made.json], [200, { folder, made: true }]);
  assert.deepEqual(readdirSync(profile), ['SPIRALMESH Codex']);
  assert.deepEqual(readdirSync(folder), ['.codex']);
  assert.equal(readFileSync(project.filename, 'utf8'), project.body);
  assert.deepEqual(project.args.slice(1), ['--brain-work-app', '--client', 'codex', '--data-dir', dataDir]);
  assert.deepEqual(await shown(), { folder, exists: true, ready: true });
  // The same request again (the same key) gives the first answer, with the folder worked out again, and makes nothing; a
  // new request finds the same file there.
  const replay = await b.call('POST', ROUTE, { confirmed: true }, { key: 'codex-folder-first' });
  assert.deepEqual([replay.status, replay.json, replay.headers.get('idempotent-replay')], [200, { folder, made: true }, 'true']);
  const again = await b.call('POST', ROUTE, { confirmed: true });
  assert.deepEqual([again.status, again.json], [200, { folder, made: false }]);
  assert.equal(readFileSync(project.filename, 'utf8'), project.body);
  // A different file there is never changed: refused with its own code, and its text is not shown.
  writeFileSync(project.filename, 'the person changed this file\n');
  const different = await b.call('POST', ROUTE, { confirmed: true }, { key: 'codex-folder-different' });
  assert.deepEqual([different.status, different.json.error], [409, 'CODEX_FOLDER_FILE_DIFFERENT']);
  assert.doesNotMatch(different.json.detail, /the person changed/);
  assert.equal(readFileSync(project.filename, 'utf8'), 'the person changed this file\n');
  assert.deepEqual(await shown(), { folder, exists: true, ready: false }, 'a different file there is not this build\'s folder');
  // Ruling 2: the record of each request keeps only whether the folder was made, never the folder's path, which holds the
  // Windows account name (here the temporary profile folder's name stands for it). Tally's ruling F5: this scan runs after
  // the refused request too, whose answer names the path, so its record is covered. Both records are on disk.
  const stored = filesUnder(dataDir).map(file => readFileSync(file));
  assert.ok(stored.some(bytes => bytes.includes('codex-folder-first')), 'the request record is on disk');
  assert.ok(stored.some(bytes => bytes.includes('codex-folder-different')), 'the refused request\'s record is on disk');
  assert.equal(stored.some(bytes => bytes.includes(path.basename(profile))), false, 'no file in the data folder holds the folder path');

  // A review window runs no work, so it makes no folder.
  const elsewhere = temp(later, 'codex-app-profile-');
  const review = await boot(later, { dataDir: temp(later), offlineOnly: true, profileDir: elsewhere });
  const none = await review.call('POST', ROUTE, { confirmed: true });
  assert.deepEqual([none.status, none.json.error], [404, 'WORK_NOT_OPEN']);
  assert.deepEqual(readdirSync(elsewhere), []);
});
