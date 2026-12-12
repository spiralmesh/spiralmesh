import { openSync, closeSync, fstatSync, lstatSync, readSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { canonical } from './canon.js';
import { claudeTools } from './claude-attempt-channel.js';
import { claudeModel,servesClaudeModel } from './native-claude-contract.js';

export const claudePrompt='Call mcp__spiralmesh__spiralmesh_read_task now to read the approved change. Implement it in the private working copy. Call mcp__spiralmesh__spiralmesh_save_file for every useful edit. If you decline, call mcp__spiralmesh__spiralmesh_decline.';
export const toolKey=(name,args)=>createHash('sha256').update(canonical([name,args])).digest('hex');
const code=()=>Error('NATIVE_EVENT_REJECTED');
// A transcript over the size limit or with a second link is this session's file, but no audit is read from it.
const limit=()=>Object.assign(Error('NATIVE_TRANSCRIPT_LIMIT'),{code:'NATIVE_TRANSCRIPT_LIMIT'});
// The answer to a PreToolUse once the attempt is decided. Claude Code 2.1.332 maps continue:false to
// preventContinuation, and a hook deny with it ends the turn after the tool results (hook_stopped); exit 2 would
// show the refusal to the model and continue the turn with another model request.
export const closedPreToolUse=Object.freeze({continue:false,stopReason:'The SPIRALMESH attempt is closed.',
  hookSpecificOutput:Object.freeze({hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'The SPIRALMESH attempt is closed.'})});
// PreToolUse and Stop retry a locked or racing read for at most this long, well inside the 8 s hook timeout.
const hookReadMs=400;
export const samePath=(left,right)=>typeof left==='string' && typeof right==='string' &&
  path.isAbsolute(left) && path.isAbsolute(right) && (process.platform==='win32'
    ? path.resolve(left).toLowerCase()===path.resolve(right).toLowerCase() : path.resolve(left)===path.resolve(right));

export const toolUseId=/^toolu_[a-zA-Z0-9_-]{1,180}$/;
const prefix='mcp__spiralmesh__';
const ownTools=new Set(claudeTools.map(tool=>prefix+tool.name));
// The only content an approved assistant row may hold.
const blockTypes=new Set(['text','thinking','redacted_thinking','tool_use']);
// System rows that record a compaction (a separate model request) or a switch to another model.
const otherModelRows=new Set(['compact_boundary','model_fallback','model_refusal_fallback','model_consent_fallback']);
const stops=['end_turn','refusal','stop_sequence','tool_use','max_tokens','pause_turn'];
export const auditStops=[...stops,'api_error','other'];
// Read errors worth another try within a time budget; a read that raced the client also returns null and is retried.
const transient=['EBUSY','EPERM','EACCES'];
// Whether id is one under which the session's provider serves the approved model (src/native-claude-contract.js
// claudeServedModels): on Amazon Bedrock that is the catalog id under any of Claude Code's region prefixes. The hook binding
// names the provider of the sign-in approved for the launch; a binding without one is first party. An unknown provider
// serves no id, so nothing it sends is approved.
const served=(binding,id)=>servesClaudeModel(binding?.provider ?? 'firstParty',id);

// Read only this newly allocated session's file under its native projects directory.
// Null means the read raced the client: the file grew, was replaced or came up short while it was read.
// BigInt stats keep NTFS file ids above 2^53 exact.
function sessionBytes(file,{sessionId,projects}) {
  if (typeof file!=='string' || !samePath(path.dirname(path.dirname(file)),projects) ||
      path.basename(file)!==sessionId+'.jsonl' || !samePath(realpathSync.native(file),file)) throw code();
  const stat=lstatSync(file,{bigint:true});
  if(!stat.isFile())throw code();
  if(stat.nlink!==1n || stat.size>8n*1024n*1024n)throw limit();
  const fd=openSync(file,'r');
  try {
    const current=fstatSync(fd,{bigint:true});
    if(current.ino!==stat.ino || current.dev!==stat.dev || current.size!==stat.size)return null;
    const bytes=Buffer.alloc(Number(current.size));
    let n=0;
    while(n<bytes.length){
      const count=readSync(fd,bytes,n,bytes.length-n,n);
      if(!count)return null;
      n+=count;
    }
    return bytes;
  } finally {closeSync(fd);}
}

// Summarize the session transcript. Assistant text, user input and tool results never enter the
// evidence channel: only whether every row parsed, how many assistant rows the approved model served,
// how many rows anything else produced, the stop reason of the last assistant row, and the id and
// argument digest of each SPIRALMESH tool call in the approved rows. An assistant row is approved only when
// the approved model served it alone (no fallback or advisor step), it holds only text, thinking and calls to
// the three SPIRALMESH tools, and it belongs to this session's main thread and working directory. Side
// chains, compaction summaries and boundaries, and system rows recording a model fallback are unapproved.
// A session file the client has not written yet holds no rows, so its audit is complete and empty. At the first
// unapproved row the audit also records prefix, the audit of the rows before it: those rows were served by the approved
// model alone, so a call among them stays evidence for its own binding when a later row is not.
// Claude Code 2.1.332 ends a turn whose request the provider refused with its own API error row after the refused reply
// (Codex's beta.7 recheck, ProviderRefusal on 284b62d, replay rows 31 to 33): a text-only row with stop reason refusal
// and refusedMessageId, the message id of the refused reply. When the approved model's last reply ended with refusal and
// every assistant row after it is such a row naming that reply, the audit records wrappedStop refusal. Any other error
// row after it (for example a retry that failed for another reason) leaves no wrapped stop.
export function transcriptAudit(file,binding) {
  const audit={complete:false,rows:0,unapproved:0,last:null,calls:[]};
  let bytes;
  try{bytes=sessionBytes(file,binding);}catch(error){if(error.code==='ENOENT')return {...audit,complete:true};throw error;}
  if(!bytes)return audit;
  const lines=bytes.toString('utf8').split('\n');
  audit.complete=lines.pop()==='';
  let torn=false,lastBefore=null,servedStop=null,servedId=null,wrapped=0;
  const unapproved=()=>{audit.prefix??={complete:!torn,rows:audit.rows,unapproved:0,last:lastBefore,calls:audit.calls.slice()};audit.unapproved++;};
  for(const line of lines){
    if(!line.trim())continue;
    lastBefore=audit.last;
    let row;
    try{row=JSON.parse(line);}catch{audit.complete=false;torn=true;continue;}
    if(row?.isSidechain===true || row?.isCompactSummary===true || row?.type==='summary' ||
        (row?.type==='system' && otherModelRows.has(row.subtype))){unapproved();continue;}
    if(row?.type!=='assistant')continue;
    const message=row.message,content=message?.content;
    if(row.sessionId!==binding.sessionId || !samePath(row.cwd,binding.directory) || row.agentId!==undefined ||
        message?.role!=='assistant' || !Array.isArray(content) || content.some(block=>typeof block?.type!=='string')){unapproved();continue;}
    audit.last=row.isApiErrorMessage===true?'api_error':stops.includes(message.stop_reason)?message.stop_reason:'other';
    if(row.isApiErrorMessage===true){
      if(content.some(block=>block.type!=='text'))unapproved();
      else if(servedStop==='refusal' && servedId!==null && message.stop_reason==='refusal' && row.refusedMessageId===servedId)wrapped++;
      else {servedStop=null;wrapped=0;}
      continue;
    }
    const steps=Array.isArray(message.usage?.iterations)?message.usage.iterations:[];
    // The row's model must be one the provider serves the approved model under, and every step of the row must name that
    // same id: on Amazon Bedrock a step under another region prefix than its row's is unapproved too.
    if(!served(binding,message.model) || steps.some(step=>['advisor_message','fallback_message'].includes(step?.type) ||
        (step?.model!==undefined && step.model!==message.model)) || content.some(block=>!blockTypes.has(block.type))){unapproved();continue;}
    const uses=content.filter(block=>block.type==='tool_use');
    if(uses.some(block=>!ownTools.has(block.name) || !toolUseId.test(block.id) || !block.input || typeof block.input!=='object' ||
        Array.isArray(block.input))){unapproved();continue;}
    audit.rows++;
    servedStop=audit.last;servedId=typeof message.id==='string' && message.id?message.id:null;wrapped=0;
    for(const block of uses)audit.calls.push([block.id,toolKey(block.name.slice(prefix.length),block.input)]);
  }
  if(servedStop==='refusal' && wrapped>0)audit.wrappedStop='refusal';
  return audit;
}

// Read the audit until it is complete and, unless final is false, the last response's row carries a final stop
// reason; a read that raced the client or met a transient lock is retried every intervalMs. At the end of the time
// budget the last audit read is returned. Undefined means the transcript could not be read: the caller then accepts
// nothing, and a PreToolUse without an audit binds nothing. With strict, a transcript path that is not this session's
// own file is refused instead. With wrapper (StopFailure), the read waits instead until the client's own API error row
// is the last one, so a refused reply's row written before that row is never read alone.
export async function settledAudit(file,binding,{budgetMs=3000,final=true,strict=false,intervalMs=100,wrapper=false}={}) {
  const until=performance.now()+budgetMs;
  let audit;
  for(;;){
    try{audit=transcriptAudit(file,binding);}catch(error){
      if(strict && error?.message==='NATIVE_EVENT_REJECTED')throw error;
      if(!transient.includes(error?.code))return undefined;
    }
    if((audit?.complete && (wrapper?audit.last==='api_error':!(final && [null,'tool_use'].includes(audit.last)))) ||
        performance.now()>=until)return audit;
    await new Promise(resolve=>setTimeout(resolve,intervalMs));
  }
}

export async function sanitizeClaudeEvent(raw,binding,statusLine=false) {
  if(!raw || raw.session_id!==binding.sessionId || !samePath(raw.cwd ?? raw.workspace?.current_dir,binding.directory) || raw.agent_id || raw.agent_type)throw code();
  if(statusLine) {
    const windows=['five_hour','seven_day'].map(k=>raw.rate_limits?.[k]).filter(Boolean);
    const resets=windows.filter(w=>w.used_percentage===100 && Number.isSafeInteger(w.resets_at)).map(w=>w.resets_at);
    return {event:'SubscriptionWindow',sessionId:binding.sessionId,fullUntil:Math.max(0,...resets)};
  }
  const event=raw.hook_event_name;
  const out={event,sessionId:raw.session_id};
  // An id under which the session's provider serves the approved model is reported as the canonical approved model; any
  // other id as none.
  if (event==='SessionStart') {
    return {...out,startup:raw.source==='startup',selectedModel:served(binding,raw.model)?claudeModel:null};
  }
  if (event==='UserPromptSubmit') return {...out,approvedPrompt:raw.prompt===claudePrompt};
  // Any change of the session model ends the attempt; the supervisor needs no detail of it.
  if (event==='SessionEnd' || event==='PreModelSwitch' || event==='PostModelSwitch') return out;
  if (!['PreToolUse','Stop','StopFailure'].includes(event))throw code();
  if(event==='PreToolUse' && (typeof raw.tool_name!=='string' || !raw.tool_name.startsWith(prefix) ||
      !toolUseId.test(raw.tool_use_id) || !raw.tool_input || Array.isArray(raw.tool_input)))throw code();
  // Claude Code 2.1.332 starts a tool, and its PreToolUse hook, when the tool_use block ends. It writes the
  // response's rows only after the response is complete and a later event is recorded, usually the tool's
  // result, so PreToolUse never waits for its own row and the supervisor binds the call when its row appears.
  // In the replays measured so far the final reply's row was not on disk while the Stop hook ran (by the static
  // analysis it is written once the Stop hooks have returned), so Stop does not wait for that row either: the
  // supervisor answers Stop and reads it afterwards, in a child process. PreToolUse and Stop retry a locked or racing read for a short time; if none succeeds the
  // event goes without an audit, which binds nothing. The path goes to the supervisor, which reads no transcript
  // itself, for the audits it reads in a child process after Stop and at exit. StopFailure is not preceded by a
  // flush; it waits, within a time budget, until the API error's row is written and is the last row.
  if (event==='PreToolUse') {
    const name=raw.tool_name.slice(prefix.length);
    return {...out,toolId:raw.tool_use_id,name,key:toolKey(name,raw.tool_input),transcriptPath:raw.transcript_path,
      transcript:await settledAudit(raw.transcript_path,binding,{budgetMs:hookReadMs,final:false,strict:true})};
  }
  const transcript=await settledAudit(raw.transcript_path,binding,event==='Stop'?{budgetMs:hookReadMs,final:false}:{wrapper:true});
  // invalid_request is kept apart: Claude Code 2.1.332 reports a refused request with it (replay debug log, StopFailure).
  if (event==='StopFailure') return {...out,error:['rate_limit','authentication_failed','oauth_org_not_allowed','cloud_credential_error','invalid_request'].includes(raw.error)?raw.error:'unknown',transcript};
  return {...out,stopReason:transcript?.last??null,background:Boolean(raw.background_tasks?.length || raw.session_crons?.length),
    transcriptPath:raw.transcript_path,transcript};
}
