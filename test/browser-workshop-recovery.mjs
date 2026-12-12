import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openControl } from './local-browser-control.mjs';

// Exercise the displayed import, command and terms. The browser stops before worker consent.
const [browser, output] = process.argv.slice(2);
if (!browser) throw Error('Pass the path to an installed Chromium browser.');
const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await realpath(os.tmpdir());
const work = await mkdtemp(path.join(temp, 'spiralmesh-workshop-browser-'));
const out = output ? path.resolve(output) : path.join(work,'evidence');
await mkdir(out);
const profile = path.join(work, 'browser');
const children = [];
let control;
const localEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|LANG|LC_ALL)$/i.test(key)));
function launch(exe, args) {
  const child = spawn(exe, args, {env: localEnv, windowsHide: true, stdio: ['ignore','pipe','pipe']});
  child.on('error', err => { child.failure = err.code; });
  child.stderr.resume();
  children.push(child);
  return child;
}
async function until(check, name) {
  const deadline = Date.now() + 45000;
  do {
    assert.ok(children.every(p => !p.failure && p.exitCode === null), 'Local child stopped during '+name);
    const ok = await check();
    if (ok) return ok;
    await sleep(100);
  } while (Date.now() < deadline);
  throw Error('Timed out while waiting for '+name);
}
try {
  const app = launch(process.execPath, [path.join(root,'bin','spiralmesh.mjs'),'--workspace','--demo',
    '--data-dir',path.join(work,'state'),'--port','0']);
  let startup = '';
  app.stdout.setEncoding('utf8').on('data', s => { startup = (startup+s).slice(-10000); });
  const url = await until(() => startup.match(/http:\/\/127\.0\.0\.1:\d+\/launch\?t=[a-f\d]+/)?.[0], 'ephemeral launcher');
  const chrome = launch(browser, ['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,
    '--disable-extensions','--disable-sync','--disable-background-networking','--disable-component-update','--no-first-run',
    '--no-default-browser-check','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=localhost;127.0.0.1','about:blank']);
  chrome.stdout.resume();
  const port = await until(async () => {
    try { return (await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]; }
    catch (err) { if (!['ENOENT','EBUSY','EACCES'].includes(err.code)) throw err; }
  }, 'private browser');
  control = await openControl(port);
  const {command, evaluate} = control;
  const results = [];
  async function measure(stage, anchor) {
    for (const [layout, width, height] of [['desktop',1366,900],['narrow',390,844]]) {
      await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await evaluate('document.querySelector('+JSON.stringify(anchor)+').scrollIntoView({block:"start"})');
      const entry = await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r({' +
        'viewport:innerWidth,clientWidth:document.documentElement.clientWidth,contentWidth:document.documentElement.scrollWidth,'+
        'anchorVisible:document.querySelector('+JSON.stringify(anchor)+').getBoundingClientRect().bottom>0}))))');
      results.push({stage,layout,width,height,...entry});
      const capture = await command('Page.captureScreenshot',{format:'png'});
      await writeFile(path.join(out, stage+'-'+layout+'.png'), Buffer.from(capture.data,'base64'),{flag:'wx'});
    }
  }
  await command('Page.navigate',{url});
  await until(() => evaluate('Boolean(document.querySelector("#open-project"))'),'Open project');
  await evaluate('document.querySelector("#open-project").click()');
  await until(() => evaluate('Boolean(document.querySelector("#workshop-recovery"))'),'Workshop example');
  await evaluate('document.querySelector("#workshop-recovery").click()');
  const visibleCommand = () => evaluate('document.querySelector("main section.card code")?.textContent');
  assert.equal(await until(visibleCommand,'original command'), 'node check-project.mjs standard');
  const request = await evaluate('(()=>{const el=document.querySelector("#project-request"); const selected=Array.from(el.options).find(o=>o.value.includes("60 seconds"));el.value=selected.value;el.dispatchEvent(new Event("change",{bubbles:true}));return selected.value;})()');
  await until(async() => await visibleCommand() === 'node check-project.mjs short','changed command');
  await measure('01-command','main section.card');
  const roles = await evaluate('["builder","checker"].map(k=>document.querySelector("#project-"+k).selectedOptions[0].textContent)');
  assert.ok(roles.every(label => label.includes('Stand-in')), JSON.stringify(roles));
  await evaluate('document.querySelector("#review-project-plan").click()');
  await until(() => evaluate('Boolean(document.querySelector(".consent-box"))'),'reviewable consent');
  const terms = await evaluate('document.querySelector(".consent-box").innerText');
  assert(terms.includes(request)); assert(terms.includes('node check-project.mjs short'));
  assert.match(terms,/simulated|stand-in review/i);
  assert(await evaluate('Array.from(document.querySelectorAll("button")).some(b=>b.textContent==="Agree and start")'));
  await measure('02-consent','.consent');
  const job = await evaluate('(async()=> {const a=document.querySelector("a[href$=\'/receipt\']"); const r=await fetch(a.pathname.slice(0,-8)); const j=await r.json(); return {status:j.status, baseline:j.baselineRun, attempts:j.attempts.length};})()');
  assert.equal(job.status,'draft'); assert.equal(job.baseline.status,'failed'); assert.equal(job.attempts,0);
  assert.deepEqual(job.baseline.invocation.arguments,['check-project.mjs','short']);
  const observation = {browser:(await command('Browser.getVersion')).product,request,
    originalCommand:'node check-project.mjs standard',approvedBaseline:'node check-project.mjs short',roles,
    baseline:job.baseline.status,invocation:job.baseline.invocation,permissions:job.baseline.permissions.measured,
    exitCode:job.baseline.exitCode,stdout:job.baseline.stdout,consentText:terms,workerAttempts:job.attempts,
    modelCalls:0,stage:'draft awaiting job consent',layouts:results};
  await writeFile(path.join(out,'observed.json'),JSON.stringify(observation,null,2)+'\n',{flag:'wx'});
  for (const entry of results) {
    assert.equal(entry.viewport,entry.width,JSON.stringify(entry));
    assert.ok(entry.contentWidth<=entry.clientWidth,JSON.stringify(entry));
    assert.ok(entry.anchorVisible,JSON.stringify(entry));
  }
  console.log('PASS: desktop and narrow Chrome showed the short request and command, ran the real failing baseline and stopped at the draft consent screen.');
} finally {
  if (control?.ws.readyState===WebSocket.OPEN) await control.command('Browser.close').catch(()=>{});
  control?.ws.close();
  for (const child of children.reverse()) if (child.pid && child.exitCode===null && child.signalCode===null) {
    const closed=once(child,'close'); child.kill(); await Promise.race([closed,sleep(2000)]);
  }
  const resolved=await realpath(work); assert.equal(path.dirname(resolved),temp); assert.match(path.basename(resolved),/^spiralmesh-workshop-browser-/);
  await rm(resolved,{recursive:true,maxRetries:6,retryDelay:200});
}
