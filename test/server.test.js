// The local service: loopback and origin checks, launch-link sign-in, idempotency, keys never returned or
// logged, and a whole job driven over HTTP with the demo stand-ins. Loopback ports the system assigns.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/server.js';
import { FAKE_KEY } from './job_helpers.js';

async function boot(opts = {}) {
  const lines = [];
  const app = await createApp({ demo: true, log: (l) => lines.push(l), ...opts });
  const { url, launchUrl, port } = await app.listen(0);
  const res = await fetch(launchUrl, { redirect: 'manual' });
  const cookie = res.headers.get('set-cookie');
  const sid = cookie.split(';')[0];
  let n = 0;
  const call = async (method, p, body, extra = {}) => {
    const headers = { cookie: sid, ...extra.headers };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = extra.key ?? `test-key-${++n}-${Date.now()}`; }
    const r = await fetch(url.replace(/\/$/, '') + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json, headers: r.headers };
  };
  return { app, url, launchUrl, port, cookie, call, lines };
}

function rawGet(port, path, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end();
  });
}

test('the launch link signs the person in with an HttpOnly, SameSite=Strict cookie; nothing else does', async () => {
  const s = await boot();
  try {
    assert.match(s.cookie, /HttpOnly/);
    assert.match(s.cookie, /SameSite=Strict/);
    assert.equal((await fetch(s.url + 'api/state')).status, 401, 'no session, no state');
    assert.equal((await fetch(s.url + 'launch?t=wrong', { redirect: 'manual' })).status, 403);
    assert.equal((await fetch(s.url + 'api/health')).status, 200);
    const page = await fetch(s.url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'; script-src 'self'/);
    assert.match((await fetch(s.url + 'app.js')).headers.get('content-type'), /javascript/);
  } finally { await s.app.close(); }
});

test('accepting or downloading a shared result requires the owner session and a connected project', async () => {
  const s = await boot();
  const accept = 'api/shared-project/accept';
  const receipt = 'api/shared-project/results/' + 'f'.repeat(64) + '/receipt';
  try {
    assert.equal((await fetch(s.url+receipt)).status,401);
    assert.equal((await fetch(s.url+accept,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401);
    assert.equal((await s.call('GET','/'+receipt)).status,404);
    assert.equal((await s.call('POST','/'+accept,{})).status,404);
    assert.equal((await s.call('POST','/'+accept,{},{headers:{origin:'https://elsewhere.invalid'}})).status,403);
  } finally { await s.app.close(); }
});

test('assigning or starting a handoff requires an owner, the exact browser origin and a request key', async () => {
  const s = await boot();
  const route = '/api/shared-project/start-handoff';
  const origin = new URL(s.url).origin;
  try {
    for (const action of [route,'/api/shared-project/assign','/api/shared-project/approve-automatic']) {
      const post = {method:'POST', headers:{origin,'content-type':'application/json'}, body:'{}'};
      assert.equal((await fetch(origin+action,post)).status,401);
      post.headers.cookie = s.cookie.split(';')[0];
      assert.equal((await (await fetch(origin+action,post)).json()).error,'IDEMPOTENCY_KEY_REQUIRED');
      for (const headers of [{}, {origin:'null'}, {origin:'http://localhost:'+s.port}, {origin:'https://example.invalid'}]) {
        const rejected = await s.call('POST',action,{}, {headers});
        assert.equal(rejected.status,403);
        assert.equal(rejected.json.error,'ORIGIN_REJECTED');
      }
      assert.equal((await s.call('GET',action)).status,404);
      assert.equal((await s.call('POST',action,{}, {headers:{origin}})).json.error,'PROJECT_NOT_CONNECTED');
    }
  } finally { await s.app.close(); }
  const offline = await boot({offlineOnly:true});
  try {
    for (const action of [route,'/api/shared-project/approve-automatic']) {
      const response = await offline.call('POST',action,{}, {headers:{origin:new URL(offline.url).origin}});
      assert.equal(response.status,403);
      assert.equal(response.json.error,'OFFLINE_ONLY');
    }
  } finally { await offline.app.close(); }
});

test('wrong Host, foreign Origin and cross-site requests are refused', async () => {
  const s = await boot();
  try {
    assert.equal(await rawGet(s.port, '/api/health', { host: 'evil.example:80' }), 421);
    assert.equal((await fetch(s.url + 'api/health', { headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await s.call('GET', '/api/state', null, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    // opening the launch link or the page from another app is a normal top-level navigation, marked cross-site
    assert.equal((await fetch(s.launchUrl, { redirect: 'manual', headers: { 'sec-fetch-site': 'cross-site' } })).status, 303);
    assert.equal((await fetch(s.url, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 200);
  } finally { await s.app.close(); }
});

test('POSTs need an idempotency key; a replay returns the first answer and a conflicting body is refused', async () => {
  const s = await boot();
  try {
    const noKey = await fetch(s.url + 'api/stop-all', { method: 'POST', headers: { cookie: s.cookie.split(';')[0], 'content-type': 'application/json' }, body: '{}' });
    assert.equal(noKey.status, 400);
    const a = await s.call('POST', '/api/connections', { kind: 'fake', label: 'Replay test', persona: 'replay-test' }, { key: 'replay-key-0001' });
    const b = await s.call('POST', '/api/connections', { kind: 'fake', label: 'Replay test', persona: 'replay-test' }, { key: 'replay-key-0001' });
    assert.equal(a.status, 200);
    assert.deepEqual(b.json, a.json);
    assert.equal(b.headers.get('idempotent-replay'), 'true');
    const c = await s.call('POST', '/api/connections', { kind: 'fake', label: 'Something else', persona: 'x' }, { key: 'replay-key-0001' });
    assert.equal(c.status, 409);
    const st = await s.call('GET', '/api/state');
    assert.equal(st.json.connections.filter((x) => x.label === 'Replay test').length, 1, 'the replay did not add a second one');
  } finally { await s.app.close(); }
});

test('a key goes in once and never comes back: not in answers, state, receipts or log lines', async () => {
  const s = await boot();
  try {
    const add = await s.call('POST', '/api/connections', { kind: 'openai_compat', label: 'Local with key', baseUrl: 'http://127.0.0.1:9/v1', model: 'm', key: FAKE_KEY });
    assert.equal(add.status, 200);
    assert.equal(add.json.hasKey, true);
    assert.ok(!JSON.stringify(add.json).includes(FAKE_KEY));
    const st = await s.call('GET', '/api/state');
    assert.ok(!JSON.stringify(st.json).includes(FAKE_KEY));
    assert.ok(!s.lines.join('\n').includes(FAKE_KEY));
    const forget = await s.call('POST', `/api/connections/${add.json.id}/forget-key`, {});
    assert.equal(forget.json.hasKey, false);
  } finally { await s.app.close(); }
});

test('a whole job over HTTP with the demo stand-ins: consent, automatic checking, receipt, verification, stop everything', async () => {
  const s = await boot();
  try {
    const st = await s.call('GET', '/api/state');
    const byLabel = (l) => st.json.connections.find((c) => c.label === l).id;
    assert.equal(st.json.connections.length, 6);
    const created = await s.call('POST', '/api/jobs', { goal: 'Write the help text for our project search page.', criteria: ['Shows "No projects match" when a search finds nothing', 'Offers "Show all projects"'], checks: [{ id: 'a', kind: 'contains', arg: 'No projects match' }, { id: 'b', kind: 'contains', arg: 'Show all projects' }], builder: byLabel('Stand-in builder'), checker: byLabel('Stand-in checker that goes offline'), backups: [byLabel('Stand-in backup')], autoContinue: true });
    assert.equal(created.status, 200);
    const job = created.json.job;
    assert.equal(created.json.card.lines.length, 6, 'a six-line consent card');
    assert.equal((await fetch(`${s.url}api/jobs/${job.id}/consent`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'agent-try-0001' }, body: JSON.stringify({ cardDigest: created.json.card.digest }) })).status, 401, 'a local program without the launch link cannot consent');
    const ok = await s.call('POST', `/api/jobs/${job.id}/consent`, { cardDigest: created.json.card.digest, expectedRevision: job.revision });
    assert.equal(ok.status, 200);
    await s.app.engine.idle();
    const v = (await s.call('GET', `/api/jobs/${job.id}`)).json;
    assert.equal(v.status, 'complete');
    assert.equal(v.handoffs.length, 1, 'the offline checker was replaced inside the consent');
    const r = await s.call('GET', `/api/jobs/${job.id}/receipt`);
    assert.match(r.headers.get('content-disposition'), /attachment/);
    const cp = (await s.call('GET', `/api/jobs/${job.id}/checkpoint`)).json;
    const ver = await s.call('POST', '/api/verify', { receipt: r.json, checkpoint: cp });
    assert.equal(ver.json.ok, true);
    assert.equal(ver.json.trusted, false);
    const bad = await s.call('POST', '/api/callback', { jobId: job.id, attemptId: v.attempts[0].id, epoch: 0, token: 'not-the-token', text: '{}' });
    assert.equal(bad.status, 403);
    const stop = await s.call('POST', '/api/stop-all', {});
    assert.equal(stop.status, 200);
  } finally { await s.app.close(); }
});
