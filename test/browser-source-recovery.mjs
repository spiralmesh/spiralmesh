import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {copyFile,mkdir,mkdtemp,readdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {openControl} from './local-browser-control.mjs';

const [browserPath,destination,replayDirectory]=process.argv.slice(2);
if(!browserPath || !destination) throw Error('Pass an installed Chromium browser and a new evidence folder.');
const out=path.resolve(destination);
await mkdir(out,{recursive:true});
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=await realpath(os.tmpdir());
const work=await mkdtemp(path.join(temp,'spiralmesh-source-browser-'));
const data=path.join(work,'state'), profile=path.join(work,'browser');
const children=[];
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
  /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|LANG|LC_ALL)$/i.test(k)));
if(replayDirectory==='--customer-route-preflight' && process.env.OLLAMA_MODELS)
  env.OLLAMA_MODELS=process.env.OLLAMA_MODELS;
const evidence={format:'spiralmesh.browser-source.v1',mode:'offline; simulated workers; actual protected project checks',screens:[]};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const save=(file,content)=>writeFile(path.join(out,file),content,{flag:'wx'});
let control;
function launch(exe,args) {
  const p=spawn(exe,args,{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  p.on('error',e=>{p.failure=e.message;});p.stderr.resume();children.push(p);return p;
}
async function until(check,label) {
  const deadline=Date.now()+45000;
  do { const ok=await check(); if(ok) return ok; await wait(100); } while(Date.now()<deadline);
  throw Error('Timed out waiting for '+label);
}
async function openApp(dataDirectory=data) {
  const mode=replayDirectory==='--customer-route-preflight'?[]:['--demo'];
  const app=launch(process.execPath,['bin/spiralmesh.mjs','--workspace',...mode,'--data-dir',dataDirectory,'--port','0']);
  let output='';
  app.stdout.setEncoding('utf8').on('data',line=>{output=(output+line).slice(-4096);});
  const url=await until(()=>{
    if(app.failure||app.exitCode!==null) throw Error('Workspace did not start');
    return output.match(/http:\/\/127\.0\.0\.1:\d+\/launch\?t=[a-f\d]+/)?.[0];
  },'workspace');
  return {app,url};
}
async function stop(p) {
  if(!p?.pid || p.exitCode!==null || p.signalCode!==null) return;
  const done=once(p,'close');p.kill();await Promise.race([done,wait(3000)]);
}
try {
  let {app,url}=await openApp();
  const browser=launch(browserPath,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,
    '--disable-background-networking','--disable-component-update','--no-default-browser-check','--no-first-run',
    '--disable-sync','--disable-extensions','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=localhost;127.0.0.1','about:blank']);
  browser.stdout.resume();
  const port=await until(async()=>{
    if(browser.failure || browser.exitCode!==null) throw Error('Chromium did not start');
    try{return (await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0];}
    catch(e){if(!['ENOENT','EBUSY','EACCES'].includes(e.code)) throw e;}
  },'browser');
  control=await openControl(port);
  const {command,evaluate}=control;
  const dom=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const visible=selector=>until(()=>evaluate('Boolean('+dom(selector)+'?.getClientRects().length)'),selector);
  const click=async selector=>{await visible(selector);await evaluate(dom(selector)+'.click()');};
  const read=url=>evaluate('fetch('+JSON.stringify(url)+').then(async r=>{if(!r.ok)throw Error(r.status);return r.json()})');
  async function photo(stage,selector) {
    const element=dom(selector);
    for(const [layout,width,height] of [['desktop',1366,900],['narrow',390,844]]) {
      await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await evaluate(element+'.scrollIntoView({block:"start"})');
      await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
      const scroll=await evaluate('document.documentElement.scrollWidth');
      assert.ok(scroll<=width,stage+' overflows '+layout+' to '+scroll);
      await save(stage+'-'+layout+'.png',Buffer.from((await command('Page.captureScreenshot',{format:'png'})).data,'base64'));
      evidence.screens.push({stage,layout,width,height,scrollWidth:scroll});
    }
  }
  await command('Page.navigate',{url});
  await visible('#source-readiness .prerequisites');
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("#source-readiness .prerequisites > li > strong"),n=>n.textContent)'),['Isolated test runner','Local builder','Independent local reviewer']);
  assert.equal(await evaluate('document.querySelector("#optional-integrations").open'),false);
  const initialState=await read('/api/state');
  assert.equal(initialState.offlineOnly,replayDirectory!=='--customer-route-preflight');assert.equal(initialState.jobs.length,0);
  evidence.browser=(await command('Browser.getVersion')).product;
  if(replayDirectory==='--customer-route-preflight') {
    await checkUnavailableRoute();
  } else if(replayDirectory==='--author-scope') {
    await checkCustomerAuthoring();
  } else {
  await photo('01-setup','#source-readiness');
  await click('#open-project');await click('#rc-recovery');await visible('#project-check-preview code');
  evidence.commands=await evaluate('Array.from(document.querySelectorAll("#project-check-preview code"),e=>e.textContent)');
  assert.deepEqual(evidence.commands,['node test/test.js','node test/ini.js','node test/nested-env-vars.js','node test/parser-path.js']);
  evidence.request=await evaluate(dom('#project-request')+'.value');
  evidence.roles=await evaluate('["builder","checker","backup"].map(k=>document.getElementById("project-"+k).selectedOptions[0].textContent)');
  assert(evidence.roles[0].includes('Stand-in') && evidence.roles[1].includes('Stand-in'));
  await photo('02-project','#project-check-preview');
  await click('#review-project-plan');await visible('.consent-box');
  evidence.terms=await evaluate(dom('.consent-box')+'.innerText');
  const receiptPath=await evaluate(dom('a[href$="/receipt"]')+'.pathname');
  const route=receiptPath.slice(0,-'/receipt'.length);
  const draft=await read(route);
  assert.equal(draft.status,'draft');assert.equal(draft.attempts.length,0);
  evidence.startingChecks=draft.baselineRun.results.map(r=>({label:r.label,status:r.status}));
  assert.deepEqual(evidence.startingChecks.map(r=>r.status),['passed','passed','passed','failed']);
  await photo('03-consent','.consent');
  await click('.consent button.primary');
  await until(async()=>{const j=await read(route);return j.status!=='draft' && j.status!=='running' && j;},'offline outcome');
  const held=await read(route);
  assert(held.attempts.length>0);assert(!held.acceptance || held.acceptance.exception);
  await visible('#source-job-state');await visible('#project-review-state');
  assert.match(await evaluate(dom('#project-review-state')+'.textContent'),/pending|without independent credit/);
  await photo('04-held','.project-result');
  const stopJob='Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="Stop this job")';
  await evaluate(stopJob+'.click()');
  await until(async()=> (await read(route)).status==='stopped','owner Stop');
  const before=await read(receiptPath);
  assert.equal(before.job.status,'stopped');
  evidence.held={status:held.status,reason:held.blocked?.reason ?? null,attempts:held.attempts.length};
  evidence.receiptSha256=digest(before);
  evidence.firstProcessStandInCalls=(await read('/api/state')).standInCallsThisProcess;
  await save('receipt.json',JSON.stringify(before,null,2)+'\n');
  await stop(app);
  ({app,url}=await openApp());
  await command('Page.navigate',{url});await visible('#open-project');
  const recent='Array.from(document.querySelectorAll("main .cards button")).find(b=>b.textContent.includes('+JSON.stringify(evidence.request.slice(0,80))+'))';
  await until(()=>evaluate('Boolean('+recent+')'),'saved job');
  await evaluate(recent+'.click()');await visible('#project-review-state');
  const after=await read(receiptPath);
  assert.equal(after.job.id,before.job.id);assert.equal(digest(after),digest(before));
  evidence.jobId=after.job.id;
  evidence.reopenedProcessStandInCalls=(await read('/api/state')).standInCallsThisProcess;
  assert.equal(evidence.reopenedProcessStandInCalls,0);
  await photo('05-reopened','.project-result');
  evidence.jobStatus=after.job.status;
  evidence.modelGenerations=0;
  evidence.independentVerdict='pending';
  evidence.nativeControlledInterruptionObserved=false;
  if(replayDirectory) {
    await stop(app);
    const seed=path.resolve(replayDirectory);
    const original=JSON.parse(await readFile(path.join(seed,'identity.json'),'utf8'));
    const replayData=path.join(work,'replay');
    const downloads=path.join(work,'downloads');
    await mkdir(replayData);await mkdir(downloads);
    await copyFile(path.join(seed,'state.json'),path.join(replayData,'state.json'));
    ({app,url}=await openApp(replayData));
    await command('Page.navigate',{url});await visible('#open-project');
    const recentReplay='Array.from(document.querySelectorAll("main .cards button")).find(b=>b.textContent.includes('+JSON.stringify(original.request)+'))';
    await until(()=>evaluate('Boolean('+recentReplay+')'),'controlled replay job');
    await evaluate(recentReplay+'.click()');
    const link='a[href$="/checked-copy"]';
    await visible(link);await visible('#source-interruption');
    const replay=await read('/api/jobs/'+encodeURIComponent(original.jobId));
    assert.equal(replay.status,'paused');assert.equal(replay.checkRuns.at(-1).status,'passed');
    assert.equal(replay.acceptance,null);assert.match(await evaluate(dom('#project-review-state')+'.innerText'),/pending/);
    await photo('06-scripted-checked-copy','.project-result');
    await command('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});
    await click(link);
    const filename=await until(async()=>(await readdir(downloads)).find(n=>n.endsWith('.zip')),'checked ZIP download');
    const bytes=await readFile(path.join(downloads,filename));
    const sha256=createHash('sha256').update(bytes).digest('hex');
    assert.equal(sha256,original.archiveSha256);
    assert.deepEqual(bytes,await readFile(path.join(seed,'checked-output.zip')));
    const state=await read('/api/state');
    assert.equal(state.standInCallsThisProcess,0);
    evidence.separateControlledReplay={jobId:original.jobId,case:original.case,status:replay.status,
      latestTests:replay.checkRuns.at(-1).status,independentVerdict:'pending',archiveSha256:sha256,
      browserDownloadedBytes:bytes.length,reopenedDispatches:0};
  }
  await save('observed.json',JSON.stringify(evidence,null,2)+'\n');
  console.log('PASS: imported rc; measured all four baseline checks; observed the offline hold and owner Stop; reopened identical receipt in a fresh process with zero dispatches.');
  }

  async function checkCustomerAuthoring() {
    const folder=path.join(work,'packet-count'),tests=path.join(folder,'test');
    const initial={
      'index.js':'module.exports = count => count / 5;\n',
      'test/packets.js':"const assert = require('node:assert/strict');\nconst packets = require('../index.js');\nassert.equal(packets(6),2);\n",
      'untouched.js':'module.exports = 42;\n',
    };
    await mkdir(tests,{recursive:true});
    for(const [name,text] of Object.entries(initial)) await writeFile(path.join(folder,name),text,{flag:'wx'});
    await click('#open-project');
    await visible('#project-folder');
    const input=await command('Runtime.evaluate',{expression:dom('#project-folder')});
    await command('DOM.setFileInputFiles',{objectId:input.result.objectId,files:[folder]});
    await visible('#author-scope');
    const goal='Round the seed count up to whole packets of five.';
    const expectations=['Six seeds need two packets.','Ten seeds need two packets.'];
    async function fill(selector,text) {
      const el=dom(selector);
      await evaluate(el+'.value='+JSON.stringify(text)+';'+el+'.dispatchEvent(new Event("input",{bubbles:true}))');
    }
    await fill('#author-goal',goal);await fill('#author-examples',expectations.join('\n'));
    await click('input[data-scope="writable"][value="index.js"]');
    assert.equal(await evaluate('Boolean('+dom('input[data-scope="writable"][value="test/packets.js"]')+')'),false);
    assert.equal(await evaluate(dom('input[data-scope="checks"][value="test/packets.js"]')+'.checked'),true);
    assert.equal(await evaluate(dom('#review-project-plan')+'.disabled'),true);
    await click('input[data-scope="checks"][value="index.js"]');
    await click('#preview-authored-scope');
    assert.equal(await evaluate('Boolean('+dom('#project-check-preview')+')'),false);
    assert.equal(await evaluate(dom('#review-project-plan')+'.disabled'),true);
    assert.match(await evaluate(dom('main')+'.innerText'),/Each check must stay protected/);
    await click('input[data-scope="checks"][value="index.js"]');
    await photo('01-authored-scope','#author-scope');
    await click('#preview-authored-scope');await visible('#project-check-preview code');
    assert.equal(await evaluate(dom('#project-check-preview code')+'.innerText'),'node test/packets.js');
    assert.deepEqual((await read('/api/state')).jobs,[]);
    await photo('02-check-before-run','#project-check-preview');
    await click('#review-project-plan');await visible('.consent-box');
    const receiptPath=await evaluate(dom('a[href$="/receipt"]')+'.pathname');
    const draft=await read(receiptPath.slice(0,-'/receipt'.length));
    assert.equal(draft.goal,goal);assert.equal(draft.status,'draft');assert.equal(draft.attempts.length,0);
    assert.deepEqual(draft.project.editableFiles,['index.js']);
    assert.deepEqual(draft.project.acceptance.examples,expectations);
    const embedded={format:'spiralmesh.javascript-project.v1',editableFiles:['index.js'],
      commands:[['node','test/packets.js']],changes:[{request:goal,examples:expectations}]};
    const manifestSha256=createHash('sha256').update(JSON.stringify(embedded,null,2)+'\n').digest('hex');
    assert.equal(draft.project.files['spiralmesh-project.json'],manifestSha256);
    assert.deepEqual(JSON.parse(draft.draftSpec.project.files['spiralmesh-project.json']),embedded);
    assert.equal(draft.baselineRun.status,'failed');
    assert.equal((await read('/api/state')).standInCallsThisProcess,0);
    assert.deepEqual((await readdir(folder)).sort(),['index.js','test','untouched.js']);
    for(const [name,text] of Object.entries(initial))assert.equal(await readFile(path.join(folder,name),'utf8'),text);
    await photo('03-bound-consent','#source-scope');
    await click('[data-view="jobs"]');await click('#open-project');await click('#rc-recovery');await visible('#project-check-preview code');
    await click('#edit-project-scope');
    const protectedChecks=await evaluate('Array.from(document.querySelectorAll(\'input[data-scope="checks"]:disabled\'),e=>({file:e.value,checked:e.checked}))');
    assert.equal(protectedChecks.length,4);assert.ok(protectedChecks.every(c=>c.checked && c.file.startsWith('test/')));
    await fill('#author-goal','Return the inferred package directory when the caller supplies no parser.');
    await click('#preview-authored-scope');await visible('#project-check-preview code');
    const protectedAfter=await evaluate('Array.from(document.querySelectorAll("#project-check-preview code"),c=>c.innerText)');
    assert.deepEqual([...protectedAfter].sort(),protectedChecks.map(c=>'node '+c.file).sort());
    evidence.mode='Fresh Chromium profile and fresh workspace on this prepared host; offline; no model calls; actual container baseline.';
    Object.assign(evidence,{goal,examples:expectations,manifest:embedded,manifestSha256,jobId:draft.id,jobStatus:draft.status,
      startingChecks:draft.baselineRun.results,originalFolderUnchanged:true,overlappingCheckRejected:true,
      declaredChecksPreservedDuringReauthoring:protectedAfter,dispatches:0});
    await save('observed.json',JSON.stringify(evidence,null,2)+'\n');
    console.log('PASS: authored a new customer goal on a manifest-free folder, verified its exact private manifest, ran its existing baseline and inspected its pre-consent job with zero dispatches.');
  }

  // SPIRALMESH no longer starts Codex or connects a ChatGPT plan (plan 2, Phase 1). In the customer workspace the setup
  // check, the setup page and the project page offer no Codex or ChatGPT plan item, action or recovery card, and nothing
  // here makes a job. Its readiness runs this PC's real local checks, so it is a manual run, never part of the suite.
  async function checkUnavailableRoute() {
    const ready=await read('/api/source-recovery/readiness');
    assert.equal(Object.hasOwn(ready,'codex'),false);assert.equal(Object.hasOwn(ready,'route'),false);
    for(const id of ['#setup-signin','#setup-client']) assert.equal(await evaluate('Boolean('+dom(id)+')'),false,id);
    assert.doesNotMatch(await evaluate(dom('#source-readiness')+'.innerText'),/Codex|ChatGPT/);
    await photo('01-customer-setup','#source-readiness');
    await click('#open-project');await click('#rc-recovery');await visible('#project-check-preview code');
    for(const id of ['#choose-recovery','#apply-trial-workers','#controlled-interruption']) assert.equal(await evaluate('Boolean('+dom(id)+')'),false,id);
    assert.doesNotMatch(await evaluate('document.querySelector("main").innerText'),/Codex|ChatGPT/);
    await photo('02-customer-project','#claude-recovery');
    assert.equal((await read('/api/state')).jobs.length,0);
    Object.assign(evidence,{mode:'Fresh browser and workspace on this prepared PC. Production client. No Codex or ChatGPT plan route is offered; no job was made.',
      codexOrPlanRoute:'none offered',workerDispatches:0});
    await save('observed.json',JSON.stringify(evidence,null,2)+'\n');
    console.log('PASS: the customer workspace offers no Codex or ChatGPT plan item, setup action or recovery card, and no job was made.');
  }
} finally {
  if(control?.ws.readyState===WebSocket.OPEN) await control.command('Browser.close').catch(()=>{});
  control?.ws.close();
  for(const child of children.reverse()) await stop(child);
  const resolved=await realpath(work);
  assert.equal(path.dirname(resolved),temp);assert.match(path.basename(resolved),/^spiralmesh-source-browser-/);
  await rm(resolved,{recursive:true,maxRetries:6,retryDelay:200});
}
