// beta.10 phase 1, item 4: SPIRALMESH no longer starts Codex, so the server makes no job card whose first AI is Codex on a
// ChatGPT plan. A hand-made request that would make one, or revise a draft into one, is refused with CODEX_ROUTE_REMOVED and
// a plain message before any draft is made or changed, and so is a revision of a card that an earlier release made with
// Codex first. Every other card goes on to the job rules as before. The app runs offline with stand-in workers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/server.js';
import { MemoryVault } from '../src/vault.js';

const NEW_CARD = { error: 'CODEX_ROUTE_REMOVED', detail: 'SPIRALMESH no longer starts Codex, so it makes no job card whose first AI is Codex on a ' +
  'ChatGPT plan. Choose another first AI.' };
const EARLIER_CARD = { error: 'CODEX_ROUTE_REMOVED', detail: 'SPIRALMESH no longer starts Codex. This job\'s card names Codex on a ChatGPT plan as its ' +
  'first AI, so it cannot start. Start a new job and choose another route.' };

async function service(t) {
  const app = await createApp({ projectWorkspace: true, demo: true, offlineOnly: true, vault: new MemoryVault(), log: () => {} });
  t.after(() => app.close());
  const { url, launchUrl } = await app.listen(0);
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const post = async (route, body) => {
    const response = await fetch(new URL(route, url), { method: 'POST', body: JSON.stringify(body),
      headers: { cookie, 'idempotency-key': randomUUID(), 'content-type': 'application/json' } });
    return { status: response.status, body: await response.json() };
  };
  const terminal = async label => (await post('/api/connections', { kind: 'manual', label, capabilities: ['build'] })).body.id;
  return { app, post, codex: await terminal('Codex terminal (MCP)'), claude: await terminal('Claude Code terminal (MCP)') };
}
const card = (builder, recoveryTrial) => ({ projectId: 'static-project-repair', project: { files: { 'index.js': '' }, request: 'Export the sum.' },
  builder, checker: 'stand-in', backups: [], autoContinue: true, caps: { maxCalls: 7, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 0 },
  ...(recoveryTrial === undefined ? {} : { recoveryTrial }) });

test('a request for a new card whose first AI is Codex on a ChatGPT plan is refused before any draft is made', async t => {
  const s = await service(t);
  const jobs = () => JSON.stringify(s.app.engine.state.jobs);
  const before = jobs();
  for (const body of [card(s.codex, 'rc-native-local-v1'), { ...card(s.codex, 'rc-native-local-v1'), controlledInterruption: false }]) {
    const refused = await s.post('/api/jobs', body);
    assert.deepEqual([refused.status, refused.body], [409, NEW_CARD]);
  }
  assert.equal(jobs(), before);
  // Claude Code first, the cloud card and the plain terminal route go on to the job rules, which refuse these sketches for
  // their own reasons.
  for (const body of [card(s.claude, 'rc-native-local-v1'), card(s.codex, 'rc-native-cloud-v1'), card(s.codex)]) {
    const answer = await s.post('/api/jobs', body);
    assert.notEqual(answer.body.error, 'CODEX_ROUTE_REMOVED', JSON.stringify(answer.body));
  }
});

test('a draft from an earlier release with Codex first, or a draft revised into one, is not revised', async t => {
  const s = await service(t);
  const earlier = { id: 'earlier', status: 'draft', revision: 2, grants: [], recoveryTrial: { policy: 'rc-native-local-v1',
    primaryProvider: 'openai_chatgpt_plan', primaryModel: 'gpt-5.6-sol', primary: s.codex, controlledInterruption: false } };
  const plain = { id: 'plain', status: 'draft', revision: 2, grants: [] };
  // A draft from the earliest releases names no first AI's provider: Codex was the only first AI then (beta.10 phase 1 review).
  const earliest = { id: 'earliest', status: 'draft', revision: 2, grants: [], recoveryTrial: { policy: 'rc-native-local-v1', primary: s.codex } };
  // A Claude Code draft revised with a body that names no card policy but the Codex terminal as its builder: the request is
  // read with the draft's own policy (src/jobs.js codexRecoveryRequest), so it would make a Codex card.
  const claudeDraft = { id: 'claude', status: 'draft', revision: 2, grants: [], recoveryTrial: { policy: 'rc-native-local-v1',
    primaryProvider: 'anthropic_subscription', primaryModel: 'claude-sonnet-5-5', primary: s.claude, controlledInterruption: false } };
  Object.assign(s.app.engine.state.jobs, { earlier: structuredClone(earlier), plain: structuredClone(plain), earliest: structuredClone(earliest),
    claude: structuredClone(claudeDraft) });
  for (const id of ['earlier', 'earliest']) {
    const revised = await s.post('/api/jobs/' + id + '/revise-draft', { ...card(s.claude, 'rc-native-local-v1'), expectedRevision: 2 });
    assert.deepEqual([revised.status, revised.body], [409, EARLIER_CARD], id);
  }
  const into = await s.post('/api/jobs/plain/revise-draft', { ...card(s.codex, 'rc-native-local-v1'), expectedRevision: 2 });
  assert.deepEqual([into.status, into.body], [409, NEW_CARD]);
  const kept = await s.post('/api/jobs/claude/revise-draft', { ...card(s.codex), expectedRevision: 2 });
  assert.deepEqual([kept.status, kept.body], [409, NEW_CARD]);
  assert.deepEqual([s.app.engine.state.jobs.earlier, s.app.engine.state.jobs.plain, s.app.engine.state.jobs.earliest, s.app.engine.state.jobs.claude],
    [earlier, plain, earliest, claudeDraft]);
  // A revision that keeps the draft off Codex goes on to the job rules.
  const other = await s.post('/api/jobs/plain/revise-draft', { ...card(s.claude, 'rc-native-local-v1'), expectedRevision: 2 });
  assert.notEqual(other.body.error, 'CODEX_ROUTE_REMOVED', JSON.stringify(other.body));
});
