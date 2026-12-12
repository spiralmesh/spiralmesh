import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verifyReceipt } from '../src/jobs.js';
import { sha256Hex, digest } from '../src/canon.js';
import { createFakeWorker } from '../src/adapters/fake.js';
import { anthropic, openaiCompat } from '../src/adapters/models.js';
import { estimateUsage } from '../src/job-billing.js';
import { DEFAULT_PRICES } from '../src/prices.js';
import { DEVELOPER_FILES, DEVELOPER_REQUESTS } from '../src/developer-project.js';
import { fakes, setup, start, rev, quiet, PERSON, FAKE_KEY, fixturePrice } from './job_helpers.js';
import { startFakeServer } from './fake_servers.js';

async function project(name='seed', request=DEVELOPER_REQUESTS[0]) {
  const entries = await Promise.all(DEVELOPER_FILES.map(async nameOfFile => [nameOfFile,
    await readFile(new URL('../examples/developer-' + name + '-library/' + nameOfFile,import.meta.url),'utf8')]));
  return {projectId:'static-project-repair',project:{files:Object.fromEntries(entries),request}};
}
const rehash = async record => {
  const {payloadDigest,...body}=record;
  return {...body,payloadDigest:await digest(body)};
};
for (const variant of ['seed','tool']) {
  test('two provider protocols repair the imported '+variant+' project on loopback and reopen the exact receipt',async t=>{
    const spec=await project(variant);
    const original=structuredClone(spec.project.files);
    const sonnet='claude-sonnet-5-5', gpt='gpt-5.4-mini-2026-03-17';
    const as=await startFakeServer('anthropic',{persona:sonnet});
    const os=await startFakeServer('openai',{persona:gpt});
    t.after(async()=>{await as.close();await os.close();});
    const prices={...fixturePrice('anthropic',sonnet,as.origin,2,10),...fixturePrice('openai_compat',gpt,os.origin+'/v1',0.75,4.5)};
    const {engine,store}=setup({workers:{anthropic,openai_compat:openaiCompat},prices,syntheticTransport:true});
    const b=await engine.addConnection(PERSON,{kind:'anthropic',label:'Fixture Messages',model:sonnet,baseUrl:as.origin,key:FAKE_KEY});
    const c=await engine.addConnection(PERSON,{kind:'openai_compat',label:'Fixture Completions',model:gpt,baseUrl:os.origin+'/v1',key:FAKE_KEY});
    const j=await start(engine,b,c,{...spec,caps:{maxCalls:4,maxCostUsd:0.2}});
    assert.equal(j.status,'complete',JSON.stringify(j.blocked??j.decisions));
    assert.equal(j.baselineRun.status,'failed'); assert.equal(j.checkRuns.at(-1).status,'passed');
    assert.deepEqual(j.changedFiles,['app.js']);assert.notEqual(j.candidates[0].content,original['app.js']);
    assert.equal(j.acceptance.reviewScope.kind,'editable-file');
    assert.equal(j.candidates[0].connectionId,b.id);assert.equal(j.reviews[0].reviewerPrincipal,c.principalId);
    assert.equal(as.requests.filter(r=>r.method==='POST').length,1);assert.equal(os.requests.filter(r=>r.method==='POST').length,1);
    const built=JSON.parse(as.requests.at(-1).body.messages[0].content.slice(as.requests.at(-1).body.messages[0].content.indexOf('{')));
    assert.deepEqual(built.project.files,original);
    const fileMap=engine.state.jobs[j.id].artifactSnapshots[j.acceptance.version];
    for (const [n,code] of Object.entries(fileMap)) {
      assert.equal(await sha256Hex(code),j.checkRuns.at(-1).execution.fileHashes[n]);
      if(n!=='app.js') assert.equal(code,original[n]);
    }
    assert.equal(j.billing.confirmedChargeUsd,null);assert.equal(j.billing.reservedUsd,'0.000000');
    assert.ok(Number(j.billing.usageEstimateUsd)>0,'synthetic usage and test tariffs generate a ledger estimate');
    const receipt=await engine.receipt(j.id), checkpoint=engine.checkpoint(j.id);
    assert.equal(receipt.trust.simulated,true);
    assert.equal((await verifyReceipt(receipt,checkpoint)).ok,true);
    const reopened=setup({store,prices}).engine;
    await reopened.init();assert.deepEqual(await reopened.receipt(j.id),receipt);assert.deepEqual(reopened.state.jobs[j.id].artifactSnapshots[j.acceptance.version],fileMap);
    await engine.forgetKey(PERSON,b.id);
    assert.deepEqual(await engine.receipt(j.id),receipt);
    assert.deepEqual(engine.checkpoint(j.id),checkpoint);
    assert.deepEqual(spec.project.files,original);
    for (const [expected,mutate] of [
      ['CHECKPOINT_PAYLOAD',r=>r.trust.simulated=false],
      ['CHECKPOINT_PAYLOAD',r=>r.billing.usageEstimateUsd='0.000001'],
      ['CHECKPOINT_PAYLOAD',r=>r.costs.spentUsd='0.000001'],
      ['DEVELOPER_SCOPE',r=>r.grants[0].caps.maxCalls=12],
      ['DEVELOPER_SCOPE',r=>r.job.projectFiles['items.js']+=' '],
      ['DEVELOPER_SCOPE',r=>r.job.checks[0].label='Different test'],
      ['DEVELOPER_SCOPE',r=>r.baselineRun.results=[]],
      ['DEVELOPER_SCOPE',r=>r.candidates[0].patch.inserted='inconsistent patch'],
      ['PROJECT_RUN_EVIDENCE',r=>r.checkRuns[0].execution=structuredClone(r.baselineRun)],
      ['REVIEW_SCOPE',r=>r.acceptance.reviewScope.kind='other'],
      ['DEVELOPER_SCOPE',r=>r.attempts[1].packet.project.files['app.js']='unrelated'],
    ]) {
      const altered=structuredClone(receipt);mutate(altered);
      assert.equal((await verifyReceipt(await rehash(altered),checkpoint)).reason,expected);
    }
  });
}

