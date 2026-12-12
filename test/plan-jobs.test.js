import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorker } from '../src/adapters/fake.js';
import { verifyReceipt } from '../src/jobs.js';
import { CHECKS, CRITERIA, PERSON, fakes, fixturePrice, quiet, rev, setup, start } from './job_helpers.js';

const PLAN = 'chatgpt_plan';
const names = ['model-a','model-b','model-c','openai/model-a-2026-03-17'];
const binding = 'a'.repeat(64);
const address = 'http://127.0.0.1:19876';
const base = {goal:'Write help text',checks:CHECKS,criteria:CRITERIA};
function controlled(options = {}) {
  const standIn = createFakeWorker();
  const session = {binding, offered:names, calls:[], paidCalls:0, limited:null, wrongModel:false};
  const worker = {
    async listModels() { return {sessionBinding:session.binding,models:session.offered.map(id => ({id}))}; },
    async call(args) {
      assert.equal(args.secret, null);
      assert.equal(args.maxOutputTokens, null);
      if (args.connection.planBinding !== session.binding) throw Object.assign(Error(), {kind:'auth_failed'});
      session.calls.push(args.connection.model);
      if (session.limited === args.connection.model) throw Object.assign(Error(), {kind:'rate_limited',status:429});
      const reply = await standIn.call({...args,connection:{...args.connection,fakeScript:{draftPerfect:true}}});
      return {...reply,model:session.wrongModel ? null : args.connection.model};
    },
  };
  const {engine,store} = setup({...options, syntheticTransport:true,
    prices:fixturePrice('openai_compat','paid',address,1,3),
    workers:{[PLAN]:worker,openai_compat:{async call(){session.paidCalls++; throw Error('unexpected API call');}}}});
  const plan = model => engine.addConnection(PERSON,{kind:PLAN,label:model,model});
  const paid = () => engine.addConnection(PERSON,{kind:'openai_compat',baseUrl:address,model:'paid'});
  return {engine,session,store,plan,paid};
}
const refusal = code => error => error.code === code;

test('only the server discovery can bind a named model and account to a plan connection', async () => {
  const {engine,session,plan} = controlled();
  await assert.rejects(plan('invented-model'),refusal('BAD_CONNECTION'));
  session.offered = [...names,'auto'];
  await assert.rejects(plan('auto'),refusal('BAD_CONNECTION'));
  for (const override of [{key:'secret-value'}, {baseUrl:address}, {planBinding:binding},
    {models:names},{sessionBinding:binding},{prices:{inputPerMTok:0}}]) {
    await assert.rejects(engine.addConnection(PERSON,{kind:PLAN,model:names[0],...override}),refusal('BAD_CONNECTION'));
  }
  session.binding = null;
  await assert.rejects(plan(names[0]),refusal('BAD_CONNECTION'));
  session.binding = binding;
  const conn = await plan(names[0]);
  assert.equal(conn.costBound,'plan');
  assert.equal(conn.hasKey,false);
  assert.equal(conn.local,false);
  assert.equal(conn.maxOutputTokens,null);
  assert.equal(engine.state.connections[conn.id].planBinding,binding);
  assert.ok(!JSON.stringify(conn).includes(binding));
  session.binding = 'b'.repeat(64);
  assert.equal((await engine.testConnection(PERSON,conn.id)).ok,false);
});

test('plan funding covers builder, checker, backups and draft revisions; canonical aliases cannot check themselves', async () => {
  const {engine,session,plan,paid} = controlled();
  const [b,c,alias] = await Promise.all([plan(names[0]),plan(names[1]),plan(names[3])]);
  const api = await paid();
  const spec = {...base,builder:b.id,checker:c.id};
  for (const choices of [{builder:api.id},{checker:api.id},{backups:[api.id]},{fundingMode:'api_key'}]) {
    await assert.rejects(engine.createJob(PERSON,{...spec,...choices}),refusal('FUNDING_MODE_MISMATCH'));
  }
  await assert.rejects(engine.createJob(PERSON,{...spec,checker:alias.id}),refusal('CHECKER_NOT_INDEPENDENT'));
  const {job} = await engine.createJob(PERSON,spec);
  const {b:fake} = await fakes(engine);
  await assert.rejects(engine.reviseDraft(PERSON,job.id,{...base,builder:api.id,checker:fake.id,...rev(engine,job.id)}),refusal('FUNDING_MODE_MISMATCH'));
  session.binding = 'b'.repeat(64);
  const other = await plan(names[1]);
  await assert.rejects(engine.createJob(PERSON,{...spec,checker:other.id}),refusal('FUNDING_MODE_MISMATCH'));
  assert.equal(session.paidCalls,0);
});

