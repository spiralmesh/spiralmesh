import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogDefinitionDigest, CATALOG_CHECKS } from '../src/catalog-project.js';
import { digest, sha256Hex } from '../src/canon.js';
import { verifyReceipt } from '../src/jobs.js';
import { createFakeWorker } from '../src/adapters/fake.js';
import { fakes, fixturePrice, openDecision, PERSON, quiet, rev, setup, start } from './job_helpers.js';

const project = {
  projectId: 'club-catalog',
  catalog: { emptyMessage: 'No kits found', resetLabel: 'Show all kits' },
};

test('the job checks each catalog file, retains the failed run, and accepts the separately reviewed corrected bytes', async () => {
  const { engine, store } = setup();
  const { b, c } = await fakes(engine);
  const job = await start(engine, b, c, project);
  assert.equal(job.status, 'complete');
  assert.deepEqual(job.checks, CATALOG_CHECKS);
  assert.deepEqual(job.checkRuns.map(r => r.status), ['failed', 'passed']);
  assert.deepEqual(job.checkRuns.map(r => r.execution.exitCode), [1, 0]);
  assert.deepEqual(job.checkRuns[0].results.filter(r => r.status === 'failed').map(r => r.id), ['catalog-empty', 'catalog-reset']);
  for (const [i, run] of job.checkRuns.entries()) {
    assert.equal(run.definitionDigest, await catalogDefinitionDigest());
    assert.equal(run.candidateHash, await sha256Hex(job.candidates[i].content));
    assert.equal(run.execution.fileHashes['catalog-settings.json'], run.candidateHash);
    assert.equal(run.execution.permissions.network, false);
    assert.equal(JSON.parse(run.execution.stdout).candidateHash, run.candidateHash);
  }
  assert.deepEqual(JSON.parse(job.candidates[1].content), { emptyMessage: 'No kits found', resetLabel: 'Show all kits' });
  assert.equal(job.candidates[1].connectionId, c.id);
  assert.notEqual(job.reviews[1].reviewerPrincipal, job.candidates[1].authorPrincipal);
  assert.equal(job.acceptance.checkRunId, job.checkRuns[1].id);
  assert.equal(job.acceptance.candidateHash, job.candidates[1].hash);
  const reopened = setup({ store });
  await reopened.engine.init();
  const saved = await reopened.engine.receipt(job.id);
  assert.deepEqual(saved.checkRuns, job.checkRuns);
  assert.equal((await verifyReceipt(saved, engine.checkpoint(job.id))).ok, true);
  assert.equal(reopened.fake.calls.length, 0);

  const changed = structuredClone(saved);
  changed.checkRuns[1].execution = changed.checkRuns[0].execution;
  const { payloadDigest: ignored, ...rest } = changed;
  changed.payloadDigest = await digest(rest);
  assert.equal((await verifyReceipt(changed, engine.checkpoint(job.id))).reason, 'PROJECT_RUN_EVIDENCE');

  for (const [reason, modify] of [
    ['PROJECT_RUN_INVENTORY', copy => { copy.candidates.shift(); copy.checkRuns.shift(); copy.reviews.shift(); }],
    ['PROJECT_RUN_TARGET', copy => { copy.candidates[0] = copy.candidates[1]; copy.checkRuns[0] = copy.checkRuns[1]; copy.reviews[0] = copy.reviews[1]; }],
    ['PROJECT_REVIEW_INVENTORY', copy => { copy.reviews.shift(); }],
    ['PROJECT_PROFILE', copy => { delete copy.job.projectRunner; }],
    ['ACCEPTANCE_UNSUPPORTED', copy => { copy.acceptance = null; }],
  ]) {
    const { payloadDigest, ...body } = structuredClone(saved);
    modify(body);
    const incomplete = { ...body, payloadDigest: await digest(body) };
    assert.equal((await verifyReceipt(incomplete, engine.checkpoint(job.id))).reason, reason);
  }
});

test('catalog requirements and source rows determine consent, execution, receipt, and artifact bytes', async () => {
  const packets = [];
  const standIn = createFakeWorker();
  const worker = { ...standIn, call(args) { packets.push(args.user); return standIn.call(args); } };
  const { engine } = setup({ workers: { fake: worker } });
  const { b, c } = await fakes(engine);
  const items = [{ title: 'Workshop cauldron', description: 'Customer item text' }];
  const spec = { projectId: 'club-catalog', builder: b.id, checker: c.id,
    catalog: { items, emptyMessage: 'Nothing matched', resetLabel: 'Reset search' } };
  for (const added of [{ goal: 'do something else' }, { checks: [] }, { criteria: ['contradictory criteria'] },
    { catalog: { ...spec.catalog, items: [] } }, { catalog: { ...spec.catalog, items: [{ ...items[0], code: 'unsupported' }] } }]) {
    await assert.rejects(engine.createJob(PERSON, { ...spec, ...added }), e => e.code === 'BAD_JOB');
  }
  const first = await engine.createJob(PERSON, spec);
  const correctedSource = [{ title: 'Annotated archive', description: 'Local catalog row' }];
  const draft = await engine.reviseDraft(PERSON, first.job.id, { ...spec, catalog: { ...spec.catalog, items: correctedSource },
    ...rev(engine, first.job.id) });
  assert.notEqual(first.card.digest, draft.card.digest);
  assert.ok(draft.card.lines.join(' ').includes('Nothing matched'));
  assert.ok(draft.card.lines.join(' ').includes('Reset search'));
  await assert.rejects(engine.consent(PERSON, first.job.id, { cardDigest: first.card.digest, ...rev(engine, first.job.id) }), e => e.code === 'CONSENT_MISMATCH');
  assert.equal(packets.length, 0);
  await engine.consent(PERSON, first.job.id, { cardDigest: draft.card.digest, ...rev(engine, first.job.id) });
  await quiet(engine);
  const receipt = await engine.receipt(first.job.id);
  assert.equal(receipt.job.status, 'complete');
  assert.deepEqual(receipt.job.catalogItems, correctedSource);
  assert.ok(receipt.checkRuns.every(run => run.execution.fileHashes['catalog-items.json'] === receipt.job.catalog.itemsSha256));
  const current = receipt.candidates.at(-1);
  assert.deepEqual(JSON.parse(current.content), { emptyMessage: 'Nothing matched', resetLabel: 'Reset search' });
  const files = engine.state.jobs[first.job.id].artifactSnapshots[current.version];
  assert.deepEqual(JSON.parse(files['catalog-items.json']), correctedSource);
  for (const [name, body] of Object.entries(files)) {
    assert.equal(await sha256Hex(body), receipt.checkRuns.at(-1).execution.fileHashes[name]);
  }
  assert.ok(packets.length > 0);
  for (const packet of packets) {
    assert.ok(!packet.includes('Annotated archive') && !packet.includes('Local catalog row'));
  }
  const { payloadDigest, ...mismatch } = structuredClone(receipt);
  mismatch.job.catalogItems[0].title = 'Changed item';
  assert.equal((await verifyReceipt({ ...mismatch, payloadDigest: await digest(mismatch) }, engine.checkpoint(first.job.id))).reason, 'CATALOG_SCOPE');
});

