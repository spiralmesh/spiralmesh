import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash,randomUUID } from 'node:crypto';
import childProcess,{ spawn } from 'node:child_process';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { AttemptFiles } from '../src/attempt-files.js';
import * as nativeClaude from '../src/native-claude.js';
import { classifyClaudeFailure,launchInteractive,superviseClaude } from '../src/native-claude.js';
import { claudeCredentialNames,claudeProcessEnv,findPinnedInstallation } from '../src/native-claude-setup.js';
import { claudeModel,claudeSignIn } from '../src/native-claude-contract.js';
import { claudePrompt,sanitizeClaudeEvent,toolKey,transcriptAudit } from '../src/claude-native-event.js';
import { nativeExchange,openClaudeChannel } from '../src/claude-attempt-channel.js';

test('client updates preserve access to the exact signed-release bytes in the official version directory',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sm-claude-install-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const active=path.join(root,'.local','bin','claude.exe');
  const fixed=path.join(root,'.local','share','claude','versions','2.1.332');
  const wanted='controlled fixture release bytes';
  const hash=createHash('sha256').update(wanted).digest('hex');
  for(const file of [active,fixed])fs.mkdirSync(path.dirname(file),{recursive:true});
  const lookup=()=>findPinnedInstallation(root,'2.1.332',hash);
  fs.writeFileSync(fixed,wanted);
  assert.equal(await lookup(),fixed);
  fs.writeFileSync(active,wanted);
  assert.equal(await lookup(),active);
  fs.writeFileSync(active,'new release');
  assert.equal(await lookup(),fixed);
  const supervised=await fixture(t,{executable:lookup});
  assert.equal(supervised.launchedExe,fixed);
  fs.writeFileSync(fixed,'corrupt');
  fs.writeFileSync(path.join(path.dirname(fixed),'2.1.333'),wanted);
  await assert.rejects(lookup(),/NATIVE_CLIENT_MISMATCH/);
  assert.equal(fs.readFileSync(active,'utf8'),'new release');
});

test('native status and supervisor environment admits only named OS settings and the documented sign-in variables, and never lets the client update itself',()=>{
  // Every documented credential and provider variable passes by its exact name, as Claude Code's built-in sign-ins need it.
  const signIn=Object.fromEntries(claudeCredentialNames.map((name,i)=>[name,'synthetic-'+i]));
  const env=claudeProcessEnv({USERPROFILE:'home',SystemRoot:'system',OLLAMA_API_KEY:'synthetic',...signIn,
    UNRELATED_SECRET:'synthetic',NODE_OPTIONS:'synthetic',HTTPS_PROXY:'synthetic',HTTP_PROXY:'synthetic',NO_PROXY:'synthetic',
    NODE_EXTRA_CA_CERTS:'synthetic',ANTHROPIC_MODEL:'synthetic',ANTHROPIC_DEFAULT_SONNET_MODEL:'synthetic',ANTHROPIC_SMALL_FAST_MODEL:'synthetic',
    CLAUDE_CODE_SUBAGENT_MODEL:'synthetic',ANTHROPIC_BASE_URL:'synthetic',ANTHROPIC_CUSTOM_HEADERS:'synthetic',AWS_ENDPOINT_URL:'synthetic',
    CLAUDE_CODE_SKIP_BEDROCK_AUTH:'1',ANTHROPIC_PROFILE_EXTRA:'synthetic',DISABLE_AUTOUPDATER:'0'});
  // A client SPIRALMESH starts never updates the installed Claude Code (the 2026-12-03 qualification job: the session it started wrote
  // 2.1.335, and 2.1.332 was later no longer installed). A setting in the app's own environment cannot turn that back on.
  // Model selection, proxies, certificates, NODE_OPTIONS, routing settings and unrelated secrets stay out.
  assert.deepEqual(env,{SystemRoot:'system',USERPROFILE:'home',...signIn,DISABLE_AUTOUPDATER:'1'});
  assert.equal(claudeCredentialNames.length,new Set(claudeCredentialNames).size);
  assert.ok(claudeCredentialNames.every(name=>/^[A-Z0-9_]+$/.test(name)),'exact names, no pattern');
  // An empty value is no setting.
  assert.deepEqual(claudeProcessEnv({ANTHROPIC_API_KEY:'',AWS_PROFILE:'p'}),{AWS_PROFILE:'p',DISABLE_AUTOUPDATER:'1'});
});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sm-claude-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
}
// What Claude Code 2.1.332 must see in its session settings env and in its launch environment: the advisor tool, the
// refusal, availability and model-access fallbacks and compaction off ('1' is true for its boolean parser), and MCP
// startup blocking ('0' is false for its tri-state parser), and automatic updates off.
const sessionEnv={CLAUDE_CODE_DISABLE_ADVISOR_TOOL:'1',CLAUDE_CODE_NO_MODEL_FALLBACK:'1',CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK:'1',
  CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK:'1',DISABLE_AUTO_COMPACT:'1',DISABLE_COMPACT:'1',MCP_CONNECTION_NONBLOCKING:'0',
  DISABLE_AUTOUPDATER:'1'};
const hookScript=fileURLToPath(new URL('../bin/claude-hook.mjs',import.meta.url));
// Every hook event the session must register: SessionStart pins the requested model, and both model-switch events end
// the attempt.
const hookEvents=['SessionStart','UserPromptSubmit','PreToolUse','Stop','StopFailure','SessionEnd','PreModelSwitch','PostModelSwitch'];
// What Claude Code 2.1.332 must receive from a PreToolUse once the attempt is decided: a deny with continue:false, which
// ends the turn without another model request (exit 2 would show the refusal to the model and continue the turn).
const closedAnswer={continue:false,stopReason:'The SPIRALMESH attempt is closed.',
  hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'The SPIRALMESH attempt is closed.'}};
const fullWindow=()=>({event:'SubscriptionWindow',fullUntil:Math.ceil(Date.now()/1000)+300});
// The promise's value if it settles within ms, otherwise null: a wait that outlives its bound fails an assertion
// instead of a test timeout.
const within=(promise,ms)=>Promise.race([promise,wait(ms).then(()=>null)]);

// A Claude plan sign-in as the launch-time check reports it (src/native-claude-setup.js inspectClaude).
const planSignIn=claudeSignIn('claude_login','firstParty','max');
// The supervisor with a mock launch. CLAUDE_CONFIG_DIR points at a temp folder while it starts, so the hook binding's
// projects folder, and every transcript a test writes, live there. Unless start is false, the session starts with the
// approved model, the adapter lists its tools and the fixed prompt is submitted. The launch-time check reports signIn,
// and the Start approved approvedSignIn with the person's choice; launched is what the mock launch received.
async function fixture(t,{controlled=false,settled=true,delayInventory=false,start=true,executable=async()=>'mock.exe',repair=null,endWaitMs,
    settleWaitMs,stopGraceMs,maxRuntimeMs=30000,openChannel,signIn=planSignIn,approvedSignIn=signIn,choice='plan',apiKey,acknowledged,
    launchEnv={},helpers={},selectedModel=claudeModel}={}) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'sm-claude-test-')),files={'source.js':'original','README':'owner','test.js':'protected bytes','spiralmesh-project.json':'{"commands":[["node","test.js"]]}'};
  const attempt=new AttemptFiles(base),ids={jobId:'j',attemptId:'a'};
  const {directory}=attempt.prepare({...ids,files,writablePaths:['source.js']});
  const input=fs.mkdtempSync(path.join(base,'input-'));
  let sessionId,hookFile,toolFile,exit,resolveDone,launchedExe,launched,settings,consent=true,launches=0,stops=0;
  const claims=[],checks=[];
  const done=new Promise(resolve=>{resolveDone=resolve;});
  const configDir=process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR=path.join(base,'cfg');
  let controller;
  try {
    controller=superviseClaude({directory:input,saveDirectory:directory,project:{request:'Update source.js',files},editableFiles:['source.js'],
      baselineRun:{results:[{id:'node-test-1',status:'failed',actual:1,detail:'synthetic sensitive diagnostic'}]},
      assertAuthority(){if(!consent)throw Error('STOP');},onSaved(){assert.equal(attempt.observeSaved({...ids,writesSettled:true,commandsSettled:true}).status,'observed');},
      async onInterrupt(result){resolveDone({...result,captured:await attempt.fenceAndCapture({...ids,reconcile:result.reconcile})});},
      maxRuntimeMs,controlledInterruption:controlled,...(repair?{repair}:{}),...(endWaitMs?{endWaitMs}:{}),...(settleWaitMs?{settleWaitMs}:{}),...(stopGraceMs!==undefined?{stopGraceMs}:{}),
      claimLaunch:signed=>{launches++;claims.push(signed);},approvedSignIn,signInChoice:choice,...(apiKey?{apiKey}:{}),
      ...(acknowledged!==undefined?{billingAcknowledged:acknowledged}:{}),
      verify:async options=>{checks.push(options);return {result:{available:true,signedIn:true,signIn},env:launchEnv,helpers};},
      executable,...(openChannel?{openChannel}:{}),
      launch(options){
        launchedExe=options.exe;launched=options;
        const value=key=>options.args[options.args.indexOf(key)+1];
        assert.equal(value('--model'),claudeModel);assert.equal(value('--tools'),'');
        assert.ok(options.args.includes('--restricted') && options.args.includes('--strict-mcp-config'));
        assert.equal(options.args.includes('-p'),false);assert.equal(options.args.at(-1),claudePrompt);
        assert.equal(options.args.includes('--bare'),false);
        exit=options.onExit;sessionId=value('--session-id');
        settings=JSON.parse(fs.readFileSync(value('--settings')));
        assert.deepEqual(settings.env,{...sessionEnv,MCP_CONNECT_TIMEOUT_MS:'10000',ENABLE_TOOL_SEARCH:'false'});
        hookFile=settings.hooks.Stop[0].hooks[0].args[1];
        const mcp=JSON.parse(fs.readFileSync(value('--mcp-config')));
        toolFile=mcp.mcpServers.spiralmesh.args.at(-1);
        return {stop:async()=>{stops++;return {writerStopped:settled,writesSettled:settled,commandsSettled:settled};}};
      }});
    await controller.started;
  } finally {
    if(configDir===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=configDir;
  }
  assert.equal(launches,1);
  const projects=JSON.parse(fs.readFileSync(hookFile,'utf8')).projects;
  assert.equal(projects,path.join(base,'cfg','projects'));
  // Every PreToolUse a test sends; an MCP call carries the id of the latest one with the same arguments, as Claude Code
  // 2.1.332 sends it in _meta claudecode/toolUseId, unless the test names another id (or null for none).
  const reported=[];
  const hook=e=>{
    if(e?.event==='PreToolUse')reported.push({id:e.toolId,key:e.key});
    return nativeExchange(hookFile,'hook',{sessionId,...e});
  };
  const call=(name,args={},id=reported.findLast(r=>r.key===toolKey(name,args))?.id)=>
    nativeExchange(toolFile,'tool',{name,args,...(id?{toolUseId:id}:{})});
  // A transcript audit as the hook reports it once the rows of the listed calls are written.
  const approved=[];
  const audit=(last='end_turn',listed=approved)=>({complete:true,rows:listed.length+(['tool_use',null].includes(last)?0:1),
    unapproved:0,last,calls:listed.map(({id,key})=>[id,key])});
  // As in Claude Code 2.1.332, PreToolUse sees the rows of earlier calls but never its own.
  const approve=(name,args={},transcript=audit(approved.length?'tool_use':null,[...approved]))=>{
    const id='toolu_'+randomUUID(),key=toolKey(name,args);
    approved.push({id,key});
    return hook({event:'PreToolUse',toolId:id,name,key,transcript});
  };
  const started=start?hook({event:'SessionStart',startup:true,selectedModel}):null;
  started?.catch(()=>{});
  const list=()=>nativeExchange(toolFile,'tool',{inventory:'tools/list'});
  if(start && !delayInventory){
    await list();await started;
    await hook({event:'UserPromptSubmit',approvedPrompt:true});
  }
  // The attempt's published snapshot: what the engine, a later attempt and the local backup can adopt.
  const consistent=()=>JSON.parse(fs.readFileSync(path.join(path.dirname(directory),'consistent.json'),'utf8')).files;
  t.after(async()=>{try{await controller.stop();}finally{fs.rmSync(base,{recursive:true,force:true});}});
  // finished: whether the supervisor has decided the attempt; stop: the owner's Stop.
  return {hook,call,approve,audit,approved,consistent,toolFile,hookFile,projects,sessionId,directory,input,base,done,list,started,launchedExe,
    settings,exit:drained=>exit(drained),stops:()=>stops,revoke:()=>{consent=false;},finished:()=>controller.finished,stop:()=>controller.stop(),
    claims,checks,launched};
}

test('a Claude Code repair reads its repair facts and the repair instruction; a build reads neither',async t=>{
  const repair={version:1,hash:'h',failingChecks:[{id:'node-test-1',status:'failed',detail:'exit 1',output:'AssertionError'}],findings:[]};
  const f=await fixture(t,{repair});
  await f.approve('spiralmesh_read_task');
  const task=await f.call('spiralmesh_read_task');
  assert.deepEqual(task.repair,repair);
  assert.match(task.instruction,/repairs the version in source/);
  const plain=await fixture(t);
  await plain.approve('spiralmesh_read_task');
  const build=await plain.call('spiralmesh_read_task');
  assert.equal(build.repair,undefined);
  assert.doesNotMatch(build.instruction,/repair/);
  // The interruption test is never a repair.
  assert.throws(()=>superviseClaude({repair,controlledInterruption:true,assertAuthority(){},approvedSignIn:planSignIn}),/NATIVE_SCOPE/);
});

test('startup waits until the MCP adapter has listed its tools, so the first request carries them',async t=>{
  const f=await fixture(t,{delayInventory:true});
  // Claude Code 2.1.332 submits the fixed prompt when SessionStart returns; an earlier return sent turn 1 without tools.
  assert.equal(await Promise.race([f.started.then(()=>true),wait(300).then(()=>false)]),false);
  const listing=Date.now();
  await f.list();assert.deepEqual(await f.started,{});
  assert.ok(Date.now()-listing>=200,'the client gets time to apply the listed tools');
  assert.deepEqual(await f.hook({event:'UserPromptSubmit',approvedPrompt:true}),{});
  // A turn that answers without any call is served by the approved model but accepts nothing.
  assert.deepEqual(await f.hook({event:'Stop',stopReason:'end_turn',transcript:f.audit('end_turn',[])}),{});
  const result=await f.done;
  assert.equal(result.kind,'uncertain');
  assert.equal(result.evidence.model,claudeModel);
  assert.deepEqual(result.evidence.savedPaths,[]);
});

test('without a tool listing, startup ends uncertain within its bound, inside the 8 s hook timeout, even if the wall clock steps',{timeout:15000},async t=>{
  const f=await fixture(t,{delayInventory:true});
  const begun=performance.now();
  // Let the supervisor begin the wait, then step the wall clock an hour forward: the bound runs on a monotonic
  // clock, so the step neither ends nor extends the wait.
  await wait(300);
  const realNow=Date.now;
  t.after(()=>{Date.now=realNow;});
  Date.now=()=>realNow()+3600_000;
  await assert.rejects(f.started);
  Date.now=realNow;
  const elapsed=performance.now()-begun;
  assert.ok(elapsed>=4800 && elapsed<5400,'SessionStart answered after '+Math.round(elapsed)+' ms');
  const ended=await f.done;
  assert.equal(ended.kind,'uncertain');assert.equal(ended.evidence.decidedBy,'startup');
});

test('a wall-clock step during the startup hold changes nothing: the hold uses a monotonic clock',{timeout:10000},async t=>{
  const f=await fixture(t,{delayInventory:true});
  const realNow=Date.now;
  t.after(()=>{Date.now=realNow;});
  await f.list();
  Date.now=()=>realNow()-3600_000;
  const begun=performance.now();
  assert.deepEqual(await f.started,{});
  Date.now=realNow;
  assert.ok(performance.now()-begun<1000);
});

for(const controlled of [false,true])test('private Claude byte capture before '+(controlled?'induced interruption':'normal completion'),async t=>{
  const f=await fixture(t,{controlled});
  await assert.rejects(f.call('spiralmesh_read_task'));
  await f.approve('spiralmesh_read_task');
  const task=await f.call('spiralmesh_read_task');
  assert.deepEqual(task.source,{'source.js':'original'});
  assert.deepEqual(task.protectedChecks,{'test.js':'protected bytes'});
  assert.deepEqual(task.baseline,[{command:['node','test.js'],status:'failed',exitCode:1}]);
  const unchanged={path:'source.js',content:'original'};
  await f.approve('spiralmesh_save_file',unchanged);
  await f.call('spiralmesh_save_file',unchanged);
  const edit={path:'source.js',content:'useful synthetic edit ☀\r\n'};
  await f.approve('spiralmesh_save_file',edit);
  const editId=f.approved.at(-1).id;
  // A recorded hook cannot approve changed tool arguments.
  await assert.rejects(f.call('spiralmesh_save_file',{...edit,path:'README'},editId));
  await f.call('spiralmesh_save_file',edit,editId);
  await assert.rejects(f.call('spiralmesh_save_file',edit,editId));
  // Saved but not yet bound to a transcript row: no snapshot holds these bytes yet.
  assert.equal(f.consistent()['source.js'],'original');
  if(controlled) {
    // The next hook's audit binds the save's row; the writer is then stopped, and its next call is denied with the
    // turn ended.
    assert.deepEqual(await f.approve('spiralmesh_read_task',{},f.audit('tool_use')),closedAnswer);
  } else assert.deepEqual(await f.hook({event:'Stop',stopReason:'end_turn',transcript:f.audit()}),{});
  const {kind,source,evidence,captured}=await f.done;
  assert.equal(kind,controlled?'worker_lost':'completed');assert.equal(source,controlled?'controlled_worker_interruption':'claude_code_interactive');
  assert.equal(captured.status,'captured');assert.equal(captured.files['source.js'],edit.content);assert.equal(captured.files.README,'owner');
  assert.equal(f.consistent()['source.js'],edit.content);
  assert.deepEqual(evidence.savedPaths,['source.js']);assert.equal(evidence.model,claudeModel);
  assert.equal(evidence.explicitCheckpoints+evidence.explicitFinals,0);assert.equal(evidence.providerRetries,null);
  await assert.rejects(f.call('spiralmesh_save_file',edit,editId));
});

test('uncertain tree termination retains the previously observed bytes and pauses',async t=>{
  const f=await fixture(t,{controlled:true,settled:false});
  await f.approve('spiralmesh_read_task');await f.call('spiralmesh_read_task');
  const args={path:'source.js',content:'confirmed edit'};
  await f.approve('spiralmesh_save_file',args);
  await f.call('spiralmesh_save_file',args);
  assert.deepEqual(await f.hook({event:'Stop',stopReason:'end_turn',transcript:f.audit()}),{});
  const result=await f.done;
  assert.equal(result.kind,'worker_lost');
  assert.equal(result.captured.status,'ambiguous');assert.equal(result.captured.files['source.js'],'confirmed edit');
});

test('a call approved before the controlled save cannot run after it',async t=>{
  const f=await fixture(t,{controlled:true});
  await f.approve('spiralmesh_read_task');await f.call('spiralmesh_read_task');
  const first={path:'source.js',content:'first part\n'},second={path:'source.js',content:'second part\n'};
  // Two calls of one response: both hooks run before either call's row is written.
  const earlier=f.audit('tool_use',[...f.approved]);
  await f.approve('spiralmesh_save_file',first,earlier);
  await f.approve('spiralmesh_save_file',second,earlier);
  await f.call('spiralmesh_save_file',first);
  await assert.rejects(f.call('spiralmesh_save_file',second));
  assert.deepEqual(await f.hook({event:'Stop',stopReason:'end_turn',transcript:f.audit()}),{});
  const {kind,captured}=await f.done;
  assert.equal(kind,'worker_lost');assert.equal(captured.files['source.js'],first.content);
});

test('Stop revokes a verified but unspent save permission',async t=>{
  const f=await fixture(t);
  await f.approve('spiralmesh_read_task');await f.call('spiralmesh_read_task');
  const args={path:'source.js',content:'late'};
  await f.approve('spiralmesh_save_file',args);f.revoke();
  await assert.rejects(f.call('spiralmesh_save_file',args));assert.equal((await f.done).kind,'cancelled');
  assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),'original');
});

test('selected model alone never establishes execution or confirms exhaustion',async t=>{
  const f=await fixture(t);
  await f.hook(fullWindow());
  await f.hook({event:'StopFailure',error:'rate_limit'}).catch(()=>{});
  const result=await f.done;assert.equal(result.kind,'uncertain');assert.equal(result.evidence.model,null);
});

test('subscription exhaustion requires rate-limit failure and a current full native window',()=>{
  assert.equal(classifyClaudeFailure('rate_limit',100,90000),'quota_exhausted');
  assert.equal(classifyClaudeFailure('rate_limit',90,90000),'rate_limited');
  assert.equal(classifyClaudeFailure('rate_limit',0,90000),'rate_limited');
  assert.equal(classifyClaudeFailure('authentication_failed',100,90000),'auth_failed');
  assert.equal(classifyClaudeFailure('invalid_request',100,90000),'uncertain');
});

