import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const developerUi = readFileSync(new URL('../ui/developer-ui.js', import.meta.url), 'utf8');
const source = readFileSync(new URL('../ui/app.js', import.meta.url), 'utf8');
const connections = ['Stand-in builder', 'Stand-in checker that goes offline', 'Stand-in backup'].map((label, i) => ({
  id: 'worker-' + i, label, simulated: true, local: true, principalId: 'model-' + i,
}));
const state = { jobs: [], connections, notes: [], demo: true };

// Exercise the shipped form controller and its HTTP client, including the browser event handlers.
class Element {
  constructor() { this.kids = []; this.listeners = {}; }
  append(kid) { this.kids.push(kid); }
  replaceChildren(...kids) { this.kids = kids; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  setAttribute() {}
  focus() {}
}

function client(fetch) {
  const elements = new Map();
  const document = {
    addEventListener() {}, querySelectorAll() { return []; },
    querySelector(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement() { return new Element(); }, createTextNode(s) { return s; },
  };
  const ctx = vm.createContext({ fetch, document, Node: Element, crypto: webcrypto, setTimeout() {}, clearTimeout() {} });
  vm.runInContext(developerUi, ctx);
  vm.runInContext(source, ctx);
  return { ctx, evaluate: (code) => vm.runInContext(code, ctx) };
}

const ok = (data) => ({ ok: true, status: 200, json: async () => data });

test('an interrupted JSON body and an uncertain operation retain the original request key', async () => {
  const keys = [];
  const app = client(async (path, opts) => {
    if (opts.method !== 'POST') return ok(state);
    keys.push(opts.headers['idempotency-key']);
    if (keys.length === 1) return { ok: true, status: 200, json: async () => { throw Error('truncated'); } };
    if (keys.length === 2) return { ok: false, status: 409, json: async () => ({ error: 'OUTCOME_UNKNOWN' }) };
    return ok({ job: { id: 'original' } });
  });
  const post = () => app.evaluate("api('POST', '/api/jobs', {goal: 'example'})");
  await assert.rejects(post(), /full response/);
  await assert.rejects(post(), (e) => e.code === 'OUTCOME_UNKNOWN');
  assert.equal((await post()).job.id, 'original');
  assert.equal(new Set(keys).size, 1);
  await post();
  assert.notEqual(keys[2], keys[3]);
});

test('an existing draft round-trips through the editor using its original id and revision', async () => {
  const posted = [];
  const app = client(async (path, opts) => {
    if (opts.method === 'POST') {
      posted.push({ path, body: JSON.parse(opts.body) });
      return ok({ job: { id: 'draft-1' } });
    }
    return ok(state);
  });
  await app.evaluate('refresh(true)');
  const draft = app.evaluate('freshDraft()');
  assert.equal(draft.projectId, 'club-catalog');
  assert.equal(draft.checker, connections[1].id);
  assert.equal(draft.backup, connections[2].id);
  app.ctx.job = {
    id: 'draft-1', revision: 2,
    draftSpec: { ...draft, backups: [draft.backup], checks: [], carryForward: ['kept-note'], saveLessons: true,
      caps: { maxRepairRounds: 2, maxCalls: 8, maxMinutes: 15, maxCostUsd: 0 } },
  };
  // Keep navigation synchronous here. The browser walkthrough exercises the real navigation and DOM.
  app.evaluate('go = (view,id) => { S.view=view; S.jobId=id; }; editDraft(job)');
  app.evaluate("S.draft.catalog.resetLabel='Reset catalog'");
  await app.evaluate('createJob()');
  assert.equal(posted.length, 1);
  const {path,body} = posted[0];
  assert.equal(path, '/api/jobs/draft-1/revise-draft');
  assert.equal(body.expectedRevision, 2);
  assert.equal(body.catalog.resetLabel, 'Reset catalog');
  assert.equal(Object.hasOwn(body, 'goal'), false);
  assert.deepEqual(body.carryForward, ['kept-note']);
  assert.equal(body.saveLessons, true);
  assert.deepEqual(body.backups, [connections[2].id]);
  assert.equal(body.caps.maxCalls, 8);
  assert.equal(body.caps.maxCostUsd, 0);
  assert.equal(app.evaluate('S.jobId'), 'draft-1');
});
