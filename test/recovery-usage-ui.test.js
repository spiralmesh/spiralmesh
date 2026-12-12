import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

// Codex's review and his successor acceptance test 3. The usage card divided
// every prepared native attempt by the card's launch allowance, so a Stop and Resume before a Claude Code repair started
// showed 3/2 with two starts recorded. The card now counts launches against the allowance and shows an attempt prepared
// and waiting for the owner's Start apart from one that ended before a Start. A reopened draft from before the repair
// change promised a repair that its card and the engine do not allow; it now states its own recorded allowance.
const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js'], commands: [['node', 'test/index.js']],
  changes: [{ request: 'Export the sum of two inputs.', examples: ['Adding two and three returns five.'] }] };
const files = { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': 'module.exports=(a,b)=>a-b;\n',
  'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);" };
// Recorded policies as createJob writes them: the Claude Code card with normal completion (the build and one repair),
// the interruption test, a Claude Code card approved before the repair change, the Codex card, and an early Codex card
// that predates the mode, provider and allowance fields.
const repairCard = { policy: 'rc-native-local-v1', controlledInterruption: false, primaryModel: 'claude-sonnet-5-5',
  primaryProvider: 'anthropic_subscription', primary: 'claude', backup: 'local', reviewer: 'reviewer', maxNativeAttempts: 2,
  maxLocalGenerations: 6, maxRepairRounds: 1, maxMinutes: 30, maxApiUsd: 0 };
const interruptionCard = { ...repairCard, controlledInterruption: true, maxNativeAttempts: 1 };
const migratedCard = { ...repairCard, maxNativeAttempts: 1 };
const codexCard = { ...repairCard, primaryModel: 'gpt-5.6-sol', primaryProvider: 'openai_chatgpt_plan', primary: 'codex', maxNativeAttempts: 1 };
const earlyCard = { policy: 'rc-native-local-v1', primary: 'codex', backup: 'local', reviewer: 'reviewer' };
const oneAttempt = 'One interactive Claude Code attempt with your subscription, then';
// The same allowances on a card made with the sign-in choice (beta.9).
const choiceAttempt = 'One Claude Code attempt that you start, signed in the way you choose at that Start (your Claude plan or another sign-in set up in Claude Code) and billed to that sign-in, then';
const choiceRepairAttempt = 'One Claude Code attempt that you start and, if its result fails the protected checks or the independent review, one Claude Code repair that you start, each signed in the way you choose at that Start';
const repairText = 'one Claude Code repair that you start';
const noChangeText = 'If the attempt ends with the files unchanged, that repair is offered too.';
const codexText = 'One Codex attempt on a ChatGPT plan';
// A Codex card's allowance ends by saying that SPIRALMESH no longer starts Codex (plan 2, Phase 1).
const codexEnd = 'SPIRALMESH no longer starts Codex.';

async function load({ storage } = {}) {
  const context = { document: { getElementById: () => null }, navigator: { platform: 'Win32' }, ...(storage ? { localStorage: storage } : {}) };
  runInNewContext(await readFile(new URL('../ui/developer-ui.js', import.meta.url), 'utf8'), context);
  const ui = context.DeveloperUI, nodes = new Map(), posts = [], toasts = [];
  const h = (tag, attrs, ...children) => {
    const node = { tag, attrs, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false),
      append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; } };
    if (attrs?.id) nodes.set(attrs.id, node);
    return node;
  };
  const conns = [
    { id: 'claude', label: 'Claude Code terminal (MCP)', kind: 'manual', capabilities: ['build'] },
    { id: 'reviewer', label: 'Local source reviewer', kind: 'ollama', model: 'gpt-oss:20b', qualifiedProjectReviewer: true, capabilities: ['review'] },
    { id: 'local', label: 'Ollama on this PC', kind: 'ollama', model: 'gemma4:26b-a4b-it-q4_K_M', qualifiedProjectBuilder: true, capabilities: ['build'] },
  ];
  const w = { h, conns, state: { offlineOnly: false }, options: { requests: ['Search'], offlineLinkRequest: 'Fix links' },
    go() {}, toast(message, error) { toasts.push([message, Boolean(error)]); }, render() { nodes.clear(); ui.project(w); },
    async api(method, route, body) {
      if (route.startsWith('/api/project-examples/')) return { files };
      if (route === '/api/project-check-preview') return { request: body.request, filesDigest: 'hash', command: ['node', 'test/index.js'] };
      if (method === 'POST' && route.startsWith('/api/jobs')) { posts.push({ route, body: JSON.parse(JSON.stringify(body)) }); return { job: { id: 'draft' } }; }
      return {};
    } };
  const text = id => nodes.get(id)?.children.join('');
  // The Recovery usage card for a job view: its allowance paragraph and every line that has an id.
  const card = view => {
    nodes.clear();
    const section = ui.limits(w, view);
    return { limits: section.children[1].children.join(''),
      ...Object.fromEntries(['native-launch-usage', 'native-waiting', 'native-unstarted'].filter(id => nodes.has(id)).map(id => [id, text(id)])) };
  };
  return { ui, w, nodes, posts, toasts, text, card };
}