for(const [label,event,kind] of [
  ['throttling',{event:'StopFailure',error:'rate_limit'},'rate_limited'],
  ['full subscription window',{event:'StopFailure',error:'rate_limit'},'quota_exhausted'],
  ['failed authentication',{event:'StopFailure',error:'authentication_failed'},'auth_failed'],
  ['native refusal',{event:'Stop',stopReason:'refusal'},'safety_refusal'],
  ['second or changed prompt',{event:'UserPromptSubmit',approvedPrompt:false},'cancelled'],
  ['owner closes session',{event:'SessionEnd'},'cancelled']
])test('bound Claude lifecycle distinguishes '+label,async t=>{
  const f=await fixture(t);
  await f.approve('spiralmesh_read_task');await f.call('spiralmesh_read_task');
  if(label==='full subscription window')await f.hook(fullWindow());
  const ended={Stop:{transcript:f.audit(event.stopReason)},StopFailure:{transcript:f.audit('api_error')}}[event.event];
  await f.hook({...event,...ended}).catch(()=>{});
  const result=await f.done;
  assert.equal(result.kind,kind);assert.equal(result.source,'claude_code_interactive');
  assert.deepEqual(result.evidence.savedPaths,[]);
});

// Every kind that reports a classification needs a verified transcript once a call was reported.
for(const [label,event] of [
  ['throttling',{event:'StopFailure',error:'rate_limit'}],
  ['a full subscription window',{event:'StopFailure',error:'rate_limit'}],
  ['failed authentication',{event:'StopFailure',error:'authentication_failed'}],
  ['a native refusal',{event:'Stop',stopReason:'refusal'}]
])test('with an executed save that no audit binds, '+label+' ends uncertain, names no model and keeps the bound bytes',async t=>{
  const f=await fixture(t);
  await f.approve('spiralmesh_read_task');await f.call('spiralmesh_read_task');
  const edit={path:'source.js',content:'unbound edit\n'};
  await f.approve('spiralmesh_save_file',edit);await f.call('spiralmesh_save_file',edit);
  if(label==='a full subscription window')await f.hook(fullWindow());
  // The ending event's audit binds the read but not the save, whose response row was never written.
  const last=event.event==='Stop'?event.stopReason:'api_error';
  assert.deepEqual(await f.hook({...event,transcript:f.audit(last,[f.approved[0]])}),{});
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.deepEqual(evidence.savedPaths,[]);
  assert.equal(captured.status,'ambiguous');assert.equal(captured.files['source.js'],'original');
  assert.equal(f.consistent()['source.js'],'original');
});

test('an owner stop keeps its kind, but with an unbound save it names no model and keeps the last bound bytes',async t=>{
  const f=await fixture(t);
  await f.approve('spiralmesh_read_task');await f.call('spiralmesh_read_task');
  const edit={path:'source.js',content:'unbound edit\n'};
  // This hook's audit binds the read to the approved model.
  await f.approve('spiralmesh_save_file',edit);await f.call('spiralmesh_save_file',edit);
  f.revoke();
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'cancelled');assert.equal(evidence.model,null);assert.deepEqual(evidence.savedPaths,[]);
  // The tree stopped cleanly, yet the capture is the last bound snapshot; the unbound bytes stay in the working copy only.
  assert.equal(captured.status,'ambiguous');assert.equal(captured.files['source.js'],'original');
  assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),edit.content);
});

test('an approved MCP invocation cannot overwrite a protected file',async t=>{
  const f=await fixture(t);
  await f.approve('spiralmesh_read_task');await f.call('spiralmesh_read_task');
  const edit={path:'test.js',content:'owner checks replaced'};
  await f.approve('spiralmesh_save_file',edit);
  await assert.rejects(f.call('spiralmesh_save_file',edit));
  assert.equal(fs.readFileSync(path.join(f.directory,'test.js'),'utf8'),'protected bytes');
});

test('a PreToolUse whose call id is not a Claude Code tool_use id is refused, and no call runs under it',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.hook({event:'PreToolUse',toolId:'call_1',name:'spiralmesh_read_task',key:toolKey('spiralmesh_read_task',{}),
    transcript:f.audit(null,[])}));
  await assert.rejects(f.call('spiralmesh_read_task',{},'call_1'));
});

test('an MCP call runs once, only under the tool_use id its PreToolUse hook approved with the same arguments',async t=>{
  const f=await fixture(t);
  await f.approve('spiralmesh_read_task');
  const id=f.approved.at(-1).id;
  // Without Claude Code's claudecode/toolUseId the call fails closed.
  await assert.rejects(f.call('spiralmesh_read_task',{},null));
  await assert.rejects(f.call('spiralmesh_read_task',{},'toolu_'+randomUUID()));
  await assert.rejects(f.call('spiralmesh_save_file',{path:'source.js',content:'x'},id));
  assert.equal((await f.call('spiralmesh_read_task',{},id)).request,'Update source.js');
  await assert.rejects(f.call('spiralmesh_read_task',{},id));
});

// A session transcript in the shape Claude Code 2.1.332 writes: one assistant row per content block, each with
// the response's id, served model and stop reason. Rows are appended in the order the client writes them.
function session(t,{sessionId=randomUUID(),directory,projects}={}) {
  const root=temp(t);
  projects??=path.join(root,'projects');
  const folder=path.join(projects,'synthetic');
  fs.mkdirSync(folder,{recursive:true});
  if(!directory){directory=path.join(root,'input');fs.mkdirSync(directory);}
  const file=path.join(folder,sessionId+'.jsonl');
  const base={sessionId,cwd:directory,isSidechain:false};
  let responses=0;
  const append=(...rows)=>fs.appendFileSync(file,rows.map(row=>JSON.stringify(row)+'\n').join(''));
  const response=(blocks,stop='tool_use',{model=claudeModel,usage={},...row}={})=>{
    const id='msg_synthetic_'+(++responses);
    return blocks.map(block=>({...base,type:'assistant',requestedModel:claudeModel,madeBy:'model',...row,
      message:{id,type:'message',role:'assistant',model,content:[block],stop_reason:stop,usage}}));
  };
  const use=(id,name,input)=>({type:'tool_use',id,name:'mcp__spiralmesh__'+name,input});
  const result=id=>({...base,type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:id,content:'private tool result'}]}});
  const prompt=()=>append({...base,type:'user',message:{role:'user',content:'private owner prompt'}});
  const apiError=()=>append({...base,type:'assistant',isApiErrorMessage:true,
    message:{role:'assistant',model:'<synthetic>',stop_reason:'stop_sequence',content:[{type:'text',text:'API Error'}]}});
  // Rows of the owner's own conversation the audit skips; each is 1 MB.
  const pad=megabytes=>append(...Array.from({length:megabytes},()=>({...base,type:'user',message:{role:'user',content:'p'.repeat(1024*1024)}})));
  const raw=(event,extra={})=>({session_id:sessionId,cwd:directory,transcript_path:file,hook_event_name:event,...extra});
  return {root,file,sessionId,directory,base,binding:{sessionId,directory,projects},append,response,use,result,prompt,apiError,pad,raw};
}

test('the transcript audit carries no text and binds only calls the approved model made in this session',t=>{
  const s=session(t);
  s.prompt();
  s.append(...s.response([{type:'thinking',thinking:'private reasoning'},{type:'redacted_thinking',data:'private sealed'},
    s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'),{...s.base,type:'system',subtype:'informational',content:'private note'});
  const audit=transcriptAudit(s.file,s.binding);
  assert.deepEqual(audit,{complete:true,rows:3,unapproved:0,last:'tool_use',calls:[['toolu_a',toolKey('spiralmesh_read_task',{})]]});
  assert.doesNotMatch(JSON.stringify(audit),/private/);
  // Only this session's file under the bound projects folder is read.
  const outside=path.join(s.root,s.sessionId+'.jsonl');fs.copyFileSync(s.file,outside);
  assert.throws(()=>transcriptAudit(outside,s.binding),/NATIVE_EVENT_REJECTED/);
  assert.throws(()=>transcriptAudit(s.file,{...s.binding,sessionId:randomUUID()}),/NATIVE_EVENT_REJECTED/);
  // A synthetic API error row is no model row, and one that does not name a refused reply wraps nothing. A row still
  // being appended leaves the audit incomplete.
  s.apiError();
  assert.deepEqual(transcriptAudit(s.file,s.binding),{...audit,last:'api_error'});
  fs.appendFileSync(s.file,'{"type":"assistant"');
  assert.equal(transcriptAudit(s.file,s.binding).complete,false);
});

for(const [label,rows] of [
  ['another served model',s=>s.response([{type:'text',text:'x'}],'end_turn',{model:'unapproved-model'})],
  ['a sticky server fallback',s=>s.response([{type:'text',text:'x'}],'end_turn',{usage:{iterations:[{type:'fallback_message',model:'unapproved-model'}]}})],
  ['an advisor step',s=>s.response([{type:'text',text:'x'}],'end_turn',{usage:{iterations:[{type:'advisor_message'}]}})],
  ['an advisor call',s=>s.response([{type:'server_tool_use',id:'srvtoolu_a',name:'advisor',input:{}},
    {type:'advisor_tool_result',tool_use_id:'srvtoolu_a',content:{}}],'end_turn')],
  ['a side chain',s=>[{...s.base,isSidechain:true,type:'user',message:{role:'user',content:'x'}}]],
  ['another session',s=>s.response([{type:'text',text:'x'}],'end_turn',{sessionId:randomUUID()})],
  ['another directory',s=>s.response([{type:'text',text:'x'}],'end_turn',{cwd:s.root})],
  ['a call without arguments',s=>s.response([{type:'tool_use',id:'toolu_b',name:'mcp__spiralmesh__spiralmesh_read_task'}])],
  ['a content block outside the allow list',s=>s.response([{type:'image',source:{type:'base64',media_type:'image/png',data:'AA=='}}],'end_turn')],
  ['a call to a tool outside the three',s=>s.response([{type:'tool_use',id:'toolu_c',name:'Bash',input:{command:'x'}}])],
  ['a call to another SPIRALMESH name',s=>s.response([s.use('toolu_d','spiralmesh_run',{})])],
  ['a compaction summary',s=>[{...s.base,type:'user',isCompactSummary:true,message:{role:'user',content:'x'}}]],
  ['a compaction boundary',s=>[{...s.base,type:'system',subtype:'compact_boundary',content:'Conversation compacted'}]],
  ['a summary row',s=>[{type:'summary',summary:'x',leafUuid:randomUUID()}]],
  ['a model fallback notice',s=>[{...s.base,type:'system',subtype:'model_refusal_fallback',content:'x'}]],
  ['a usage step from another model',s=>s.response([{type:'text',text:'x'}],'end_turn',{usage:{iterations:[{type:'message',model:'unapproved-model'}]}})],
  ['a sub-agent row',s=>s.response([{type:'text',text:'x'}],'end_turn',{agentId:'a1b2c3'})]
])test('the transcript audit counts '+label+' as unapproved',t=>{
  const s=session(t);
  s.prompt();s.append(...rows(s));
  const audit=transcriptAudit(s.file,s.binding);
  assert.equal(audit.unapproved>0,true);assert.equal(audit.rows,0);assert.deepEqual(audit.calls,[]);
});

// Claude Code 2.1.332 holds the final reply's rows while the turn is loading and ends the turn only after the Stop hooks
// return (diag-native-1 replays C1 and CodexGuardA2500: no row of the final reply within 3.1 s of the Stop hook
// starting). Neither hook waits for a row the client writes only after it returns.
for(const megabytes of [0,6])test('2.1.332 write order: PreToolUse and Stop each read once, without the row the client writes after the hook'+
    (megabytes?', with a 6 MB transcript':''),async t=>{
  const s=session(t);
  s.prompt();s.pad(megabytes);
  const begun=performance.now();
  const pre=await sanitizeClaudeEvent(s.raw('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_a'}),s.binding);
  assert.ok(performance.now()-begun<300,'PreToolUse never waits for a row the client writes after the hook');
  assert.deepEqual(pre,{event:'PreToolUse',sessionId:s.sessionId,toolId:'toolu_a',name:'spiralmesh_read_task',
    key:toolKey('spiralmesh_read_task',{}),transcriptPath:s.file,transcript:{complete:true,rows:0,unapproved:0,last:null,calls:[]}});
  s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'));
  // The rows of earlier replies are on disk; the final reply's row is not, and is not written while the hook runs.
  const stopping=performance.now();
  const stop=await sanitizeClaudeEvent(s.raw('Stop'),s.binding);
  assert.ok(performance.now()-stopping<300,'Stop waited '+Math.round(performance.now()-stopping)+' ms for a row the client writes after it');
  assert.deepEqual(stop,{event:'Stop',sessionId:s.sessionId,stopReason:'tool_use',background:false,transcriptPath:s.file,
    transcript:{complete:true,rows:1,unapproved:0,last:'tool_use',calls:[['toolu_a',toolKey('spiralmesh_read_task',{})]]}});
});

// The supervisor's audit after Stop: the real bin/claude-hook.mjs in settle mode, as the supervisor spawns it.
function settleAudit(t,s,budget) {
  const binding=path.join(temp(t),'hook-binding.json');
  fs.writeFileSync(binding,JSON.stringify(s.binding));
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[hookScript,binding,'settle',s.file,String(budget)],{stdio:['ignore','pipe','ignore'],windowsHide:true});
    let out='';
    child.stdout.on('data',chunk=>{out+=chunk;});
    child.once('error',reject);
    child.once('close',code=>resolve({code,out}));
  });
}

test('the audit after Stop reads until the final reply\'s row lands: a row written 2.5 s after it starts is seen',{timeout:15000},async t=>{
  const s=session(t);
  s.prompt();s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'));
  const begun=performance.now();
  const reading=settleAudit(t,s,5000);
  setTimeout(()=>s.append(...s.response([{type:'text',text:'late answer'}],'end_turn')),2500);
  const {code,out}=await reading;
  const elapsed=performance.now()-begun;
  assert.equal(code,0);
  assert.deepEqual(JSON.parse(out),{complete:true,rows:2,unapproved:0,last:'end_turn',calls:[['toolu_a',toolKey('spiralmesh_read_task',{})]]});
  assert.ok(elapsed>=2500 && elapsed<4000,'the audit after Stop answered after '+Math.round(elapsed)+' ms');
});

for(const megabytes of [0,6])test('the audit after Stop ends at its budget when the final reply\'s row never lands'+(megabytes?', with a 6 MB transcript':''),{timeout:15000},async t=>{
  const s=session(t);
  s.prompt();s.pad(megabytes);s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'));
  const begun=performance.now();
  const {code,out}=await settleAudit(t,s,1000);
  const elapsed=performance.now()-begun;
  assert.equal(code,0);
  assert.deepEqual(JSON.parse(out),{complete:true,rows:1,unapproved:0,last:'tool_use',calls:[['toolu_a',toolKey('spiralmesh_read_task',{})]]});
  assert.ok(elapsed>=1000 && elapsed<3000,'the audit after Stop answered after '+Math.round(elapsed)+' ms');
});

test('the audit after Stop refuses a budget outside 0 to 10000 ms and prints nothing',async t=>{
  const s=session(t);
  s.prompt();s.append(...s.response([{type:'text',text:'x'}],'end_turn'));
  for(const budget of ['10001','-1','1.5','x',''])assert.deepEqual(await settleAudit(t,s,budget),{code:2,out:''},budget);
  assert.equal(JSON.parse((await settleAudit(t,s,'0')).out).last,'end_turn');
});

// Change the result of the next call of one fs function, as a read that races the client would see it.
function raceOnce(name,change) {
  const real=fs[name];
  let used=false;
  fs[name]=(...args)=>{const value=real(...args);if(used)return value;used=true;return change(value);};
  syncBuiltinESMExports();
  return ()=>{fs[name]=real;syncBuiltinESMExports();};
}
// Change the result of every call of one fs function until the returned function restores it.
function raceEvery(name,change) {
  const real=fs[name];
  fs[name]=(...args)=>change(real(...args));
  syncBuiltinESMExports();
  return ()=>{fs[name]=real;syncBuiltinESMExports();};
}

// PreToolUse reads again within its short budget, so one race costs it nothing; a race on every read within the budget
// gives an incomplete audit (which binds nothing), never a hook failure. Stop reads again within its own budget.
for(const [label,name,change] of [
  ['the file grows between lstat and fstat','fstatSync',stat=>{stat.size+=1n;return stat;}],
  ['the file is replaced between lstat and fstat','fstatSync',stat=>{stat.ino+=1n;return stat;}],
  ['a read comes up short','readSync',()=>0]
])test('when '+label+', PreToolUse and Stop read again; a race on every PreToolUse read gives an incomplete audit, not a failure',async t=>{
  const s=session(t);
  s.prompt();s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'));
  const pre=()=>sanitizeClaudeEvent(s.raw('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_b'}),s.binding);
  let restore=raceOnce(name,change),answer,stop;
  try{answer=await pre();}finally{restore();}
  assert.deepEqual(answer.transcript,{complete:true,rows:1,unapproved:0,last:'tool_use',calls:[['toolu_a',toolKey('spiralmesh_read_task',{})]]});
  restore=raceEvery(name,change);
  const begun=performance.now();
  try{answer=await pre();}finally{restore();}
  const elapsed=performance.now()-begun;
  assert.deepEqual(answer.transcript,{complete:false,rows:0,unapproved:0,last:null,calls:[]});
  assert.ok(elapsed>=350 && elapsed<1000,'the PreToolUse budget took '+Math.round(elapsed)+' ms');
  s.append(...s.response([{type:'text',text:'private answer'}],'end_turn'));
  restore=raceOnce(name,change);
  try{stop=await sanitizeClaudeEvent(s.raw('Stop'),s.binding);}finally{restore();}
  assert.equal(stop.stopReason,'end_turn');assert.equal(stop.transcript.complete,true);assert.equal(stop.transcript.rows,2);
});

// Each transient error is retried within the budget; any other read error ends the wait at once, without an audit.
for(const [code,transient] of [['EBUSY',true],['EPERM',true],['EACCES',true],['EINVAL',false]])
  test('a Stop read that meets '+code+(transient?' is retried within the budget':' ends the wait at once without an audit'),async t=>{
    const s=session(t);
    s.prompt();
    s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'),...s.response([{type:'text',text:'x'}],'end_turn'));
    const real=fs.openSync;
    let thrown=0;
    fs.openSync=(...args)=>{if(thrown<2){thrown++;throw Object.assign(Error(code),{code});}return real(...args);};
    syncBuiltinESMExports();
    const begun=performance.now();
    let stop;
    try{stop=await sanitizeClaudeEvent(s.raw('Stop'),s.binding);}finally{fs.openSync=real;syncBuiltinESMExports();}
    const elapsed=performance.now()-begun;
    if(transient) {
      assert.equal(thrown,2);assert.equal(stop.stopReason,'end_turn');assert.equal(stop.transcript.complete,true);
    } else {
      assert.equal(thrown,1);assert.equal(stop.transcript,undefined);assert.equal(stop.stopReason,null);
      assert.ok(elapsed<1000,'a permanent read error took '+Math.round(elapsed)+' ms');
    }
  });

// The real supervisor, driven by events the real hook sanitizer derives from a transcript written in 2.1.332
// order: a response's rows are written only after its tool ran.
async function writeOrder(t,options) {
  const f=await fixture(t,options);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const send=async(event,extra)=>f.hook(await sanitizeClaudeEvent(s.raw(event,extra),s.binding));
  const pre=(id,name,input)=>send('PreToolUse',{tool_name:'mcp__spiralmesh__'+name,tool_input:input,tool_use_id:id});
  const edit={path:'source.js',content:'bound edit\n'};
  s.prompt();
  await pre('toolu_read','spiralmesh_read_task',{});
  await f.call('spiralmesh_read_task',{},'toolu_read');
  s.append(...s.response([{type:'thinking',thinking:'private reasoning'},s.use('toolu_read','spiralmesh_read_task',{})]),s.result('toolu_read'));
  await pre('toolu_save','spiralmesh_save_file',edit);
  assert.deepEqual(await f.call('spiralmesh_save_file',edit,'toolu_save'),{status:'saved'});
  // The save ran, but no audit has bound it yet: its bytes are in the working copy and in no published snapshot.
  assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),edit.content);
  assert.equal(f.consistent()['source.js'],'original');
  const answer=()=>s.append(...s.response([{type:'text',text:'private answer'}],'end_turn'));
  return {f,s,send,pre,edit,answer,saving:(rows=s.response([s.use('toolu_save','spiralmesh_save_file',edit)]))=>s.append(...rows,s.result('toolu_save'))};
}

