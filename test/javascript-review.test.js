import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalModel } from '../src/prices.js';
import { independentSourceReviewer, verifyReceipt } from '../src/jobs.js';
import { REVIEW_MODEL,REVIEW_MANIFEST,REVIEW_WEIGHT,BUILD_WEIGHT,REVIEW_OUTPUT_LIMIT,reviewTurn,normalizedSourceReview,isReviewConnection } from '../src/adapters/local-review.js';
import { gemmaReviewer, graniteReviewer, gptossReviewer } from '../src/worker-profile.js';
import { sha } from '../src/javascript-project.js';
import { LOCAL_MODEL_DIGEST,runLocalProjectTurn } from '../src/adapters/local-project.js';
import { setup, PERSON, start } from './job_helpers.js';
import { developerSource,normalizeDeveloperProject } from '../src/project-router-v2.js';
import { digest } from '../src/canon.js';
import { spawnSync } from 'node:child_process';
import { IMAGE } from '../src/project-command.js';

const q={format:'spiralmesh.local-review.v1',model:REVIEW_MODEL,digest:REVIEW_MANIFEST,weightDigest:REVIEW_WEIGHT,architecture:'gpt-oss',contextLength:131072,templateSource:'harmony',templateDigest:gptossReviewer.templateDigest,runtimeId:'7'.repeat(64),transport:'installed-ollama'};
const builderQ={...q,format:'spiralmesh.local-ollama.v1',model:'article11:3.0',digest:LOCAL_MODEL_DIGEST,weightDigest:BUILD_WEIGHT,architecture:'gemma4',contextLength:32768,tools:true};
const c={id:'c',kind:'ollama',baseUrl:'http://127.0.0.1:11434',model:REVIEW_MODEL,modelIdentity:canonicalModel(REVIEW_MODEL),
  principalId:'reviewer',modelKnown:true,pin:{digest:REVIEW_MANIFEST},localQualification:q};
test('IBM screening requires the IBM weights, template and runtime and uses the same artifact-bound verdict',async()=>{
  const spec=graniteReviewer;
  const identity={format:q.format,transport:q.transport,runtimeId:q.runtimeId,model:spec.model,digest:spec.digest,
    weightDigest:spec.weight,architecture:'granite',contextLength:131072,templateSource:'gguf_chat_template',templateDigest:spec.templateDigest};
  const conn={kind:'ollama',baseUrl:c.baseUrl,model:spec.model,pin:{digest:spec.digest},localQualification:identity};
  assert.equal(isReviewConnection(conn,spec),true);
  assert.equal(isReviewConnection(conn,{...spec}),false);
  assert.equal(isReviewConnection(c,gemmaReviewer),false);
  for(const field of ['weightDigest','templateDigest','templateSource','runtimeId','architecture','contextLength']){
    assert.equal(isReviewConnection({...conn,localQualification:{...identity,[field]:'wrong'}},spec),false,field);
  }
  const binding='5'.repeat(64);
  const packet={job:{id:'unit'},requirementRevision:1,next:{action:'review'},
    reviewBundle:{binding,request:'Review this change.',files:{'a.js':'const a = 1;'},patch:{files:[]},execution:{status:'passed'}}};
  const turn={modelDigest:spec.digest,packet,ack:'unit',assertCurrent:()=>5000,startGeneration:async()=>{},observeGeneration:async()=>{}};
  for(const returned of [binding,binding.slice(1),'6'.repeat(64)]){
    let dispatches=0;
    const review=reviewTurn({connection:conn,projectTurn:turn,maxOutputTokens:3072,timeoutMs:5000},
      {profile:spec,qualify:async()=>identity,request:async(route,body)=>{
        if(route==='/api/ps') return {models:[{name:spec.model,digest:spec.digest,context_length:40960}]};
        assert.equal(route,'/api/chat');
        assert.equal(body.model,spec.model);
        assert.equal(body.think,false);
        assert.equal(body.options.num_predict,2048);
        assert.equal(body.options.temperature,1);
        assert.equal(body.options.top_p,.95);
        assert.equal(body.format.properties.findings.items.properties.observed.maxLength,640);
        assert.deepEqual(body.format.properties.reviewBinding,{type:'string',enum:[binding]});
        dispatches++;
        return {model:spec.model,done:true,done_reason:'stop',message:{role:'assistant',content:JSON.stringify({
          reviewBinding:returned,decision:'pass',findings:[]})}};
      }});
    if(returned!==binding) await assert.rejects(review,/did not bind/);
    else assert.equal(JSON.parse((await review).text).verdict,'pass');
    assert.equal(dispatches,1);
  }
});
const cur={version:1,attemptId:'local',connectionId:'b'};
const contributors={b:{id:'b',kind:'ollama',principalId:'builder'},p:{id:'p',kind:'manual',principalId:'primary'}};
const base={candidates:[cur],attempts:[{id:'local',connectionId:'b',model:'article11:3.0',modelWeightDigest:BUILD_WEIGHT},
  {id:'native',connectionId:'p',nativeEvidence:{model:'codex-example'}}],
  events:[{seq:1,type:'terminal.files_captured',data:{attemptId:'native'}},{seq:2,type:'local.checkpoint',data:{attemptId:'local'}},
    {seq:3,type:'candidate.added',data:{version:1}}]};
