// The release lead's decision for every builder (an attempt that changes nothing never authors an accepted
// version) binds the jobs created under it, and only those (the integration review, problem 1). A released engine let the
// Codex completion, a builder or a reviewer make a version that holds the approved files, and the receipts it exported
// keep verifying under the rule they were made with: beta.7's, which binds the Claude Code primary alone. A project job
// this release creates names the rule in its hash-chained job.created record (the cloud card's are in
// cloud-route.test.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { verifyReceipt } from '../src/jobs.js';
import { digest, sha256Hex } from '../src/canon.js';
import { projectCandidate } from '../src/project-router-v2.js';
import { DEVELOPER_FILES, DEVELOPER_REQUESTS } from '../src/developer-project.js';
import { PERSON, setup, fakes, start, rev } from './job_helpers.js';

const RULE = 'every-attempt';

async function resealed(receipt, change) {
  const altered = structuredClone(receipt);
  await change(altered);
  let prev = '0'.repeat(64);
  for (const e of altered.events) { e.prev = prev; const { hash, ...body } = e; e.hash = await digest(body); prev = e.hash; }
  altered.anchor = { count: altered.events.length, head: prev };
  delete altered.payloadDigest;
  altered.payloadDigest = await digest(altered);
  return altered;
}
const created = r => r.events.find(e => e.type === 'job.created');
const naming = rule => r => { created(r).data.approvedFilesRule = rule; };

async function project(name = 'seed', request = DEVELOPER_REQUESTS[0]) {
  const entries = await Promise.all(DEVELOPER_FILES.map(async file => [file,
    await readFile(new URL('../examples/developer-' + name + '-library/' + file, import.meta.url), 'utf8')]));
  return { projectId: 'static-project-repair', project: { files: Object.fromEntries(entries), request } };
}

// Receipts exported by the frozen 0.8.7-beta.7 engine (284b62d), stored unchanged with their checkpoints: the review's
// three cases. Each entry lists the file's sha256, the version that holds the approved files, how its author worked, and
// the refusal the every-attempt rule gives that version once the job.created record names the rule.
const legacy = {
  // The Codex card (rc-native-local-v1): the Codex completion saves the approved files back and becomes version 1, the
  // local backup repairs it, and the job is accepted. The review's logs/legacy-codex-receipt-284b62d.json, byte for byte.
  'legacy-codex-approved-receipt.json': ['08e79783c5a7c314383e83008dc362eba000d342fa9864d45aa98f60798822ba', 1, 'native build', 'NATIVE_CAPTURE'],
  // An ordinary developer job whose builder returns the approved app.js as version 1 (beta.7's projectPartial stand-in).
  'legacy-builder-approved-receipt.json': ['95afa36bc71ef08d7a52412e708de85d2d2066d0f8e70353993e64fe8afaf810', 1, 'build', 'APPROVED_FILES_AUTHORED'],
  // A failing review whose revision is the approved app.js becomes version 2, and the job completes.
  'legacy-reviewer-approved-receipt.json': ['8d7422eee98d65c8322944338fe2e01d48a46232b004dab8df877e2c32ba20f6', 2, 'review', 'APPROVED_FILES_AUTHORED'],
};

test('receipts from the released engine in which the Codex completion, a builder or a reviewer made a version of the approved files still verify', async () => {
  for (const [name, [sha256, version, author, refusal]] of Object.entries(legacy)) {
    const bytes = readFileSync(new URL('fixtures/' + name, import.meta.url));
    assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex'), sha256, name);
    const { receipt, checkpoint } = JSON.parse(bytes.toString('utf8'));
    // The class this fixture records: one version holds the approved files of its own author's packet, and the job.created
    // record names no rule.
    const approved = new Map();
    for (const a of receipt.attempts) {
      try { approved.set(a.id, await sha256Hex(projectCandidate(a.packet.project))); } catch { /* no project in its packet */ }
    }
    const held = receipt.candidates.filter(c => approved.has(c.attemptId) && c.hash === approved.get(c.attemptId));
    assert.deepEqual(held.map(c => c.version), [version], name);
    const at = receipt.attempts.find(a => a.id === held[0].attemptId);
    assert.equal((at.nativeInterruption || at.nativeEvidence ? 'native ' : '') + at.action, author, name);
    assert.deepEqual([receipt.job.status, Object.hasOwn(created(receipt).data, 'approvedFilesRule')], ['complete', false], name);
    for (const kept of [checkpoint, undefined]) {
      const verified = await verifyReceipt(structuredClone(receipt), kept);
      assert.deepEqual([verified.ok, verified.anchored], [true, Boolean(kept)], name + ': ' + JSON.stringify(verified));
    }
    assert.equal((await verifyReceipt(await resealed(receipt, () => {}))).ok, true, name + ': the resealed control verifies');
    // Named in its job.created record, the every-attempt rule refuses that version; any other name is refused outright.
    for (const [rule, reason] of [[RULE, refusal], ['claude-primary', 'APPROVED_FILES_RULE'], [null, 'APPROVED_FILES_RULE']]) {
      const result = await verifyReceipt(await resealed(receipt, naming(rule)));
      assert.deepEqual([result.ok, result.reason], [false, reason], name + ' naming ' + rule + ': ' + JSON.stringify(result));
    }
  }
});

test('a project job this release creates names the rule in its job.created record, a revised draft keeps that record, and other jobs name none', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  const spec = await project();
  // A draft revised before its approval keeps the record of its creation; the revision names no rule.
  const { job: draft } = await engine.createJob(PERSON, { ...spec, builder: b.id, checker: c.id, autoContinue: false });
  await engine.reviseDraft(PERSON, draft.id, { ...spec, builder: b.id, checker: c.id, autoContinue: false, ...rev(engine, draft.id) });
  assert.deepEqual(engine.state.jobs[draft.id].events.filter(e => ['job.created', 'job.draft_revised'].includes(e.type))
    .map(e => [e.type, e.data.approvedFilesRule]), [['job.created', RULE], ['job.draft_revised', undefined]]);
  const j = await start(engine, b, c, spec);
  assert.equal(j.status, 'complete', JSON.stringify(j.blocked));
  const receipt = await engine.receipt(j.id), checkpoint = engine.checkpoint(j.id);
  assert.equal(created(receipt).data.approvedFilesRule, RULE);
  assert.equal((await verifyReceipt(receipt, checkpoint)).ok, true);
  // The record is hash-chained like every other: a receipt stripped of it is no longer the one its checkpoint names.
  const stripped = await resealed(receipt, r => { delete created(r).data.approvedFilesRule; });
  const anchored = await verifyReceipt(stripped, checkpoint);
  assert.equal(anchored.ok, false);
  assert.match(anchored.reason, /^CHAIN_/);
  // A job with no project names no approved files and no rule.
  const { engine: plainEngine } = setup();
  const plain = await fakes(plainEngine);
  const other = await start(plainEngine, plain.b, plain.c);
  const otherReceipt = await plainEngine.receipt(other.id);
  assert.equal(Object.hasOwn(created(otherReceipt).data, 'approvedFilesRule'), false);
  assert.equal((await verifyReceipt(otherReceipt, plainEngine.checkpoint(other.id))).ok, true);
});