// A stand-in for the order of work in one Claude Code 2.1.332 turn, without timers: at the end of each tool_use block
// the client runs that call's PreToolUse hook and then its MCP call; the response's rows are written only after it is
// complete and its tool results are recorded. finish() has the final reply's row on disk before Stop, which the client
// allows; the order measured with 2.1.332, where that row is written only after Stop is answered, is stopFirst() below.
function client(f,s) {
  const send=async(event,extra)=>f.hook(await sanitizeClaudeEvent(s.raw(event,extra),s.binding));
  return {send,
    async respond(calls,options={}) {
      const answers=[];
      for(const [id,name,input] of calls) {
        assert.equal(fs.existsSync(s.file) && fs.readFileSync(s.file,'utf8').includes(id),false,'no row holds '+id+' before its PreToolUse');
        await send('PreToolUse',{tool_name:'mcp__spiralmesh__'+name,tool_input:input,tool_use_id:id});
        answers.push(await f.call(name,input,id));
      }
      s.append(...s.response(calls.map(([id,name,input])=>s.use(id,name,input)),'tool_use',options),...calls.map(([id])=>s.result(id)));
      return answers;
    },
    async finish() {
      s.append(...s.response([{type:'text',text:'private answer'}],'end_turn'));
      return send('Stop');
    }};
}

test('2.1.332 write order without timers: each PreToolUse precedes its own row, two saves in one response are bound in turn, Stop follows the flush',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  const first={path:'source.js',content:'first\n'},second={path:'source.js',content:'second\n'};
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  // Both saves of one response run before either row exists. The first runs unbound; the second is held back.
  assert.deepEqual((await c.respond([['toolu_s1','spiralmesh_save_file',first],['toolu_s2','spiralmesh_save_file',second]])).map(a=>a.status),['saved','retry']);
  assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),first.content);
  assert.equal(f.consistent()['source.js'],'original');
  // The model sends the second save again. Its PreToolUse audit binds the first, which is published only now.
  assert.deepEqual(await c.respond([['toolu_s3','spiralmesh_save_file',second]]),[{status:'saved'}]);
  assert.equal(f.consistent()['source.js'],first.content);
  assert.deepEqual(await c.finish(),{});
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'completed');assert.equal(evidence.model,claudeModel);assert.deepEqual(evidence.savedPaths,['source.js']);
  assert.equal(captured.status,'captured');assert.equal(captured.files['source.js'],second.content);
  assert.equal(f.consistent()['source.js'],second.content);
});

// The order Claude Code 2.1.332 was measured to follow (diag-native-1 replays C1 and CodexGuardA2500), without timers:
// when the Stop hook runs, the rows of earlier replies are on disk (the read's, then the save's), and the final reply's
// row is written only once the Stop exchange is answered and the turn has ended. final() writes that row.
async function stopFirst(t,options) {
  const f=await fixture(t,options);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  const edit={path:'source.js',content:'bound edit\n'};
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  assert.deepEqual(await c.respond([['toolu_save','spiralmesh_save_file',edit]]),[{status:'saved'}]);
  return {f,s,c,edit,final:(stop='end_turn',row={})=>s.append(...s.response([{type:'text',text:'private answer'}],stop,row))};
}
// Record the transcript audits the supervisor reads in a child process (audit at exit, settle after Stop) during the test:
// the mode, the budget argument, the process timeout and the child.
function childAudits(t) {
  const real=childProcess.spawn,seen=[];
  childProcess.spawn=(file,args,options,...rest)=>{
    const child=real(file,args,options,...rest);
    if(args?.[0]===hookScript && ['audit','settle'].includes(args[2]))seen.push({mode:args[2],budget:args[4]??null,timeout:options?.timeout,child});
    return child;
  };
  syncBuiltinESMExports();
  t.after(()=>{childProcess.spawn=real;syncBuiltinESMExports();});
  return seen;
}

test('2.1.332 Stop write order: the final reply\'s row lands only after the Stop exchange is answered, and the valid attempt completes',async t=>{
  const {f,s,edit,final}=await stopFirst(t);
  // The real Stop hook, as Claude Code runs it once the rows of earlier replies are flushed. Its answer lets the turn end.
  assert.deepEqual(await hookEntry(f.hookFile,s.raw('Stop',{stop_hook_active:false,last_assistant_message:'private answer'})),{code:0,out:'{}'});
  // Nothing is decided or accepted before the final reply is known, and the client is not stopped.
  assert.equal(f.finished(),false,'decided before the final reply was known');
  assert.equal(f.stops(),0,'the process tree was stopped before the decision');
  final();
  const {kind,source,evidence,captured}=await f.done;
  assert.equal(kind,'completed');assert.equal(source,'claude_code_interactive');
  assert.equal(evidence.model,claudeModel);assert.deepEqual(evidence.savedPaths,['source.js']);
  assert.equal(captured.status,'captured');assert.equal(captured.files['source.js'],edit.content);
  assert.equal(f.consistent()['source.js'],edit.content);
  assert.ok(f.stops()>=1,'the process tree is stopped once the attempt is decided');
});

// The audit after Stop keeps reading: a final reply's row that lands well after its first read is still seen. (Only the
// kill power of this test depends on timing: its first read comes long before 1.5 s, and the bound is 5 s.)
test('the decision waits for a final reply\'s row written 1.5 s after Stop is answered, and the attempt completes',{timeout:15000},async t=>{
  const {f,c,edit,final}=await stopFirst(t);
  assert.deepEqual(await c.send('Stop'),{});
  const answered=performance.now();
  await wait(1500);
  assert.equal(f.finished(),false,'decided before the final reply was known');
  final();
  const {kind,captured}=await f.done;
  const elapsed=performance.now()-answered;
  assert.equal(kind,'completed');assert.equal(captured.files['source.js'],edit.content);
  assert.ok(elapsed>=1500 && elapsed<5000,'decided '+Math.round(elapsed)+' ms after Stop');
});

test('a final reply\'s row already on disk at Stop is decided at once, with no wait and no audit after Stop',async t=>{
  const audits=childAudits(t);
  const {f,c,edit,final}=await stopFirst(t);
  final();
  assert.deepEqual(await c.send('Stop'),{});
  assert.equal(f.finished(),true,'the decision waited although the final reply was on disk');
  const {kind,captured}=await f.done;
  assert.equal(kind,'completed');assert.equal(captured.files['source.js'],edit.content);
  assert.deepEqual(audits,[]);
});

// Codex's beta.5 replay (D1 to D12): with the final reply's row already on disk at Stop, the attempt is decided inside the
// Stop exchange. The process tree is stopped only after that answer has been sent and the grace has passed, so the client
// records the hook's exit and ends the turn first. A decision made outside any exchange (the audit after Stop) has no grace.
test('a decision inside the Stop exchange stops the process tree only after the answer is sent and the grace has passed',{timeout:15000},async t=>{
  const {f,s,final}=await stopFirst(t,{stopGraceMs:1500});
  final();
  const begun=performance.now();
  assert.deepEqual(await hookEntry(f.hookFile,s.raw('Stop',{stop_hook_active:false,last_assistant_message:'private answer'})),{code:0,out:'{}'});
  assert.equal(f.finished(),true,'not decided inside the Stop exchange');
  assert.equal(f.stops(),0,'the process tree was stopped before the client had the answer and the grace');
  const {kind}=await f.done;
  assert.equal(kind,'completed');assert.ok(f.stops()>=1);
  assert.ok(performance.now()-begun>=1500,'stopped '+Math.round(performance.now()-begun)+' ms after the Stop exchange began');
});

test('a decision made by the audit after Stop, outside any exchange, stops the process tree without the grace',{timeout:15000},async t=>{
  const {f,c,final}=await stopFirst(t,{stopGraceMs:6000});
  assert.deepEqual(await c.send('Stop'),{});
  final();
  const begun=performance.now();
  const result=await within(f.done,4000);
  assert.ok(result,'the tree stop waited for the grace outside any exchange');
  assert.equal(result.kind,'completed');assert.ok(f.stops()>=1);
  assert.ok(performance.now()-begun<4000);
});

test('a final reply\'s row from another model, written after Stop: uncertain, no model named, the last bound snapshot kept',async t=>{
  const {f,c,edit,final}=await stopFirst(t);
  assert.deepEqual(await c.send('Stop'),{});
  assert.equal(f.finished(),false);
  final('end_turn',{model:'unapproved-model'});
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(evidence.modelProvider,null);
  // The Stop audit bound the save, so its bytes are the last bound snapshot; the capture stays ambiguous.
  assert.deepEqual(evidence.savedPaths,['source.js']);
  assert.equal(captured.status,'ambiguous');assert.equal(captured.files['source.js'],edit.content);
});

test('a final reply\'s row that is never written ends the attempt uncertain at the 5 s bound after Stop, naming no model',{timeout:20000},async t=>{
  const audits=childAudits(t);
  const {f,c,edit}=await stopFirst(t);
  const begun=performance.now();
  assert.deepEqual(await c.send('Stop'),{});
  const result=await within(f.done,9000);
  const elapsed=performance.now()-begun;
  assert.ok(result,'no decision within 9 s of Stop');
  assert.ok(elapsed>=5000 && elapsed<8000,'decided '+Math.round(elapsed)+' ms after Stop');
  // One audit after Stop, read for at most 5 s, in a process stopped only well after that (the exit audit's 6 s on top).
  assert.deepEqual(audits.map(a=>[a.mode,a.budget,a.timeout]),[['settle','5000',11000]]);
  const {kind,evidence,captured}=result;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(evidence.modelProvider,null);
  assert.equal(captured.status,'ambiguous');assert.equal(captured.files['source.js'],edit.content);
});

for(const [label,cancel] of [['an owner Stop',f=>{void f.stop();}],['withdrawn authority',f=>{f.revoke();}],['the lease deadline',null]])
  test(label+' while the decision waits after Stop cancels the attempt and ends the audit after Stop',{timeout:20000},async t=>{
    const audits=childAudits(t);
    const {f,c,edit}=await stopFirst(t,{settleWaitMs:10000,...(cancel?{}:{maxRuntimeMs:4000})});
    assert.deepEqual(await c.send('Stop'),{});
    assert.equal(f.finished(),false,'decided before the wait');
    cancel?.(f);
    const result=await within(f.done,cancel?2000:6000);
    assert.ok(result,'the wait after Stop outlived the cancellation');
    assert.equal(result.kind,'cancelled');assert.equal(result.captured.files['source.js'],edit.content);
    const {child}=audits.find(a=>a.mode==='settle');
    for(let i=0;i<100 && child.exitCode===null && child.signalCode===null;i++)await wait(20);
    assert.ok(child.exitCode!==null || child.signalCode!==null,'the audit after Stop still runs');
  });

for(const bound of [true,false])
  test('a refusal as the final reply, written after Stop, '+(bound?'is reported once the same audit binds every executed call':
      'with an executed save that no audit binds ends uncertain and names no model'),async t=>{
    const f=await fixture(t);
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const c=client(f,s);
    const edit={path:'source.js',content:'saved before the refusal\n'};
    s.prompt();
    await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
    if(bound)await c.respond([['toolu_save','spiralmesh_save_file',edit]]);
    else {
      // The save ran, then a stream retry discarded its response: its rows are never written.
      await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:edit,tool_use_id:'toolu_save'});
      assert.deepEqual(await f.call('spiralmesh_save_file',edit,'toolu_save'),{status:'saved'});
    }
    assert.deepEqual(await c.send('Stop'),{});
    assert.equal(f.finished(),false);
    s.append(...s.response([{type:'text',text:'private refusal'}],'refusal'));
    const {kind,evidence,captured}=await f.done;
    assert.equal(kind,bound?'safety_refusal':'uncertain');assert.equal(evidence.model,bound?claudeModel:null);
    assert.equal(captured.files['source.js'],bound?edit.content:'original');
  });

test('a refusal before any call, written after Stop, is reported: the Stop hook\'s transcript path lets the audit after Stop read it',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  assert.deepEqual(await c.send('Stop'),{});
  assert.equal(f.finished(),false);
  s.append(...s.response([{type:'text',text:'private refusal'}],'refusal'));
  const {kind,evidence}=await f.done;
  assert.equal(kind,'safety_refusal');assert.equal(evidence.model,claudeModel);
});

test('while the decision waits after Stop, no approved call runs, and a PreToolUse is denied, ends the turn and ends the attempt uncertain',async t=>{
  const {f,s,c,edit}=await stopFirst(t);
  // Approved before Stop, never run: a stream retry discarded it before its MCP request.
  await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_unrun'});
  assert.deepEqual(await c.send('Stop'),{});
  await assert.rejects(f.call('spiralmesh_read_task',{},'toolu_unrun'));
  const late={path:'source.js',content:'after Stop\n'};
  const entry=await hookEntry(f.hookFile,s.raw('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:late,tool_use_id:'toolu_late'}));
  assert.equal(entry.code,0);assert.deepEqual(JSON.parse(entry.out),closedAnswer);
  // Decided by this PreToolUse, not later by the 5 s bound of the audit after Stop (no final row is written here).
  assert.equal(f.finished(),true,'a PreToolUse after Stop did not end the attempt');
  await assert.rejects(f.call('spiralmesh_save_file',late,'toolu_late'));
  const {kind,captured,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(captured.status,'ambiguous');assert.equal(captured.files['source.js'],edit.content);assert.equal(evidence.decidedBy,'pretooluse');
  assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),edit.content);
});

test('while the decision waits after Stop, a prompt is blocked and cancels the attempt',async t=>{
  const {f,s,c}=await stopFirst(t);
  assert.deepEqual(await c.send('Stop'),{});
  assert.deepEqual(await hookEntry(f.hookFile,s.raw('UserPromptSubmit',{prompt:claudePrompt})),{code:2,out:''});
  assert.equal((await f.done).kind,'cancelled');
});

test('a second Stop while the decision waits ends the attempt uncertain at once',async t=>{
  const {f,c}=await stopFirst(t);
  assert.deepEqual(await c.send('Stop'),{});
  assert.equal(f.finished(),false);
  assert.deepEqual(await c.send('Stop'),{});
  assert.equal(f.finished(),true,'a second Stop waited again');
  const ended=await f.done;
  assert.equal(ended.kind,'uncertain');assert.equal(ended.evidence.decidedBy,'stop');
});

// Background work reported with Stop accepts nothing, whether the final reply's row is on disk at Stop or comes after.
for(const late of [false,true])test('background work reported with Stop ends a bound attempt uncertain ('+(late?'final reply\'s row written after Stop':'final reply\'s row on disk at Stop')+')',async t=>{
  const {f,c,final}=await stopFirst(t);
  if(!late)final();
  assert.deepEqual(await c.send('Stop',{background_tasks:[{id:'synthetic'}]}),{});
  assert.equal(f.finished(),!late);
  if(late)final();
  const {kind,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,claudeModel);
});

test('a client that exits while the decision waits after Stop leaves it to the audit after Stop: no row, uncertain, no model',{timeout:15000},async t=>{
  const {f,c}=await stopFirst(t,{settleWaitMs:1000});
  assert.deepEqual(await c.send('Stop'),{});
  f.exit(true);
  const {kind,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);
});

// The decline and the controlled interruption keep their own rule: the decision a bound call reports is made at Stop.
for(const ending of ['decline','controlled'])test('a '+(ending==='decline'?'decline':'controlled save')+' is decided at Stop without waiting for the final reply\'s row',async t=>{
  const audits=childAudits(t);
  const f=await fixture(t,{controlled:ending==='controlled'});
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  if(ending==='decline')await c.respond([['toolu_decline','spiralmesh_decline',{}]]);
  else await c.respond([['toolu_save','spiralmesh_save_file',{path:'source.js',content:'first part\n'}]]);
  assert.deepEqual(await c.send('Stop'),{});
  assert.equal(f.finished(),true);
  const {kind,evidence}=await f.done;
  assert.equal(kind,ending==='decline'?'safety_refusal':'worker_lost');assert.equal(evidence.model,claudeModel);assert.equal(evidence.decidedBy,'stop');
  assert.deepEqual(audits,[]);
});

// When the short Stop read meets a locked transcript, a decline or a controlled save is not decided from that read:
// one complete audit after Stop binds the call first (diag-native-1/review-stop-settle probes P1 and P2).
for(const ending of ['decline','controlled'])test('a '+(ending==='decline'?'decline':'controlled save')+' whose transcript is locked for 1.5 s at Stop is decided once the audit after Stop binds it',
    {skip:process.platform!=='win32',timeout:20000},async t=>{
  const audits=childAudits(t);
  const f=await fixture(t,{controlled:ending==='controlled'});
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  const edit={path:'source.js',content:'first part\n'};
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  if(ending==='decline')await c.respond([['toolu_decline','spiralmesh_decline',{}]]);
  else await c.respond([['toolu_save','spiralmesh_save_file',edit]]);
  const release=lock(s.file,1500);
  t.after(release);
  assert.deepEqual(await c.send('Stop'),{});
  assert.equal(f.finished(),false,'decided from a Stop read that bound nothing');
  const result=await within(f.done,8000);
  assert.ok(result,'no decision within 8 s of Stop');
  const {kind,source,evidence,captured}=result;
  assert.equal(kind,ending==='decline'?'safety_refusal':'worker_lost');assert.equal(evidence.model,claudeModel);assert.equal(evidence.decidedBy,'settle');
  if(ending==='controlled'){
    assert.equal(source,'controlled_worker_interruption');
    assert.equal(captured.status,'captured');assert.equal(captured.files['source.js'],edit.content);
  }
  assert.deepEqual(audits.map(a=>a.mode),['audit']);
});

test('a StopFailure while the decision waits after Stop ends the attempt uncertain at once, with no classification',async t=>{
  const {f,s,c}=await stopFirst(t);
  assert.deepEqual(await c.send('Stop'),{});
  assert.equal(f.finished(),false);
  s.apiError();
  assert.deepEqual(await c.send('StopFailure',{error:'rate_limit'}),{});
  assert.equal(f.finished(),true,'a StopFailure after Stop was left to the audit after Stop');
  const ended=await f.done;
  assert.equal(ended.kind,'uncertain');assert.equal(ended.evidence.decidedBy,'stop_failure');
});

// The decision after Stop follows a child process, between two of the monitor's authority checks, so it checks
// authority itself. The monitor is held still here, so only that check can see the withdrawal.
test('authority withdrawn after the last monitor check, before the audit after Stop returns, cancels the attempt',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {f,c,final}=await stopFirst(t);
  assert.deepEqual(await c.send('Stop'),{});
  f.revoke();
  final();
  const result=await within(f.done,8000);
  assert.ok(result,'no decision within 8 s of Stop');
  assert.equal(result.kind,'cancelled');assert.equal(result.evidence.decidedBy,'authority');
});

// StopFailure is not preceded by a flush: its read waits, within its budget, for the API error's row, and the save's
// row written with it binds the save.
test('a StopFailure waits for its API error row: a save whose row lands with it is bound and the failure is classified',{timeout:15000},async t=>{
  const {f,s,send,edit,saving}=await writeOrder(t);
  const failure=send('StopFailure',{error:'rate_limit'});
  await wait(300);
  saving();s.apiError();
  assert.deepEqual(await failure,{});
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'rate_limited');assert.equal(evidence.model,claudeModel);assert.deepEqual(evidence.savedPaths,['source.js']);
  assert.equal(captured.files['source.js'],edit.content);
});

test('a Claude Code 2.1.332 attempt completes once Stop binds every call to the approved model',async t=>{
  const {f,s,send,edit,saving}=await writeOrder(t);
  saving();
  setTimeout(()=>s.append(...s.response([{type:'text',text:'private answer'}],'end_turn')),200);
  // The Stop hook that decides the attempt receives the supervisor's answer.
  assert.deepEqual(await send('Stop'),{});
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'completed');assert.equal(evidence.model,claudeModel);assert.deepEqual(evidence.savedPaths,['source.js']);
  assert.equal(captured.status,'captured');assert.equal(captured.files['source.js'],edit.content);
});

for(const [label,rows] of [
  ['another model served the saving response',(s,edit)=>s.response([s.use('toolu_save','spiralmesh_save_file',edit)],'tool_use',{model:'unapproved-model'})],
  ['a server fallback served the saving response',(s,edit)=>s.response([s.use('toolu_save','spiralmesh_save_file',edit)],'tool_use',
    {usage:{iterations:[{type:'fallback_message',model:'unapproved-model'}]}})],
  ['the advisor was consulted in the saving response',(s,edit)=>s.response([{type:'server_tool_use',id:'srvtoolu_a',name:'advisor',input:{}},
    s.use('toolu_save','spiralmesh_save_file',edit)])],
  ['the saving response was discarded',()=>[]],
  ['the saving response holds other arguments',(s,edit)=>s.response([s.use('toolu_save','spiralmesh_save_file',{...edit,content:'other\n'})])]
])test('no result is accepted when '+label,async t=>{
  const {f,s,send,edit,answer,saving}=await writeOrder(t);
  saving(rows(s,edit));
  answer();
  assert.deepEqual(await send('Stop'),{});
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.deepEqual(evidence.savedPaths,[]);assert.equal(evidence.decidedBy,'stop');
  // The saved bytes stay in the private working copy; the capture and every published snapshot hold the last bound bytes.
  assert.equal(captured.status,'ambiguous');assert.equal(captured.files['source.js'],'original');
  assert.equal(f.consistent()['source.js'],'original');
});