test('source reviewer accounts for every native and local checkpoint contributor, identity aliases and equal GGUF weights',()=>{
  const ok=job=>independentSourceReviewer(job,cur,c,id=>contributors[id],c.model);
  assert.equal(ok(base),true);
  for (const change of [x=>x.attempts.pop(),x=>{x.attempts[1].nativeEvidence.model=null;},x=>{x.attempts[1].nativeEvidence.model=REVIEW_MODEL;},
    x=>{x.attempts[0].modelWeightDigest=REVIEW_WEIGHT;},x=>{x.events[1].data.attemptId='missing';},x=>{x.attempts[0].model='';}]) {
    const x=structuredClone(base);change(x);assert.equal(ok(x),false);
  }
});
test('one mocked local review call fixes context, returns the model binding and rejects a stale response',async()=>{
  const binding='a'.repeat(64),packet={job:{id:'job'},requirementRevision:1,criteria:['criterion'],next:{action:'review'},
    reviewBundle:{binding,request:'A test request',files:{'lib/x.js':'example'},patch:[],execution:{status:'passed'}}};
  const at={file:'lib/x.js',line:1};
  const finding={a_entry:at,b_divergence:{...at,end_line:1},c_destination:{...at,place:'at'},criterion:'criterion',witness:'additional counterexample',observed:'Calling example with 0 returns a string instead of a number.',required_change:'Return the required number.'};
  for (const outcome of ['valid','limited','stale','truncated','missingStop','unknownStop','wrongRole','invalidDone','providerError','contradiction','ungrounded','emptyFail','grounded','redPass','fakeWitness']) {
    const observed=[],calls=[];
    const approvedTokens=outcome==='limited'?700:4096;
    packet.reviewBundle.execution.status=outcome==='redPass'?'failed':'passed';
    const projectTurn={packet,ack:'packet',modelDigest:REVIEW_MANIFEST,assertCurrent:()=>30000,startGeneration:async()=>{},observeGeneration:async x=>observed.push(x)};
    const run=()=>reviewTurn({connection:c,projectTurn,maxOutputTokens:approvedTokens,timeoutMs:30000},{qualify:async()=>q,
      request:async(endpoint,body)=>{
        if(endpoint==='/api/ps') return {models:[{name:REVIEW_MODEL,digest:REVIEW_MANIFEST,context_length:131072}]};
        calls.push(body);
        assert.equal(JSON.parse(body.messages[1].content).files['lib/x.js'],'example');assert.equal(body.options.num_predict,Math.min(approvedTokens,REVIEW_OUTPUT_LIMIT));
        assert.equal(body.format.properties.findings.maxItems,1);
        assert.deepEqual(body.format.properties.findings.items.properties.c_destination.properties.place,{type:'string',enum:['at','after']});
        assert.equal(body.shift,false);
        assert.equal(body.truncate,false);
        assert.equal(body.think,'medium');
        assert.deepEqual(body.options,{num_ctx:40960,num_predict:Math.min(approvedTokens,REVIEW_OUTPUT_LIMIT),temperature:1,top_p:1,top_k:64,seed:41411});
        const decision=['ungrounded','emptyFail','grounded','fakeWitness'].includes(outcome)?'fail':'pass';
        const findings=['contradiction','grounded'].includes(outcome)?[finding]:
          outcome==='ungrounded'?[{...finding,b_divergence:{...at,line:3,end_line:3}}]:outcome==='fakeWitness'?[{...finding,witness:'a passing assertion'}]:[];
        const reason={truncated:'length',missingStop:null,unknownStop:'cancelled'}[outcome];
        return {model:REVIEW_MODEL,done:outcome==='invalidDone'?'true':true,error:outcome==='providerError'?'failed':undefined,
          done_reason:reason===null?undefined:(reason??'stop'),prompt_eval_count:74,eval_count:outcome==='truncated'?REVIEW_OUTPUT_LIMIT:41,
          message:{role:outcome==='wrongRole'?'user':'assistant',content:outcome==='truncated'?'{"findings":[':JSON.stringify({reviewBinding:outcome==='stale'?'wrong':binding,decision,findings})}};
      }});
    if(outcome==='truncated') await assert.rejects(run,{kind:'local_capability',detailCode:'local_review_truncated'});
    else if(['missingStop','unknownStop','wrongRole','invalidDone','providerError'].includes(outcome)) await assert.rejects(run,{kind:'local_runtime'});
    else if(outcome==='stale') await assert.rejects(run,/did not bind/);
    else if(['contradiction','ungrounded','emptyFail','redPass','fakeWitness'].includes(outcome)) await assert.rejects(run,{kind:'local_capability',detailCode:'local_reply'});
    else {
      const review=JSON.parse((await run()).text);
      assert.equal(review.reviewBinding,binding);
      assert.equal(review.verdict,outcome==='grounded'?'fail':'pass');
      if (outcome==='grounded') assert.equal(review.findings[0].evidence,'path lib/x.js:1 -> lib/x.js:1 -> lib/x.js:1\nlib/x.js:1\nexample\n'+finding.observed);
    }
    assert.equal(calls.length,1);assert.equal(observed[0].contentDigest,sha(observed[0].rawReview));
  }
});