test('a limited checker pauses with its candidate and budget intact; retry continues that review after restart', async () => {
  const {engine,session,plan,paid,store} = controlled();
  const [b,c,x] = await Promise.all(names.slice(0,3).map(plan));
  session.limited = c.model;
  const paused = await start(engine,b,c,{autoContinue:true,backups:[x.id],caps:{maxCostUsd:99}});
  assert.equal(paused.status,'paused');
  assert.equal(paused.blocked.reason,'rate_limited');
  assert.equal(paused.next.action,'review');
  assert.ok(paused.current.hash);
  assert.deepEqual(session.calls,[b.model,c.model]);
  assert.equal(paused.handoffs.length,0);
  assert.equal(paused.fundingMode,PLAN);
  assert.equal(paused.limits.maxCostUsd,'0.0000');
  assert.equal(paused.billing.apiKeySpendUsd,'0.000000');
  assert.equal(paused.billing.confirmedChargeUsd,null);
  assert.equal(paused.billing.usageEstimateUsd,null);
  assert.match(paused.card.lines.join(' '),/signed-in ChatGPT plan/);
  assert.match(paused.card.lines.join(' '),/usage limit/);
  const api = await paid();
  await assert.rejects(engine.continueWith(PERSON,paused.id,{role:'checker',connectionId:api.id,...rev(engine,paused.id)}),refusal('FUNDING_MODE_MISMATCH'));
  assert.equal(session.paidCalls,0);
  const restored = controlled({store});
  await restored.engine.init();
  assert.equal(restored.engine.view(paused.id).status,'paused');
  assert.deepEqual(restored.session.calls,[]);
  await restored.engine.retry(PERSON,paused.id,rev(restored.engine,paused.id));
  await quiet(restored.engine);
  const final = restored.engine.view(paused.id);
  assert.equal(final.status,'complete');
  assert.equal(final.current.hash,paused.current.hash);
  assert.deepEqual(restored.session.calls,[c.model]);
  const receipt = await restored.engine.receipt(paused.id);
  assert.equal(receipt.grants[0].fundingMode,PLAN);
  assert.equal(receipt.acceptance.reviewerModel,c.model);
  assert.equal(receipt.acceptance.authorModel,b.model);
  assert.ok(receipt.attempts.every(a => a.reservedMicros === 0 && a.actualMicros === 0));
  assert.equal((await verifyReceipt(receipt,restored.engine.checkpoint(paused.id))).ok,true);
});

test('missing response identity pauses before applying a plan model candidate', async () => {
  const {engine,session,plan} = controlled();
  const [b,c] = await Promise.all(names.slice(0,2).map(plan));
  session.wrongModel = true;
  const job = await start(engine,b,c);
  assert.equal(job.status,'paused');
  assert.equal(job.blocked.reason,'model_unverified');
  assert.equal(job.candidates.length,0);
  assert.equal(job.acceptance,null);
});

test('changing the signed-in account pauses the old grant and does not hand work to a backup', async () => {
  const {engine,session,plan} = controlled();
  const [b,c,x] = await Promise.all(names.slice(0,3).map(plan));
  const draft = await engine.createJob(PERSON,{...base,builder:b.id,checker:c.id,backups:[x.id]});
  session.binding = 'b'.repeat(64);
  await engine.consent(PERSON,draft.job.id,{cardDigest:draft.card.digest,...rev(engine,draft.job.id)});
  await quiet(engine);
  const job = engine.view(draft.job.id);
  assert.equal(job.status,'paused');
  assert.equal(job.blocked.reason,'auth_failed');
  assert.equal(job.handoffs.length,0);
  assert.equal(job.attempts.length,1);
  assert.equal(job.attempts[0].error.kind,'auth_failed');
  assert.deepEqual(session.calls,[]);
  assert.equal(session.paidCalls,0);
});

test('child and approved handoff use the root plan grant and API spend limit', async () => {
  const {engine,session,plan,paid} = controlled();
  const [b,c,x] = await Promise.all(names.slice(0,3).map(plan));
  const api = await paid();
  session.limited = b.model;
  const parent = await start(engine,b,c,{backups:[x.id],autoContinue:true});
  assert.equal(parent.status,'paused');
  const spawned = await engine.spawnChild(PERSON,parent.id,{goal:'Finish this section',fundingMode:'api_key',builder:api.id,caps:{maxCostUsd:50}});
  await quiet(engine);
  const child = engine.view(spawned.id);
  assert.equal(child.fundingMode,PLAN);
  assert.equal(child.roles.builder.id,b.id);
  assert.equal(child.limits.maxCostUsd,'0.0000');
  assert.equal(child.blocked.reason,'rate_limited');
  await assert.rejects(engine.continueWith(PERSON,child.id,{role:'builder',connectionId:api.id,...rev(engine,child.id)}),refusal('FUNDING_MODE_MISMATCH'));
  await engine.continueWith(PERSON,child.id,{role:'builder',connectionId:x.id,...rev(engine,child.id)});
  await quiet(engine);
  assert.equal(engine.view(child.id).status,'complete');
  assert.equal(engine.view(child.id).grants[0].id,parent.grants[0].id);
  assert.equal(session.paidCalls,0);
});

test('optional local stand-in is labeled and its simulated tariff never becomes an API charge', async () => {
  const {engine,plan} = controlled();
  const b = await plan(names[0]);
  const {c} = await fakes(engine);
  const job = await start(engine,b,c);
  assert.equal(job.status,'complete');
  assert.equal(job.billing.apiKeySpendUsd,'0.000000');
  const receipt = await engine.receipt(job.id);
  assert.equal(receipt.connections.find(conn => conn.id === c.id).kind,'fake');
  assert.equal(receipt.attempts.at(-1).costState,'simulated');
  assert.equal(receipt.trust.simulated,true);
  assert.equal(receipt.acceptance.simulated,true);
  assert.match(job.summary.happening,/simulated worker/);
});