// Codex's beta.5 replay (WrongFinal and FallbackFinal, 0 ms tail): the saving reply's row, which the approved model served,
// is on disk before a final reply that another model or a fallback served, and the Stop audit holds both. The attempt ends
// uncertain and names no model; the save that its own row binds is kept as the last bound snapshot.
for(const [label,final] of [['another model',{model:'unapproved-model'}],
    ['a server fallback',{usage:{iterations:[{type:'fallback_message',model:'unapproved-model'}]}}]])
  test('a save bound by its own row is kept when '+label+' served a final reply already on disk at Stop: uncertain, no model named',async t=>{
    const {f,s,send,edit,saving}=await writeOrder(t);
    saving();
    s.append(...s.response([{type:'text',text:'private answer'}],'end_turn',final));
    assert.deepEqual(await send('Stop'),{});
    const {kind,evidence,captured}=await f.done;
    assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(evidence.modelProvider,null);
    assert.deepEqual(evidence.savedPaths,['source.js']);
    assert.equal(captured.status,'ambiguous');assert.equal(captured.files['source.js'],edit.content);
    assert.equal(f.consistent()['source.js'],edit.content);
  });

// Only rows before the first unapproved row bind: a saving row that comes after one, or after a row that did not parse,
// binds nothing, and the original bytes stay the last bound snapshot.
for(const [label,before] of [['a row from another source',s=>s.append({...s.base,type:'system',subtype:'model_fallback',content:'x'})],
    ['a row that did not parse',s=>fs.appendFileSync(s.file,'{"type":"assistant"\n')]])
  test('a saving row after '+label+' binds nothing when a later row is unapproved',async t=>{
    const {f,s,send,saving}=await writeOrder(t);
    before(s);
    saving();
    s.append(...s.response([{type:'text',text:'private answer'}],'end_turn',{model:'unapproved-model'}));
    assert.deepEqual(await send('Stop'),{});
    const {kind,evidence,captured}=await f.done;
    assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.deepEqual(evidence.savedPaths,[]);
    assert.equal(captured.files['source.js'],'original');assert.equal(f.consistent()['source.js'],'original');
  });

test('the transcript audit records the rows before the first unapproved row as its prefix, with none of their text',t=>{
  const s=session(t);
  s.prompt();
  s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'));
  s.append(...s.response([{type:'text',text:'private'}],'end_turn',{model:'unapproved-model'}));
  s.append(...s.response([s.use('toolu_b','spiralmesh_read_task',{})]),s.result('toolu_b'));
  s.append({...s.base,type:'system',subtype:'compact_boundary',content:'private'});
  const audit=transcriptAudit(s.file,s.binding);
  assert.equal(audit.unapproved,2);
  assert.deepEqual(audit.calls.map(([id])=>id),['toolu_a','toolu_b']);
  assert.deepEqual(audit.prefix,{complete:true,rows:1,unapproved:0,last:'tool_use',calls:[['toolu_a',toolKey('spiralmesh_read_task',{})]]});
  assert.doesNotMatch(JSON.stringify(audit),/private/);
});

// Codex's beta.5 replay with no stream delay: the client wrote the saving reply's rows before its tool ran, so the save's
// own PreToolUse audit already shows it. The save is bound and published as it runs. It then survives an owner Stop
// before any later audit, and a second save from another model, which is refused before it runs (N6c).
for(const after of ['an owner Stop','another model asking for a second save'])
  test('a save whose own row is in its PreToolUse audit is published as it runs and kept after '+after,async t=>{
    const f=await fixture(t);
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const send=async(event,extra)=>f.hook(await sanitizeClaudeEvent(s.raw(event,extra),s.binding));
    const pre=(id,name,input)=>send('PreToolUse',{tool_name:'mcp__spiralmesh__'+name,tool_input:input,tool_use_id:id});
    const edit={path:'source.js',content:'bound as it ran\n'},second={path:'source.js',content:'second edit\n'};
    s.prompt();
    await pre('toolu_read','spiralmesh_read_task',{});
    await f.call('spiralmesh_read_task',{},'toolu_read');
    s.append(...s.response([s.use('toolu_read','spiralmesh_read_task',{})]),s.result('toolu_read'));
    s.append(...s.response([s.use('toolu_save','spiralmesh_save_file',edit)]));
    await pre('toolu_save','spiralmesh_save_file',edit);
    assert.deepEqual(await f.call('spiralmesh_save_file',edit,'toolu_save'),{status:'saved'});
    assert.equal(f.consistent()['source.js'],edit.content,'the save was not published as it ran');
    if(after==='an owner Stop')void f.stop();
    else {
      s.append(s.result('toolu_save'),...s.response([s.use('toolu_second','spiralmesh_save_file',second)],'tool_use',{model:'unapproved-model'}));
      assert.deepEqual(await pre('toolu_second','spiralmesh_save_file',second),closedAnswer);
      await assert.rejects(f.call('spiralmesh_save_file',second,'toolu_second'));
    }
    const {kind,evidence,captured}=await f.done;
    assert.equal(kind,after==='an owner Stop'?'cancelled':'uncertain');
    if(after!=='an owner Stop')assert.equal(evidence.model,null);
    assert.deepEqual(evidence.savedPaths,['source.js']);
    assert.equal(captured.files['source.js'],edit.content);assert.equal(f.consistent()['source.js'],edit.content);
    assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),edit.content);
  });

test('a working copy that changed after an unbound save is never published',async t=>{
  const {f,s,send,answer,saving}=await writeOrder(t);
  fs.writeFileSync(path.join(f.directory,'source.js'),'changed outside the call\n');
  saving();answer();
  await send('Stop');
  const {kind,captured,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.decidedBy,'stop');
  assert.equal(captured.files['source.js'],'original');assert.equal(f.consistent()['source.js'],'original');
});

test('an approved call that never ran and never reached the transcript does not block acceptance',async t=>{
  const {f,send,pre,answer,saving}=await writeOrder(t);
  // A stream retry discarded this call before its MCP request: approved, never run, no row.
  await pre('toolu_discarded','spiralmesh_read_task',{});
  saving();answer();
  assert.deepEqual(await send('Stop'),{});
  assert.equal((await f.done).kind,'completed');
});

test('an executed call whose response row never reaches the transcript blocks acceptance',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  // The read ran, then a stream retry discarded its response: its rows were never written.
  await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_read'});
  await f.call('spiralmesh_read_task',{},'toolu_read');
  await c.respond([['toolu_save','spiralmesh_save_file',{path:'source.js',content:'bound edit\n'}]]);
  assert.deepEqual(await c.finish(),{});
  const {kind,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);
});

test('a SPIRALMESH call in the transcript that no PreToolUse hook reported blocks acceptance',async t=>{
  const {f,s,send,answer,saving}=await writeOrder(t);
  saving();
  s.append(...s.response([s.use('toolu_unreported','spiralmesh_read_task',{})]),s.result('toolu_unreported'));
  answer();
  await send('Stop');
  assert.equal((await f.done).kind,'uncertain');
});

test('a transcript row from another model refuses the next call before it runs',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const pre=async(id,name,input)=>f.hook(await sanitizeClaudeEvent(s.raw('PreToolUse',{tool_name:'mcp__spiralmesh__'+name,tool_input:input,tool_use_id:id}),s.binding));
  s.prompt();
  await pre('toolu_read','spiralmesh_read_task',{});
  await f.call('spiralmesh_read_task');
  s.append(...s.response([s.use('toolu_read','spiralmesh_read_task',{})],'tool_use',{model:'unapproved-model'}),s.result('toolu_read'));
  const edit={path:'source.js',content:'never saved\n'};
  assert.deepEqual(await pre('toolu_save','spiralmesh_save_file',edit),closedAnswer);
  await assert.rejects(f.call('spiralmesh_save_file',edit));
  const {kind,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);
  assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),'original');
});

test('a transcript row with other arguments than its hook approved refuses the next call before it runs',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_read'});
  await f.call('spiralmesh_read_task',{},'toolu_read');
  // The row that holds this call carries arguments its hook never approved.
  s.append(...s.response([s.use('toolu_read','spiralmesh_read_task',{scope:'all'})]),s.result('toolu_read'));
  const edit={path:'source.js',content:'never saved\n'};
  assert.deepEqual(await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:edit,tool_use_id:'toolu_save'}),closedAnswer);
  await assert.rejects(f.call('spiralmesh_save_file',edit,'toolu_save'));
  const {kind,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);
  assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),'original');
});

test('a call id that appears in two rows with different arguments is never bound',async t=>{
  const {f,s,send,edit,answer,saving}=await writeOrder(t);
  // An earlier row reuses the save's id with other arguments; a later row holds the approved ones.
  saving([...s.response([s.use('toolu_save','spiralmesh_save_file',{...edit,content:'other\n'})]),
    ...s.response([s.use('toolu_save','spiralmesh_save_file',edit)])]);
  answer();
  await send('Stop');
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(captured.files['source.js'],'original');
});

test('a PreToolUse read that races appends for its whole budget hides an unapproved row: the call runs, Stop ends uncertain, none of its bytes are kept',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  // Another model's row is already in the file, but every read this hook makes races an append and sees nothing.
  s.append(...s.response([{type:'text',text:'x'}],'tool_use',{model:'unapproved-model'}));
  const edit={path:'source.js',content:'saved after the hidden row\n'};
  const restore=raceEvery('fstatSync',stat=>{stat.size+=1n;return stat;});
  let answer;
  try{answer=await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:edit,tool_use_id:'toolu_save'});}finally{restore();}
  assert.equal(answer.hookSpecificOutput.permissionDecision,'allow');
  assert.deepEqual(await f.call('spiralmesh_save_file',edit,'toolu_save'),{status:'saved'});
  s.append(...s.response([s.use('toolu_save','spiralmesh_save_file',edit)]),s.result('toolu_save'));
  assert.deepEqual(await c.finish(),{});
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);
  assert.equal(captured.files['source.js'],'original');assert.equal(f.consistent()['source.js'],'original');
});

test('a PreToolUse before the session file exists is allowed, and its call binds later',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  // Not even the prompt row is on disk yet.
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  await c.respond([['toolu_save','spiralmesh_save_file',{path:'source.js',content:'bound edit\n'}]]);
  assert.deepEqual(await c.finish(),{});
  assert.equal((await f.done).kind,'completed');
});

test('when message_stop is written in the same burst, the PreToolUse hook finds its own row and the attempt completes',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const send=async(event,extra)=>f.hook(await sanitizeClaudeEvent(s.raw(event,extra),s.binding));
  const edit={path:'source.js',content:'bound edit\n'};
  s.prompt();
  for(const [id,name,input] of [['toolu_read','spiralmesh_read_task',{}],['toolu_save','spiralmesh_save_file',edit]]) {
    s.append(...s.response([s.use(id,name,input)]));
    const answer=await send('PreToolUse',{tool_name:'mcp__spiralmesh__'+name,tool_input:input,tool_use_id:id});
    assert.equal(answer.hookSpecificOutput.permissionDecision,'allow');
    await f.call(name,input,id);
    s.append(s.result(id));
  }
  s.append(...s.response([{type:'text',text:'private answer'}],'end_turn'));
  assert.deepEqual(await send('Stop'),{});
  const {kind,captured}=await f.done;
  assert.equal(kind,'completed');assert.equal(captured.files['source.js'],edit.content);
});

test('an event without an audit clears the earlier one: an older binding audit confirms no full window',async t=>{
  const f=await fixture(t);
  await f.approve('spiralmesh_read_task');await f.call('spiralmesh_read_task');
  // This hook's audit binds the read; the call it reports never runs.
  await f.approve('spiralmesh_read_task',{},f.audit('tool_use',[f.approved[0]]));
  await f.hook(fullWindow());
  assert.deepEqual(await f.hook({event:'StopFailure',error:'rate_limit'}),{});
  assert.equal((await f.done).kind,'uncertain');
});

for(const [label,model,kind] of [['the approved model','claude-sonnet-5-5','safety_refusal'],['another model','unapproved-model','uncertain'],['no one',null,'uncertain']])
  test('a decline is reported only once an audit binds it to the approved model: decline row from '+label,async t=>{
    const f=await fixture(t);
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const c=client(f,s);
    s.prompt();
    await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
    // The decline runs before its own row exists: nothing is decided yet, and no further call runs.
    await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_decline',tool_input:{},tool_use_id:'toolu_decline'});
    assert.deepEqual(await f.call('spiralmesh_decline',{},'toolu_decline'),{status:'declined'});
    assert.equal(await Promise.race([f.done.then(()=>true),wait(150).then(()=>false)]),false);
    await assert.rejects(c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_after'}));
    if(model)s.append(...s.response([s.use('toolu_decline','spiralmesh_decline',{})],'tool_use',{model}),s.result('toolu_decline'));
    assert.deepEqual(await c.finish(),{});
    const {kind:actual,evidence}=await f.done;
    assert.equal(actual,kind);assert.equal(evidence.model,kind==='safety_refusal'?claudeModel:null);
  });

test('the controlled interruption is reported once an audit binds the save; no call runs meanwhile',async t=>{
  const {f,pre,edit,saving}=await writeOrder(t,{controlled:true});
  // The save's response row is not written yet: the next call is refused and nothing is decided.
  await assert.rejects(pre('toolu_next','spiralmesh_read_task',{}));
  assert.equal(await Promise.race([f.done.then(()=>true),wait(150).then(()=>false)]),false);
  saving();
  // This hook's audit binds the save and decides the attempt: its call is denied and the turn ends.
  assert.deepEqual(await pre('toolu_after','spiralmesh_read_task',{}),closedAnswer);
  const {kind,source,evidence,captured}=await f.done;
  assert.equal(kind,'worker_lost');assert.equal(source,'controlled_worker_interruption');assert.equal(evidence.model,claudeModel);assert.equal(evidence.decidedBy,'pretooluse');
  assert.equal(captured.status,'captured');assert.equal(captured.files['source.js'],edit.content);
});

for(const written of [true,false])test('a controlled save followed by StopFailure reports the interruption only when its audit binds the save ('+(written?'bound':'unbound')+')',async t=>{
  const {f,s,send,edit,saving}=await writeOrder(t,{controlled:true});
  if(written)saving();
  s.apiError();
  assert.deepEqual(await send('StopFailure',{error:'rate_limit'}),{});
  const {kind,source,captured}=await f.done;
  assert.equal(kind,written?'worker_lost':'uncertain');
  assert.equal(source,written?'controlled_worker_interruption':'claude_code_interactive');
  assert.equal(captured.files['source.js'],written?edit.content:'original');
});

for(const written of [true,false])test('a controlled save with no later hook: the tree is stopped after the wait and the exit-time audit decides ('+(written?'bound':'unbound')+')',{timeout:15000},async t=>{
  const {f,edit,saving}=await writeOrder(t,{controlled:true,endWaitMs:300});
  if(written)saving();
  const result=await within(f.done,5000);
  assert.ok(result,'no decision within 5 s of a 0.3 s wait');
  const {kind,source,captured}=result;
  assert.ok(f.stops()>=1);
  assert.equal(kind,written?'worker_lost':'uncertain');assert.equal(result.evidence.decidedBy,'exit_audit');
  assert.equal(source,written?'controlled_worker_interruption':'claude_code_interactive');
  assert.equal(captured.files['source.js'],written?edit.content:'original');
});

for(const written of [true,false])test('subscription exhaustion after a save '+(written?'with':'without')+' the saving row in its audit',async t=>{
  const {f,s,send,edit,saving}=await writeOrder(t);
  if(written)saving();
  await f.hook(fullWindow());
  s.apiError();
  assert.deepEqual(await send('StopFailure',{error:'rate_limit'}),{});
  const {kind,captured}=await f.done;
  assert.equal(kind,written?'quota_exhausted':'uncertain');
  assert.equal(captured.files['source.js'],written?edit.content:'original');
});

for(const [written,drained,kind] of [[true,true,'worker_lost'],[false,true,'uncertain'],[true,false,'uncertain']])
  test('a client that exits '+(drained?'':'without draining ')+(written?'after':'before')+' the saving row is on disk ends '+kind,async t=>{
    const {f,edit,saving}=await writeOrder(t);
    if(written)saving();
    const begun=performance.now();
    f.exit(drained);
    const {kind:actual,evidence,captured}=await f.done;
    // The tree has drained, so the exit-time audit reads what is on disk without waiting for a final row.
    assert.ok(performance.now()-begun<2500,'decided after '+Math.round(performance.now()-begun)+' ms');
    assert.equal(actual,kind);
    // Only the exit-time audit, read in a child process after the tree drained, can bind the save here.
    assert.equal(evidence.model,kind==='worker_lost'?claudeModel:null);
    assert.deepEqual(evidence.savedPaths,kind==='worker_lost'?['source.js']:[]);
    assert.equal(captured.files['source.js'],kind==='worker_lost'?edit.content:'original');
  });

// Hold a Windows file open with share mode 0 (libuv UV_FS_O_EXLOCK): every other open of it fails with EBUSY. The lock
// is released after ms in any case, so even a wait that ignores its budget ends; the returned function releases it now.
function lock(file,ms) {
  const fd=fs.openSync(file,fs.constants.O_RDONLY|0x10000000);
  let held=true;
  const release=()=>{if(held){held=false;clearTimeout(timer);fs.closeSync(fd);}};
  const timer=setTimeout(release,ms);
  return release;
}
const oversize=s=>s.pad(9);
const hardLink=s=>fs.linkSync(s.file,s.file+'.link');

for(const [label,spoil] of [['over the 8 MB limit',oversize],['hard-linked',hardLink]])
  for(const [situation,reported,full,kind] of [['with no call, throttling stays rate_limited',false,false,'rate_limited'],
      ['with no call, a full window is not confirmed',false,true,'uncertain'],['after a call, nothing is accepted',true,false,'uncertain']])
    test('a StopFailure whose transcript is '+label+' still reaches the supervisor: '+situation,async t=>{
      const f=await fixture(t);
      const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
      const c=client(f,s);
      s.prompt();
      if(reported)await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
      if(full)await f.hook(fullWindow());
      s.apiError();spoil(s);
      assert.deepEqual(await c.send('StopFailure',{error:'rate_limit'}),{});
      const {kind:actual,evidence}=await f.done;
      assert.equal(actual,kind);assert.equal(evidence.model,null);
    });

test('a StopFailure whose transcript stays locked accepts nothing after a call',{skip:process.platform!=='win32',timeout:15000},async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  s.apiError();
  const release=lock(s.file,4000);
  const begun=performance.now();
  try {assert.deepEqual(await c.send('StopFailure',{error:'rate_limit'}),{});} finally {release();}
  assert.ok(performance.now()-begun<3600,'the StopFailure wait outlived its budget');
  const {kind,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);
});

// Without timers: the row is completed, or not, only once the Stop exchange is answered. A Stop whose audit is incomplete
// decides nothing, even when the final reply's row is already among the complete rows.
for(const completes of [true,false])test('a Stop that meets a row still being written '+(completes?'is answered at once, and the attempt completes once the row is complete':
    'is answered at once; a row that stays partly written ends the attempt uncertain within the bound'),{timeout:10000},async t=>{
  const {f,s,send,edit,answer,saving}=await writeOrder(t,{settleWaitMs:1000});
  saving();answer();
  // The client is still appending its next row.
  const row=JSON.stringify({...s.base,type:'system',subtype:'informational',content:'x'})+'\n';
  fs.appendFileSync(s.file,row.slice(0,10));
  assert.deepEqual(await send('Stop'),{});
  assert.equal(f.finished(),false,'decided from an incomplete audit');
  if(completes)fs.appendFileSync(s.file,row.slice(10));
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,completes?'completed':'uncertain');
  assert.equal(evidence.model,completes?claudeModel:null);
  assert.equal(captured.files['source.js'],completes?edit.content:'original');
});

// Run the real bin/claude-hook.mjs as Claude Code 2.1.332 does: the raw hook input on stdin, the binding as argument.
function hookEntry(hookFile,raw) {
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[hookScript,hookFile],{stdio:['pipe','pipe','ignore'],windowsHide:true});
    let out='';
    child.stdout.on('data',chunk=>{out+=chunk;});
    child.once('error',reject);
    child.once('close',code=>resolve({code,out}));
    child.stdin.end(JSON.stringify(raw));
  });
}

for(const decided of ['completed','uncertain'])test('the real Stop hook receives the supervisor\'s answer and exits 0 after an attempt is decided '+decided,async t=>{
  const {f,s,answer,saving}=await writeOrder(t);
  if(decided==='completed')saving();
  answer();
  assert.deepEqual(await hookEntry(f.hookFile,s.raw('Stop',{stop_hook_active:false,last_assistant_message:'private answer'})),{code:0,out:'{}'});
  assert.equal((await f.done).kind,decided);
});

test('a Stop whose transcript stays unreadable goes to the supervisor without an audit: uncertain, tree stopped, hook exit 0',async t=>{
  const {f,s,answer,saving}=await writeOrder(t);
  saving();answer();oversize(s);
  assert.deepEqual(await hookEntry(f.hookFile,s.raw('Stop')),{code:0,out:'{}'});
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'uncertain');assert.ok(f.stops()>=1);assert.equal(evidence.model,null);
  assert.equal(captured.files['source.js'],'original');
});