test('disagreement stays open for a person and a failed checked version can be closed unresolved', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  const job = await start(engine, b, c, { ...project, caps: { maxRepairRounds: 0 } });
  assert.equal(job.status, 'needs_decision');
  assert.equal(job.acceptance, null);
  assert.equal(job.checkRuns[0].status, 'failed');
  const decision = openDecision(job, 'disagreement');
  assert.equal(decision.candidateHash, job.candidates[0].hash);
  const closed = await engine.decide(PERSON, job.id, { decisionId: decision.id, choice: 'keep_unresolved', ...rev(engine, job.id) });
  assert.equal(closed.status, 'unresolved');
  assert.equal(closed.acceptance, null);
  assert.equal((await verifyReceipt(await engine.receipt(job.id))).ok, true);
});

test('editing an accepted catalog version keeps historical receipts and verifies the new version after review', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  const job = await start(engine, b, c, project);
  const file = job.candidates.at(-1).content;
  const same = await engine.editCandidate(PERSON, job.id, { content: file, ...rev(engine, job.id) });
  assert.equal(same.status, 'complete');
  assert.equal(same.acceptance.reviewId, job.acceptance.reviewId);
  await engine.editCandidate(PERSON, job.id, { content: file + '\n', ...rev(engine, job.id) });
  await quiet(engine);
  const receipt = await engine.receipt(job.id);
  assert.equal(receipt.acceptance.version, 3);
  assert.equal(receipt.history.at(-1).acceptance.version, 2);
  assert.equal((await verifyReceipt(receipt, engine.checkpoint(job.id))).ok, true);
});

test('a child catalog job inherits the exact project definition from the root consent', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  const root = await start(engine, b, c, { ...project, caps: { maxCalls: 1 } });
  await assert.rejects(engine.spawnChild(PERSON, root.id, { goal: 'A new unrelated task' }), e => e.code === 'BAD_JOB');
  const child = await engine.spawnChild(PERSON, root.id, {});
  await quiet(engine);
  const receipt = await engine.receipt(child.id);
  assert.equal(receipt.job.projectRunner, 'club-catalog.v1');
  assert.equal(receipt.job.checksDigest, (await engine.receipt(root.id)).job.checksDigest);
  assert.deepEqual(receipt.job.checks, CATALOG_CHECKS);
});

test('an overlapping model-pin change keeps the recorded author and reviewer tied to their own attempts', async () => {
  const builderDigest = 'sha256:' + 'a'.repeat(64);
  const checkerDigest = 'sha256:' + 'b'.repeat(64);
  const standIn = createFakeWorker();
  const local = {
    listModels: async () => ({ models: [{ id: 'builder-local', digest: builderDigest }, { id: 'checker-local', digest: checkerDigest }] }),
    async call(args) {
      const result = await standIn.call(args);
      // Another job accepted a different pin for this connection while this reply was in flight.
      args.connection.pin.digest = args.connection.model === 'builder-local' ? checkerDigest : builderDigest;
      return result;
    },
  };
  const endpoint = 'http://127.0.0.1:11434';
  const prices = { ...fixturePrice('ollama', 'builder-local', endpoint), ...fixturePrice('ollama', 'checker-local', endpoint) };
  const { engine } = setup({ workers: { ollama: local }, prices });
  const add = async (model) => {
    const c = await engine.addConnection(PERSON, { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model });
    await engine.testConnection(PERSON, c.id);
    return c;
  };
  const builder = await add('builder-local');
  const checker = await add('checker-local');
  const job = await start(engine, builder, checker, { criteria: [], checks: [] });
  assert.equal(job.status, 'complete');
  assert.equal(job.candidates[0].authorWeights, builderDigest);
  assert.equal(job.acceptance.authorDigest, builderDigest);
  assert.equal(job.acceptance.reviewerDigest, checkerDigest);
  assert.equal(job.attempts.find(a => a.action === 'review').modelDigest, checkerDigest);
  assert.equal(job.reviews[0].countsAsIndependent, true);
});
