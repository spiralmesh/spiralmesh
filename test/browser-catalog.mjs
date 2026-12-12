// Optional local browser check. Supply the installed Chrome or Edge executable, then an optional screenshot directory.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [browserPath, evidenceDir] = process.argv.slice(2);
if (!browserPath) throw Error('Provide the installed Chrome or Edge executable path.');
const profile = await mkdtemp(path.join(tmpdir(), 'spiralmesh-ui-'));
let browser, socket, service;

async function until(read, message) {
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    const result = await read();
    if (result) return result;
    await sleep(100);
  }
  throw Error(message);
}

try {
  const bin = fileURLToPath(new URL('../bin/spiralmesh.mjs', import.meta.url));
  service = spawn(process.execPath, [bin, '--demo', '--data-dir', path.join(profile, 'review-data')], { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
  let output = '';
  service.stdout.setEncoding('utf8');
  service.stdout.on('data', chunk => { output = (output + chunk).slice(-12_000); });
  service.stderr.resume();
  const launchUrl = await until(() => {
    if (service.exitCode !== null) throw Error('The local launcher exited early.');
    return output.match(/http:\/\/127\.0\.0\.1:\d+\/launch\?t=[a-f0-9]+/i)?.[0];
  }, 'Local CLI did not provide its browser link.');
  browser = spawn(browserPath, [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--disable-extensions', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--no-first-run', '--no-default-browser-check',
    '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=localhost;127.0.0.1;127.0.0.2',
    'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  const port = await until(async () => {
    try { return (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]; }
    catch (err) { if (!['ENOENT','EBUSY','EACCES'].includes(err.code)) throw err; }
  }, 'Browser did not publish its local debugging port.');
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map();
  let sequence = 0;
  socket.addEventListener('message', ({data}) => {
    const reply = JSON.parse(data);
    if (reply.method === 'Runtime.exceptionThrown') console.error(reply.params.exceptionDetails.exception?.description ?? reply.params.exceptionDetails.text);
    if (!pending.has(reply.id)) return;
    const {resolve, reject} = pending.get(reply.id);
    pending.delete(reply.id);
    if (reply.error) reject(Error(reply.error.message)); else resolve(reply.result);
  });
  function command(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, {resolve,reject});
      socket.send(JSON.stringify({id,method,params}));
    });
  }
  async function evaluate(expression) {
    const r = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  const button = label => '[...document.querySelectorAll("button")].find(b => b.textContent.trim() === ' + JSON.stringify(label) + ')';
  const click = async label => {
    await until(() => evaluate('Boolean(' + button(label) + ')'), 'Button missing: ' + label);
    await evaluate(button(label) + '.click()');
  };
  const viewport = (width,height) => command('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:false});
  async function screenshot(name) {
    if (!evidenceDir) return;
    await mkdir(evidenceDir, {recursive:true});
    const {data} = await command('Page.captureScreenshot', {format:'png'});
    await writeFile(path.join(evidenceDir, name + '.png'), Buffer.from(data, 'base64'));
  }
  await viewport(1200,860);
  await command('Runtime.enable');
  await command('Page.navigate', {url: launchUrl});
  await until(() => evaluate('document.querySelector("main h1")?.textContent === "Jobs"'), 'Jobs page failed to load.');
  const read = pathname => evaluate('fetch(' + JSON.stringify(pathname) + ').then(r => r.json())');
  assert.equal((await read('/api/state')).offlineOnly,true);
  await click('Your AIs');
  await until(() => evaluate('document.querySelector("main h1")?.textContent === "Demo workers"'), 'Offline workers view missing.');
  assert.equal(await evaluate('Boolean(document.querySelector("input[type=password]"))'),false);
  await click('New job');
  await until(() => evaluate('Boolean(document.querySelector("#catalog-file"))'), 'Catalog form missing.');
  const fixture = fileURLToPath(new URL('../examples/seed-library.json', import.meta.url));
  const items = JSON.parse(await readFile(fixture,'utf8'));
  const dom = await command('DOM.getDocument');
  const input = await command('DOM.querySelector',{nodeId:dom.root.nodeId,selector:'#catalog-file'});
  await command('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[fixture]});
  await until(() => evaluate('document.querySelector("#catalog-source")?.textContent.includes("2 entries")'), 'Import did not load.');
  const typeInto = async (selector,value) => {
    await evaluate('(() => { const field = document.querySelector('+JSON.stringify(selector)+'); field.focus(); field.select(); })()');
    await command('Input.insertText',{text:value});
  };
  await typeInto('#catalog-empty','No seeds here');
  await typeInto('#catalog-reset','Reset seed search');
  await screenshot('01-import');
  await click('Use the general text workspace instead');
  await click('Use the catalog workbench');
  assert.equal(await evaluate('document.querySelector("#catalog-reset").value'),'Reset seed search');
  await click('Review the consent');
  await until(() => evaluate('Boolean(' + button('Change something') + ')'), 'Consent did not open.');
  const id = (await read('/api/state')).jobs[0].id;
  const original = await read('/api/jobs/' + id);
  const originalCard = original.card.digest;
  await evaluate(button('Change something') + '.focus()');
  await command('Input.dispatchKeyEvent', {type:'rawKeyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13});
  await command('Input.dispatchKeyEvent', {type:'char',key:'Enter',code:'Enter',text:'\r',unmodifiedText:'\r',windowsVirtualKeyCode:13});
  await command('Input.dispatchKeyEvent', {type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await until(() => evaluate('Boolean(document.querySelector("#catalog-empty"))'), 'Keyboard edit did not open.');
  assert.ok(await evaluate('document.querySelector("#catalog-source").textContent.includes("2 entries")'));
  await typeInto('#catalog-empty','No seeds matched');
  await click('Review the consent');
  await until(() => evaluate('Boolean(' + button('Agree and start') + ')'), 'Revised consent missing.');
  assert.equal((await read('/api/state')).jobs.length,1);
  const revised = await read('/api/jobs/' + id);
  assert.notEqual(revised.card.digest,originalCard);
  assert.ok(revised.card.lines.join(' ').includes('No seeds matched'));
  assert.ok(revised.card.lines.join(' ').includes('Reset seed search'));
  await screenshot('02-consent');
  await click('Agree and start');
  await until(() => evaluate('Boolean(document.querySelector(".project-result a")) && document.querySelector(".goal-title")?.parentElement.parentElement.textContent.includes("Done and checked")'), 'Job failed to reach a checked website.');
  const job = await read('/api/jobs/' + id);
  assert.equal(job.status,'complete');
  assert.deepEqual(job.checkRuns.map(r => r.execution.exitCode), [1,0]);
  assert.ok(job.handoffs.some(h => h.fromLabel.includes('offline') && h.states.accepted));
  await screenshot('03-result');
  const links = await evaluate('Object.fromEntries([...document.querySelectorAll("main a")].map(a => [a.textContent.trim(),a.href]))');
  const preview = links['Open catalog preview'];
  assert.ok(preview && links['Download website (.zip)'] && links['Download the receipt']);
  // Same-origin reads use this test profile’s own local login. The download is inspected without saving it.
  assert.deepEqual(await evaluate('(async () => {const r=await fetch(' + JSON.stringify(links['Download website (.zip)']) + '); return [r.status,...new Uint8Array(await r.arrayBuffer()).slice(0,2)];})()'), [200,80,75]);
  assert.equal(await evaluate('(async () => {const r=await fetch(' + JSON.stringify(links['Download the receipt']) + '); return r.status;})()'),200);
  await viewport(390,844);
  await evaluate('window.scrollTo(0,0)');
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Horizontal overflow on small result screen.');
  assert.ok(await evaluate('document.querySelector("#stop-all").getBoundingClientRect().top >= 0'));
  assert.ok(await evaluate('document.querySelector("header").getBoundingClientRect().height < 135'), 'Controls consume too much vertical space.');
  assert.ok(await evaluate('document.querySelector(".project-result a").getBoundingClientRect().bottom < innerHeight'), 'Working website link falls below the first mobile screen.');
  await screenshot('04-mobile');
  if (evidenceDir) {
    await writeFile(path.join(evidenceDir,'receipt.json'),await evaluate('fetch('+JSON.stringify(links['Download the receipt'])+').then(r=>r.text())'));
    const downloaded = await evaluate('fetch('+JSON.stringify(links['Download website (.zip)'])+').then(async r=>Array.from(new Uint8Array(await r.arrayBuffer())))');
    await writeFile(path.join(evidenceDir,'website.zip'),Buffer.from(downloaded));
    await writeFile(path.join(evidenceDir,'source-catalog.json'),await readFile(fixture,'utf8'));
    await writeFile(path.join(evidenceDir,'checkpoint.json'),JSON.stringify(await read('/api/jobs/'+id+'/checkpoint'),null,2));
  }
  await command('Page.navigate', {url:preview});
  await until(() => evaluate('Boolean(document.querySelector("input"))'), 'Preview did not load.');
  await evaluate('const input=document.querySelector("input"); input.value="absent-seed-xyz"; input.dispatchEvent(new Event("input",{bubbles:true}));');
  await until(() => evaluate('document.body.innerText.includes("No seeds matched")'), 'Preview empty-state copy failed.');
  await click('Reset seed search');
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("#kits li h2"),el=>el.textContent)'),items.map(i=>i.title));
  await screenshot('05-owner-catalog');
  assert.equal(await evaluate('document.querySelector("input").value'),'');
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Horizontal overflow in preview.');
  console.log('Browser passed: imported seed catalog and exact owner labels, keyboard draft revision, one job, failed and corrected versions, fallback handoff, receipt and website downloads, interactive preview, 390px layout.');
} finally {
  socket?.close();
  if (browser && browser.exitCode === null && browser.signalCode === null) {
    const exited = once(browser, 'exit'); browser.kill(); await exited;
  }
  if (service && service.exitCode === null && service.signalCode === null) {
    const exited = once(service, 'exit'); service.kill(); await exited;
  }
  // profile was created above with mkdtemp; no caller-supplied location is removed.
  await rm(profile, {recursive:true,force:true,maxRetries:8,retryDelay:150});
}
