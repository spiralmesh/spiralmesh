import test from 'node:test';
import assert from 'node:assert/strict';
import { LOCAL_MODEL_DIGEST, builderContext, isPinnedLocalOllama, runLocalProjectTurn } from '../src/adapters/local-project.js';
const connection={kind:'ollama',baseUrl:'http://127.0.0.1:11434',model:'article11:3.0',pin:{digest:LOCAL_MODEL_DIGEST}};
const env={format:'spiralmesh.local-ollama.v1',model:connection.model,digest:LOCAL_MODEL_DIGEST,tools:true,runtimeId:'a'.repeat(64),transport:'docker-network-none',contextLength:4096};
connection.localQualification=env;
const manifest='spiralmesh-project.json',file='custom-settings.json';
function fixture(override={}) {
 const seen=[], probe=[],scopeCalls=[],source={untouched:'retain',seconds:18},carry={...source,another:'preserve me'};
 const packet={source:{profile:'project-command.v1',editableFile:file},project:{files:{[manifest]:JSON.stringify({editableFile:file}),[file]:JSON.stringify(source)}},goal:'Choose a 12 second timeout',criteria:['seconds=12'],requirementRevision:3,checks:{latest:[]},baseline:{results:[]},continuation:{previousOutcome:'interrupted',priorAttemptId:'old',baselineDigest:'c'.repeat(64),unfinishedDraft:{path:file,content:JSON.stringify(carry)}}};
 const actions=[{tool:'read_file',path:manifest},{tool:'read_file',path:file},{tool:'check_edit',edits:[{key:'seconds',valueJson:'14'}]},{tool:'check_edit',edits:[{key:'seconds',valueJson:'12'}]}];
 const projectTurn={packet,ack:'confirmed',modelDigest:LOCAL_MODEL_DIGEST,assertCurrent:()=>60000,recordStep:async()=>{},beforeNext:async()=>{scopeCalls.push(1);return {timeoutMs:60000}},checkCandidate:async text=>{const value=JSON.parse(text);probe.push(value);const status=value.seconds===12?'passed':'failed';return {status,results:[{id:'custom-check',status,detail:'seconds expected 12'}]}},...override};
 const request=async(endpoint,request)=>{seen.push(JSON.parse(request.messages[1].content));return {model:connection.model,done:true,done_reason:'stop',message:{content:JSON.stringify(actions[seen.length-1])},prompt_eval_count:5,eval_count:8}};
 return {packet,seen,probe,scopeCalls,actions,env,args:{connection,projectTurn,timeoutMs:60000,maxOutputTokens:256},deps:{qualify:async()=>env,request}};
}
test('the approved model discovers the editable path, preserves a partial artifact, and repairs against the trusted command result',async()=>{
 const f=fixture(), result=await runLocalProjectTurn(f.args,f.deps), reply=JSON.parse(result.text);
 assert.equal(f.seen.length,4);assert.equal(f.scopeCalls.length,3);
 assert.equal(JSON.stringify(f.seen[0]).includes(file),false);assert.equal(f.seen[1].context.manifest,JSON.stringify({editableFile:file}));
 assert.equal(f.seen[3].context.checkFeedback[0].status,'failed');
 assert.equal(f.seen[2].current.revision,3); assert.equal(JSON.parse(reply.candidate).another,'preserve me');
 assert.equal(reply.contextUse.priorAttemptId,'old');assert.equal(reply.ack,'confirmed');
 assert.deepEqual(result.localTrace.steps.map(x=>x.tool),['read_file','read_file','check_edit','check_edit']);
 assert.deepEqual(result.usage,{inputTokens:20,outputTokens:32});
});
test('a root limit, a denied path or an unverifiable transport stops local progress',async()=>{
 let f=fixture({beforeNext:async()=>{throw Object.assign(Error(),{kind:'local_limit'})}});
 await assert.rejects(()=>runLocalProjectTurn(f.args,f.deps),{kind:'local_limit'});assert.equal(f.seen.length,1);
 f=fixture();f.actions[1].path='other.json'; await assert.rejects(()=>runLocalProjectTurn(f.args,f.deps),{kind:'local_capability'});assert.equal(f.probe.length,0);
 f=fixture();f.deps.qualify=async()=>({...env,runtimeId:'b'.repeat(64)});await assert.rejects(()=>runLocalProjectTurn(f.args,f.deps),{kind:'local_runtime'});assert.equal(f.seen.length,0);
 assert.equal(isPinnedLocalOllama({...connection,baseUrl:'http://127.0.0.2:11434'}),false);assert.equal(isPinnedLocalOllama({...connection,model:'test:cloud'}),false);
});
test('insufficient measured context preserves state before any send, and stop during attestation blocks first send',async()=>{
 let f=fixture();f.deps.qualify=async()=>({...env,contextLength:128});await assert.rejects(()=>runLocalProjectTurn(f.args,f.deps),{kind:'local_capability'});assert.equal(f.seen.length,0);
 f=fixture({assertCurrent:()=>{throw Object.assign(Error(),{kind:'local_limit'})}});await assert.rejects(()=>runLocalProjectTurn(f.args,f.deps),{kind:'local_limit'});assert.equal(f.seen.length,0);
});
test('cold pinned weights may load on the first normal request; completion needs matching resident context',async()=>{
  const declared={model_info:{'general.architecture':'gemma4','gemma4.context_length':131072}};
  const cold=builderContext(declared,undefined,LOCAL_MODEL_DIGEST);
  assert.equal(cold.contextLength,32768);assert.equal(cold.loadedContextLength,null);
  assert.throws(()=>builderContext({},undefined,LOCAL_MODEL_DIGEST),{kind:'local_runtime'});
  assert.throws(()=>builderContext(declared,{digest:'wrong',context_length:8192},LOCAL_MODEL_DIGEST),{kind:'local_runtime'});
  for(const observed of [false,true]){
    const f=fixture();let lastCtx,polls=0;
    const request=f.deps.request;
    f.deps.request=(endpoint,body)=>{assert.equal(endpoint,'/api/chat');lastCtx=body.options.num_ctx;return request(endpoint,body);};
    f.deps.qualify=async()=>({...env,...(++polls===1 || !observed?cold:
      builderContext(declared,{digest:LOCAL_MODEL_DIGEST,context_length:lastCtx,size:1,size_vram:1},LOCAL_MODEL_DIGEST))});
    if(observed) assert.equal((await runLocalProjectTurn(f.args,f.deps)).localTrace.calls,4);
    else await assert.rejects(runLocalProjectTurn(f.args,f.deps),{kind:'local_runtime'});
    assert.equal(lastCtx,4096);assert.equal(polls,2);
  }
});

test('local refusal sends no alternate generation; unaffected JSON source bytes survive positional edits',async()=>{
  const decline=fixture();decline.actions[0]={tool:'decline'};
  await assert.rejects(()=>runLocalProjectTurn(decline.args,decline.deps),{kind:'refused_by_model'});assert.equal(decline.seen.length,1);
  const f=fixture();const raw=' {\r\n "x": {"literal": "braces ],[,comma }"},\r\n "seconds" : 18, "list": [1, 2] }\r\n';
  f.packet.continuation.unfinishedDraft.content=raw;
  const r=await runLocalProjectTurn(f.args,f.deps);
  assert.equal(JSON.parse(r.text).candidate,raw.replace(' : 18',' : 12'));
});