test('a transient lock on the transcript during Stop is read through, and the attempt completes',{skip:process.platform!=='win32',timeout:15000},async t=>{
  const {f,s,edit,answer,saving}=await writeOrder(t);
  saving();answer();
  lock(s.file,500);
  assert.deepEqual(await hookEntry(f.hookFile,s.raw('Stop')),{code:0,out:'{}'});
  const {kind,captured}=await f.done;
  assert.equal(kind,'completed');assert.equal(captured.files['source.js'],edit.content);
});

// A lock held past the Stop read sends Stop without an audit, at once. The decision waits for the audit after Stop: a
// lock released within its bound lets it complete; one held past its bound accepts nothing and names no model.
for(const held of [false,true])test('a lock held past the Stop read sends Stop without an audit at once, and '+
    (held?'a lock held past the bound of the audit after Stop ends the attempt uncertain':'the audit after Stop completes the attempt once the lock is gone'),
    {skip:process.platform!=='win32',timeout:15000},async t=>{
  const {f,s,send,edit,answer,saving}=await writeOrder(t,{settleWaitMs:held?1000:5000});
  saving();answer();
  const release=lock(s.file,held?4000:1500);
  const begun=performance.now();
  let result;
  try {
    assert.deepEqual(await send('Stop'),{});
    assert.ok(performance.now()-begun<1000,'the Stop read outlived its budget');
    assert.equal(f.finished(),false,'decided without an audit');
    result=await within(f.done,4000);
  } finally {release();}
  assert.ok(result,'no decision within 4 s of Stop');
  const {kind,evidence,captured}=result;
  assert.equal(kind,held?'uncertain':'completed');assert.equal(evidence.model,held?null:claudeModel);
  assert.equal(captured.files['source.js'],held?'original':edit.content);
});

// Once the attempt is decided the supervisor closes its channel and then removes the hook binding. A later PreToolUse
// finds either and is denied with continue:false (exit 0), a later Stop ends the turn (exit 0), and a later prompt is
// blocked (exit 2).
test('once the attempt is decided, a later PreToolUse is denied and ends the turn, a later Stop ends it, and a later prompt is blocked',{timeout:15000},async t=>{
  const {f,s,answer}=await writeOrder(t);
  // A copy of the binding still names the closed channel after the supervisor removes the original.
  const copy=path.join(temp(t),'hook-binding.json');
  fs.copyFileSync(f.hookFile,copy);
  await f.hook({event:'PreModelSwitch'}).catch(()=>{});
  assert.equal((await f.done).kind,'uncertain');
  answer();
  const late=s.raw('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_late'});
  const refused=await hookEntry(copy,late);
  assert.equal(refused.code,0);assert.deepEqual(JSON.parse(refused.out),closedAnswer);
  for(let i=0;i<100 && fs.existsSync(f.hookFile);i++)await wait(20);
  assert.equal(fs.existsSync(f.hookFile),false,'the supervisor removes the hook binding once it has decided');
  const removed=await hookEntry(f.hookFile,late);
  assert.equal(removed.code,0);assert.deepEqual(JSON.parse(removed.out),closedAnswer);
  for(const binding of [copy,f.hookFile]) {
    assert.deepEqual(await hookEntry(binding,s.raw('Stop')),{code:0,out:''});
    assert.deepEqual(await hookEntry(binding,s.raw('UserPromptSubmit',{prompt:claudePrompt})),{code:2,out:''});
  }
  await assert.rejects(f.call('spiralmesh_read_task',{},'toolu_late'));
});

// Consent: before any tool runs the requested model is pinned. Claude Code 2.1.332 puts the resolved --model in the
// interactive SessionStart input as model; anything other than exactly the approved model maps to none.
test('SessionStart carries the requested model only when it names exactly the approved model',async t=>{
  const s=session(t);
  for(const [model,selected] of [[claudeModel,claudeModel],[undefined,null],['claude-opus-4-8',null],[claudeModel+'[1m]',null],['Claude-Sonnet-5-5',null]])
    assert.deepEqual(await sanitizeClaudeEvent(s.raw('SessionStart',{source:'startup',...(model===undefined?{}:{model})}),s.binding),
      {event:'SessionStart',sessionId:s.sessionId,startup:true,selectedModel:selected},String(model));
});

for(const [label,model] of [['no model',undefined],['another model','claude-opus-4-8'],['a variant of the approved name',claudeModel+'[1m]']])
  test('a SessionStart with '+label+' ends the attempt uncertain: the prompt is blocked and no tool runs',async t=>{
    const f=await fixture(t,{start:false});
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const starting=f.hook(await sanitizeClaudeEvent(s.raw('SessionStart',{source:'startup',...(model===undefined?{}:{model})}),s.binding));
    starting.catch(()=>{});
    // Before the fix the startup waited for this listing; once the attempt is closed the listing is refused too.
    await f.list().catch(()=>{});
    await assert.rejects(starting);
    const {kind,evidence,captured}=await f.done;
    assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(captured.files['source.js'],'original');
    // 2.1.332 submits the fixed prompt once SessionStart hooks return; exit 2 blocks it and erases it.
    assert.deepEqual(await hookEntry(f.hookFile,s.raw('UserPromptSubmit',{prompt:claudePrompt})),{code:2,out:''});
    // No tool runs: a PreToolUse is denied and ends the turn, and the MCP call is refused.
    const pre=await hookEntry(f.hookFile,s.raw('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_read'}));
    assert.equal(pre.code,0);assert.deepEqual(JSON.parse(pre.out),closedAnswer);
    await assert.rejects(f.call('spiralmesh_read_task',{},'toolu_read'));
    assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),'original');
  });

// Only the startup SessionStart of this fresh session opens the attempt. 2.1.332 also fires SessionStart on resume,
// clear, compact and fork, and those carry a model too; none of them, and no second startup, may pass the pin.
for(const source of ['resume','clear','compact','fork'])
  test('a first SessionStart from '+source+' ends the attempt uncertain even when it names the approved model',async t=>{
    const f=await fixture(t,{start:false});
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const event=await sanitizeClaudeEvent(s.raw('SessionStart',{source,model:claudeModel}),s.binding);
    assert.deepEqual(event,{event:'SessionStart',sessionId:s.sessionId,startup:false,selectedModel:claudeModel});
    const starting=f.hook(event);
    starting.catch(()=>{});
    await f.list().catch(()=>{});
    await assert.rejects(starting);
    const {kind,evidence}=await f.done;
    assert.equal(kind,'uncertain');assert.equal(evidence.model,null);
  });

test('a second startup SessionStart ends the attempt uncertain even when it names the approved model',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.hook({event:'SessionStart',startup:true,selectedModel:claudeModel}));
  const {kind,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);
});

test('the session registers every supervised hook event, PostModelSwitch included, and launches with the exported session env',async t=>{
  const f=await fixture(t);
  assert.deepEqual(Object.keys(f.settings.hooks),hookEvents);
  for(const event of hookEvents)assert.deepEqual(f.settings.hooks[event],
    [{hooks:[{type:'command',command:process.execPath,args:[hookScript,f.hookFile],timeout:8,onFailure:'block'}]}],event);
  // A replay harness takes the launch env from the package itself.
  assert.deepEqual({...nativeClaude.claudeSessionEnv},sessionEnv);
});

test('the sanitizer passes PostModelSwitch through without its details',async t=>{
  const s=session(t);
  for(const extra of [{from_model:claudeModel,to_model:'claude-opus-4-8',requested_model:null,source:'auto'},{}])
    assert.deepEqual(await sanitizeClaudeEvent(s.raw('PostModelSwitch',extra),s.binding),{event:'PostModelSwitch',sessionId:s.sessionId});
});

// 2.1.332 fires PostModelSwitch after the session model changes for any cause (command, picker, sdk, auto or resume).
// The real hook exits 2, which shows stderr to the owner only; nothing reaches the model.
for(const unboundAfter of [false,true])
  test('a PostModelSwitch ends the attempt uncertain, names no model and keeps the last bound snapshot'+(unboundAfter?', with a later save unbound':''),async t=>{
    const {f,s,pre,edit,saving}=await writeOrder(t);
    saving();
    const second={path:'source.js',content:'unbound second edit\n'};
    // This PreToolUse audit binds and publishes the first save.
    if(unboundAfter){
      await pre('toolu_second','spiralmesh_save_file',second);
      assert.deepEqual(await f.call('spiralmesh_save_file',second,'toolu_second'),{status:'saved'});
    } else await pre('toolu_next','spiralmesh_read_task',{});
    assert.equal(f.consistent()['source.js'],edit.content);
    assert.deepEqual(await hookEntry(f.hookFile,s.raw('PostModelSwitch',{from_model:claudeModel,to_model:'claude-opus-4-8',requested_model:null,source:'auto'})),
      {code:2,out:''});
    const result=await within(f.done,3000);
    assert.ok(result,'the model switch did not end the attempt');
    const {kind,evidence,captured}=result;
    assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(evidence.modelProvider,null);
    assert.deepEqual(evidence.savedPaths,['source.js']);
    assert.equal(captured.status,'ambiguous');assert.equal(captured.files['source.js'],edit.content);
    assert.equal(f.consistent()['source.js'],edit.content);
    assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),unboundAfter?second.content:edit.content);
  });

test('a PostModelSwitch without model fields before any call ends the attempt uncertain',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  assert.deepEqual(await hookEntry(f.hookFile,s.raw('PostModelSwitch')),{code:2,out:''});
  const result=await within(f.done,3000);
  assert.ok(result,'the model switch did not end the attempt');
  assert.equal(result.kind,'uncertain');assert.equal(result.evidence.model,null);assert.equal(result.captured.files['source.js'],'original');
});

// A PreToolUse read that meets a transient error is tried again within the short budget. If no read succeeds, the event
// goes without an audit: the call is allowed and binds nothing. Only a path that is not this session's file is refused.
const preRaw=(s,id='toolu_b')=>s.raw('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:id});
function failOpen(code,times) {
  const real=fs.openSync;
  let thrown=0;
  fs.openSync=(...args)=>{if(thrown<times){thrown++;throw Object.assign(Error(code),{code});}return real(...args);};
  syncBuiltinESMExports();
  return {thrown:()=>thrown,restore(){fs.openSync=real;syncBuiltinESMExports();}};
}
for(const code of ['EBUSY','EPERM','EACCES'])
  test('a PreToolUse read that meets '+code+' is tried again and reports the complete audit',async t=>{
    const s=session(t);
    s.prompt();s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'));
    const failing=failOpen(code,2),begun=performance.now();
    let pre;
    try{pre=await sanitizeClaudeEvent(preRaw(s),s.binding);}finally{failing.restore();}
    assert.equal(failing.thrown(),2);
    assert.deepEqual(pre.transcript,{complete:true,rows:1,unapproved:0,last:'tool_use',calls:[['toolu_a',toolKey('spiralmesh_read_task',{})]]});
    assert.ok(performance.now()-begun<1000);
  });

test('a PreToolUse read that stays locked through its budget goes without an audit, within about 0.4 s',async t=>{
  const s=session(t);
  s.prompt();s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'));
  const failing=failOpen('EBUSY',Infinity),begun=performance.now();
  let pre;
  try{pre=await sanitizeClaudeEvent(preRaw(s),s.binding);}finally{failing.restore();}
  const elapsed=performance.now()-begun;
  assert.ok(failing.thrown()>=3,'tried '+failing.thrown()+' times');
  assert.equal(pre.transcript,undefined);assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(pre)),'transcript'),false);
  assert.equal(pre.toolId,'toolu_b');
  assert.ok(elapsed>=350 && elapsed<1000,'the PreToolUse budget took '+Math.round(elapsed)+' ms');
});

for(const [label,spoil] of [['over the 8 MB limit',oversize],['hard-linked',hardLink]])
  test('a PreToolUse whose transcript is '+label+' goes without an audit at once',async t=>{
    const s=session(t);
    s.prompt();s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'));
    spoil(s);
    const begun=performance.now();
    const pre=await sanitizeClaudeEvent(preRaw(s),s.binding);
    assert.equal(pre.transcript,undefined);
    assert.ok(performance.now()-begun<300);
  });

test('a PreToolUse before the session file exists answers at once with a complete, empty audit',async t=>{
  const s=session(t);
  assert.equal(fs.existsSync(s.file),false);
  const begun=performance.now();
  const pre=await sanitizeClaudeEvent(preRaw(s),s.binding);
  const elapsed=performance.now()-begun;
  assert.deepEqual(pre.transcript,{complete:true,rows:0,unapproved:0,last:null,calls:[]});
  assert.ok(elapsed<300,'a PreToolUse without a session file took '+Math.round(elapsed)+' ms');
});

test('a PreToolUse whose transcript path is not this session\'s file is still refused',async t=>{
  const s=session(t);
  s.prompt();
  const outside=path.join(s.root,s.sessionId+'.jsonl');fs.copyFileSync(s.file,outside);
  await assert.rejects(sanitizeClaudeEvent({...preRaw(s),transcript_path:outside},s.binding),/NATIVE_EVENT_REJECTED/);
  await assert.rejects(sanitizeClaudeEvent({...preRaw(s),transcript_path:undefined},s.binding),/NATIVE_EVENT_REJECTED/);
});

test('a short lock on the transcript during PreToolUse is read through by the real hook: the earlier save is bound and the turn completes',{skip:process.platform!=='win32',timeout:15000},async t=>{
  const {f,s,edit,saving}=await writeOrder(t);
  saving();
  const second={path:'source.js',content:'second edit\n'};
  const release=lock(s.file,350);
  let entry;
  try{entry=await hookEntry(f.hookFile,s.raw('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:second,tool_use_id:'toolu_second'}));}
  finally{release();}
  assert.equal(entry.code,0);assert.equal(JSON.parse(entry.out).hookSpecificOutput.permissionDecision,'allow');
  // The audit read once the lock was gone bound the first save, which is published now.
  assert.equal(f.consistent()['source.js'],edit.content);
  assert.deepEqual(await f.call('spiralmesh_save_file',second,'toolu_second'),{status:'saved'});
  s.append(...s.response([s.use('toolu_second','spiralmesh_save_file',second)]),s.result('toolu_second'));
  s.append(...s.response([{type:'text',text:'private answer'}],'end_turn'));
  assert.deepEqual(await hookEntry(f.hookFile,s.raw('Stop')),{code:0,out:'{}'});
  const {kind,captured}=await f.done;
  assert.equal(kind,'completed');assert.equal(captured.files['source.js'],second.content);
});

test('a lock held through the PreToolUse budget: the real hook allows the call without an audit, nothing is bound, and Stop binds every call',{skip:process.platform!=='win32',timeout:15000},async t=>{
  const {f,s,edit,saving}=await writeOrder(t);
  saving();
  const release=lock(s.file,2500);
  const begun=performance.now();
  let entry;
  try{entry=await hookEntry(f.hookFile,preRaw(s,'toolu_again'));}finally{release();}
  const elapsed=performance.now()-begun;
  assert.equal(entry.code,0);assert.equal(JSON.parse(entry.out).hookSpecificOutput.permissionDecision,'allow');
  assert.ok(elapsed<2000,'the hook waited '+Math.round(elapsed)+' ms for the lock');
  // Without an audit nothing was bound: the first save is not published yet.
  assert.equal(f.consistent()['source.js'],'original');
  assert.equal((await f.call('spiralmesh_read_task',{},'toolu_again')).request,'Update source.js');
  s.append(...s.response([s.use('toolu_again','spiralmesh_read_task',{})]),s.result('toolu_again'));
  s.append(...s.response([{type:'text',text:'private answer'}],'end_turn'));
  assert.deepEqual(await hookEntry(f.hookFile,s.raw('Stop')),{code:0,out:'{}'});
  const {kind,captured}=await f.done;
  assert.equal(kind,'completed');assert.equal(captured.files['source.js'],edit.content);
});

test('a PreToolUse read that races an append once is read again: the unapproved row is seen and the call is refused before it runs',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  s.append(...s.response([{type:'text',text:'x'}],'tool_use',{model:'unapproved-model'}));
  const edit={path:'source.js',content:'never saved\n'};
  const restore=raceOnce('fstatSync',stat=>{stat.size+=1n;return stat;});
  let answer;
  try{answer=await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:edit,tool_use_id:'toolu_save'});}finally{restore();}
  assert.deepEqual(answer,closedAnswer);
  await assert.rejects(f.call('spiralmesh_save_file',edit,'toolu_save'));
  const {kind,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);
  assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),'original');
});

// The PreToolUse whose audit decides the attempt receives the supervisor's answer before the channel closes: a deny
// with continue:false, so the real hook exits 0 and Claude Code ends the turn instead of sending another request.
test('the PreToolUse that binds a controlled save is denied and ends the turn: the real hook exits 0 with continue false',async t=>{
  const {f,s,edit,saving}=await writeOrder(t,{controlled:true});
  // While the decision waits for its binding audit, a call is blocked with exit 2 and the turn goes on.
  assert.deepEqual(await hookEntry(f.hookFile,preRaw(s,'toolu_waiting')),{code:2,out:''});
  saving();
  const entry=await hookEntry(f.hookFile,preRaw(s,'toolu_next'));
  assert.equal(entry.code,0);assert.deepEqual(JSON.parse(entry.out),closedAnswer);
  const {kind,source,evidence,captured}=await f.done;
  assert.equal(kind,'worker_lost');assert.equal(source,'controlled_worker_interruption');assert.equal(evidence.model,claudeModel);
  assert.equal(captured.status,'captured');assert.equal(captured.files['source.js'],edit.content);
});

test('the PreToolUse whose audit shows another model\'s row is denied and ends the turn: the real hook exits 0 with continue false',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]],{model:'unapproved-model'});
  const edit={path:'source.js',content:'never saved\n'};
  const entry=await hookEntry(f.hookFile,s.raw('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:edit,tool_use_id:'toolu_save'}));
  assert.equal(entry.code,0);assert.deepEqual(JSON.parse(entry.out),closedAnswer);
  await assert.rejects(f.call('spiralmesh_save_file',edit,'toolu_save'));
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(captured.files['source.js'],'original');
});

// An exchange the channel accepted before it closed can reach the supervisor after the decision, and the owner's
// authority can be withdrawn between two monitor ticks. Either PreToolUse is denied with continue:false.
test('a PreToolUse that reaches the supervisor after the decision, or after the owner withdrew authority, is denied and ends the turn',async t=>{
  const dispatchers=[];
  const capture=async handler=>{dispatchers.push(handler);return openClaudeChannel(handler);};
  const pre=f=>({event:'PreToolUse',sessionId:f.sessionId,toolId:'toolu_'+randomUUID(),name:'spiralmesh_read_task',
    key:toolKey('spiralmesh_read_task',{}),transcript:f.audit('tool_use')});
  const decided=await fixture(t,{openChannel:capture});
  const late=dispatchers.at(-1);
  await decided.hook({event:'PreModelSwitch'}).catch(()=>{});
  assert.equal((await decided.done).kind,'uncertain');
  assert.deepEqual(JSON.parse(JSON.stringify(await late('hook',pre(decided)))),closedAnswer);
  // Every other exchange with a decided attempt is still refused.
  assert.throws(()=>late('hook',{event:'Stop',sessionId:decided.sessionId,transcript:decided.audit()}),/NATIVE_SCOPE/);
  assert.throws(()=>late('tool',{name:'spiralmesh_read_task',args:{},toolUseId:'toolu_'+randomUUID()}),/NATIVE_SCOPE/);
  const withdrawn=await fixture(t,{openChannel:capture});
  const exchange=dispatchers.at(-1);
  await withdrawn.approve('spiralmesh_read_task');await withdrawn.call('spiralmesh_read_task');
  // Called in the same tick as the withdrawal, before the monitor can see it.
  withdrawn.revoke();
  assert.deepEqual(JSON.parse(JSON.stringify(await exchange('hook',pre(withdrawn)))),closedAnswer);
  const ended=await withdrawn.done;
  assert.equal(ended.kind,'cancelled');assert.equal(ended.evidence.decidedBy,'authority');
});

// A stream retry discards a response whose save already ran: its row is never written. Rows reach the transcript in
// the order their calls were reported, so the first audit that holds a later call's row shows the save can never be
// bound, and the attempt ends there instead of answering every later save with a retry.
test('a save whose response was discarded after it ran ends the attempt at the first audit that shows a later call',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  const edit={path:'source.js',content:'lost edit\n'};
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:edit,tool_use_id:'toolu_lost'});
  assert.deepEqual(await f.call('spiralmesh_save_file',edit,'toolu_lost'),{status:'saved'});
  // The retried response sends the save again; the lost save is still unbound, so this one is held back.
  assert.deepEqual((await c.respond([['toolu_again','spiralmesh_save_file',edit]])).map(a=>a.status),['retry']);
  const answer=await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:edit,tool_use_id:'toolu_third'});
  assert.deepEqual(answer,closedAnswer);
  await assert.rejects(f.call('spiralmesh_save_file',edit,'toolu_third'));
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.deepEqual(evidence.savedPaths,[]);assert.equal(evidence.decidedBy,'pretooluse');
  assert.equal(captured.status,'ambiguous');assert.equal(captured.files['source.js'],'original');assert.equal(f.consistent()['source.js'],'original');
});

