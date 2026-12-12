import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { IMAGE } from '../src/project-command.js';
import { PROFILE, sha, safeProjectPath, matchesExecution } from '../src/javascript-project.js';
import { normalizeDeveloperProject, projectCandidate, projectArtifact, developerSource, runDeveloperChecks } from '../src/project-router-v2.js';
import { projectPatch, sourceReviewBundle } from '../src/developer-job.js';
import { applySourceEdits, editSchema } from '../src/adapters/javascript-edit.js';
import { runLocalProjectTurn, LOCAL_MODEL_DIGEST, SOURCE_EDIT_SHAPE, SOURCE_EDIT_INSTRUCTION } from '../src/adapters/local-project.js';
import { siteZip } from '../src/site-zip.js';
import { verifyReceipt } from '../src/jobs.js';
import { setup, fakes, start } from './job_helpers.js';
import { digest } from '../src/canon.js';

const goal='Double both values.';
const script="const assert=require('node:assert/strict'); const fs=require('node:fs'); fs.writeFileSync('scratch','ok'); assert.deepEqual(require('../'),[4,8]); console.log('result matched');";
const manifest={format:'spiralmesh.javascript-project.v1',editableFiles:['index.js','lib/value.js'],
  commands:[['node','test/values.js']],changes:[{request:goal,examples:['Both values double.']}]};
const files={'index.js':"module.exports=[2,require('./lib/value')];\n",'lib/value.js':'module.exports=4;\n',
  'node_modules/dependency/index.js':'module.exports=null;','package.json':'{"main":"index.js"}','README.md':'Retain this owner edit.\n',
  'test/values.js':script,'spiralmesh-project.json':JSON.stringify(manifest)};
const project=normalizeDeveloperProject({files,request:goal}), src=developerSource(project), initial=projectCandidate(project);
const edits=[{path:'index.js',find:'[2,',replace:'[4,'},{path:'lib/value.js',find:'=4;',replace:'=8;'}];
const fixed=applySourceEdits(initial,edits,project);
const probe=spawnSync('docker',['--host',process.platform==='win32'?'npipe:////./pipe/docker_engine':'unix:///var/run/docker.sock','image','inspect','--format','{{.Id}}',IMAGE],{encoding:'utf8',timeout:5000,windowsHide:true});
const docker={skip:probe.status===0 && probe.stdout.trim()===IMAGE ? false : 'Pinned local Docker runner unavailable'};

test('JS profile admits only exact editable files and exports nested paths',()=>{
  assert.equal(src.profile,PROFILE);
  assert.deepEqual(projectPatch(initial,fixed,src).files.map(f=>f.path),src.editableFiles);
  assert.equal(projectArtifact(fixed,project)['README.md'],files['README.md']);
  assert(siteZip(projectArtifact(fixed,project)).includes(Buffer.from('lib/value.js')));
  for (const path of ['../escape','lib/../escape','C:/drive','a:b','nul.txt','LIB/CON.js','lib\\\\wrong','a//b','.git/config']) assert.equal(safeProjectPath(path),false,path);
  assert.throws(()=>normalizeDeveloperProject({files:{...files,'LIB/other.js':'1'},request:goal}));
  assert.throws(()=>normalizeDeveloperProject({files:{...files,'lib':'text'},request:goal}));
  assert.throws(()=>applySourceEdits(initial,[{path:'test/values.js',find:'[4,8]',replace:'[2,4]'}],project));
  assert.throws(()=>applySourceEdits(initial,[{path:'index.js',find:'absent',replace:'x'}],project));
  assert.throws(()=>projectArtifact(JSON.stringify({'index.js':'changed'}),project));
});