test('checks quoted as failures must agree with the stored output, while archived v2 reviews retain their interpretation',()=>{
  const packet={criteria:['Preserve values'],reviewBundle:{binding:'fixture',request:'Change a value',files:{'value.js':'// fixture\nmodule.exports=3;'},
    execution:{status:'failed',results:[{label:'test values',status:'failed',actual:1}],executions:[{stdout:JSON.stringify({checks:{oldValue:true,newValue:false}})}]}}};
  const at={file:'value.js',line:1};
  const finding={criterion:'Preserve values',file:'value.js',line:1,end_line:1,a_entry:at,b_divergence:{...at,end_line:1},c_destination:at,
    witness:'newValue',observed:'newValue: false',proposed_fix:'Change the input value.'};
  const review=observed=>({decision:'fail',reviewBinding:'fixture',findings:[{...finding,observed}]});
  const {file:_f,line:_l,end_line:_e,...shape}=finding;
  const current=observed=>({decision:'fail',reviewBinding:'fixture',findings:[{...shape,c_destination:{...at,place:'at'},observed}]});
  assert.equal(normalizedSourceReview(current('newValue: false.'),packet,'spiralmesh.source-review.v10')?.verdict,'fail');
  assert.equal(normalizedSourceReview(review('newValue: false.'),packet,'spiralmesh.source-review.v10'),null,'v10 refuses keys outside its schema');
  // v11 (assessment only) applies the same quoted-failure rule to its required_change field.
  const v11=observed=>{const {proposed_fix,...rest}=shape;return {decision:'fail',reviewBinding:'fixture',findings:[{...rest,c_destination:{...at,place:'at'},required_change:proposed_fix,observed}]};};
  assert.equal(normalizedSourceReview(v11('newValue: false.'),packet)?.verdict,'fail');
  assert.equal(normalizedSourceReview(current('newValue: false.'),packet),null,'v11 refuses the v10 repair field');
  for (const observed of ['oldValue: false','oldValue: true','module.exports=3;',finding.proposed_fix]) assert.equal(normalizedSourceReview(v11(observed),packet),null,observed);
  assert.equal(normalizedSourceReview(review('newValue: false.'),packet,'spiralmesh.source-review.v9')?.verdict,'fail');
  assert.equal(normalizedSourceReview(review('newValue: false'),packet,'spiralmesh.source-review.v3')?.verdict,'fail');
  assert.equal(normalizedSourceReview(current('oldValue: false.'),packet,'spiralmesh.source-review.v10'),null);
  for (const observed of ['oldValue: false','oldValue: true','module.exports=3;',finding.proposed_fix]) {
    assert.equal(normalizedSourceReview(current(observed),packet,'spiralmesh.source-review.v10'),null);
    assert.equal(normalizedSourceReview(review(observed),packet,'spiralmesh.source-review.v9'),null);
    assert.equal(normalizedSourceReview(review(observed),packet,'spiralmesh.source-review.v2')?.verdict,'fail');
  }
  assert.equal(normalizedSourceReview(review('newValue: false'),packet,'unknown-format'),null);
});

test('new reviews require complete findings and preserve the recorded meaning of a historical fragment',()=>{
  const packet={criteria:['callback'],reviewBundle:{binding:'fixture',request:'Use the supplied callback.',files:{'config.js':'return load(file);'},execution:{status:'failed'}}};
  const at={file:'config.js',line:1};
  const finding={criterion:'callback',file:'config.js',line:1,end_line:1,a_entry:at,b_divergence:{...at,end_line:1},c_destination:at,witness:'additional counterexample',
    observed:'The defaults loader reads the file. However, the loader only passes',
    proposed_fix:'Dispatch to the supplied callback when the path is a string,'};
  const raw={decision:'fail',findings:[finding],reviewBinding:'fixture'};
  assert.equal(normalizedSourceReview(raw,packet,'spiralmesh.source-review.v3')?.verdict,'fail');
  assert.equal(normalizedSourceReview(raw,packet,'spiralmesh.source-review.v9'),null);
  finding.observed='With a defaults filename and a custom reader, the implementation selects the internal parser. The custom reader never receives the original string and filename, so returning a different configuration from the custom reader cannot change the selected defaults.';
  assert.ok(finding.observed.length>210);
  assert.equal(normalizedSourceReview(raw,packet,'spiralmesh.source-review.v9'),null);
  finding.proposed_fix='Call the custom reader with the file contents and resolved filename.';
  assert.equal(normalizedSourceReview(raw,packet,'spiralmesh.source-review.v9')?.verdict,'fail');
  assert.equal(normalizedSourceReview(raw,packet,'spiralmesh.source-review.v3'),null);
  finding.observed='x'.repeat(640)+'.';
  assert.equal(normalizedSourceReview(raw,packet,'spiralmesh.source-review.v9'),null);
  // v10: a normally completed reply is not judged by a field's last characters; a field at its cap is still refused.
  const {file:_f,line:_l,end_line:_e,...shape}=finding;
  const v10=change=>normalizedSourceReview({decision:'fail',reviewBinding:'fixture',findings:[{...shape,c_destination:{...at,place:'at'},...change}]},packet,'spiralmesh.source-review.v10');
  assert.equal(v10({observed:'The loader only passes the text',proposed_fix:'Dispatch to the supplied callback when the path is a string,'})?.verdict,'fail');
  assert.equal(v10({observed:'x'.repeat(640)}),null);
  assert.equal(v10({observed:'The loader only passes the text.',proposed_fix:'x'.repeat(2000)}),null);
});

const host=process.platform==='win32'?'npipe:////./pipe/docker_engine':'unix:///var/run/docker.sock';

test('archived v6 reviews keep their quote rule: invented call site, fabricated trace and an already implemented literal repair',()=>{
  const files={'main.js':'if (fast) return decode(data, id);\nreturn internal(data);','test.js':'// protected fixture'};
  const command=['node','test.js'];
  const stdout=JSON.stringify({checks:{callback:false},observations:{slow:[],fast:[{id:2}]}});
  const execution={status:'failed',results:[{label:'node test.js',status:'failed',actual:1}],
    acceptance:{command:[command],protectedFiles:{'test.js':sha(files['test.js'])}},executions:[{command,stdout}]};
  const packet={reviewBundle:{request:'Use the selected decoder.',files,binding:'fixture',execution}};
  const finding={criterion:packet.reviewBundle.request,file:'main.js',line:2,source_quote:files['main.js'].split('\n')[1],
    trace_fact:'run 1 / slow / 0 recorded',witness:'callback',observed:'The slow branch calls the internal decoder, bypassing the selected callback.',
    proposed_fix:'Route the slow input through the selected decoder while keeping fast inputs unchanged.'};
  const review=(change,version='spiralmesh.source-review.v6')=>normalizedSourceReview({decision:'fail',reviewBinding:'fixture',findings:[{...finding,...change}]},packet,version);
  assert.equal(review({})?.verdict,'fail');
  assert.equal(review({source_quote:'return decode(data);'}),null);
  assert.equal(review({trace_fact:'run 1 / slow / 1 recorded'}),null);
  const wrong={line:1,source_quote:files['main.js'].split('\n')[0],observed:'The fast path only passes the data.',
    proposed_fix:'Change `decode(data)` to `decode(data, id)`.'};
  assert.equal(review(wrong,'spiralmesh.source-review.v5')?.verdict,'fail');
  assert.equal(review(wrong),null);
  assert.equal(review({proposed_fix:'Replace `internal(data)` with `decode(data, id)`.'})?.verdict,'fail');
  execution.acceptance.protectedFiles['test.js']='0'.repeat(64);
  assert.equal(review({}),null);
});

