// Real job engine and isolated project checks. Only worker transport and the historical notes are fixtures.
import assert from 'node:assert/strict';
import { readFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, sha256Hex } from '../src/canon.js';
import { createFakeWorker } from '../src/adapters/fake.js';
import { DEVELOPER_FILES, DEVELOPER_REQUESTS, developerStandInPatch } from '../src/developer-project.js';
import { verifyReceipt } from '../src/jobs.js';
import { PERSON, setup, start } from './job_helpers.js';

const PROFILE = 'static-project-repair';
const OMITTED = 'fictional-purple-compass-647'; // unrelated, unselected project memory

function record(folder, name, data) {
  const bytes = typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n';
  return writeFile(path.join(folder, name), bytes, {flag:'wx'});
}

async function library() {
  const files = {};
  for (const name of DEVELOPER_FILES) {
    files[name] = await readFile(new URL('../examples/developer-seed-library/' + name, import.meta.url), 'utf8');
  }
  return files;
}

// This controlled worker chooses between two actual repair implementations based on the job packet.
// Both treatments echo the correct packet and prior attempt. The server executes each returned file.
function scriptedTeam(useSupersededScope) {
  const fake = createFakeWorker();
  const sent = [];
  return {
    sent,
    async call(request) {
      sent.push({label:request.connection.label,system:request.system,user:request.user});
      const response = await fake.call(request);
      const output = JSON.parse(response.text);
      const packet = JSON.parse(request.user.slice(request.user.indexOf('{')));
      if (packet.next.action === 'review' && output.verdict === 'fail') {
        // Return actionable findings; leave the fix for the builder.
        output.revised_candidate = '';
      }
      if (request.connection.label === 'Replacement builder') {
        assert.equal(packet.next.action,'fix');
        assert.ok(packet.findings.length > 0);
        const oldScope = packet.lessons.find(note => note.criterion === 'Superseded search scope');
        assert.ok(oldScope);
        const requestScope = useSupersededScope ? oldScope.fix : packet.goal;
        const files = {...packet.project.files,[packet.source.editableFile]:packet.candidate.content};
        output.candidate = developerStandInPatch({files,request:requestScope});
        output.notes = 'Updated the editable matching and reset functions.';
      }
      return {...response,text:JSON.stringify(output)};
    },
  };
}

