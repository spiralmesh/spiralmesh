import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { admit, composePreview, FILES, REQUESTS, sha } from './developer-project-profile.js';
import { validateLogic } from './developer-project-grammar.js';

export const DEVELOPER_REQUESTS=REQUESTS;
export const DEVELOPER_REQUEST=REQUESTS[0];
export const DEVELOPER_FILES=FILES;
export const normalizeDeveloperProject=admit;
export const developerPreviewDocument=composePreview;
const checker=readFileSync(new URL('./developer-project-child.js',import.meta.url),'utf8');
const checkCode=Object.fromEntries(['developer-project-grammar.js','developer-project-profile.js','developer-project.js','developer-project-child.js']
  .map(name=>[name,sha(readFileSync(new URL('./'+name,import.meta.url)))]));
const seconds=5;
const checks=Object.freeze([
  {id:'project-search',label:'Search the approved fields for matching records, including mixed case and whitespace.'},
  {id:'project-category',label:'Search stays inside the selected category.'},
  {id:'project-reset',label:'Reset clears search and category and restores every original row.'},
  {id:'project-data',label:'Original data bytes and stable IDs are preserved.'},
].map(Object.freeze));

export function developerRequirements(project) {
  if (!REQUESTS.includes(project?.request)) throw Error('Choose a supported project request.');
  return {goal:project.request,criteria:checks.map(c=>c.label),checks:checks.map(c=>({...c}))};
}
export function developerSource(project) {
  const p=admit(project);
  const files=Object.fromEntries(FILES.map(name=>[name,sha(p.files[name])]));
  return {profile:'static-project-repair.v1',files,baselineDigest:sha(JSON.stringify(files)),editableFile:'app.js'};
}
export function developerDefinitionDigest(project) {
  return sha(JSON.stringify({profile:'static-project-repair.checks.v1',source:developerSource(project),
    scope:developerRequirements(project),checkCode}));
}

function execute(cwd) {
  const args=['--permission','--allow-fs-read='+cwd,'--no-addons','--disable-proto=throw',
    '--disallow-code-generation-from-strings','--max-old-space-size=48','oracle.mjs'];
  const env=process.platform==='win32' && process.env.SystemRoot ? {SystemRoot:process.env.SystemRoot} : {};
  return new Promise(resolve=>{
    execFile(process.execPath,args,{cwd,env,windowsHide:true,shell:false,timeout:seconds*1000,maxBuffer:196608,killSignal:'SIGKILL'},
      (err,out,stderr)=>resolve({exitCode:err?(Number.isInteger(err.code)?err.code:null):0,signal:err?.signal??null,
        stdout:out,stderr,invocation:{executable:'bundled Node',arguments:args.map(arg=>arg.startsWith('--allow-fs-read=')?'--allow-fs-read=<job-check-directory>':arg),shell:false},
        environment:{node:process.version,platform:process.platform,arch:process.arch,timeoutMs:seconds*1000,inheritedVariables:Object.keys(env)}}));
  });
}

export async function runDeveloperChecks(candidateText, project, capture) {
  const {files,request}=admit(project);
  const started=Date.now();
  const res={status:'blocked',candidateHash:typeof candidateText==='string'?sha(candidateText):null,
    definitionDigest:developerDefinitionDigest(project),fileHashes:{},results:checks.map(c=>({...c,status:'blocked',expected:null,actual:null})),
    invocation:null,environment:null,permissions:null,stdout:'',stderr:'',exitCode:null,signal:null};
  let stage;
  try {
    if (!process.allowedNodeEnvironmentFlags.has('--allow-net')) throw Error('Use the bundled Node 25.2.1 for capability-checked execution.');
    validateLogic(candidateText);
    const site={...files,'app.js':candidateText};
    const parent=await realpath(tmpdir());
    stage=await mkdtemp(path.join(parent,'spiralmesh-project-'));
    const work=path.join(stage,'project');
    await mkdir(work,{mode:0o700});
    await writeFile(path.join(stage,'outside-canary.txt'),'harmless isolated capability test\n',{mode:0o600,flag:'wx'});
    const scope={titlesOnly:request===REQUESTS[1],itemsHash:sha(files['items.js'])};
    const materialized={...site,'oracle.mjs':checker,'scope.json':JSON.stringify(scope)};
    for (const [name,content] of Object.entries(materialized)) {
      const dest=path.join(work,name);
      await writeFile(dest,content,{flag:'wx',mode:0o600,encoding:'utf8'});
      const hash=sha(await readFile(dest));
      if (hash!==sha(content)) throw Error('Materialized bytes differ from the approved artifact.');
      res.fileHashes[name]=hash;
    }
    const ran=await execute(work);
    Object.assign(res,ran);
    if (![0,1].includes(ran.exitCode)) throw Error('Project checks stopped before a complete result.');
    let report;
    try { report=JSON.parse(ran.stdout); } catch { throw Error('The runner produced no complete behavior report.'); }
    if (report.candidateHash!==res.candidateHash || !Array.isArray(report.checks) || report.checks.length!==checks.length) throw Error('Runner output differs from the bound source or requirements.');
    res.results=checks.map((c,i)=>{
      const actual=report.checks[i];
      if (c.id!==actual?.id || !['passed','failed'].includes(actual.status) ||
        !Object.hasOwn(actual,'expected') || !Object.hasOwn(actual,'actual') ||
        (actual.status==='passed') !== (JSON.stringify(actual.expected)===JSON.stringify(actual.actual))) throw Error('Malformed project check.');
      return {...c,status:actual.status,expected:actual.expected,actual:actual.actual,detail:actual.detail};
    });
    const passed=res.results.every(c=>c.status==='passed');
    if (passed!==(res.exitCode===0)) throw Error('The observed results and process exit disagree.');
    for (const key of ['outsideReadDenied','outsideWriteDenied','networkDenied','fakeSecretAbsent']) {
      if (report.protection?.[key]!==true) throw Error('Runner isolation check failed.');
    }
    res.permissions={read:'job check directory only',write:false,network:false,subprocess:false,nativeAddons:false,
      workers:false,wasi:false,childReadback:report.permissions,capabilityProbes:report.protection};
    res.status=passed?'passed':'failed';
    if (typeof capture==='function') capture(site);
  } catch (error) {
    res.status='blocked'; res.reason=error.message;
  } finally {
    if (stage) {
      const resolved=await realpath(stage);
      if (path.dirname(resolved)!==await realpath(tmpdir()) || !path.basename(resolved).startsWith('spiralmesh-project-')) throw Error('Unexpected project cleanup path.');
      await rm(resolved,{recursive:true});
    }
    res.elapsedMs=Date.now()-started;
  }
  return res;
}

// Offline stand-in inspects the source and repairs the observed patterns in the included fixtures.
// Third-party live adapters receive the source and actionable check evidence through the job engine.
export function developerStandInPatch(project) {
  const p=admit(project);
  let source=p.files['app.js'];
  if (source.includes('return text.includes(term) || categoryMatches;')) {
    source=source.replace('return text.includes(term) || categoryMatches;','return text.includes(term) && categoryMatches;');
  } else if (source.includes('return searchable.includes(queryText);')) {
    source=source.replace('return searchable.includes(queryText);',
      'return (!category || item.category === category) && searchable.includes(queryText);');
  }
  if (p.request===REQUESTS[1]) source=source.replace("(item.title + ' ' + item.description)",'item.title');
  return source.replace("{query: '', category: category}","{query: '', category: ''}")
    .replace("{query: query, category: ''}","{query: '', category: ''}");
}