test('v7 reviews cite file, line and end_line; the engine reads the cited lines and validates the range',()=>{
  const files={'main.js':'if (fast) return decode(data, id);\nreturn internal(data);\n\n// end','test.js':'// protected fixture',
    'long.js':Array.from({length:12},(_,i)=>'line'+(i+1)+';').join('\n')};
  const command=['node','test.js'];
  const stdout=JSON.stringify({checks:{callback:false},observations:{slow:[],fast:[{id:2}]}});
  const execution={status:'failed',results:[{label:'node test.js',status:'failed',actual:1}],
    acceptance:{command:[command],protectedFiles:{'test.js':sha(files['test.js'])}},executions:[{command,stdout}]};
  const packet={reviewBundle:{request:'Use the selected decoder.',files,binding:'fixture',execution}};
  const finding={criterion:packet.reviewBundle.request,witness:'callback',trace_fact:'run 1 / slow / 0 recorded',
    observed:'The slow branch calls the internal decoder, bypassing the selected callback.',file:'main.js',line:2,end_line:2,
    proposed_fix:'Route the slow input through the selected decoder while keeping fast inputs unchanged.'};
  const review=change=>normalizedSourceReview({decision:'fail',reviewBinding:'fixture',findings:[{...finding,...change}]},packet,'spiralmesh.source-review.v7');
  const admitted=review({});
  assert.equal(admitted?.verdict,'fail');
  assert.equal(admitted.findings[0].evidence,'main.js:2\nreturn internal(data);\nrun 1 / slow / 0 recorded\n'+finding.observed);
  // A model-typed quote is not evidence in v7: an invented one is ignored and the engine text stands.
  assert.equal(review({source_quote:'return decode(data);'})?.findings[0].evidence,admitted.findings[0].evidence);
  const block=review({line:1,end_line:2});
  assert.equal(block?.findings[0].evidence.split('\n').slice(0,3).join('\n'),'main.js:1-2\nif (fast) return decode(data, id);\nreturn internal(data);');
  for (const bad of [{end_line:undefined},{end_line:1},{line:3,end_line:3},{line:2,end_line:5},{line:5,end_line:5},{line:0,end_line:1},
    {line:1.5,end_line:2},{file:'missing.js'},{file:'long.js',line:1,end_line:9},{trace_fact:'run 1 / slow / 1 recorded'},{trace_fact:undefined}])
    assert.equal(review(bad),null,JSON.stringify(bad));
  assert.equal(review({file:'long.js',line:1,end_line:8})?.verdict,'fail');
  // Literal replacement guard, scoped to the cited range: an already implemented literal is refused,
  // reuse of code from another branch is admitted.
  assert.equal(review({line:1,end_line:1,observed:'The fast path only passes the data.',proposed_fix:'Change `decode(data)` to `decode(data, id)`.'}),null);
  assert.equal(review({proposed_fix:'Replace `internal(data)` with `decode(data, id)`.'})?.verdict,'fail');
  assert.equal(review({proposed_fix:'x'.repeat(1199)+'.'}),null);
  assert.equal(review({observed:'x'.repeat(639)+'.'}),null);
  execution.acceptance.protectedFiles['test.js']='0'.repeat(64);
  assert.equal(review({}),null);
});

test('v8 reviews cite a path: the engine reads entry, divergence and destination, and the divergence is the branch to change',()=>{
  const files={'main.js':'function load(input, decode) {\n  if (fast) return decode(data, id);\n  return internal(data);\n}\n\n// end','test.js':'// protected fixture'};
  const command=['node','test.js'];
  const stdout=JSON.stringify({checks:{callback:false},observations:{slow:[],fast:[{id:2}]}});
  const execution={status:'failed',results:[{label:'node test.js',status:'failed',actual:1}],
    acceptance:{command:[command],protectedFiles:{'test.js':sha(files['test.js'])}},executions:[{command,stdout}]};
  const packet={reviewBundle:{request:'Use the selected decoder.',files,binding:'fixture',execution}};
  const finding={a_entry:{file:'main.js',line:1},b_divergence:{file:'main.js',line:3,end_line:3},c_destination:{file:'main.js',line:2},
    criterion:packet.reviewBundle.request,witness:'callback',trace_fact:'run 1 / slow / 0 recorded',
    observed:'The slow branch calls the internal decoder, bypassing the selected callback.',
    proposed_fix:'Route the slow input through the selected decoder while keeping fast inputs unchanged.'};
  const review=change=>normalizedSourceReview({decision:'fail',reviewBinding:'fixture',findings:[{...finding,...change}]},packet,'spiralmesh.source-review.v8');
  const admitted=review({});
  assert.equal(admitted?.verdict,'fail');
  assert.equal(admitted.findings[0].evidence,'path main.js:1 -> main.js:3 -> main.js:2\nmain.js:3\n  return internal(data);\nrun 1 / slow / 0 recorded\n'+finding.observed);
  for (const bad of [{a_entry:undefined},{c_destination:undefined},{b_divergence:undefined},{a_entry:'main.js:1'},
    {a_entry:{file:'main.js',line:5}},{c_destination:{file:'missing.js',line:1}},{b_divergence:{file:'main.js',line:3}},
    {b_divergence:{file:'main.js',line:3,end_line:2}},{b_divergence:{file:'main.js',line:1,end_line:9}},{trace_fact:'run 1 / slow / 1 recorded'},
    {b_divergence:undefined,file:'main.js',line:3,end_line:3}])
    assert.equal(review(bad),null,JSON.stringify(bad));
  assert.equal(review({b_divergence:{file:'main.js',line:2,end_line:2},proposed_fix:'Change `decode(data)` to `decode(data, id)`.'}),null);
  assert.equal(review({proposed_fix:'Replace `internal(data)` with `decode(data, id)`.'})?.verdict,'fail');
  execution.acceptance.protectedFiles['test.js']='0'.repeat(64);
  assert.equal(review({}),null);
});