// A job view as engine.view returns it for a recovery card: the attempts in order, the attempts with a recorded launch,
// and the usage that recoveryTrialUsage computes from them (every attempt on the primary is a native attempt).
function trialView(policy, attempts, launched, { status = 'running', blocked = null, builder = 0, reviewer = 0 } = {}) {
  const local = builder + reviewer;
  return { status, blocked, recoveryTrial: policy, attempts, launchedAttemptIds: launched,
    trialUsage: { nativeAttempts: attempts.filter(a => a.connectionId === policy.primary).length, nativeLaunchIntents: launched.length,
      localGenerationIntents: local, builderGenerationIntents: builder, reviewerGenerationIntents: reviewer,
      observedLocalResponses: local, remainingLocalGenerations: 6 - local } };
}
const native = (policy, id, action, state, extra = {}) => ({ id, connectionId: policy.primary, action, state, ...extra });
const usage = (name, launches, allowance, { waiting = 0, ended = 0, local = '0/6 (0 builder, 0 reviewer)' } = {}) => ({
  'native-launch-usage': name + ' launches: ' + launches + '/' + allowance + '. Local generation attempts: ' + local + '.',
  ...(waiting ? { 'native-waiting': 'Prepared and waiting for your Start: ' + waiting + '.' } : {}),
  ...(ended ? { 'native-unstarted': 'Prepared and ended before a Start: ' + ended + '. Only a recorded Start counts as a launch.' } : {}) });
const lines = shown => { const { limits, ...rest } = shown; return rest; };

