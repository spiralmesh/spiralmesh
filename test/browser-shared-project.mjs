// Real installed browser and shipped UI, with a loopback fixture for project reads and owner decisions.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openControl } from './local-browser-control.mjs';

const browserPath = process.argv[2];
if (!browserPath) throw Error('Supply the installed browser executable.');
const at = new URL('../ui/', import.meta.url);
const site = new Map([['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/developer-ui.js', ['developer-ui.js', 'text/javascript']], ['/styles.css', ['styles.css', 'text/css']]]);
const current = { context: {
  project: { title: 'Qualification checklist', goal: 'Keep the team on its current project.', status:'active',
    requirements: [{id: 1, text: 'Use this PC.'}], decisions: [{id: 1, text: 'Use this PC.', check: 'Open the checklist.'}] },
  work: { writer: 'Codex', reviewer: 'CASE', next_actor: 'Codex', next_item: 1, waiting_on: null },
  memory: { preferences: [{content: 'Use short headings.'}], project: [{content: 'Project-specific note.'}] },
  limits: { charter: 'One checklist', execution: 'unverified' }, authority: { may_dispatch: false, may_write: false },
}, files: [{id: 'check', path: 'check.md', text: 'Use a separate laptop\n<em>literal file text</em>\n'}],
drafts: [{path: 'check.md', text: 'Use this PC.\n'}], stopped: false,
handoffs:[{recipient:'S18_TALLY_ACTIVE',path:'check.md',state:'relay_emitted'}] };
let shared = true;
let fail = false;
let hold;
let reads = 0;
let acceptedRequests = 0, startRequests = 0, assignmentRequests = 0, automaticRequests = 0;
const sourceSha256 = '1'.repeat(64);
const digest = '8'.repeat(64), revision = '9'.repeat(64), assignmentId = '7'.repeat(64), receiptId = '6'.repeat(64);
const laterAssignment = '5'.repeat(64), newTask = 'Replace the room name and keep the date.';
const autoAssignment = '4'.repeat(64), approvalId = '3'.repeat(64), checkedReceipt = '2'.repeat(64);
const revisedTask = 'Keep the verified room in the checklist.', revisedId = 'a'.repeat(64), revisedApproval = 'b'.repeat(64);
const server = createServer(async (req, res) => {
  if (req.url === '/api/state') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({sharedProject: shared, jobs: [], connections: [], product: {version: 'test'}}));
  } else if (req.url === '/api/shared-project') {
    reads++;
    if (hold) await hold;
    res.writeHead(fail ? 503 : 200, {'content-type': 'application/json'});
    res.end(JSON.stringify(fail ? {error: 'NO_CURRENT_CONTEXT'} : current));
  } else if (req.url === '/api/shared-project/assign' && req.method === 'POST') {
    let body = '';
    for await (const part of req) body += part;
    const data = JSON.parse(body);
    assert.deepEqual(data,{previousAssignmentId:assignmentId,revision,path:'check.md',sourceSha256,to:'codex',assignment:newTask,
      checks:[{id:'check-1',kind:'contains',arg:'Room 3'},{id:'check-2',kind:'contains',arg:'Saturday'},{id:'check-3',kind:'not_contains',arg:'Room 2'}]});
    assert.equal(req.headers.origin,'http://'+req.headers.host);
    assert.ok(req.headers['idempotency-key']);
    assignmentRequests++;
    current.previousResults = [{receiptId,path:'check.md',sha256:digest,assignment:current.continuation.assignment}];
    current.continuation = {...current.continuation,assignment:newTask,assignmentId:laterAssignment,
      checks:data.checks.map(check=>({...check,label:check.arg}))};
    current.launch = {...current.launch,available:true,state:'ready',assignmentId:laterAssignment};
    current.accepted = null;current.submissions = [];
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({assignmentId:laterAssignment}));
  } else if (req.url === '/api/shared-project/approve-automatic' && req.method === 'POST') {
    let body = '';
    for await (const part of req) body += part;
    const data = JSON.parse(body);
    const revisionAfterFailure = current.automatic?.state === 'checks_failed';
    assert.deepEqual(data,{previousAssignmentId:revisionAfterFailure ? autoAssignment : laterAssignment,revision,
      path:'check.md',sourceSha256,to:'codex',assignment:revisionAfterFailure ? revisedTask : newTask,
      checks:[{id:'check-1',kind:'contains',arg:'Room 3'}],payer:'chatgpt-plan'});
    assert.equal(req.headers.origin,'http://'+req.headers.host);
    assert.ok(req.headers['idempotency-key']);
    automaticRequests++;
    if (revisionAfterFailure) {
      const previous=current.submissions[0];
      current.previousFailedAssignments=[{...previous,text:'Old room.',assignment:newTask,approvalId,assignmentId:autoAssignment}];
    }
    const nextId=revisionAfterFailure ? revisedId : autoAssignment, nextApproval=revisionAfterFailure ? revisedApproval : approvalId;
    current.continuation = {...current.continuation,assignment:data.assignment,assignmentId:nextId,checks:data.checks};
    current.automatic = {assignmentId:nextId,approvalId:nextApproval,state:'queued',payer:data.payer};
    current.launch = {...current.launch,assignmentId:nextId,state:'ready',available:true};
    current.accepted=null; current.submissions=[];
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({assignmentId:nextId,approvalId:nextApproval}));
  } else if (req.url === '/api/shared-project/start-handoff' && req.method === 'POST') {
    let body = '';
    for await (const part of req) body += part;
    assert.deepEqual(JSON.parse(body),{assignmentId:assignmentRequests ? laterAssignment : assignmentId,
      revision,path:'check.md',sourceSha256,payer:'chatgpt-plan'});
    assert.equal(req.headers.origin,'http://'+req.headers.host);
    assert.ok(req.headers['idempotency-key']);
    startRequests++;
    current.launch = {...current.launch,available:false,state:'dispatched',reason:'Codex started this assignment.'};
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify(current.launch));
  } else if (req.url === '/api/shared-project/accept' && req.method === 'POST') {
    let body = '';
    for await (const part of req) body += part;
    assert.deepEqual(JSON.parse(body),{path:'check.md',sha256:digest,revision,assignmentId});
    assert.ok(req.headers['idempotency-key']);
    acceptedRequests++;
    current.accepted={path:'check.md',sha256:digest,text:current.drafts[0].text,receipt:{receiptId,revision,assignmentId}};
    current.drafts.push({path:'check.md',sha256:sourceSha256,text:'Unfinished draft from Claude.'});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify(current.accepted));
  } else if (site.has(req.url)) {
    const [name,type] = site.get(req.url);
    res.setHeader('content-type', type);
    res.end(await readFile(new URL(name, at)));
  } else { res.writeHead(404); res.end(); }
});
async function until(check, reason) {
  for (let i = 0; i < 160; i++) { if (await check()) return; await sleep(60); }
  throw Error(reason);
}
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const profile = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-shared-ui-'));
const chrome = spawn(browserPath, ['--headless=new','--remote-debugging-port=0','--user-data-dir=' + profile,
  '--disable-extensions','--disable-background-networking','--disable-component-update','--disable-sync',
  '--no-first-run','--no-default-browser-check','--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=localhost;127.0.0.1','about:blank'], {stdio:'ignore',windowsHide:true});
