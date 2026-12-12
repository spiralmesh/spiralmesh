import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareCodexHandoff } from '../src/shared-project-codex.js';

const assignmentId = 'a'.repeat(64);
const sessionToken = 'b'.repeat(64);
const bridge = fileURLToPath(new URL('../bin/terminal-mcp.mjs', import.meta.url));
const fakeBytes = Buffer.from('offline Codex fixture');
const digest = createHash('sha256').update(fakeBytes).digest('hex');

async function tempRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'spiralmesh-codex-test-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith('spiralmesh-codex-test-'));
    await rm(root, {recursive:true, force:true});
  });
  return root;
}

async function fixture(t) {
  const root = await tempRoot(t);
  const client = path.join(root, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
  await mkdir(path.dirname(client), {recursive:true});
  await writeFile(client, fakeBytes);
  const calls = [];
  const launches = [];
  const child = new EventEmitter();
  child.pid = 12345;
  const status = {login:'Logged in using ChatGPT', signer:digest};
  const host = {
    platform:'win32', tmpdir:root,
    env:{LOCALAPPDATA:root, SYSTEMROOT:root, USERPROFILE:root, OPENAI_API_KEY:'test-canary', CODEX_HOME:'bad',
      OPENAI_BASE_URL:'https://invalid.invalid', ANTHROPIC_API_KEY:'test-canary', NODE_OPTIONS:'--bad',
      HTTPS_PROXY:'invalid', PATH:'badpath', SPIRALMESH_HANDOFF_TOKEN:'badtoken'},
    async execFile(bin, args, options) {
      calls.push({bin, args, options});
      if (bin.endsWith('powershell.exe')) return {stdout:status.signer, stderr:''};
      if (bin.endsWith('taskkill.exe')) {
        setImmediate(() => child.emit('close', 1));
        return {stdout:'', stderr:''};
      }
      assert.equal(bin, client);
      assert.deepEqual(args, ['login', 'status']);
      return {stdout:'', stderr:status.login};
    },
    spawn(bin, args, options) {
      launches.push({bin, args, options});
      setImmediate(() => child.emit('spawn'));
      return child;
    }
  };
  return {root, client, calls, launches, child, status, host,
    prepare:() => prepareCodexHandoff({dataDir:root}, host)};
}

test('one owner action launches exactly once with the plan and restricted project MCP in a fresh directory', async t => {
  const f = await fixture(t);
  const prepared = await f.prepare();
  assert.equal(f.calls.length, 2);
  assert.equal(f.launches.length, 0);
  const running = await prepared.start({assignmentId, sessionToken});
  assert.equal(f.calls.length, 3);
  await assert.rejects(prepared.start({assignmentId, sessionToken}), {code:'CODEX_START_ALREADY_USED'});
  assert.equal(f.launches.length, 1);
  const {bin, args, options} = f.launches[0];
  assert.equal(bin, f.client);
  assert.equal(args[0], 'exec');
  assert.equal(options.shell, false);
  assert.equal(options.stdio, 'ignore');
  assert.deepEqual(await readdir(options.cwd), []);
  assert.notEqual(options.cwd, f.root);
  assert.ok(args.includes('--ignore-user-config') && args.includes('--ephemeral'));
  assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(args.includes('forced_login_method="chatgpt"'));
  assert.ok(args.includes('mcp_servers.spiralmesh.enabled_tools=["continue_this_project","propose_file_revision"]'));
  assert.ok(args.includes('mcp_servers.spiralmesh.env_vars=["SPIRALMESH_HANDOFF_ASSIGNMENT","SPIRALMESH_HANDOFF_TOKEN"]'));
  assert.ok(args.includes('shell_tool') && args[args.indexOf('shell_tool') - 1] === '--disable');
  assert.equal(options.env.SPIRALMESH_HANDOFF_TOKEN, sessionToken);
  assert.equal(options.env.SPIRALMESH_HANDOFF_ASSIGNMENT, assignmentId);
  assert.ok(!args.join(' ').includes(sessionToken));
  for (const env of [...f.calls.map(c => c.options.env), options.env]) {
    for (const key of ['CODEX_HOME','OPENAI_API_KEY','OPENAI_BASE_URL','ANTHROPIC_API_KEY','NODE_OPTIONS','HTTPS_PROXY'])
      assert.equal(env[key], undefined, key);
    assert.ok(!env.PATH.includes('badpath'));
  }
  f.child.emit('close', 0);
  assert.deepEqual(await running.completion, {state:'exited', exitCode:0});
  await assert.rejects(access(options.cwd));
});

test('unverified executable, changed executable, wrong or changed payer, missing grant and Stop all prevent launch', async t => {
  const f = await fixture(t);
  f.status.signer='';
  await assert.rejects(f.prepare(), {code:'CODEX_INSTALL_UNVERIFIED'});
  f.status.signer=digest;
  f.status.login='Logged in using an API key';
  await assert.rejects(f.prepare(), {code:'CODEX_CHATGPT_SIGN_IN_REQUIRED'});
  f.status.login='Logged in using ChatGPT';
  const changedPayer=await f.prepare();
  f.status.login='Logged in using an API key';
  await assert.rejects(changedPayer.start({assignmentId,sessionToken}), {code:'CODEX_CHATGPT_SIGN_IN_REQUIRED'});
  f.status.login='Logged in using ChatGPT';
  await assert.rejects((await f.prepare()).start({assignmentId}), {code:'CODEX_ASSIGNMENT_REQUIRED'});
  await assert.rejects((await f.prepare()).start({assignmentId,sessionToken,signal:AbortSignal.abort()}), {code:'CODEX_HANDOFF_STOPPED'});
  await assert.rejects((await f.prepare()).start({assignmentId,sessionToken,beforeSpawn:async()=>{
    throw Object.assign(new Error('Grant changed'),{code:'PROJECT_CHANGED_REOPEN'});
  }}),{code:'PROJECT_CHANGED_REOPEN'});
  const changed=await f.prepare();
  await writeFile(f.client, 'different client');
  await assert.rejects(changed.start({assignmentId,sessionToken}), {code:'CODEX_INSTALL_CHANGED'});
  assert.equal(f.launches.length,0);
});

// F-W8 (THE_BRIDGE's run of 2026-12-11 on 22b4b6f): task 6 waited for a press because the signature check of codex.exe
// ran out of time, though the same bytes had passed for task 2. The cause is not known.
const timeoutError = () => Object.assign(new Error('Command failed'), {code:null, killed:true, signal:'SIGTERM', timedOut:true});
const exitError = code => Object.assign(new Error('Command failed'), {code, killed:false, signal:null, timedOut:false});
const callsTo = (f, name) => f.calls.filter(call => call.bin.endsWith(name));

test('F-W8: bytes that passed the signature check are not checked by PowerShell again in this session; the sign-in is', async t => {
  const f = await fixture(t);
  const verified = new Map();
  const prepare = () => prepareCodexHandoff({dataDir:f.root}, {...f.host, verified});
  await prepare();
  await prepare();
  await (await prepare()).start({assignmentId, sessionToken});
  assert.equal(callsTo(f, 'powershell.exe').length, 1, 'one signature check for the same bytes');
  assert.equal(f.calls.filter(call => call.bin === f.client).length, 4, 'every hand-off still checks the sign-in');
  assert.equal(verified.get(f.client), digest);
  // Another session has no memory of these bytes: it checks them again.
  await prepareCodexHandoff({dataDir:f.root}, {...f.host, verified:new Map()});
  assert.equal(callsTo(f, 'powershell.exe').length, 2);
});

test('F-W8: changed bytes are checked by PowerShell again, and refused when that check refuses them', async t => {
  const f = await fixture(t);
  const verified = new Map();
  const prepare = () => prepareCodexHandoff({dataDir:f.root}, {...f.host, verified});
  await prepare();
  const other = Buffer.from('another signed Codex fixture');
  await writeFile(f.client, other);
  f.status.signer = createHash('sha256').update(other).digest('hex');
  await prepare();
  assert.equal(callsTo(f, 'powershell.exe').length, 2, 'new bytes get their own signature check');
  await writeFile(f.client, 'unsigned bytes');
  f.status.signer = '';
  await assert.rejects(prepare(), {code:'CODEX_INSTALL_UNVERIFIED'});
  assert.equal(callsTo(f, 'powershell.exe').length, 3);
  assert.equal(f.launches.length, 0);
});

test('F-W8: a signature check that ran out of time is tried once more; two in a row say the check was too slow, and there is no third', async t => {
  const f = await fixture(t);
  const run = f.host.execFile;
  let slow = 1;
  const host = {...f.host, verified:new Map(), async execFile(bin, args, options) {
    if (bin.endsWith('powershell.exe') && slow-- > 0) { f.calls.push({bin, args, options}); throw timeoutError(); }
    return run(bin, args, options);
  }};
  await prepareCodexHandoff({dataDir:f.root}, host);
  assert.equal(callsTo(f, 'powershell.exe').length, 2);
  for (const call of callsTo(f, 'powershell.exe')) assert.equal(call.options.timeout, 25_000);
  slow = 2;
  host.verified = new Map();
  await assert.rejects(prepareCodexHandoff({dataDir:f.root}, host), {code:'CODEX_CHECK_TIMED_OUT'});
  assert.equal(callsTo(f, 'powershell.exe').length, 4, 'two more runs, not three');
});

test('F-W8: a signature check that answered no is final, and the next hand-off checks again', async t => {
  const f = await fixture(t);
  const run = f.host.execFile;
  const host = {...f.host, verified:new Map(), async execFile(bin, args, options) {
    if (bin.endsWith('powershell.exe')) { f.calls.push({bin, args, options}); throw exitError(2); }
    return run(bin, args, options);
  }};
  await assert.rejects(prepareCodexHandoff({dataDir:f.root}, host), {code:'CODEX_INSTALL_UNVERIFIED'});
  assert.equal(callsTo(f, 'powershell.exe').length, 1, 'a refusal is not tried again');
  await assert.rejects(prepareCodexHandoff({dataDir:f.root}, host), {code:'CODEX_INSTALL_UNVERIFIED'});
  assert.equal(callsTo(f, 'powershell.exe').length, 2, 'refused bytes are not remembered');
  assert.equal(host.verified.size, 0);
});

test('F-W8: a sign-in check that ran out of time is tried once more; two in a row say the check was too slow; a wrong answer is final', async t => {
  const f = await fixture(t);
  const run = f.host.execFile;
  let slow = 1;
  const host = {...f.host, verified:new Map(), async execFile(bin, args, options) {
    if (bin === f.client && slow-- > 0) { f.calls.push({bin, args, options}); throw timeoutError(); }
    return run(bin, args, options);
  }};
  await prepareCodexHandoff({dataDir:f.root}, host);
  const signIns = () => f.calls.filter(call => call.bin === f.client);
  assert.equal(signIns().length, 2);
  for (const call of signIns()) assert.equal(call.options.timeout, 15_000);
  slow = 2;
  await assert.rejects(prepareCodexHandoff({dataDir:f.root}, host), {code:'CODEX_CHECK_TIMED_OUT'});
  assert.equal(signIns().length, 4, 'two more runs, not three');
  f.status.login = 'Not logged in';
  await assert.rejects(prepareCodexHandoff({dataDir:f.root}, host), {code:'CODEX_CHATGPT_SIGN_IN_REQUIRED'});
  assert.equal(signIns().length, 5, 'a wrong answer is not tried again');
});

test('F-W8: the screens have their own line for a check that ran out of time twice, and it sends the owner to no install or sign-in', () => {
  const app = readFileSync(new URL('../ui/app.js', import.meta.url), 'utf8');
  const reasons = app.slice(app.indexOf('const CODEX_REASONS = {'), app.indexOf('const PROJECT_REASONS = {'));
  const line = /^  CODEX_CHECK_TIMED_OUT: '([^']+)',$/m.exec(reasons)?.[1];
  assert.ok(line, 'the work screen has a line for CODEX_CHECK_TIMED_OUT');
  assert.match(line, /took too long, twice/);
  assert.doesNotMatch(line, /install|update|sign in/i);
  const toast = /^  CODEX_CHECK_TIMED_OUT: '([^']+)',$/m.exec(app.slice(0, app.indexOf('const CODEX_REASONS = {')))?.[1];
  assert.match(toast ?? '', /took too long, twice/);
});