test('mocked JS generation receives saved bytes, charges both edits and retains the first failed check',async()=>{
  const env={format:'spiralmesh.local-ollama.v1',model:'article11:3.0',digest:LOCAL_MODEL_DIGEST,tools:true,
    runtimeId:'a'.repeat(64),transport:'installed-ollama',contextLength:32000};
  const connection={kind:'ollama',baseUrl:'http://127.0.0.1:11434',model:env.model,pin:{digest:env.digest},localQualification:env};
  const carry=projectCandidate(project,{...files,'lib/value.js':'// native saved work\nmodule.exports=4;\n'});
  const packet={source:src,project,checks:{latest:[]},baseline:{results:[]},goal,criteria:['Double both values.'],requirementRevision:2,
    continuation:{unfinishedDraft:{path:src.editableFile,content:carry},priorAttemptId:'first',baselineDigest:src.baselineDigest}};
  const seen=[],checked=[],reads=[];let extraCalls=0;
  const projectTurn={packet,ack:'a',modelDigest:env.digest,assertCurrent:()=>30000,recordStep:async s=>reads.push(s),
    beforeNext:async()=>{extraCalls++;return {timeoutMs:30000};},
    checkCandidate:async c=>{checked.push(c);return {status:checked.length===2?'passed':'failed',results:[{status:'failed',detail:'Second value still wrong.'}]};}};
  const result=await runLocalProjectTurn({connection,projectTurn,maxOutputTokens:512,timeoutMs:30000},{
    qualify:async()=>env,request:async(_,body)=>{seen.push(JSON.parse(body.messages[1].content));return {model:env.model,done:true,
      message:{content:JSON.stringify({tool:'check_edit',edits:[edits[seen.length-1]]})},prompt_eval_count:10,eval_count:5};}});
  assert.equal(extraCalls,1);assert.equal(result.localTrace.calls,2);assert.deepEqual(result.usage,{inputTokens:20,outputTokens:10});
  assert.equal(seen[0].context.editableSources['lib/value.js'],JSON.parse(carry)['lib/value.js']);
  assert.equal(seen[1].context.feedback[0].detail,'Second value still wrong.');
  assert.match(JSON.parse(checked[1])['lib/value.js'],/^\/\/ native saved work/);
  assert.equal(reads[1].sha256,sha(carry));
  assert.equal(JSON.parse(result.text).contextUse.priorAttemptId,'first');
});

test('the builder instruction states the exact reply shape that its edit schema enforces, and the request carries both',async()=>{
  // builder-shape-probe-1 (2026-12-01): the schema constrains decoding but the model never sees it; without the stated
  // shape both builder versions ended a replacement with a stray quote.
  const shape=JSON.parse(SOURCE_EDIT_SHAPE);
  assert.deepEqual(Object.keys(shape),Object.keys(editSchema.properties));
  assert.deepEqual(Object.keys(shape),editSchema.required);
  assert.ok(editSchema.properties.tool.enum.includes(shape.tool));
  assert.equal(shape.edits.length,1);
  assert.deepEqual(Object.keys(shape.edits[0]),Object.keys(editSchema.properties.edits.items.properties));
  assert.deepEqual(Object.keys(shape.edits[0]),editSchema.properties.edits.items.required);
  assert.equal(editSchema.additionalProperties,false);
  assert.equal(editSchema.properties.edits.items.additionalProperties,false);
  assert.ok(SOURCE_EDIT_INSTRUCTION.includes('no other keys: '+SOURCE_EDIT_SHAPE+'.'));
  const env={format:'spiralmesh.local-ollama.v1',model:'article11:3.0',digest:LOCAL_MODEL_DIGEST,tools:true,
    runtimeId:'a'.repeat(64),transport:'installed-ollama',contextLength:32000};
  const connection={kind:'ollama',baseUrl:'http://127.0.0.1:11434',model:env.model,pin:{digest:env.digest},localQualification:env};
  const packet={source:src,project,checks:{latest:[]},baseline:{results:[]},goal,criteria:[],requirementRevision:1};
  const sent=[];
  const projectTurn={packet,ack:'a',modelDigest:env.digest,assertCurrent:()=>30000,recordStep:async()=>{},
    beforeNext:async()=>({timeoutMs:30000}),checkCandidate:async()=>({status:'passed',results:[{status:'passed'}]})};
  await runLocalProjectTurn({connection,projectTurn,maxOutputTokens:512,timeoutMs:30000},{qualify:async()=>env,
    request:async(_,body)=>{sent.push(body);return {model:env.model,done:true,done_reason:'stop',
      message:{content:'{"tool":"check_edit","edits":[]}'},prompt_eval_count:10,eval_count:5};}});
  assert.equal(sent.length,1);
  assert.equal(JSON.parse(sent[0].messages[1].content).instruction,SOURCE_EDIT_INSTRUCTION);
  assert.deepEqual(sent[0].format,editSchema);
});

