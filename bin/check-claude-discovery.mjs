// Metadata-only compatibility check. No user message or provider credential.
// An empty native profile and a local rejecting endpoint isolate the diagnostic.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { claudeTools,openClaudeChannel } from '../src/claude-attempt-channel.js';
import { claudeConfiguration } from '../src/native-claude.js';
import { verifiedClaude } from '../src/native-claude-setup.js';

const wait=ms=>new Promise(resolve=>{const timer=setTimeout(resolve,ms);timer.unref();});
const root=fs.mkdtempSync(path.join(os.tmpdir(),'sm-claude-discovery-'));
const makeDir=name=>{const dir=path.join(root,name);fs.mkdirSync(dir);return dir;};
const cfgDir=makeDir('control'),cwd=makeDir('input'),profile=makeDir('empty-profile');
const result={scope:'signed_native_client_control_messages_only',userMessagesSent:0,messagesEndpointCalls:0,
  sessionStart:0,inventory:0,initialized:false,serverConnected:false,toolsMatched:false};
const local=http.createServer((req,res)=>{
  if(req.url?.includes('/messages'))result.messagesEndpointCalls++;
  res.writeHead(403);res.end();
});
let channel,child,closed;
try {
  local.listen(0,'127.0.0.1');await once(local,'listening');
  channel=await openClaudeChannel((type,body)=>{
    if(type==='hook' && body.event==='SessionStart')result.sessionStart++;
    if(type==='tool' && body.inventory==='tools/list')result.inventory++;
    return {};
  });
  const config=claudeConfiguration(cfgDir,randomUUID(),cwd,channel);
  // Remove the "--" and the interactive owner's first prompt. The diagnostic
  // exchanges only initialize and mcp_status control frames in a dedicated process.
  const args=config.args.slice(0,-2).concat('-p','--input-format','stream-json','--output-format','stream-json','--verbose');
  const env=Object.fromEntries(['SystemRoot','WINDIR','USERPROFILE','HOME','PATH','LOCALAPPDATA','APPDATA','TEMP','TMP','COMSPEC']
    .filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  Object.assign(env,{CLAUDE_CONFIG_DIR:profile,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',
    ANTHROPIC_BASE_URL:'http://127.0.0.1:'+local.address().port,DISABLE_AUTOUPDATER:'1'});
  child=spawn(await verifiedClaude(),args,{cwd,env,stdio:['pipe','pipe','ignore'],windowsHide:true});
  closed=once(child,'close').catch(()=>{});
  child.stdin.on('error',()=>{});
  createInterface({input:child.stdout}).on('line',line=>{
    let m;try{m=JSON.parse(line);}catch{return;}
    if(m.type!=='control_response')return;
    if(m.response?.request_id==='initialize')result.initialized=m.response.subtype==='success';
    const server=m.response?.response?.mcpServers?.find(s=>s.name==='spiralmesh');
    if(server) {
      result.serverConnected=server.status==='connected';
      const names=server.tools?.map(tool=>tool.name)??[];
      result.toolsMatched=names.length===claudeTools.length && claudeTools.every(t=>names.includes(t.name));
    }
  });
  const control=(name,id)=>child.stdin.write(JSON.stringify({type:'control_request',request_id:id,request:{subtype:name}})+'\n');
  control('initialize','initialize');
  for(let i=0;i<40 && child.exitCode===null && !result.toolsMatched;i++){
    await wait(200);
    if(child.exitCode===null)control('mcp_status','status-'+i);
  }
  child.stdin.end();await Promise.race([closed,wait(1500)]);
} catch { process.exitCode=1; }
finally {
  if(child && child.exitCode===null && !child.signalCode)child.kill();
  if(closed)await Promise.race([closed,wait(2000)]);
  channel?.close();local.closeAllConnections();local.close();
  const actual=fs.realpathSync.native(root);
  if(path.dirname(actual).toLowerCase()!==fs.realpathSync.native(os.tmpdir()).toLowerCase() ||
      !path.basename(actual).startsWith('sm-claude-discovery-'))throw Error('Changed test directory.');
  fs.rmSync(actual,{recursive:true,force:true});
}
result.passed=result.messagesEndpointCalls===0 && result.sessionStart===1 && result.inventory>0 &&
  result.initialized && result.serverConnected && result.toolsMatched;
console.log(JSON.stringify(result));
if(!result.passed)process.exitCode=1;