test('durable handoff uses the failed attempt, exact original and behavioral results under the same grant',async()=>{
  const {engine}=setup();
  const {b,c,x}=await fakes(engine,{b:{unavailable:true}});
  const orig=await project('tool',DEVELOPER_REQUESTS[1]);
  const j=await start(engine,b,c,{...orig,backups:[x.id],autoContinue:true});
  assert.equal(j.status,'complete',JSON.stringify(j.blocked));
  const r=await engine.receipt(j.id);
  const [failed,continued,review]=r.attempts;
  assert.equal(j.grants.length,1);assert.equal(j.decisions.length,0);assert.equal(failed.state,'failed');
  assert.equal(continued.packet.continuation.priorAttemptId,failed.id);
  assert.equal(continued.contextUse.priorAttemptId,failed.id);
  assert.equal(continued.packet.continuation.baselineDigest,r.job.project.baselineDigest);
  assert.equal(continued.packet.continuation.remainingCalls,j.limits.maxCalls-1);
  assert.equal(continued.packet.next.action,'build');assert.deepEqual(continued.packet.project,orig.project);
  assert.ok(continued.packet.baseline.results.some(x=>x.status==='failed'));
  assert.ok(continued.packet.failedApproaches.some(x=>x.source.includes(failed.id)));
  assert.equal(r.candidates[0].connectionId,x.id);assert.ok(!r.candidates[0].content.includes('item.description'));
  assert.equal(review.packet.candidate.hash,r.acceptance.candidateHash);
  assert.equal(j.checkRuns[0].status,'passed');assert.equal((await verifyReceipt(r,engine.checkpoint(j.id))).ok,true);
});

test('corrupted or unacknowledged handoff halts before candidate acceptance',async()=>{
  const {engine}=setup();const {b,c,x}=await fakes(engine,{b:{unavailable:true},x:{wrongContext:true}});
  const j=await start(engine,b,c,{...await project(),backups:[x.id],autoContinue:true});
  assert.equal(j.status,'paused');assert.equal(j.blocked.reason,'handoff_context_mismatch');assert.equal(j.candidates.length,0);
  assert.equal(j.acceptance,null);assert.equal(j.usage.calls,2);
});

