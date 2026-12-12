import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/server.js';

// SPIRALMESH no longer connects a ChatGPT plan (plan 2, Phase 1). The service has no plan routes and refuses a plan
// connection, even when a plan session is passed in as an earlier release's tests did; that session is never called.
function planStandIn() {
  const standIn = {
    connects: 0, forgets: 0, calls: 0, modelReads: 0,
    status: () => ({ connected: true, sharing: true, models: [{ id: 'fixture-plan-model' }] }),
    binding: () => '1'.repeat(64),
    async connect() { standIn.connects++; },
    async forget() { standIn.forgets++; },
    worker: {
      async listModels() { standIn.modelReads++; return { models: [{ id: 'fixture-plan-model' }], sessionBinding: '1'.repeat(64) }; },
      async call() { standIn.calls++; throw Error('Unexpected inference'); },
    },
  };
  return standIn;
}

async function open(t, options) {
  const app = await createApp({ projectWorkspace: true, log() {}, ...options });
  const { url, launchUrl } = await app.listen(0);
  t.after(() => app.close());
  const launch = await fetch(launchUrl, { redirect: 'manual' });
  const session = launch.headers.get('set-cookie').split(';')[0];
  return async (route, { body, cookie = session, key = randomUUID() } = {}) => {
    const response = await fetch(new URL(route, url), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { cookie, 'content-type': 'application/json', 'idempotency-key': key },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
}

const removed = { error: 'CHATGPT_PLAN_REMOVED',
  detail: 'SPIRALMESH no longer connects a ChatGPT plan. Connect an API key, a local model, or Codex or Claude Code in your own app under Connect AIs instead.' };

test('the service has no ChatGPT plan route and refuses a plan connection, even with a plan session passed in', async t => {
  const session = planStandIn();
  const call = await open(t, { planSession: session });
  assert.deepEqual(await call('/api/chatgpt-plan'), { status: 404, data: { error: 'NOT_FOUND' } });
  for (const route of ['/api/chatgpt-plan/connect', '/api/chatgpt-plan/forget', '/api/chatgpt-plan/models'])
    assert.deepEqual(await call(route, { body: {} }), { status: 404, data: { error: 'NOT_FOUND' } }, route);
  for (const body of [{ kind: 'chatgpt_plan', model: 'fixture-plan-model', label: 'My plan' },
    { kind: 'chatgpt_plan', model: 'fixture-plan-model', label: 'My plan', includedOnlyConfirmed: true }])
    assert.deepEqual(await call('/api/connections', { body }), { status: 403, data: removed });
  const state = (await call('/api/state')).data;
  assert.equal(Object.hasOwn(state, 'planAvailable'), false);
  assert.deepEqual(state.connections, []);
  assert.deepEqual([session.connects, session.forgets, session.modelReads, session.calls], [0, 0, 0, 0]);
});

test('offline review still refuses a plan connection before anything else', async t => {
  const session = planStandIn();
  const call = await open(t, { offlineOnly: true, planSession: session });
  assert.deepEqual(await call('/api/chatgpt-plan'), { status: 404, data: { error: 'NOT_FOUND' } });
  assert.equal((await call('/api/connections', { body: { kind: 'chatgpt_plan', model: 'fixture-plan-model', includedOnlyConfirmed: true } })).data.error, 'OFFLINE_ONLY');
  const readiness = (await call('/api/source-recovery/readiness')).data;
  assert.equal(Object.hasOwn(readiness, 'codex'), false);
  assert.equal(Object.hasOwn(readiness, 'route'), false);
  assert.deepEqual([session.connects, session.calls], [0, 0]);
});