test('the usage card counts launches against the repair card allowance and shows the waiting and the ended repair apart', async () => {
  const { card } = await load();
  const p = repairCard, name = 'Claude Code';
  const built = native(p, 'b', 'build', 'executed', { nativeInterruption: { kind: 'completed', complete: true, status: 'captured' } });
  const stopped = native(p, 'f1', 'fix', 'fenced', { fenceReason: 'job stopped' });
  const review = state => ({ id: 'r', connectionId: p.reviewer, action: 'review', state });
  // The build prepared for the owner's Start, then started.
  let shown = card(trialView(p, [native(p, 'b', 'build', 'sent')], []));
  assert.ok(shown.limits.includes(repairText), shown.limits);
  // A turn that saves no change opens the same repair, as the card says.
  assert.ok(shown.limits.includes(noChangeText), shown.limits);
  assert.deepEqual(lines(shown), usage(name, 0, 2, { waiting: 1 }));
  assert.deepEqual(lines(card(trialView(p, [native(p, 'b', 'build', 'sent')], ['b']))), usage(name, 1, 2));
  // The repair prepared for the owner's Start: the waiting-for-your-Start state, 2 attempts and 1 launch.
  assert.deepEqual(lines(card(trialView(p, [built, native(p, 'f1', 'fix', 'sent')], ['b']))), usage(name, 1, 2, { waiting: 1 }));
  // Stop before that Start, also as a restart reconciles it.
  for (const repair of [stopped, { ...stopped, state: 'uncertain', lateReason: 'job stopped' }])
    assert.deepEqual(lines(card(trialView(p, [built, repair], ['b'], { status: 'stopped' }))), usage(name, 1, 2, { ended: 1 }));
  // Resume prepares the repair again: three native attempts and one launch, which the old card already showed as 3/2.
  // Now: one launch, one repair waiting, one ended.
  assert.deepEqual(lines(card(trialView(p, [built, stopped, native(p, 'f2', 'fix', 'sent')], ['b']))),
    usage(name, 1, 2, { waiting: 1, ended: 1 }));
  // The 3/2 case of the Stop test: the new repair started. Exactly two launches against two, and the stopped repair apart.
  shown = card(trialView(p, [built, stopped, native(p, 'f2', 'fix', 'sent')], ['b', 'f2']));
  assert.equal(shown['native-launch-usage'], 'Claude Code launches: 2/2. Local generation attempts: 0/6 (0 builder, 0 reviewer).');
  assert.equal(shown['native-unstarted'], 'Prepared and ended before a Start: 1. Only a recorded Start counts as a launch.');
  assert.equal(Object.hasOwn(shown, 'native-waiting'), false);
  // Completed and reviewed: the review is a local generation, never a native attempt.
  assert.deepEqual(lines(card(trialView(p, [built, stopped, native(p, 'f2', 'fix', 'executed'), review('executed')], ['b', 'f2'], { status: 'complete', reviewer: 1 }))),
    usage(name, 2, 2, { ended: 1, local: '1/6 (0 builder, 1 reviewer)' }));
  // A local review in flight is not a native attempt waiting for a Start.
  assert.deepEqual(lines(card(trialView(p, [built, review('sent')], ['b'], { reviewer: 1 }))), usage(name, 1, 2, { local: '1/6 (0 builder, 1 reviewer)' }));
  // Continue with another AI while the repair waited: the repair ended unstarted, and the backup's repair is local.
  assert.deepEqual(lines(card(trialView(p, [built, { ...stopped, fenceReason: 'continued with Ollama on this PC' },
    { id: 'l', connectionId: p.backup, action: 'fix', state: 'executed' }], ['b'], { builder: 1 }))), usage(name, 1, 2, { ended: 1, local: '1/6 (1 builder, 0 reviewer)' }));
  // Both native attempts launched: no prepared line at all.
  assert.deepEqual(lines(card(trialView(p, [built, native(p, 'f1', 'fix', 'executed')], ['b', 'f1']))), usage(name, 2, 2));
});