test('owner correction and reviewer-proposed fix retain truthful credit for unchanged source',async()=>{
  const {engine}=setup();const {b,c}=await fakes(engine,{b:{projectPartial:true}});
  const j=await start(engine,b,c,await project());
  assert.equal(j.status,'complete');assert.deepEqual(j.checkRuns.map(x=>x.status),['failed','passed']);
  assert.equal(j.candidates[1].connectionId,c.id);assert.equal(j.reviews[1].reviewerPrincipal,b.principalId);
  const s=j.acceptance.reviewScope;
  assert.equal(s.kind,'correction');assert.equal(s.fromVersion,1);assert.equal(s.toVersion,2);
  assert.equal(s.patchDigest,await digest(j.candidates[1].patch));assert.equal((await verifyReceipt(await engine.receipt(j.id),engine.checkpoint(j.id))).ok,true);
});

test('unresolved dispatched spend remains separate after restart; approval does not silently run the replacement',async()=>{
  const {engine,store}=setup();
  const {b,c,x}=await fakes(engine,{b:{timeout:true}});
  const j=await start(engine,b,c,{...await project(),backups:[x.id]});
  assert.equal(j.blocked.reason,'uncertain');assert.ok(Number(j.billing.unknownLiabilityUsd)>0);
  const fresh=setup({store});await fresh.engine.init();
  const saved=fresh.engine.view(j.id);assert.deepEqual(saved.billing,j.billing);assert.equal(fresh.fake.calls.length,0);
  await fresh.engine.continueWith(PERSON,j.id,{role:'builder',connectionId:x.id,...rev(fresh.engine,j.id)});
  await quiet(fresh.engine);
  const final=fresh.engine.view(j.id);assert.equal(final.status,'complete',JSON.stringify(final.blocked));
  assert.equal(final.billing.unknownLiabilityUsd,j.billing.unknownLiabilityUsd);assert.equal(final.billing.confirmedChargeUsd,null);
});

test('a late replaced project author cannot rewrite the accepted artifact; child grants cannot extend this job',async()=>{
  const {engine,fake}=setup();const {b,c,x}=await fakes(engine,{b:{hold:true,projectPartial:true}});
  const j=await start(engine,b,c,{...await project(),backups:[x.id]});
  await fake.whenHeld(b.id);
  await assert.rejects(engine.spawnChild(PERSON,j.id,{}));
  await engine.continueWith(PERSON,j.id,{role:'builder',connectionId:x.id,...rev(engine,j.id)});
  await quiet(engine);
  const saved=engine.view(j.id);
  assert.equal(saved.status,'complete');fake.release(b.id);await engine.idle();
  const late=engine.view(j.id);
  assert.deepEqual(late.acceptance,saved.acceptance);assert.deepEqual(late.candidates,saved.candidates);
  assert.equal(late.attempts[0].state,'late');
});