const probe=spawnSync('docker',['--host',host,'image','inspect',IMAGE],{windowsHide:true,timeout:5000});
test('in-memory transport contract checks the successful JS receipt, accounting, and tampered independent acceptance',{skip:probe.status===0?false:'Pinned Docker image unavailable'},async()=>{
  // This is a protocol unit test with injected replies; no persisted job or model run is produced.
  const manifest={format:'spiralmesh.javascript-project.v1',editableFiles:['value.js'],commands:[['node','test/check.js']],
    changes:[{request:'Use value 3.',examples:['The value is 3.']}]};
  const p=normalizeDeveloperProject({files:{'spiralmesh-project.json':JSON.stringify(manifest),'value.js':'module.exports=1;\n',
    'test/check.js':"require('node:assert').equal(require('../value.js'),3)"},request:manifest.changes[0].request});
  const added=[],src=developerSource(p);
  let conflictingVerdict=false,dissentLeft=0,fixRequest='';
  const qualify=async({connection})=>connection.model===REVIEW_MODEL?q:builderQ;
  const mock={qualify,listModels:async()=>({models:[{id:REVIEW_MODEL,digest:REVIEW_MANIFEST},{id:builderQ.model,digest:LOCAL_MODEL_DIGEST}]}),
    call:async args=>runLocalProjectTurn(args,{qualify,request:async(endpoint,body)=>{
      if(endpoint==='/api/ps')return {models:[{name:REVIEW_MODEL,digest:REVIEW_MANIFEST,context_length:131072}]};
      added.push(body.model);
      const dissentNow=body.model===REVIEW_MODEL && dissentLeft>0;
      if(dissentNow) dissentLeft--;
      const editable=body.model===REVIEW_MODEL?null:JSON.parse(body.messages[1].content).context.editableSources['value.js'];
      if(editable==='module.exports=3;\n') fixRequest=body.messages[1].content;
      const findings=conflictingVerdict?[{criterion:'The value is 3.',severity:'blocking',evidence:'value.js',proposed_fix:'module.exports='}]:
        dissentNow?[{a_entry:{file:'value.js',line:1},b_divergence:{file:'value.js',line:1,end_line:1},c_destination:{file:'value.js',line:1,place:'at'},
          criterion:'The value is 3.',witness:'additional counterexample',observed:'With an empty request the result is 2.',required_change:'Return 3 for empty requests.'}]:[];
      const response=body.model===REVIEW_MODEL?{reviewBinding:JSON.parse(body.messages[1].content).reviewBinding,decision:dissentNow?'fail':'pass',findings}:
        editable==='module.exports=3;\n'?{tool:'check_edit',edits:[{path:'value.js',find:'=3;',replace:'=3; // three for every request'}]}:
        {tool:'check_edit',edits:[{path:'value.js',find:'=1',replace:'=3'}]};
      return {model:body.model,done:true,done_reason:'stop',prompt_eval_count:30,eval_count:22,message:{role:'assistant',content:JSON.stringify(response)}};
    }})};
  const {engine}=setup({workers:{ollama:mock}});
  const connect=async(model,role)=>{const v=await engine.addConnection(PERSON,{kind:'ollama',baseUrl:'http://127.0.0.1:11434',model,capabilities:[role]});
    assert.equal((await engine.testConnection(PERSON,v.id)).qualifiedLocal,true);return v;};
  const b=await connect(builderQ.model,'build'), checker=await connect(REVIEW_MODEL,'review');
  const view=await start(engine,b,checker,{projectId:'static-project-repair',project:p,
    approvedCheck:{request:p.request,command:src.acceptance.command,filesDigest:src.baselineDigest}});
  assert.equal(view.status,'complete',JSON.stringify({blocked:view.blocked,decisions:view.decisions,errors:view.attempts.map(x=>x.error)}));
  const r=await engine.receipt(view.id);
  assert.deepEqual(added,[builderQ.model,REVIEW_MODEL]);assert.equal(r.costs.calls,2);
  assert.equal(r.attempts[1].sourceGenerations.length,1);assert.equal(r.reviews[0].countsAsIndependent,true);
  assert.equal((await verifyReceipt(r,engine.checkpoint(view.id))).ok,true);
  for (const change of [x=>{x.reviews[0].countsAsIndependent=false;},x=>{x.reviews[0].scope.executionDigest='0'.repeat(64);},
    x=>{x.attempts[1].reviewBinding='wrong';},x=>{x.attempts[1].output=x.attempts[1].output.replace('"pass"','"fail"');},
    x=>{x.attempts[1].modelWeightDigest=BUILD_WEIGHT;},x=>{x.attempts[0].modelWeightDigest=REVIEW_WEIGHT;}]) {
    const altered=structuredClone(r);change(altered);delete altered.payloadDigest;altered.payloadDigest=await digest(altered);
    assert.equal((await verifyReceipt(altered)).ok,false);
  }
  conflictingVerdict=true;added.length=0;
  const stopped=await start(engine,b,checker,{projectId:'static-project-repair',project:p,
    approvedCheck:{request:p.request,command:src.acceptance.command,filesDigest:src.baselineDigest}});
  const rejected=await engine.receipt(stopped.id);
  assert.equal(stopped.status,'paused');
  assert.equal(stopped.blocked.reason,'local_capability');
  assert.deepEqual(added,[builderQ.model,REVIEW_MODEL]);
  assert.equal(rejected.costs.repairRounds,0);
  assert.equal(rejected.reviews.length,0);
  assert.equal(rejected.acceptance,null);
  assert.equal(rejected.attempts[1].sourceGenerations.length,1);
  assert.equal((await verifyReceipt(rejected,engine.checkpoint(stopped.id))).ok,true);
  // Product owner decision (2026-12-01): a grounded finding on passing code goes to the builder, which implements the correction;
  // the protected checks and the independent review then run again on the new files.
  conflictingVerdict=false;dissentLeft=1;added.length=0;
  const dissent=await start(engine,b,checker,{projectId:'static-project-repair',project:p,
    approvedCheck:{request:p.request,command:src.acceptance.command,filesDigest:src.baselineDigest}});
  const held=await engine.receipt(dissent.id);
  assert.equal(dissent.status,'complete',JSON.stringify({blocked:dissent.blocked,decisions:dissent.decisions}));
  assert.deepEqual(added,[builderQ.model,REVIEW_MODEL,builderQ.model,REVIEW_MODEL]);
  assert.deepEqual(held.reviews.map(r=>r.verdict),['fail','pass']);
  assert.deepEqual(held.checkRuns.map(r=>r.status),['passed','passed']);
  assert.equal(held.costs.repairRounds,1);
  assert.equal(held.acceptance.version,2);
  assert.equal(JSON.parse(held.candidates[1].content)['value.js'],'module.exports=3; // three for every request\n');
  // The builder's repair request carried the reviewer's grounded finding.
  assert.match(fixRequest,/With an empty request the result is 2/);
  assert.equal((await verifyReceipt(held,engine.checkpoint(dissent.id))).ok,true);
});