test('a local repair sees only current candidate checks and current reviewer findings',async()=>{
  const env={format:'spiralmesh.local-ollama.v1',model:'article11:3.0',digest:LOCAL_MODEL_DIGEST,tools:true,
    runtimeId:'a'.repeat(64),transport:'installed-ollama',contextLength:32000};
  const connection={kind:'ollama',baseUrl:'http://127.0.0.1:11434',model:env.model,pin:{digest:env.digest},localQualification:env};
  const packet={source:src,project,goal,criteria:[],requirementRevision:1,next:{action:'fix'},
    candidate:{version:2,hash:sha(fixed),content:fixed},
    checks:{latest:[{id:'node-test-1',status:'passed',detail:'Current candidate was checked.'}]},
    baseline:{results:[{status:'failed',detail:'obsolete failure on original input'}]},
    findings:[{version:1,evidence:'obsolete finding'},{version:2,evidence:'current finding'}]};
  const projectTurn={packet,ack:'packet',modelDigest:env.digest,assertCurrent:()=>30000,recordStep:async()=>{},
    checkCandidate:async()=>({status:'passed',results:[{status:'passed'}]})};
  const run=()=>runLocalProjectTurn({connection,projectTurn,maxOutputTokens:512,timeoutMs:30000},{
    qualify:async()=>env,request:async(_,body)=>{
      const prompt=JSON.parse(body.messages[1].content);
      assert.equal(prompt.context.checkedCandidate,sha(fixed));
      assert.deepEqual(prompt.context.feedback,[{test:'node test/values.js',status:'passed'}]);
      assert.deepEqual(prompt.current.recentFindings,[{version:2,evidence:'current finding'}]);
      assert.doesNotMatch(body.messages[1].content,/obsolete failure|obsolete finding/);
      return {model:env.model,done:true,done_reason:'stop',message:{content:'{"tool":"check_edit","edits":[]}'},
        prompt_eval_count:100,eval_count:14};
    }});
  assert.equal(JSON.parse((await run()).text).candidate,fixed);
  packet.candidate.hash=sha(initial);
  await assert.rejects(run,{kind:'local_runtime'});
});

test('protected JS command evidence and review binding cover the exact files, requirement and observed output',docker,async()=>{
  const fail=await runDeveloperChecks(initial,project);
  assert.equal(fail.status,'failed');
  let delivered;
  const execution=await runDeveloperChecks(fixed,project,f=>{delivered=f;},{requirementRevision:2});
  assert.equal(execution.status,'passed',execution.reason);
  assert.equal(delivered['README.md'],files['README.md']);
  const candidate={content:fixed,version:1,hash:sha(fixed)};
  const run={execution,evidenceDigest:await digest(execution)};
  assert(matchesExecution(execution,src,candidate,2));
  assert.equal(matchesExecution(execution,src,candidate,1),false);
  assert.equal(matchesExecution(execution,src,{...candidate,content:initial},2),false);
  assert.equal(matchesExecution({...execution,fileHashes:{...execution.fileHashes,'README.md':'0'.repeat(64)}},src,candidate,2),false);
  const review=sourceReviewBundle(project,candidate,2,run);
  assert.equal(review.scope.filesDigest,await digest(execution.fileHashes));
  assert.deepEqual(review.files,delivered);
  assert.equal(review.scope.patchDigest,await digest(review.patch)); assert.equal(review.scope.executionDigest,run.evidenceDigest);
});

test('normal job entry retains passing protected bytes and denies a simulated independent review',docker,async()=>{
  const worker={call:async({user,system})=>{
    const ack=/field must be exactly: ([0-9a-f]+)/.exec(system)[1];
    assert.match(user,/javascript-project.v1/);
    return {text:JSON.stringify({ack,candidate:fixed}),model:'stand-in-builder',usage:{inputTokens:1,outputTokens:1}};
  }};
  const {engine}=setup({workers:{fake:worker}});
  const {b,c}=await fakes(engine);
  const approvedCheck={request:goal,command:src.acceptance.command,filesDigest:src.baselineDigest};
  const job=await start(engine,b,c,{projectId:'static-project-repair',project,approvedCheck});
  assert.equal(job.status,'paused');assert.equal(job.blocked.reason,'no_independent_reviewer');
  assert.equal(job.checkRuns[0].status,'passed');assert.equal(job.candidates[0].content,fixed);
  const receipt=await engine.receipt(job.id);
  assert.deepEqual((await verifyReceipt(receipt,engine.checkpoint(job.id))).ok,true);
  assert.equal(receipt.acceptance,null);assert.equal(receipt.costs.calls,1);
});

