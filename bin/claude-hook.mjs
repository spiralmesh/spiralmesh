import { readFileSync } from 'node:fs';
import { boundedJson,nativeExchange } from '../src/claude-attempt-channel.js';
import { closedPreToolUse,sanitizeClaudeEvent,settledAudit } from '../src/claude-native-event.js';

// node claude-hook.mjs <hook binding> [status]: forward one sanitized Claude Code hook event to the supervisor.
// node claude-hook.mjs <hook binding> audit <transcript>: the supervisor's exit-time audit. It prints the same
// transcript summary the hooks send, which holds none of the transcript's text (null when the transcript cannot be read),
// so no transcript text enters the supervisor process.
// node claude-hook.mjs <hook binding> settle <transcript> <budget ms>: the supervisor's audit once it has answered
// Stop. It reads every 200 ms until the final reply's row is on disk, for at most the budget (0 to 10000 ms), and
// prints the last summary read in the same form.
const [file,mode,transcript,budget]=process.argv.slice(2);
let event=null,closed=false;
// Once the supervisor has decided the attempt it closes its channel and then removes this binding.
const gone=error=>{closed=['ENOENT','ECONNREFUSED','ECONNRESET'].includes(error?.code);throw error;};
try {
  if(mode==='audit' || mode==='settle') {
    const budgetMs=/^\d{1,5}$/.test(budget)?Number(budget):-1;
    if(mode==='settle' && !(budgetMs>=0 && budgetMs<=10000))throw Error('INVALID_SETTLE_BUDGET');
    const options=mode==='settle'?{budgetMs,final:true,intervalMs:200}:{final:false};
    process.stdout.write(JSON.stringify(await settledAudit(transcript,JSON.parse(readFileSync(file,'utf8')),options) ?? null));
  } else {
    const raw=await boundedJson(process.stdin);
    if(mode!=='status')event=raw?.hook_event_name;
    let binding;
    try{binding=readFileSync(file,'utf8');}catch(error){gone(error);}
    const sanitized=await sanitizeClaudeEvent(raw,JSON.parse(binding),mode==='status');
    const result=await nativeExchange(file,'hook',sanitized).catch(gone);
    process.stdout.write(mode==='status'?'SPIRALMESH private change':JSON.stringify(result));
  }
} catch {
  // A PreToolUse that finds the attempt closed is denied and ends the turn, as the supervisor answers the
  // PreToolUse that decides it.
  if(event==='PreToolUse' && closed)process.stdout.write(JSON.stringify(closedPreToolUse));
  else {
    process.stderr.write('The SPIRALMESH attempt is closed or its native event could not be verified.\n');
    // Exit 2 blocks the event. For Stop that would make Claude Code continue with another model request, so a Stop
    // that cannot be delivered (the attempt was already decided, or the event was refused) ends the turn instead.
    process.exitCode=event==='Stop'?0:2;
  }
}
