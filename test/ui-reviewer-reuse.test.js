import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { setup, PERSON } from './job_helpers.js';

// Codex's review: the reviewer setup reused a qualified same-model connection whose per-call time
// limit was 100 ms. Both setup paths now reuse a saved worker only when the endpoint, model, role, output allowance and
// time limit all match the release settings; the live connection view shows the time limit so the UI can compare it.
async function ui() {
  const context = { navigator: { platform: 'Win32' } };
  runInNewContext(await readFile(new URL('../ui/developer-ui.js', import.meta.url), 'utf8'), context);
  return context.DeveloperUI;
}

test('a saved reviewer is reused only with the release endpoint, model, role, allowance and per-call time limit', async () => {
  const { reusable, reviewerSpec, trialWorkers } = await ui();
  assert.equal(JSON.stringify(trialWorkers.find((w) => w.field === 'checker').spec), JSON.stringify(reviewerSpec), 'both setup paths use the same reviewer settings');
  const { engine } = setup();
  const add = (spec) => engine.addConnection(PERSON, spec);
  const fresh = await add({ ...reviewerSpec });
  assert.equal(fresh.timeoutMs, reviewerSpec.timeoutMs, 'the live view shows the per-call time limit');
  assert.equal(fresh.origin, 'http://loopback:11434');
  assert.equal(reusable(fresh, reviewerSpec), true, 'fresh connection with release settings');
  for (const [label, change] of [['100 ms time limit', { timeoutMs: 100 }], ['2,048 output allowance', { maxOutputTokens: 2048 }],
    ['builder role', { capabilities: ['build'] }], ['other model', { model: 'gemma4:26b-a4b-it-q4_K_M' }], ['other label', { label: 'Other reviewer' }]]) {
    const stale = await add({ ...reviewerSpec, ...change });
    assert.equal(reusable(stale, reviewerSpec), false, label);
  }
  assert.equal(reusable({ ...fresh, origin: 'http://loopback:11435' }, reviewerSpec), false, 'other endpoint');
});

