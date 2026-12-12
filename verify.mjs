#!/usr/bin/env node
// Verify a fresh extraction, then run the same project as the local browser application.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('.', import.meta.url));
const { values } = parseArgs({ options: {
  out: {type:'string'}, browser: {type:'string'}, 'backend-only': {type:'boolean',default:false},
  release: {type:'boolean',default:false},
} });
if (values.browser && values['backend-only']) {
  throw Error('Choose either --browser PATH or --backend-only.');
}
if (values.release && values['backend-only']) {
  throw Error('A release run (--release) runs every journey: leave out --backend-only.');
}
console.log('Verification mode: offline stand-ins only. Scope: '+
  (values['backend-only']?'backend only (ordinary browser journeys excluded).':'backend and real local browser journeys.')+
  (values.release?' Release run: every test must run, with the pinned Docker image (SPIRALMESH_RELEASE_RUN=1).':''));
const checkedFiles = new Set();
const manifest = await readFile(path.join(root, 'SHA256SUMS'), 'utf8');
for (const line of manifest.trimEnd().split(/\r?\n/)) {
  const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
  assert.ok(match, 'Malformed file manifest');
  const [, expected, filename] = match;
  assert.ok(!path.isAbsolute(filename) && !filename.includes('\\') &&
    !filename.split('/').some(part => !part || part === '.' || part === '..'), 'Invalid manifest path');
  assert.ok(!checkedFiles.has(filename), 'Repeated manifest path ' + filename);
  const hash = createHash('sha256').update(await readFile(path.join(root, filename))).digest('hex');
  assert.equal(hash, expected, 'Hash mismatch in ' + filename);
  checkedFiles.add(filename);
}
for (const essential of ['src/jobs.js','src/server.js','src/catalog-project.js','src/developer-project.js',
  'src/developer-project-child.js','ui/app.js','ui/developer-ui.js','examples/club-catalog/check-project.mjs',
  'examples/developer-seed-library/app.js','examples/developer-tool-library/app.js','bin/verify-journey.mjs',
  'bin/verify-project-journey.mjs','test/browser-project.mjs','verify.mjs',
  'src/terminal-bridge.js','bin/terminal-mcp.mjs','bin/terminal-setup.mjs','docs/CONNECTOR.md',
  'test/connector-roundtrip.mjs','src/connector-protocol.js','src/connector-setup.js','bin/spiralmesh-codex.mjs',
  'bin/spiralmesh-claude.mjs']) {
  assert.ok(checkedFiles.has(essential), 'Missing required manifest entry ' + essential);
}
console.log('Verified SHA-256 for ' + checkedFiles.size + ' package files.');
const { verifyReceipt } = await import('./src/jobs.js');
const { siteZip } = await import('./src/site-zip.js');
const jsonFile = async name => JSON.parse(await readFile(path.join(root,'evidence','demo',name),'utf8'));
const receipt = await jsonFile('receipt.json');
const checkpoint = await jsonFile('checkpoint.json');
const summary = await jsonFile('summary.json');
const verdict = await verifyReceipt(receipt,checkpoint);
assert.ok(verdict.ok && verdict.anchored, 'Bundled receipt did not match its checkpoint');
const accepted = receipt.checkRuns.find(run => run.id === receipt.acceptance?.checkRunId);
assert.equal(accepted?.execution?.exitCode,0);
assert.equal(accepted.candidateHash,receipt.acceptance.candidateHash);
const site = {};
for (const name of ['index.html','catalog.css','catalog.mjs','catalog-page.mjs','catalog-settings.json','catalog-items.json']) {
  site[name] = await readFile(path.join(root,'evidence','demo','website',name),'utf8');
  const sha = createHash('sha256').update(site[name]).digest('hex');
  assert.equal(sha,accepted.execution.fileHashes[name], 'Bundled site differs from executed bytes: ' + name);
}
const savedSite = await readFile(path.join(root,'evidence','demo','website.zip'));
assert.deepEqual(siteZip(site),savedSite,'Website ZIP differs from the checked site');
assert.equal(createHash('sha256').update(savedSite).digest('hex'),summary.websiteZipSha256);
console.log('Bundled receipt, checkpoint and six website files match the accepted project run.');
const { DEVELOPER_FILES, DEVELOPER_REQUESTS, developerDefinitionDigest } = await import('./src/developer-project.js');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
// These are historical execution records bundled unaltered from the verified 0.8.5 build.
const recordedFixtureVersion = '0.8.5';
for (const [index,fixture] of ['developer-seed-library','developer-tool-library'].entries()) {
  const base=path.join(root,'evidence','project-replay',fixture);
  const json=async name => JSON.parse(await readFile(path.join(base,name),'utf8'));
  const summary=await json('summary.json'), checkpoint=await json('checkpoint.json');
  const receiptBytes=await readFile(path.join(base,'receipt.json'));
  const recorded=JSON.parse(receiptBytes), verdict=await verifyReceipt(recorded,checkpoint);
  assert.ok(verdict.ok && verdict.anchored,'Invalid bundled developer receipt: '+fixture);
  assert.deepEqual(summary.checkpoint,checkpoint);
  assert.equal(summary.receiptSha256,hash(receiptBytes));
  assert.equal(summary.application,recordedFixtureVersion);
  assert.equal(summary.fixture,fixture);
  assert.equal(summary.status,'PASS');
  assert.equal(summary.version,recorded.acceptance.version);
  assert.equal(summary.requestedChange,DEVELOPER_REQUESTS[index]);
  assert.equal(recorded.job.goal,summary.requestedChange);
  assert.equal(recorded.job.status,'complete');
  assert.equal(recorded.acceptance.exception,false);
  const run=recorded.checkRuns.find(row=>row.id===recorded.acceptance.checkRunId);
  const patch=recorded.candidates.find(row=>row.hash===recorded.acceptance.candidateHash && row.version===run?.version);
  assert.ok(patch && run?.execution.exitCode===0 && run.status==='passed','Missing accepted project check');
  assert.equal(run.candidateHash,patch.hash);
  assert.equal(run.results.length,4);
  assert.ok(run.results.every(row=>row.status==='passed'));
  assert.deepEqual(await json('app.patch.json'),patch.patch);
  assert.deepEqual(await json('final-checks.json'),run);
  const baseline=await json('baseline-checks.json');
  assert.deepEqual(baseline,recorded.baselineRun);
  assert.equal(baseline.exitCode,1);
  assert.equal(baseline.status,'failed');
  assert.deepEqual(summary.initialFailures,baseline.results.filter(row=>row.status==='failed').map(row=>row.id));
  assert.ok(summary.initialFailures.length);
  assert.deepEqual(summary.finalResults,run.results.map(({id,status})=>({id,status})));
  assert.equal(summary.calls,recorded.costs.calls);
  assert.equal(summary.handoffs,recorded.handoffs.length);
  assert.ok(summary.handoffs===1 && recorded.handoffs[0].states.accepted);
  assert.ok(recorded.attempts.every(a=>a.simulated));
  assert.equal(summary.modelCalls,0);
  assert.equal(summary.additionalCallsAfterRestart,0);
  const files={}, finished={};
  for (const name of DEVELOPER_FILES) {
    const original=await readFile(path.join(base,'original',name),'utf8');
    files[name]=original;
    assert.equal(original,await readFile(path.join(root,'examples',fixture,name),'utf8'));
    assert.equal(original,recorded.job.projectFiles[name]);
    assert.equal(hash(original),baseline.fileHashes[name]);
    finished[name]=await readFile(path.join(base,'finished',name),'utf8');
    assert.equal(hash(finished[name]),run.execution.fileHashes[name]);
    assert.equal(finished[name],name==='app.js'?patch.content:original);
  }
  assert.notEqual(finished['app.js'],files['app.js']);
  assert.equal(hash(finished['app.js']),recorded.acceptance.candidateHash);
  const definition=developerDefinitionDigest({files,request:summary.requestedChange});
  for(const digest of [summary.checksDigest,recorded.job.checksDigest,baseline.definitionDigest,
    run.definitionDigest,run.execution.definitionDigest]) assert.equal(digest,definition,'Stale check definition: '+fixture);
  const zip=await readFile(path.join(base,'finished-project.zip'));
  assert.equal(hash(zip),summary.projectZipSha256);
  assert.deepEqual(zip,siteZip(finished),'ZIP must contain exactly the checked files');
}
console.log('Both bundled developer receipts, check definitions, imported originals, current checks and finished ZIPs match.');
function run(title, args) {
  console.log('\n' + title);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMFILES(?:\(X86\))?|LANG|LC_ALL)$/i.test(name)));
  if (values.release) env.SPIRALMESH_RELEASE_RUN = '1';
  const result = spawnSync(process.execPath, args, { cwd:root, stdio:'inherit', shell:false, env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const canonical = ['acceptance','rules13_jobs'];
const engineering = ['units','round2','jobs','adapters','server','fixes061','fixes062'];
const otherTests = (await readdir(path.join(root,'test'))).filter(n => n.endsWith('.test.js'))
  .map(n => n.slice(0,-'.test.js'.length)).filter(n => !canonical.includes(n) && !engineering.includes(n)).sort();

const {IMAGE} = await import('./src/project-command.js');
const socket = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const pinnedImage = () => {
  const probe = spawnSync('docker',['--host',socket,'image','inspect','--format','{{.Id}}',IMAGE],{timeout:5000,windowsHide:true,encoding:'utf8'});
  return probe.status===0 && probe.stdout.trim()===IMAGE;
};
if (values.release && !pinnedImage()) {
  console.error('BLOCKED: the release run needs the pinned Docker image on this PC; without it the protected checks and the end-to-end tests would be skipped. Exit 2.');
  process.exit(2);
}
// In the release run each group also writes TAP to a temporary file, and a group that skipped a test or left one as todo fails.
const releaseDir = values.release ? await mkdtemp(path.join(tmpdir(),'spiralmesh-release-run-')) : null;
for (const [index, [title, group]] of [['Rule mappings in controlled fixtures',canonical],['Engineering and recovery regressions',engineering],['Catalog, local release and interface regressions',otherTests]].entries()) {
  const tap = releaseDir && path.join(releaseDir, 'group-' + index + '.tap');
  run(title, ['--test','--test-reporter=spec',...(tap?['--test-reporter-destination=stdout','--test-reporter=tap','--test-reporter-destination='+tap]:[]),
    '--test-timeout=30000', ...group.map(name => 'test/' + name + '.test.js')]);
  if (tap) {
    const counts = Object.fromEntries([...(await readFile(tap,'utf8')).matchAll(/^# (tests|skipped|todo) (\d+)\r?$/gm)].map(m => [m[1], Number(m[2])]));
    if (!(counts.tests > 0) || counts.skipped !== 0 || counts.todo !== 0) {
      console.error('FAIL: the release run needs every test of "' + title + '" to run; it counted ' + (counts.skipped ?? 'unknown') + ' skipped and ' +
        (counts.todo ?? 'unknown') + ' todo of ' + (counts.tests ?? 'unknown') + '. Exit 1.');
      process.exit(1);
    }
    console.log('Release run: ' + counts.tests + ' tests of "' + title + '" ran, none skipped.');
  }
}
if (releaseDir) await rm(releaseDir,{recursive:true,force:true});
const outArgs = subdir => values.out ? ['--out',path.resolve(values.out,subdir)] : [];
run('Controlled catalog journey and process restart', ['bin/verify-journey.mjs', ...outArgs('.')]);
run('Controlled project changes and process restart', ['bin/verify-project-journey.mjs', ...outArgs('developer')]);
run('Independent Fork-Kit project, checked export and separate process restart', ['bin/verify-offline-links.mjs','examples/fork-kit-pages',...(values.out ? [path.resolve(values.out,'offline-links')] : [])]);
if (values['backend-only']) {
  console.log('PASS: controlled backend scope. Browser journeys: NOT_RUN by request. Live providers: NOT_RUN.');
  process.exit(0);
}
const browserPaths = process.platform === 'win32' ? [
  process.env.ProgramFiles && path.join(process.env.ProgramFiles,'Google','Chrome','Application','chrome.exe'),
  process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'],'Microsoft','Edge','Application','msedge.exe'),
] : ['/usr/bin/chromium','/usr/bin/google-chrome','/usr/bin/chromium-browser'];
let browser = values.browser && path.resolve(values.browser);
if (browser) {
  try { await access(browser); } catch { browser = null; }
} else {
  for (const candidate of browserPaths.filter(Boolean)) {
    try { await access(candidate); browser = candidate; break; } catch { /* Optional installed browser. */ }
  }
}
if (!browser) {
  console.error('BLOCKED: full verification requires Chrome, Chromium or Edge. Use --browser PATH, or --backend-only for limited coverage. Exit 2.');
  process.exit(2);
}
const browserArgs = subdir => [browser,...(values.out?[path.resolve(values.out,subdir)]:[])];
run('Installed-browser Beta 1 project screen: open, ask, plan, change, approve, restart', ['test/browser-brain.mjs', ...browserArgs('beta1-browser')]);
run('Installed-browser Beta 1 work: one approval, Open Claude Code, Claude Code to Codex, finish, restart', ['test/browser-brain-work.mjs', ...browserArgs('beta1-work-browser')]);
run('Installed-browser Beta 1 change: an AI ask answered in one line, stop and start again, Stop everything', ['test/browser-brain-change.mjs', ...browserArgs('beta1-change-browser')]);
run('Installed-browser Beta 1 backup: backups on the plan, one takeover line, an independent check held visibly, names beside products', ['test/browser-brain-backup.mjs', ...browserArgs('beta1-backup-browser')]);
run('Installed-browser Beta 1 Codex in your own Codex app: the SPIRALMESH Codex folder, the line to type, a Codex chat opens and saves, no Codex started', ['test/browser-brain-codex-app.mjs', ...browserArgs('beta1-codex-app-browser')]);
run('Installed-browser project journey, both fixtures', ['test/browser-project.mjs', ...browserArgs('developer-browser')]);
run('Installed-browser Fork-Kit folder and downloaded Constitution link', ['test/browser-offline-links.mjs', ...browserArgs('offline-links-browser')]);
run('Installed-browser catalog journey', ['test/browser-catalog.mjs', ...browserArgs('catalog-browser')]);
if (pinnedImage()) {
  run('Installed-browser workshop and isolated baseline check', ['test/browser-workshop-recovery.mjs', ...browserArgs('workshop-browser')]);
  const output = values.out ? path.resolve(values.out,'source-browser') : await mkdtemp(path.join(tmpdir(),'spiralmesh-ui-evidence-'));
  const kit = path.resolve(root,'../replay');
  const kitAvailable = await access(path.join(kit,'identity.json')).then(()=>true,()=>false);
  try {
    run('Installed-browser rc project and protected tests', ['test/browser-source-recovery.mjs',browser,output,...(kitAvailable?[kit]:[])]);
  } finally { if (!values.out) await rm(output,{recursive:true,force:true}); }
} else if (values.release) {
  console.error('FAIL: the release run needs the pinned Docker image for the workshop and rc project journeys. Exit 1.');
  process.exit(1);
} else {
  console.log('SKIPPED workshop browser baseline: this host lacks the local pinned Docker image.');
}
console.log('PASS: controlled backend and installed-browser journeys' + (values.release ? ', a release run with no test skipped' : '') +
  '. Live-provider interoperability: NOT_RUN.');