const exited = once(chrome, 'exit');
let tab;
try {
  let port;
  await until(async () => { try { port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]; }
    catch { /* The browser is starting */ } return port; }, 'Browser did not start.');
  tab = await openControl(port);
  const home = 'http://127.0.0.1:' + server.address().port;
  const contains = text => tab.evaluate('document.querySelector("main")?.innerText.includes(' + JSON.stringify(text) + ')');
  const press = label => tab.evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent === ' + JSON.stringify(label) + ').click()');
  await tab.command('Page.navigate', {url: home});
  await until(() => contains('Continue this project'), 'Shared project did not open.');
  assert.ok(await contains(current.context.project.goal));
  assert.ok(await contains('Waiting on Tally to review the saved draft'));
  assert.ok(await contains('Relay has queued the handoff.'));
  assert.equal(reads, 1);
  current.handoffs[0].state='adapter_received';
  await press('Continue this project');
  await until(() => contains('Submitted drafts'), 'Saved work did not open.');
  assert.deepEqual(await tab.evaluate('[...document.querySelectorAll("pre")].map(e => e.textContent)'),
    [current.files[0].text, current.drafts[0].text]);
  assert.ok(await contains('Use short headings.'));
  assert.ok(await contains('Project-specific note.'));
  assert.ok(await contains('The client received the notification.'));
  assert.equal(reads, 2);
  await sleep(3650);
  assert.equal(reads, 2, 'Shared reads should only occur on entry or explicit refresh.');
  current.handoffs[0].state='partner_replied';
  current.handoffs[0].reply={messageId:'RMSG-controlled'};
  await press('Refresh project');
  await until(()=>contains('Tally replied about the saved draft'),'Linked reply unavailable.');
  assert.ok(await contains('Check its contents against the saved draft.'));
  const detail = await tab.evaluate('[...document.querySelectorAll("summary")].find(e => e.textContent==="Handoff receipt").parentElement.textContent');
  assert.ok(detail.includes('RMSG-controlled'));
  current.handoffs[0].revisionScope='earlier';
  current.drafts=[];
  await press('Refresh project');
  await until(()=>contains('Earlier project revision'),'Historical handoff not identified.');
  assert.ok(await contains('Tally replied to the earlier draft.'));
  assert.equal(await contains('Tally replied about the saved draft'),false);
  assert.equal(await contains('Waiting on Tally to review'),false);
  current.continuation = {from:'claude',to:'codex',path:'check.md',sourceSha256,assignment:'Finish the checklist on this PC.',revision,assignmentId};
  current.launch = {state:'ready',available:true,client:'codex',path:'check.md',assignmentId,revision,
    sourceSha256,billing:'Codex uses the ChatGPT plan signed in on this PC. Plan usage limits apply.'};
  current.drafts = [{path:'check.md',sha256:sourceSha256,text:'Unfinished draft from Claude.'}];
  const findStart = '[...document.querySelectorAll("button")].find(b=>b.textContent==="Start handoff")';
  await press('Refresh project');
  await until(()=>contains('Inspect saved draft'),'Saved handoff source missing.');
  assert.ok(await contains(current.launch.billing));
  assert.ok(await contains('Codex will continue check.md'));
  assert.equal(await tab.evaluate('document.querySelector("#handoff-payer").value'),'');
  assert.equal(await tab.evaluate(findStart+'.disabled'),true);
  await tab.evaluate('[...document.querySelectorAll("summary")].find(e=>e.textContent==="Inspect saved draft").click()');
  assert.ok(await contains('Unfinished draft from Claude.'));
  assert.ok(await contains(sourceSha256));
  await press('Start handoff');
  assert.equal(startRequests,0);
  current.launch.client='claude';
  await press('Refresh project');
  await until(()=>contains('a different recipient'),'Unsupported recipient was offered.');
  assert.equal(await tab.evaluate('!!document.querySelector("#handoff-payer")'),false);
  current.launch.client='codex';
  current.drafts[0].sha256='0'.repeat(64);
  await press('Refresh project');
  await until(()=>contains('does not match this assignment'),'Missing source check did not refresh.');
  assert.equal(await tab.evaluate('!!document.querySelector("#handoff-payer")'),false);
  current.drafts[0].sha256=sourceSha256;
  await press('Refresh project');
  await until(()=>contains('Inspect saved draft'),'Ready grant did not return.');
  await tab.evaluate('document.querySelector("#handoff-payer").value="chatgpt-plan"; document.querySelector("#handoff-payer").dispatchEvent(new Event("change"));');
  await tab.evaluate('(()=>{const b='+findStart+'; b.click();b.click()})()');
  await until(()=>contains('Codex started this assignment.'),'Start did not show the new handoff state.');
  assert.equal(startRequests,1);
  assert.equal(await tab.evaluate('Boolean('+findStart+')'),false);
  current.drafts = [{path:'check.md',sha256:digest,text:'Qualified on this PC.\n'}];
  current.submissions = [{path:'check.md',sha256:digest,client:'codex',checks:{status:'failed',
    results:[{label:'Names the current PC',status:'failed',detail:'missing'}]}}];
  await press('Refresh project');
  await until(()=>contains('Accept checked file'),'Submission missing.');
  assert.ok(await tab.evaluate('[...document.querySelectorAll("button")].find(b => b.textContent==="Accept checked file").disabled'));
  current.submissions[0].checks.status='passed';
  current.submissions[0].checks.results[0]={label:'Names the current PC',status:'passed',detail:'found'};
  await press('Refresh project');
  await until(()=>contains('Names the current PC — passed'),'Passing check missing.');
  await press('Accept checked file');
  await until(()=>contains('Accepted result'),'Accepted file missing.');
  const receiptLink = await tab.evaluate('[...document.querySelectorAll("a")].find(a=>a.textContent==="Download receipt").getAttribute("href")');
  assert.equal(receiptLink,'/api/shared-project/results/'+receiptId+'/receipt');
  assert.equal(await contains(receiptId),true);
  await tab.command('Page.navigate',{url:home});
  await until(()=>contains('Accepted result'),'Accepted result not recovered on reload.');
  assert.equal(await contains('Qualified on this PC.'),true);
  assert.equal(acceptedRequests,1);
  assert.equal(startRequests,1,'Receipt reopen must never relaunch');
  assert.equal(await tab.evaluate('Boolean('+findStart+')'),false,'A completed assignment never offers Start');
  assert.equal(await tab.evaluate('document.querySelector("#assignment-recipient").value'),'');
  await press('Assign work');
  assert.equal(assignmentRequests,0);
  await tab.evaluate(`document.querySelector('#assignment-recipient').value='codex';
    document.querySelector('#assignment-task').value=${JSON.stringify(newTask)};
    document.querySelector('#assignment-contains').value='Room 3\\nSaturday';
    document.querySelector('#assignment-excludes').value='Room 2';
    document.querySelector('#assign-work').click();document.querySelector('#assign-work').click();`);
  await until(()=>contains('Inspect saved draft'),'New assignment could not be reviewed.');
  assert.ok(await contains(newTask));
  assert.equal(assignmentRequests,1);assert.equal(startRequests,1);
  assert.equal(await tab.evaluate('document.querySelector("#handoff-payer").value'),'');
  assert.equal(await tab.evaluate(findStart+'.disabled'),true);
  const earlierLink = await tab.evaluate('[...document.querySelectorAll("a")].find(a=>a.textContent==="Download earlier receipt").getAttribute("href")');
  assert.equal(earlierLink,receiptLink);
  await tab.command('Page.navigate',{url:home});
  await until(()=>contains('Continue this project'),'New assignment did not reopen.');
  await press('Continue this project');
  await until(()=>contains('Checks for this assignment'),'Assignment checks did not reopen.');
  assert.equal(assignmentRequests,1);assert.equal(startRequests,1);
  assert.equal(await tab.evaluate('document.querySelector("#handoff-payer").value'),'');
  await tab.evaluate('document.querySelector("#handoff-payer").value="chatgpt-plan"; document.querySelector("#handoff-payer").dispatchEvent(new Event("change"));');
  await tab.evaluate('(()=>{const b='+findStart+'; b.click();b.click()})()');
  await until(()=>contains('Codex started this assignment.'),'New assignment did not start.');
  assert.equal(startRequests,2,'One Start for each of two different assignments');
  current.accepted = {path:'check.md',sha256:digest,text:'Room 3',receipt:{receiptId,assignmentId:laterAssignment,revision}};
  await press('Refresh project');
  await until(()=>contains('Assign new work'),'Could not set up automatic handoff.');
  assert.equal(await tab.evaluate('document.querySelector("#assignment-route").value'),'guided');
  await tab.evaluate(`const form=document.querySelector('#assignment-route').closest('form');
    form.querySelector('#assignment-recipient').value='codex';
    form.querySelector('#assignment-task').value=${JSON.stringify(newTask)};
    form.querySelector('#assignment-contains').value='Room 3';
    form.querySelector('#assignment-route').value='automatic';
    form.querySelector('#assignment-route').dispatchEvent(new Event('change'));`);
  assert.equal(await tab.evaluate('document.querySelector("#automatic-payer").value'),'');
  assert.ok(await tab.evaluate('document.querySelector("#approve-automatic").disabled'));
  assert.ok(await contains('signed-in ChatGPT plan'));
  assert.ok(await contains('cannot set a dollar cap'));
  assert.ok(await contains('When every check passes'));
  await tab.evaluate(`const payer=document.querySelector('#automatic-payer');payer.value='chatgpt-plan';payer.dispatchEvent(new Event('change'));
    const approve=document.querySelector('#approve-automatic');approve.click();approve.click();`);
  await until(()=>contains('The approved task is queued.'),'Successful approval did not show the queued work.');
  assert.equal(automaticRequests,1);
  assert.equal(assignmentRequests,1);
  assert.equal(startRequests,2);
  assert.equal(await tab.evaluate('Boolean('+findStart+')'),false,'Approved automatic work cannot offer another Start.');
  current.automatic.state='checks_failed';
  current.drafts.push({path:'check.md',sha256:'0'.repeat(64),text:'Old room.'});
  current.submissions=[{path:'check.md',sha256:'0'.repeat(64),client:'codex',
    checks:{status:'failed',results:[{label:'Includes Room 3',status:'failed',detail:'missing'}]}}];
  await until(()=>contains('Assign revised work'),'Failed assignment could not be revised.');
  assert.ok(await contains('Includes Room 3 — failed'));
  assert.equal(await contains('Accept checked file'),false);
  assert.equal(await contains('Start handoff'),false);
  assert.equal(await tab.evaluate('document.querySelector("#assignment-recipient").value'),'');
  await tab.evaluate(`const recovery=document.querySelector('#assignment-route').closest('form');
    recovery.querySelector('#assignment-recipient').value='codex';
    recovery.querySelector('#assignment-task').value=${JSON.stringify(revisedTask)};
    recovery.querySelector('#assignment-contains').value='Room 3';
    recovery.querySelector('#assignment-route').value='automatic';
    recovery.querySelector('#assignment-route').dispatchEvent(new Event('change'));`);
  assert.equal(await tab.evaluate('document.querySelector("#automatic-payer").value'),'');
  assert.ok(await tab.evaluate('document.querySelector("#approve-automatic").disabled'));
  await tab.evaluate(`const nextPayer=document.querySelector('#automatic-payer');nextPayer.value='chatgpt-plan';
    nextPayer.dispatchEvent(new Event('change'));document.querySelector('#approve-automatic').click();`);
  await until(()=>contains('The approved task is queued.'),'Separate revision approval missing.');
  assert.equal(automaticRequests,2);
  await tab.evaluate('[...document.querySelectorAll("summary")].find(e=>e.textContent==="Earlier failed assignments").click()');
  assert.ok(await contains('Old room.'));
  assert.ok(await contains(approvalId));
  current.automatic.state='completed';
  current.accepted={path:'check.md',sha256:digest,text:'Room 3',receipt:{receiptId:checkedReceipt,decisionSource:'automatic-checks',approvalId:revisedApproval}};
  await until(()=>contains('Checked result'),'Automatic completion did not appear on its own.');
  assert.ok(await contains('Download checked file'));
  assert.equal(await contains('Accepted result'),false);
  await tab.command('Page.navigate',{url:home});
  await until(()=>contains(checkedReceipt),'Checked receipt did not reopen.');
  assert.equal(acceptedRequests,1,'Automatic route requested no manual acceptance.');
  assert.equal(automaticRequests,2);
  assert.equal(startRequests,2,'Automatic route never issued a Start request.');
  fail = true;
  await press('Continue this project');
  await until(() => contains('Project access is paused'), 'Missing reconnect guidance.');
  assert.equal(await contains(current.context.project.goal), false);
  assert.equal(await tab.evaluate('document.querySelectorAll("pre").length'), 0);
  fail = false;
  let release;
  hold = new Promise(resolve => { release = resolve; });
  const readsBeforeRetry=reads;
  await press('Try again');
  await until(() => reads === readsBeforeRetry+1, 'Reconnect did not retry.');
  await press('Jobs');
  await until(() => contains('Start a build and check job'), 'Legacy jobs navigation was lost.');
  release();
  hold = null;
  await press('Shared project');
  await until(() => contains('Continue this project'), 'Project did not reopen.');
  shared = false;
  await tab.command('Page.navigate', {url: home});
  await until(() => contains('Start a build and check job'), 'Legacy default did not return.');
  assert.ok(await tab.evaluate('document.querySelector("nav [data-view=shared]").hidden'));
  console.log('PASS: project entry, saved files, scoped memories, explicit payer, guided Start, one automatic approval, checked receipt without another click or relaunch, reconnect and legacy entry.');
} finally {
  await tab?.command('Browser.close').catch(() => {});
  tab?.ws.close();
  if (chrome.exitCode === null) chrome.kill();
  await exited.catch(() => {});
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(profile, {recursive:true, force:true, maxRetries:8, retryDelay:250});
}
