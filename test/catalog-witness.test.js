import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';
import { createFakeWorker } from '../src/adapters/fake.js';
import { witnessCaps, witnessModels } from '../src/catalog-witness.js';

const items = [{title:'Framed lithograph', description:'Shelf W14, arts collection'}];
const catalog = {items, emptyMessage:'No artwork found', resetLabel:'List each work'};
const fixtureKey = 'test-only-attended-worker-fixture';

async function fixture(t, unavailable = false) {
  const calls = [];
  const worker = createFakeWorker();
  const transport = {
    async call(args) {
      assert.equal(args.connection.baseUrl, 'https://api.anthropic.com');
      assert.ok(Object.values(witnessModels).includes(args.connection.model));
      assert.equal(args.secret, fixtureKey);
      assert.equal(args.timeoutMs, 30_000);
      assert.equal(args.maxOutputTokens, 1024);
      calls.push(args.connection.model);
      if (unavailable) throw Object.assign(new Error('Fixture unavailable'), {kind:'not_sent'});
      return worker.call(args);
    },
  };
  const store = new MemoryStore();
  const app = await createApp({witnessKey:fixtureKey, workers:{anthropic:transport}, store, log:() => {}});
  const {url, launchUrl} = await app.listen();
  t.after(() => app.close());
  const session = await fetch(launchUrl, {redirect:'manual'});
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const get = async route => (await fetch(new URL(route,url), {headers:{cookie}})).json();
  let seq = 0;
  const post = async (route, body, key = 'witness-test-' + ++seq) => {
    const response = await fetch(new URL(route,url), {method:'POST', headers:{cookie,
      'content-type':'application/json','idempotency-key':key}, body:JSON.stringify(body)});
    return {status:response.status, data:await response.json(), replay:response.headers.get('idempotent-replay')};
  };
  const state = await get('/api/state');
  const {builder, checker, caps} = state.catalogWitness;
  assert.deepEqual(caps, {maxCalls:4, maxMinutes:5, maxRepairRounds:1, maxCostUsd:0.10});
  assert.ok(!JSON.stringify(state).includes(fixtureKey));
  return {app, store, calls, get, post, draft:{projectId:'club-catalog', catalog, builder, checker, caps,
    backups:[], carryForward:[], saveLessons:false, autoContinue:false}};
}

test('the attended card only accepts the supported catalog task and fixed worker and cost envelope', async t => {
  const {post, draft, calls, get} = await fixture(t);
  for (const changes of [
    {projectId:'other'}, {builder:draft.checker}, {checker:draft.builder},
    {backups:[draft.checker]}, {saveLessons:true}, {autoContinue:true}, {carryForward:['old-note']},
    {caps:{...witnessCaps,maxCostUsd:1}}, {caps:{...witnessCaps,maxCalls:40}},
    {goal:'A different task'}, {criteria:['Different expected result']}, {checks:[]},
    {grantHours:100}, {caps:{...witnessCaps,extraPermission:true}},
  ]) {
    const res = await post('/api/jobs', {...draft,...changes});
    assert.equal(res.status, 400, 'Refuse unsupported input: ' + Object.keys(changes).join(','));
  }
  assert.equal((await get('/api/state')).jobs.length, 0);
  const created = await post('/api/jobs',draft);
  assert.equal(created.status, 200);
  const job = created.data.job;
  const changed = await post('/api/jobs/' + job.id + '/revise-draft', {...draft, expectedRevision:job.revision, criteria:['Different label']});
  assert.equal(changed.status, 400);
  assert.equal((await get('/api/jobs/' + job.id)).revision, job.revision);
  assert.equal(calls.length, 0);
});

