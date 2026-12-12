// Trusted checkout of the functional oracle. Only this harness generates expected results.
// Executed as an ES module in a fresh permission-restricted process with empty provider environment.
import { readFile, open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createConnection } from 'node:net';

const digest=s=>createHash('sha256').update(s).digest('hex');
const json=JSON.stringify;
const [logic,dataText,scopeText]=await Promise.all(['app.js','items.js','scope.json'].map(f=>readFile(f,'utf8')));
const scope=JSON.parse(scopeText);
const itemMatch=/^const CATALOG_ITEMS = (\[[\s\S]*\]);\s*$/u.exec(dataText);
const rows=JSON.parse(itemMatch[1]);
const originalIds=rows.map(x=>x.id);
const seen=new Set();
const terms=[];
for (const row of rows) {
  for (const word of [row.title,row.description,...row.title.split(/\s+/),...row.description.split(/\s+/)]) {
    if (word && !seen.has(word) && terms.length<20) {
      terms.push(word); seen.add(word);
    }
  }
}
terms.push('', '  ', 'XxAbsentForSpiralMesh');
if (terms.length) terms.push(' '+terms[0].toUpperCase()+' ');
const categories=[...new Set(rows.map(r=>r.category))];
const semanticRows=[
  {id:'probe-a',title:'Blue form',description:'Night shift',category:'North'},
  {id:'probe-b',title:'Green form',description:'Early shift',category:'South'},
];
const tests=[];
function check(id, expected, actual, detail) {
  const pass=json(expected)===json(actual);
  tests.push({id,status:pass?'passed':'failed',expected,actual,detail});
}
async function denied(effect) {
  try { await effect(); return false; }
  catch (e) { return e?.code==='ERR_ACCESS_DENIED'; }
}
const outside = new URL('../outside-canary.txt',import.meta.url);
const permissions = Object.fromEntries(['net','child','worker','addons','wasi','fs.write'].map(k=>[k,process.permission.has(k)]));
const protection = {
  outsideReadDenied:await denied(()=>readFile(outside)),
  outsideWriteDenied:await denied(async()=>{ const f=await open(outside,'r+'); await f.close(); }),
  networkDenied:await denied(()=>new Promise((resolve,reject)=>{
    const socket=createConnection({host:'127.0.0.1',port:9});
    socket.once('error',reject);
    socket.once('connect',()=>{socket.destroy();resolve();});
  })),
  fakeSecretAbsent:!Object.hasOwn(process.env,'SPIRALMESH_TEST_FAKE_SECRET'),
};
if (Object.values(permissions).some(Boolean) || Object.values(protection).some(v=>v!==true)) {
  process.stderr.write('Runner capability probe failed.'); process.exit(2);
}
// Logic has already passed a closed parser. The appended export exposes the exact two classic-script
// functions to the oracle. No model-written test or project-provided oracle is loaded.
const exposed = logic + '\nexport { matches, resetFilters };\n';
const {matches,resetFilters}=await import('data:text/javascript;base64,'+Buffer.from(exposed).toString('base64'));
for (const [id,categoryOptions] of [['project-search',['']],['project-category',categories]]) {
  let first=null, count=0;
  const cohorts=[
    {set:rows,selectors:categoryOptions,queries:terms},
    {set:semanticRows,selectors:id==='project-search'?['']:['North','South'],queries:[' blue ',' night ','FORM',' ','unmatched']},
  ];
  for (const {set,selectors,queries} of cohorts) for (const category of selectors) for (const query of queries) {
    const q=query.trim().toLowerCase();
    const expected=set.filter(r=>(!category || r.category===category) &&
      (scope.titlesOnly?r.title:r.title+' '+r.description).toLowerCase().includes(q)).map(r=>r.id);
    const actual=set.filter(r=>matches(r,query,category)).map(r=>r.id);
    count++;
    if (!first && json(expected)!==json(actual)) first={query,category,expected,actual};
  }
  check(id,first?first.expected:true,first?first.actual:true,
    first?('Mismatch for search '+json(first.query)+' in '+json(first.category)):count+' search cases executed.');
}
let badReset=null;
for (const query of ['unchanged input',terms[0],'']) for (const category of [...categories,'']) {
  const state=resetFilters(query,category);
  if (state?.query!=='' || state?.category!=='' || rows.filter(r=>matches(r,state.query,state.category)).length!==rows.length) {
    badReset={query:state?.query??null,category:state?.category??null}; break;
  }
}
check('project-reset',null,badReset,'Clear both controls and restore the full set.');
check('project-data',true,digest(dataText)===scope.itemsHash && json(originalIds)===json(rows.map(r=>r.id)),'Compare original data bytes and stable item IDs.');
console.log(json({candidateHash:digest(logic),checks:tests,permissions,protection}));
process.exitCode=tests.every(t=>t.status==='passed')?0:1;
