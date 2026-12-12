import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,mkdir,realpath,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {currentAssignment} from '../bin/read-shared-project.mjs';

const task={id:'T-abcdef12',title:'Local project',goal:'Finish the checklist',status:'active',revision:'b'.repeat(64)};
const decision={id:1,text:'Use the current PC.',check:'Open the checklist.',revision:2};
const text='A checked line with café.\r\n';
const draft={path:'list.md',sha256:createHash('sha256').update(text).digest('hex'),text};
const payload={task,decisions:[decision],draft};

test('current-assignment read checks the project, decision field types and exact file bytes',()=>{
  assert.deepEqual(currentAssignment(payload,task.id),payload);
  assert.throws(()=>currentAssignment(payload,'T-00000000'));
  assert.throws(()=>currentAssignment({...payload,draft:{...draft,text:text+'!'}}));
  assert.throws(()=>currentAssignment({...payload,decisions:[{...decision,check:{nested:'bad'}}]}));
  assert.throws(()=>currentAssignment({...payload,task:{...task,revision:[task.revision]}}));
});

test('existing conversation reader uses one scoped read tool and prints the verified shared fields',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'sb-existing-reader-'));
  t.after(async()=>{
    const target=await realpath(dir);
    assert.equal(path.dirname(target),await realpath(os.tmpdir()));
    assert.ok(path.basename(target).startsWith('sb-existing-reader-'));
    await rm(target,{recursive:true,force:true});
  });
  const token=randomBytes(32).toString('hex'),requests=[];
  let code=200;
  const server=createServer((req,res)=>{
    requests.push({url:req.url,authorization:req.headers.authorization});
    res.writeHead(code,{'content-type':'application/json'});
    res.end(JSON.stringify({...payload,memory:{private:'fixture-excluded'},task:{...task,surplus:'fixture-excluded'},
      decisions:[{...decision,note:'fixture-excluded'}],draft:{...draft,other:'fixture-excluded'}}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await mkdir(path.join(dir,'shared-project'));
  await writeFile(path.join(dir,'shared-project','claude.json'),JSON.stringify({
    origin:'http://127.0.0.1:'+server.address().port,token,handoffAvailable:true}));
  const reader=fileURLToPath(new URL('../bin/read-shared-project.mjs',import.meta.url));
  const bridge=fileURLToPath(new URL('../bin/terminal-mcp.mjs',import.meta.url));
  const child=spawn(process.execPath,[bridge,'--shared-project-read','--client','claude','--data-dir',dir],
    {windowsHide:true,stdio:['pipe','pipe','ignore']});
  const exit=once(child,'exit');
  t.after(()=>{if(child.exitCode===null)child.kill();});
  const iterator=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let nextId=0;
  async function rpc(method,params) {
    const id=++nextId;
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    const line=await iterator.next();
    assert.equal(line.done,false);
    const reply=JSON.parse(line.value);
    assert.equal(reply.id,id);
    return reply;
  }
  await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}});
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  assert.deepEqual((await rpc('tools/list',{})).result.tools.map(tool=>tool.name),['continue_this_project']);
  for (const name of ['propose_file_revision','offer_project_handoff']) {
    assert.equal((await rpc('tools/call',{name,arguments:{}})).error.code,-32602);
  }
  assert.equal((await rpc('tools/call',{name:'continue_this_project',arguments:{task:'unbound'}})).result.isError,true);
  assert.equal(requests.length,0);
  const opening=await rpc('tools/call',{name:'continue_this_project',arguments:{}});
  assert.deepEqual(JSON.parse(opening.result.content[0].text),payload);
  child.stdin.end();
  assert.equal((await exit)[0],0);
  const args=[reader,'--current-assignment','--data-dir',dir,'--task',task.id];
  const {stdout}=await promisify(execFile)(process.execPath,args,{timeout:8000,windowsHide:true});
  assert.deepEqual(JSON.parse(stdout),payload);
  code=403;
  await assert.rejects(promisify(execFile)(process.execPath,args,{timeout:8000,windowsHide:true}),error=>
    error.code===1 && error.stdout==='' && !error.stderr.includes('fixture-excluded') && !error.stderr.includes(token));
  assert.equal(requests.length,3);
  for (const request of requests) {
    assert.equal(request.url,'/api/connector/shared-project/read-continuation');
    assert.equal(request.authorization,'Bearer '+token);
  }
});