test('reopening a completed project reconciles a still-fenced paid attempt and preserves the earlier receipt',async()=>{
  const {engine,fake,store}=setup();
  const {b,c,x}=await fakes(engine,{b:{hold:true,projectPartial:true}});
  const j=await start(engine,b,c,{...await project(),backups:[x.id]});
  await fake.whenHeld(b.id);
  await engine.continueWith(PERSON,j.id,{role:'builder',connectionId:x.id,...rev(engine,j.id)});await quiet(engine);
  const old=await engine.receipt(j.id),oldCheckpoint=engine.checkpoint(j.id);
  assert.equal(old.job.status,'complete');assert.ok(Number(old.billing.reservedUsd)>0);
  const snapshot=await store.load();
  fake.release(b.id);await engine.idle();
  const late=await engine.receipt(j.id);assert.equal(late.attempts[0].state,'late');
  assert.notEqual(late.payloadDigest,old.payloadDigest);assert.deepEqual(late.acceptance,old.acceptance);
  const restarted=setup();await restarted.store.save(snapshot);await restarted.engine.init();
  const fresh=await restarted.engine.receipt(j.id),check=restarted.engine.checkpoint(j.id);
  assert.equal(fresh.job.status,'complete');assert.equal(fresh.billing.reservedUsd,'0.000000');
  assert.equal(fresh.billing.unknownLiabilityUsd,old.billing.reservedUsd);assert.notEqual(check.head,oldCheckpoint.head);
  assert.deepEqual(fresh.connections,old.connections);assert.deepEqual(fresh.acceptance,old.acceptance);
  assert.equal((await verifyReceipt(old,oldCheckpoint)).ok,true);assert.equal((await verifyReceipt(fresh,check)).ok,true);
  await restarted.engine.init();assert.equal((await restarted.engine.receipt(j.id)).payloadDigest,fresh.payloadDigest);assert.equal(restarted.fake.calls.length,0);
});

test('malformed explicit limits cannot be replaced by a more expensive default',async()=>{
  const {engine,fake}=setup();const {b,c}=await fakes(engine);const spec=await project();
  for (const caps of [{maxCostUsd:-0.01},{maxCostUsd:'0'},{maxCostUsd:0.0000001},{maxCalls:0},{maxMinutes:0},{maxRepairRounds:3},{maxDollarUsd:0},null]) {
    await assert.rejects(engine.createJob(PERSON,{...spec,builder:b.id,checker:c.id,caps}),e=>e.code==='BAD_JOB');
  }
  assert.equal(fake.calls.length,0);assert.equal(Object.keys(engine.state.jobs).length,0);
});

test('the direct OpenAI request is capped and standard; unreadable or contradicting usage and abnormal service tiers stop work with unknown liability',async t=>{
  const returned=[];
  const requests=[];
  const offline=createFakeWorker();
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(url !== 'https://api.openai.com/v1/chat/completions') throw Error('Unexpected URL; offline test has no outbound transport');
    const body=JSON.parse(init.body);
    requests.push({mode:body.service_tier,output:body.max_completion_tokens,model:body.model,path:url});
    const reply=await offline.call({connection:{id:'mock',model:body.model},system:body.messages[0].content,user:body.messages[1].content});
    const shape=returned.shift();
    return Response.json({model:body.model,...shape,choices:[{message:{content:reply.text},finish_reason:'stop'}]});
  });
  const {engine}=setup({workers:{openai_compat:openaiCompat},syntheticTransport:true});
  const {b,x}=await fakes(engine);
  const c=await engine.addConnection(PERSON,{kind:'openai_compat',label:'Direct route, fixture transport',model:'gpt-5.4-mini-2026-03-17',baseUrl:'https://api.openai.com/v1',maxOutputTokens:1024,key:FAKE_KEY});
  const spec={...await project(),autoContinue:true,backups:[x.id],caps:{maxCostUsd:0.2,maxCalls:4}};
  // Since Codex's review of 73e7548, a reply whose usage cannot be read or contradicts itself is held: nothing
  // from the review is used, its charge stays unknown at no less than its reservation, nothing goes to the backup, and a Retry
  // sends nothing. Until 0.8.8-beta.5 each of these reviews was used and the job completed.
  for(const [usage,problem] of [[undefined,'usage_unreadable'],[{prompt_tokens:-1,completion_tokens:5},'usage_unreadable'],
    [{prompt_tokens:12,completion_tokens:4,prompt_tokens_details:{cached_tokens:30}},'cached_exceeds_input']]){
    returned.push({service_tier:'default',usage});
    const j=await start(engine,b,c,spec),review=j.attempts.at(-1);
    assert.deepEqual([j.status,j.blocked.reason,review.costState,review.usageContradiction.problem,review.usageContradiction.liabilityMicros,j.acceptance,j.handoffs.length],
      ['paused','usage_contradiction','unknown',problem,review.reservedMicros,null,0]);
    assert.equal(j.billing.unknownLiabilityUsd,(review.reservedMicros/1e6).toFixed(6));
    assert.equal(j.billing.confirmedChargeUsd,null);
    const sent=requests.length;
    await engine.retry(PERSON,j.id,rev(engine,j.id));await quiet(engine);
    assert.equal(requests.length,sent);
  }
  returned.push({service_tier:'priority',usage:{prompt_tokens:10,completion_tokens:30}});
  const j=await start(engine,b,c,spec);assert.equal(j.status,'paused');assert.equal(j.blocked.reason,'unpriced_billing_tier');
  assert.equal(j.billing.unpricedExposure,true);assert.ok(Number(j.billing.unknownLiabilityUsd)>0);
  assert.equal(j.handoffs.length,0);assert.equal(j.acceptance,null);
  const preceding=requests.length;
  await engine.retry(PERSON,j.id,rev(engine,j.id));await quiet(engine);
  assert.equal(requests.length,preceding);
  assert.ok(requests.every(r=>r.mode==='default' && r.output===1024 && r.model==='gpt-5.4-mini-2026-03-17'));
});

