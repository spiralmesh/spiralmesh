import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { fakes, FAKE_KEY, PERSON, quiet, rev, setup, start } from './job_helpers.js';

test('expired consent requests renewal ahead of any time-limit extension', async () => {
  const { engine, advance, fake } = setup();
  const { b, c } = await fakes(engine, { c: { unavailable: true } });
  const job = await start(engine, b, c, { grantHours: 1, caps: { maxMinutes: 1 } });
  assert.equal(job.status, 'paused');
  // Both deadlines elapsed. Either branch makes a decision without looping or dispatching.
  advance(3_600_001);
  const calls = fake.calls.length;
  await engine.retry(PERSON, job.id, rev(engine, job.id));
  await quiet(engine);
  const current = engine.view(job.id);
  assert.deepEqual(current.decisions.filter(d => d.status === 'open').map(d => d.kind), ['renew']);
  assert.equal(fake.calls.length, calls);
});

test('a completed durable request returns its original reference on replay', async () => {
  const { engine } = setup();
  const work = { key: 'same-mutation-request', route: '/api/connections', bodyHash: 'same-payload' };
  assert.equal((await engine.claimRequest(PERSON, work)).state, 'new');
  const original = { status: 200, ref: { connectionId: 'original-result' } };
  await engine.finishRequest(PERSON, work.key, original);
  const replay = await engine.claimRequest(PERSON, work);
  assert.equal(replay.state, 'replay');
  assert.deepEqual(replay.claim.result, original);
});

test('retry refuses a checker whose review capability has been removed before dispatch', async () => {
  const { engine, fake } = setup();
  const { b, c } = await fakes(engine, { c: { unavailable: true } });
  const job = await start(engine, b, c);
  assert.equal(job.status, 'paused');
  const calls = fake.calls.length;
  engine.state.connections[c.id].capabilities = ['build'];
  await engine.retry(PERSON, job.id, rev(engine, job.id));
  await quiet(engine);
  assert.equal(engine.view(job.id).blocked?.reason, 'CONNECTION_LACKS_CAPABILITY');
  assert.equal(fake.calls.length, calls);
});

test('a saved credential in a reply stops its subtree, redacts late output and leaves the receipt readable', async () => {
  const { engine } = setup();
  const { c } = await fakes(engine);
  await engine.addConnection(PERSON, { kind: 'openai_compat', label: 'Synthetic key fixture', baseUrl: 'http://127.0.0.1:9/v1', model: 'offline', key: FAKE_KEY });
  const builder = await engine.addConnection(PERSON, { kind: 'manual', label: 'Manual fixture' });
  const root = await start(engine, builder, c);
  const child = await engine.spawnChild(PERSON, root.id, { goal: 'Prepare a kit label' });
  const sibling = await engine.spawnChild(PERSON, root.id, { goal: 'Prepare a kit index' });
  const grandchild = await engine.spawnChild(PERSON, child.id, { goal: 'Prepare label text' });
  await quiet(engine);
  async function supply(id) {
    const attempt = engine.state.jobs[id].attempts.at(-1);
    await engine.paste(PERSON, id, { attemptId: attempt.id, text: JSON.stringify({ ack: attempt.ackToken, candidate: FAKE_KEY, claims: [] }) });
    const receipt = await engine.receipt(id);
    assert.equal(receipt.attempts.at(-1).outputRedacted, true);
    assert.ok(!JSON.stringify(receipt).includes(FAKE_KEY));
  }
  await supply(child.id);
  assert.equal(engine.view(child.id).status, 'stopped');
  assert.equal(engine.view(grandchild.id).status, 'stopped');
  assert.equal(engine.view(root.id).status, 'running');
  assert.equal(engine.view(sibling.id).status, 'running');
  await supply(grandchild.id);
  assert.equal(engine.view(grandchild.id).attempts.at(-1).state, 'late');
  await supply(root.id);
  assert.equal(engine.view(root.id).status, 'stopped');
  assert.equal(engine.view(sibling.id).status, 'stopped');
});

test('changing the body under a used HTTP request key returns the conflict to the caller', async () => {
  const app = await createApp({ log: () => {} });
  try {
    const { launchUrl, url } = await app.listen(0);
    const launch = await fetch(launchUrl, { redirect: 'manual' });
    const cookie = launch.headers.get('set-cookie').split(';')[0];
    const headers = { cookie, 'content-type': 'application/json', 'idempotency-key': 'same-http-mutation-key' };
    const add = async label => {
      const response = await fetch(url + 'api/connections', {
        method: 'POST', headers,
        body: JSON.stringify({ kind: 'fake', persona: 'offline-test', label }),
      });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await add('First connection')).status, 200);
    const conflict = await add('Second connection');
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');
  } finally {
    await app.close();
  }
});
