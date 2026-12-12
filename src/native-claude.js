import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicNativeSave } from './native-save.js';
import { claudeTools,openClaudeChannel } from './claude-attempt-channel.js';
import { auditStops,claudePrompt,closedPreToolUse,toolKey,toolUseId } from './claude-native-event.js';
import { verifiedClaude,inspectClaude,claudeEnvironment,claudeHelperKeys,claudeLaunchEnvironment,claudeSessionEnv,isClaudePayerBinding } from './native-claude-setup.js';
import { claudeApiProviders,claudeModel,claudeProvider,claudeSource,claudeSignIn,claudeSignInChoices,claudeSignInMatches,
  sameClaudeSignIn,validClaudeSignIn } from './native-claude-contract.js';

const bin=name=>fileURLToPath(new URL('../bin/'+name,import.meta.url));
const invalid=()=>Error('NATIVE_SCOPE');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// The fixed values set in the session settings env and in the launch environment (src/native-claude-setup.js), exported
// here as well so that a replay harness launches with exactly these values.
export { claudeSessionEnv };
const sessionEnv=claudeSessionEnv;
// Every hook event the session registers. SessionStart pins the requested model; PreModelSwitch and PostModelSwitch
// (2.1.332 fires it after the session model changes for any cause: command, picker, sdk, auto or resume) end the attempt.
const claudeHookEvents=Object.freeze(['SessionStart','UserPromptSubmit','PreToolUse','Stop','StopFailure','SessionEnd',
  'PreModelSwitch','PostModelSwitch']);
// After the adapter lists its tools, the client still has to apply the list before it builds the first request.
const toolsApplyMs=250;
// SessionStart and UserPromptSubmit wait at most this long for that listing, well inside the 8 s hook timeout.
const toolsWaitMs=5000;
// The exit-time audit's child process is stopped after this long; the audit after Stop (settle) gets its wait on top.
const exitAuditMs=6000;
const stoppedUnknown={writerStopped:false,writesSettled:false,commandsSettled:false};
// A launch-time reading that could not observe the sign-in at all: its status, Claude Code's user settings, the client or a
// routing setting (src/native-claude-setup.js claudeReadinessCodes). A Claude plan token that has appeared in the env block
// of Claude Code's user settings since the Start's check is not one of them: it keeps its own code (admit below).
const unconfirmedReadings=Object.freeze(['CLAUDE_STATUS_UNREADABLE','CLAUDE_SETTINGS_UNREADABLE','CLAUDE_CLIENT_REQUIRED','CLAUDE_ROUTING_OVERRIDE']);
// Claude Code 2.1.333 and 2.1.335 (read as bytes, never run) warn that a Claude account login can end at any time in the
// 3 days before the expiry it reports as loginExpiresAt.
const loginEndWindowMs=3*24*60*60*1000;
const write=(dir,name,object)=>{
  const dest=path.join(dir,name);
  writeFileSync(dest,JSON.stringify(object),{flag:'wx',mode:0o600});
  return dest;
};
const names=new Set(claudeTools.map(t=>t.name));

export function classifyClaudeFailure(error,fullUntil,now=Date.now()) {
  if (error==='rate_limit')return fullUntil>now/1000?'quota_exhausted':'rate_limited';
  if (['authentication_failed','oauth_org_not_allowed','cloud_credential_error'].includes(error))return 'auth_failed';
  return 'uncertain';
}

// provider is the apiProvider of the sign-in approved for this launch: the hook binding carries it, so that the SessionStart
// check and the transcript audit accept that provider's served model id (src/native-claude-contract.js claudeServedModels).
// helpers are the sign-in helper commands of Claude Code's user settings (src/native-claude-setup.js claudeHelperKeys),
// which --restricted would otherwise ignore. They are the only keys copied into the session settings file; no env value
// from the user settings is written there (those reach the session through its environment only).
export function claudeConfiguration(dir,sessionId,directory,channel,{provider='firstParty',helpers={}}={}) {
  if(!Object.hasOwn(claudeApiProviders,provider) || !helpers || typeof helpers!=='object' || Array.isArray(helpers) ||
    Object.entries(helpers).some(([key,value])=>!claudeHelperKeys.includes(key) || typeof value!=='string' || !value.trim()))throw invalid();
  const toolFile=write(dir,'mcp-binding.json',channel.assignment('tool'));
  const hookFile=write(dir,'hook-binding.json',{...channel.assignment('hook'),sessionId,directory,
    projects:path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(),'.claude'),'projects'),provider});
  const hook=bin('claude-hook.mjs');
  const mcp=write(dir,'mcp.json',{mcpServers:{spiralmesh:{command:process.execPath,args:[bin('terminal-mcp.mjs'),'--native-attempt',toolFile],alwaysLoad:true}}});
  const hooks={};
  for(const event of claudeHookEvents) {
    hooks[event]=[{hooks:[{type:'command',command:process.execPath,args:[hook,hookFile],timeout:8,onFailure:'block'}]}];
  }
  // Status lines use a shell. Encode fixed executable and file arguments as
  // PowerShell literals; no project or user prompt is present in the command.
  const quote=s=>"'"+s.replaceAll("'","''")+"'";
  const command='$input | & '+[process.execPath,hook,hookFile,'status'].map(quote).join(' ');
  const statusLine={type:'command',command:'powershell.exe -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(command,'utf16le').toString('base64')};
  const settings=write(dir,'settings.json',{...Object.fromEntries(claudeHelperKeys.filter(key=>Object.hasOwn(helpers,key)).map(key=>[key,helpers[key]])),
    hooks,statusLine,autoMemoryEnabled:false,
    env:{...sessionEnv,MCP_CONNECT_TIMEOUT_MS:'10000',ENABLE_TOOL_SEARCH:'false'},
    promptSuggestionEnabled:false,fastMode:false,fallbackModel:[]});
  return {tickets:[toolFile,hookFile],file:settings,args:['--restricted','--no-chrome','--tools','','--strict-mcp-config','--mcp-config',mcp,
    '--settings',settings,'--model',claudeModel,'--session-id',sessionId,'--permission-mode','default','--',claudePrompt]};
}