test('an approved call that was discarded before it ran never ends the attempt, even once a later call\'s row is written',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  const edit={path:'source.js',content:'bound edit\n'};
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  // A stream retry discarded this call before its MCP request: approved, never run, no row.
  await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_dropped'});
  assert.deepEqual(await c.respond([['toolu_save','spiralmesh_save_file',edit]]),[{status:'saved'}]);
  assert.deepEqual(await c.finish(),{});
  const {kind,captured}=await f.done;
  assert.equal(kind,'completed');assert.equal(captured.files['source.js'],edit.content);
});

// A save answered with a retry never ran. When the model ends its turn without sending it again, every byte of the
// result is still bound to the approved model; whether the change is complete is for the protected checks and review.
test('two saves in one response where the model never sends the second again: the attempt completes with the first save only',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  const first={path:'source.js',content:'first half\n'},second={path:'source.js',content:'first half\nsecond half\n'};
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  assert.deepEqual((await c.respond([['toolu_s1','spiralmesh_save_file',first],['toolu_s2','spiralmesh_save_file',second]])).map(a=>a.status),['saved','retry']);
  assert.deepEqual(await c.finish(),{});
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'completed');assert.equal(evidence.model,claudeModel);assert.deepEqual(evidence.savedPaths,['source.js']);
  assert.equal(captured.status,'captured');assert.equal(captured.files['source.js'],first.content);
  assert.equal(f.consistent()['source.js'],first.content);
  assert.equal(fs.readFileSync(path.join(f.directory,'source.js'),'utf8'),first.content);
});

test('a usage step that names the approved model keeps its row approved',t=>{
  const s=session(t);
  s.prompt();
  s.append(...s.response([{type:'text',text:'x'}],'end_turn',{usage:{iterations:[{type:'message',model:claudeModel}]}}));
  assert.deepEqual(transcriptAudit(s.file,s.binding),{complete:true,rows:1,unapproved:0,last:'end_turn',calls:[]});
});

test('a controlled save waits 90 s by default for a binding audit before the client is stopped',async t=>{
  const real=globalThis.setTimeout,delays=[];
  globalThis.setTimeout=(callback,ms,...rest)=>{if(ms>=60000)delays.push(ms);return real(callback,ms,...rest);};
  t.after(()=>{globalThis.setTimeout=real;});
  await writeOrder(t,{controlled:true});
  globalThis.setTimeout=real;
  assert.deepEqual(delays,[90000]);
});

test('existing stdio MCP forwards the tool_use id and returns only the native task after matching hook approval',async t=>{
  const f=await fixture(t);
  const child=spawn(process.execPath,['bin/terminal-mcp.mjs','--native-attempt',f.toolFile],{stdio:['pipe','pipe','ignore'],windowsHide:true});
  t.after(()=>child.kill());
  const lines=createInterface({input:child.stdout});t.after(()=>lines.close());
  let id=0;
  async function rpc(method,params){
    const reply=once(lines,'line');
    child.stdin.write(JSON.stringify({id:++id,jsonrpc:'2.0',method,params})+'\n');
    return JSON.parse((await reply)[0]).result;
  }
  await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'synthetic',version:'1'}});
  assert.deepEqual((await rpc('tools/list',{})).tools.map(t=>t.name),['spiralmesh_read_task','spiralmesh_save_file','spiralmesh_decline']);
  await f.approve('spiralmesh_read_task');
  // Without Claude Code's claudecode/toolUseId the call fails closed.
  const refused=await rpc('tools/call',{name:'spiralmesh_read_task',arguments:{}});
  assert.equal(refused.isError,true);assert.doesNotMatch(refused.content[0].text,/Update source/);
  const result=await rpc('tools/call',{name:'spiralmesh_read_task',arguments:{},_meta:{'claudecode/toolUseId':f.approved.at(-1).id}});
  assert.equal(JSON.parse(result.content[0].text).request,'Update source.js');
  // A second save while the first is still unbound comes back as an MCP error naming the retry, so the model resends it.
  const beforeSaves=[...f.approved];
  const first={path:'source.js',content:'first\n'},second={path:'source.js',content:'second\n'};
  await f.approve('spiralmesh_save_file',first);
  const saved=await rpc('tools/call',{name:'spiralmesh_save_file',arguments:first,_meta:{'claudecode/toolUseId':f.approved.at(-1).id}});
  assert.notEqual(saved.isError,true,JSON.stringify(saved));
  await f.approve('spiralmesh_save_file',second,{complete:true,rows:beforeSaves.length,unapproved:0,last:'tool_use',
    calls:beforeSaves.map(({id,key})=>[id,key])});
  const retry=await rpc('tools/call',{name:'spiralmesh_save_file',arguments:second,_meta:{'claudecode/toolUseId':f.approved.at(-1).id}});
  assert.equal(retry.isError,true,JSON.stringify(retry));
  assert.equal(retry.content[0].text,'Not saved: the previous save is still being confirmed. Send this save again in your next response.');
  child.stdin.end();
});

test('interactive Windows kernel job supplies real console handles and drains on Stop',{skip:process.platform!=='win32',timeout:20000},async t=>{
  const dir=temp(t),marker=path.join(dir,'tty.json');
  const probe="const fs=require('node:fs');const k=['CLAUDE_CODE_DISABLE_ADVISOR_TOOL','CLAUDE_CODE_NO_MODEL_FALLBACK','CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK',"+
    "'CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK','DISABLE_AUTO_COMPACT','DISABLE_COMPACT','MCP_CONNECTION_NONBLOCKING','DISABLE_AUTOUPDATER'];"+
    "fs.writeFileSync(process.argv[1],JSON.stringify([process.stdin.isTTY,process.stdout.isTTY,process.pid,Object.fromEntries(k.map(n=>[n,process.env[n]??null]))]));setInterval(()=>{},1000)";
  const processTree=launchInteractive({exe:process.execPath,args:['-e',probe,marker],directory:dir,dir,onExit:()=>{}});
  let seen,stopped;
  try {
    for(let i=0;i<100 && !fs.existsSync(marker);i++)await wait(50);
    seen=JSON.parse(fs.readFileSync(marker));
  } finally {
    // Stop the job before any assertion can fail: the temp folder, and with it the stop file, goes in an after hook.
    stopped=await processTree.stop();
  }
  const [stdin,stdout,pid,env]=seen;
  assert.deepEqual(env,sessionEnv);
  assert.equal(stdin,true);assert.equal(stdout,true);
  assert.equal(stopped.commandsSettled,true);
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
});

// beta.9: the launch-time check's environment, which can hold a key, reaches Claude Code only as its inherited process
// environment. The job spec file on disk holds the command line and never a value from that environment; the probe writes
// a digest of the value it received, never the value.
test('the interactive Windows job passes the launch environment in memory only, with the fixed session values on top',{skip:process.platform!=='win32',timeout:20000},async t=>{
  const dir=temp(t),marker=path.join(dir,'env.json');
  const secret='synthetic-launch-key-'+randomUUID();
  const probe="const fs=require('node:fs');const h=v=>v==null?null:require('node:crypto').createHash('sha256').update(v).digest('hex');"+
    "fs.writeFileSync(process.argv[1],JSON.stringify([h(process.env.ANTHROPIC_API_KEY),process.env.AWS_PROFILE??null,process.env.DISABLE_AUTOUPDATER??null,"+
    "process.env.CLAUDE_CODE_NO_MODEL_FALLBACK??null]));setInterval(()=>{},1000)";
  const launchEnv={...claudeProcessEnv(),ANTHROPIC_API_KEY:secret,AWS_PROFILE:'synthetic',CLAUDE_CODE_NO_MODEL_FALLBACK:'0',DISABLE_AUTOUPDATER:'0'};
  const processTree=launchInteractive({exe:process.execPath,args:['-e',probe,marker],directory:dir,dir,onExit:()=>{},['e'+'nv']:launchEnv});
  let seen;
  try {
    for(let i=0;i<100 && !fs.existsSync(marker);i++)await wait(50);
    seen=JSON.parse(fs.readFileSync(marker));
  } finally {
    await processTree.stop();
  }
  assert.deepEqual(seen,[createHash('sha256').update(secret).digest('hex'),'synthetic','1','1']);
  for (const name of fs.readdirSync(dir)) if (fs.statSync(path.join(dir,name)).isFile())
    assert.equal(fs.readFileSync(path.join(dir,name),'utf8').includes(secret),false,name);
});

// A turn shaped like the 2026-12-03 qualification job (on a4f8782): Claude Code reads the task with spiralmesh_read_task (result ok), then
// closes the turn with a thinking block and a text block, one row per content block, as Claude Code 2.1.332 records them.
async function readThenEnd(t,options) {
  const f=await fixture(t,options);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  assert.equal((await c.respond([['toolu_read','spiralmesh_read_task',{}]]))[0].request,'Update source.js');
  const final=(stop='end_turn',row={})=>s.append(...s.response([{type:'thinking',thinking:'private reasoning'},
    {type:'text',text:'private answer'}],stop,row));
  return {f,s,c,final};
}

// R5 (Codex's acceptance points): the evidence names the supervisor path that decided the attempt, one
// of a fixed set. Each path is driven here.
for (const [decidedBy,kind,run] of [
  ['launch','uncertain',null],
  ['startup','uncertain',async t=>{
    const f=await fixture(t,{start:false});
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const starting=f.hook(await sanitizeClaudeEvent(s.raw('SessionStart',{source:'startup',model:'claude-opus-4-8'}),s.binding));
    starting.catch(()=>{});
    await assert.rejects(starting);
    return f;
  }],
  ['prompt','cancelled',async t=>{
    const f=await fixture(t);
    await assert.rejects(f.hook({event:'UserPromptSubmit',approvedPrompt:true}));
    return f;
  }],
  ['model_switch','uncertain',async t=>{
    const f=await fixture(t);
    await assert.rejects(f.hook({event:'PostModelSwitch'}));
    return f;
  }],
  ['pretooluse','uncertain',async t=>{
    const f=await fixture(t);
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const c=client(f,s);
    s.prompt();
    await c.respond([['toolu_read','spiralmesh_read_task',{}]],{model:'unapproved-model'});
    assert.deepEqual(await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_next'}),closedAnswer);
    return f;
  }],
  ['save','uncertain',async t=>{
    const f=await fixture(t);
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const c=client(f,s);
    const edit={path:'source.js',content:'bound as it ran\n'};
    s.prompt();
    await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
    // The save's own row is on disk before its PreToolUse, so it is published as it runs; an unexpected file in the
    // working copy makes that publication fail inside the save.
    s.append(...s.response([s.use('toolu_save','spiralmesh_save_file',edit)]));
    fs.writeFileSync(path.join(f.directory,'stray.txt'),'outside the approved paths');
    assert.equal((await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:edit,tool_use_id:'toolu_save'})).hookSpecificOutput.permissionDecision,'allow');
    await assert.rejects(f.call('spiralmesh_save_file',edit,'toolu_save'));
    return f;
  }],
  ['stop','safety_refusal',async t=>{
    const {f,c,final}=await readThenEnd(t);
    final('refusal');
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  }],
  ['settle','safety_refusal',async t=>{
    const {f,c,final}=await readThenEnd(t);
    assert.deepEqual(await c.send('Stop'),{});
    final('refusal');
    return f;
  }],
  ['stop_failure','rate_limited',async t=>{
    const f=await fixture(t);
    await f.approve('spiralmesh_read_task');await f.call('spiralmesh_read_task');
    assert.deepEqual(await f.hook({event:'StopFailure',error:'rate_limit',transcript:f.audit('api_error')}),{});
    return f;
  }],
  ['exit_audit','uncertain',async t=>{
    const f=await fixture(t);
    await f.approve('spiralmesh_read_task');await f.call('spiralmesh_read_task');
    f.exit(true);
    return f;
  }],
  ['session_end','cancelled',async t=>{
    const f=await fixture(t);
    assert.deepEqual(await f.hook({event:'SessionEnd'}),{});
    return f;
  }],
  ['owner_stop','cancelled',async t=>{
    const f=await fixture(t);
    void f.stop();
    return f;
  }],
  ['authority','cancelled',async t=>{
    const f=await fixture(t);
    f.revoke();
    return f;
  }],
  ['deadline','cancelled',async t=>fixture(t,{maxRuntimeMs:1500})]
])test('the evidence names '+decidedBy+' as the path that decided an attempt that ended '+kind,{timeout:15000},async t=>{
  let result;
  if (run) {
    const f=await run(t);
    result=await within(f.done,8000);
  } else {
    // The launch fails after its claim: the attempt was claimed, so its result is reported.
    const base=temp(t),files={'source.js':'original','spiralmesh-project.json':'{"commands":[]}'};
    const attempt=new AttemptFiles(base),ids={jobId:'j',attemptId:'a'};
    const {directory}=attempt.prepare({...ids,files,writablePaths:['source.js']});
    const input=fs.mkdtempSync(path.join(base,'input-'));
    let resolveDone;
    const done=new Promise(resolve=>{resolveDone=resolve;});
    const configDir=process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR=path.join(base,'cfg');
    try {
      const controller=superviseClaude({directory:input,saveDirectory:directory,project:{request:'Update source.js',files},editableFiles:['source.js'],
        baselineRun:{results:[]},assertAuthority(){},onSaved(){},async onInterrupt(outcome){resolveDone(outcome);},maxRuntimeMs:30000,
        claimLaunch:async()=>{},approvedSignIn:planSignIn,verify:async()=>({result:{available:true,signedIn:true,signIn:planSignIn},env:{},helpers:{}}),
        executable:async()=>'mock.exe',launch(){throw Error('SYNTHETIC_LAUNCH_FAILURE');}});
      await assert.rejects(controller.started,/SYNTHETIC_LAUNCH_FAILURE/);
    } finally {
      if(configDir===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=configDir;
    }
    result=await within(done,8000);
  }
  assert.ok(result,'no decision within 8 s');
  assert.equal(result.kind,kind);assert.equal(result.evidence.decidedBy,decidedBy);
});

// The engine's sanitizer pins the decision source: a value outside the fixed set refuses the evidence, and evidence from
// before the field (no value) keeps verifying unchanged.
test('Claude Code evidence keeps a decision source from the fixed set and stays valid without one',async()=>{
  const {claudeEvidence,claudeDecisionPaths}=await import('../src/native-claude-contract.js');
  const raw={format:'spiralmesh.native-claude.v1',transport:'interactive-mcp-hooks',model:claudeModel,modelProvider:'anthropic_subscription',
    sessionId:randomUUID(),turnId:null,savedPaths:[],explicitCheckpoints:0,explicitFinals:0,providerRetries:null,turnUsage:null,providerCharges:'unobserved'};
  assert.deepEqual([...claudeDecisionPaths],['launch','startup','prompt','model_switch','pretooluse','save','stop','settle',
    'stop_failure','exit_audit','session_end','owner_stop','authority','deadline']);
  assert.deepEqual(claudeEvidence(raw,['source.js']),raw);
  for (const decidedBy of claudeDecisionPaths) assert.deepEqual(claudeEvidence({...raw,decidedBy},['source.js']),{...raw,decidedBy});
  for (const decidedBy of [null,'',1,'other','Stop','stop ']) assert.equal(claudeEvidence({...raw,decidedBy},['source.js']),null,String(decidedBy));
});

// The 2026-12-03 qualification job (on a4f8782): Claude Code read the task and ended its turn without calling spiralmesh_save_file.
// a4f8782 ended that attempt uncertain although its outcome was known: a verified turn that saved no change.
for (const late of [false,true])
  test('qualification-job ordering: a turn that reads the task and ends without a save is a verified no-change, '+
      (late?'decided by the audit after Stop when the final reply is written after Stop':'decided at Stop when the final reply is on disk'),async t=>{
    const {f,c,final}=await readThenEnd(t);
    if(!late)final();
    assert.deepEqual(await c.send('Stop'),{});
    assert.equal(f.finished(),!late);
    if(late)final();
    const {kind,source,evidence,captured}=await f.done;
    assert.equal(kind,'no_change');assert.equal(source,'claude_code_interactive');
    assert.equal(evidence.model,claudeModel);assert.equal(evidence.modelProvider,'anthropic_subscription');
    assert.deepEqual(evidence.savedPaths,[]);assert.equal(evidence.decidedBy,late?'settle':'stop');
    // The tree stopped cleanly and nothing was saved: the capture is complete and holds the original bytes.
    assert.equal(captured.status,'captured');assert.equal(captured.files['source.js'],'original');
    assert.equal(f.consistent()['source.js'],'original');
    assert.ok(f.stops()>=1);
  });

// R1: the final reply ends the turn normally with end_turn or stop_sequence; any other ending stays uncertain.
for (const [stop,kind] of [['stop_sequence','no_change'],['max_tokens','uncertain'],['pause_turn','uncertain']])
  test('a read-only turn whose final reply ended with '+stop+' ends '+kind,async t=>{
    const {f,c,final}=await readThenEnd(t);
    final(stop);
    assert.deepEqual(await c.send('Stop'),{});
    const {kind:actual,evidence}=await f.done;
    assert.equal(actual,kind);assert.equal(evidence.model,claudeModel);assert.equal(evidence.decidedBy,'stop');
  });

// Codex's acceptance points: anything short of a verified no-change stays as it was on a4f8782. Each
// turn reads nothing or only the task and changes no byte; each keeps the original bytes.
for (const [label,run,kind,model,decidedBy] of [
  ['the read ran but its response row was discarded (an unverified audit)',async t=>{
    const f=await fixture(t);
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const c=client(f,s);
    s.prompt();
    await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_read'});
    await f.call('spiralmesh_read_task',{},'toolu_read');
    s.append(...s.response([{type:'text',text:'private answer'}],'end_turn'));
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  },'uncertain',null,'stop'],
  ['a row is still being written when the bound after Stop ends (an incomplete audit)',async t=>{
    const {f,s,c,final}=await readThenEnd(t,{settleWaitMs:1000});
    final();
    fs.appendFileSync(s.file,'{"type":"assistant"');
    assert.deepEqual(await c.send('Stop'),{});
    assert.equal(f.finished(),false);
    return f;
  },'uncertain',null,'settle'],
  ['another model served the final reply',async t=>{
    const {f,c,final}=await readThenEnd(t);
    assert.deepEqual(await c.send('Stop'),{});
    final('end_turn',{model:'unapproved-model'});
    return f;
  },'uncertain',null,'settle'],
  ['the final reply never reaches the transcript within the bound after Stop',async t=>{
    const {f,c}=await readThenEnd(t,{settleWaitMs:1000});
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  },'uncertain',null,'settle'],
  ['the final reply is a refusal',async t=>{
    const {f,c,final}=await readThenEnd(t);
    final('refusal');
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  },'safety_refusal',claudeModel,'stop'],
  ['the turn declines after reading the task',async t=>{
    const {f,c}=await readThenEnd(t);
    assert.deepEqual(await c.respond([['toolu_decline','spiralmesh_decline',{}]]),[{status:'declined'}]);
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  },'safety_refusal',claudeModel,'stop'],
  ['Stop reports background work',async t=>{
    const {f,c,final}=await readThenEnd(t);
    final();
    assert.deepEqual(await c.send('Stop',{background_tasks:[{id:'synthetic'}]}),{});
    return f;
  },'uncertain',claudeModel,'stop'],
  ['the attempt is the controlled interruption test',async t=>{
    const {f,c,final}=await readThenEnd(t,{controlled:true});
    final();
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  },'uncertain',claudeModel,'stop'],
  ['the read was approved but never ran',async t=>{
    const f=await fixture(t);
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const c=client(f,s);
    s.prompt();
    // A stream retry discarded the read before its MCP request: approved, never run, no row.
    await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_read'});
    assert.deepEqual(await c.finish(),{});
    return f;
  },'uncertain',claudeModel,'stop'],
  ['the turn never read the task',async t=>{
    const f=await fixture(t);
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const c=client(f,s);
    s.prompt();
    assert.deepEqual(await c.finish(),{});
    return f;
  },'uncertain',claudeModel,'stop'],
  ['a save of the unchanged bytes ran',async t=>{
    const {f,c,final}=await readThenEnd(t);
    assert.deepEqual(await c.respond([['toolu_same','spiralmesh_save_file',{path:'source.js',content:'original'}]]),[{status:'saved'}]);
    final();
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  },'uncertain',claudeModel,'stop'],
  // An approved call that never ran leaves what the turn did unknown: a call the client dropped after its PreToolUse hook
  // approved it, or one that tool() refused. Each call's row is in the transcript, served by the approved model, and the
  // final reply ends with end_turn (the adversarial review's S1 to S4; a4f8782 ended each uncertain).
  ['an approved decline never ran',async t=>{
    const {f,s,c,final}=await readThenEnd(t);
    await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_decline',tool_input:{},tool_use_id:'toolu_decline'});
    s.append(...s.response([s.use('toolu_decline','spiralmesh_decline',{})]),s.result('toolu_decline'));
    final();
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  },'uncertain',claudeModel,'stop'],
  ['tool() refused a decline that carried an argument',async t=>{
    const {f,s,c,final}=await readThenEnd(t);
    await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_decline',tool_input:{reason:'x'},tool_use_id:'toolu_decline'});
    await assert.rejects(f.call('spiralmesh_decline',{reason:'x'},'toolu_decline'));
    s.append(...s.response([s.use('toolu_decline','spiralmesh_decline',{reason:'x'})]),s.result('toolu_decline'));
    final();
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  },'uncertain',claudeModel,'stop'],
  ['an approved save never ran',async t=>{
    const {f,s,c,final}=await readThenEnd(t);
    const edit={path:'source.js',content:'changed\n'};
    await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:edit,tool_use_id:'toolu_save'});
    s.append(...s.response([s.use('toolu_save','spiralmesh_save_file',edit)]),s.result('toolu_save'));
    final();
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  },'uncertain',claudeModel,'stop'],
  ['tool() refused a save outside the editable files',async t=>{
    const {f,s,c,final}=await readThenEnd(t);
    const edit={path:'README',content:'changed\n'};
    await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_save_file',tool_input:edit,tool_use_id:'toolu_save'});
    await assert.rejects(f.call('spiralmesh_save_file',edit,'toolu_save'));
    s.append(...s.response([s.use('toolu_save','spiralmesh_save_file',edit)]),s.result('toolu_save'));
    final();
    assert.deepEqual(await c.send('Stop'),{});
    return f;
  },'uncertain',claudeModel,'stop']
])test('a read-only turn stays as before when '+label+': '+kind,{timeout:15000},async t=>{
  const f=await run(t);
  const {kind:actual,evidence,captured}=await f.done;
  assert.equal(actual,kind);assert.equal(evidence.model,model);
  assert.deepEqual(evidence.savedPaths,[]);assert.equal(evidence.decidedBy,decidedBy);
  assert.equal(captured.files['source.js'],'original');assert.equal(f.consistent()['source.js'],'original');
});