export async function semanticWitness(useSupersededScope, folder) {
  const workers = scriptedTeam(useSupersededScope);
  const {engine,store} = setup({workers:{fake:workers}});
  const files = await library();
  const [superseded,current] = DEVELOPER_REQUESTS;
  // Seed persisted historical context, then select exactly one note using the regular consent input.
  const notes = [
    {id:'note-old-search',criterion:'Superseded search scope',failure:'The previous owner request also searched descriptions.',fix:superseded},
    {id:'note-unrelated',criterion:'Unrelated project note',failure:OMITTED,fix:'No use in this job.'},
  ];
  for (const note of notes) {
    Object.assign(note,{fromJob:'prior-controlled-job',label:'INFERRED'});
    note.digest = await digest(note);
  }
  engine.state.projects[PROFILE] = {lessons:notes};
  const add = (label, persona, fakeScript) => engine.addConnection(PERSON,{
    kind:'fake',label,persona,fakeScript,prices:{inputPerMTok:0,outputPerMTok:0},
  });
  const builder = await add('First builder','controlled-initial',{projectPartial:true,unavailableAfter:1});
  const checker = await add('Independent checker','controlled-check',{});
  const backup = await add('Replacement builder','controlled-replacement',{});
  const job = await start(engine,builder,checker,{
    projectId:PROFILE,project:{files,request:current},carryForward:[notes[0].id],
    backups:[backup.id],autoContinue:true,caps:{maxRepairRounds:1,maxCalls:5,maxCostUsd:0,maxMinutes:5},
  });
  const receipt = await engine.receipt(job.id);
  const checkpoint = engine.checkpoint(job.id);
  assert.ok((await verifyReceipt(receipt,checkpoint)).ok);
  assert.equal(receipt.attempts.length,5);
  assert.deepEqual(receipt.attempts.map(a => a.connectionId),[builder.id,checker.id,builder.id,backup.id,checker.id]);
  assert.equal(receipt.grants.length,1);
  assert.equal(receipt.handoffs.length,1);
  const handoff = receipt.handoffs[0];
  const prior = receipt.attempts[2];
  const attempt = receipt.attempts[3];
  const output = JSON.parse(attempt.output);
  const p = attempt.packet;
  assert.equal(p.job.id,receipt.job.id);
  assert.equal(p.requirementRevision,receipt.job.requirementRevision);
  assert.equal(p.goal,current);
  assert.deepEqual(p.lessons.map(n => [n.id,n.fix]),[[notes[0].id,superseded]]);
  assert.ok(workers.sent.every(dispatch => !JSON.stringify(dispatch).includes(OMITTED)));
  assert.ok(!JSON.stringify(receipt).includes(OMITTED));
  assert.equal(handoff.attemptId,attempt.id);
  assert.equal(p.continuation.grantId,receipt.grants[0].id);
  assert.equal(p.continuation.grantId,handoff.grantId);
  assert.equal(p.continuation.priorAttemptId,prior.id);
  assert.equal(prior.state,'failed');
  assert.equal(p.continuation.remainingRepairRounds,0);
  assert.equal(p.continuation.remainingCalls,2);
  assert.equal(p.continuation.remainingMicroUsd,0);
  assert.equal(attempt.contextUse?.priorAttemptId,prior.id);
  assert.equal(attempt.packetHash,await digest(p));
  assert.equal(output.ack,attempt.packetHash.slice(0,16));
  assert.deepEqual(p.authority.effects,['read','draft','model_call']);
  assert.match(p.authority.note,/publishing needs the person/);
  // The first implementation failed behavioral checks; its bytes and measured failures stayed visible
  // to the replacement. A candidate with different bytes still has to pass each current check.
  const oldCandidate = receipt.candidates[0];
  const nextCandidate = receipt.candidates.find(c => c.attemptId === attempt.id);
  assert.ok(nextCandidate && nextCandidate.hash !== oldCandidate.hash);
  assert.equal(p.candidate.hash,oldCandidate.hash);
  assert.equal(await sha256Hex(p.candidate.content),oldCandidate.hash);
  const previousRun = receipt.checkRuns.find(run => run.version === oldCandidate.version);
  const rejected = p.continuation.rejectedArtifacts.find(r => r.hash === oldCandidate.hash);
  assert.equal(rejected.checksDigest,receipt.job.checksDigest);
  assert.deepEqual(rejected.failedChecks,previousRun.results.filter(r=>r.status==='failed').map(r=>r.id));
  assert.ok(rejected.failedChecks.includes('project-category') && rejected.failedChecks.includes('project-reset'));
  const openFinding = p.findings.find(f=>f.evidence.includes('project-reset'));
  assert.ok(openFinding,'A real unresolved finding was carried into the fix');
  const result = receipt.checkRuns.find(r => r.candidateHash === nextCandidate.hash);
  assert.equal(result.execution.candidateHash,await sha256Hex(output.candidate));
  assert.equal(result.execution.definitionDigest,receipt.job.checksDigest);
  assert.equal(result.results.find(r=>r.id==='project-reset').status,'passed');
  const outputFiles = engine.state.jobs[job.id].artifactSnapshots[nextCandidate.version];
  for (const [name,original] of Object.entries(files)) {
    if (name !== p.source.editableFile) assert.equal(outputFiles[name],original);
  }
  assert.deepEqual(Object.keys(outputFiles).sort(),Object.keys(files).sort());
  assert.ok(!JSON.stringify(outputFiles).includes(OMITTED));
  assert.equal(output.candidate,nextCandidate.content);
  const search = result.results.find(r=>r.id==='project-search');
  if (useSupersededScope) {
    assert.equal(search.status,'failed');
    assert.equal(receipt.acceptance,null);
    assert.equal(job.status,'needs_decision');
    assert.equal(job.blocked.kind,'disagreement');
    assert.equal(handoff.states.accepted,null);
  } else {
    assert.equal(search.status,'passed');
    assert.ok(result.results.every(r=>r.status==='passed'));
    assert.equal(receipt.acceptance.candidateHash,nextCandidate.hash);
    assert.equal(receipt.acceptance.exception,false);
    assert.equal(job.status,'complete');
    assert.ok(handoff.states.accepted);
    assert.equal(receipt.findings.find(f=>f.id===openFinding.id)?.status,'fixed');
    const reopened = setup({store}).engine;
    await reopened.init();
    assert.deepEqual(await reopened.receipt(job.id),receipt);
    assert.deepEqual(reopened.checkpoint(job.id),checkpoint);
  }
  const summary = {
    treatment:useSupersededScope?'backup follows superseded note':'backup follows current approved requirement',
    mode:'controlled stand-ins, actual engine dispatch, isolated executable artifact checks',
    currentRequirement:p.goal,supersededRequirement:p.lessons[0].fix,jobId:job.id,grantId:handoff.grantId,
    replacementAttempt:attempt.id,priorAttempt:prior.id,actualAcknowledgment:output.ack,
    packetHash:attempt.packetHash,priorFailedCandidate:oldCandidate.hash,changedCandidate:nextCandidate.hash,
    carriedFinding:{id:openFinding.id,evidence:openFinding.evidence,statusAtHandoff:'open',
      statusAtEnd:receipt.findings.find(f=>f.id===openFinding.id)?.status},
    rejectedArtifact:rejected,forbiddenEffect:'publish',allowedEffects:p.authority.effects,outputPaths:Object.keys(outputFiles),
    checkedOutboundPrompts:workers.sent.length,unselectedNoteInAnyPrompt:false,unselectedNoteInOutput:false,
    calls:receipt.costs.calls,limits:receipt.grants[0].caps,ownerRebriefsAfterConsent:0,modelCalls:0,
    artifactChecks:result.results.map(({id,status})=>({id,status})),searchObserved:search,
    jobStatus:job.status,acceptedHash:receipt.acceptance?.candidateHash??null,
  };
  if (folder) {
    await mkdir(folder,{recursive:true});
    assert.deepEqual(await readdir(folder),[],'Choose an empty evidence directory');
    await record(folder,'summary.json',summary);
    await record(folder,'replacement-packet.json',p);
    await record(folder,'replacement-output.js',nextCandidate.content);
    await record(folder,'rejected-artifact.js',oldCandidate.content);
    await record(folder,'receipt.json',receipt);
    await record(folder,'checkpoint.json',checkpoint);
    await record(folder,'executed-checks.json',result.execution);
  }
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length,3,'Usage: node test/semantic-context-witness.mjs <empty-output-folder>');
  const base=path.resolve(process.argv[2]);
  for (const wrong of [false,true]) {
    const summary=await semanticWitness(wrong,path.join(base,wrong?'wrong-context':'current-context'));
    console.log(summary.treatment + ': ' + summary.jobStatus + ', '+summary.artifactChecks.map(r=>r.id+' '+r.status).join(', '));
  }
}
