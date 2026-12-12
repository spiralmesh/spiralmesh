import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApp } from '../src/server.js';

test('portable session refuses provider setup and protects checked artifacts outside the signed-in local browser', async () => {
  const app = await createApp({ demo:true, offlineOnly:true, log() {} });
  try {
    const {url, launchUrl} = await app.listen();
    const urlFor = p => new URL(p,url);
    const health = await (await fetch(urlFor('/api/health'))).json();
    assert.equal(health.offlineOnly,true);
    const auth = await fetch(launchUrl,{redirect:'manual'});
    const cookie = auth.headers.get('set-cookie').split(';')[0];
    const headers = {cookie,'content-type':'application/json','idempotency-key':'offline-rejection'};
    for (const connection of [{kind:'anthropic'}, {kind:'fake',key:'synthetic-test-marker'}]) {
      const reply = await fetch(urlFor('/api/connections'),{method:'POST',headers,body:JSON.stringify(connection)});
      assert.equal(reply.status,403);
      assert.equal((await reply.json()).error,'OFFLINE_ONLY');
    }
    assert.equal((await fetch(urlFor('/api/jobs/unknown/artifacts/1/download'))).status,401);
    const state = await (await fetch(urlFor('/api/state'),{headers})).json();
    assert.equal(state.standInCallsThisProcess,0);
    assert.ok(state.connections.every(c => c.simulated && !c.hasKey));
  } finally { await app.close(); }
});

test('a historical child request without a recorded child ID returns an unresolved outcome', async () => {
  const app = await createApp({ demo:true, offlineOnly:true, log() {} });
  try {
    const { url,launchUrl } = await app.listen();
    const session = await fetch(launchUrl,{redirect:'manual'});
    const cookie = session.headers.get('set-cookie').split(';')[0];
    const sid = cookie.slice(cookie.indexOf('=') + 1);
    const key = 'old-child-request';
    const route = '/api/jobs/legacy-parent/children';
    const body = JSON.stringify({goal:'Fixture child'});
    const bodyHash = createHash('sha256').update(body).digest('hex');
    await app.engine.claimRequest(sid,{key,route,bodyHash});
    await app.engine.finishRequest(sid,key,{status:200,ref:null});
    const reply = await fetch(new URL(route,url),{method:'POST',headers:{cookie,'idempotency-key':key,'content-type':'application/json'},body});
    assert.equal(reply.status,409);
    assert.equal((await reply.json()).error,'OUTCOME_UNKNOWN');
    assert.equal(Object.keys(app.engine.state.jobs).length,0);
  } finally { await app.close(); }
});