// The path is the audit's own when its read decides: a publication that fails there, an exit audit that shows another
// model's row, a PreToolUse while a decline waits, and a StopFailure whose audit is refused.
test('a working copy that changed after an unbound save is not published from the rows before an unapproved row, and Stop decides',async t=>{
  const {f,s,send,saving}=await writeOrder(t);
  fs.writeFileSync(path.join(f.directory,'source.js'),'changed outside the call\n');
  saving();
  s.append(...s.response([{type:'text',text:'private answer'}],'end_turn',{model:'unapproved-model'}));
  assert.deepEqual(await send('Stop'),{});
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(evidence.decidedBy,'stop');
  assert.equal(captured.files['source.js'],'original');assert.equal(f.consistent()['source.js'],'original');
});

test('a client that exits after another model served the saving row is decided by the exit audit: uncertain, no model',async t=>{
  const {f,s,edit,saving}=await writeOrder(t);
  saving(s.response([s.use('toolu_save','spiralmesh_save_file',edit)],'tool_use',{model:'unapproved-model'}));
  f.exit(true);
  const {kind,evidence,captured}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(evidence.decidedBy,'exit_audit');
  assert.equal(captured.files['source.js'],'original');
});

test('a PreToolUse while a decline waits, whose audit shows another model served the decline, ends the attempt there',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_decline',tool_input:{},tool_use_id:'toolu_decline'});
  assert.deepEqual(await f.call('spiralmesh_decline',{},'toolu_decline'),{status:'declined'});
  s.append(...s.response([s.use('toolu_decline','spiralmesh_decline',{})],'tool_use',{model:'unapproved-model'}),s.result('toolu_decline'));
  assert.deepEqual(await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_after'}),closedAnswer);
  const {kind,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(evidence.decidedBy,'pretooluse');
});

test('a StopFailure whose audit shows another model\'s row ends the attempt uncertain there, with no classification',async t=>{
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  await c.respond([['toolu_read','spiralmesh_read_task',{}]],{model:'unapproved-model'});
  s.apiError();
  assert.deepEqual(await c.send('StopFailure',{error:'rate_limit'}),{});
  const {kind,evidence}=await f.done;
  assert.equal(kind,'uncertain');assert.equal(evidence.model,null);assert.equal(evidence.decidedBy,'stop_failure');
});

// Codex's beta.7 recheck (offline replay ProviderRefusal on 284b62d, rows 26 to 33): Claude Code 2.1.332
// answered a refused reply with one automatic retry, recorded the second refusal and a notice that no fallback model is
// used, then wrote its own error row for that refusal (stop reason refusal, refusedMessageId naming the refused reply) and
// sent StopFailure with error invalid_request. beta.7 recorded uncertain. The refusal is now reported as a refusal, and
// only when the audit shows exactly that: the adversarial review of a6a03f5 showed that an error row of any other failure,
// for example a retry that failed for another reason, must not count.
// The client's own error row for a refusal, as in replay row 33.
const refusalError=(s,refusedMessageId,{stop='refusal',content=[{type:'text',text:'API Error'}]}={})=>s.append({...s.base,
  type:'assistant',isApiErrorMessage:true,error:'invalid_request',refusedMessageId,refusingModel:claudeModel,
  message:{role:'assistant',model:'<synthetic>',stop_reason:stop,content}});
// The client's automatic retry after a first refusal, as in replay rows 27 and 28.
const refusalRetry=(s,refusedMessageId)=>s.append({...s.base,type:'system',subtype:'informational',isMeta:false,content:'private notice'},
  {...s.base,type:'user',isMeta:true,refusalRetry:true,refusedMessageId,message:{role:'user',content:'private retry note'}});
// The client's notice that no fallback model is used, as in replay row 32.
const noFallback=s=>s.append({...s.base,type:'system',subtype:'model_refusal_no_fallback',isMeta:false,content:'private notice'});
// A refused reply of the approved model (or of row.model); returns its message id.
const refusalRows=(s,row={})=>{
  const rows=s.response([{type:'thinking',thinking:'private reasoning'},{type:'text',text:'private refusal'}],'refusal',row);
  s.append(...rows);
  return rows[0].message.id;
};

test("the transcript audit records a wrapped refusal only when the client's own error rows for that refusal follow it",t=>{
  const s=session(t);
  const read=[['toolu_a',toolKey('spiralmesh_read_task',{})]];
  s.prompt();
  s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})]),s.result('toolu_a'));
  const first=refusalRows(s);
  refusalRetry(s,first);
  const second=refusalRows(s);
  noFallback(s);
  assert.deepEqual(transcriptAudit(s.file,s.binding),{complete:true,rows:5,unapproved:0,last:'refusal',calls:read});
  refusalError(s,second);
  const audit=transcriptAudit(s.file,s.binding);
  assert.deepEqual(audit,{complete:true,rows:5,unapproved:0,last:'api_error',wrappedStop:'refusal',calls:read});
  assert.doesNotMatch(JSON.stringify(audit),/private/);
  // Another failure's error row after it leaves no wrapped refusal.
  s.apiError();
  assert.deepEqual(transcriptAudit(s.file,s.binding),{complete:true,rows:5,unapproved:0,last:'api_error',calls:read});
});

for(const [label,arrange] of [
  ['an error row that names another reply',s=>{refusalRows(s);refusalError(s,'msg_other');}],
  ['an error row of another failure after the refusal',s=>{refusalRows(s);s.apiError();}],
  ['an error row that does not repeat the refusal',s=>{refusalError(s,refusalRows(s),{stop:'stop_sequence'});}],
  ['an error row naming a reply that ended normally',s=>{
    const rows=s.response([{type:'text',text:'private answer'}],'end_turn');s.append(...rows);refusalError(s,rows[0].message.id);}],
  ['an error row before any reply of the approved model',s=>{refusalError(s,'msg_none');}]
])test('the transcript audit records no wrapped refusal for '+label,t=>{
  const s=session(t);
  s.prompt();arrange(s);
  const audit=transcriptAudit(s.file,s.binding);
  assert.deepEqual([audit.unapproved,audit.last,'wrappedStop' in audit],[0,'api_error',false]);
});

test('an error row that carries more than text is unapproved and records no wrapped refusal',t=>{
  const s=session(t);
  s.prompt();
  refusalError(s,refusalRows(s),{content:[{type:'thinking',thinking:'x'}]});
  const audit=transcriptAudit(s.file,s.binding);
  assert.equal(audit.unapproved,1);assert.equal('wrappedStop' in audit,false);
});

async function refusedTurn(t,{read=true}={}) {
  const f=await fixture(t);
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  s.prompt();
  if(read)await c.respond([['toolu_read','spiralmesh_read_task',{}]]);
  return {f,s,c,refuse:(row={})=>refusalRows(s,row)};
}

for(const read of [true,false])
  test('a refusal that Claude Code wraps in its own error row and ends with StopFailure is reported as a refusal'+
      (read?' (the recorded shape: a retry, a second refusal, the notice and the error row)':', also before any call'),async t=>{
    const {f,s,c,refuse}=await refusedTurn(t,{read});
    let refused=refuse();
    if(read){refusalRetry(s,refused);refused=refuse();noFallback(s);}
    refusalError(s,refused);
    assert.deepEqual(await c.send('StopFailure',{error:'invalid_request'}),{});
    const {kind,evidence,captured}=await f.done;
    assert.deepEqual([kind,evidence.model,evidence.decidedBy,evidence.savedPaths],['safety_refusal',claudeModel,'stop_failure',[]]);
    assert.equal(captured.files['source.js'],'original');
  });

test('a wrapped refusal after a save that the same audit binds is reported as a refusal and keeps the saved edit',async t=>{
  const {f,s,c,refuse}=await refusedTurn(t);
  const edit={path:'source.js',content:'saved before the refusal\n'};
  assert.deepEqual(await c.respond([['toolu_save','spiralmesh_save_file',edit]]),[{status:'saved'}]);
  refusalError(s,refuse());
  assert.deepEqual(await c.send('StopFailure',{error:'invalid_request'}),{});
  const {kind,evidence,captured}=await f.done;
  assert.deepEqual([kind,evidence.model,evidence.decidedBy,evidence.savedPaths],['safety_refusal',claudeModel,'stop_failure',['source.js']]);
  assert.equal(captured.files['source.js'],edit.content);
});

// StopFailure is not preceded by a flush. Its read waits, within its budget, for the client's own API error row to be the
// last one, so a refused reply's row written before that row is not read alone (which would leave the turn uncertain).
test('a StopFailure read waits for the client error row, so a refusal written before it is still reported as a refusal',{timeout:15000},async t=>{
  const {f,s,c,refuse}=await refusedTurn(t);
  const refused=refuse();
  const failure=c.send('StopFailure',{error:'invalid_request'});
  await wait(300);
  assert.equal(f.finished(),false,'the StopFailure read returned before the client error row');
  refusalError(s,refused);
  assert.deepEqual(await failure,{});
  const {kind,evidence}=await f.done;
  assert.deepEqual([kind,evidence.model,evidence.decidedBy],['safety_refusal',claudeModel,'stop_failure']);
});

for(const [label,arrange,error,expected,model] of [
  ['a retry after the refusal failed for another reason (review of a6a03f5, P1)',async({s,refuse})=>{
    refusalRetry(s,refuse());s.apiError();},'server_error','uncertain',claudeModel],
  ['the error row names the refusal but the failure is not an invalid request',async({s,refuse})=>{refusalError(s,refuse());},
    'server_error','uncertain',claudeModel],
  ['the error row names another reply',async({s,refuse})=>{refuse();refusalError(s,'msg_other');},'invalid_request','uncertain',claudeModel],
  ['the approved model ended its reply normally before the error row',async({s})=>{
    s.append(...s.response([{type:'text',text:'private answer'}],'end_turn'));s.apiError();},'invalid_request','uncertain',claudeModel],
  ['a refused reply was followed by a reply that ended normally',async({s,refuse})=>{
    const id=refuse();s.append(...s.response([{type:'text',text:'private answer'}],'end_turn'));refusalError(s,id);},
    'invalid_request','uncertain',claudeModel],
  ['another model served the refusal',async({s,refuse})=>{refusalError(s,refuse({model:'unapproved-model'}));},'invalid_request','uncertain',null],
  ['the error row carries more than text',async({s,refuse})=>{refusalError(s,refuse(),{content:[{type:'thinking',thinking:'x'}]});},
    'invalid_request','uncertain',null],
  ['no error row follows the refusal',async({refuse})=>{refuse();},'invalid_request','uncertain',claudeModel],
  ['a call its hook approved never ran',async({s,c,refuse})=>{
    await c.send('PreToolUse',{tool_name:'mcp__spiralmesh__spiralmesh_read_task',tool_input:{},tool_use_id:'toolu_dropped'});
    s.append(...s.response([s.use('toolu_dropped','spiralmesh_read_task',{})]));
    refusalError(s,refuse());},'invalid_request','uncertain',claudeModel],
  ['the failure is a rate limit',async({s,refuse})=>{refusalError(s,refuse());},'rate_limit','rate_limited',claudeModel],
  ['the failure is a sign-in error',async({s,refuse})=>{refusalError(s,refuse());},'authentication_failed','auth_failed',claudeModel]
])test('a StopFailure keeps its own classification when '+label,async t=>{
  const turn=await refusedTurn(t);
  await arrange(turn);
  assert.deepEqual(await turn.c.send('StopFailure',{error}),{});
  const {kind,evidence}=await turn.f.done;
  assert.deepEqual([kind,evidence.model,evidence.decidedBy],[expected,model,'stop_failure']);
});

test('a wrapped refusal is not reported when an approved row holds a call that no hook reported (review of a6a03f5, P4)',async t=>{
  const {f,s,c,refuse}=await refusedTurn(t,{read:false});
  s.append(...s.response([s.use('toolu_unreported','spiralmesh_read_task',{})]));
  refusalError(s,refuse());
  assert.deepEqual(await c.send('StopFailure',{error:'invalid_request'}),{});
  const {kind,evidence}=await f.done;
  assert.deepEqual([kind,evidence.decidedBy],['uncertain','stop_failure']);
});

test('a wrapped refusal is not reported when the session start was never seen (review of a6a03f5, P11)',async t=>{
  const f=await fixture(t,{start:false});
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const c=client(f,s);
  await f.list();
  await f.hook({event:'UserPromptSubmit',approvedPrompt:true});
  s.prompt();
  refusalError(s,refusalRows(s));
  assert.deepEqual(await c.send('StopFailure',{error:'invalid_request'}),{});
  const {kind,evidence}=await f.done;
  assert.deepEqual([kind,evidence.decidedBy],['uncertain','stop_failure']);
});

for(const [label,transcript] of [
  ['on a last row other than the error row',{complete:true,rows:1,unapproved:0,last:'end_turn',wrappedStop:'refusal',calls:[]}],
  ['with no approved row',{complete:true,rows:0,unapproved:0,last:'api_error',wrappedStop:'refusal',calls:[]}],
  ['naming the error row itself',{complete:true,rows:1,unapproved:0,last:'api_error',wrappedStop:'api_error',calls:[]}],
  ['naming another stop reason',{complete:true,rows:1,unapproved:0,last:'api_error',wrappedStop:'end_turn',calls:[]}]
])test('a StopFailure audit whose wrapped stop is malformed '+label+' is refused: uncertain, naming no model',async t=>{
  const f=await fixture(t);
  assert.deepEqual(await f.hook({event:'StopFailure',error:'invalid_request',transcript}),{});
  const {kind,evidence}=await f.done;
  assert.deepEqual([kind,evidence.model,evidence.decidedBy],['uncertain',null,'stop_failure']);
});

// beta.9 (Claude Code on every built-in sign-in). Right before the launch the supervisor checks the sign-in again with the
// Start's choice; the session gets exactly the environment and the helper commands that check used, and the session
// settings file holds the helper commands only, never an env value from Claude Code's user settings.
test('the launch-time check runs with the Start\'s choice, and the session gets its environment and helper commands with no env value on disk',async t=>{
  const secret='synthetic-credential-value-0123456789';
  const helpers={apiKeyHelper:'synthetic helper command',awsAuthRefresh:'synthetic refresh command'};
  const f=await fixture(t,{launchEnv:{ANTHROPIC_AUTH_TOKEN:secret,PATH:'synthetic path'},helpers});
  // Two readings, before the launch claim and right before the launch, each with the plan choice and no key supplier.
  assert.deepEqual(f.checks,[{choice:'plan'},{choice:'plan'}],'the plan choice passes no key supplier');
  assert.deepEqual(f.launched['env'],{ANTHROPIC_AUTH_TOKEN:secret,PATH:'synthetic path'});
  const control=path.dirname(f.hookFile);
  const settings=JSON.parse(fs.readFileSync(f.launched.args[f.launched.args.indexOf('--settings')+1],'utf8'));
  assert.deepEqual(Object.keys(settings).filter(key=>/Helper|Refresh|Export/.test(key)),['apiKeyHelper','awsAuthRefresh']);
  assert.deepEqual([settings.apiKeyHelper,settings.awsAuthRefresh],[helpers.apiKeyHelper,helpers.awsAuthRefresh]);
  assert.deepEqual(settings['env'],{...sessionEnv,MCP_CONNECT_TIMEOUT_MS:'10000',ENABLE_TOOL_SEARCH:'false'});
  for (const name of fs.readdirSync(control)) assert.equal(fs.readFileSync(path.join(control,name),'utf8').includes(secret),false,name);
  // The hook binding names the approved sign-in's provider, and the launch record and the evidence name the sign-in.
  assert.equal(JSON.parse(fs.readFileSync(f.hookFile,'utf8')).provider,'firstParty');
  assert.deepEqual(f.claims,[planSignIn]);
  await f.stop();
  const {kind,evidence}=await f.done;
  assert.equal(kind,'cancelled');
  assert.deepEqual(evidence.signIn,planSignIn);
  assert.equal(JSON.stringify(evidence).includes(secret),false);
});

test('the API key choice passes its key supplier to the launch-time check, and the evidence names the key SPIRALMESH supplied',async t=>{
  const signIn=claudeSignIn('spiralmesh_key','firstParty');
  // The check puts the supplied key into the environment it returns (src/native-claude-setup.js inspectClaude).
  const key='synthetic-typed-key-0123456789';
  const apiKey=async()=>key;
  const f=await fixture(t,{signIn,choice:'api_key',apiKey,launchEnv:{ANTHROPIC_API_KEY:key,PATH:'synthetic path'}});
  // Both readings, before the launch claim and right before the launch, get the choice and the key supplier.
  assert.equal(f.checks.length,2);
  for (const check of f.checks) assert.deepEqual([check.choice,check.apiKey],['api_key',apiKey]);
  assert.deepEqual(f.claims,[signIn]);
  // The session gets the key only through its environment: no control file and no evidence holds it.
  assert.equal(f.launched['env'].ANTHROPIC_API_KEY===key,true);
  const control=path.dirname(f.hookFile);
  for (const name of fs.readdirSync(control)) assert.equal(fs.readFileSync(path.join(control,name),'utf8').includes(key),false,name);
  await f.stop();
  const {evidence}=await f.done;
  assert.deepEqual(evidence.signIn,signIn);
  assert.equal(JSON.stringify(evidence).includes(key),false);
});

