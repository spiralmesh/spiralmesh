import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdir,readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createApp } from '../src/server.js';
import { MemoryVault } from '../src/vault.js';
import { IMAGE, MANIFEST, source } from '../src/project-command.js';

async function service(t) {
  const lines=[];
  const vault=new MemoryVault();
  const app=await createApp({projectWorkspace:true,demo:true,offlineOnly:true,vault,log:l=>lines.push(l)});
  t.after(()=>app.close());
  const {url,launchUrl}=await app.listen(0);
  const signIn=await fetch(launchUrl,{redirect:'manual'});
  const cookie=signIn.headers.get('set-cookie').split(';')[0];
  async function request(method,route,body,key=randomUUID()) {
    const headers={cookie};
    if (method==='POST') Object.assign(headers,{'idempotency-key':key,'content-type':'application/json'});
    const r=await fetch(new URL(route,url),{method,headers,body:method==='POST'?JSON.stringify(body):undefined});
    return {status:r.status,body:await r.json(),headers:r.headers};
  }
  const {body:{files}}=await request('GET','/api/project-examples/workshop-recovery');
  const changes=JSON.parse(files[MANIFEST]).changes;
  const {body:state}=await request('GET','/api/state');
  const project={files,request:changes[0].request};
  const id=label=>state.connections.find(c=>c.label===label).id;
  const spec={projectId:'static-project-repair',project,builder:id('Stand-in builder'),checker:id('Stand-in checker'),
    caps:{maxCalls:6,maxMinutes:2,maxCostUsd:0}};
  return {request,app,vault,lines,url,changes,spec};
}