test('a changed persistent check definition blocks a held output and all subsequent workers',async()=>{
  const {engine,fake}=setup();
  const {b,c}=await fakes(engine,{b:{hold:true}});const j=await start(engine,b,c,await project());
  await fake.whenHeld(b.id);engine.state.jobs[j.id].checks[0].label='Replacement assertion';
  fake.release(b.id);await engine.idle();
  const v=engine.view(j.id);assert.equal(v.blocked.reason,'project_context_mismatch');assert.equal(v.candidates.length,0);
  assert.equal(v.acceptance,null);assert.equal(fake.calls.length,1);
});

test('two failed project repairs must escalate with the dissent; no third round can be granted',async()=>{
  const {engine}=setup();const {b,c}=await fakes(engine,{b:{alwaysFail:true},c:{alwaysFail:true}});
  const spec=await project();
  await assert.rejects(engine.createJob(PERSON,{...spec,builder:b.id,checker:c.id,caps:{maxRepairRounds:3}}),e=>e.code==='BAD_JOB');
  const j=await start(engine,b,c,{...spec,caps:{maxRepairRounds:2}});
  assert.equal(j.status,'needs_decision');assert.equal(j.usage.repairRounds,2);assert.equal(j.acceptance,null);
  const decision=j.decisions.at(-1);assert.equal(decision.kind,'disagreement');assert.equal(decision.positions.length,2);
  assert.ok(!decision.options.includes('one_more_round'));assert.ok(j.findings.some(f=>f.status==='open'));
  await assert.rejects(engine.decide(PERSON,j.id,{decisionId:decision.id,choice:'one_more_round',...rev(engine,j.id)}),e=>e.code==='BAD_CHOICE');
});

test('tariffs separate the maximum reserve, shorter Haiku prompt and OpenAI cached usage',()=>{
  const quote=(model,usage)=>{
    const price=DEFAULT_PRICES[model];return estimateUsage({prices:{inMicrosPerMTok:price.inputPerMTok*1e6,outMicrosPerMTok:price.outputPerMTok*1e6}},usage,price);
  };
  const a=quote('anthropic:claude-haiku-5-5',{inputTokens:5278,outputTokens:653});
  assert.equal(a.actual,855);assert.equal(a.tier,'short prompt');
  assert.equal(quote('anthropic:claude-haiku-5-5',{inputTokens:100001,outputTokens:2}).tier,'long prompt');
  const o=quote('openai_compat:gpt-5.4-mini-2026-03-17',{inputTokens:2000,cachedInputTokens:1000,outputTokens:100});
  assert.equal(o.actual,1275);assert.equal(o.cachedTokensApplied,1000);
});