test('the receipt connection record keeps its recorded shape without the live time limit', async () => {
  const { reviewerSpec } = await ui();
  const { engine } = setup();
  const conn = await engine.addConnection(PERSON, { ...reviewerSpec });
  const stored = engine.state.connections[conn.id];
  assert.equal(stored.timeoutMs, reviewerSpec.timeoutMs);
  const { publicConnection } = await import('../src/jobs.js');
  assert.equal(publicConnection(stored).timeoutMs, reviewerSpec.timeoutMs);
  const source = await readFile(new URL('../src/jobs.js', import.meta.url), 'utf8');
  const receiptFn = source.slice(source.indexOf('function receiptConnection('), source.indexOf('export function publicConnection('));
  assert.match(receiptFn, /connectionDescription\(c,/);
  assert.doesNotMatch(receiptFn, /timeoutMs/);
  const description = source.slice(source.indexOf('function connectionDescription('), source.indexOf('function connectionDescription(') + 2000);
  assert.doesNotMatch(description.slice(0, description.indexOf('\n  };')), /timeoutMs/);
});

// Codex's closure check: both setup paths reused a saved reviewer whose
// address had an extra path or the "localhost" alias, because the live view shows only the normalized origin; the local
// reviewer then refused it. The live view now says whether the endpoint is exactly the app's local endpoint, and both
// paths reuse only such a connection. Each witness runs one setup path against a fresh engine with no model requests.
const { CLEAN_MODEL, CLEAN_MANIFEST, cleanProfile, cleanProfileDigest, gptossReviewer } = await import('../src/worker-profile.js');
const { BUILD_WEIGHT, REVIEW_MODEL, REVIEW_WEIGHT, REVIEW_MANIFEST } = await import('../src/adapters/local-review.js');
const { LOCAL_BASE_URL } = await import('../src/local-service.js');
const reviewerQualification = { format: 'spiralmesh.local-review.v1', model: REVIEW_MODEL, digest: REVIEW_MANIFEST, weightDigest: REVIEW_WEIGHT,
  architecture: 'gpt-oss', contextLength: 131072, templateSource: 'harmony', templateDigest: gptossReviewer.templateDigest,
  runtimeId: '7'.repeat(64), transport: 'installed-ollama' };
const builderQualification = { ...reviewerQualification, format: 'spiralmesh.local-ollama.v1', model: CLEAN_MODEL, digest: CLEAN_MANIFEST, weightDigest: BUILD_WEIGHT,
  profileId: cleanProfile.id, profileDigest: cleanProfileDigest, architecture: 'gemma4', contextLength: 32768, tools: true };
const findNode = (node, id) => {
  if (!node || typeof node !== 'object') return null;
  if (node.attrs?.id === id) return node;
  for (const child of node.children ?? []) { const found = findNode(child, id); if (found) return found; }
  return null;
};
async function setupWitness(route, saved) {
  const { engine } = setup({ workers: { ollama: {
    listModels: async () => ({ models: [reviewerQualification, builderQualification].map((v) => ({ id: v.model, digest: v.digest })) }),
    async qualify({ connection }) {
      if (connection.baseUrl !== LOCAL_BASE_URL) throw Error('exact loopback endpoint required');
      return connection.model === REVIEW_MODEL ? reviewerQualification : builderQualification;
    },
    call() { assert.fail('no model requests'); } } } });
  const DeveloperUI = await ui();
  const old = await engine.addConnection(PERSON, { ...DeveloperUI.reviewerSpecFor(LOCAL_BASE_URL), ...saved });
  const posted = [], tested = [], notices = [];
  const holder = { state: { localService: { baseUrl: LOCAL_BASE_URL } }, conns: engine.listConnections(), render() {}, refresh() {},
    h(tag, attrs, ...children) { return { tag, attrs, children }; }, toast(message, error = false) { notices.push({ message, error }); },
    async api(method, path, body) {
      if (path === '/api/state') return { connections: engine.listConnections() };
      if (path === '/api/connections') { posted.push(body); return engine.addConnection(PERSON, body); }
      const match = path.match(/^\/api\/connections\/([^/]+)\/test$/);
      assert.ok(match, path);
      tested.push(match[1]);
      return engine.testConnection(PERSON, match[1]);
    } };
  const d = {};
  if (route === 'trial') await DeveloperUI.useTrialWorkers(holder, d, true);
  else await findNode(DeveloperUI.localReviewerPanel(holder), 'connect-local-reviewer').attrs.onclick({ currentTarget: {} });
  const view = engine.listConnections().find((c) => c.id === old.id);
  return { reused: tested.includes(old.id), created: posted.filter((p) => p.model === REVIEW_MODEL).length,
    failed: notices.some((n) => n.error) || Boolean(d.error), exactLocalEndpoint: view.exactLocalEndpoint };
}

for (const route of ['trial', 'reviewer card']) {
  test(route + ' setup reuses a saved reviewer only at exactly the local endpoint', async () => {
    const port = LOCAL_BASE_URL.split(':').at(-1);
    assert.deepEqual(await setupWitness(route, {}), { reused: true, created: 0, failed: false, exactLocalEndpoint: true }, 'exact endpoint and settings');
    assert.deepEqual(await setupWitness(route, { timeoutMs: 100 }), { reused: false, created: 1, failed: false, exactLocalEndpoint: true }, '100 ms limit');
    assert.deepEqual(await setupWitness(route, { baseUrl: LOCAL_BASE_URL + '/custom' }), { reused: false, created: 1, failed: false, exactLocalEndpoint: false }, 'extra path');
    assert.deepEqual(await setupWitness(route, { baseUrl: 'http://localhost:' + port }), { reused: false, created: 1, failed: false, exactLocalEndpoint: false }, 'loopback alias');
  });
}