test('a builder facing failing baseline checks receives their actual output',{skip:probe.status===0?false:'Pinned Docker image unavailable'},async()=>{
  // Product owner decision (2026-12-01): every builder turn that faces failing protected checks gets their actual results.
  const manifest={format:'spiralmesh.javascript-project.v1',editableFiles:['value.js'],commands:[['node','test/check.js']],
    changes:[{request:'Use value 3.',examples:['The value is 3.']}]};
  const p=normalizeDeveloperProject({files:{'spiralmesh-project.json':JSON.stringify(manifest),
    'value.js':"console.log('value module loaded with one');\nmodule.exports=1;\n",
    'test/check.js':"require('node:assert').equal(require('../value.js'),3)"},request:manifest.changes[0].request});
  const src=developerSource(p);
  let firstBuild=null;
  const qualify=async({connection})=>connection.model===REVIEW_MODEL?q:builderQ;
  const mock={qualify,listModels:async()=>({models:[{id:REVIEW_MODEL,digest:REVIEW_MANIFEST},{id:builderQ.model,digest:LOCAL_MODEL_DIGEST}]}),
    call:async args=>runLocalProjectTurn(args,{qualify,request:async(endpoint,body)=>{
      if(endpoint==='/api/ps')return {models:[{name:REVIEW_MODEL,digest:REVIEW_MANIFEST,context_length:131072}]};
      if(body.model!==REVIEW_MODEL) firstBuild??=JSON.parse(body.messages[1].content);
      const response=body.model===REVIEW_MODEL?{reviewBinding:JSON.parse(body.messages[1].content).reviewBinding,decision:'pass',findings:[]}:
        {tool:'check_edit',edits:[{path:'value.js',find:'=1;',replace:'=3;'}]};
      return {model:body.model,done:true,done_reason:'stop',prompt_eval_count:30,eval_count:22,message:{role:'assistant',content:JSON.stringify(response)}};
    }})};
  const {engine}=setup({workers:{ollama:mock}});
  const connect=async(model,role)=>{const v=await engine.addConnection(PERSON,{kind:'ollama',baseUrl:'http://127.0.0.1:11434',model,capabilities:[role]});
    assert.equal((await engine.testConnection(PERSON,v.id)).qualifiedLocal,true);return v;};
  const b=await connect(builderQ.model,'build'), checker=await connect(REVIEW_MODEL,'review');
  const view=await start(engine,b,checker,{projectId:'static-project-repair',project:p,
    approvedCheck:{request:p.request,command:src.acceptance.command,filesDigest:src.baselineDigest}});
  assert.equal(view.status,'complete',JSON.stringify({blocked:view.blocked,decisions:view.decisions}));
  const failed=firstBuild.context.feedback.find(f=>f.status==='failed');
  assert.equal(failed.test,'node test/check.js');
  assert.match(failed.output,/value module loaded with one/);
  assert.match(failed.detail,/AssertionError/);
  assert.equal((await verifyReceipt(await engine.receipt(view.id),engine.checkpoint(view.id))).ok,true);
});