test('after a Stop before the first Start, a one-attempt card counts no launch and shows the build prepared again', async () => {
  const { card } = await load();
  for (const [p, name, limits] of [[codexCard, 'Codex', codexText], [interruptionCard, 'Claude Code', oneAttempt],
      [migratedCard, 'Claude Code', oneAttempt], [earlyCard, 'Codex', codexText]]) {
    const label = JSON.stringify(p);
    const first = native(p, 'b1', 'build', 'sent'), withdrawn = native(p, 'b1', 'build', 'fenced', { fenceReason: 'job stopped' });
    const again = native(p, 'b2', 'build', 'sent');
    const shown = card(trialView(p, [first], []));
    assert.ok(shown.limits.startsWith(limits), label);
    assert.equal(shown.limits.endsWith(codexEnd), limits === codexText, label);
    assert.equal(shown.limits.includes(repairText), false, label);
    assert.equal(shown.limits.includes(noChangeText), false, label);
    assert.deepEqual(lines(shown), usage(name, 0, 1, { waiting: 1 }), label);
    // Stopped before the Start: no launch used, nothing waiting.
    assert.deepEqual(lines(card(trialView(p, [withdrawn], [], { status: 'stopped' }))), usage(name, 0, 1, { ended: 1 }), label);
    // Resume prepares the build again, in the same process or after a restart reconciled the stopped one.
    for (const old of [withdrawn, { ...withdrawn, state: 'uncertain', lateReason: 'job stopped' }])
      assert.deepEqual(lines(card(trialView(p, [old, again], []))), usage(name, 0, 1, { waiting: 1, ended: 1 }), label);
    // Its Start is the card's one launch.
    assert.deepEqual(lines(card(trialView(p, [withdrawn, again], ['b2']))), usage(name, 1, 1, { ended: 1 }), label);
    // A job that 6bda0c5 stored paused at the native limit after a Stop before the first Start: no launch was used, and
    // Retry now prepares the build again (test/recovery-trial-budget.test.js), so 0/1 with the build ended is the truth.
    assert.deepEqual(lines(card(trialView(p, [{ ...withdrawn, state: 'uncertain', lateReason: 'job stopped' }], [],
      { status: 'paused', blocked: { reason: 'native_attempt_limit', role: 'builder' } }))), usage(name, 0, 1, { ended: 1 }), label);
    // A launch claimed before the Stop stays spent: one launch, nothing prepared apart.
    assert.deepEqual(lines(card(trialView(p, [withdrawn], ['b1'], { status: 'paused', blocked: { reason: 'native_attempt_limit', role: 'builder' } }))),
      usage(name, 1, 1), label);
  }
});

test('the legacy one-attempt receipts read as one launch of one on the usage card', async () => {
  const { card } = await load();
  for (const [fixture, name, limits, local] of [['legacy-claude-receipt.json', 'Claude Code', oneAttempt, '1/6 (0 builder, 1 reviewer)'],
      ['legacy-codex-interrupt-receipt.json', 'Codex', codexText, '1/6 (1 builder, 0 reviewer)']]) {
    const { receipt } = JSON.parse(await readFile(new URL('fixtures/' + fixture, import.meta.url), 'utf8'));
    const shown = card({ ...receipt, launchedAttemptIds: receipt.events.filter(e => e.type === 'trial.native_launch_intent').map(e => e.data.attemptId) });
    assert.ok(shown.limits.startsWith(limits), fixture);
    assert.equal(shown.limits.endsWith(codexEnd), limits === codexText, fixture);
    assert.deepEqual(lines(shown), usage(name, 1, 1, { local }), fixture);
  }
});

test('a new Claude Code draft states the allowance of the mode being chosen', async () => {
  const { w, nodes, text } = await load();
  w.render();
  await nodes.get('rc-recovery').attrs.onclick();
  w.render();
  assert.ok(text('claude-recovery-limits').includes(repairText));
  assert.ok(text('claude-recovery-limits').includes(noChangeText));
  nodes.get('claude-interruption').attrs.onchange({ target: { checked: true } });
  // beta.9: a new card's sign-in is chosen at each Start and billed to that sign-in; the words of earlier cards stay theirs.
  assert.ok(text('claude-recovery-limits').startsWith(choiceAttempt), text('claude-recovery-limits'));
  assert.equal(text('claude-recovery-limits').includes(repairText), false);
  assert.doesNotMatch(text('claude-recovery-limits'), /subscription|Anthropic meters|paid API/);
});

