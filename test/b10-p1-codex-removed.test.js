// beta.10 phase 1, item 4: SPIRALMESH no longer installs, signs in or starts Codex. The managed Codex launch
// (src/native-codex.js), the pinned Codex 0.145.0 client (src/setup-native-client.js), the Codex protocol and scope probes
// (bin/check-codex-protocol.mjs, bin/check-native-scope.mjs, bin/check-native-recovery-scope.mjs) and the jose token modules
// of the removed ChatGPT plan sign-in (src/vendor/jose) are out of the package. The setup check reports no Codex item and asks
// for no Codex process, and the recovery service's own default refuses to start Codex. Every child process is refused here
// and the local model check is a stand-in, so nothing is run and no local or remote service is asked anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const requested = [];
for (const name of ['exec', 'execFile', 'execFileSync', 'execSync', 'spawn', 'spawnSync', 'fork'])
  cp[name] = file => { requested.push(name + ' ' + path.basename(String(file))); throw Error('This test starts no process.'); };
syncBuiltinESMExports();

// The local model check of src/source-recovery-setup.js is a stand-in that records the model it was asked about and finds
// none; the rest of src/adapters/local-project.js is the real module.
const src = new URL('../src/', import.meta.url).href;
const localProject = new URL('adapters/local-project.js', src).href;
globalThis.__b10p1Qualified = [];
const standIn = 'data:text/javascript,' + encodeURIComponent('export * from ' + JSON.stringify(localProject) + ';\n' +
  'export const qualifyOllama=async({connection})=>{globalThis.__b10p1Qualified.push(connection.model);throw Error("stand-in");};');
registerHooks({ resolve(specifier, context, next) {
  const found = next(specifier, context);
  return context.parentURL?.startsWith(src) && found.url === localProject ? { url: standIn, shortCircuit: true } : found;
} });
const setup = await import(new URL('source-recovery-setup.js', src).href);
const { recoveryService, rcExample } = await import(new URL('source-recovery-service.js', src).href);
const { LOCAL_MODEL_DIGEST } = await import(localProject);
const { CLEAN_MODEL } = await import(new URL('worker-profile.js', src).href);
const { REVIEW_MODEL } = await import(new URL('adapters/local-review.js', src).href);

test('the setup check reports no Codex item and asks for no Codex process', async () => {
  const readiness = await setup.recoveryReadiness(true);
  assert.deepEqual(Object.keys(readiness).sort(), ['docker', 'hardware', 'local', 'modelSetup', 'review', 'selection']);
  assert.doesNotMatch(JSON.stringify(readiness), /codex|chatgpt/i);
  // Its only process is the Docker check, which is refused here, and both local workers are asked about through the stand-in.
  assert.deepEqual(requested, ['execFile docker']);
  assert.equal(readiness.docker.available, false);
  assert.deepEqual(globalThis.__b10p1Qualified.sort(), [CLEAN_MODEL, REVIEW_MODEL].sort());
  for (const name of ['supportedVersion', 'nativeHome', 'nativeExecutable', 'prepareManagedHome', 'nativeEnvironment', 'safeNativeHome', 'nativeReadiness'])
    assert.equal(Object.hasOwn(setup, name), false, name);
});