test('gpt-oss review uses medium reasoning, keeps its reasoning out of the record, refuses tool calls and caps GPU layers only when asked',async()=>{
  const spec=gptossReviewer;
  const identity={format:'spiralmesh.local-review.v1',transport:'installed-ollama',runtimeId:'7'.repeat(64),model:spec.model,digest:spec.digest,
    weightDigest:spec.weight,architecture:'gpt-oss',contextLength:131072,templateSource:'harmony',templateDigest:spec.templateDigest};
  const conn={kind:'ollama',baseUrl:c.baseUrl,model:spec.model,pin:{digest:spec.digest},localQualification:identity};
  assert.equal(isReviewConnection(conn,spec),true);
  assert.equal(isReviewConnection(conn,graniteReviewer),false);
  assert.equal(isReviewConnection(conn,{...spec}),false);
  for(const field of ['weightDigest','templateDigest','templateSource','runtimeId','architecture','contextLength'])
    assert.equal(isReviewConnection({...conn,localQualification:{...identity,[field]:'wrong'}},spec),false,field);
  const binding='5'.repeat(64);
  const packet={job:{id:'unit'},requirementRevision:1,next:{action:'review'},
    reviewBundle:{binding,request:'Review this change.',files:{'a.js':'const a = 1;'},patch:{files:[]},execution:{status:'passed'}}};
  const saved=process.env.SPIRALMESH_REVIEW_GPU_LAYERS;
  try {
    for(const [setting,expected,reply] of [[undefined,undefined,'verdict'],['18',18,'verdict'],['all',undefined,'verdict'],[undefined,undefined,'tool']]){
      if(setting===undefined) delete process.env.SPIRALMESH_REVIEW_GPU_LAYERS; else process.env.SPIRALMESH_REVIEW_GPU_LAYERS=setting;
      const observed=[];
      const turn={modelDigest:spec.digest,packet,ack:'unit',assertCurrent:()=>5000,startGeneration:async()=>{},observeGeneration:async x=>observed.push(x)};
      const review=reviewTurn({connection:conn,projectTurn:turn,maxOutputTokens:20000,timeoutMs:5000},
        {profile:spec,qualify:async()=>identity,request:async(route,body)=>{
          if(route==='/api/ps') return {models:[{name:spec.model,digest:spec.digest,context_length:40960}]};
          assert.equal(route,'/api/chat');
          assert.equal(body.think,'medium');
          assert.equal(body.options.num_predict,8192);
          assert.equal(body.options.top_p,1);
          assert.equal(body.options.num_gpu,expected);
          assert.equal(body.format.properties.findings.items.properties.required_change.maxLength,1200);
          assert.equal(body.format.properties.findings.items.properties.proposed_fix,undefined);
          // The evidence is never the last message: a fixed closing line keeps the answer on the constrained reply.
          assert.deepEqual(body.messages.map(m=>m.role),['system','user','user']);
          assert.match(body.messages[2].content,/^Reply now with only the JSON review object, in exactly this shape: /);
          assert.match(body.messages[2].content,/even when every protected check passed\. Every cited line must be an existing line of code, never a blank line\.$/);
          assert.match(body.messages[0].content,/cite the existing line that the new code would follow, with place after/);
          assert.match(body.messages[0].content,/the builder writes the code, so you do not need to write it/);
          // v11 asks for no code, so the v10 exact-edit check is gone; the reviewer still checks that the source does not already
          // meet the part it reports.
          assert.doesNotMatch(body.messages[0].content,/give the replacement code/);
          assert.match(body.messages[0].content,/check that the source does not already meet that part of the request/);
          return {model:spec.model,done:true,done_reason:'stop',message:{role:'assistant',thinking:'private reasoning text',
            ...(reply==='tool'?{content:'',tool_calls:[{function:{name:'repo_browser.apply_patch',arguments:{}}}]}:
              {content:JSON.stringify({reviewBinding:binding,decision:'pass',findings:[]})})}};
        }});
      if(reply==='tool') await assert.rejects(review,{kind:'local_capability',detailCode:'local_tool_call'});
      else assert.equal(JSON.parse((await review).text).verdict,'pass');
      assert.equal(observed.length,1);
      assert.equal(observed[0].thinkingChars,'private reasoning text'.length);
      assert.equal(observed[0].thinkingDigest,sha('private reasoning text'));
      assert.equal(JSON.stringify(observed[0]).includes('private reasoning'),false);
    }
  } finally {
    if(saved===undefined) delete process.env.SPIRALMESH_REVIEW_GPU_LAYERS; else process.env.SPIRALMESH_REVIEW_GPU_LAYERS=saved;
  }
});

test('v9 accepts a complete multi-line exact edit; v8 receipts keep the single-line repair rule',()=>{
  const files={'index.js':'line one;\nif (x) {\n  y = load(x);\n}\nreturn y;\n'};
  const packet={criteria:['callback'],reviewBundle:{binding:'fixture',request:'Use the supplied callback.',files,execution:{status:'failed'}}};
  const edit='Replace lines 2 to 4:\n```js\nif (x) {\n  y = load(x);\n}\n```\nwith:\n```js\nif (x) {\n  y = callback(load(x), x);\n}\n```';
  const finding={a_entry:{file:'index.js',line:1},b_divergence:{file:'index.js',line:2,end_line:4},c_destination:{file:'index.js',line:5},
    criterion:'callback',witness:'additional counterexample',observed:'When x is set, the branch loads x without passing it to the supplied callback.',proposed_fix:edit};
  const raw={decision:'fail',findings:[finding],reviewBinding:'fixture'};
  const V9='spiralmesh.source-review.v9';
  const v9=normalizedSourceReview(raw,packet,V9);
  assert.equal(v9?.verdict,'fail');
  assert.equal(v9.findings[0].proposed_fix,edit);
  assert.equal(normalizedSourceReview(raw,packet,'spiralmesh.source-review.v8'),null);
  // A carriage return, a value at the cap (likely cut off), and an unfinished ending are refused.
  for(const fix of [edit.replace(/\n/g,'\r\n'),'x'.repeat(1999)+'.',edit+'\nthen also',edit.slice(0,-3)])
    assert.equal(normalizedSourceReview({...raw,findings:[{...finding,proposed_fix:fix}]},packet,V9),null,JSON.stringify(fix.slice(-12)));
  const single={...finding,proposed_fix:'Pass the loaded value and x to the supplied callback.'};
  assert.equal(normalizedSourceReview({...raw,findings:[single]},packet,'spiralmesh.source-review.v8')?.verdict,'fail');
  assert.equal(normalizedSourceReview({...raw,findings:[single]},packet,V9)?.verdict,'fail');
});