// Loop resistance 2 of 4 (the product owner's order, 2026-12-01): restart and provider handoff keep the agreed job.
test('restart and provider handoff keep the requirement revision, the failed history, the limits left and who may write; a stale-revision reply is refused',async()=>{
  {
    const {engine}=setup();const {b,c,x}=await fakes(engine,{b:{unavailable:true},x:{staleRevision:true}});
    const j=await start(engine,b,c,{...await project(),backups:[x.id],autoContinue:true});
    assert.equal(j.status,'paused');assert.equal(j.blocked.reason,'handoff_context_mismatch');
    assert.equal(j.candidates.length,0);assert.equal(j.acceptance,null);
  }
  {
    const {engine,store}=setup();
    const {b,c,x}=await fakes(engine,{b:{timeout:true}});
    const j=await start(engine,b,c,{...await project(),backups:[x.id]});
    assert.equal(j.blocked.reason,'uncertain');
    const before=await engine.receipt(j.id);
    const fresh=setup({store});await fresh.engine.init();
    assert.equal(fresh.fake.calls.length,0,'a restart makes no call');
    const saved=fresh.engine.view(j.id);
    assert.equal(saved.usage.calls,j.usage.calls);assert.equal(saved.usage.repairRounds,j.usage.repairRounds);
    await fresh.engine.continueWith(PERSON,j.id,{role:'builder',connectionId:x.id,...rev(fresh.engine,j.id)});
    await quiet(fresh.engine);
    const r=await fresh.engine.receipt(j.id);
    const continued=r.attempts.find(a=>a.packet?.continuation);
    assert.equal(continued.packet.requirementRevision,before.job.requirementRevision);
    assert.equal(continued.contextUse.requirementRevision,before.job.requirementRevision,'the replacement acknowledged the current revision');
    assert.equal(continued.packet.continuation.remainingCalls,j.limits.maxCalls-j.usage.calls,'the limits did not refill');
    assert.ok(continued.packet.failedApproaches.some(f=>f.source.includes(before.attempts[0].id)),'the failed attempt travels with the job');
    assert.ok(continued.packet.attempt.epoch>before.attempts[0].packet.attempt.epoch,'the old writer is fenced by a newer epoch');
    assert.equal(r.attempts[0].state,'uncertain');
    assert.equal(r.job.requirementRevision,before.job.requirementRevision);
  }
});

// The release lead's decision for every builder (an attempt that changes nothing never authors an accepted
// version), for a builder on the provider API route. A reply that returns the approved file unchanged makes no version, no
// check run and no review; its marker names those bytes, the attempt stays executed, and the job holds with the reason.
// The person's Retry sends the next build. On the merge before this rule (2316779) the reply became version 1.
test('a builder reply that returns the approved file unchanged makes no version, check run or review, and the job holds',async()=>{
  const {engine,fake}=setup();const {b,c}=await fakes(engine);
  const call=fake.call;let builds=0;
  fake.call=async args=>{
    const reply=await call(args);
    if(args.connection.id!==b.id || ++builds>1) return reply;
    const packet=JSON.parse(args.user.slice(args.user.indexOf('{')));
    return {...reply,text:JSON.stringify({...JSON.parse(reply.text),candidate:packet.project.files['app.js']})};
  };
  const spec=await project();
  let j=await start(engine,b,c,spec);
  assert.deepEqual([j.status,j.blocked?.reason,j.candidates.length,j.checkRuns.length,j.reviews.length],['paused','approved_files_unchanged',0,0,0],JSON.stringify(j.blocked));
  let r=await engine.receipt(j.id);
  assert.deepEqual(r.events.filter(e=>e.type==='candidate.identical_approved').map(e=>e.data),[{attemptId:j.attempts[0].id,hash:await sha256Hex(spec.project.files['app.js'])}]);
  assert.equal(r.attempts[0].state,'executed');
  assert.equal((await verifyReceipt(r,engine.checkpoint(j.id))).ok,true);
  await engine.retry(PERSON,j.id,rev(engine,j.id));await quiet(engine);
  j=engine.view(j.id);
  assert.equal(j.status,'complete',JSON.stringify(j.blocked));
  assert.deepEqual(j.candidates.map(x=>x.attemptId),[j.attempts[1].id]);
  r=await engine.receipt(j.id);
  assert.equal((await verifyReceipt(r,engine.checkpoint(j.id))).ok,true);
  // The record refuses that version restated to the approved bytes.
  const restated=structuredClone(r),approved=spec.project.files['app.js'],hash=await sha256Hex(approved),old=restated.candidates[0].hash;
  Object.assign(restated.candidates[0],{content:approved,hash});
  for (const run of restated.checkRuns) if(run.candidateHash===old) run.candidateHash=hash;
  for (const review of restated.reviews) if(review.candidateHash===old) review.candidateHash=hash;
  const {payloadDigest,...body}=restated;
  const result=await verifyReceipt({...body,payloadDigest:await digest(body)});
  assert.deepEqual([result.ok,result.reason],[false,'APPROVED_FILES_AUTHORED'],JSON.stringify(result));
});

