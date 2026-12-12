// The cloud route's API workers in isolation: requests built only from approved inputs, model
// admission before any parsing, the local backup's edit protocol and the local reviewer's source-line contract. An
// in-memory transport stands in for the network: no key, account or provider is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { canonical } from '../src/canon.js';
import { openaiCompat, anthropic } from '../src/adapters/models.js';
import { WorkerError } from '../src/adapters/http.js';
import { providerFailure } from '../src/provider-diagnostic.js';
import { APPROVED_INPUTS, CLOUD_INPUTS, WITHHELD_MARK, cloudInputs, cloudRequest, requestDigest, reviewPacket, screenedCloudInputs } from '../src/adapters/cloud-project.js';
import { FAKE_KEY } from './job_helpers.js';

const sha = s => createHash('sha256').update(s).digest('hex');
const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js'], commands: [['node', 'test/index.js']],
  changes: [{ request: 'Export the sum of two inputs.', examples: ['Adding two and three returns five.'] }] };
const files = { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': 'module.exports=(a,b)=>a-b;\n',
  'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);", 'docs/notes.md': 'Unselected notes.\n' };
const project = { files, request: manifest.changes[0].request };
const snapshotOf = text => { const content = canonical({ 'index.js': text }); return { content, hash: sha(content) }; };
const failing = { status: 'failed', results: [{ label: 'node test/index.js', status: 'failed', actual: 1, detail: 'AssertionError: -1 !== 5' }],
  executions: [{ stdout: 'difference printed' }] };
const passing = { status: 'passed', results: [{ label: 'node test/index.js', status: 'passed', actual: 0, detail: 'quiet pass output' }],
  executions: [{ stdout: 'quiet pass output' }] };
const base = { request: project.request, examples: manifest.changes[0].examples, requirementRevision: 1, project };
const replacementInputs = cloudInputs({ ...base, role: 'replacement', snapshot: snapshotOf(files['index.js']), run: failing });
const reviewerInputs = cloudInputs({ ...base, role: 'reviewer', snapshot: snapshotOf('module.exports=(a,b)=>a+b;\n'), run: passing, reviewBinding: 'b'.repeat(64) });

function turn(inputs, extra = {}) {
  const request = cloudRequest(inputs);
  return { request, cloudTurn: { inputs, requestDigest: requestDigest(request), ack: 'a'.repeat(16), contextUse: null, project,
    admit: model => model === (inputs.role === 'replacement' ? 'gpt-6.2-sol' : 'claude-opus-5-5'),
    tierCovered: tier => tier === (inputs.role === 'replacement' ? 'default' : 'standard'), ...extra } };
}
function respond(t, body) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => { sent.push({ url: String(url), body: JSON.parse(opts.body) }); return Response.json(body(sent.length)); });
  return sent;
}
const openai = { model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1', origin: 'https://api.openai.com' };
const claude = { model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', origin: 'https://api.anthropic.com' };
const chat = (content, model = 'gpt-6.2-sol') => ({ model, service_tier: 'default', choices: [{ message: { content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 50, completion_tokens: 10 } });
const message = (text, model = 'claude-opus-5-5') => ({ model, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], stop_reason: 'end_turn',
  usage: { input_tokens: 50, output_tokens: 10, service_tier: 'standard' } });

test('approved inputs carry exactly the listed items; passing commands contribute no output', () => {
  assert.deepEqual(Object.keys(replacementInputs).filter(k => k !== 'format' && k !== 'role'), [...APPROVED_INPUTS.replacement]);
  assert.deepEqual(Object.keys(reviewerInputs).filter(k => k !== 'format' && k !== 'role'), [...APPROVED_INPUTS.reviewer]);
  assert.equal(replacementInputs.format, CLOUD_INPUTS);
  assert.deepEqual(Object.keys(replacementInputs.editableFiles), ['index.js']);
  assert.deepEqual(Object.keys(replacementInputs.protectedTests), ['test/index.js']);
  assert.deepEqual(replacementInputs.protectedChecks, [{ command: 'node test/index.js', status: 'failed', exitCode: 1,
    detail: 'AssertionError: -1 !== 5', output: 'difference printed' }]);
  assert.deepEqual(reviewerInputs.protectedChecks, [{ command: 'node test/index.js', status: 'passed', exitCode: 0 }]);
  for (const inputs of [replacementInputs, reviewerInputs]) {
    const { system, user } = cloudRequest(inputs);
    assert.doesNotMatch(system + user, /Unselected notes|quiet pass output|docs\/notes\.md/);
    assert.deepEqual(cloudRequest(structuredClone(inputs)), { system, user }, 'the request is a pure function of the inputs');
  }
  assert.throws(() => cloudInputs({ ...base, role: 'replacement', snapshot: { content: '{"index.js":"x"}', hash: '0'.repeat(64) }, run: failing }));
  assert.throws(() => cloudInputs({ ...base, role: 'builder', snapshot: snapshotOf('x'), run: failing }));
});

test('the replacement sends exactly its approved request and applies the returned edits to the saved files', async t => {
  const sent = respond(t, () => chat(JSON.stringify({ tool: 'check_edit', edits: [{ path: 'index.js', find: 'a-b', replace: 'a+b' }] })));
  const { request, cloudTurn } = turn(replacementInputs, { contextUse: { priorAttemptId: 'att-1', baselineDigest: 'd', requirementRevision: 1 } });
  const r = await openaiCompat.call({ connection: openai, secret: FAKE_KEY, ...request, maxOutputTokens: 4096, timeoutMs: 1000, cloudTurn });
  assert.deepEqual(sent[0].body.messages, [{ role: 'system', content: request.system }, { role: 'user', content: request.user }]);
  assert.deepEqual([sent[0].body.service_tier, sent[0].body.max_completion_tokens], ['default', 4096]);
  const reply = JSON.parse(r.text);
  assert.deepEqual(reply, { ack: 'a'.repeat(16), candidate: canonical({ 'index.js': 'module.exports=(a,b)=>a+b;\n' }),
    notes: 'Exact edits from the replacement, applied to the saved files.', contextUse: cloudTurn.contextUse });
  assert.equal(r.model, 'gpt-6.2-sol');
});

test('a reply the turn does not admit is returned unread, before any parsing', async t => {
  respond(t, () => chat('this text is never parsed', 'different-model-fixture'));
  const { request, cloudTurn } = turn(replacementInputs);
  const r = await openaiCompat.call({ connection: openai, secret: FAKE_KEY, ...request, maxOutputTokens: 16, timeoutMs: 1000, cloudTurn });
  assert.deepEqual([r.text, r.model], ['this text is never parsed', 'different-model-fixture']);
});

test('a changed request is never sent; declines, bad edits and malformed replies are named', async t => {
  const sent = respond(t, n => chat(n === 1 ? JSON.stringify({ tool: 'decline' }) : n === 2 ? JSON.stringify({ tool: 'check_edit', edits: [{ path: 'docs/notes.md', find: 'U', replace: 'u' }] }) : 'no JSON here'));
  const { request, cloudTurn } = turn(replacementInputs);
  const call = (extra = {}) => openaiCompat.call({ connection: openai, secret: FAKE_KEY, ...request, maxOutputTokens: 16, timeoutMs: 1000, cloudTurn, ...extra });
  await assert.rejects(call({ user: request.user + ' ' }), e => e.kind === 'not_sent');
  assert.equal(sent.length, 0);
  await assert.rejects(call(), e => e.kind === 'refused_by_model' && e.usage.inputTokens === 50);
  await assert.rejects(call(), e => e.kind === 'edit_rejected');
  await assert.rejects(call(), e => e.kind === 'invalid_reply');
});

const finding = (line, extra = {}) => ({ a_entry: { file: 'index.js', line }, b_divergence: { file: 'index.js', line, end_line: line },
  c_destination: { file: 'index.js', line, place: 'at' }, criterion: manifest.changes[0].request, observed: 'Adding numeric strings joins them.',
  required_change: 'Convert both inputs to numbers before adding.', witness: 'additional counterexample', ...extra });

test('the reviewer reply is held to the local reviewer contract: a finding citing a wrong line fails', async t => {
  const replies = [
    { decision: 'pass', findings: [], reviewBinding: reviewerInputs.reviewBinding },
    { decision: 'fail', findings: [finding(1)], reviewBinding: reviewerInputs.reviewBinding },
    { decision: 'fail', findings: [finding(2)], reviewBinding: reviewerInputs.reviewBinding },
    { decision: 'fail', findings: [finding(9)], reviewBinding: reviewerInputs.reviewBinding },
    { decision: 'pass', findings: [], reviewBinding: 'c'.repeat(64) },
  ];
  const sent = respond(t, n => message(JSON.stringify(replies[n - 1])));
  const { request, cloudTurn } = turn(reviewerInputs);
  const call = () => anthropic.call({ connection: claude, secret: FAKE_KEY, ...request, maxOutputTokens: 16000, timeoutMs: 1000, cloudTurn });
  assert.deepEqual(JSON.parse((await call()).text), { ack: 'a'.repeat(16), reviewBinding: reviewerInputs.reviewBinding, verdict: 'pass', findings: [] });
  const failed = JSON.parse((await call()).text);
  assert.equal(failed.verdict, 'fail');
  assert.match(failed.findings[0].evidence, /^path index\.js:1 -> index\.js:1 -> index\.js:1\nindex\.js:1\nmodule\.exports=\(a,b\)=>a\+b;/);
  assert.equal(failed.findings[0].proposed_fix, 'Convert both inputs to numbers before adding.');
  await assert.rejects(call(), e => e.kind === 'review_rejected', 'line 2 is the blank end of the file');
  await assert.rejects(call(), e => e.kind === 'review_rejected', 'line 9 is outside the file');
  await assert.rejects(call(), e => e.kind === 'review_rejected', 'a different binding');
  assert.equal(sent[0].body.system, request.system);
  assert.equal(sent[0].body.messages[0].content, request.user);
  assert.ok(request.user.includes('"currentSource":{"index.js":"1 module.exports=(a,b)=>a+b;\\n2 "}'));
  assert.deepEqual(reviewPacket(reviewerInputs).reviewBundle.execution, { status: 'passed', results: [{ label: 'node test/index.js', status: 'passed', actual: 0 }] });
});

test('failing detail, failing output and findings longer than their bounds are clipped in the outgoing body', () => {
  // Review A, mutants G and H, and problem 3: the automatic finding repeats the failing detail, bounded the same way.
  const long = { status: 'failed', results: [{ label: 'node test/index.js', status: 'failed', actual: 1, detail: 'D'.repeat(5000) + 'TAIL-DETAIL' }],
    executions: [{ stdout: 'O'.repeat(9000) + 'TAIL-OUTPUT' }] };
  const inputs = cloudInputs({ ...base, role: 'replacement', snapshot: snapshotOf(files['index.js']), run: long,
    findings: [{ criterion: 'c'.repeat(900), evidence: 'E'.repeat(5000) + 'TAIL-EVIDENCE', requiredChange: 'r'.repeat(9000) }] });
  const [check] = inputs.protectedChecks;
  assert.deepEqual([check.detail, check.output], ['D'.repeat(1200), 'O'.repeat(2400)]);
  assert.deepEqual([inputs.findings[0].criterion.length, inputs.findings[0].evidence, inputs.findings[0].requiredChange.length], [400, 'E'.repeat(1200), 4000]);
  const { user } = cloudRequest(inputs);
  for (const tail of ['TAIL-DETAIL', 'TAIL-OUTPUT', 'TAIL-EVIDENCE', 'D'.repeat(1201), 'O'.repeat(2401), 'E'.repeat(1201)]) assert.equal(user.includes(tail), false, tail);
});

test('a run of 32 or more characters from a file the card does not send is withheld; shorter runs and approved text stay', () => {
  // Review A, problem 3 (D1): a protected test reads an unselected fixture and its failure prints the fixture's text.
  const marker = 'owner-marker-in-an-unselected-fixture-0042';
  const withFixture = extra => ({ ...project, files: { ...files, 'fixtures/expected.json': JSON.stringify({ owner: marker, blank: ' '.repeat(40) }), ...extra } });
  const run = { status: 'failed', results: [{ label: 'node test/index.js', status: 'failed', actual: 1,
    detail: "expected owner '" + marker + "' got ''" + ' '.repeat(40) }], executions: [{ stdout: 'short ' + marker.slice(0, 31) + ' end' }] };
  const finding = { criterion: 'node test/index.js', evidence: 'Automatic check t1: expected ' + marker, requiredChange: 'Change the result.' };
  const screened = screenedCloudInputs({ ...base, project: withFixture(), role: 'replacement', snapshot: snapshotOf(files['index.js']), run, findings: [finding] });
  const [check] = screened.inputs.protectedChecks;
  assert.equal(check.detail, "expected owner '" + WITHHELD_MARK + "' got ''" + ' '.repeat(40), 'the run is withheld; whitespace is not content');
  assert.equal(check.output, 'short ' + marker.slice(0, 31) + ' end', 'a 31-character fragment remains');
  assert.equal(screened.inputs.findings[0].evidence, 'Automatic check t1: expected ' + WITHHELD_MARK);
  assert.deepEqual(screened.withheld, { files: ['fixtures/expected.json'], chars: 2 * marker.length });
  assert.equal(cloudRequest(screened.inputs).user.includes(marker), false);
  assert.deepEqual(cloudInputs({ ...base, project: withFixture(), role: 'replacement', snapshot: snapshotOf(files['index.js']), run, findings: [finding] }),
    screened.inputs, 'cloudInputs returns the same screened inputs');
  // Text the card sends anyway is not withheld: here the protected test itself holds the same line.
  const shared = withFixture({ 'test/index.js': files['test/index.js'] + '\n// ' + marker + '\n' });
  const kept = screenedCloudInputs({ ...base, project: shared, role: 'replacement', snapshot: snapshotOf(files['index.js']), run });
  assert.equal(kept.inputs.protectedChecks[0].detail, run.results[0].detail);
  assert.deepEqual(kept.withheld, { files: [], chars: 0 });
  // The manifest, the editable files and the protected tests are never treated as unselected files.
  const own = screenedCloudInputs({ ...base, role: 'replacement', snapshot: snapshotOf(files['index.js']), run: { ...run,
    results: [{ ...run.results[0], detail: files['spiralmesh-project.json'] + files['test/index.js'] }] } });
  assert.deepEqual(own.withheld, { files: [], chars: 0 });
});

// Codex's billing review of b313812, problem 2: the card's requests write no prompt cache, whose tariff no reservation
// covers. The replacement turns OpenAI's implicit breakpoint off (prompt_cache_options mode explicit) and names no explicit
// one; the reviewer's request names no cache_control at any depth, the only way an Anthropic request writes a cache. The
// adversarial review of fada47e, minor 6: a direct gpt-6.2-sol request outside the card turns the implicit breakpoint off as
// well. A direct request to a model older than gpt-5.6 (which takes no prompt_cache_options), or a request to another server,
// is unchanged; a card turn names the explicit mode whatever its model.
const hasKey = (value, key) => Boolean(value && typeof value === 'object' && (Object.hasOwn(value, key) || Object.values(value).some(v => hasKey(v, key))));
test('the card\'s requests write no prompt cache: OpenAI\'s implicit breakpoint is off and neither request names a breakpoint', async t => {
  const sent = respond(t, n => n === 2 ? message(JSON.stringify({ decision: 'pass', findings: [], reviewBinding: reviewerInputs.reviewBinding }))
    : chat(JSON.stringify({ tool: 'check_edit', edits: [{ path: 'index.js', find: 'a-b', replace: 'a+b' }] })));
  const rep = turn(replacementInputs), rev = turn(reviewerInputs);
  const older = { ...openai, model: 'gpt-5.4-mini-2026-03-17' }, loopback = { model: 'gpt-6.2-sol', baseUrl: 'http://127.0.0.1:9/v1', origin: 'http://127.0.0.1:9' };
  await openaiCompat.call({ connection: openai, secret: FAKE_KEY, ...rep.request, maxOutputTokens: 4096, timeoutMs: 1000, cloudTurn: rep.cloudTurn });
  await anthropic.call({ connection: claude, secret: FAKE_KEY, ...rev.request, maxOutputTokens: 16000, timeoutMs: 1000, cloudTurn: rev.cloudTurn });
  for (const connection of [openai, older, loopback])
    await openaiCompat.call({ connection, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  const anyModel = turn(replacementInputs, { admit: () => true });
  await openaiCompat.call({ connection: older, secret: FAKE_KEY, ...anyModel.request, maxOutputTokens: 4096, timeoutMs: 1000, cloudTurn: anyModel.cloudTurn });
  assert.deepEqual(sent.map(s => s.url), [openai.baseUrl + '/chat/completions', claude.baseUrl + '/v1/messages', openai.baseUrl + '/chat/completions',
    openai.baseUrl + '/chat/completions', loopback.baseUrl + '/chat/completions', openai.baseUrl + '/chat/completions']);
  assert.deepEqual([sent[0].body.service_tier, sent[0].body.prompt_cache_options, hasKey(sent[0].body, 'prompt_cache_breakpoint')], ['default', { mode: 'explicit' }, false]);
  assert.deepEqual([typeof sent[1].body.system, typeof sent[1].body.messages[0].content, hasKey(sent[1].body, 'cache_control'), hasKey(sent[1].body, 'prompt_cache_options')],
    ['string', 'string', false, false], 'plain strings carry no block, so no breakpoint, and no top-level automatic cache_control');
  assert.deepEqual([sent[2].body.service_tier, sent[2].body.prompt_cache_options, hasKey(sent[2].body, 'prompt_cache_breakpoint')], ['default', { mode: 'explicit' }, false],
    'a direct gpt-6.2-sol request outside the card writes no cache either');
  assert.deepEqual(sent.slice(3, 5).map(s => [s.body.model, s.body.service_tier, hasKey(s.body, 'prompt_cache_options')]),
    [['gpt-5.4-mini-2026-03-17', 'default', false], ['gpt-6.2-sol', undefined, false]], 'an older model, or another server, is sent no cache option');
  assert.deepEqual([sent[5].body.model, sent[5].body.prompt_cache_options], ['gpt-5.4-mini-2026-03-17', { mode: 'explicit' }], 'a card turn names it whatever its model');
});

// Codex's billing review of b313812, problem 1: the price rule's tier is checked with the model admission, before any
// parsing. A reply that names no tier is returned unread, as a reply from another model is, and the engine holds it.
test('a reply naming no billing tier is returned unread, before any parsing, from either provider', async t => {
  respond(t, n => n === 1 ? { ...chat('this text is never parsed'), service_tier: undefined }
    : { ...message('this review is never parsed'), usage: { input_tokens: 50, output_tokens: 10 } });
  const rep = turn(replacementInputs), rev = turn(reviewerInputs);
  const r = await openaiCompat.call({ connection: openai, secret: FAKE_KEY, ...rep.request, maxOutputTokens: 16, timeoutMs: 1000, cloudTurn: rep.cloudTurn });
  assert.deepEqual([r.text, r.model, r.serviceTier, r.usage], ['this text is never parsed', 'gpt-6.2-sol', null, { inputTokens: 50, outputTokens: 10 }]);
  const q = await anthropic.call({ connection: claude, secret: FAKE_KEY, ...rev.request, maxOutputTokens: 16, timeoutMs: 1000, cloudTurn: rev.cloudTurn });
  assert.deepEqual([q.text, q.model, q.serviceTier], ['this review is never parsed', 'claude-opus-5-5', null]);
});

// An admitted, priced reply that cannot be used carries the reply's model, tier and usage problem in its error, so the
// engine settles it under the same price rule as a usable reply; a reported cache write is refused before the content is read.
test('an unusable reply carries its model, tier and usage problem; a reported cache write is refused before its content is read', async t => {
  const edit = JSON.stringify({ tool: 'check_edit', edits: [{ path: 'index.js', find: 'a-b', replace: 'a+b' }] });
  const bodies = [
    { ...chat('no JSON here'), usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 61 } },
    chat(JSON.stringify({ tool: 'decline' })),
    { ...chat(edit), usage: { prompt_tokens: 50, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 32 } } },
    { ...chat(edit), usage: { prompt_tokens: 50, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } } },
    message('not a valid review'),
    { ...message('never parsed'), usage: { input_tokens: 50, output_tokens: 10, service_tier: 'standard', cache_read_input_tokens: 7 } },
  ];
  respond(t, n => bodies[n - 1]);
  const rep = turn(replacementInputs), rev = turn(reviewerInputs);
  const replace = () => openaiCompat.call({ connection: openai, secret: FAKE_KEY, ...rep.request, maxOutputTokens: 16, timeoutMs: 1000, cloudTurn: rep.cloudTurn });
  const sol = extra => ({ model: 'gpt-6.2-sol', serviceTier: 'default', ...extra });
  // Since Codex's review of 73e7548 the reply also carries what its usage block reports (src/usage-reconciliation.js).
  const report = extra => ({ problem: null, inputTokens: 50, outputTokens: 10, reportedInput: 50, reportedOutput: 10, ...extra });
  await assert.rejects(replace(), e => e.kind === 'invalid_reply' && e.usage === null &&
    isDeepStrictEqual(e.reply, sol({ usageProblem: 'total_mismatch', usageReport: report({ problem: 'total_mismatch', totalTokens: 61 }) })));
  await assert.rejects(replace(), e => e.kind === 'refused_by_model' && isDeepStrictEqual(e.usage, { inputTokens: 50, outputTokens: 10 }) &&
    isDeepStrictEqual(e.reply, sol({ usageReport: report() })));
  // A reply refused for its tier or category carries its usage report too, whose counts the engine keeps with its held charge.
  await assert.rejects(replace(), e => e.kind === 'unpriced_billing_tier' && e.usage === null &&
    isDeepStrictEqual(e.reply, sol({ usageProblem: 'unpriced_category', usageReport: report() })));
  const zero = await replace();
  assert.equal(JSON.parse(zero.text).candidate, canonical({ 'index.js': 'module.exports=(a,b)=>a+b;\n' }), 'a cache write of zero tokens is no charge');
  const review = () => anthropic.call({ connection: claude, secret: FAKE_KEY, ...rev.request, maxOutputTokens: 16, timeoutMs: 1000, cloudTurn: rev.cloudTurn });
  await assert.rejects(review(), e => e.kind === 'review_rejected' && isDeepStrictEqual(e.reply, { model: 'claude-opus-5-5', serviceTier: 'standard' }));
  // The Anthropic adapter's own hold for an unrequested cache category carries the reply's model and tier too.
  await assert.rejects(review(), e => e.kind === 'unpriced_billing_tier' && e.usage === null && isDeepStrictEqual(e.reply, { model: 'claude-opus-5-5', serviceTier: 'standard',
    usageReport: { problem: null, inputTokens: 50, outputTokens: 10, reportedInput: 50, reportedOutput: 10 } }));
});

test('the error boundary carries exactly the read reply\'s model, tier and usage problem, and nothing else', () => {
  const read = { model: 'gpt-6.2-sol', serviceTier: 'default', usageProblem: 'total_mismatch', text: 'never crosses', usage: { inputTokens: 1 } };
  const error = new WorkerError('invalid_reply', 'x', { usage: { inputTokens: 50, outputTokens: 10 }, reply: read });
  for (const reply of [error.reply, providerFailure(error).reply])
    assert.deepEqual(reply, { model: 'gpt-6.2-sol', serviceTier: 'default', usageProblem: 'total_mismatch' });
  // A model or tier that is not a string is none, and a usage problem that is not a local code does not cross.
  assert.deepEqual(providerFailure({ kind: 'invalid_reply', reply: { model: 7, serviceTier: { tier: 'default' }, usageProblem: 'Total ' + FAKE_KEY } }).reply,
    { model: null, serviceTier: null });
  assert.equal(Object.hasOwn(providerFailure(new WorkerError('provider_error', 'the service failed', { status: 503 })), 'reply'), false, 'no reply was read');
});

// Codex's review of 307d56f ("Ordinary customer jobs") and the adversarial review of e022e21 (problems 1, 2 and 4): what an
// Anthropic usage block reports reaches the engine with the reply, usable or rejected, as numbers and a fixed code only
// (src/usage-reconciliation.js), also when the adapter could not decode its counts or flagged a category no price here
// covers. A block decoded into its two counts that names no output breakdown and no usage steps reports nothing more, as
// before, and a report of any other shape never crosses the error boundary.
test('an Anthropic reply reports what its usage block says as numbers and a code, read or not, also from a rejected review', async t => {
  const usage = extra => ({ input_tokens: 50, output_tokens: 10, service_tier: 'standard', ...extra });
  const top = { reportedInput: 50, reportedOutput: 10 }, M = Number.MAX_SAFE_INTEGER;
  const step = { type: 'message', input_tokens: 50, output_tokens: 10 };
  // [the block (INFINITE stands for a count written as 1e400, which JSON reads as Infinity), its report, its usage problem].
  // The largest counts include the thinking subtotal and each step; a count past the safe integers is the largest one, a
  // count that is no number counts none, and only finite numbers are named.
  const rows = [
    [usage(), 'none', undefined],
    [usage({ output_tokens_details: { thinking_tokens: 11 } }), { problem: 'thinking_exceeds_output', inputTokens: 50, outputTokens: 11, ...top, thinkingTokens: 11 }, undefined],
    [usage({ output_tokens_details: { thinking_tokens: 'eleven' } }), { problem: 'thinking_exceeds_output', inputTokens: 50, outputTokens: 10, ...top }, undefined],
    [usage({ output_tokens_details: null }), { problem: null, inputTokens: 50, outputTokens: 10, ...top }, undefined],
    [usage({ iterations: [{ ...step, input_tokens: 70, output_tokens: 1e20 }] }), { problem: 'iteration_contradicts_usage', inputTokens: 70, outputTokens: M, ...top }, undefined],
    [usage({ iterations: [] }), { problem: null, inputTokens: 50, outputTokens: 10, ...top }, undefined],
    [usage({ output_tokens_details: { thinking_tokens: 'INFINITE' } }), { problem: 'thinking_exceeds_output', inputTokens: 50, outputTokens: M, ...top }, undefined],
    // Usage the adapter cannot decode is unreadable, whatever else it says (problem 1).
    [usage({ output_tokens: undefined, output_tokens_details: { thinking_tokens: 11 } }),
      { problem: 'usage_unreadable', inputTokens: 50, outputTokens: 11, reportedInput: 50, thinkingTokens: 11 }, 'malformed'],
    [usage({ output_tokens: 10.5 }), { problem: 'usage_unreadable', inputTokens: 50, outputTokens: 10.5, reportedInput: 50, reportedOutput: 10.5 }, 'malformed'],
    [usage({ output_tokens: '10' }), { problem: 'usage_unreadable', inputTokens: 50, outputTokens: 0, reportedInput: 50 }, 'malformed'],
    [usage({ output_tokens: -1, output_tokens_details: { thinking_tokens: 11 } }),
      { problem: 'usage_unreadable', inputTokens: 50, outputTokens: 11, reportedInput: 50, reportedOutput: -1, thinkingTokens: 11 }, 'malformed'],
    [usage({ input_tokens: 1e20 }), { problem: 'usage_unreadable', inputTokens: M, outputTokens: 10, reportedInput: 1e20, reportedOutput: 10 }, 'malformed'],
    [usage({ input_tokens: 'INFINITE' }), { problem: 'usage_unreadable', inputTokens: M, outputTokens: 10, reportedOutput: 10 }, 'malformed'],
    [undefined, { problem: 'usage_unreadable', inputTokens: 0, outputTokens: 0 }, 'missing'],
    // Usage flagged for a category no price here covers reports its own contradictions too (problem 2), and none where it has
    // none.
    [usage({ output_tokens_details: 5 }), { problem: 'output_details_malformed', inputTokens: 50, outputTokens: 10, ...top }, 'unpriced_category'],
    [usage({ iterations: [step, step] }), { problem: 'iteration_contradicts_usage', inputTokens: 50, outputTokens: 10, ...top }, 'unpriced_category'],
    [usage({ iterations: null }), { problem: 'iteration_contradicts_usage', inputTokens: 50, outputTokens: 10, ...top }, 'unpriced_category'],
    [usage({ output_tokens_details: { thinking_tokens: 11 }, unlisted_tokens: 3 }),
      { problem: 'thinking_exceeds_output', inputTokens: 50, outputTokens: 11, ...top, thinkingTokens: 11 }, 'unpriced_category'],
    [usage({ unlisted_tokens: 3 }), { problem: null, inputTokens: 50, outputTokens: 10, ...top }, 'unpriced_category'],
    [[5], { problem: 'usage_unreadable', inputTokens: 0, outputTokens: 0 }, 'unpriced_category'],
    // A usage step that names another model, tier, speed or geography than the reply (other than the standard tier where the
    // reply names none) is route evidence that conflicts, which the report flags (Codex's later review note); a step that names
    // the reply's own model and route, or none, does not.
    [usage({ iterations: [{ ...step, model: 'claude-fable-5-2' }] }), { problem: 'iteration_contradicts_usage', inputTokens: 50, outputTokens: 10, ...top,
      routeConflict: true }, undefined],
    [usage({ iterations: [{ ...step, model: 'claude-opus-5-5', service_tier: 'priority' }] }), { problem: 'iteration_contradicts_usage', inputTokens: 50,
      outputTokens: 10, ...top, routeConflict: true }, undefined],
    [usage({ service_tier: undefined, iterations: [{ ...step, service_tier: 'priority' }] }), { problem: 'iteration_contradicts_usage', inputTokens: 50,
      outputTokens: 10, ...top, routeConflict: true }, undefined],
    [usage({ iterations: [{ ...step, speed: 'fast' }] }), { problem: 'iteration_contradicts_usage', inputTokens: 50, outputTokens: 10, ...top, routeConflict: true },
      undefined],
    [usage({ iterations: [{ ...step, inference_geo: 'us' }] }), { problem: 'iteration_contradicts_usage', inputTokens: 50, outputTokens: 10, ...top,
      routeConflict: true }, undefined],
    [usage({ iterations: [{ ...step, model: 'claude-opus-5-5', service_tier: 'standard', speed: 'standard', inference_geo: 'global' }] }),
      { problem: null, inputTokens: 50, outputTokens: 10, ...top }, undefined],
    [usage({ service_tier: undefined, iterations: [{ ...step, service_tier: 'standard' }] }), { problem: null, inputTokens: 50, outputTokens: 10, ...top }, undefined],
  ];
  const rejectedBlocks = [usage({ output_tokens_details: { thinking_tokens: 11 } }), usage({ output_tokens: 10.5 })];
  const blocks = [...rows.map(([block]) => block), ...rejectedBlocks];
  let n = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    const body = { ...message(++n > rows.length ? 'not a valid review' : 'ok'), usage: blocks[n - 1] };
    return new Response(JSON.stringify(body).replace('"INFINITE"', '1e400'), { headers: { 'content-type': 'application/json' } });
  });
  const seen = [];
  while (seen.length < rows.length) {
    const r = await anthropic.call({ connection: claude, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
    seen.push([Object.hasOwn(r, 'usageReport') ? r.usageReport : 'none', r.usageProblem]);
  }
  assert.deepEqual(seen, rows.map(([, report, problem]) => [report, problem]));
  // A rejected review carries the same report in its error, through the boundary, with its model, tier, usage and usage
  // problem: decoded counts with a thinking subtotal above them, then counts it could not decode.
  const report = rows[1][1], unreadable = rows[8][1];
  const read = { model: 'claude-opus-5-5', serviceTier: 'standard', usageReport: report };
  for (const [usageOf, readOf] of [[{ inputTokens: 50, outputTokens: 10 }, read], [null, { ...read, usageProblem: 'malformed', usageReport: unreadable }]]) {
    const rejected = turn(reviewerInputs);
    const error = await anthropic.call({ connection: claude, secret: FAKE_KEY, ...rejected.request, maxOutputTokens: 16, timeoutMs: 1000,
      cloudTurn: rejected.cloudTurn }).catch(e => e);
    assert.deepEqual([error.kind, error.usage, error.reply, providerFailure(error).reply], ['review_rejected', usageOf, readOf, readOf]);
  }
  // Only the shapes the adapter writes cross: one of its fixed codes or none, largest counts no less than zero within the
  // safe integers, and top-level counts and a thinking subtotal that are finite numbers or absent. Anything else, or any
  // other member, stays behind.
  for (const usageReport of [{ ...report, problem: 'Total ' + FAKE_KEY }, { ...report, problem: undefined }, { ...report, problem: 'malformed' },
    { ...report, inputTokens: -1 }, { ...report, outputTokens: M + 2 }, { ...report, outputTokens: '11' }, { ...report, thinkingTokens: Infinity },
    { ...report, thinkingTokens: '11' }, { ...report, reportedInput: '50' }, { ...report, reportedInput: FAKE_KEY }, { ...report, reportedOutput: NaN },
    { ...report, reportedOutput: -Infinity }, { ...report, reportedOutput: null }, { ...report, routeConflict: false }, { ...report, routeConflict: 'yes' },
    { ...report, routeConflict: 1 }, [report], 'report'])
    assert.deepEqual(providerFailure({ kind: 'review_rejected', reply: { model: 'claude-opus-5-5', serviceTier: 'standard', usageReport } }).reply,
      { model: 'claude-opus-5-5', serviceTier: 'standard' }, JSON.stringify(usageReport));
  assert.deepEqual(providerFailure({ kind: 'review_rejected', reply: { ...read, usageReport: { ...report, note: 'never crosses' } } }).reply, read);
  // A count of zero, the largest safe count, the unreadable code and finite top-level counts of any sign or size cross.
  for (const usageReport of [{ ...report, inputTokens: 0 }, { ...report, outputTokens: M }, unreadable, { ...report, reportedInput: 1e20, reportedOutput: -1 },
    { ...report, routeConflict: true }])
    assert.deepEqual(providerFailure({ kind: 'review_rejected', reply: { ...read, usageReport } }).reply, { ...read, usageReport }, JSON.stringify(usageReport));
});

// A reply the adapter refuses unread for its tier or geography carries the same flag, which compares each usage step with the
// reply's own usage block and model (Codex's later review note): a step that repeats the block's route and names the reply's model
// does not conflict, and one that names another geography or model does. The engine never prices such a reply.
test('a refused Anthropic reply flags a usage step that names another route than its own usage block and model', async t => {
  const step = { type: 'message', input_tokens: 50, output_tokens: 10 };
  let usage;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...message('never parsed'), usage }));
  for (const [extra, conflict] of [
    [{ inference_geo: 'us', iterations: [{ ...step, model: 'claude-opus-5-5', inference_geo: 'us' }] }, false],
    [{ inference_geo: 'us', iterations: [{ ...step, inference_geo: 'global' }] }, true],
    [{ service_tier: 'priority', iterations: [{ ...step, model: 'claude-opus-5-5', service_tier: 'priority' }] }, false],
    [{ service_tier: 'priority', iterations: [{ ...step, model: 'claude-fable-5-2', service_tier: 'priority' }] }, true]]) {
    usage = { input_tokens: 50, output_tokens: 10, service_tier: 'standard', ...extra };
    const error = await anthropic.call({ connection: claude, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 }).catch(e => e);
    assert.deepEqual([error.kind, error.reply?.model, error.reply?.usageReport?.routeConflict ?? false], ['unpriced_billing_tier', 'claude-opus-5-5', conflict],
      JSON.stringify(extra));
  }
});