test('a card made with the sign-in choice states its allowance in the sign-in choice\'s words on the usage card', async () => {
  const { card } = await load();
  for (const [policy, start, repair] of [[{ ...repairCard, primarySignIn: 'chosen_at_each_start' }, choiceRepairAttempt, true],
      [{ ...interruptionCard, primarySignIn: 'chosen_at_each_start' }, choiceAttempt, false]]) {
    const shown = card(trialView(policy, [native(policy, 'b', 'build', 'sent')], []));
    assert.ok(shown.limits.startsWith(start), shown.limits);
    assert.equal(shown.limits.includes(repairText), repair);
    assert.match(shown.limits, /\$0 for the API calls SPIRALMESH sends\. SPIRALMESH limits Claude Code's time, not its own use\.$/);
    assert.deepEqual(lines(shown), usage('Claude Code', 0, policy.maxNativeAttempts, { waiting: 1 }));
  }
  // A card whose rule names something else keeps the words of a card made before the choice.
  assert.ok(card(trialView({ ...repairCard, primarySignIn: 'other' }, [], [])).limits.startsWith('One interactive Claude Code attempt with your subscription'));
});

test('a reopened recovery draft states the native allowance its recorded policy keeps and never sends or saves that policy', async () => {
  const saved = [];
  const storage = { getItem: () => null, setItem: (key, value) => { saved.push([key, value]); } };
  const { ui, w, nodes, posts, toasts, text } = await load({ storage });
  const { receipt: legacy } = JSON.parse(await readFile(new URL('fixtures/legacy-claude-receipt.json', import.meta.url), 'utf8'));
  const reopen = async recoveryTrial => {
    ui.edit(w, { id: 'draft', revision: 1, recoveryTrial, draftSpec: { builder: 'claude', checker: 'reviewer', backups: ['local'],
      project: { files, request: manifest.changes[0].request },
      caps: { maxCalls: 6 + (recoveryTrial.maxNativeAttempts ?? 1), maxMinutes: 30, maxRepairRounds: 1, maxCostUsd: 0 } } });
    await new Promise(resolve => setImmediate(resolve));
    w.render();
    return text('claude-recovery-limits');
  };
  assert.ok((await reopen(repairCard)).includes(repairText));
  // A migrated one-start card: approved before the repair change, recorded with one attempt or with no allowance field,
  // as the legacy fixture and the interruption test. src/jobs.js createJob keeps one native attempt on revision.
  const unrecorded = { ...repairCard };
  delete unrecorded.maxNativeAttempts;
  for (const policy of [migratedCard, unrecorded, legacy.recoveryTrial, interruptionCard]) {
    const hint = await reopen(policy);
    assert.ok(hint.startsWith(oneAttempt), hint);
    assert.equal(hint.includes(repairText), false, hint);
  }
  // On a reopened Codex draft the Claude Code section keeps describing a new Claude Code card in this mode.
  assert.ok((await reopen(codexCard)).includes(repairText));
  // Submitting the reopened draft: the revise request and the saved plan carry the policy name and mode, never the
  // recorded policy, and the dispatches stay six plus the recorded allowance.
  for (const policy of [migratedCard, repairCard]) {
    posts.length = 0;
    saved.length = 0;
    await reopen(policy);
    assert.equal(nodes.get('review-project-plan').attrs.disabled, false);
    await nodes.get('review-project-plan').attrs.onclick();
    assert.equal(posts.length, 1);
    const { route, body } = posts[0];
    assert.equal(route, '/api/jobs/draft/revise-draft');
    assert.deepEqual([body.recoveryTrial, body.controlledInterruption, body.caps.maxCalls, body.expectedRevision],
      ['rc-native-local-v1', false, 6 + policy.maxNativeAttempts, 1]);
    assert.equal(Object.hasOwn(body, 'recordedTrial'), false);
    assert.doesNotMatch(JSON.stringify(body), /recordedTrial|maxNativeAttempts|primaryProvider/);
    assert.equal(saved.length, 1);
    assert.equal(saved[0][0], 'spiralmesh.source-recovery.last-plan.v2');
    assert.doesNotMatch(saved[0][1], /recordedTrial|maxNativeAttempts|primaryProvider/);
    const plan = JSON.parse(saved[0][1]);
    assert.deepEqual([plan.recoveryTrial, plan.primaryClient, plan.caps.maxCalls], ['rc-native-local-v1', 'claude', 6 + policy.maxNativeAttempts]);
  }
  assert.deepEqual(toasts.filter(([, error]) => error), []);
});