test('Stop closes the single owned Windows process tree once with no restart or lookup by name', async t => {
  const f = await fixture(t);
  const abort = new AbortController();
  const running = await (await f.prepare()).start({assignmentId, sessionToken, signal:abort.signal});
  abort.abort();
  await running.stop();
  const result=await running.completion;
  assert.equal(result.state,'stopped');
  await running.stop();
  const kills=f.calls.filter(c => c.bin.endsWith('taskkill.exe'));
  assert.equal(kills.length,1);
  assert.deepEqual(kills[0].args,['/PID','12345','/T','/F']);
  assert.equal(f.launches.length,1);
});

async function rpc(dataDir, environment, frames) {
  const env = {...process.env, ...environment};
  const child = spawn(process.execPath, [bridge,'--shared-project','--client','codex','--data-dir',dataDir],
    {env,stdio:['pipe','pipe','pipe'],windowsHide:true,timeout:10_000});
  const out=[];
  child.stdout.on('data', chunk => out.push(chunk));
  child.stderr.resume();
  const exited=once(child,'close');
  child.stdin.end(frames.map(f=>JSON.stringify(f)).join('\n') + '\n');
  const [code]=await exited;
  const stdout=Buffer.concat(out).toString().trim();
  return {code,stdout,rows:stdout ? stdout.split('\n').map(line=>JSON.parse(line)) : []};
}