// Codex's review of 73e7548: what an OpenAI usage block reports reaches the engine with every reply the adapter
// reads past its own tier and category checks, usable or not, as numbers and a fixed code only (chatUsageReport,
// src/usage-reconciliation.js), also where the decoder could not decode its counts or flagged a category no price here covers.
// The decoder's own result is unchanged. The engine compares the counts with the request's limits; the report names what the
// block says against itself.
test('an OpenAI reply reports what its usage block says as numbers and a code, read or not, also from a rejected edit', async t => {
  const usage = extra => ({ prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400, ...extra });
  const top = { reportedInput: 1200, reportedOutput: 200, totalTokens: 1400 }, M = Number.MAX_SAFE_INTEGER;
  // [the block (INFINITE stands for a count written as 1e400, which JSON reads as Infinity), its report, the decoder's code].
  // The largest counts include each subtotal; a count past the safe integers is the largest one, a count that is no number
  // counts none, and only finite numbers are named.
  const rows = [
    [usage(), { problem: null, inputTokens: 1200, outputTokens: 200, ...top }, undefined],
    [usage({ completion_tokens_details: { reasoning_tokens: 120 } }), { problem: null, inputTokens: 1200, outputTokens: 200, ...top, reasoningTokens: 120 }, undefined],
    [usage({ completion_tokens: 4097, total_tokens: 5297, completion_tokens_details: { reasoning_tokens: 3947 } }),
      { problem: null, inputTokens: 1200, outputTokens: 4097, reportedInput: 1200, reportedOutput: 4097, totalTokens: 5297, reasoningTokens: 3947 }, undefined],
    [usage({ completion_tokens_details: { reasoning_tokens: 201 } }), { problem: 'reasoning_exceeds_output', inputTokens: 1200, outputTokens: 201, ...top,
      reasoningTokens: 201 }, 'reasoning_exceeds_output'],
    [usage({ completion_tokens_details: { reasoning_tokens: '120' } }), { problem: 'reasoning_exceeds_output', inputTokens: 1200, outputTokens: 200, ...top },
      'reasoning_exceeds_output'],
    [usage({ completion_tokens_details: { reasoning_tokens: 'INFINITE' } }), { problem: 'reasoning_exceeds_output', inputTokens: 1200, outputTokens: M, ...top },
      'reasoning_exceeds_output'],
    [usage({ total_tokens: 1401 }), { problem: 'total_mismatch', inputTokens: 1200, outputTokens: 200, ...top, totalTokens: 1401 }, 'total_mismatch'],
    [usage({ prompt_tokens_details: { cached_tokens: 1201 } }), { problem: 'cached_exceeds_input', inputTokens: 1201, outputTokens: 200, ...top }, 'cached_exceeds_input'],
    [usage({ prompt_tokens_details: { text_tokens: 1201 } }), { problem: 'text_exceeds_input', inputTokens: 1201, outputTokens: 200, ...top }, 'text_exceeds_input'],
    [usage({ completion_tokens_details: { text_tokens: 201 } }), { problem: 'text_exceeds_output', inputTokens: 1200, outputTokens: 201, ...top }, 'text_exceeds_output'],
    // A completion breakdown that is no object, a list included (the decoder reads a list as one), contradicts itself.
    [usage({ completion_tokens_details: 120 }), { problem: 'output_details_malformed', inputTokens: 1200, outputTokens: 200, ...top }, 'malformed'],
    [usage({ completion_tokens_details: [] }), { problem: 'output_details_malformed', inputTokens: 1200, outputTokens: 200, ...top }, undefined],
    // Usage the decoder cannot read is unreadable, whatever else it says.
    [usage({ prompt_tokens_details: 'cached 0' }), { problem: 'usage_unreadable', inputTokens: 1200, outputTokens: 200, ...top }, 'malformed'],
    [usage({ completion_tokens: undefined }), { problem: 'usage_unreadable', inputTokens: 1200, outputTokens: 0, reportedInput: 1200, totalTokens: 1400 }, 'malformed'],
    [usage({ completion_tokens: '200' }), { problem: 'usage_unreadable', inputTokens: 1200, outputTokens: 0, reportedInput: 1200, totalTokens: 1400 }, 'malformed'],
    [usage({ prompt_tokens: 1200.5 }), { problem: 'usage_unreadable', inputTokens: 1200.5, outputTokens: 200, ...top, reportedInput: 1200.5 }, 'malformed'],
    [usage({ prompt_tokens: -1 }), { problem: 'usage_unreadable', inputTokens: 0, outputTokens: 200, ...top, reportedInput: -1 }, 'malformed'],
    [usage({ completion_tokens: 1e20 }), { problem: 'usage_unreadable', inputTokens: 1200, outputTokens: M, ...top, reportedOutput: 1e20 }, 'malformed'],
    [usage({ prompt_tokens: 'INFINITE' }), { problem: 'usage_unreadable', inputTokens: M, outputTokens: 200, reportedOutput: 200, totalTokens: 1400 }, 'malformed'],
    [undefined, { problem: 'usage_unreadable', inputTokens: 0, outputTokens: 0 }, 'missing'],
    // Usage flagged for a category no price here covers reports its own contradictions too, and none where it has none; a
    // compatible server's input_tokens and output_tokens are its counts, as the decoder reads them.
    [[5], { problem: 'usage_unreadable', inputTokens: 0, outputTokens: 0 }, 'unpriced_category'],
    [usage({ prompt_tokens_details: { audio_tokens: 64 }, completion_tokens_details: { reasoning_tokens: 201 } }),
      { problem: 'reasoning_exceeds_output', inputTokens: 1200, outputTokens: 201, ...top, reasoningTokens: 201 }, 'unpriced_category'],
    [{ input_tokens: 1200, output_tokens: 200, total_tokens: 1400 }, { problem: null, inputTokens: 1200, outputTokens: 200, ...top }, 'unpriced_category'],
    // An audio subtotal of either side, or a prediction subtotal of the completion, that is not a count or passes the count it
    // is part of contradicts itself, and so does a second name for a count that names another value (the adversarial review
    // of e225994). The decoder flags each such count as a category no price here covers, and reads a null one as none. The
    // largest counts include a second name, never an audio or prediction subtotal (no price here covers those). Subtotals
    // within their count and names that agree report nothing more.
    [usage({ prompt_tokens_details: { audio_tokens: 1201 } }), { problem: 'audio_exceeds_input', inputTokens: 1200, outputTokens: 200, ...top }, 'unpriced_category'],
    [usage({ completion_tokens_details: { audio_tokens: 201 } }), { problem: 'audio_exceeds_output', inputTokens: 1200, outputTokens: 200, ...top }, 'unpriced_category'],
    [usage({ completion_tokens_details: { accepted_prediction_tokens: 201 } }), { problem: 'accepted_prediction_exceeds_output', inputTokens: 1200, outputTokens: 200,
      ...top }, 'unpriced_category'],
    [usage({ completion_tokens_details: { rejected_prediction_tokens: 201 } }), { problem: 'rejected_prediction_exceeds_output', inputTokens: 1200, outputTokens: 200,
      ...top }, 'unpriced_category'],
    [usage({ completion_tokens_details: { audio_tokens: '0' } }), { problem: 'audio_exceeds_output', inputTokens: 1200, outputTokens: 200, ...top }, 'unpriced_category'],
    [usage({ prompt_tokens_details: { audio_tokens: null } }), { problem: 'audio_exceeds_input', inputTokens: 1200, outputTokens: 200, ...top }, undefined],
    [usage({ input_tokens: 1199 }), { problem: 'input_count_mismatch', inputTokens: 1200, outputTokens: 200, ...top }, 'unpriced_category'],
    [usage({ input_tokens: 1201 }), { problem: 'input_count_mismatch', inputTokens: 1201, outputTokens: 200, ...top }, 'unpriced_category'],
    [usage({ output_tokens: 4097 }), { problem: 'output_count_mismatch', inputTokens: 1200, outputTokens: 4097, ...top }, 'unpriced_category'],
    [usage({ input_tokens: 1200, output_tokens: 200, prompt_tokens_details: { audio_tokens: 1200 }, completion_tokens_details: { audio_tokens: 200,
      accepted_prediction_tokens: 200, rejected_prediction_tokens: 200 } }), { problem: null, inputTokens: 1200, outputTokens: 200, ...top }, 'unpriced_category'],
  ];
  let n = 0;
  const bodies = [...rows.map(([block]) => ({ ...chat('ok'), usage: block })),
    { ...chat('ok'), choices: [{ message: { content: null, refusal: 'declined' }, finish_reason: 'stop' }], usage: usage({ total_tokens: 1401 }) },
    { ...chat('ok'), choices: [{ message: { content: null }, finish_reason: 'stop' }], usage: usage({ completion_tokens_details: { reasoning_tokens: 201 } }) },
    { ...chat('no edit here'), usage: usage({ completion_tokens: 4097, total_tokens: 5297 }) }];
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(bodies[n++]).replace('"INFINITE"', '1e400'), { headers: { 'content-type': 'application/json' } }));
  const call = () => openaiCompat.call({ connection: openai, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  const seen = [];
  while (seen.length < rows.length) {
    const r = await call();
    seen.push([r.usageReport, r.usageProblem]);
  }
  assert.deepEqual(seen, rows.map(([, report, problem]) => [report, problem]));
  // A refusal, a reply with no message text and the cloud turn's rejected edit carry the report too, through the boundary.
  const refusal = await call();
  assert.deepEqual([refusal.stopReason, refusal.usageReport], ['refusal', { problem: 'total_mismatch', inputTokens: 1200, outputTokens: 200, ...top, totalTokens: 1401 }]);
  const empty = await call().catch(e => e);
  const reasoning = { problem: 'reasoning_exceeds_output', inputTokens: 1200, outputTokens: 201, ...top, reasoningTokens: 201 };
  assert.deepEqual([empty.kind, empty.reply, providerFailure(empty).reply], ['provider_error',
    { model: 'gpt-6.2-sol', serviceTier: 'default', usageProblem: 'reasoning_exceeds_output', usageReport: reasoning },
    { model: 'gpt-6.2-sol', serviceTier: 'default', usageProblem: 'reasoning_exceeds_output', usageReport: reasoning }]);
  const rejected = turn(replacementInputs);
  const error = await openaiCompat.call({ connection: openai, secret: FAKE_KEY, ...rejected.request, maxOutputTokens: 4096, timeoutMs: 1000,
    cloudTurn: rejected.cloudTurn }).catch(e => e);
  const over = { problem: null, inputTokens: 1200, outputTokens: 4097, reportedInput: 1200, reportedOutput: 4097, totalTokens: 5297 };
  assert.deepEqual([error.kind, error.usage, error.reply, providerFailure(error).reply], ['invalid_reply', { inputTokens: 1200, outputTokens: 4097 },
    { model: 'gpt-6.2-sol', serviceTier: 'default', usageReport: over }, { model: 'gpt-6.2-sol', serviceTier: 'default', usageReport: over }]);
  // Only the shapes the adapter writes cross: one of the fixed codes or none, and a reasoning subtotal and a total that are
  // finite numbers or absent. Anything else stays behind.
  const read = { model: 'gpt-6.2-sol', serviceTier: 'default' };
  for (const usageReport of [{ ...over, problem: 'malformed' }, { ...over, problem: 'reasoning above output' }, { ...over, reasoningTokens: Infinity },
    { ...over, reasoningTokens: '3947' }, { ...over, totalTokens: NaN }, { ...over, totalTokens: '5297' }, { ...over, outputTokens: -1 }])
    assert.deepEqual(providerFailure({ kind: 'invalid_reply', reply: { ...read, usageReport } }).reply, read, JSON.stringify(usageReport));
  for (const problem of ['cached_exceeds_input', 'reasoning_exceeds_output', 'text_exceeds_input', 'text_exceeds_output', 'total_mismatch', 'usage_unreadable',
    'output_details_malformed', 'audio_exceeds_input', 'audio_exceeds_output', 'accepted_prediction_exceeds_output', 'rejected_prediction_exceeds_output',
    'input_count_mismatch', 'output_count_mismatch']) {
    const usageReport = { ...over, problem, reasoningTokens: -3947, totalTokens: 1e20 };
    assert.deepEqual(providerFailure({ kind: 'invalid_reply', reply: { ...read, usageReport } }).reply, { ...read, usageReport }, problem);
  }
});
