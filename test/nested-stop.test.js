import test from 'node:test';
import assert from 'node:assert/strict';
import { PERSON, CRITERIA, fakes, rev, setup, start } from './job_helpers.js';

test('stopping the middle job blocks child creation and resume until the owner reopens it', async () => {
  const {engine,fake} = setup();
  const {b,c} = await fakes(engine,{b:{alwaysFail:true},c:{alwaysFail:true}});
  const root = await start(engine,b,c,{caps:{maxRepairRounds:0,maxCalls:40}});
  const child = await engine.spawnChild(PERSON,root.id,{goal:'Review the opening'});
  await engine.idle();
  const grandchild = await engine.spawnChild(PERSON,child.id,{goal:'Draft a title'});
  await engine.idle();
  await engine.stop(PERSON,child.id);

  const snapshot = engine.checkpoint(child.id);
  const stopped = engine.view(grandchild.id);
  const calls = fake.calls.length;
  assert.equal(stopped.status,'stopped');
  assert.equal(engine.view(root.id).status,'needs_decision');
  for (const parent of [child,grandchild]) {
    await assert.rejects(engine.spawnChild(PERSON,parent.id,{goal:'Draft another title'}),{code:'JOB_STOPPED'});
  }
  await assert.rejects(engine.resume(PERSON,grandchild.id,rev(engine,grandchild.id)),{code:'JOB_STOPPED'});
  await engine.idle();
  assert.deepEqual(engine.checkpoint(child.id),snapshot);
  assert.deepEqual(engine.view(grandchild.id),stopped);
  assert.equal(fake.calls.length,calls);
  const sibling = await engine.spawnChild(PERSON,root.id,{goal:'Review a separate section'});
  await engine.idle();
  assert.ok(engine.view(sibling.id).attempts.length > 0);

  await engine.resume(PERSON,child.id,rev(engine,child.id));
  await engine.idle();
  assert.equal(engine.view(grandchild.id).status,'stopped');
  await engine.resume(PERSON,grandchild.id,rev(engine,grandchild.id));
  await engine.idle();
  const reopened = engine.view(grandchild.id);
  assert.ok(reopened.attempts.length > stopped.attempts.length);
  assert.equal(reopened.brakes.length,stopped.brakes.length);
  assert.deepEqual(reopened.usage,engine.view(root.id).usage);
});

test('reopening an older workspace repairs a waiting descendant beneath a stopped parent once', async () => {
  const {engine,store} = setup();
  const {c} = await fakes(engine);
  const b = await engine.addConnection(PERSON,{kind:'manual',label:'Fixture author',capabilities:['build']});
  const root = await start(engine,b,c);
  const middle = await engine.spawnChild(PERSON,root.id,{goal:'Check the title'});
  await engine.idle();
  const leaf = await engine.spawnChild(PERSON,middle.id,{goal:'Draft the subtitle'});
  await engine.idle();
  const oldLeaf = structuredClone(store.data.jobs[leaf.id]);
  assert.equal(oldLeaf.attempts.at(-1).state,'sent');
  await engine.stop(PERSON,middle.id);
  // Previous releases could leave this descendant running under the stopped parent.
  store.data.jobs[leaf.id] = oldLeaf;
  const recovered = setup({store});
  await recovered.engine.init();
  await recovered.engine.idle();
  const saved = recovered.engine.view(leaf.id);
  assert.equal(saved.status,'stopped');
  assert.equal(saved.attempts.length,oldLeaf.attempts.length);
  assert.equal(saved.brakes.at(-1).reason,'parent stopped');
  assert.equal((await recovered.engine.receipt(leaf.id)).events.filter(e=>e.type==='job.stopped').length,1);
  assert.equal(recovered.fake.calls.length,0);
  const twice = setup({store});
  await twice.engine.init();
  await twice.engine.idle();
  assert.equal((await twice.engine.receipt(leaf.id)).events.filter(e=>e.type==='job.stopped').length,1);
  assert.equal(twice.engine.view(leaf.id).attempts.length,saved.attempts.length);
  assert.deepEqual(twice.engine.checkpoint(leaf.id),recovered.engine.checkpoint(leaf.id));
});

test('three consecutive send-time refusals pause durably, refund the budget and allow an owner retry', async () => {
  const {engine,fake,store,clock} = setup();
  const {b,c} = await fakes(engine);
  const {job,card} = await engine.createJob(PERSON,{
    goal:'Write the search hint',criteria:CRITERIA,builder:b.id,checker:c.id,
    caps:{maxMinutes:5,maxCalls:10},
  });
  // A finite fixture makes the last time check disagree with preparation three times.
  // A fourth dispatch would succeed, so even a missing bound settles without spinning.
  engine.clock = () => {
    const attempts = engine.state.jobs[job.id].attempts;
    return clock() + (attempts.length <= 3 && attempts.at(-1)?.state === 'queued' ? 6 * 60_000 : 0);
  };
  await engine.consent(PERSON,job.id,{cardDigest:card.digest,...rev(engine,job.id)});
  await engine.idle();
  const paused = engine.view(job.id);
  assert.equal(paused.status,'paused');
  assert.equal(paused.blocked.reason,'DISPATCH_REFUSED');
  assert.equal(paused.blocked.detail,'the time limit passed');
  assert.equal(paused.attempts.length,3);
  assert.ok(paused.attempts.every(a=>a.state==='not_dispatched' && a.costState==='not_sent'));
  assert.equal(paused.usage.calls,0);
  assert.equal(paused.usage.heldUsd,'0.0000');
  assert.equal(fake.calls.length,0);
  const restarted = setup({store});
  await restarted.engine.init();
  await restarted.engine.idle();
  assert.equal(restarted.engine.view(job.id).status,'paused');
  assert.equal(restarted.fake.calls.length,0);
  await engine.retry(PERSON,job.id,rev(engine,job.id));
  await engine.idle();
  assert.ok(fake.calls.length > 0);
  assert.equal(engine.view(job.id).attempts.filter(a=>a.state==='not_dispatched').length,3);
});