// A repair that returns the approved file after the review that sent the version back makes no version; at the repair
// limit the owner decides with that review, and the question says what happened.
test('a repair that returns the approved file after a failing review goes to the owner decision with that review',async()=>{
  const {engine,fake}=setup();const {b,c}=await fakes(engine,{b:{projectPartial:true}});
  const call=fake.call;
  fake.call=async args=>{
    const reply=await call(args);
    const value=JSON.parse(reply.text);
    const packet=JSON.parse(args.user.slice(args.user.indexOf('{')));
    if(args.connection.id===c.id) return {...reply,text:JSON.stringify({...value,revised_candidate:''})};
    if(packet.next.action==='fix') return {...reply,text:JSON.stringify({...value,candidate:packet.project.files['app.js']})};
    return reply;
  };
  const spec=await project();
  const j=await start(engine,b,c,{...spec,caps:{maxRepairRounds:1}});
  const decision=j.decisions.at(-1);
  assert.deepEqual([j.status,decision.kind,decision.version,j.usage.repairRounds,j.candidates.length],['needs_decision','disagreement',1,1,1],JSON.stringify(j.blocked));
  assert.equal(decision.question,'Stand-in builder returned the approved files unchanged instead of repairing version 1. The repair limit is used.');
  assert.equal(decision.positions[0].principalId,c.principalId);
  const r=await engine.receipt(j.id);
  assert.deepEqual(r.events.filter(e=>e.type==='candidate.identical_approved').map(e=>e.data.attemptId),[j.attempts.find(a=>a.action==='fix').id]);
  assert.equal((await verifyReceipt(r,engine.checkpoint(j.id))).ok,true);
});

// The same rule for a reviewer's own revision: a failing review whose revised text is the approved file makes no version,
// and the builder repairs the version instead. On 2316779 the revision became version 2, authored by the reviewer.
test('a review whose revision is the approved file makes no version, and the builder repairs instead',async()=>{
  const {engine,fake}=setup();const {b,c}=await fakes(engine,{b:{projectPartial:true}});
  const call=fake.call;
  fake.call=async args=>{
    const reply=await call(args);
    const value=JSON.parse(reply.text);
    if(args.connection.id!==c.id || value.verdict!=='fail') return reply;
    const packet=JSON.parse(args.user.slice(args.user.indexOf('{')));
    return {...reply,text:JSON.stringify({...value,revised_candidate:packet.project.files['app.js']})};
  };
  const spec=await project();
  const j=await start(engine,b,c,spec);
  const approved=await sha256Hex(spec.project.files['app.js']);
  assert.equal(j.status,'complete',JSON.stringify(j.blocked));
  assert.deepEqual(j.candidates.map(x=>[x.connectionId,x.hash===approved]),[[b.id,false],[b.id,false]]);
  assert.deepEqual(j.attempts.map(a=>[a.connectionId,a.action]),[[b.id,'build'],[c.id,'review'],[b.id,'fix'],[c.id,'review']]);
  const r=await engine.receipt(j.id);
  assert.equal(r.events.some(e=>e.type==='candidate.identical_approved'),false,'a review carries no marker');
  assert.equal((await verifyReceipt(r,engine.checkpoint(j.id))).ok,true);
});