test('attended draft creation, approval replay and completion consume only one catalog job', async t => {
  const {app, store, post, draft, calls, get} = await fixture(t);
  const keys = ['witness-race-first','witness-race-second'];
  const results = await Promise.all(keys.map(key => post('/api/jobs',draft,key)));
  assert.deepEqual(results.map(x => x.status).sort(), [200,409]);
  const i = results.findIndex(x => x.status === 200);
  const {job,card} = results[i].data;
  const createReplay = await post('/api/jobs',draft,keys[i]);
  assert.equal(createReplay.data.job.id, job.id);
  assert.equal(createReplay.replay,'true');
  assert.deepEqual(calls, []);
  assert.ok(card.lines.join(' ').includes(catalog.emptyMessage));
  const base = '/api/jobs/' + job.id;
  const consent = {expectedRevision:job.revision, cardDigest:card.digest};
  const approved = await post(base + '/consent',consent,'witness-consent-once');
  assert.equal(approved.status, 200);
  await app.engine.idle();
  assert.deepEqual(calls,[witnessModels.builder,witnessModels.checker,witnessModels.builder]);
  const receipt = await get(base + '/receipt');
  assert.equal(receipt.job.status,'complete');
  assert.equal(receipt.costs.calls,calls.length);
  assert.equal(Number(receipt.costs.limitUsd),0.10);
  assert.ok(Number(receipt.costs.spentUsd) <= 0.10);
  assert.ok(!JSON.stringify(receipt).includes(fixtureKey));
  assert.ok(!receipt.attempts.some(at => JSON.stringify(at.packet).includes(items[0].description)));
  const consentReplay = await post(base + '/consent',consent,'witness-consent-once');
  assert.equal(consentReplay.replay,'true');
  assert.equal((await post('/api/jobs',draft)).status,409);
  assert.equal((await post(base + '/children',{goal:'More work'})).status,403);
  assert.equal((await post(base + '/retry',{})).status,403);
  const checkpoint = await get(base + '/checkpoint');
  assert.equal((await post('/api/verify',{receipt,checkpoint})).data.ok,true);
  assert.equal((await get(base + '/receipt')).payloadDigest, receipt.payloadDigest);
  assert.equal(calls.length,3);
  const saves = store.saves;
  await assert.rejects(createApp({witnessKey:fixtureKey,workers:{},store}), /fresh|used|dedicated/i);
  assert.equal(store.saves,saves,'a refused attended reopen must leave the previous run intact');
});

test('an unavailable attended worker permits stop and receipt retrieval without retry, scope expansion or more work', async t => {
  const {app, post, draft, calls, get} = await fixture(t,true);
  const {job,card} = (await post('/api/jobs',draft)).data;
  const base = '/api/jobs/' + job.id;
  await post(base + '/consent',{cardDigest:card.digest,expectedRevision:job.revision});
  await app.engine.idle();
  assert.equal((await get(base)).status,'paused');
  for (const [route, body] of [[base + '/retry',{}],[base + '/resume',{}],[base + '/children',{}],
    [base + '/continue',{}],[base + '/decide',{choice:'raise'}],[base + '/decide',{choice:'one_more_round'}],
    ['/api/connections',{}],['/api/callback',{}]]) {
    assert.equal((await post(route,body)).status,403,route);
  }
  assert.equal((await post(base + '/stop',{})).status,200);
  const r = await get(base + '/receipt');
  assert.equal(r.job.status,'stopped');
  assert.equal(Number(r.costs.spentUsd),0);
  assert.deepEqual(calls,[witnessModels.builder]);
  assert.equal((await post('/api/jobs',draft)).status,409);
});

test('the attended CLI requires the private key and refuses reuse of its reserved directory', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(),'spiralmesh-witness-'));
  const cli = fileURLToPath(new URL('../bin/spiralmesh.mjs',import.meta.url));
  const env = process.env.SystemRoot ? {SystemRoot:process.env.SystemRoot} : {};
  const invoke = env => spawnSync(process.execPath,[cli,'--attended-catalog'],{cwd,env,encoding:'utf8',timeout:5000,windowsHide:true});
  try {
    const missing = invoke(env);
    assert.equal(missing.status,1);
    assert.match(missing.stderr,/provider key/i);
    await mkdir(path.join(cwd,'.spiralmesh-attended-catalog'));
    const used = invoke({...env, SPIRALMESH_ANTHROPIC_KEY:fixtureKey});
    assert.equal(used.status,1);
    assert.match(used.stderr,/exist|reserved|used/i);
    assert.ok(!used.stderr.includes(fixtureKey));
  } finally {
    await rm(cwd,{recursive:true,force:true});
  }
});
