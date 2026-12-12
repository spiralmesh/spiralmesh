// Start the ordinary project workspace with local stand-ins and exercise it in a fresh browser.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { verifyReceipt } from '../src/jobs.js';
import { connectorRoundTrip } from './connector-roundtrip.mjs';

const [browserPath, out] = process.argv.slice(2);
try { await access(browserPath); }
catch {
  console.error('BLOCKED: browser-project requires the path of an installed Chrome, Chromium or Edge.');
  process.exit(2);
}
const root = fileURLToPath(new URL('../',import.meta.url));
const temp = await mkdtemp(path.join(os.tmpdir(),'spiralmesh-project-ui-'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const version = JSON.parse(await readFile(path.join(root,'package.json'),'utf8')).version;
const evidence = { mode: 'normal project workspace, offline local stand-ins', status:'NOT_RUN', version,
  platform:process.platform, architecture:process.arch, node:process.version, projects:[] };
const children = [];
let sentinelRequests=0;
const sentinel=createServer((req,res)=>{
  sentinelRequests++;
  res.writeHead(204,{'access-control-allow-origin':'*'}); res.end();
});
let socket;
let closing;

async function wait(read, reason, timeout=30_000) {
  const until = Date.now()+timeout;
  do {
    const result = await read();
    if (result) return result;
    await sleep(80);
  } while (Date.now() < until);
  throw Error(reason);
}
async function put(name,data) {
  if (!out) return;
  const dest = path.join(out,name);
  await mkdir(path.dirname(dest),{recursive:true});
  await writeFile(dest,data);
}
const putJSON = (name,data) => put(name,JSON.stringify(data,null,2)+'\n');
async function fileHashes(dir) {
  const result={};
  for (const name of (await readdir(dir)).sort()) result[name]=sha(await readFile(path.join(dir,name)));
  return result;
}
function start(file,args) {
  // Credentials and user-supplied worker configuration are outside the controlled launch.
  const env=Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMFILES(?:\(X86\))?|LANG|LC_ALL)$/i.test(key)));
  const child=spawn(file,args,{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  child.on('error', error=>{ child.startFailure=error.code || 'spawn failure'; });
  child.stderr.resume();
  children.push(child);
  return child;
}
import { openControl } from './local-browser-control.mjs';
const projects=[
  {name:'developer-seed-library',category:'Wildflowers',miss:'pea',hit:'spring',selected:'seed-17',ids:['seed-17','seed-23','seed-41','seed-58']},
  {name:'developer-tool-library',category:'Garden',miss:'drill',hit:'shears',selected:'tool-418',ids:['tool-104','tool-209','tool-340','tool-418'],alternate:true},
];

let startingBrowser=false;
try {
  const bin=path.join(root,'bin','spiralmesh.mjs');
  const server=start(process.execPath,[bin,'--workspace','--demo','--data-dir',path.join(temp,'data')]);
  let log='';
  server.stdout.setEncoding('utf8').on('data',text=>{log=(log+text).slice(-12_000);});
  const launch=await wait(()=>{
    if(server.startFailure || server.exitCode!==null) throw Error('Workspace process could not start');
    return log.match(/http:\/\/127\.0\.0\.1:\d+\/launch\?t=[a-f0-9]+/i)?.[0];
  },'Workspace launch URL did not appear');
  const profile=path.join(temp,'browser');
  startingBrowser=true;
  const browser=start(browserPath,[
    '--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--disable-extensions',
    '--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run',
    '--no-default-browser-check','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=localhost;127.0.0.1;127.0.0.2','about:blank'
  ]);
  browser.stdout.resume();
  const port=await wait(async()=>{
    if(browser.startFailure || browser.exitCode!==null) throw Error('Installed browser failed to initialize');
    try { return (await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]; }
    catch(e){ if(!['ENOENT','EBUSY','EACCES'].includes(e.code)) throw e; }
  },'Installed browser did not expose its private test target');
  const owner=await openControl(port);
  let {command,evaluate}=owner;
  socket=owner.ws;
  closing=command;
  startingBrowser=false;
  const selector=s=>'document.querySelector('+JSON.stringify(s)+')';
  const label=t=>'Array.from(document.querySelectorAll("button,a")).find(e=>e.textContent.trim()==='+JSON.stringify(t)+')';
  const visible=expr=>evaluate('Boolean(('+expr+')?.getClientRects().length && !('+expr+').disabled)');
  const readApi=url=>evaluate('fetch('+JSON.stringify(url)+').then(r=>{if(!r.ok) throw Error(r.status);return r.json()})');
  async function key(name) {
    const code={Tab:9,Enter:13,Home:36,ArrowDown:40}[name];
    await command('Input.dispatchKeyEvent',{type:'rawKeyDown',key:name,code:name,windowsVirtualKeyCode:code});
    if(name==='Enter') await command('Input.dispatchKeyEvent',{type:'char',key:name,code:name,text:'\r',windowsVirtualKeyCode:code});
    await command('Input.dispatchKeyEvent',{type:'keyUp',key:name,code:name,windowsVirtualKeyCode:code});
  }
  async function keyboardFocus(expr) {
    await wait(()=>visible(expr),'Missing keyboard target '+expr);
    for(let tabs=0;tabs<=80;tabs++) {
      if(await evaluate('document.activeElement===('+expr+')')) return;
      await key('Tab');
    }
    throw Error('Control not reachable using Tab: '+expr);
  }
  async function keyboardActivate(expr) {await keyboardFocus(expr);await key('Enter');}
  async function chooseLabel(id,text) {
    const field=selector(id);
    await keyboardFocus(field);
    const index=await evaluate('Array.from('+field+'.options,e=>e.textContent.trim()).indexOf('+JSON.stringify(text)+')');
    assert.ok(index>=0,'Missing selection '+text);
    await key('Home');
    for(let i=0;i<index;i++) await key('ArrowDown');
    await key('Enter');
    assert.equal(await evaluate(field+'.selectedOptions[0].textContent.trim()'),text);
  }
  async function capture(name) {
    if(out) await put(name+'.png',Buffer.from((await command('Page.captureScreenshot',{format:'png'})).data,'base64'));
  }
  const viewport=(width,height)=>command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  async function narrow() {
    await viewport(375,812);
    assert.equal(await evaluate('window.innerWidth'),375);
    if(await evaluate('document.documentElement.scrollWidth>innerWidth')) {
      const overflow=await evaluate('Array.from(document.querySelectorAll("main *,header *")).filter(e=>e.getBoundingClientRect().right>innerWidth+1 || (e.clientWidth && e.scrollWidth>e.clientWidth+2)).slice(-8).map(e=>e.tagName+"."+e.className+" ("+e.scrollWidth+"px)")');
      await capture('layout-failure');
      throw Error('375 px viewport overflows in '+await evaluate('document.querySelector("h1")?.textContent')+' at '+overflow.join(', '));
    }
  }
  evidence.browser=(await command('Browser.getVersion')).product;
  await command('Page.navigate',{url:launch});
  await wait(()=>visible(selector('#open-project')),'Normal workspace did not expose Open project');
  const state=await readApi('/api/state');
  assert.ok(state.offlineOnly && state.projectWorkspace && state.jobs.length===0);
  await keyboardFocus(selector('#stop-all'));
  const focusRing = await evaluate(`(() => {
    const focused = document.activeElement;
    const style = getComputedStyle(focused);
    return {keyboardVisible:focused.matches(':focus-visible'),style:style.outlineStyle,
      width:parseFloat(style.outlineWidth),color:style.outlineColor};
  })()`);
  assert.ok(focusRing.keyboardVisible && focusRing.style === 'solid' && focusRing.width >= 2,
    'Keyboard focus needs a visible outline on the Stop control.');
  assert.ok(!['transparent','rgba(0, 0, 0, 0)'].includes(focusRing.color));
  evidence.stopKeyboardFocusRing=focusRing;
  evidence.stopReachableByTab=true;
  sentinel.listen(0,'127.0.0.1');
  await once(sentinel,'listening');
  const probeUrl='http://127.0.0.1:'+sentinel.address().port+'/preview-isolation-test';
  assert.equal((await fetch(probeUrl)).status,204);
  assert.equal(sentinelRequests,1,'The explicitly local, harmless test listener must be reachable');
  for (const fixture of projects) {
    const dir=path.join(temp,fixture.name);
    await cp(path.join(root,'examples',fixture.name),dir,{recursive:true});
    const before=await fileHashes(dir);
    await narrow();
    await keyboardActivate(selector('#open-project'));
    await wait(()=>evaluate('Boolean('+selector('#project-folder')+')'),'Project form did not appear');
    assert.match(await evaluate('document.querySelector("#library-limits").innerText'), /five UTF-8 files.*32 KiB.*64 KiB/i);
    if (fixture.alternate) {
      await keyboardActivate(selector('#'+fixture.name));
    } else {
      const doc=await command('DOM.getDocument');
      const {nodeId}=await command('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#project-folder'});
      await command('DOM.setFileInputFiles',{nodeId,files:[dir]});
    }
    const plan=selector('#review-project-plan');
    await wait(()=>visible(plan),'A supported imported folder could not proceed');
    assert.match(await evaluate('document.querySelector("main").innerText'),/5 files copied/i);
    if (fixture.alternate) {
      await evaluate(selector('#project-request')+'.focus()');
      await key('Home'); await key('ArrowDown'); await key('Enter');
      await chooseLabel('#project-checker','Stand-in checker that goes offline');
      await chooseLabel('#project-backup','Stand-in backup');
    }
    await capture(fixture.name+'/01-source');
    await keyboardActivate(plan);
    await wait(()=>visible(label('Agree and start')),'The review plan did not show an approval control');
    const created=(await readApi('/api/state')).jobs.find(j=>j.status==='draft');
    assert.ok(created,'Draft must exist before sending any work');
    const base='/api/jobs/'+created.id;
    const draft=await readApi(base);
    const spec=draft.draftSpec;
    const offer = await evaluate('document.querySelector(".consent-box").innerText');
    const rows = JSON.parse(spec.project.files['items.js'].match(/= (\[[\s\S]*\]);/)[1]);
    assert.ok(offer.includes('Search '+JSON.stringify(rows[0].title)+' in '+JSON.stringify(rows[0].category)));
    assert.ok(offer.includes('should show no items.'));
    assert.ok(offer.includes('show all '+rows.length+' original items.'));
    assert.equal(spec.projectId,'static-project-repair');
    for(const [name,digest] of Object.entries(before)) assert.equal(sha(spec.project.files[name]),digest);
    assert.match(spec.project.request,fixture.alternate?/titles only/i:/titles and descriptions/i);
    await narrow();
    await evaluate('document.querySelector(".consent-box")?.scrollIntoView({block:"start"}); window.scrollBy(0,-document.querySelector("header").offsetHeight-8)');
    await capture(fixture.name+'/02-approved-scope');
    await keyboardActivate(label('Agree and start'));
    await wait(()=>visible(label('Open result')),'No checked result appeared after consent',80_000);
    const job=await readApi(base);
    assert.equal(job.status,'complete');
    const receipt=await readApi(base+'/receipt'), checkpoint=await readApi(base+'/checkpoint');
    const verified=await verifyReceipt(receipt,checkpoint);
    assert.ok(verified.ok && verified.anchored,'Downloaded receipt must match its checkpoint');
    assert.equal(created.id,receipt.job.id);
    if(fixture.alternate) {
      assert.equal(receipt.handoffs.length,1);
      assert.ok(receipt.handoffs[0].states.accepted);
      assert.equal(receipt.acceptance.reviewerLabel,'Stand-in backup');
    }
    const check=receipt.checkRuns.find(r=>r.id===receipt.acceptance?.checkRunId);
    assert.equal(check?.execution?.exitCode,0);
    assert.equal(check.candidateHash,receipt.acceptance?.candidateHash);
    assert.equal(receipt.baselineRun.status,'failed');
    assert.equal(receipt.baselineRun.exitCode??receipt.baselineRun.execution?.exitCode,1,'No actual failed behavior recorded');
    await narrow();
    await evaluate('document.querySelector(".project-result").scrollIntoView({block:"center"})');
    await capture(fixture.name+'/03-result-mobile');
    const link=await evaluate('('+label('Open result')+').href');
    assert.equal(new URL(link).hostname,'127.0.0.1');
    const download=await evaluate('('+label('Download project ZIP')+').href');
    const zip=Buffer.from(await evaluate('fetch('+JSON.stringify(download)+').then(async r=>{if(!r.ok)throw Error(r.status);return Array.from(new Uint8Array(await r.arrayBuffer()))})'));
    assert.equal(zip.readUInt32LE(0),0x04034b50);
    await put(fixture.name+'/checked-project.zip',zip);
    await putJSON(fixture.name+'/receipt.json',receipt);
    await putJSON(fixture.name+'/checkpoint.json',checkpoint);
    await keyboardActivate(label('Open result'));
    const previewTarget=await wait(async()=>{
      const targets=await command('Target.getTargets');
      return targets.targetInfos.find(t=>t.type==='page' && t.targetId!==owner.id && t.url.startsWith('http://127.0.0.2:'));
    },'Open result did not open a separate local preview');
    const result=await openControl(port,previewTarget.targetId);
    command=result.command; evaluate=result.evaluate;
    await command('Page.bringToFront');
    await wait(()=>visible(selector('#query')),'Delivered result did not render');
    const preview=await evaluate('location.origin');
    assert.notEqual(preview,new URL(launch).origin,'Preview must use a separate origin');
    const isolated=await evaluate('(async()=>{'+
      'let cookieAccess="readable";try{void document.cookie}catch(e){cookieAccess=e.name}'+
      'const violation=new Promise(resolve=>{const timer=setTimeout(()=>resolve(null),1500);'+
      'document.addEventListener("securitypolicyviolation",e=>{if(e.effectiveDirective==="connect-src"){clearTimeout(timer);resolve(e.effectiveDirective)}},{once:true})});'+
      'let request="allowed";try{await fetch('+JSON.stringify(probeUrl)+')}catch(e){request=e.name}'+
      'return {openerIsNull:window.opener===null,cookieAccess,request,directive:await violation}})()');
    assert.deepEqual(isolated,{openerIsNull:true,cookieAccess:'SecurityError',request:'TypeError',directive:'connect-src'});
    assert.equal(sentinelRequests,1,'Preview request reached the local listener despite the CSP');
    const ids=()=>evaluate('Array.from(document.querySelectorAll("#results li"),el=>el.dataset.id)');
    assert.deepEqual(await ids(),fixture.ids);
    const select=selector('#category'), query=selector('#query');
    await evaluate(select+'.focus()');
    // Move to the named category with the select control's normal keyboard handler.
    await key('Home');
    const idx=await evaluate('Array.from('+select+'.options,opt=>opt.value).indexOf('+JSON.stringify(fixture.category)+')');
    assert.ok(idx>0);
    for(let i=0;i<idx;i++) await key('ArrowDown');
    await key('Enter');
    assert.equal(await evaluate(select+'.value'),fixture.category);
    async function search(text) {
      await evaluate(query+'.focus();'+query+'.select()');
      await command('Input.insertText',{text});
    }
    await search(fixture.miss);
    assert.deepEqual(await ids(),[]);
    if (fixture.alternate) {
      await search('portable'); // Present in the description alone. This request chose titles.
      assert.deepEqual(await ids(),[]);
    }
    await search(fixture.hit);
    assert.deepEqual(await ids(),[fixture.selected]);
    await narrow();
    await capture(fixture.name+'/04-filtered-preview');
    await keyboardActivate(selector('#reset'));
    assert.equal(await evaluate(select+'.value'), '');
    assert.equal(await evaluate(query+'.value'), '');
    assert.deepEqual(await ids(),fixture.ids);
    await capture(fixture.name+'/05-reset-preview');
    assert.deepEqual(await fileHashes(dir),before,'The imported project folder was modified');
    evidence.projects.push({fixture:fixture.name,jobId:created.id,approvalDigest:draft.card.digest,
      baselineSha256:before,acceptedCandidateSha256:check.candidateHash,checkId:check.id,
      submittedBy:fixture.alternate?'built-in example button':'browser directory picker',request:spec.project.request,
      checkedProjectZipSha256:sha(zip),verifiedReceipt:true,keyboard:true,viewportWidth:375,
      acceptedHandoffs:receipt.handoffs.filter(h=>h.states.accepted).length,
      previewIsolation:{...isolated,requestsFromPreview:sentinelRequests-1},
      filteredResult:fixture.selected,resetIds:fixture.ids,originalUnchanged:true});
    command=owner.command; evaluate=owner.evaluate;
    result.ws.close();
    await command('Target.closeTarget',{targetId:previewTarget.targetId});
    await command('Page.bringToFront');
    await command('Page.navigate',{url:new URL('/',launch).href});
    await wait(()=>visible(selector('#open-project')),'Could not return to the project workspace');
  }
  // Exercise both owner decisions on the shipped form using a checker that asks for repair.
  await keyboardActivate(selector('#open-project'));
  await keyboardActivate(selector('#developer-seed-library'));
  await wait(()=>visible(selector('#review-project-plan')),'Example was not ready');
  await chooseLabel('#project-checker','Stand-in strict checker (never agrees)');
  const rounds=selector('#project-maxRepairRounds');
  await evaluate(rounds+'.focus();'+rounds+'.select()');
  await command('Input.insertText',{text:'0'});
  await keyboardActivate(selector('#review-project-plan'));
  await wait(()=>visible(label('Agree and start')),'Initial plan missing for disagreement');
  const disputed=(await readApi('/api/state')).jobs.find(j=>j.status==='draft');
  const disputedPath='/api/jobs/'+disputed.id;
  await keyboardActivate(label('Agree and start'));
  await keyboardActivate(label('Change requirement'));
  await wait(()=>visible(label('Approve changed requirement and recheck')),'Changed-scope review screen missing');
  const pendingChange=await readApi(disputedPath);
  assert.equal(pendingChange.grants.length,1);
  assert.equal(pendingChange.usage.calls,2);
  assert.equal(pendingChange.requirementRevision,1);
  await narrow();
  await capture('disagreement/01-scope-before-approval');
  await keyboardActivate(label('Approve changed requirement and recheck'));
  const revisedJob=await wait(async()=>{
    const job=await readApi(disputedPath);
    const last=job.attempts.at(-1);
    const newDecision=job.openDecisions.some(id=>!pendingChange.openDecisions.includes(id));
    return job.requirementRevision===2 && job.status==='needs_decision' && newDecision &&
      last?.action==='review' && last.settledAt && last.id!==pendingChange.attempts.at(-1)?.id && job;
  },'Revised requirement did not return the checker disagreement');
  assert.equal(revisedJob.grants.length,2);
  assert.equal(revisedJob.usage.calls,3);
  assert.equal(revisedJob.usage.repairRounds,0);
  assert.equal(revisedJob.attempts.at(-1).action,'review');
  assert.equal(revisedJob.checkRuns.at(-1).candidateHash,pendingChange.current.hash);
  assert.notEqual(revisedJob.checkRuns.at(-1).definitionDigest,pendingChange.checkRuns.at(-1).definitionDigest);
  assert.equal(revisedJob.candidates.length,pendingChange.candidates.length);
  assert.ok(revisedJob.decisions.some(d=>d.choice==='change_requirement'));
  await keyboardActivate(label('Close it as unresolved, keeping both positions'));
  await wait(async()=>(await readApi(disputedPath)).status==='unresolved','Second decision did not close the same job');
  const disagreementReceipt=await readApi(disputedPath+'/receipt'), disagreementCheckpoint=await readApi(disputedPath+'/checkpoint');
  assert.ok((await verifyReceipt(disagreementReceipt,disagreementCheckpoint)).ok);
  await putJSON('disagreement/receipt.json',disagreementReceipt);
  await putJSON('disagreement/checkpoint.json',disagreementCheckpoint);
  evidence.disagreement={jobId:disputed.id,actualBrowserControls:true,originalGrants:1,finalGrants:2,
    currentRequirementRevision:2,originalCalls:2,finalCalls:3,repairAllowance:0,finalRepairRounds:0,
    retainedArtifact:pendingChange.current.hash,finalStatus:'unresolved',receiptVerified:true};
  // Verify ordinary onboarding without access to any provider. Every adapter uses fetch.
  // Reject and count any attempted transport before it could resolve DNS or send a byte.
  const guard='globalThis.fetch=async()=>{process.stderr.write("ATTEMPTED_PROVIDER_TRANSPORT\\n");'+
    'throw new Error("Provider network disabled during onboarding verification")};';
  const setup=start(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(guard),
    bin,'--workspace','--data-dir',path.join(temp,'configuration-only')]);
  let setupLog='', attempts=0;
  setup.stderr.setEncoding('utf8').on('data',part=>{attempts+=(part.match(/ATTEMPTED_PROVIDER_TRANSPORT/g)||[]).length;});
  setup.stdout.setEncoding('utf8').on('data',part=>{setupLog=(setupLog+part).slice(-12_000);});
  const setupUrl=await wait(()=>setupLog.match(/http:\/\/127\.0\.0\.1:\d+\/launch\?t=[a-f0-9]+/i)?.[0],
    'Unable to start normal workspace for provider configuration');
  await command('Page.navigate',{url:setupUrl});
  await wait(()=>visible(label('Connect AIs')),'Missing Connect AIs');
  await keyboardActivate(label('Connect AIs'));
  // beta.10: Claude Code on this PC, Codex in your own app and the API keys come first; the other ways to connect wait under
  // Advanced, closed. beta.9: nothing is chosen the first time, so the API key way is picked before its list appears.
  await wait(()=>visible(selector('#connect-advanced > summary')),'Missing Advanced');
  assert.equal(await evaluate(selector('#connect-advanced')+'.open'),false,'Advanced starts closed');
  await keyboardActivate(selector('#connect-advanced > summary'));
  await wait(()=>visible(selector('#provider-method-api')),'Missing connection choices');
  await evaluate(selector('#provider-method-api')+'.click()');
  const preset=selector('#provider-preset'), credential=selector('#provider-key');
  // Found by two failed full verifies on 2026-12-10 ("Forgotten placeholder still present"): a press changes the service
  // first and the page a few milliseconds later, once the answer to the page's own request has come back and the page
  // has redrawn. This journey reads the service through /api/state, so it could see the new state first and act on
  // the page again before the redraw. The second Enter then landed on the same, still focused Forget key button, the
  // service forgot the same key twice, and the other key stayed. Each step below that acts on the page again now also
  // waits until the page itself shows the new state. A Forget key button is drawn once for each connection with a key.
  const forgetKeys='Array.from(document.querySelectorAll("button,a")).filter(e=>e.textContent.trim()==="Forget key").length';
  await wait(()=>visible(preset),'Missing normal provider choices');
  for (const index of [0,1]) {
    await evaluate(preset+'.focus()'); await key('Home');
    if(index) await key('ArrowDown');
    await key('Enter');
    await evaluate(credential+'.focus()');
    await command('Input.insertText',{text:'unusable-offline-onboarding-placeholder-'+index});
    await keyboardActivate(selector('#connect-provider'));
    await wait(async()=> (await readApi('/api/state')).connections.filter(c=>!c.simulated && c.hasKey).length===index+1,
      'Provider configuration failed to appear');
    await wait(()=>evaluate(forgetKeys+'==='+(index+1)),'The page does not show the configured connection');
  }
  const configured=await readApi('/api/state');
  assert.equal(configured.offlineOnly,false);
  assert.equal(configured.jobs.length,0);
  const connections=configured.connections.filter(c=>!c.simulated);
  assert.deepEqual(connections.map(c=>c.kind).sort(),['anthropic','openai_compat']);
  for (const c of connections) {
    assert.equal(c.hasKey,true); assert.equal(c.authentication,'untested'); assert.equal(c.functionalTest,'not_run');
    assert.equal(c.authenticationAt,null); assert.equal(c.functionalAt,null);
  }
  await narrow();
  await capture('06-configured-no-provider-calls');
  for (let remaining=1;remaining>=0;remaining--) {
    await keyboardActivate(label('Forget key'));
    await wait(async()=> (await readApi('/api/state')).connections.filter(c=>!c.simulated && c.hasKey).length===remaining,
      'Forgotten placeholder still present');
    await wait(()=>evaluate(forgetKeys+'==='+remaining),'The page still shows a Forget key button for a forgotten key');
  }
  const forgotten=await readApi('/api/state');
  assert.ok(forgotten.connections.filter(c=>!c.simulated).every(c=>!c.hasKey && c.authentication==='no_key'));
  assert.equal(forgotten.jobs.length,0);
  assert.equal(attempts,0,'Configuring or forgetting a key attempted a provider request');
  evidence.providerConfiguration={mode:'normal workspace with provider fetch disabled',providers:connections.map(c=>c.kind),
    keysWerePlaceholders:true,metadataRequests:0,inferenceRequests:0,signIn:'untested',functional:'not_run',bothKeysForgotten:true};
  // Exercise the real manual setup against this local service. The clipboard handoff is owner-operated.
  await evaluate(selector('#provider-method-manual')+'.click()');
  await keyboardActivate(selector('#add-manual-claude'));
  await wait(async()=> (await readApi('/api/state')).connections.some(c=>c.kind==='manual' && c.label==='My Claude chat (manual)'),
    'The manual builder was not saved');
  await wait(()=>evaluate(selector('#add-manual-claude')+'===null'),'The page still offers Add a manual builder');
  await keyboardActivate(label('Open project'));
  await wait(()=>visible(selector('#project-builder')),'Manual builder role picker did not open');
  const optionLabels=id=>evaluate('Array.from('+selector(id)+'.options,o=>o.textContent)');
  assert.ok((await optionLabels('#project-builder')).includes('My Claude chat (manual)'));
  for(const id of ['#project-checker','#project-backup']) assert.ok(!(await optionLabels(id)).includes('My Claude chat (manual)'));
  await chooseLabel('#project-builder','My Claude chat (manual)');
  assert.match(await evaluate('document.querySelector("main").innerText'),/cannot receive verified independent model review/);
  // beta.10, Connect AIs in the browser: no terminal is paired with a step any more (design 2.1), and no ChatGPT plan way is
  // offered. The Codex item shows the one user-scope command first, then the Workbench folder behind a confirmation, then
  // the desktop app's form values; drawing it sends nothing.
  await keyboardActivate(label('Your AIs'));
  await wait(()=>visible(selector('#connect-codex')),'Connect AIs did not show Codex in your own app');
  for (const removed of ['#provider-method-plan','#provider-method-terminal','#provider-method-cloud','#terminal-client'])
    assert.equal(await evaluate('document.querySelector('+JSON.stringify(removed)+')===null'),true,removed+' was drawn');
  await wait(()=>evaluate('Boolean(document.querySelector("#codex-cli-line"))'),'The command for Codex did not appear');
  const codexLine=await evaluate(selector('#codex-cli-line')+'.textContent');
  // This app runs on its own data folder, not the package's default one, so the line is the flag form that names that folder:
  // the one-argument entry script reads only the default folder (src/connector-setup.js connectorPaths).
  assert.match(codexLine,/^codex mcp add spiralmesh -- "[^"]+node(?:\.exe)?" "[^"]+terminal-mcp\.mjs" "--client" "codex" "--data-dir" "[^"]+"$/);
  assert.ok(codexLine.endsWith(' "--data-dir" "'+path.join(temp,'configuration-only')+'"'),'The line names this app\'s data folder');
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("#codex-routes > li"),li=>li.id)'),
    ['codex-route-cli','codex-route-folder','codex-route-desktop']);
  assert.match(await evaluate(selector('#codex-heard')+'.textContent'),/^Not heard from Codex yet\./);
  assert.ok(await evaluate('Boolean(document.querySelector("#codex-cli-line-copy"))'),'The command has a Copy button');
  // The folder button asks first and names the folder and the file; Cancel closes the question and writes nothing.
  await keyboardActivate(selector('#prepare-codex-folder'));
  await wait(()=>visible(selector('#prepare-codex-folder-confirm')),'The folder confirmation did not appear');
  assert.match(await evaluate(selector('#prepare-codex-folder-file')+'.textContent'),/config\.toml$/);
  await keyboardActivate(selector('#prepare-codex-folder-no'));
  await wait(async()=>!(await evaluate('Boolean('+selector('#prepare-codex-folder-confirm')+')')),'Cancel did not close the folder question');
  await narrow();
  await capture('07-connect-ais');
  evidence.connectAis={commandFirst:true,folderAskedFirst:true,removedWays:'plan, terminal and cloud ways not drawn'};
  // A Codex first connector job through the page, with the real connector driven by a scripted MCP client
  // (test/connector-roundtrip.mjs). Its version fails the protected checks on purpose, so nothing reaches a provider (only
  // versions that pass go to the reviewer) and the repair is offered to Codex again. It needs the pinned image for the
  // baseline and the checks: without it the job is skipped during development and fails a release run.
  const {IMAGE}=await import('../src/project-command.js');
  const dockerHost=process.platform==='win32'?'npipe:////./pipe/docker_engine':'unix:///var/run/docker.sock';
  const pinned=spawnSync('docker',['--host',dockerHost,'image','inspect',IMAGE],{stdio:'ignore',windowsHide:true,timeout:5000}).status===0;
  if(!pinned && process.env.SPIRALMESH_RELEASE_RUN==='1') throw Error('The release run needs the pinned image for the connector job');
  if(!pinned) evidence.connector={status:'SKIPPED',reason:'pinned project-test image unavailable'};
  else {
    // The reviewer's key is a placeholder: connecting it sends nothing, and this job never calls the reviewer.
    await evaluate(selector('#cloud-anthropic-key')+'.focus()');
    await command('Input.insertText',{text:'unusable-offline-onboarding-placeholder-reviewer'});
    await keyboardActivate(selector('#connect-cloud-reviewer'));
    await wait(()=>evaluate('Boolean(document.querySelector("#cloud-anthropic-status"))'),'The reviewer key was not taken');
    await keyboardActivate(label('Open project'));
    await keyboardActivate(selector('#rc-recovery'));
    await wait(()=>visible(selector('#ais-first-codex')),'Choose your AIs did not appear',60_000);
    await evaluate(selector('#ais-first-codex')+'.click()');
    await wait(()=>visible(selector('#ais-backup-none')),'The backup choices did not appear');
    await evaluate(selector('#ais-backup-none')+'.click()');
    await wait(()=>visible(selector('#select-ais')),'Use these AIs is not offered');
    await keyboardActivate(selector('#select-ais'));
    await wait(()=>visible(selector('#ais-selected')),'The AIs were not selected');
    await wait(()=>visible(selector('#review-project-plan')),'The plan cannot be reviewed');
    await keyboardActivate(selector('#review-project-plan'));
    await wait(()=>visible(selector('#agree-card')),'The connector card did not appear',120_000);
    assert.equal(await evaluate(selector('#agree-card')+'.textContent'),'Agree','Codex first takes plain consent');
    assert.ok(await evaluate('Boolean(document.querySelector("#codex-first-consent"))'));
    assert.doesNotMatch(await evaluate('document.querySelector(".consent-box").innerText'),/ChatGPT plan|Codex[^.\n]*automatic/);
    await keyboardActivate(selector('#agree-card'));
    await wait(()=>visible(selector('#codex-heading')),'The Continue in Codex panel did not appear',60_000);
    assert.equal(await evaluate(selector('#codex-heading')+'.textContent'),'Codex is first. Your work is saved. Continue in Codex.');
    const typed=await evaluate(selector('#codex-sentence')+'.textContent');
    const code=/^Use the spiralmesh tools to work on SPIRALMESH job ([0-9A-Z]{6,10})\. Start with spiralmesh_status\.$/.exec(typed)?.[1];
    assert.ok(code,typed);
    assert.equal(await evaluate('Boolean(document.querySelector("#copy-codex-sentence"))'),true);
    assert.equal(await evaluate('Array.from(document.querySelectorAll("button")).some(b=>b.textContent.trim()==="Continue with another AI")'),false,
      'The panel\'s buttons are the only hand-offs');
    await narrow();
    await capture('08-continue-in-codex');
    const jobId=(await readApi('/api/state')).jobs.find(j=>j.status==='running')?.id;
    assert.ok(jobId,'The connector job runs');
    const round=await connectorRoundTrip({root,dataDir:path.join(temp,'configuration-only'),job:code,
      change:files=>({'lib/utils.js':files['lib/utils.js']+'// Saved through the connector in the browser journey.\n'})});
    assert.equal(round.finish.status,'received');
    const repair=await wait(async()=>{const v=await readApi('/api/jobs/'+jobId);return v.connectorRoute?.codexStep?.action==='fix' && v;},
      'The repair was not offered to Codex',180_000);
    assert.equal(repair.checkRuns.at(-1).status,'failed');
    await wait(()=>evaluate('document.querySelector("#codex-step-number")?.textContent.startsWith("Codex step 2 of 3") ?? false'),'The panel did not show the repair step');
    assert.equal(await evaluate(selector('#codex-heading')+'.textContent'),'Your work is saved. Continue in Codex.');
    // The person moves the job to a new Codex window: the step ends, and the next one is offered to Codex again.
    await keyboardActivate(selector('#codex-new-window'));
    await wait(async()=>(await readApi('/api/jobs/'+jobId)).connectorRoute?.codexStep?.number===3,'The new window\'s step was not offered');
    await keyboardActivate(label('Stop this job'));
    await wait(async()=>(await readApi('/api/jobs/'+jobId)).status==='stopped','The connector job did not stop');
    const verified=await verifyReceipt(await readApi('/api/jobs/'+jobId+'/receipt'),await readApi('/api/jobs/'+jobId+'/checkpoint'));
    assert.ok(verified.ok,JSON.stringify(verified));
    evidence.connector={client:'codex',transport:'real local connector, scripted MCP client',jobId,saves:round.saves.length,
      firstChecks:repair.checkRuns.at(-1).status,repairOfferedTo:'Codex again',receiptVerified:verified.ok,providerRequests:attempts};
  }
  // SPIRALMESH no longer connects a ChatGPT plan (plan 2, Phase 1). Even when the state the page reads says a plan is
  // available, as an earlier release's could, the page offers no plan method, panel or worker and sends no plan request.
  await evaluate(`(() => {
    const liveFetch=window.fetch.bind(window);
    window.planRequests=[];
    window.planStateReads=0;
    window.fetch=async(path,init={})=>{
      if(String(path).startsWith('/api/chatgpt-plan')) window.planRequests.push(String(path));
      const response=await liveFetch(path,init);
      if(path==='/api/state') {
        const state=await response.json();
        state.planAvailable=true;
        window.planStateReads++;
        return Response.json(state);
      }
      return response;
    };
  })()`);
  // The choices on screen were drawn before; Your AIs reads the state again through the stand-in and draws them anew.
  await keyboardActivate(label('Your AIs'));
  await wait(()=>visible(selector('#connect-codex')),'Connect AIs did not open');
  await evaluate(selector('#provider-method-api')+'.dataset.drawnBefore="yes"');
  await keyboardActivate(label('Your AIs'));
  const redrawn='window.planStateReads>0 && Boolean('+selector('#provider-method-api')+') && !'+selector('#provider-method-api')+'.dataset.drawnBefore';
  await wait(()=>evaluate(redrawn),'The connection choices were not drawn again from a state that says a plan is available');
  assert.equal(await evaluate('document.querySelector("#provider-method-plan")===null'),true,'A ChatGPT plan way to connect was drawn');
  // ChatGPT is named only as the desktop app and as Codex's own sign-in, which SPIRALMESH never offers or sees.
  const connectText=await evaluate('document.querySelector("main").innerText');
  for (const removed of ['Continue with ChatGPT','Connect ChatGPT plan','Use my ChatGPT plan']) assert.equal(connectText.includes(removed),false,removed);
  assert.doesNotMatch(connectText.replaceAll('ChatGPT desktop app','').replaceAll('with your ChatGPT plan or your own API key',''),/ChatGPT/,
    'The connection page names ChatGPT');
  await narrow();
  // After many state reads the footer still says that SPIRALMESH is not made or endorsed by Anthropic or OpenAI.
  assert.equal(await evaluate('document.querySelector("#not-endorsed")?.textContent'),'SPIRALMESH is not made or endorsed by Anthropic or OpenAI.','The footer lost its not-endorsed line');
  assert.match(await evaluate('document.querySelector("#foot-build").textContent'),/^SpiralMesh \S+ · Local edition: runs on this computer only\. Stop is always on screen\.$/);
  assert.deepEqual(await evaluate('window.planRequests'),[]);
  assert.equal(attempts,0,'The manual builder or a page with a plan in its state attempted a provider request');
  evidence.personalOptions={manualBuilder:'configured in local service; no paste or native Claude call',chatgpt:'no plan method, panel, worker or request, even with a state that says a plan is available',
    terminal:'no terminal pairing; Codex in your own app through the connector'};
  evidence.status='PASS';
  console.log('PASS browser-project: directory import and built-in example, two chosen changes, consent, failed and passing checks, verified receipts, ZIP downloads, separate result previews, keyboard search/reset and 375 px layout. Stand-in workers only. Connect AIs and '+(evidence.connector?.status==='SKIPPED'?'no connector job (no pinned image).':'a Codex first connector job through the real connector.'));
} catch (error) {
  evidence.status=startingBrowser?'BLOCKED':'FAIL';
  evidence.error=String(error.message).replace(/\/launch\?t=[a-f0-9]+/gi,'/launch?[redacted]');
  console.error(evidence.status+' browser-project: '+evidence.error);
  process.exitCode=startingBrowser?2:1;
} finally {
  if(sentinel.listening) {sentinel.closeAllConnections();await new Promise(resolve=>sentinel.close(resolve));}
  await putJSON('browser-result.json',evidence);
  if(closing && socket?.readyState===WebSocket.OPEN) await closing('Browser.close').catch(()=>{});
  socket?.close();
  for(const child of children.reverse()) {
    if(child.exitCode===null && child.signalCode===null && child.pid) {
      const exited=once(child,'exit');
      child.kill();
      await Promise.race([exited,sleep(2500)]);
    }
  }
  await rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:200});
}