// The launch stops before its claim, so nothing was launched and no result is reported: the Start can be pressed again.
async function launchCheck(t,{result,approvedSignIn=planSignIn,signInChoice='plan',launchEnv={}}) {
  const base=temp(t),files={'source.js':'original','spiralmesh-project.json':'{"commands":[]}'};
  const attempt=new AttemptFiles(base),ids={jobId:'j',attemptId:'a'};
  const {directory}=attempt.prepare({...ids,files,writablePaths:['source.js']});
  const input=fs.mkdtempSync(path.join(base,'input-'));
  const seen={claims:0,launches:0,interrupts:0};
  const configDir=process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR=path.join(base,'cfg');
  try {
    const controller=superviseClaude({directory:input,saveDirectory:directory,project:{request:'Update source.js',files},editableFiles:['source.js'],
      baselineRun:{results:[]},assertAuthority(){},onSaved(){},onInterrupt(){seen.interrupts++;},maxRuntimeMs:30000,
      claimLaunch:async()=>{seen.claims++;},approvedSignIn,signInChoice,verify:async()=>({result,env:launchEnv,helpers:{}}),executable:async()=>'mock.exe',
      launch(){seen.launches++;return {stop:async()=>({writerStopped:true,writesSettled:true,commandsSettled:true})};}});
    seen.error=await controller.started.then(()=>null,error=>error.message);
    if(!seen.error)await controller.stop();
  } finally {
    if(configDir===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=configDir;
  }
  return seen;
}
const reportedSignIn=signIn=>({available:true,signedIn:true,signIn});
const bedrockSignIn=claudeSignIn('third_party','bedrock'),vertexSignIn=claudeSignIn('third_party','vertex');
for (const [label,options,code] of [
  ['Claude Code is no longer signed in',{result:{available:true,signedIn:false,signIn:null}},'CLAUDE_SIGN_IN_REQUIRED'],
  ['the client is no longer the pinned one',{result:{available:false,signedIn:false}},'CLAUDE_SIGN_IN_REQUIRED'],
  ['the check reports no sign-in record',{result:{available:true,signedIn:true}},'CLAUDE_SIGN_IN_REQUIRED'],
  ['the check reports a malformed sign-in record',{result:reportedSignIn({...planSignIn,billing:'per_use'})},'CLAUDE_SIGN_IN_REQUIRED'],
  ['the check refuses the approved sign-in itself',{result:{available:true,signedIn:false,code:'CLAUDE_SIGN_IN_MISMATCH',signIn:planSignIn}},'CLAUDE_SIGN_IN_REQUIRED'],
  // beta.9 fix review: a check that could not observe the sign-in at all keeps a cause of its own.
  ['the check could not read the status of the approved sign-in',{result:{available:true,signedIn:false,code:'CLAUDE_STATUS_UNREADABLE',signIn:planSignIn}},'CLAUDE_SIGN_IN_UNCONFIRMED'],
  ['the check could not read the user settings of Claude Code',{result:{available:true,signedIn:false,code:'CLAUDE_SETTINGS_UNREADABLE'}},'CLAUDE_SIGN_IN_UNCONFIRMED'],
  ['the check found no pinned client',{result:{available:false,signedIn:false,code:'CLAUDE_CLIENT_REQUIRED'}},'CLAUDE_SIGN_IN_UNCONFIRMED'],
  ['the check found a routing setting',{result:{available:true,signedIn:false,code:'CLAUDE_ROUTING_OVERRIDE'}},'CLAUDE_SIGN_IN_UNCONFIRMED'],
  // beta.10 phase 1: a Claude plan token that has appeared in Claude Code's user settings keeps its own code at the launch too.
  ['the check found a Claude plan token in the user settings of Claude Code',{result:{available:true,signedIn:false,code:'CLAUDE_PLAN_TOKEN_IN_SETTINGS'}},
    'CLAUDE_PLAN_TOKEN_IN_SETTINGS'],
  ['the check carries no launch environment',{result:reportedSignIn(planSignIn),launchEnv:null},'CLAUDE_SIGN_IN_REQUIRED'],
  // Another kind than the approved one is a changed sign-in, whether the check still reports it signed in or refuses it
  // because it no longer fits the choice (the check names what Claude Code reports either way).
  ['the check reports another kind that does not fit the choice',{result:reportedSignIn(claudeSignIn('api_key_env','firstParty'))},'CLAUDE_SIGN_IN_CHANGED'],
  ['the check refuses another kind as a mismatch with the choice',{result:{available:true,signedIn:false,code:'CLAUDE_SIGN_IN_MISMATCH',
    signIn:claudeSignIn('third_party','foundry')}},'CLAUDE_SIGN_IN_CHANGED'],
  ['the provider changed',{result:reportedSignIn(vertexSignIn),approvedSignIn:bedrockSignIn,signInChoice:'other'},'CLAUDE_SIGN_IN_CHANGED'],
  // Bedrock and Mantle are both billed by Amazon Web Services but serve different model ids: still a changed sign-in.
  ['the provider changed under the same biller',{result:reportedSignIn(claudeSignIn('third_party','mantle')),approvedSignIn:bedrockSignIn,signInChoice:'other'},
    'CLAUDE_SIGN_IN_CHANGED'],
  ['the kind changed',{result:reportedSignIn(claudeSignIn('bearer_token','firstParty')),approvedSignIn:claudeSignIn('key_helper','firstParty'),
    signInChoice:'other'},'CLAUDE_SIGN_IN_CHANGED'],
  ['an API key set outside SPIRALMESH replaced a Console login',{result:reportedSignIn(claudeSignIn('api_key_env','firstParty')),
    approvedSignIn:claudeSignIn('console_login','firstParty'),signInChoice:'other'},'CLAUDE_SIGN_IN_CHANGED'],
])test('the launch stops with '+code+' before any claim or launch when '+label,async t=>{
  assert.deepEqual(await launchCheck(t,options),{claims:0,launches:0,interrupts:0,error:code});
});

// beta.9 source review: the same kind and biller are not enough. A plan token in place of a plan login, another plan tier
// and a saved Console login in place of a key helper can each bill another account, so each is a changed sign-in.
test('the launch stops before any claim when the plan login, the plan tier or the credential source changed, and goes ahead when the sign-in is unchanged',async t=>{
  for (const options of [{result:reportedSignIn(claudeSignIn('setup_token','firstParty'))},{result:reportedSignIn(claudeSignIn('claude_login','firstParty','team'))},
      {result:reportedSignIn(claudeSignIn('console_login','firstParty')),approvedSignIn:claudeSignIn('key_helper','firstParty'),signInChoice:'other'}])
    assert.deepEqual(await launchCheck(t,options),{claims:0,launches:0,interrupts:0,error:'CLAUDE_SIGN_IN_CHANGED'},JSON.stringify(options.result.signIn));
  for (const options of [{result:reportedSignIn(planSignIn)},{result:reportedSignIn(bedrockSignIn),approvedSignIn:bedrockSignIn,signInChoice:'other'}])
    assert.deepEqual(await launchCheck(t,options),{claims:1,launches:1,interrupts:1,error:null},JSON.stringify(options.result.signIn));
});

test('the supervisor needs an approved sign-in that fits a known choice, and a key supplier exactly for the API key choice',()=>{
  const scope={assertAuthority(){}};
  const key=async()=>'synthetic-key';
  for (const options of [{},{approvedSignIn:null},{approvedSignIn:{...planSignIn,via:'other'}},{approvedSignIn:planSignIn,signInChoice:'api_key',apiKey:key},
      {approvedSignIn:planSignIn,signInChoice:'nothing'},{approvedSignIn:claudeSignIn('spiralmesh_key','firstParty'),signInChoice:'api_key'},
      {approvedSignIn:planSignIn,apiKey:key},{approvedSignIn:bedrockSignIn,signInChoice:'plan'}])
    assert.throws(()=>superviseClaude({...scope,...options}),/NATIVE_SCOPE/,JSON.stringify(options));
});

test('the session settings take only the four sign-in helper commands, and the hook binding only a known provider',t=>{
  const dir=temp(t);
  const channel={assignment:type=>({type,port:1,ticket:'t'})};
  const config=nativeClaude.claudeConfiguration(dir,randomUUID(),dir,channel,{provider:'bedrock',helpers:{gcpAuthRefresh:'synthetic',awsCredentialExport:'synthetic'}});
  const settings=JSON.parse(fs.readFileSync(config.args[config.args.indexOf('--settings')+1],'utf8'));
  assert.deepEqual([settings.awsCredentialExport,settings.gcpAuthRefresh,settings.apiKeyHelper],['synthetic','synthetic',undefined]);
  assert.equal(JSON.parse(fs.readFileSync(config.tickets[1],'utf8')).provider,'bedrock');
  for (const [index,options] of [{provider:'unknown'},{helpers:{['e'+'nv']:{}}},{helpers:{apiKeyHelper:''}},{helpers:{apiKeyHelper:1}},{helpers:[]},{provider:'__proto__'}].entries())
    assert.throws(()=>nativeClaude.claudeConfiguration(fs.mkdtempSync(path.join(dir,'c'+index+'-')),randomUUID(),dir,channel,options),/NATIVE_SCOPE/,JSON.stringify(options));
});

// The served models per provider (src/native-claude-contract.js claudeServedModels): Bedrock and Mantle serve the approved
// model under their own ids, Bedrock under every region prefix of Claude Code 2.1.332 (beta.10 phase 1; beta.9 took us.
// alone). A session on a provider starts with one of that provider's ids and its rows carry one; the evidence names the
// canonical model. An id from another provider, any other id, and every id under a provider outside the table, is refused.
test('each provider\'s served model ids open the session and approve its rows; another provider\'s id does not',async t=>{
  const {claudeServedModels,claudeBedrockRegionPrefixes}=await import('../src/native-claude-contract.js');
  assert.deepEqual([...claudeBedrockRegionPrefixes],['us','eu','apac','jp','au','us-gov','global']);
  assert.deepEqual(Object.fromEntries(Object.entries(claudeServedModels).map(([provider,ids])=>[provider,[...ids]])),
    {firstParty:[claudeModel],vertex:[claudeModel],foundry:[claudeModel],anthropicAws:[claudeModel],anthropicGoogleCloud:[claudeModel],
      gateway:[claudeModel],bedrock:['us','eu','apac','jp','au','us-gov','global'].map(prefix=>prefix+'.anthropic.'+claudeModel),
      mantle:['anthropic.'+claudeModel]});
  assert.ok(Object.isFrozen(claudeServedModels) && Object.values(claudeServedModels).every(Object.isFrozen));
  // A null id stands for a row or a start that names no model: no provider, the unknown one included, approves it. The
  // others are a prefix Claude Code does not use, a prefix in another case, a region in place of a prefix, the catalog's
  // fallback model under a served prefix, a versioned id under a served prefix, and a prefix with no dot.
  const ids=[...new Set(Object.values(claudeServedModels).flat()),'ca.anthropic.'+claudeModel,'US.anthropic.'+claudeModel,
    'us-east-1.anthropic.'+claudeModel,'us.anthropic.claude-sonnet-5','global.anthropic.'+claudeModel+'-v1:0','usanthropic.'+claudeModel,null];
  for (const provider of [...Object.keys(claudeServedModels),'unknown']) {
    const served=claudeServedModels[provider] ?? [];
    for (const id of ids) {
      const approved=served.includes(id);
      const s=session(t);
      const binding={...s.binding,provider};
      const start=await sanitizeClaudeEvent(s.raw('SessionStart',{source:'startup',model:id}),binding);
      assert.equal(start.selectedModel,approved?claudeModel:null,provider+' '+id);
      s.prompt();
      s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})],'tool_use',{model:id,usage:{iterations:[{type:'message',model:id}]}}));
      const audit=transcriptAudit(s.file,binding);
      assert.deepEqual([audit.rows,audit.unapproved],approved?[1,0]:[0,1],provider+' '+id);
    }
  }
  // A Bedrock row whose usage step names another id is unapproved, also a step under another region prefix than its row's;
  // a binding without a provider is first party.
  for (const step of [claudeModel,'eu.anthropic.'+claudeModel]) {
    const s=session(t);
    s.prompt();
    s.append(...s.response([{type:'text',text:'x'}],'end_turn',{model:'us.anthropic.'+claudeModel,usage:{iterations:[{type:'message',model:step}]}}));
    assert.equal(transcriptAudit(s.file,{...s.binding,provider:'bedrock'}).unapproved,1,step);
  }
  const s=session(t);
  assert.equal((await sanitizeClaudeEvent(s.raw('SessionStart',{source:'startup',model:claudeModel}),s.binding)).selectedModel,claudeModel);
  // Rows of one Bedrock session under two region prefixes (Claude Code can move from its region's prefix to one the account's
  // inference profiles offer) are each approved.
  s.prompt();
  s.append(...s.response([s.use('toolu_a','spiralmesh_read_task',{})],'tool_use',{model:'us.anthropic.'+claudeModel}),
    ...s.response([{type:'text',text:'x'}],'end_turn',{model:'global.anthropic.'+claudeModel}));
  assert.deepEqual(transcriptAudit(s.file,{...s.binding,provider:'bedrock'}),{complete:true,rows:2,unapproved:0,last:'end_turn',
    calls:[['toolu_a',toolKey('spiralmesh_read_task',{})]]});
});

test('each sign-in choice is met only by the sign-ins it names, and a malformed record meets none',async()=>{
  const {claudeSignInMatches,claudeSignInWays}=await import('../src/native-claude-contract.js');
  const met={plan:['claude_login','setup_token'],api_key:['spiralmesh_key'],
    other:['api_key_env','console_login','key_helper','anthropic_profile','bearer_token','third_party']};
  assert.deepEqual([...claudeSignInWays].sort(),Object.values(met).flat().sort(),'every way is named once');
  for (const via of claudeSignInWays) {
    const signIn=claudeSignIn(via,via==='third_party'?'bedrock':'firstParty');
    for (const choice of ['plan','api_key','other']) assert.equal(claudeSignInMatches(choice,signIn),met[choice].includes(via),choice+' '+via);
    for (const choice of [null,undefined,'','PLAN','apiKey']) assert.equal(claudeSignInMatches(choice,signIn),false,String(choice)+' '+via);
  }
  for (const forged of [{...planSignIn,kind:'api_key'},{...claudeSignIn('spiralmesh_key','firstParty'),billing:'plan'},null])
    for (const choice of ['plan','api_key','other']) assert.equal(claudeSignInMatches(choice,forged),false,choice+' '+JSON.stringify(forged));
});

test('Claude Code evidence keeps a sign-in only as a valid record, and stays valid without one',async()=>{
  const {claudeEvidence}=await import('../src/native-claude-contract.js');
  const raw={format:'spiralmesh.native-claude.v1',transport:'interactive-mcp-hooks',model:claudeModel,modelProvider:'anthropic_subscription',
    sessionId:randomUUID(),turnId:null,savedPaths:[],explicitCheckpoints:0,explicitFinals:0,providerRetries:null,turnUsage:null,
    providerCharges:'unobserved',decidedBy:'stop'};
  assert.deepEqual(claudeEvidence(raw,['source.js']),raw);
  for (const signIn of [planSignIn,claudeSignIn('third_party','mantle'),claudeSignIn('bearer_token','firstParty'),claudeSignIn('spiralmesh_key','firstParty')])
    assert.deepEqual(claudeEvidence({...raw,signIn},['source.js']),{...raw,signIn},signIn.via);
  for (const signIn of [null,'plan',[],{...planSignIn,plan:'starter'},{...planSignIn,extra:1},{...planSignIn,biller:'aws'},{...planSignIn,via:'third_party'}])
    assert.equal(claudeEvidence({...raw,signIn},['source.js']),null,JSON.stringify(signIn));
});

test('a Bedrock session that starts with its own served id completes, and the evidence names the canonical model and the sign-in',async t=>{
  const signIn=claudeSignIn('third_party','bedrock');
  const f=await fixture(t,{signIn,choice:'other',start:false});
  const binding=JSON.parse(fs.readFileSync(f.hookFile,'utf8'));
  assert.equal(binding.provider,'bedrock');
  const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
  const starting=f.hook(await sanitizeClaudeEvent(s.raw('SessionStart',{source:'startup',model:'us.anthropic.'+claudeModel}),binding));
  await f.list();await starting;
  await f.hook({event:'UserPromptSubmit',approvedPrompt:true});
  await f.approve('spiralmesh_read_task');
  await f.call('spiralmesh_read_task');
  await f.approve('spiralmesh_save_file',{path:'source.js',content:'changed'});
  await f.call('spiralmesh_save_file',{path:'source.js',content:'changed'});
  assert.deepEqual(await f.hook({event:'Stop',stopReason:'end_turn',transcript:f.audit('end_turn')}),{});
  const {kind,evidence}=await f.done;
  assert.equal(kind,'completed');
  assert.deepEqual([evidence.model,evidence.modelProvider,evidence.signIn],[claudeModel,'anthropic_subscription',signIn]);
});

// beta.10 phase 1: a Bedrock or Mantle session opens under any id its provider serves the approved model under, Bedrock's
// under every region prefix. One whose start names another id (another model, the fallback model, another provider's id, a
// prefix Claude Code does not use) ends uncertain at its start, before the prompt, names no model and keeps nothing.
test('a Bedrock or Mantle session opens under each id its provider serves, and one that names another id ends uncertain at its start',{timeout:90000},async t=>{
  const {claudeServedModels}=await import('../src/native-claude-contract.js');
  for (const [provider,id,opens] of [...claudeServedModels.bedrock.map(id=>['bedrock',id,true]),['mantle','anthropic.'+claudeModel,true],
      ['bedrock',claudeModel,false],['bedrock','anthropic.'+claudeModel,false],['bedrock','us.anthropic.claude-sonnet-5',false],
      ['bedrock','ca.anthropic.'+claudeModel,false],['mantle','us.anthropic.'+claudeModel,false],['mantle',claudeModel,false]]) {
    const signIn=claudeSignIn('third_party',provider);
    const f=await fixture(t,{signIn,choice:'other',start:false});
    const binding=JSON.parse(fs.readFileSync(f.hookFile,'utf8'));
    assert.equal(binding.provider,provider);
    const s=session(t,{sessionId:f.sessionId,directory:f.input,projects:f.projects});
    const event=await sanitizeClaudeEvent(s.raw('SessionStart',{source:'startup',model:id}),binding);
    assert.equal(event.selectedModel,opens?claudeModel:null,provider+' '+id);
    const starting=f.hook(event);
    starting.catch(()=>{});
    if(opens) {
      await f.list();
      assert.deepEqual(await starting,{},provider+' '+id);
      await f.hook({event:'UserPromptSubmit',approvedPrompt:true});
      await f.approve('spiralmesh_read_task');
      await f.call('spiralmesh_read_task');
      await f.approve('spiralmesh_save_file',{path:'source.js',content:'changed'});
      await f.call('spiralmesh_save_file',{path:'source.js',content:'changed'});
      assert.deepEqual(await f.hook({event:'Stop',stopReason:'end_turn',transcript:f.audit('end_turn')}),{});
      const {kind,evidence}=await f.done;
      assert.deepEqual([kind,evidence.model,evidence.signIn],['completed',claudeModel,signIn],provider+' '+id);
    } else {
      await assert.rejects(starting,undefined,provider+' '+id);
      // The fixed prompt then finds the attempt closed.
      await assert.rejects(f.hook({event:'UserPromptSubmit',approvedPrompt:true}));
      const {kind,evidence}=await f.done;
      assert.deepEqual([kind,evidence.decidedBy,evidence.model,evidence.savedPaths,f.consistent()['source.js']],
        ['uncertain','startup',null,[],'original'],provider+' '+id);
    }
  }
});

// beta.9: on a card made with the sign-in choice the Start passes the choice whose billing the person acknowledged at that
// Start, and the evidence names it beside the reported sign-in; a card made before the choice passes none.
test('the evidence names the acknowledged choice beside the reported sign-in, and only when the Start passed one',async t=>{
  for (const [choice,signIn,acknowledged] of [['plan',planSignIn,'plan'],['other',claudeSignIn('third_party','bedrock'),'other'],['plan',planSignIn,undefined]]) {
    const f=await fixture(t,{signIn,choice,acknowledged});
    assert.deepEqual(f.claims,[signIn],'the launch record gets the reported sign-in; the Start service adds the acknowledged choice');
    await f.stop();
    const {evidence}=await f.done;
    assert.deepEqual([evidence.signIn,evidence.billingAcknowledged,Object.hasOwn(evidence,'billingAcknowledged')],[signIn,acknowledged,acknowledged!==undefined],
      String(acknowledged));
  }
});

test('the supervisor refuses an acknowledged choice other than the Start\'s own choice',()=>{
  const scope={assertAuthority(){}};
  for (const [signInChoice,approvedSignIn,billingAcknowledged] of [['plan',planSignIn,'other'],['plan',planSignIn,'api_key'],['plan',planSignIn,null],
      ['plan',planSignIn,true],['other',claudeSignIn('third_party','bedrock'),'plan'],['plan',planSignIn,'PLAN']])
    assert.throws(()=>superviseClaude({...scope,approvedSignIn,signInChoice,billingAcknowledged}),/NATIVE_SCOPE/,String(billingAcknowledged));
});

test('Claude Code evidence keeps an acknowledged choice only beside a reported sign-in that fits it',async()=>{
  const {claudeEvidence}=await import('../src/native-claude-contract.js');
  const raw={format:'spiralmesh.native-claude.v1',transport:'interactive-mcp-hooks',model:claudeModel,modelProvider:'anthropic_subscription',
    sessionId:randomUUID(),turnId:null,savedPaths:[],explicitCheckpoints:0,explicitFinals:0,providerRetries:null,turnUsage:null,
    providerCharges:'unobserved',decidedBy:'stop'};
  const keySignIn=claudeSignIn('spiralmesh_key','firstParty'),bearer=claudeSignIn('bearer_token','firstParty');
  for (const [signIn,billingAcknowledged] of [[planSignIn,'plan'],[keySignIn,'api_key'],[bearer,'other'],[claudeSignIn('api_key_env','firstParty'),'other']])
    assert.deepEqual(claudeEvidence({...raw,signIn,billingAcknowledged},['source.js']),{...raw,signIn,billingAcknowledged},billingAcknowledged);
  for (const [signIn,billingAcknowledged] of [[undefined,'plan'],[planSignIn,'other'],[planSignIn,'api_key'],[keySignIn,'other'],[bearer,'plan'],
      [planSignIn,'PLAN'],[planSignIn,null],[planSignIn,true],[planSignIn,'']])
    assert.equal(claudeEvidence({...raw,...(signIn?{signIn}:{}),billingAcknowledged},['source.js']),null,JSON.stringify([signIn?.via,billingAcknowledged]));
});

test('a card made with the sign-in choice is a Claude Code card with exactly this release\'s rule',async()=>{
  const {claudeChoiceCard,claudeSignInRule}=await import('../src/native-claude-contract.js');
  assert.equal(claudeSignInRule,'chosen_at_each_start');
  const card={primaryProvider:'anthropic_subscription',primarySignIn:'chosen_at_each_start'};
  assert.equal(claudeChoiceCard(card),true);
  for (const policy of [{...card,primarySignIn:undefined},{...card,primarySignIn:'chosen_at_creation'},{...card,primaryProvider:'openai_chatgpt_plan'},{},null,undefined])
    assert.equal(claudeChoiceCard(policy),false,JSON.stringify(policy));
});
