import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {DEVELOPER_FILES,DEVELOPER_REQUESTS,normalizeDeveloperProject,developerRequirements,developerSource,
  developerDefinitionDigest,runDeveloperChecks,developerStandInPatch,developerPreviewDocument} from '../src/developer-project.js';

async function fixture(name,request=DEVELOPER_REQUESTS[0]) {
  const entries=await Promise.all(DEVELOPER_FILES.map(async n=>[n,await readFile(new URL('../examples/developer-'+name+'/'+n,import.meta.url),'utf8')]));
  return normalizeDeveloperProject({files:Object.fromEntries(entries),request});
}
const hash=s=>createHash('sha256').update(s).digest('hex');

for (const [name,failures] of [['seed-library',3],['tool-library',2]]) {
  test(name+' original fails then source patch passes on actual files',async()=>{
    const p=await fixture(name);
    const original=structuredClone(p);
    const before=await runDeveloperChecks(p.files['app.js'],p);
    assert.equal(before.status,'failed',before.reason);
    assert.equal(before.results.filter(x=>x.status==='failed').length,failures);
    for (const request of DEVELOPER_REQUESTS) {
      const selected={...p,request};
      const fixed=developerStandInPatch(selected);
      assert.notEqual(fixed,p.files['app.js']);
      let captured;
      const after=await runDeveloperChecks(fixed,selected,files=>{captured=files;});
      assert.equal(after.status,'passed',after.reason);
      assert.equal(after.exitCode,0);
      assert.equal(after.definitionDigest,developerDefinitionDigest(selected));
      assert.equal(after.candidateHash,hash(fixed));
      assert.deepEqual(after.results.map(c=>c.id),developerRequirements(selected).checks.map(c=>c.id));
      assert.deepEqual(captured,{...p.files,'app.js':fixed});
      for (const n of DEVELOPER_FILES) assert.equal(after.fileHashes[n],hash(captured[n]));
      assert.equal(developerSource(selected).files['items.js'],after.fileHashes['items.js']);
    }
    assert.deepEqual(p,original);
  });
}

test('capability evidence is measured inside the exact runner with a harmless external canary',async()=>{
  const p=await fixture('seed-library');
  const key='SPIRALMESH_TEST_FAKE_SECRET';
  const previous=process.env[key];
  process.env[key]='synthetic-test-value';
  try {
    const r=await runDeveloperChecks(developerStandInPatch(p),p);
    assert.equal(r.status,'passed',r.reason);
    assert.deepEqual(r.permissions.capabilityProbes,{outsideReadDenied:true,outsideWriteDenied:true,networkDenied:true,fakeSecretAbsent:true});
    assert(Object.values(r.permissions.childReadback).every(v=>v===false));
    assert(!r.environment.inheritedVariables.includes(key));
    assert(!r.stdout.includes(process.env[key]));
  } finally { if (previous===undefined) delete process.env[key]; else process.env[key]=previous; }
});

test('only declared project files, accepted request, supported data and trusted event wiring are admitted',async()=>{
  const p=await fixture('seed-library');
  for (const name of ['check.js','../other.txt','.env']) {
    assert.throws(()=>normalizeDeveloperProject({files:{...p.files,[name]:'ordinary placeholder'}}));
  }
  assert.throws(()=>normalizeDeveloperProject({...p,request:'Replace all titles.'}));
  for (const [n,s] of [
    ['index.html',p.files['index.html'].replace('<label for="query">','<label>')],
    ['index.html',p.files['index.html'].replace('<select id="category">','<select id="category" disabled>')],
    ['style.css','@import "https://example.invalid/style.css";'],
    ['ui.js','// A different client needs a different reviewed UI contract.'],
    ['items.js',p.files['items.js'].replace('seed-17','seed-23')],
    ['app.js',p.files['app.js'].replace('return text.includes(term) || categoryMatches;','return Date.now();')],
  ]) assert.throws(()=>normalizeDeveloperProject({files:{...p.files,[n]:s}}));
});

test('changing a request or an original byte invalidates previous check definition identity',async()=>{
  const p=await fixture('seed-library');
  const other={...p,request:DEVELOPER_REQUESTS[1]};
  assert.notEqual(developerDefinitionDigest(p),developerDefinitionDigest(other));
  const changed={...p,files:{...p.files,'index.html':p.files['index.html'].replace('Seeds for this season','Garden exchange')}};
  assert.notEqual(developerSource(p).baselineDigest,developerSource(changed).baselineDigest);
  assert.notEqual(developerDefinitionDigest(p),developerDefinitionDigest(changed));
  const wrong=await runDeveloperChecks(developerStandInPatch(p),other);
  assert.equal(wrong.status,'failed',wrong.reason);
});

test('a source change that cannot run does not pass or produce a snapshot',async()=>{
  const p=await fixture('tool-library');
  let capture=false;
  const r=await runDeveloperChecks('function alternative() { return true; }',p,()=>{capture=true;});
  assert.equal(r.status,'blocked');
  assert.equal(r.exitCode,null);
  assert(r.results.every(x=>x.status==='blocked'));
  assert.equal(capture,false);
});

test('preview uses exact source bytes in a self-contained hash-restricted document',async()=>{
  const p=await fixture('seed-library');
  const files={...p.files,'app.js':developerStandInPatch(p)};
  const html=developerPreviewDocument(files);
  for (const name of ['items.js','app.js','ui.js','style.css']) {
    assert(html.includes(files[name]),name);
    const encoded=createHash('sha256').update(files[name]).digest('base64');
    assert(html.includes("'sha256-"+encoded+"'"));
  }
  assert(html.includes("connect-src 'none'"));
  assert(!html.includes('<script defer src='));
  assert(!html.includes('<link rel='));
  const early=files['index.html'].replace(/<script defer src="[^"]+"><\/script>/g,'')
    .replace('<main>',['items.js','app.js','ui.js'].map(n=>'<script defer src="'+n+'"></script>').join('')+'<main>');
  const composed=developerPreviewDocument({...files,'index.html':early});
  assert(composed.indexOf(files['ui.js'])>composed.indexOf('</main>'));
  assert.throws(()=>normalizeDeveloperProject({files:{...files,'app.js':'\uFEFF'+files['app.js']}}),/byte-order mark/);
  assert.throws(()=>developerPreviewDocument({...files,'index.html':files['index.html'].replace('href="style.css"','href="https://example.invalid/style.css"')}));
});
