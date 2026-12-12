import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir,mkdtemp,readFile,readdir,realpath,rm,writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { openControl } from './local-browser-control.mjs';
import { verifyReceipt } from '../src/jobs.js';
import { siteZip } from '../src/site-zip.js';

const [browser,outArg]=process.argv.slice(2);
if(!browser) throw Error('Pass the path to an installed browser.');
const temp=await realpath(os.tmpdir()), work=await mkdtemp(path.join(temp,'spiralmesh-html-ui-'));
const out=outArg?path.resolve(outArg):await mkdtemp(path.join(temp,'spiralmesh-html-results-'));
await mkdir(out,{recursive:true});assert.deepEqual(await readdir(out),[]);
const root=fileURLToPath(new URL('../',import.meta.url));
const original=path.join(root,'examples','fork-kit-pages');
const put=(name,content)=>writeFile(path.join(out,name),typeof content==='string'||Buffer.isBuffer(content)?content:JSON.stringify(content,null,2)+'\n',{flag:'wx'});
const children=[],sockets=[];
let ctrl;
const sha=data=>createHash('sha256').update(data).digest('hex');
const localEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>/^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMFILES(?:\(X86\))?|LANG|LC_ALL)$/i.test(name)));
function start(exe,args) {
  const child=spawn(exe,args,{env:localEnv,windowsHide:true,stdio:['ignore','pipe','pipe']});
  children.push(child);child.on('error',e=>{child.failure=e.code||'START_ERROR';});child.stderr.resume();return child;
}
async function until(read,label) {
  const limit=Date.now()+30000;
  while(Date.now()<limit){
    if(children.some(c=>c.failure||c.exitCode!==null)) throw Error('App or browser stopped while waiting for '+label);
    const result=await read();if(result)return result;await sleep(70);
  }
  throw Error('Timed out waiting for '+label);
}
try {
  const app=start(process.execPath,[path.join(root,'bin','spiralmesh.mjs'),'--workspace','--demo','--data-dir',path.join(work,'state'),'--port','0']);
  let log='';app.stdout.setEncoding('utf8').on('data',s=>{log=(log+s).slice(-8000);});
  const launch=await until(()=>log.match(/http:\/\/127\.0\.0\.1:\d+\/launch\?t=[a-f0-9]+/)?.[0],'local launcher');
  const profile=path.join(work,'chrome');
  const browserChild=start(browser,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--disable-extensions','--disable-sync',
    '--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check',
    '--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=localhost;127.0.0.1;127.0.0.2','about:blank']);
  browserChild.stdout.resume();
  const port=await until(async()=>{try{return (await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0];}
    catch(e){if(!['ENOENT','EBUSY','EACCES'].includes(e.code)) throw e;}},'private browser');
  ctrl=await openControl(port);sockets.push(ctrl.ws);
  const {command,evaluate}=ctrl;
  const capture=async name=>put(name,Buffer.from((await command('Page.captureScreenshot',{format:'png'})).data,'base64'));
  const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
  await command('Page.navigate',{url:launch});
  await until(()=>evaluate('!!document.querySelector("#open-project")'),'open project');
  await click('#open-project');await until(()=>evaluate('!!document.querySelector("#project-folder")'),'directory picker');
  assert.match(await evaluate('document.querySelector("main").innerText'),/2–12 UTF-8 HTML.*32 KiB.*64 KiB/);
  async function domNode(selector){
    const doc=await command('DOM.getDocument');
    return (await command('DOM.querySelector',{nodeId:doc.root.nodeId,selector})).nodeId;
  }
  await command('DOM.setFileInputFiles',{nodeId:await domNode('#project-folder'),files:[original]});
  await until(()=>evaluate('document.querySelector("main").innerText.includes("2 files copied")'),'two imported pages');
  assert.match(await evaluate('document.querySelector("#project-request").value'),/links to included HTML/);
  for(const [id,label] of [['#project-checker','Stand-in checker that goes offline'],['#project-backup','Stand-in backup']]){
    await evaluate('(()=>{const e=document.querySelector('+JSON.stringify(id)+');e.value=Array.from(e.options).find(o=>o.textContent.trim()==='+JSON.stringify(label)+').value;e.dispatchEvent(new Event("change",{bubbles:true}));})()');
  }
  await click('#review-project-plan');
  const agree='Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==="Agree and start")';
  await until(()=>evaluate('Boolean('+agree+')'),'exact plan');
  assert.match(await evaluate('document.querySelector("main").innerText'),/\/constitution → constitution.html/);
  await capture('01-plan.png');await evaluate('('+agree+').click()');
  const linkByText=t=>'Array.from(document.querySelectorAll("a")).find(a=>a.textContent.trim()==='+JSON.stringify(t)+')';
  const download=await until(()=>evaluate(linkByText('Download project ZIP')+'?.href'),'checked project');
  const route=download.split('/artifacts/')[0];
  const json=url=>evaluate('fetch('+JSON.stringify(url)+').then(r=>r.json())');
  const receipt=await json(route+'/receipt'),checkpoint=await json(route+'/checkpoint');
  const verified=await verifyReceipt(receipt,checkpoint);assert.ok(verified.ok && verified.anchored);
  assert.equal(receipt.acceptance.reviewerLabel,'Stand-in backup');assert.equal(receipt.handoffs.length,1);
  assert.ok(receipt.attempts.every(a=>a.simulated));assert.equal(receipt.baselineRun.status,'failed');
  assert.equal(receipt.checkRuns.at(-1).status,'passed');
  const zip=Buffer.from(await evaluate('fetch('+JSON.stringify(download)+').then(async r=>Array.from(new Uint8Array(await r.arrayBuffer())))'));
  await put('checked-project.zip',zip);await put('receipt.json',receipt);await put('checkpoint.json',checkpoint);await capture('02-result.png');
  await evaluate('('+linkByText('Open result')+').focus()');
  await command('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await command('Input.dispatchKeyEvent',{type:'char',key:'Enter',code:'Enter',text:'\r',windowsVirtualKeyCode:13});
  await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  const previewId=await until(async()=>(await command('Target.getTargets')).targetInfos.find(t=>t.type==='page' && t.url.startsWith('http://127.0.0.2:'))?.targetId,'separate preview');
  const preview=await openControl(port,previewId);sockets.push(preview.ws);
  assert.ok(await preview.evaluate('document.body.textContent.includes("constitution.html") && document.scripts.length===0'));
  await put('03-link-preview.png',Buffer.from((await preview.command('Page.captureScreenshot',{format:'png'})).data,'base64'));

  // Extract only the two expected stored entries, and check the archive as a whole before opening it.
  const expectedFiles=Object.keys(receipt.job.project.files).sort(), files={};
  let offset=0;
  for(const expected of expectedFiles){
    assert.equal(zip.readUInt32LE(offset),0x04034b50);assert.equal(zip.readUInt16LE(offset+8),0);
    const len=zip.readUInt32LE(offset+18),namesz=zip.readUInt16LE(offset+26),extra=zip.readUInt16LE(offset+28);
    const name=zip.subarray(offset+30,offset+30+namesz).toString('utf8');assert.equal(name,expected);
    assert.ok(['constitution.html','index.html'].includes(name));const start=offset+30+namesz+extra;
    files[name]=zip.subarray(start,start+len).toString('utf8');offset=start+len;
  }
  assert.deepEqual(siteZip(files),zip);
  const local=path.join(work,'downloaded');await mkdir(local);
  for(const [name,content] of Object.entries(files))await writeFile(path.join(local,name),content,{flag:'wx'});
  assert.equal(sha(files['constitution.html']),sha(await readFile(path.join(original,'constitution.html'))));
  await command('Network.enable');await command('Network.setBlockedURLs',{urls:['http://*','https://*','ws://*','wss://*']});
  await command('Emulation.setScriptExecutionDisabled',{value:true});
  await command('Page.navigate',{url:pathToFileURL(path.join(original,'index.html')).href});
  await until(()=>domNode('a[href="/constitution"]'),'original link');
  const originalBase=pathToFileURL(path.join(original,'index.html'));
  const originalTarget=new URL('/constitution',originalBase).href;
  assert.notEqual(originalTarget,pathToFileURL(path.join(original,'constitution.html')).href);
  await command('Page.navigate',{url:pathToFileURL(path.join(local,'index.html')).href});
  const repaired=await until(()=>domNode('a[href="constitution.html"]'),'downloaded local link');
  await command('DOM.scrollIntoViewIfNeeded',{nodeId:repaired});
  const {model}=await command('DOM.getBoxModel',{nodeId:repaired});const quad=model.content;
  const x=quad.filter((_,i)=>i%2===0).reduce((a,b)=>a+b,0)/4,y=quad.filter((_,i)=>i%2===1).reduce((a,b)=>a+b,0)/4;
  for(const type of ['mousePressed','mouseReleased'])await command('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
  const target=pathToFileURL(path.join(local,'constitution.html')).href;
  await until(async()=>{const h=await command('Page.getNavigationHistory');return h.entries[h.currentIndex].url===target;},'physical link click');
  const title=await until(async()=>{const h=await command('Page.getNavigationHistory');return h.entries[h.currentIndex].title==='Constitution — Federation' && h.entries[h.currentIndex].title;},'original companion page title');
  await capture('04-downloaded-link.png');
  await put('result.json',{status:'PASS',browser:(await command('Browser.getVersion')).product,jobId:receipt.job.id,
    tested:'Folder picker → exact plan → one controlled consent → replacement checker → receipt and ZIP → separate preview → actual click in extracted site',
    targetTitle:title,unrelatedPageUnchanged:true,projectScriptsExecuted:false,modelCalls:0,costUsd:0,checkpointHead:checkpoint.head,zipSha256:sha(zip),
    baseline:'The root-relative link resolved outside the downloaded site.',result:'The local homepage click reached the original companion document.'});
  console.log('PASS: actual Chrome folder import, plan, handoff, receipt, ZIP and separate preview. With project scripts disabled, a physical click opened the downloaded companion page.');
} finally {
  if(ctrl && ctrl.ws.readyState===WebSocket.OPEN)await ctrl.command('Browser.close').catch(()=>{});
  for(const ws of sockets)ws.close();
  for(const c of children.reverse())if(c.pid && c.exitCode===null && c.signalCode===null){const exited=once(c,'exit');c.kill();await Promise.race([exited,sleep(1800)]);}
  const dest=await realpath(work);assert.equal(path.dirname(dest),temp);assert.match(path.basename(dest),/^spiralmesh-html-ui-/);
  await rm(dest,{recursive:true,maxRetries:6,retryDelay:250});
}

