#!/usr/bin/env node
// Rehearse the portable catalog job using local HTTP, deterministic stand-ins and the real fixed project tests.
import assert from 'node:assert/strict';
import { openLocal } from './controlled-service.mjs';
import { createHash } from 'node:crypto';
import { appendFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const siteFiles = ['index.html', 'catalog.css', 'catalog.mjs', 'catalog-page.mjs', 'catalog-settings.json', 'catalog-items.json'];
const expectedText = process.argv.includes('--reference-labels')
  ? { emptyMessage: 'No kits found', resetLabel: 'Show all kits' }
  : { emptyMessage: 'No instruments match', resetLabel: 'Show all instruments' };
const items = [
  { title: 'Brass compass', description: 'Magnetic navigation instrument' },
  { title: 'Star finder', description: 'Rotating guide to the constellations' },
];

async function waitForCompletion(client, route) {
  const deadline = Date.now() + 25_000;
  do {
    const job = await client.json(route);
    if (job.status === 'complete') return job;
    assert.equal(job.status, 'running', 'Job stopped unexpectedly: ' + JSON.stringify(job.blocked ?? job.status));
    await sleep(40);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for the corrected project and its review');
}

function checkTrail(receipt, ids, approvedDigest) {
  assert.equal(receipt.job.status, 'complete');
  assert.equal(receipt.grants.length, 1);
  assert.equal(receipt.grants[0].cardDigest, approvedDigest);
  assert.equal(receipt.trust.simulated, true);
  for (const field of ['spentUsd', 'heldUsd', 'unknownUsd', 'limitUsd']) assert.equal(Number(receipt.costs[field]), 0);
  assert.equal(receipt.costs.calls, 4);
  const [first, fixed] = receipt.candidates;
  assert.equal(receipt.candidates.length, 2);
  assert.equal(first.connectionId, ids.builder);
  assert.equal(fixed.connectionId, ids.backup);
  assert.deepEqual(JSON.parse(fixed.content), expectedText);
  for (const candidate of [first, fixed]) assert.equal(hash(candidate.content), candidate.hash);
  assert.notEqual(first.hash, fixed.hash);
  const attempts = receipt.attempts;
  assert.deepEqual(attempts.map(a => a.connectionId), [ids.builder, ids.offline, ids.backup, ids.builder]);
  assert.equal(attempts[0].id, first.attemptId);
  assert.equal(attempts[1].error.kind, 'not_sent');
  assert.equal(attempts[1].state, 'failed');
  assert.equal(attempts[2].id, fixed.attemptId);
  assert.ok(attempts.every(a => a.jobId === receipt.job.id && a.simulated));
  assert.equal(new Set(attempts.map(a => a.id)).size, attempts.length);
  assert.equal(receipt.handoffs.length, 1);
  const handoff = receipt.handoffs[0];
  assert.equal(handoff.from, ids.offline);
  assert.equal(handoff.to, ids.backup);
  assert.equal(handoff.attemptId, attempts[2].id);
  assert.equal(handoff.packetHash, attempts[2].packetHash);
  for (const field of ['sent','acknowledged','executed','checked','accepted']) assert.ok(handoff.states[field], field);
  assert.equal(receipt.reviews.length, 2);
  for (const [index, review] of receipt.reviews.entries()) {
    assert.equal(review.candidateHash, receipt.candidates[index].hash);
    assert.notEqual(review.reviewerPrincipal, receipt.candidates[index].authorPrincipal);
    assert.equal(review.attemptId, attempts[index + 2].id);
  }
  assert.deepEqual(receipt.reviews.map(review => review.verdict), ['fail', 'pass']);
  assert.equal(receipt.acceptance.candidateHash, fixed.hash);
  assert.equal(receipt.acceptance.reviewer, attempts[3].principalId);
  assert.equal(receipt.acceptance.author, attempts[2].principalId);
  assert.equal(receipt.acceptance.serverChecksRun, 3);
  assert.equal(receipt.acceptance.exception, false);
  assert.equal(receipt.checkRuns.length, 2);
  const [failed, passed] = receipt.checkRuns;
  assert.equal(failed.execution.exitCode, 1);
  assert.deepEqual(failed.results.filter(r => r.status === 'failed').map(r => r.id), ['catalog-empty', 'catalog-reset']);
  assert.equal(passed.execution.exitCode, 0);
  assert.equal(passed.results.filter(r => r.status === 'passed').length, 3);
  for (const [i, run] of receipt.checkRuns.entries()) {
    assert.equal(run.execution.candidateHash, receipt.candidates[i].hash);
    assert.equal(run.execution.definitionDigest, receipt.job.checksDigest);
    assert.equal(run.execution.permissions.network, false);
    assert.equal(run.execution.permissions.write, false);
    assert.equal(run.execution.permissions.subprocess, false);
  }
}

async function snapshot(client, route, checkpoint) {
  const receiptBytes = Buffer.from(await (await client.request(route + '/receipt')).arrayBuffer());
  const receipt = JSON.parse(receiptBytes.toString('utf8'));
  const anchor = await client.json(route + '/checkpoint');
  if (checkpoint) assert.deepEqual(anchor, checkpoint);
  const verification = await client.json('/api/verify', { receipt, checkpoint: checkpoint ?? anchor });
  assert.ok(verification.ok && verification.anchored, JSON.stringify(verification));
  const artifactRoute = route + '/artifacts/' + receipt.acceptance.version + '/';
  const files = {};
  const finalRun = receipt.checkRuns.find(run => run.id === receipt.acceptance.checkRunId);
  for (const name of siteFiles) {
    const bytes = Buffer.from(await (await client.request(artifactRoute + name)).arrayBuffer());
    assert.equal(hash(bytes), finalRun.execution.fileHashes[name], 'served file ' + name);
    files[name] = bytes;
  }
  const zip = Buffer.from(await (await client.request(artifactRoute + 'download')).arrayBuffer());
  assert.equal(zip.readUInt32LE(0), 0x04034b50, 'ZIP signature');
  return { receipt, receiptBytes, checkpoint: anchor, verification, files, zip };
}

async function run(out) {
  await mkdir(out, { recursive: true });
  assert.ok((await lstat(out)).isDirectory() && !(await readdir(out)).length, 'Choose an empty output directory');
  const temporaryRoot = await realpath(tmpdir());
  const dataDir = await mkdtemp(path.join(temporaryRoot, 'sm-verify-journey-'));
  let service;
  try {
    service = await openLocal(dataDir);
    const state = await service.json('/api/state');
    assert.equal(state.offlineOnly, true);
    const id = label => { const item = state.connections.find(c => c.label === label); assert.ok(item, label); return item.id; };
    const ids = { builder: id('Stand-in builder'), offline: id('Stand-in checker that goes offline'), backup: id('Stand-in backup') };
    const spec = {
      projectId: 'club-catalog', catalog: { items, emptyMessage: 'Nothing in the catalog', resetLabel: 'Reset' },
      builder: ids.builder, checker: ids.offline, backups: [ids.backup], autoContinue: true, saveLessons: false,
      caps: { maxCalls: 6, maxCostUsd: 0, maxMinutes: 3, maxRepairRounds: 2 },
    };
    const initial = await service.json('/api/jobs', spec);
    const route = '/api/jobs/' + initial.job.id;
    const revised = await service.json(route + '/revise-draft', {
      ...spec, catalog: { items, ...expectedText }, expectedRevision: initial.job.revision,
    });
    const goal = revised.job.goal;
    assert.equal(revised.job.id, initial.job.id);
    assert.notEqual(revised.card.digest, initial.card.digest);
    const stale = await service.json(route + '/consent', { cardDigest: initial.card.digest, expectedRevision: revised.job.revision }, 409);
    assert.equal(stale.error, 'CONSENT_MISMATCH');
    assert.equal((await service.json('/api/state')).standInCallsThisProcess, 0);
    await service.json(route + '/consent', { cardDigest: revised.card.digest, expectedRevision: revised.job.revision });
    await waitForCompletion(service, route);
    const original = await snapshot(service, route);
    checkTrail(original.receipt, ids, revised.card.digest);
    assert.deepEqual(JSON.parse(original.files['catalog-items.json']), items);
    assert.deepEqual(original.receipt.job.catalogItems, items);
    const priorCalls = (await service.json('/api/state')).standInCallsThisProcess;
    assert.equal(priorCalls, original.receipt.attempts.length);

    const firstPid = service.pid;
    await service.close();
    service = null;
    // Use a private copy of the same application with a changed website template.
    // An old accepted download must still contain the bytes checked before this change.
    const upgraded = path.join(dataDir, 'template-upgrade');
    const root = fileURLToPath(new URL('../', import.meta.url));
    for (const part of ['src', 'bin', 'ui', 'examples', 'package.json']) {
      await cp(path.join(root, part), path.join(upgraded, part), { recursive: true });
    }
    const css = path.join(upgraded, 'examples', 'club-catalog', 'catalog.css');
    await appendFile(css, '\n/* Different installed template for the restart check. */\n');
    const updatedTemplateHash = hash(await readFile(css));
    assert.notEqual(updatedTemplateHash, hash(original.files['catalog.css']));
    service = await openLocal(dataDir, path.join(upgraded, 'bin', 'spiralmesh.mjs'));
    assert.notEqual(service.pid, firstPid, 'fresh service process');
    assert.equal((await service.json(route)).status, 'complete');
    const reopened = await snapshot(service, route, original.checkpoint);
    assert.deepEqual(original.receiptBytes, reopened.receiptBytes, 'all receipt bytes, including snapshot timestamp and covering digest');
    assert.deepEqual(reopened.zip, original.zip);
    assert.deepEqual(reopened.files, original.files);
    const reopenedCalls = (await service.json('/api/state')).standInCallsThisProcess;
    assert.equal(reopenedCalls, 0, 'receipt and website reopen without another worker call');

    const site = path.join(out, 'website');
    await mkdir(site);
    for (const [name, bytes] of Object.entries(original.files)) await writeFile(path.join(site, name), bytes, { flag: 'wx' });
    const data = value => JSON.stringify(value, null, 2) + '\n';
    const receiptFile = original.receiptBytes;
    const checkpointFile = data(original.checkpoint);
    const summary = {
      jobId: initial.job.id, goal, outcome: 'passed', runtime: process.version,
      agents: 'Local deterministic stand-ins', modelCostUsd: 0,
      approval: { oldCard: initial.card.digest, rejected: stale.error, acceptedCard: revised.card.digest, grants: 1 },
      attempts: original.receipt.attempts.map(a => ({ id: a.id, role: a.role, action: a.action,
        connection: a.connectionLabel, state: a.state, error: a.error?.kind ?? null, packetHash: a.packetHash })),
      checks: original.receipt.checkRuns.map(run => ({ version: run.version, candidateHash: run.candidateHash,
        exitCode: run.execution.exitCode, results: run.results.map(({ id, status }) => ({ id, status })) })),
      accepted: original.receipt.acceptance,
      restart: { firstPid, reopenedPid: service.pid, sameJob: true, sameReceiptBytes: true, sameWebsiteBytes: true,
        templateUpgrade: { file: 'catalog.css', oldSha256: hash(original.files['catalog.css']),
          installedSha256: updatedTemplateHash, reopenedSha256: hash(reopened.files['catalog.css']) },
        originalReceiptSha256: hash(original.receiptBytes), reopenedReceiptSha256: hash(reopened.receiptBytes),
        previousWorkerCalls: priorCalls, additionalWorkerCalls: reopenedCalls },
      checkpoint: original.checkpoint, receiptSha256: hash(receiptFile), checkpointSha256: hash(checkpointFile),
      websiteZipSha256: hash(original.zip), websiteFiles: Object.fromEntries(Object.entries(original.files).map(([name, bytes]) => [name, hash(bytes)])),
    };
    for (const [name, bytes] of Object.entries({ 'receipt.json': receiptFile, 'checkpoint.json': checkpointFile,
      'website.zip': original.zip, 'summary.json': data(summary) })) await writeFile(path.join(out, name), bytes, { flag: 'wx' });
    console.log('PASS: stale consent refused; one approved job; checker handoff; catalog fixed and independently checked; restart added zero calls.');
    console.log('Receipt, checkpoint, summary and website: ' + out);
  } finally {
    if (service) await service.close();
    const target = await realpath(dataDir);
    assert.equal(path.dirname(target), temporaryRoot);
    assert.match(path.basename(target), /^sm-verify-journey-/);
    await rm(target, { recursive: true });
  }
}

try {
  const args = process.argv.slice(2).filter(arg => arg !== '--reference-labels');
  if (args.length && !(args.length === 2 && args[0] === '--out' && args[1])) throw new Error('Usage: node bin/verify-journey.mjs [--out EMPTY_DIRECTORY]');
  const out = args.length ? path.resolve(args[1]) : await mkdtemp(path.join(await realpath(tmpdir()), 'spiralmesh-journey-result-'));
  await run(out);
} catch (error) {
  console.error('Journey did not pass: ' + (error.stack || error.message));
  process.exitCode = 1;
}