test('actual stdio MCP binds reads and submissions to the launch, hides capability, refuses incomplete binding',async t => {
  const root=await tempRoot(t);
  const requests=[];
  const http=createServer((req,res)=>{
    requests.push({url:req.url,headers:req.headers});
    req.resume();
    res.writeHead(200,{'content-type':'application/json'});
    res.end('{"ok":true}');
  });
  http.listen(0,'127.0.0.1');
  await once(http,'listening');
  t.after(()=>new Promise(resolve=>http.close(resolve)));
  await mkdir(path.join(root,'shared-project'));
  await writeFile(path.join(root,'shared-project','codex.json'),JSON.stringify({
    origin:'http://127.0.0.1:'+http.address().port, token:'c'.repeat(64), handoffAvailable:true
  }));
  const frame=(id,method,params)=>({jsonrpc:'2.0',id,method,params});
  const frames=[
    frame(1,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'offline',version:'1'}}),
    frame(2,'tools/list',{}),
    frame(3,'tools/call',{name:'continue_this_project',arguments:{}}),
    frame(4,'tools/call',{name:'propose_file_revision',arguments:{path:'sample.txt',text:'sample'}}),
    frame(5,'tools/call',{name:'offer_project_handoff',arguments:{}})
  ];
  const reply=await rpc(root,{SPIRALMESH_HANDOFF_ASSIGNMENT:assignmentId,SPIRALMESH_HANDOFF_TOKEN:sessionToken},frames);
  assert.equal(reply.code,0);
  assert.deepEqual(reply.rows[1].result.tools.map(t=>t.name),['continue_this_project','propose_file_revision']);
  assert.equal(reply.rows[4].error.code,-32602);
  assert.equal(reply.stdout.includes(sessionToken),false);
  assert.deepEqual(requests.map(r=>r.url),['/api/connector/shared-project/open','/api/connector/shared-project/propose']);
  for (const request of requests) {
    assert.equal(request.headers['x-spiralmesh-handoff-token'],sessionToken);
    assert.equal(request.headers['x-spiralmesh-handoff-assignment'],assignmentId);
    assert.equal(request.headers['x-spiralmesh-project-session'],requests[0].headers['x-spiralmesh-project-session']);
  }
  const invalid=await rpc(root,{SPIRALMESH_HANDOFF_ASSIGNMENT:assignmentId,SPIRALMESH_HANDOFF_TOKEN:''},frames);
  assert.notEqual(invalid.code,0);
  assert.equal(requests.length,2);
});