test('v10 anchors an inserted destination to existing code, judges completion without the last characters, and checks the reply keys exactly',()=>{
  // Line 4 is blank: the place where a repair would insert code between line 3 and line 5.
  const files={'index.js':'line one;\nif (x) {\n  y = load(x);\n\nreturn y;\n'};
  const packet={criteria:['callback'],reviewBundle:{binding:'fixture',request:'Use the supplied callback.',files,execution:{status:'failed'}}};
  const finding={a_entry:{file:'index.js',line:1},b_divergence:{file:'index.js',line:2,end_line:3},c_destination:{file:'index.js',line:3,place:'after'},
    criterion:'callback',witness:'additional counterexample',observed:'When x is set, the branch loads x without passing it to the supplied callback.',
    proposed_fix:'Replace lines 2 to 3 with:\n```js\nif (x) {\n  y = callback(load(x), x);\n```\n*** End of proposed changes ***'};
  const review=(change={},top={})=>normalizedSourceReview({decision:'fail',findings:[{...finding,...change}],reviewBinding:'fixture',...top},packet,'spiralmesh.source-review.v10');
  const admitted=review();
  assert.equal(admitted?.verdict,'fail','an ending marker after a normal stop is not refused for its last characters');
  assert.match(admitted.findings[0].evidence,/^path index\.js:1 -> index\.js:2-3 -> after index\.js:3\n/);
  assert.equal(normalizedSourceReview({decision:'fail',findings:[finding],reviewBinding:'fixture'},packet,'spiralmesh.source-review.v9'),null,'v9 keeps its ending rule');
  assert.equal(review({c_destination:{file:'index.js',line:3,place:'at'}})?.verdict,'fail');
  for (const [label,change] of [['blank line',{c_destination:{file:'index.js',line:4,place:'after'}}],['missing place',{c_destination:{file:'index.js',line:3}}],
    ['unknown place',{c_destination:{file:'index.js',line:3,place:'before'}}],['extra point key',{c_destination:{file:'index.js',line:3,place:'at',end_line:3}}],
    ['extra finding key',{source_quote:'y = load(x);'}],['repair at its cap',{proposed_fix:'x'.repeat(2000)}],['observed at its cap',{observed:'x'.repeat(640)}]])
    assert.equal(review(change),null,label);
  assert.equal(review({},{note:'extra'}),null,'extra reply key');
  assert.equal(normalizedSourceReview({observed:finding.observed,proposed_fix:finding.proposed_fix},packet,'spiralmesh.source-review.v10'),null,'a reply that left the schema');
});

test('v11 is assessment only: a grounded fail on passing code needs no replacement code, and invented or unbound findings are refused',()=>{
  // The acceptance reviewer's offline controls. A passing project whose code caps each loan instead of the member total.
  const files={'fees.js':'const limit = 500;\nfunction fee(balance, charge) {\n  return balance + Math.min(charge, limit);\n}\nmodule.exports = { fee };\n'};
  const packet={criteria:['Cap the total per member at 500 cents.'],reviewBundle:{binding:'fixture',request:'Charge overdue fees capped at 500 cents in total per member.',files,
    execution:{status:'passed',results:[{label:'node test/fees.js',status:'passed'}],executions:[{stdout:''}]}}};
  const finding={a_entry:{file:'fees.js',line:2},b_divergence:{file:'fees.js',line:3,end_line:3},c_destination:{file:'fees.js',line:3,place:'at'},
    criterion:'Cap the total per member at 500 cents.',observed:'Two loans of 400 cents each give a member 800 cents, because each charge is capped alone.',
    required_change:'Cap the running member total at the limit instead of capping each charge.',witness:'additional counterexample'};
  const reply=(change={},top={})=>({decision:'fail',findings:[{...finding,...change}],reviewBinding:'fixture',...top});
  const admitted=normalizedSourceReview(reply(),packet);
  assert.equal(admitted?.verdict,'fail','a grounded fail on a passing project, in words only');
  assert.equal(admitted.findings[0].proposed_fix,finding.required_change,'the builder receives what must change');
  assert.match(admitted.findings[0].evidence,/^path fees\.js:2 -> fees\.js:3 -> fees\.js:3\n/);
  // Multi-line words are allowed; an exact edit is allowed but never required.
  assert.equal(normalizedSourceReview(reply({required_change:'Keep the per-loan charge.\nCap the sum instead.'}),packet)?.verdict,'fail');
  // Refused: invented or ungrounded findings that the engine can disprove, and replies outside the v11 shape.
  for (const [label,change,top] of [
    ['blank line cited',{c_destination:{file:'fees.js',line:6,place:'at'}}],
    ['line outside the file',{b_divergence:{file:'fees.js',line:9,end_line:9}}],
    ['unknown file',{a_entry:{file:'other.js',line:1}}],
    ['unknown criterion',{criterion:'Something the request never said.'}],
    ['a passing check quoted as failing',{witness:'node test/fees.js'}],
    ['observed copies a source line',{observed:'return balance + Math.min(charge, limit);'}],
    ['a literal edit of code that does not exist',{required_change:'Replace `total + fee` with `Math.min(total + fee, limit)`.'}],
    ['the v10 repair field',{required_change:undefined,proposed_fix:'Cap the running total.'}],
    ['required change at its cap',{required_change:'x'.repeat(1200)}],
    ['empty required change',{required_change:' '}],
    ['mismatched bundle',{},{reviewBinding:'another'}],
    ['extra reply key',{},{note:'extra'}]]) {
    const raw=reply(change,top);
    for (const f of raw.findings) for (const k of Object.keys(f)) if (f[k]===undefined) delete f[k];
    assert.equal(normalizedSourceReview(raw,packet),null,label);
  }
  assert.equal(normalizedSourceReview({decision:'fail',findings:[],reviewBinding:'fixture'},packet),null,'a fail needs its finding');
  assert.equal(normalizedSourceReview({decision:'pass',findings:[finding],reviewBinding:'fixture'},packet),null,'a pass carries no finding');
  // A correct control passes with no findings; a pass on a project whose checks failed is refused.
  assert.equal(normalizedSourceReview({decision:'pass',findings:[],reviewBinding:'fixture'},packet)?.verdict,'pass');
  const red={...packet,reviewBundle:{...packet.reviewBundle,execution:{...packet.reviewBundle.execution,status:'failed'}}};
  assert.equal(normalizedSourceReview({decision:'pass',findings:[],reviewBinding:'fixture'},red),null);
  // Old receipts keep their recorded rules: the same finding in the v10 shape is read only under v10.
  const {required_change,...rest}=finding;
  const legacy={decision:'fail',findings:[{...rest,proposed_fix:'Replace line 3 with:\n```js\n  return Math.min(balance + charge, limit);\n```'}],reviewBinding:'fixture'};
  assert.equal(normalizedSourceReview(legacy,packet,'spiralmesh.source-review.v10')?.verdict,'fail');
  assert.equal(normalizedSourceReview(legacy,packet),null);
  assert.equal(normalizedSourceReview(reply(),packet,'spiralmesh.source-review.v10'),null);
});
