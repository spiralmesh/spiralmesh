// Offline witness. A builder delivers titles-only behavior before the owner chooses it.
import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createFakeWorker} from '../src/adapters/fake.js';
import {DEVELOPER_REQUESTS, DEVELOPER_FILES, developerStandInPatch} from '../src/developer-project.js';
import {verifyReceipt} from '../src/jobs.js';
import {fakes, NOT_PERSON, openDecision, PERSON, quiet, rev, setup, start} from '../test/job_helpers.js';

export async function requirementChangeWitness(out) {
  const [original, revised] = DEVELOPER_REQUESTS;
  const files = Object.fromEntries(await Promise.all(DEVELOPER_FILES.map(async name => [
    name, await readFile(new URL('../examples/developer-seed-library/'+name,import.meta.url),'utf8')
  ])));
  const fake = createFakeWorker();
  const underlying = fake.call;
  fake.call = async input => {
    const packet = JSON.parse(input.user.slice(input.user.indexOf('{')));
    const reply = await underlying(input);
    const output = JSON.parse(reply.text);
    const titlesOnly = developerStandInPatch({files,request:revised});
    if (packet.next.action !== 'review') output.candidate = titlesOnly;
    else if (output.verdict === 'fail') output.revised_candidate = titlesOnly;
    if (fake.calls.length === 1) reply.usage = null;
    return {...reply,text:JSON.stringify(output)};
  };
  const {engine,store} = setup({workers:{fake}});
  const {b,c} = await fakes(engine);
  const first = await start(engine,b,c,{projectId:'static-project-repair',project:{files,request:original},
    caps:{maxRepairRounds:2,maxCostUsd:1,maxMinutes:8,maxCalls:12}});
  const d = openDecision(first,'disagreement');
  assert.ok(d);
  assert.equal(first.usage.repairRounds,2);
  assert.ok(Number(first.billing.unknownLiabilityUsd)>0);
  assert.ok(Number(first.billing.usageEstimateUsd)>0);
  assert.ok(first.checkRuns.some(run=>run.status==='failed'));
  const before = await engine.receipt(first.id);
  const action = {decisionId:d.id,request:revised,...rev(engine,first.id)};
  await assert.rejects(engine.previewRequirement(NOT_PERSON,first.id,action),e=>e.code==='NOT_A_PERSON');
  const proposal = await engine.previewRequirement(PERSON,first.id,action);
  assert.deepEqual(proposal.usage,first.usage);
  assert.deepEqual(proposal.grants,first.grants);
  assert.equal(proposal.goal,original);
  const card = openDecision(proposal).requirementCard;
  assert.ok(card.lines.some(line=>line.includes('2 of 2 repair rounds')));
  assert.ok(card.lines.some(line=>line.includes('New requirement: '+revised)));
  const input = {decisionId:d.id,choice:'change_requirement',...rev(engine,first.id)};
  for (const stale of [undefined,first.card.digest]) {
    await assert.rejects(engine.decide(PERSON,first.id,{...input,cardDigest:stale}),e=>e.code==='CONSENT_MISMATCH');
  }
  assert.equal(engine.view(first.id).decisions.at(-1).status,'open');
  assert.equal(fake.calls.length,first.usage.calls);
  await engine.decide(PERSON,first.id,{...input,cardDigest:card.digest});
  await quiet(engine);
  const done = engine.view(first.id);
  assert.equal(done.status,'complete');
  assert.equal(done.rootId,first.rootId);
  assert.equal(done.goal,revised);
  assert.equal(done.requirementRevision,first.requirementRevision+1);
  assert.deepEqual(done.limits,first.limits);
  assert.equal(done.usage.repairRounds,2);
  assert.equal(done.usage.startedAt,first.usage.startedAt);
  assert.equal(done.billing.unknownLiabilityUsd,first.billing.unknownLiabilityUsd);
  assert.ok(Number(done.billing.usageEstimateUsd)>=Number(first.billing.usageEstimateUsd));
  assert.equal(done.usage.calls,first.usage.calls+1);
  assert.equal(done.attempts.at(-1).action,'review');
  assert.equal(done.checkRuns.length,first.checkRuns.length+1);
  assert.equal(done.candidates.length,first.candidates.length);
  assert.deepEqual(done.checkRuns.slice(0,-1),first.checkRuns);
  assert.deepEqual(done.checkRuns.at(-1).candidateHash,first.current.hash);
  assert.equal(done.checkRuns.at(-1).status,'passed');
  assert.notEqual(done.checkRuns.at(-1).definitionDigest,first.checkRuns.at(-1).definitionDigest);
  assert.equal(done.grants.length,first.grants.length+1);
  const receipt = await engine.receipt(first.id), checkpoint = engine.checkpoint(first.id);
  assert.equal(receipt.grants.at(-1).cardDigest,card.digest);
  assert.deepEqual(receipt.requirementHistory[0].baselineRun,before.baselineRun);
  assert.deepEqual(receipt.attempts.slice(0,-1),before.attempts);
  assert.deepEqual(receipt.reviews.slice(0,-1),before.reviews);
  assert.deepEqual(receipt.candidates.map(c=>c.content),before.candidates.map(c=>c.content));
  const verified = await verifyReceipt(receipt,checkpoint);
  assert.equal(verified.ok,true,verified.reason);
  const restored = setup({store});
  await restored.engine.init();
  assert.deepEqual(await restored.engine.receipt(first.id),receipt);
  assert.deepEqual(restored.engine.checkpoint(first.id),checkpoint);
  assert.equal(restored.fake.calls.length,0);
  if (out) {
    await mkdir(out,{recursive:true});
    const summary = {mode:'offline stand-ins',result:'PASS',jobId:first.id,
      before:{requirement:first.goal,counters:first.usage,billing:first.billing,limits:first.limits},
      after:{requirement:done.goal,counters:done.usage,billing:done.billing,limits:done.limits},
      reviewOnlyAfterReconsent:true,wrongCardRefused:true,repeatCallsOnRestart:restored.fake.calls.length,
      checkedCandidateHash:done.current.hash,earlierChecks:first.checkRuns.map(r=>r.status),currentCheck:done.checkRuns.at(-1).status};
    for (const [name,data] of Object.entries({'before-receipt':before,'changed-scope-card':card,'receipt':receipt,
      'checkpoint':checkpoint,'readback':verified,'result':summary})) {
      await writeFile(path.join(out,name+'.json'),JSON.stringify(data,null,2)+'\n');
    }
  }
  return {receipt,checkpoint};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await requirementChangeWitness(process.argv[2]);
  console.log('PASS: approved new requirement; same job, artifact and two used repair rounds; fresh checks and review; receipt verified after restart.');
}