test('preview is session protected, side-effect free and the server refuses missing/stale baseline permissions',async t=>{
  const s=await service(t), p=s.spec.project;
  const anon=await fetch(new URL('/api/project-check-preview',s.url),{method:'POST',
    headers:{'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify(p)});
  assert.equal(anon.status,401);
  const routesBefore=Object.keys(s.app.engine.state.jobs).length;
  const preview=await s.request('POST','/api/project-check-preview',p);
  assert.equal(preview.status,200);
  assert.deepEqual(preview.body,{filesDigest:source(p).baselineDigest,request:p.request,command:['node','check-project.mjs','standard']});
  assert.equal(Object.keys(s.app.engine.state.jobs).length,routesBefore);
  assert.equal((await s.request('POST','/api/jobs',s.spec)).status,400);
  const project={...p,files:{...p.files,'check-project.mjs':p.files['check-project.mjs']+'\n'}};
  const changed=await s.request('POST','/api/jobs',{...s.spec,project,approvedCheck:preview.body});
  assert.equal(changed.status,400);
  const revised=await s.request('POST','/api/jobs',{...s.spec,project:{...p,request:s.changes[1].request},approvedCheck:preview.body});
  assert.equal(revised.status,400);
  assert.equal(Object.keys(s.app.engine.state.jobs).length,routesBefore);
  assert.equal((await s.request('GET','/api/state')).body.standInCallsThisProcess,0);
});

test('project bytes containing a saved credential cannot enter an accepted job, receipt or operator log',async t=>{
  const s=await service(t);
  const canary='FAKE-SAVED-CREDENTIAL-'+randomUUID();
  await s.vault.put('test-fixture',canary);
  const {files,request}=s.spec.project;
  const project={request,files:{...files,'note.txt':'fixture with '+canary}};
  const preview=await s.request('POST','/api/project-check-preview',project);
  const response=await s.request('POST','/api/jobs',{...s.spec,project,approvedCheck:preview.body});
  assert.equal(response.status,400,JSON.stringify(response.body));
  assert(!JSON.stringify([response.body,s.app.engine.state,s.lines]).includes(canary));
});

const socket=process.platform==='win32'?'npipe:////./pipe/docker_engine':'unix:///var/run/docker.sock';
const docker=spawnSync('docker',['--host',socket,'image','inspect','--format','{{.Id}}',IMAGE],{encoding:'utf8',windowsHide:true,timeout:5000});
const dockerTest={skip:docker.status===0 && docker.stdout.trim()===IMAGE ? false : 'The local pinned Docker image is unavailable.'};
test('replaying a baseline approval returns the same job without starting agents or creating another job',dockerTest,async t=>{
  const s=await service(t);
  const approved=await s.request('POST','/api/project-check-preview',s.spec.project);
  const key=randomUUID();
  const payload={...s.spec,approvedCheck:approved.body};
  const first=await s.request('POST','/api/jobs',payload,key);
  assert.equal(first.status,200,JSON.stringify(first.body));
  assert.equal(first.body.job.baselineRun.status,'failed');
  const second=await s.request('POST','/api/jobs',payload,key);
  assert.equal(second.status,200);
  assert.equal(second.headers.get('idempotent-replay'),'true');
  assert.equal(second.body.job.id,first.body.job.id);
  assert.deepEqual(second.body.job.baselineRun,first.body.job.baselineRun);
  assert.equal(Object.keys(s.app.engine.state.jobs).length,1);
  assert.equal((await s.request('GET','/api/state')).body.standInCallsThisProcess,0);
  assert.equal((await s.request('POST','/api/jobs',{...payload,autoContinue:true},key)).status,409);
});

test('recovery setup distinguishes cold model bytes, matching installed workers, and an unknown cache',async ()=>{
  const script=await readFile(new URL('../ui/developer-ui.js',import.meta.url),'utf8');
  for (const [builder,reviewer,expected] of [
    [false,false,'account for 12.00 GB'],
    [true,false,'account for 5.00 GB'],
    [false,true,'account for 7.00 GB'],
    [true,true,'reuse them without a model download']
  ]) {
    const context={navigator:{platform:'Win32'}};
    runInNewContext(script,context);
    const nodes=new Map();
    const h=(tag,attrs,...children)=>{
      const node={children,append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;}};
      if (attrs?.id) nodes.set(attrs.id,node);
      return node;
    };
    context.DeveloperUI.home({h,conns:[],state:{offlineOnly:false},api:async()=>({
      selection:{builderBytes:7e9,reviewerBytes:5e9},local:{available:builder},review:{available:reviewer}
    })},[]);
    await new Promise(resolve=>setImmediate(resolve));
    const text=nodes.get('worker-download-size').children.join(' ');
    assert.match(text,/model files total about 12.00 GB/);
    assert.match(nodes.get('reviewer-screen-status').children.join(' '),/independent local reviewer is OpenAI gpt-oss-20b\. Its review assessment is recorded in RELEASE_STATUS\.md/);
    assert.ok(text.includes(expected),text);
    assert.equal(nodes.has('setup-models'),!(builder && reviewer));
  }
});

test('the job form offers a pinned local backup and submits only the current approved command once per click',async ()=>{
  const dir=new URL('../examples/workshop-recovery/',import.meta.url);
  const files=Object.fromEntries(await Promise.all((await readdir(dir)).map(async n=>[n,await readFile(new URL(n,dir),'utf8')])));
  const changes=JSON.parse(files[MANIFEST]).changes;
  const context={document:{getElementById:()=>null}};
  runInNewContext(await readFile(new URL('../ui/developer-ui.js',import.meta.url),'utf8'),context);
  const nodes=new Map(),posts=[];
  const conns=[
    {id:'b',label:'Stand-in builder',kind:'fake',simulated:true,capabilities:['build']},
    {id:'c',label:'Stand-in checker',kind:'fake',simulated:true,capabilities:['review']},
    {id:'term',label:'Claude Code terminal (MCP)',kind:'manual',capabilities:['build']},
    {id:'local',label:'Qualified local',kind:'ollama',qualifiedProjectBuilder:true,capabilities:['build']},
    {id:'unqualified',label:'Unqualified local',kind:'ollama',qualifiedProjectBuilder:false,capabilities:['build']}
  ];
  let releaseJob;
  const w={
    h(tag,attrs,...children){const n={tag,attrs,children:children.flat(Infinity).filter(Boolean)};if(attrs.id) nodes.set(attrs.id,n);return n;},
    conns,options:{requests:['Search'],offlineLinkRequest:'Fix links'},go(){},toast(m){throw Error(m);},
    render(){context.DeveloperUI.project(w);},
    async api(method,route,body){
      if(method==='GET') return {files};
      if(route==='/api/project-check-preview') return {request:body.request,filesDigest:'hash',command:['node','check-project.mjs',changes.find(c=>c.request===body.request).args[0]]};
      posts.push(JSON.parse(JSON.stringify(body))); await new Promise(resolve=>{releaseJob=resolve;});return {job:{id:'created'}};
    }
  };
  w.render();
  await nodes.get('workshop-recovery').attrs.onclick();
  const options=id=>nodes.get(id).children.map(c=>c.attrs.value);
  assert(options('project-backup').includes('local'));assert(!options('project-backup').includes('unqualified'));
  assert(!options('project-checker').includes('local'));
  nodes.get('project-builder').attrs.onchange({target:{value:'term'}});
  nodes.get('project-checker').attrs.onchange({target:{value:'c'}});
  nodes.get('project-backup').attrs.onchange({target:{value:'local'}});
  nodes.get('project-request').attrs.onchange({target:{value:changes[1].request}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(nodes.get('review-project-plan').attrs.disabled,false);
  const submit=nodes.get('review-project-plan').attrs.onclick;
  const first=submit();await submit();assert.equal(posts.length,1);
  assert.equal(posts[0].builder,'term');assert.deepEqual(posts[0].backups,['local']);assert.equal(posts[0].autoContinue,true);
  assert.deepEqual(posts[0].approvedCheck.command,['node','check-project.mjs','short']);
  assert.equal(posts[0].approvedCheck.request,changes[1].request);
  assert.equal(posts[0].caps.maxMinutes,30);
  releaseJob();await first;
});

test('revised project command requires current approval and stale passing artifacts cannot be downloaded as current',dockerTest,async t=>{
  const s=await service(t);
  const project=s.spec.project;
  const reviseTo=s.changes[1].request;
  const fake=s.app.engine.workers.fake;
  const originalCall=fake.call;
  fake.call=async input=>{
    const packet=JSON.parse(input.user.slice(input.user.indexOf('{')));
    const transport=await originalCall(input);
    const reply=JSON.parse(transport.text);
    if (packet.next.action!=='review') {
      reply.candidate=JSON.stringify({...JSON.parse(project.files['first-guide.json']),timeout:90},null,2)+'\n';
    } else {
      reply.verdict='fail'; reply.findings=[{criterion:'Peer review',evidence:'Controlled disagreement on the allowed workshop timing.',
        proposed_fix:'Use the other timing if approved.',severity:'blocking'}];delete reply.revised_candidate;
    }
    return {...transport,text:JSON.stringify(reply)};
  };
  const approved=(await s.request('POST','/api/project-check-preview',project)).body;
  const initial=await s.request('POST','/api/jobs',{...s.spec,approvedCheck:approved,caps:{...s.spec.caps,maxRepairRounds:0}});
  assert.equal(initial.status,200,JSON.stringify(initial.body));
  const id=initial.body.job.id; const route='/api/jobs/'+id;
  const started=await s.request('POST',route+'/consent',{expectedRevision:initial.body.job.revision,cardDigest:initial.body.card.digest});
  assert.equal(started.status,200,JSON.stringify(started.body));
  await s.app.engine.idle();
  const after=(await s.request('GET',route)).body;
  const choice=after.decisions.find(d=>d.status==='open' && d.kind==='disagreement');
  assert(choice,JSON.stringify({status:after.status,decisions:after.decisions}));
  assert.equal(after.checkRuns.at(-1).status,'passed');
  const latest=after.candidates.at(-1);
  const artifactRoute=route+'/artifacts/'+latest.version+'/checked-copy';
  const missing=await s.request('POST',route+'/requirement-card',{decisionId:choice.id,request:reviseTo,expectedRevision:after.revision});
  assert.equal(missing.status,400);
  const current=(await s.request('GET',route)).body;
  assert.equal(current.revision,after.revision);
  const revised=(await s.request('POST',route+'/requirement-check-preview',{request:reviseTo})).body;
  assert.deepEqual(revised.command,['node','check-project.mjs','short']);
  const proposal=await s.request('POST',route+'/requirement-card',{decisionId:choice.id,request:reviseTo,expectedRevision:after.revision,approvedCheck:revised});
  assert.equal(proposal.status,200,JSON.stringify(proposal.body));
  const card=proposal.body.decisions.find(d=>d.id===choice.id).requirementCard;
  const decision=await s.request('POST',route+'/decide',{decisionId:choice.id,choice:'change_requirement',cardDigest:card.digest,expectedRevision:proposal.body.revision});
  assert.equal(decision.status,200,JSON.stringify(decision.body));
  await s.app.engine.idle();
  const final=(await s.request('GET',route)).body;
  assert.equal(final.requirementRevision,2);
  assert.equal(final.goal,reviseTo);
  assert.equal(final.checkRuns.find(r=>r.execution?.requirementRevision===2 && r.candidateHash===latest.hash)?.status,'failed',
    JSON.stringify(final.checkRuns.map(r=>({hash:r.candidateHash,revision:r.execution?.requirementRevision,status:r.status}))));
  assert.equal((await s.request('GET',artifactRoute)).status,404);
});
