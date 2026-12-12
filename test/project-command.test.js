import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { IMAGE, MANIFEST, acceptance, admit, definition, preview, run, source } from '../src/project-command.js';
import * as legacy from '../src/project-router.js';
import * as router from '../src/project-router-v2.js';
import { LINK_REQUEST } from '../src/offline-links.js';

async function fixture(name) {
  const dir = new URL('../examples/'+name+'/', import.meta.url);
  return Object.fromEntries(await Promise.all((await readdir(dir)).map(async n => [n, await readFile(new URL(n,dir),'utf8')])));
}
const original = await fixture('workshop-recovery');
const [standard, short] = JSON.parse(original[MANIFEST]).changes.map(c => c.request);
const spec = {files:original,request:standard};
const revised = {files:original,request:short};
const baseline = original['first-guide.json'];
const withTimeout = (timeout, rounds) => JSON.stringify({...JSON.parse(baseline),timeout,max_rounds:rounds},null,2)+'\n';
const sha = s => createHash('sha256').update(s).digest('hex');
const socket = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const probe = spawnSync('docker',['--host',socket,'image','inspect','--format','{{.Id}}',IMAGE],{encoding:'utf8',timeout:5000,windowsHide:true});
const dockerTest = {skip:probe.status === 0 && probe.stdout?.trim() === IMAGE ? false :
  'External runner unavailable: local Docker Engine with the exact Linux image is required for command execution.'};

test('project command admission binds editable JSON, all other file bytes, requirements and literal argv', () => {
  assert.equal(source(spec).editableFile,'first-guide.json');
  assert.deepEqual(acceptance(spec).command,['node','check-project.mjs','standard']);
  assert.deepEqual(router.projectRequests(spec),[standard,short]);
  assert.notEqual(definition(spec),definition(revised));
  assert.notEqual(definition(spec),definition({files:{...original,'check-project.mjs':original['check-project.mjs']+'\n'},request:standard}));
  const unsafe = JSON.parse(original[MANIFEST]);
  unsafe.command = ['sh','check-project.mjs'];
  assert.throws(() => admit({files:{...original,[MANIFEST]:JSON.stringify(unsafe)},request:standard}), /Shell commands/);
  unsafe.command=['node','check-project.mjs'];
  unsafe.editableFile='check-project.mjs';
  assert.throws(() => admit({files:{...original,[MANIFEST]:JSON.stringify(unsafe)},request:standard}), /JSON data/);
  assert.throws(() => admit({files:{...original,'../elsewhere.json':'{}'},request:standard}), /filenames/);
  assert.match(preview({...original,'first-guide.json':'{"sample":"<script>"}'}), /&lt;script&gt;/);
});

test('old offline-link definitions still produce the exact same source, checks and fingerprint',async () => {
  const old={files:await fixture('fork-kit-pages'),request:LINK_REQUEST};
  assert.deepEqual(router.developerSource(old),legacy.developerSource(old));
  assert.equal(router.developerDefinitionDigest(old),legacy.developerDefinitionDigest(old));
});

test('project-owned check executes on exact original, changed and revised files in the measured container',dockerTest,async () => {
  const first = await run(baseline,spec);
  assert.equal(first.status,'failed',JSON.stringify(first)); assert.equal(first.exitCode,1);
  assert.match(first.stdout,/expected 90, observed 180/);
  const retained = [];
  const patch=withTimeout(90,4);
  const fixed = await run(patch,spec,s => retained.push(s));
  assert.equal(fixed.status,'passed',JSON.stringify(fixed)); assert.equal(fixed.exitCode,0);
  assert.deepEqual(Object.keys(retained[0]).sort(),Object.keys(original).sort());
  assert.equal(retained[0]['first-guide.json'],patch);
  assert.equal(fixed.fileHashes['first-guide.json'],sha(patch));
  assert.equal(fixed.permissions.measured.projectMountWritable,false);
  assert.equal(fixed.permissions.measured.networkMode,'none');
  assert.deepEqual(fixed.invocation.arguments,['check-project.mjs','standard']);
  assert(fixed.invocation.runtimeFlags.includes('--permission'));
  assert(fixed.permissions.measured.noNewPrivileges);
  const stale = await run(patch,revised,undefined,{requirementRevision:2});
  assert.equal(stale.status,'failed');assert.equal(stale.requirementRevision,2);
  assert.notEqual(fixed.definitionDigest,stale.definitionDigest);
  const fresh = await run(withTimeout(60,3),revised,undefined,{requirementRevision:2});
  assert.equal(fresh.status,'passed');assert.equal(fresh.definitionDigest,stale.definitionDigest);
  assert.deepEqual(fresh.acceptance.command,['node','check-project.mjs','short']);
  assert.equal(fresh.fileHashes['check-project.mjs'],sha(original['check-project.mjs']));
});

test('the disposable check sees only the selected files; private env and writable host paths are unavailable',dockerTest,async () => {
  const script = [
    "import fs from 'node:fs'; import assert from 'node:assert/strict';",
    "assert.deepEqual(fs.readdirSync('.').sort(),['check-project.mjs','first-guide.json','spiralmesh-project.json']);",
    "assert.equal(process.env.SPIRALMESH_TEST_FAKE_SECRET, undefined);",
    "for(const scope of ['net','fs.write','child','worker','addons','wasi']) assert.equal(process.permission.has(scope),false);",
    "assert.throws(()=>fs.writeFileSync('first-guide.json','{}'),{code:'ERR_ACCESS_DENIED'});",
    "assert.throws(()=>fs.readFileSync('/run/secrets/example'),{code:'ERR_ACCESS_DENIED'});",
    "assert.equal(process.getuid(),65534); console.log('Isolation controls passed.');"
  ].join('\n');
  const canary = 'FAKE-PRIVATE-INPUT-control-only';
  const old = process.env.SPIRALMESH_TEST_FAKE_SECRET;
  process.env.SPIRALMESH_TEST_FAKE_SECRET=canary;
  try {
    const result = await run(baseline,{files:{...original,'check-project.mjs':script},request:standard});
    assert.equal(result.status,'passed',JSON.stringify(result));
    assert(!JSON.stringify(result).includes(canary));
    assert.deepEqual(result.permissions.measured.capDrop,['ALL']);
  } finally {
    if (old === undefined) delete process.env.SPIRALMESH_TEST_FAKE_SECRET;
    else process.env.SPIRALMESH_TEST_FAKE_SECRET=old;
  }
});

test('printed claims cannot fake the checker process exit code',dockerTest,async () => {
  const files={...original,'check-project.mjs':"console.log('all checks passed'); process.exitCode=1;"};
  const result=await run(baseline,{files,request:standard});
  assert.equal(result.status,'failed'); assert.equal(result.results[0].actual,1);
  const rejected=await run('not JSON',{files,request:standard});
  assert.equal(rejected.status,'blocked'); assert.equal(rejected.exitCode,null);
});
