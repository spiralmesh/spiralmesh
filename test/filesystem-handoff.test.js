import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {rcExample} from '../src/source-recovery-service.js';
import {projectCandidate,developerSource} from '../src/project-router-v2.js';
import {BUILD_WEIGHT} from '../src/adapters/local-review.js';
import {LOCAL_MODEL_DIGEST} from '../src/adapters/local-project.js';
import {IMAGE} from '../src/project-command.js';
import {verifyReceipt} from '../src/jobs.js';
import {AttemptFiles} from '../src/attempt-files.js';
import {digest} from '../src/canon.js';
import {setup,start,PERSON,fakes,quiet} from './job_helpers.js';

const host = process.platform==='win32'?'npipe:////./pipe/docker_engine':'unix:///var/run/docker.sock';
const available = spawnSync('docker',['--host',host,'image','inspect',IMAGE],{stdio:'ignore',timeout:8000,windowsHide:true}).status===0;
const settings={skip:available ? false : 'The pinned local project-check image is required.'};
for (const mode of ['captured','ambiguous','safety_refusal']) {
  test('native interruption to a synthetic local source reader: '+mode,settings,async t=>{
    const {files}=rcExample();
    const project={files,request:JSON.parse(files['spiralmesh-project.json']).changes[0].request};
    const source=developerSource(project), model='article11:3.0';
    const dir=fs.mkdtempSync(path.join(tmpdir(),'sm-js-handoff-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const manager=new AttemptFiles(dir);
    const copyScopes=[];
    const rawPrepare=manager.prepare.bind(manager);
    manager.prepare = input => {const copy=rawPrepare(input);copyScopes.push(copy);return copy;};
    let observed,dispatches=0;
    const worker={
      listModels:async()=>({models:[{id:model,digest:LOCAL_MODEL_DIGEST}]}),
      qualify:async()=>({model,digest:LOCAL_MODEL_DIGEST,weightDigest:BUILD_WEIGHT,format:'spiralmesh.local-ollama.v1',transport:'docker-network-none',runtimeId:'c'.repeat(64),tools:true}),
      call:async({projectTurn})=>{
        dispatches++;
        observed=projectTurn.packet;
        throw Object.assign(Error('This synthetic reader stops after inspecting its packet.'),{kind:'local_runtime'});
      }
    };
    const w=setup({workers:{ollama:worker},syntheticTransport:true});
    w.engine.attemptFiles=manager;
    const primary=await w.engine.addConnection(PERSON,{kind:'manual',label:'Codex terminal (MCP)'});
    const {c}=await fakes(w.engine);
    const local=await w.engine.addConnection(PERSON,{kind:'ollama',baseUrl:'http://127.0.0.1:11434',label:'Synthetic local reader',model,capabilities:['build']});
    assert.equal((await w.engine.testConnection(PERSON,local.id)).qualifiedLocal,true);
    const j=await start(w.engine,primary,c,{projectId:'static-project-repair',project,
      approvedCheck:{request:project.request,command:source.acceptance.command,filesDigest:source.baselineDigest},
      autoContinue:true,backups:[local.id]});
    assert.equal(j.attempts.length,1);
    const id={jobId:j.id,attemptId:j.attempts[0].id};
    const first=manager.prepare({...id,files,writablePaths:source.editableFiles});
    const relative=source.editableFiles[0];
    const partial={...files,[relative]:files[relative]+'\n// Synthetic disk handoff witness\n'};
    fs.writeFileSync(path.join(first.directory,relative),partial[relative]);
    let reconciliations=0;
    const details={attemptId:id.attemptId,expectedRevision:j.revision,
      kind:mode==='safety_refusal'?'safety_refusal':'worker_lost',source:mode==='safety_refusal'?'codex_app_server':'controlled_worker_interruption',
      nativeEvidence:{model:'mock-native',modelProvider:'mock',transport:'app-server-stdio',explicitCheckpoints:0,explicitFinals:0,
        providerRetries:0,savedPaths:[relative],turnUsage:null,providerCharges:'unobserved'},
      reconcileAndCapture:()=>{
        assert.equal(w.engine.terminalEpochCurrent(j.id,id.attemptId),false);
        return manager.fenceAndCapture({...id,reconcile:()=>{
          reconciliations++;
          return {writerStopped:true,writesSettled:mode!=='ambiguous',commandsSettled:true};
        }});
      }
    };
    await Promise.all([1,2].map(()=>w.engine.receiveFilesystemInterruption(PERSON,j.id,details)));
    await quiet(w.engine);
    assert.equal(reconciliations,1);
    const receipt=await w.engine.receipt(j.id);
    assert.equal(receipt.events.filter(e=>e.type==='terminal.files_captured').length,1);
    assert.equal(receipt.events.filter(e=>e.type==='terminal.checkpoint').length,0);
    assert.equal(receipt.attempts[0].nativeEvidence.model,'mock-native');
    assert.equal(receipt.attempts[0].nativeInterruption.status,mode==='ambiguous'?'ambiguous':'captured');
    const verified=await verifyReceipt(receipt);
    assert.equal(verified.ok,true,JSON.stringify(verified));
    if (mode==='captured') {
      assert.equal(dispatches,1);
      assert.equal(observed.continuation.unfinishedDraft.content,projectCandidate(project,partial));
      assert.equal(observed.continuation.priorAttemptId,id.attemptId);
      assert.equal(observed.goal,project.request);
      fs.writeFileSync(path.join(first.directory,relative),'late writer');
      assert.equal(copyScopes.length,2);
      assert.equal(fs.readFileSync(path.join(copyScopes[1].directory,relative),'utf8'),partial[relative]);
    } else {
      assert.equal(dispatches,0);
      assert.equal(receipt.job.blocked.reason,mode==='ambiguous'?'uncertain':'safety_refusal');
    }
    const tampered=structuredClone(receipt);
    tampered.attempts[0].nativeEvidence.model='another';
    delete tampered.payloadDigest;
    tampered.payloadDigest=await digest(tampered);
    assert.equal((await verifyReceipt(tampered)).ok,false);
  });
}
