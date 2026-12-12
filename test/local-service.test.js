import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { localPortFrom, gpuLayersFor } from '../src/local-service.js';

// A PC whose graphics card also serves other local models can run SPIRALMESH against a separate Ollama service of the
// same signed runtime on another loopback port. Only the port changes; the address stays 127.0.0.1 and every identity,
// attestation, consent and scope check applies to that port.
const standard = 11433 + 1;

test('the local service port defaults to the standard service and accepts only a plain loopback port number', () => {
  assert.equal(localPortFrom(undefined), standard);
  assert.equal(localPortFrom(''), standard);
  assert.equal(localPortFrom('11439'), 11439);
  for (const bad of ['abc', '80', '70000', '1.5', '127.0.0.1:11439', ' 11439', '-11439']) assert.throws(() => localPortFrom(bad), /SPIRALMESH_LOCAL_PORT/, bad);
});

test('GPU layer caps are per role and optional', () => {
  const saved = { b: process.env.SPIRALMESH_BUILD_GPU_LAYERS, r: process.env.SPIRALMESH_REVIEW_GPU_LAYERS };
  try {
    delete process.env.SPIRALMESH_BUILD_GPU_LAYERS; delete process.env.SPIRALMESH_REVIEW_GPU_LAYERS;
    assert.deepEqual(gpuLayersFor('build'), {}); assert.deepEqual(gpuLayersFor('review'), {});
    process.env.SPIRALMESH_BUILD_GPU_LAYERS = '6'; process.env.SPIRALMESH_REVIEW_GPU_LAYERS = '8';
    assert.deepEqual(gpuLayersFor('build'), { num_gpu: 6 }); assert.deepEqual(gpuLayersFor('review'), { num_gpu: 8 });
    process.env.SPIRALMESH_BUILD_GPU_LAYERS = 'all';
    assert.deepEqual(gpuLayersFor('build'), {});
  } finally {
    for (const [k, v] of [['SPIRALMESH_BUILD_GPU_LAYERS', saved.b], ['SPIRALMESH_REVIEW_GPU_LAYERS', saved.r]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('with a dedicated port, the adapters accept only connections on that loopback port, and the builder request carries its cap', async () => {
  const script = `
    const { isReviewConnection } = await import('./src/adapters/local-review.js');
    const { gptossReviewer: spec } = await import('./src/worker-profile.js');
    const { LOCAL_BASE_URL, LOCAL_ORIGIN } = await import('./src/local-service.js');
    const q = { format:'spiralmesh.local-review.v1', model:spec.model, digest:spec.digest, weightDigest:spec.weight, architecture:'gpt-oss',
      contextLength:131072, templateSource:'harmony', templateDigest:spec.templateDigest, runtimeId:'7'.repeat(64), transport:'installed-ollama' };
    const at = baseUrl => isReviewConnection({ kind:'ollama', baseUrl, model:spec.model, pin:{ digest:spec.digest }, localQualification:q }, spec);
    console.log(JSON.stringify({ base: LOCAL_BASE_URL, origin: LOCAL_ORIGIN, dedicated: at('http://127.0.0.1:11439'), standard: at('http://127.0.0.1:${standard}'), remote: at('http://192.168.1.5:11439') }));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, SPIRALMESH_LOCAL_PORT: '11439' }, encoding: 'utf8', timeout: 60000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim()), { base: 'http://127.0.0.1:11439', origin: 'http://loopback:11439', dedicated: true, standard: false, remote: false });
  const adapter = await readFile(new URL('../src/adapters/local-project.js', import.meta.url), 'utf8');
  assert.match(adapter, /port:LOCAL_PORT,path:endpoint/);
  assert.match(adapter, /-LocalPort "\+LOCAL_PORT\+"/);
  assert.match(adapter, /gpuLayersFor\('build'\)/);
});

test('the app builds its local worker specs from the service the server reports, and reuses a saved worker only on that port', async () => {
  const context = { navigator: { platform: 'Win32' } };
  runInNewContext(await readFile(new URL('../ui/developer-ui.js', import.meta.url), 'utf8'), context);
  const { reusable, trialWorkersFor, reviewerSpecFor, reviewerSpec } = context.DeveloperUI;
  assert.equal(reviewerSpec.baseUrl, 'http://127.0.0.1:' + standard, 'the default stays the standard service');
  const dedicated = trialWorkersFor('http://127.0.0.1:11439');
  assert.equal(JSON.stringify(dedicated.filter((w) => w.spec.kind === 'ollama').map((w) => w.spec.baseUrl)), JSON.stringify(['http://127.0.0.1:11439', 'http://127.0.0.1:11439']));
  const spec = reviewerSpecFor('http://127.0.0.1:11439');
  const saved = { kind: 'ollama', label: spec.label, capabilities: ['review'], addressClass: 'loopback', model: spec.model, maxOutputTokens: spec.maxOutputTokens, timeoutMs: spec.timeoutMs };
  // The live view says whether the saved address is exactly the app's local endpoint (a review closure check).
  assert.equal(reusable({ ...saved, origin: 'http://loopback:11439', exactLocalEndpoint: true }, spec), true);
  assert.equal(reusable({ ...saved, origin: 'http://loopback:11439', exactLocalEndpoint: false }, spec), false, 'same port, other path or alias');
  assert.equal(reusable({ ...saved, origin: 'http://loopback:' + standard, exactLocalEndpoint: true }, spec), false);
});