// env is the environment the launch-time status call ran with (src/native-claude-setup.js claudeEnvironment), less an API
// key Claude Code did not report signing in with (claudeLaunchEnvironment). It reaches Claude Code only as its inherited
// process environment: the spec file on disk holds the command line, never env.
export function launchInteractive({exe,args,directory,dir,onExit,env=claudeEnvironment()}) {
  const stopFile=path.join(dir,'stop');
  const spec=write(dir,'job.json',{argv:[exe,...args],stopFile,ownerPid:process.pid});
  const helper=fileURLToPath(new URL('./native-windows-job.ps1',import.meta.url));
  const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const child=spawn(powershell,['-NoProfile','-NonInteractive','-File',helper,'-InteractiveSpec',spec],
    {cwd:directory,env:{...env,...sessionEnv},shell:false,windowsHide:true,stdio:'ignore'});
  const closed=new Promise(resolve=>{
    child.once('error',()=>resolve(false));
    child.once('close',code=>resolve(code===0));
  });
  void closed.then(onExit);
  return {async stop(){
    try{writeFileSync(stopFile,'stop',{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')return stoppedUnknown;}
    let timeout;
    try {
      const drained=await Promise.race([closed,new Promise(resolve=>{timeout=setTimeout(()=>resolve(false),10000);})]);
      return {writerStopped:drained,commandsSettled:drained,writesSettled:drained};
    } finally {clearTimeout(timeout);}
  }};
}

// approvedSignIn is the sign-in approved for this Start (a record of src/native-claude-contract.js), and signInChoice the
// person's choice it fits. apiKey supplies the Anthropic key typed into SPIRALMESH and is passed on only for the API key
// choice. It may also carry held(), a synchronous check that the key it last returned is still the one SPIRALMESH holds
// for this card under the same vault handle. billingAcknowledged is, on a card made with the sign-in choice, the choice
// whose billing the person acknowledged at this Start (always signInChoice itself), and the evidence names it; a card made
// before the choice passes none.
// verify (src/native-claude-setup.js inspectClaude) reads the sign-in with the same choice twice: before the launch claim,
// and after it, right before the launch. Each reading must report exactly the approved sign-in (sameClaudeSignIn), or the
// launch stops with CLAUDE_SIGN_IN_CHANGED, and the second must find the same environment and helper commands as the
// first. startCheck, when the Start passes it, holds the environment and helper commands of the Start's own check, and the
// first reading must find those too. payer, when the Start passes it, is the Start's payer binding
// (src/native-claude-setup.js claudePayerBinding), and both readings go through it: one that reports another payer than the
// first check of the Start found, by sign-in, credential source, account or organization, stops the launch with
// CLAUDE_SIGN_IN_CHANGED, and one that no longer names an account or organization that check named stops it with
// CLAUDE_PAYER_UNVERIFIED. A reading with no usable sign-in for the choice stops it with CLAUDE_SIGN_IN_REQUIRED;
// one that could not observe the sign-in at all (unconfirmedReadings) with CLAUDE_SIGN_IN_UNCONFIRMED, and a second reading
// whose status could not be read is taken once more first, since the launch claim is then already recorded. A Claude plan
// token that has appeared in the env block of Claude Code's user settings since the Start's check stops it with
// CLAUDE_PLAN_TOKEN_IN_SETTINGS (beta.10 phase 1): that reading stops before its status call and never uses the token. A
// key Claude Code was told not to use stops it with CLAUDE_KEY_DECLINED. An expired Claude account login stops it with
// CLAUDE_LOGIN_EXPIRED, and one that can end before the end of the permitted run (maxRuntimeMs) with
// CLAUDE_LOGIN_EXPIRES_DURING_RUN: Claude Code says such a login can end at any time in the 3 days before its reported
// expiry (loginEndWindowMs), and once it ends, Claude Code can switch to another saved sign-in that is billed another way.
// For the API key choice held() is asked right before the launch claim, and the key is read once more after the second
// reading. That read is the last wait before the launch, and everything after it runs synchronously: the key both readings
// used must still be the one the supplier returns, and held() must still be true, or the launch stops with
// CLAUDE_KEY_WITHDRAWN, so a key that was forgotten or replaced never reaches Claude Code. A launch that stops before its
// claim leaves nothing claimed, and the Start can be pressed again. The session gets the environment of those readings,
// less an API key it did not report signing in with (src/native-claude-setup.js claudeLaunchEnvironment), and their helper
// commands. The evidence and the launch record (claimLaunch) name the sign-in Claude Code reported before the launch. now is
// the clock for the expiry.
export function superviseClaude({directory,saveDirectory,project,editableFiles,baselineRun,assertAuthority,onSaved,onInterrupt,
    controlledInterruption,maxRuntimeMs,endWaitMs=90000,settleWaitMs=5000,stopGraceMs=300,exchangeWaitMs=2000,repair=null,claimLaunch=async()=>{},
    approvedSignIn,signInChoice='plan',apiKey=null,billingAcknowledged,startCheck,payer=null,verify=inspectClaude,executable=verifiedClaude,openChannel=openClaudeChannel,launch=launchInteractive,
    now=()=>Date.now()}) {
  if(repair && controlledInterruption)throw invalid();
  if(!claudeSignInChoices.includes(signInChoice) || !claudeSignInMatches(signInChoice,approvedSignIn) ||
    (signInChoice==='api_key')!==(typeof apiKey==='function') ||
    !(billingAcknowledged===undefined || billingAcknowledged===signInChoice) || !(payer===null || isClaudePayerBinding(payer)))throw invalid();
  assertAuthority();
  const manifest=JSON.parse(project.files['spiralmesh-project.json']);
  const commands=manifest.commands??[];
  const task={request:project.request,editableFiles,source:Object.fromEntries(editableFiles.map(k=>[k,project.files[k]])),
    manifest,protectedChecks:Object.fromEntries(commands.map(([,file])=>[file,project.files[file]])),
    baseline:commands.map((argv,index)=>{
      const observation=baselineRun?.results?.find(r=>r.id==='node-test-'+(index+1));
      return {command:argv,status:['passed','failed','blocked'].includes(observation?.status)?observation.status:'unknown',
        exitCode:Number.isSafeInteger(observation?.actual)?observation.actual:null};
    }),
    ...(repair?{repair}:{}),
    instruction:controlledInterruption?'Handle the first independently useful part of the requested change and save it before starting the next. Follow the order of examples in the approved request. The replacement will continue from that save.':
      repair?.noChange?'The previous Claude Code turn on this job read the task and ended with the files unchanged, as repair.noChange states, so source holds the unchanged files and repair lists any of their protected checks that fail, with output. Make the approved change. Save each useful edit as you make it. The protected checks and separate review follow this turn.':
      repair?'This turn repairs the version in source, which the previous Claude Code attempt on this job produced. Fix what repair reports (failing protected checks with their output, or the findings of the independent reviewer), keep what already works, and meet the approved request. Save each useful edit as you make it. The protected checks run again after this turn, and a changed version that passes them goes back to the separate review.':
      'Save each useful edit as you make it. The protected checks and separate review follow this turn.'};
  if(Buffer.byteLength(JSON.stringify(task))>2*1024*1024)throw Error('NATIVE_TASK_TOO_LARGE');
  const sessionId=randomUUID();
  const evidence={format:'spiralmesh.native-claude.v1',transport:'interactive-mcp-hooks',model:null,modelProvider:null,
    sessionId,turnId:null,savedPaths:[],providerRetries:null,explicitCheckpoints:0,explicitFinals:0,turnUsage:null,providerCharges:'unobserved'};
  // calls: tool_use id -> argument key of every call a PreToolUse hook reported and the supervisor recorded (approved,
  // or refused while a decision waits for binding). open: approved calls whose MCP call has not run. ran: calls whose
  // MCP call ran; only these must be bound. transcript: the newest audit, or null when the newest lifecycle event
  // carried none. unbound: the executed save that no audit has bound yet; its bytes are in the working copy but in no
  // published snapshot. ending: the decision a controlled save or a decline reports once an audit binds every executed call.
  // settling: Stop was answered, and the decision waits for an audit after Stop: one that shows the final reply's row,
  // or, for a decline or a controlled save, one that is complete. settleChild is the process that reads it.
  // saveRan: a save call ran, whether or not it changed a byte.
  const calls=new Map(),open=new Set(),ran=new Set();
  let channel,processTree,settings,terminalEvent,deadline,monitor,endTimer,startup=false,promptSeen=false,promptPending=false,taskRead=false,saveRan=false,fullUntil=0,claimed=false,listed=null;
  let finishPromise,exiting,transcript=null,transcriptPath=null,unbound=null,ending=null,settling=false,settleChild=null;
  const check=()=>{
    if(terminalEvent)throw invalid();
    assertAuthority();
  };
  // A PreToolUse refused because this hook decided the attempt is denied and ends the turn, so Claude Code sends no
  // further model request. One refused while a decision waits for binding is blocked (exit 2) and the turn goes on,
  // so that a later hook can bring the audit that decides it.
  const refuse=()=>{if(terminalEvent)return closedPreToolUse;throw invalid();};
  // Claude Code 2.1.332 starts a tool, and its PreToolUse hook, when the tool_use block ends, and writes the
  // response's transcript rows only later (after the response completes and a later event, usually that tool's
  // result, is recorded). A call is therefore approved on its scope checks alone and bound later: a call is bound
  // when a complete audit shows it, with exactly the approved arguments, in a row the approved model served. No
  // result is accepted until every executed call is bound, every call in the transcript is one a PreToolUse hook
  // reported with the same arguments, and no row came from another model, fallback, advisor, compaction or session.
  const bound=id=>transcript?.complete===true && transcript.calls.get(id)===calls.get(id);
  const verified=()=>evidence.model===claudeModel && transcript?.complete===true && transcript.rows>0 && calls.size>0 &&
    [...ran].every(bound) && [...transcript.calls.keys()].every(id=>calls.has(id));
  // The first transcript path a PreToolUse or Stop reported, for the audits read in a child process; that child reads
  // only this session's own file under the native projects folder, whatever path it is given.
  const record=file=>{if(typeof file==='string' && path.isAbsolute(file))transcriptPath??=file;};
  // An audit that holds none of the transcript's text, as a transcript, or null when it is malformed, holds an unapproved
  // row, or shows a call under an
  // approved id with other arguments. by, here and below, names the supervisor path that would decide the attempt
  // (claudeDecisionPaths); finish() records the first one on the evidence.
  function summary(audit) {
    const seen=new Map();
    let valid=Boolean(audit) && typeof audit.complete==='boolean' && Number.isSafeInteger(audit.rows) && audit.rows>=0 &&
      audit.unapproved===0 && auditStops.concat(null).includes(audit.last) && Array.isArray(audit.calls) && audit.calls.length<=1024 &&
      // wrappedStop: the approved model's last reply was refused and only the client's own error rows for that refusal follow
      // it (src/claude-native-event.js).
      (audit.wrappedStop===undefined || (audit.last==='api_error' && audit.rows>0 && audit.wrappedStop==='refusal'));
    for(const pair of valid?audit.calls:[]){
      const [id,key]=Array.isArray(pair)?pair:[];
      if(!toolUseId.test(id) || !/^[a-f0-9]{64}$/.test(key) || (seen.get(id)??key)!==key || (calls.get(id)??key)!==key)valid=false;
      seen.set(id,key);
    }
    return valid?{complete:audit.complete,rows:audit.rows,last:audit.last,calls:seen,
      ...(audit.wrappedStop!==undefined?{wrappedStop:audit.wrappedStop}:{})}:null;
  }
  function observe(audit,by) {
    transcript=null;
    if(audit===undefined)return true;
    const whole=summary(audit);
    if(!whole){
      // An audit that holds an unapproved row is rejected, but the rows before the first one were served by the approved
      // model alone: an executed save whose own row is among them, with exactly the approved arguments, is bound, and its
      // bytes become the last bound snapshot. The attempt still ends uncertain, names no model and accepts nothing.
      const before=Number.isSafeInteger(audit?.unapproved) && audit.unapproved>0?summary(audit.prefix):null;
      if(before?.complete && unbound && before.calls.get(unbound.id)===calls.get(unbound.id)){transcript=before;publish(by);transcript=null;}
      evidence.model=null;evidence.modelProvider=null;finish(by,'uncertain');return false;
    }
    transcript=whole;
    if(audit.complete && audit.rows){evidence.model=claudeModel;evidence.modelProvider=claudeProvider;}
    if(unbound && bound(unbound.id) && !publish(by))return false;
    if(discarded()){finish(by,'uncertain');return false;}
    return true;
  }
  // Rows reach the transcript in the order their calls were reported. An executed call whose row is missing while
  // the row of a call reported after it is present was discarded with its response (a stream retry or a fallback
  // sweep): it can never be bound and no result can be accepted, so the attempt ends now instead of retrying saves.
  function discarded() {
    if(!transcript.complete)return false;
    let later=false;
    for(const id of [...calls.keys()].reverse()){
      if(transcript.calls.has(id))later=true;
      else if(later && ran.has(id))return true;
    }
    return false;
  }
  // The executed save becomes the attempt's consistent snapshot only once an audit binds its call, and only while the
  // working copy still holds exactly its bytes. No other save runs before then, so the published tree is that save's.
  function publish(by) {
    try {
      if(readFileSync(path.join(saveDirectory,...unbound.path.split('/')),'utf8')!==unbound.content)throw invalid();
      onSaved();
    } catch {finish(by,'uncertain');return false;}
    if(!evidence.savedPaths.includes(unbound.path))evidence.savedPaths.push(unbound.path);
    unbound=null;
    return true;
  }
  async function toolsListed(by) {
    const until=performance.now()+toolsWaitMs;
    while(listed===null && !terminalEvent && performance.now()<until)await wait(50);
    check();
    if(listed===null){finish(by,'uncertain');throw invalid();}
  }
  // After a controlled save or a decline no further call runs. The decision is reported when an audit binds every
  // executed call; if no hook brings one in time, the client is stopped and the exit-time audit decides.
  function awaitBinding(decision) {
    ending=decision;open.clear();
    endTimer=setTimeout(async()=>{
      if(terminalEvent)return;
      try {
        const stopped=await processTree.stop();
        afterExit(stopped?.writerStopped===true && stopped.commandsSettled===true);
      } catch {afterExit(false);}
    },endWaitMs);
  }
  // The client exited, or was stopped while a decision waited. Once its process tree has drained, one more audit,
  // read in a child process so that no transcript text enters this process, can bind what the last hook could not
  // see. It passes through observe() like a hook's audit.
  function afterExit(drained) {
    exiting??=(async()=>{
      if(drained && transcriptPath && !terminalEvent){
        const audit=await childAudit('audit');
        if(terminalEvent || !observe(audit,'exit_audit'))return;
      }
      if(terminalEvent)return;
      if(ending)finish('exit_audit',...ending);
      else finish('exit_audit',drained && taskRead && evidence.savedPaths.length?'worker_lost':'uncertain');
    })().catch(()=>{finish('exit_audit','uncertain');});
    return exiting;
  }
  // The audit that holds none of the transcript's text, read in a child process: at exit (audit), or once Stop is answered
  // (settle), read until the
  // final reply's row is on disk for at most settleWaitMs. Null when it cannot be read.
  function childAudit(mode) {
    return new Promise(resolve=>{
      const settle=mode==='settle';
      const child=spawn(process.execPath,[bin('claude-hook.mjs'),settings.tickets[1],mode,transcriptPath,...(settle?[String(settleWaitMs)]:[])],
        {stdio:['ignore','pipe','ignore'],shell:false,windowsHide:true,timeout:exitAuditMs+(settle?settleWaitMs:0)});
      if(settling)settleChild=child;
      const chunks=[];
      let size=0;
      child.stdout.on('data',chunk=>{size+=chunk.length;if(size<=2*1024*1024)chunks.push(chunk);});
      child.once('error',()=>resolve(null));
      child.once('close',code=>{
        try{resolve(code===0 && size<=2*1024*1024?JSON.parse(Buffer.concat(chunks).toString('utf8')):null);}catch{resolve(null);}
      });
    });
  }
  // The newest audit shows the final reply's row: it is complete and its last row ended the turn.
  const replied=()=>transcript?.complete===true && ![null,'tool_use'].includes(transcript.last);
  // The decision once the final reply's row is on disk. finish() accepts a refusal, a completion or a no-change only when
  // the same audit binds every executed call. A completion also needs the task read, a bound save, no background work, a
  // normal attempt (not the interruption test) and a final reply that ended with end_turn or stop_sequence. A no-change
  // needs all of that except the save: no save call ran at all, so nothing is unbound or published (the 2026-12-03 qualification job),
  // and every call a PreToolUse hook approved also ran. An approved call that never ran (one the client dropped after
  // its hook, or a save or decline that tool() refused) leaves what the turn did unknown, so that turn stays uncertain.
  function decide(background,by) {
    if(transcript.last==='refusal')return finish(by,'safety_refusal');
    if(!startup || !promptSeen || !taskRead || background ||
      !['end_turn','stop_sequence'].includes(transcript.last) || controlledInterruption)return finish(by,'uncertain');
    if(evidence.savedPaths.length)return finish(by,'completed');
    return finish(by,saveRan || [...calls.keys()].some(id=>!ran.has(id))?'uncertain':'no_change');
  }
  // The classification of a StopFailure whose audit observe() accepted. Claude Code 2.1.332 ends a turn whose request the
  // provider refused with its own error row after the refused reply's row, then StopFailure with error invalid_request
  // (Codex's beta.7 recheck, ProviderRefusal on 284b62d: refused rows 26 and 31 after the client's automatic retry,
  // system row 32, synthetic row 33 with stop reason refusal naming row 31's message, and StopFailure:invalid_request in
  // the client's debug log). That failure is the provider's refusal when all of these hold: the error is
  // invalid_request; the session started with the approved model and the approved prompt was seen; the same complete
  // audit shows the approved model's last reply ending with refusal and, after it, only the client's error rows for that
  // refusal (wrappedStop); every call a PreToolUse hook approved also ran; and that audit binds every executed call and
  // holds no call no hook reported, as verified() requires (finish() applies verified() itself once any call was
  // reported). Anything else keeps the existing classification: any other failure stays uncertain, and the quota and
  // sign-in errors are unchanged.
  function failure(error) {
    const refused=error==='invalid_request' && startup && promptSeen && transcript?.wrappedStop==='refusal' &&
      evidence.model===claudeModel && transcript.complete===true && transcript.rows>0 && [...calls.keys()].every(id=>ran.has(id)) &&
      [...ran].every(bound) && [...transcript.calls.keys()].every(id=>calls.has(id));
    return refused?'safety_refusal':classifyClaudeFailure(error,fullUntil);
  }
  // In the replays measured with Claude Code 2.1.332 (diag-native-1 C1 and CodexGuardA2500), the final reply's row
  // was not on disk within 3.1 s of the Stop hook starting; by the static analysis the client holds that reply's rows
  // while the turn is loading and writes them once the Stop hooks have returned. Stop is therefore answered at once,
  // and the client ends the turn without another request; the decision waits for an audit, read in a child process,
  // that shows the final reply's row, for about settleWaitMs, and then decides as for a Stop that already showed it. If
  // the row never appears or a row is unapproved, the attempt ends uncertain and names no model. A decline or a
  // controlled save whose Stop read could not bind every executed call waits the same way, for one complete audit read
  // as at exit. Meanwhile no call runs: a PreToolUse, a second Stop or a StopFailure ends it uncertain, and a prompt,
  // the session's end, an owner Stop, withdrawn authority or the deadline cancel it as at any other time. The process
  // tree is stopped only once the attempt is decided.
  function settle(background) {
    settling=true;open.clear();
    void (async()=>{
      const audit=transcriptPath?await childAudit(ending?'audit':'settle'):null;
      if(terminalEvent)return;
      // The dispatcher checks authority before each hook; this decision follows a child process, so it checks it here.
      try{assertAuthority();}catch{finish('authority','cancelled');return;}
      if(!observe(audit,'settle'))return;
      if(ending)finish('settle',...ending);
      else if(replied())decide(background,'settle');
      else {evidence.model=null;evidence.modelProvider=null;finish('settle','uncertain');}
    })().catch(()=>{if(!terminalEvent){evidence.model=null;evidence.modelProvider=null;finish('settle','uncertain');}});
  }
  // The one acceptance gate. completed, no_change, worker_lost and quota_exhausted need verified() always. Once any call
  // was reported, every other kind that reports a result or a classification (rate_limited, auth_failed, safety_refusal,
  // and any kind added later) needs it too. cancelled (owner Stop, lease deadline, withdrawn authority, session end,
  // changed prompt) and uncertain accept nothing and keep their kind. Without verified(), an executed call left
  // unbound clears the reported model, and an executed save left unbound keeps the capture at the last bound snapshot.
  // The first decision names its path on the evidence (decidedBy); a later call changes nothing.
  function finish(by,kind,source=claudeSource) {
    if(terminalEvent)return finishPromise;
    const backed=verified();
    if(!backed && (['completed','no_change','worker_lost','quota_exhausted'].includes(kind) || (calls.size>0 && !['cancelled','uncertain'].includes(kind)))){
      kind='uncertain';source=claudeSource;
    }
    if(!backed && [...ran].some(id=>!bound(id))){evidence.model=null;evidence.modelProvider=null;}
    const fenced=kind==='uncertain' || unbound!==null;
    evidence.decidedBy=by;
    terminalEvent=kind;
    clearInterval(monitor);clearTimeout(deadline);clearTimeout(endTimer);open.clear();settleChild?.kill();
    channel?.close();
    // A decision made while an exchange is open (the Stop or PreToolUse that decided it) stops the process tree only once
    // that exchange has been answered, and stopGraceMs later: Claude Code receives the answer, records the hook's exit and
    // ends the turn first. A decision made outside any exchange stops it at once.
    const answered=Promise.resolve().then(()=>channel?.answered?.(exchangeWaitMs)).then(open=>open?wait(stopGraceMs):undefined);
    const reconciled=answered.then(()=>processTree?.stop() ?? stoppedUnknown)
      .then(result=>fenced?{...result,commandsSettled:false}:result).catch(()=>stoppedUnknown);
    finishPromise=Promise.resolve().then(async ()=>{
      if(claimed)await onInterrupt({kind,source,evidence:structuredClone(evidence),reconcile:()=>reconciled});
    }).finally(async ()=>{
      const stopped=await reconciled;
      for(const file of settings?.tickets??[]){try{unlinkSync(file);}catch{}}
      // The session settings file holds the helper commands copied from Claude Code's user settings, which can carry a
      // credential. It goes once no Claude Code process can read it: nothing was launched, or the process tree stopped. While
      // that tree is unconfirmed the job holds, and the file stays, so a session still running keeps its hooks.
      if(settings?.file && (!processTree || stopped?.writerStopped===true))try{unlinkSync(settings.file);}catch{}
    });
    finishPromise.catch(()=>{});
    return finishPromise;
  }
  function hook(event) {
    if(event?.sessionId!==sessionId)throw invalid();
    switch(event.event){
      case 'SubscriptionWindow':
        fullUntil=Number.isSafeInteger(event.fullUntil)?event.fullUntil:0;
        return {};
      case 'SessionStart':
        // The requested model is pinned before any tool runs: the startup event must name exactly the approved model.
        // A missing or other model ends the attempt; the fixed prompt then finds it closed and is blocked.
        if(startup || !event.startup || event.selectedModel!==claudeModel){finish('startup','uncertain');throw invalid();}
        startup=true;
        // The client submits the fixed prompt once SessionStart hooks return and builds that first request with
        // the MCP tools it holds then, so startup waits until the adapter has listed them.
        return (async()=>{
          await toolsListed('startup');
          await wait(listed+toolsApplyMs-performance.now());
          check();
          return {};
        })();
      case 'UserPromptSubmit':
        if(promptSeen || promptPending || !event.approvedPrompt){finish('prompt','cancelled');throw invalid();}
        promptPending=true;
        return (async()=>{
          await toolsListed('prompt');
          promptSeen=true;promptPending=false;
          return {};
        })();
      // A requested switch (blocked by the exit 2) or a completed change of the session model, from any cause, ends
      // the attempt, and its result names no model. For PostModelSwitch, exit 2 shows the refusal to the owner only.
      case 'PreModelSwitch': case 'PostModelSwitch':
        evidence.model=null;evidence.modelProvider=null;finish('model_switch','uncertain');throw invalid();
      case 'PreToolUse':
        // A call after Stop: the turn went on past the reply Stop reported. It is denied, the turn ends, nothing is accepted.
        if(settling){finish('pretooluse','uncertain');return closedPreToolUse;}
        if(!startup || !promptSeen || !names.has(event.name) || typeof event.toolId!=='string' || !toolUseId.test(event.toolId) ||
            calls.has(event.toolId) || !/^[a-f0-9]{64}$/.test(event.key) || calls.size>=512)throw invalid();
        calls.set(event.toolId,event.key);
        record(event.transcriptPath);
        // While a decision waits for binding no call runs, but this hook's audit can bind every executed call.
        if(ending){if(observe(event.transcript,'pretooluse') && verified())finish('pretooluse',...ending);return refuse();}
        if(!observe(event.transcript,'pretooluse'))return refuse();
        open.add(event.toolId);
        return {hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow',permissionDecisionReason:'Tool matches the approved private attempt.'}};
      case 'StopFailure':
        // While the decision waits after Stop, a failed request can only be one made after the reply Stop reported.
        if(settling){finish('stop_failure','uncertain');return {};}
        if(observe(event.transcript,'stop_failure'))finish('stop_failure',...(ending ?? [failure(event.error)]));
        return {};
      // Every answer to Stop is {}: Claude Code ends the turn and never continues it with another request.
      case 'Stop':
        // A second Stop while the decision waits: the turn went on past the reply the first one reported.
        if(settling){finish('stop','uncertain');return {};}
        record(event.transcriptPath);
        if(!observe(event.transcript,'stop'))return {};
        // A decline or a controlled save is decided at Stop once an audit binds every executed call; when the short Stop
        // read could not (a locked or racing transcript), one complete audit after Stop is read first.
        if(ending){if(verified())finish('stop',...ending);else settle(event.background);return {};}
        if(replied())decide(event.background,'stop');
        else settle(event.background);
        return {};
      case 'SessionEnd':
        finish('session_end','cancelled');return {};
      default: throw invalid();
    }
  }
  function tool({name,args,inventory,toolUseId:id}) {
    if(inventory==='tools/list' && name===undefined && args===undefined){listed??=performance.now();return {listed:true};}
    // A call runs once, under the tool_use id (Claude Code's _meta claudecode/toolUseId) that a PreToolUse hook
    // approved with exactly these arguments. A call without that id is refused.
    if(ending || !startup || !promptSeen || !names.has(name) || !args || !open.has(id) || calls.get(id)!==toolKey(name,args))throw invalid();
    open.delete(id);
    if(name==='spiralmesh_read_task'){
      if(Object.keys(args).length)throw invalid();
      ran.add(id);taskRead=true;
      return task;
    }
    // A decline is reported only once an audit binds it to the approved model.
    if(name==='spiralmesh_decline'){
      if(Object.keys(args).length)throw invalid();
      ran.add(id);awaitBinding(['safety_refusal']);
      return {status:'declined'};
    }
    if(!taskRead)throw invalid();
    // At most one executed save waits for its binding, so the working copy never holds two unpublished saves.
    if(unbound)return {status:'retry',detail:'Not saved: the previous save is still being confirmed. Send this save again in your next response.'};
    const changed=atomicNativeSave(saveDirectory,editableFiles,args,check);
    ran.add(id);saveRan=true;
    if(changed){
      unbound={id,path:args.path,content:args.content};
      // The client can write a reply's rows before its tools run (Codex's beta.5 replay, no stream delay): when the newest
      // complete audit already shows this call with exactly these arguments, the save is bound and published now.
      if(bound(id) && !publish('save'))throw invalid();
      // The controlled test stops the writer after this save. Its response usually reaches the transcript only after this
      // result is recorded, so a later audit binds it before the interruption is reported.
      if(controlledInterruption)awaitBinding(['worker_lost','controlled_worker_interruption']);
    }
    return {status:'saved'};
  }
  // The checks each launch-time reading must pass, made synchronously right after it (see above). A refused reading keeps
  // its cause where it names one: a key that is gone or that Claude Code was told not to use, a changed sign-in, an expired
  // login, or a check that could not observe the sign-in at all.
  function admit(fresh) {
    const ready=fresh?.result;
    if(signInChoice==='api_key' && ready?.code==='CLAUDE_KEY_REQUIRED')throw Error('CLAUDE_KEY_WITHDRAWN');
    // A sign-in the check reports that differs from the approved one stops the launch as changed, also when it no longer
    // fits the choice (the check then refuses it and still names it). No usable sign-in stops it as required.
    if(validClaudeSignIn(ready?.signIn) && !sameClaudeSignIn(ready.signIn,approvedSignIn))throw Error('CLAUDE_SIGN_IN_CHANGED');
    // The Start's payer binding refused the reading: another payer than its first check found, or one no longer named.
    if(ready?.code==='CLAUDE_SIGN_IN_CHANGED' || ready?.code==='CLAUDE_PAYER_UNVERIFIED')throw Error(ready.code);
    if(ready?.code==='CLAUDE_LOGIN_EXPIRED')throw Error('CLAUDE_LOGIN_EXPIRED');
    if(ready?.code==='CLAUDE_KEY_DECLINED')throw Error('CLAUDE_KEY_DECLINED');
    // A Claude plan token in Claude Code's user settings (beta.10 phase 1): the reading stopped before its status call, and
    // the token was never used.
    if(ready?.code==='CLAUDE_PLAN_TOKEN_IN_SETTINGS')throw Error('CLAUDE_PLAN_TOKEN_IN_SETTINGS');
    if(unconfirmedReadings.includes(ready?.code))throw Error('CLAUDE_SIGN_IN_UNCONFIRMED');
    if(!ready?.available || !ready.signedIn || !claudeSignInMatches(signInChoice,ready.signIn) || !fresh.env || typeof fresh.env!=='object')
      throw Error('CLAUDE_SIGN_IN_REQUIRED');
    // The known expiry of a Claude account login (null when Claude Code reports none).
    const expiry=fresh.loginExpiresAt ?? null;
    if(expiry!==null && !Number.isFinite(expiry))throw Error('CLAUDE_SIGN_IN_REQUIRED');
    if(expiry!==null && expiry<=now())throw Error('CLAUDE_LOGIN_EXPIRED');
    if(expiry!==null && expiry-loginEndWindowMs<=runEnd)throw Error('CLAUDE_LOGIN_EXPIRES_DURING_RUN');
    return fresh;
  }
  const entriesOf=value=>JSON.stringify(Object.entries(value && typeof value==='object'?value:{}).sort(([a],[b])=>a<b?-1:a>b?1:0));
  const currentKey=async()=>{try{return await apiKey();}catch{return null;}};
  const keyHeld=()=>{try{return typeof apiKey.held!=='function' || apiKey.held()===true;}catch{return false;}};
  async function start(){
    try {
      const reading={choice:signInChoice,...(signInChoice==='api_key'?{apiKey}:{}),...(payer?{payer}:{})};
      const fresh=admit(await verify(reading));
      if(startCheck && (entriesOf(fresh.env)!==entriesOf(startCheck.env) || entriesOf(fresh.helpers)!==entriesOf(startCheck.helpers)))
        throw Error('CLAUDE_SIGN_IN_CHANGED');
      const ready=fresh.result;
      // What Claude Code reported before this launch; the second reading, right before it, reports the same. SPIRALMESH
      // cannot see a later change inside Claude Code, such as the answer when it asks whether to use an API key in its
      // environment.
      evidence.signIn=claudeSignIn(ready.signIn.via,ready.signIn.provider,ready.signIn.plan);
      if(billingAcknowledged!==undefined)evidence.billingAcknowledged=billingAcknowledged;
      const exe=await executable();
      check();
      channel=await openChannel((type,value)=>{
        // A PreToolUse that finds the attempt over (decided, or the owner's authority withdrawn) is denied and ends
        // the turn, like the PreToolUse that decides it.
        if(type==='hook' && value?.event==='PreToolUse'){
          if(!terminalEvent)try{assertAuthority();}catch{finish('authority','cancelled');}
          if(terminalEvent)return closedPreToolUse;
        }
        check();return type==='hook'?hook(value):tool(value);
      });
      check();
      const dir=mkdtempSync(path.join(path.dirname(saveDirectory),'claude-control-'));
      settings={tickets:['mcp-binding.json','hook-binding.json'].map(name=>path.join(dir,name)),file:path.join(dir,'settings.json')};
      settings=claudeConfiguration(dir,sessionId,directory,channel,{provider:evidence.signIn.provider,helpers:fresh.helpers ?? {}});
      check();
      if(signInChoice==='api_key' && !keyHeld())throw Error('CLAUDE_KEY_WITHDRAWN');
      await claimLaunch(structuredClone(evidence.signIn));claimed=true;check();
      // The second reading, after the claim; a status that could not be read is read once more. For the API key choice the
      // key is then read once more: that read is the last wait before the launch.
      let again=await verify(reading);
      if(again?.result?.code==='CLAUDE_STATUS_UNREADABLE')again=await verify(reading);
      const key=signInChoice==='api_key'?await currentKey():undefined;
      // From here to the launch nothing waits, so nothing can change what these checks see.
      check();
      admit(again);
      if(signInChoice==='api_key' && !(typeof key==='string' && key===fresh.env.ANTHROPIC_API_KEY && key===again.env.ANTHROPIC_API_KEY && keyHeld()))
        throw Error('CLAUDE_KEY_WITHDRAWN');
      if(entriesOf(again.env)!==entriesOf(fresh.env) || entriesOf(again.helpers)!==entriesOf(fresh.helpers))throw Error('CLAUDE_SIGN_IN_CHANGED');
      // While the decision waits after Stop, the audit after Stop decides even if the client has exited meanwhile.
      processTree=launch({exe,args:settings.args,directory,dir,env:claudeLaunchEnvironment(again.env,evidence.signIn),onExit:drained=>{
        if(!terminalEvent && !settling)afterExit(drained);
      }});
    } catch(error) {
      if(!terminalEvent)await finish('launch','uncertain');
      channel?.close();
      throw error;
    }
  }
  // The end of the permitted run: the deadline below ends the attempt then.
  const runEnd=now()+Math.max(0,maxRuntimeMs);
  monitor=setInterval(()=>{try{check();}catch{finish('authority','cancelled');}},100);
  deadline=setTimeout(()=>finish('deadline','cancelled'),Math.max(0,maxRuntimeMs));
  const started=start();
  return {started,stop:()=>finish('owner_stop','cancelled'),get finished(){return Boolean(terminalEvent);}};
}