test('the recovery service refuses to start Codex by default, before any launch claim or process', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-b10p1-codex-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const example = rcExample();
  const project = { ...example, request: JSON.parse(example.files['spiralmesh-project.json']).changes[0].request };
  // A job whose first AI is not Claude Code, past every check of the Start, with a machine check that still reports Codex: with
  // no recovery card, and with each card an earlier release made with Codex first, which once recorded a launch claim before
  // this refusal (beta.10 phase 1 review): with and without its execution mode, and from before cards named their first AI.
  const cards = [undefined,
    { policy: 'rc-native-local-v1', controlledInterruption: false, primary: 'c', primaryProvider: 'openai_chatgpt_plan', primaryModel: 'gpt-5.6-sol' },
    { policy: 'rc-native-local-v1', primary: 'c', primaryProvider: 'openai_chatgpt_plan', primaryModel: 'gpt-5.6-sol' },
    { policy: 'rc-native-local-v1', primary: 'c' }];
  for (const recoveryTrial of cards) {
    const claims = [], prepared = [];
    const job = { project, revision: 1, inflight: 'a', autoContinue: true, allowedConnections: ['l'], events: [], ...(recoveryTrial ? { recoveryTrial } : {}) };
    const engine = { state: { jobs: { j: job },
      connections: { l: { kind: 'ollama', capabilities: ['build'], baseUrl: 'http://127.0.0.1:' + (11433 + 1), model: 'article11:3.0',
        costBound: 'qualified_local', pin: { digest: LOCAL_MODEL_DIGEST }, localQualification: { format: 'spiralmesh.local-ollama.v1',
          model: 'article11:3.0', digest: LOCAL_MODEL_DIGEST, transport: 'docker-network-none', runtimeId: 'a'.repeat(64), tools: true } } } },
      terminalTask: () => ({ deadline: Date.now() + 10000 }), clock: Date.now,
      claimNativeTrialStart: async (id, attemptId) => { claims.push(attemptId); job.events.push({ type: 'trial.native_launch_intent', data: { attemptId } }); } };
    const attemptFiles = { prepare({ files }) {
      const directory = fs.mkdtempSync(path.join(root, 'attempt-'));
      for (const [name, text] of Object.entries(files)) {
        const file = path.join(directory, ...name.split('/'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
      prepared.push(directory);
      return { directory, sealLaunch() {} };
    } };
    const service = recoveryService({ engine, attemptFiles, connectors: { leaseHeld: () => false },
      readiness: async () => ({ codex: { available: true, signedIn: true }, docker: { available: true }, local: { available: true }, review: { available: true } }) });
    const label = JSON.stringify(recoveryTrial ?? null);
    try {
      const before = requested.length;
      await assert.rejects(service.start('owner', 'j', { controlledInterruption: recoveryTrial ? recoveryTrial.controlledInterruption ?? true : false,
        expectedRevision: 1, attemptId: 'a' }), { code: 'CODEX_LAUNCH_REMOVED', message: 'SPIRALMESH no longer starts Codex. Start a new job and choose another route.' },
        label);
      assert.deepEqual([prepared.length, claims, job.events, requested.slice(before), service.active('j', 'a')], [1, [], [], [], false], label);
    } finally {
      await service.close();
    }
  }
});

test('the package holds no Codex launch, Codex client, Codex probe or ChatGPT plan sign-in, and no module imports one', () => {
  const root = new URL('../', import.meta.url);
  const removed = ['src/native-codex.js', 'src/setup-native-client.js', 'src/adapters/chatgpt-plan.js', 'bin/native-signin.mjs',
    'bin/check-codex-protocol.mjs', 'bin/check-native-scope.mjs', 'bin/check-native-recovery-scope.mjs', 'src/vendor/jose'];
  for (const name of removed) assert.equal(fs.existsSync(new URL(name, root)), false, name);
  const modules = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'vendor' && entry.name !== 'node_modules') walk(full); }
      else if (/\.(?:js|mjs)$/.test(entry.name)) modules.push(full);
    }
  };
  for (const dir of ['src', 'bin', 'ui', 'test']) walk(path.join(fileURLToPath(root), dir));
  assert.ok(modules.length > 100, String(modules.length));
  const names = removed.map(name => path.basename(name));
  for (const file of modules) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [, specifier] of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/g))
      assert.ok(!names.includes(path.basename(specifier)) && !specifier.includes('vendor/jose'), path.basename(file) + ' imports ' + specifier);
  }
  assert.doesNotMatch(fs.readFileSync(new URL('docs/THIRD-PARTY-NOTICES.md', root), 'utf8'), /jose/);
});
