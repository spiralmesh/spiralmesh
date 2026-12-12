// beta.9 source review, the launch findings. After the launch claim the supervisor reads Claude Code's sign-in again, and
// everything after its last wait runs synchronously up to the launch. A changed credential source, a Claude account login
// that expires before the run could end, and an Anthropic API key that was forgotten or replaced each stop the launch with
// their own code. An API key Claude Code did not report signing in with never reaches its session. The job page names a
// launch's sign-in as the reading taken right before that launch. Every launcher here is inert, every status output and
// key is made up, and no Claude Code, network or provider is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AttemptFiles } from '../src/attempt-files.js';
import { superviseClaude } from '../src/native-claude.js';
import { claudeLaunchEnvironment, inspectClaude } from '../src/native-claude-setup.js';
import { claudeApiProviders, claudePlanTiers, claudeSignIn, claudeSignInWays, sameClaudeSignIn } from '../src/native-claude-contract.js';
import { claudeDestination } from '../src/jobs.js';
import { claudeApiKey } from '../src/source-recovery-service.js';
import { PERSON, setup } from './job_helpers.js';

const T = Date.parse('2030-01-01T00:00:00Z');
const RUN = 30 * 60 * 1000;
// Claude Code's own window before a Claude account login's reported expiry, in which it says the login can end.
const DAY = 24 * 60 * 60 * 1000, WINDOW = 3 * DAY;
const KEY_A = 'synthetic-reviewer-key-A-0123456789', KEY_B = 'synthetic-reviewer-key-B-0123456789';
const AMBIENT = 'synthetic-ambient-key-0123456789';
const plan = claudeSignIn('claude_login', 'firstParty', 'pro');
const helper = claudeSignIn('key_helper', 'firstParty');
const consoleLogin = claudeSignIn('console_login', 'firstParty');
const typedKey = claudeSignIn('spiralmesh_key', 'firstParty');
const envKey = claudeSignIn('api_key_env', 'firstParty');
const bearer = claudeSignIn('bearer_token', 'firstParty');
const bedrock = claudeSignIn('third_party', 'bedrock');
// A launch-time reading as src/native-claude-setup.js inspectClaude returns one.
const reading = (signIn, {env = {PATH:'synthetic path'}, helpers = {}, loginExpiresAt = null} = {}) =>
  ({result:{available:true, signedIn:true, signIn}, env, helpers, loginExpiresAt});
const refused = code => ({result:{available:true, signedIn:false, signIn:null, code}});
const keyStatus = {loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'ANTHROPIC_API_KEY'};
const planStatus = expiry => ({loggedIn:true, authMethod:'claude.ai', apiProvider:'firstParty', subscriptionType:'pro',
  ...(expiry === undefined ? {} : {loginExpiresAt:expiry})});

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-b9-dispatch-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  return dir;
}

// One supervised Start with an inert launcher that only records the environment it was handed. readings answers each
// launch-time reading in turn: a list whose last entry repeats, or a function of the reading's index and options. claim
// runs inside the launch claim, as the person's own actions can while the claim is saved. Returns the error the Start
// stopped with (null when it launched), the claims, each launch's environment, the readings and the interruptions.
// startCheck is what the Start's own check found, as the Start passes it on.
async function dispatch(t, {readings, approvedSignIn, choice, apiKey, claim, now, startCheck}) {
  const base = temp(t), files = {'source.js':'original', 'spiralmesh-project.json':'{"commands":[]}'};
  const attempt = new AttemptFiles(base), ids = {jobId:'j', attemptId:'a'};
  const {directory} = attempt.prepare({...ids, files, writablePaths:['source.js']});
  const input = fs.mkdtempSync(path.join(base, 'input-'));
  const seen = {error:null, claims:0, launches:[], reads:0, interrupts:0};
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(base, 'cfg');
  let controller;
  try {
    controller = superviseClaude({directory:input, saveDirectory:directory, project:{request:'Update source.js', files}, editableFiles:['source.js'],
      baselineRun:{results:[]}, assertAuthority() {}, onSaved() {}, onInterrupt() { seen.interrupts++; }, maxRuntimeMs:RUN,
      approvedSignIn, signInChoice:choice, ...(apiKey ? {apiKey} : {}), ...(now ? {now} : {}), ...(startCheck ? {startCheck} : {}),
      claimLaunch:async signIn => { seen.claims++; seen.claimed = signIn; await claim?.(); },
      verify:async options => {
        const index = seen.reads++;
        return typeof readings === 'function' ? readings(index, options) : readings[Math.min(index, readings.length - 1)];
      },
      executable:async () => 'inert-client.exe', openChannel:async () => ({assignment:type => ({type}), close() {}}),
      launch(options) {
        seen.launches.push({...options.env});
        return {stop:async () => ({writerStopped:true, writesSettled:true, commandsSettled:true})};
      }});
    seen.error = await controller.started.then(() => null, error => error.message);
  } finally {
    if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = configDir;
  }
  if (!seen.error) await controller.stop();
  return seen;
}
const outcome = seen => [seen.error, seen.claims, seen.launches.length];

// The real readiness check (src/native-claude-setup.js inspectClaude) with a made-up status output, no settings file and an
// inert client. runs collects the options of each status call.
function realCheck(t, {status, env = {}, now, runs, beforeStatus}) {
  const dir = temp(t);
  let calls = 0;
  return options => inspectClaude({...options, env, now, settingsFile:path.join(dir, 'no-settings.json'), workRoot:dir,
    executable:async () => 'inert-client.exe',
    run:async (exe, args, runOptions) => {
      runs?.push(runOptions);
      await beforeStatus?.(++calls);
      return {code:0, stdout:JSON.stringify(status)};
    }});
}

// A cloud card's Anthropic reviewer connection with a synthetic key in the real vault, and the real key supplier the Start
// uses for the API key choice (src/source-recovery-service.js claudeApiKey).
async function keyCard() {
  const {engine} = setup();
  const reviewer = await engine.addConnection(PERSON, {kind:'anthropic', model:'claude-opus-5-5', baseUrl:'https://api.anthropic.com', key:KEY_A,
    capabilities:['review']});
  return {engine, reviewer, supplier:claudeApiKey(engine, {recoveryTrial:{reviewer:reviewer.id}})};
}

// ---------- the credential source (finding 3) ----------

test('the launch-time comparison is exact: any other way, provider or plan tier is another sign-in', () => {
  const records = [];
  for (const via of claudeSignInWays) for (const provider of Object.keys(claudeApiProviders)) for (const tier of [null, ...claudePlanTiers]) {
    const record = claudeSignIn(via, provider, tier);
    if (record) records.push(record);
  }
  assert.ok(records.length > 20);
  for (const left of records) for (const right of records)
    assert.equal(sameClaudeSignIn(left, right), JSON.stringify(left) === JSON.stringify(right), JSON.stringify([left, right]));
  // Both billed per use by Anthropic, but each can bill another account.
  assert.equal(sameClaudeSignIn(helper, consoleLogin), false);
});

test('a credential source that changes before the claim stops the launch, and nothing is claimed', async t => {
  for (const [approved, reported, choice] of [[helper, consoleLogin, 'other'], [consoleLogin, helper, 'other'], [envKey, consoleLogin, 'other'],
      [plan, claudeSignIn('setup_token', 'firstParty'), 'plan'], [plan, claudeSignIn('claude_login', 'firstParty', 'team'), 'plan']]) {
    const seen = await dispatch(t, {readings:[reading(reported)], approvedSignIn:approved, choice});
    assert.deepEqual([...outcome(seen), seen.interrupts], ['CLAUDE_SIGN_IN_CHANGED', 0, 0, 0], approved.via + ' to ' + reported.via);
  }
});

test('a sign-in that changes while the launch claim is saved stops the launch right before it', async t => {
  for (const [later, code] of [[reading(consoleLogin), 'CLAUDE_SIGN_IN_CHANGED'], [reading(bearer), 'CLAUDE_SIGN_IN_CHANGED'],
      [refused('CLAUDE_SIGN_IN_REQUIRED'), 'CLAUDE_SIGN_IN_REQUIRED']]) {
    let claimed = false;
    const seen = await dispatch(t, {readings:() => claimed ? later : reading(helper), approvedSignIn:helper, choice:'other',
      claim:() => { claimed = true; }});
    // The claim stands, so the attempt reports its uncertain end; Claude Code never started.
    assert.deepEqual([...outcome(seen), seen.reads, seen.interrupts], [code, 1, 0, 2, 1], code);
    assert.deepEqual(seen.claimed, helper);
  }
  // Through the real check: the status turns into a saved Console login while the claim is saved.
  let claimed = false;
  const helperCheck = realCheck(t, {status:{loggedIn:true, authMethod:'api_key_helper', apiProvider:'firstParty'}});
  const consoleCheck = realCheck(t, {status:{loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'/login managed key'}});
  const seen = await dispatch(t, {readings:(index, options) => (claimed ? consoleCheck : helperCheck)(options), approvedSignIn:helper, choice:'other',
    claim:() => { claimed = true; }});
  assert.deepEqual(outcome(seen), ['CLAUDE_SIGN_IN_CHANGED', 1, 0]);
  // The control: the same Start with nothing changed launches once, after two readings.
  const control = await dispatch(t, {readings:[reading(helper)], approvedSignIn:helper, choice:'other'});
  assert.deepEqual([...outcome(control), control.reads], [null, 1, 1, 2]);
});

test('the second reading must find the environment and helper commands of the first, or the launch stops right before it', async t => {
  for (const [signIn, choice, first, later] of [
      // An API key set outside SPIRALMESH replaced by another one: the same kind of sign-in, another account.
      [envKey, 'other', {env:{ANTHROPIC_API_KEY:'synthetic-env-key-A-0123'}}, {env:{ANTHROPIC_API_KEY:'synthetic-env-key-B-0123'}}],
      // Another AWS profile under the same Bedrock sign-in.
      [bedrock, 'other', {env:{AWS_PROFILE:'synthetic-a'}}, {env:{AWS_PROFILE:'synthetic-b'}}],
      // Another key helper command.
      [helper, 'other', {helpers:{apiKeyHelper:'synthetic helper a'}}, {helpers:{apiKeyHelper:'synthetic helper b'}}],
      // A plan login whose environment gains an API key.
      [plan, 'plan', {env:{PATH:'synthetic path'}}, {env:{PATH:'synthetic path', ANTHROPIC_API_KEY:AMBIENT}}]]) {
    let claimed = false;
    const seen = await dispatch(t, {readings:() => reading(signIn, claimed ? later : first), approvedSignIn:signIn, choice, claim:() => { claimed = true; }});
    assert.deepEqual(outcome(seen), ['CLAUDE_SIGN_IN_CHANGED', 1, 0], signIn.via);
  }
});

// ---------- the known expiry of a Claude account login (finding 3) ----------

test('a Claude plan login that can end before the run could end stops the launch before its claim', async t => {
  const now = () => T;
  // Claude Code says a Claude account login can end at any time in the 3 days before the expiry it reports, so the earliest
  // end, not the reported expiry, must come after the run.
  for (const [expiry, code] of [[T + 1, 'CLAUDE_LOGIN_EXPIRES_DURING_RUN'], [T + 60_000, 'CLAUDE_LOGIN_EXPIRES_DURING_RUN'],
      [T + RUN, 'CLAUDE_LOGIN_EXPIRES_DURING_RUN'], [T + RUN + 1, 'CLAUDE_LOGIN_EXPIRES_DURING_RUN'], [T + 2 * DAY, 'CLAUDE_LOGIN_EXPIRES_DURING_RUN'],
      [T + WINDOW, 'CLAUDE_LOGIN_EXPIRES_DURING_RUN'], [T + WINDOW + RUN, 'CLAUDE_LOGIN_EXPIRES_DURING_RUN'],
      [T, 'CLAUDE_LOGIN_EXPIRED'], [T - 1, 'CLAUDE_LOGIN_EXPIRED'],
      ['soon', 'CLAUDE_SIGN_IN_REQUIRED'], [Number.NaN, 'CLAUDE_SIGN_IN_REQUIRED'], [Infinity, 'CLAUDE_SIGN_IN_REQUIRED']]) {
    const seen = await dispatch(t, {readings:[reading(plan, {loginExpiresAt:expiry})], approvedSignIn:plan, choice:'plan', now});
    assert.deepEqual(outcome(seen), [code, 0, 0], String(expiry));
  }
  // An expired login the check itself refuses keeps that cause.
  const expired = await dispatch(t, {readings:[refused('CLAUDE_LOGIN_EXPIRED')], approvedSignIn:plan, choice:'plan', now});
  assert.deepEqual(outcome(expired), ['CLAUDE_LOGIN_EXPIRED', 0, 0]);
  // A login whose earliest end comes after the run, and one whose expiry Claude Code does not report, launch.
  for (const expiry of [T + WINDOW + RUN + 1, null, undefined]) {
    const seen = await dispatch(t, {readings:[reading(plan, {loginExpiresAt:expiry})], approvedSignIn:plan, choice:'plan', now});
    assert.deepEqual(outcome(seen), [null, 1, 1], String(expiry));
  }
  // The real check carries the expiry Claude Code reports, in each of its forms, to the launch.
  for (const expiry of [T + 60_000, Math.floor((T + 60_000) / 1000), new Date(T + 60_000).toISOString(), String(T + 60_000), T + 2 * DAY]) {
    const check = realCheck(t, {status:planStatus(expiry), now});
    const seen = await dispatch(t, {readings:(index, options) => check(options), approvedSignIn:plan, choice:'plan', now});
    assert.deepEqual(outcome(seen), ['CLAUDE_LOGIN_EXPIRES_DURING_RUN', 0, 0], String(expiry));
  }
  const lasting = realCheck(t, {status:planStatus(T + WINDOW + RUN + 60_000), now});
  assert.deepEqual(outcome(await dispatch(t, {readings:(index, options) => lasting(options), approvedSignIn:plan, choice:'plan', now})), [null, 1, 1]);
});

test('a login that expires while the launch claim is saved stops the launch right before it', async t => {
  const expiry = T + WINDOW + RUN + 60_000;
  let clock = T;
  const now = () => clock;
  // The real check refuses the expired login itself.
  const check = realCheck(t, {status:planStatus(expiry), now});
  const seen = await dispatch(t, {readings:(index, options) => check(options), approvedSignIn:plan, choice:'plan', now, claim:() => { clock = expiry; }});
  assert.deepEqual([...outcome(seen), seen.reads, seen.interrupts], ['CLAUDE_LOGIN_EXPIRED', 1, 0, 2, 1]);
  // A reading that still reports the login: the supervisor's own clock stops the launch.
  clock = T;
  const own = await dispatch(t, {readings:[reading(plan, {loginExpiresAt:expiry})], approvedSignIn:plan, choice:'plan', now,
    claim:() => { clock = expiry; }});
  assert.deepEqual(outcome(own), ['CLAUDE_LOGIN_EXPIRED', 1, 0]);
  // One millisecond earlier the launch goes ahead.
  clock = T;
  const before = await dispatch(t, {readings:[reading(plan, {loginExpiresAt:expiry})], approvedSignIn:plan, choice:'plan', now,
    claim:() => { clock = expiry - 1; }});
  assert.deepEqual(outcome(before), [null, 1, 1]);
});

// ---------- the Anthropic API key in the vault (finding 4) ----------

test('the key typed into SPIRALMESH reaches the launch unchanged when nothing happened to it', async t => {
  const card = await keyCard();
  const runs = [];
  const check = realCheck(t, {status:keyStatus, runs});
  const seen = await dispatch(t, {readings:(index, options) => check(options), approvedSignIn:typedKey, choice:'api_key', apiKey:card.supplier});
  assert.deepEqual(outcome(seen), [null, 1, 1]);
  assert.equal(seen.launches[0].ANTHROPIC_API_KEY, KEY_A);
  assert.deepEqual(runs.map(run => run.env.ANTHROPIC_API_KEY === KEY_A), [true, true]);
});

test('a key forgotten while the launch claim is saved never reaches the launcher', async t => {
  const card = await keyCard();
  const check = realCheck(t, {status:keyStatus});
  const seen = await dispatch(t, {readings:(index, options) => check(options), approvedSignIn:typedKey, choice:'api_key', apiKey:card.supplier,
    claim:() => card.engine.forgetKey(PERSON, card.reviewer.id)});
  assert.deepEqual([...outcome(seen), seen.interrupts], ['CLAUDE_KEY_WITHDRAWN', 1, 0, 1]);
  // The vault confirms the Forget.
  assert.equal(await card.supplier(), null);
  assert.equal(card.engine.state.connections[card.reviewer.id].keyHandle, null);
});

test('a key replaced while the launch claim is saved: neither key reaches the launcher', async t => {
  const card = await keyCard();
  const before = card.engine.state.connections[card.reviewer.id].keyHandle;
  const check = realCheck(t, {status:keyStatus});
  const seen = await dispatch(t, {readings:(index, options) => check(options), approvedSignIn:typedKey, choice:'api_key', apiKey:card.supplier,
    claim:() => card.engine.replaceKey(PERSON, card.reviewer.id, KEY_B)});
  assert.deepEqual(outcome(seen), ['CLAUDE_KEY_WITHDRAWN', 1, 0]);
  // The supplier of this Start never returns the replacement; the vault, read through a new supplier, confirms it.
  assert.equal(await card.supplier(), null);
  assert.equal(await claudeApiKey(card.engine, {recoveryTrial:{reviewer:card.reviewer.id}})(), KEY_B);
  assert.notEqual(card.engine.state.connections[card.reviewer.id].keyHandle, before);
  assert.equal(await card.engine.vault.has(before), false);
});

// beta.9 fix review: a key forgotten or replaced before the launch claim stops the launch before it, so the attempt stays
// unused. The supplier's first read is the first reading's, so the replacement is never read either.
test('a key forgotten or replaced during the first status call stops the launch before its claim', async t => {
  for (const change of [card => card.engine.forgetKey(PERSON, card.reviewer.id), card => card.engine.replaceKey(PERSON, card.reviewer.id, KEY_B)]) {
    const card = await keyCard();
    const check = realCheck(t, {status:keyStatus, beforeStatus:async call => { if (call === 1) await change(card); }});
    const seen = await dispatch(t, {readings:(index, options) => check(options), approvedSignIn:typedKey, choice:'api_key', apiKey:card.supplier});
    assert.deepEqual([...outcome(seen), seen.reads, seen.interrupts], ['CLAUDE_KEY_WITHDRAWN', 0, 0, 1, 0], String(change));
  }
});

test('a key replaced after an earlier check of the Start read it: the launch never reads the replacement', async t => {
  const card = await keyCard();
  // The Start's own check read the key through this supplier; then a new key was typed.
  assert.equal(await card.supplier(), KEY_A);
  await card.engine.replaceKey(PERSON, card.reviewer.id, KEY_B);
  const runs = [];
  const check = realCheck(t, {status:keyStatus, runs});
  const seen = await dispatch(t, {readings:(index, options) => check(options), approvedSignIn:typedKey, choice:'api_key', apiKey:card.supplier});
  assert.deepEqual([...outcome(seen), runs.length], ['CLAUDE_KEY_WITHDRAWN', 0, 0, 0]);
  // The control: nothing replaced, the same supplier read first, and the launch gets the key.
  const kept = await keyCard();
  assert.equal(await kept.supplier(), KEY_A);
  const control = await dispatch(t, {readings:(index, options) => realCheck(t, {status:keyStatus})(options), approvedSignIn:typedKey, choice:'api_key',
    apiKey:kept.supplier});
  assert.deepEqual(outcome(control), [null, 1, 1]);
  assert.equal(control.launches[0].ANTHROPIC_API_KEY, KEY_A);
});

test('a key forgotten during the second status call is caught by the key read after it, the last wait before the launch', async t => {
  const card = await keyCard();
  let forgotten = 0;
  const check = realCheck(t, {status:keyStatus, beforeStatus:async call => {
    if (call === 2) { await card.engine.forgetKey(PERSON, card.reviewer.id); forgotten++; }
  }});
  const seen = await dispatch(t, {readings:(index, options) => check(options), approvedSignIn:typedKey, choice:'api_key', apiKey:card.supplier});
  assert.deepEqual([...outcome(seen), forgotten], ['CLAUDE_KEY_WITHDRAWN', 1, 0, 1]);
});

test('a key gone before the first reading stops the launch before its claim, with the same code', async t => {
  const seen = await dispatch(t, {readings:[refused('CLAUDE_KEY_REQUIRED')], approvedSignIn:typedKey, choice:'api_key', apiKey:async () => KEY_A});
  assert.deepEqual(outcome(seen), ['CLAUDE_KEY_WITHDRAWN', 0, 0]);
  // On another choice that code is no key of SPIRALMESH's and stays a missing sign-in.
  const other = await dispatch(t, {readings:[refused('CLAUDE_KEY_REQUIRED')], approvedSignIn:plan, choice:'plan'});
  assert.deepEqual(outcome(other), ['CLAUDE_SIGN_IN_REQUIRED', 0, 0]);
});

test('the key supplier\'s synchronous custody check, and the key it returns, are the last word before the launch', async t => {
  const withKey = [reading(typedKey, {env:{ANTHROPIC_API_KEY:KEY_A}})];
  // The custody check is asked right before the launch claim too: a key it no longer holds then claims nothing.
  for (const [held, code] of [[() => true, null], [() => false, 'CLAUDE_KEY_WITHDRAWN'], [() => 1, 'CLAUDE_KEY_WITHDRAWN'],
      [() => { throw Error('VAULT_LOCKED'); }, 'CLAUDE_KEY_WITHDRAWN']]) {
    const seen = await dispatch(t, {readings:withKey, approvedSignIn:typedKey, choice:'api_key', apiKey:Object.assign(async () => KEY_A, {held})});
    assert.deepEqual(outcome(seen), [code, code ? 0 : 1, code ? 0 : 1], String(held));
  }
  // One that still holds the key at the claim and no longer right before the launch stops it there.
  let asked = 0;
  const lapsed = await dispatch(t, {readings:withKey, approvedSignIn:typedKey, choice:'api_key',
    apiKey:Object.assign(async () => KEY_A, {held:() => asked++ === 0})});
  assert.deepEqual([...outcome(lapsed), asked], ['CLAUDE_KEY_WITHDRAWN', 1, 0, 2]);
  // A key other than the one the readings used, no key, and a supplier that fails stop the launch the same way.
  for (const supplier of [async () => KEY_B, async () => null, async () => { throw Error('VAULT_LOCKED'); }]) {
    const seen = await dispatch(t, {readings:withKey, approvedSignIn:typedKey, choice:'api_key', apiKey:supplier});
    assert.deepEqual(outcome(seen), ['CLAUDE_KEY_WITHDRAWN', 1, 0], String(supplier));
  }
  // So do two readings that used different keys.
  const drifting = await dispatch(t, {readings:[withKey[0], reading(typedKey, {env:{ANTHROPIC_API_KEY:KEY_B}})], approvedSignIn:typedKey,
    choice:'api_key', apiKey:async () => KEY_B});
  assert.deepEqual(outcome(drifting), ['CLAUDE_KEY_WITHDRAWN', 1, 0]);
});

test('the product\'s key supplier answers its custody check from the vault at once: only the key it last returned, under the same handle', async () => {
  const card = await keyCard();
  const connection = () => card.engine.state.connections[card.reviewer.id];
  assert.equal(card.supplier.held(), false, 'nothing was read yet');
  assert.equal(await card.supplier(), KEY_A);
  assert.equal(card.supplier.held(), true);
  // The vault drops a key the moment it removes it, before a Forget has finished; the check says so without waiting.
  const handle = connection().keyHandle;
  const removing = card.engine.vault.remove(handle);
  assert.equal(card.supplier.held(), false);
  await removing;
  // A new key under a new handle: the earlier read no longer counts, and this supplier, which read the first key, never
  // returns the new one; a new supplier, as a new Start makes, reads it.
  const replaced = await keyCard();
  assert.equal(replaced.supplier.checked(), false);
  assert.equal(await replaced.supplier(), KEY_A);
  assert.equal(replaced.supplier.checked(), true);
  await replaced.engine.replaceKey(PERSON, replaced.reviewer.id, KEY_B);
  assert.equal(replaced.supplier.held(), false);
  assert.equal(await replaced.supplier(), null);
  assert.equal(replaced.supplier.held(), false);
  const next = claudeApiKey(replaced.engine, {recoveryTrial:{reviewer:replaced.reviewer.id}});
  assert.equal(await next(), KEY_B);
  assert.equal(next.held(), true);
  // A Forget, and a removed connection.
  await replaced.engine.forgetKey(PERSON, replaced.reviewer.id);
  assert.equal(next.held(), false);
  assert.equal(await next(), null);
  assert.equal(next.held(), false, 'a read that found no key holds none');
  const removed = await keyCard();
  assert.equal(await removed.supplier(), KEY_A);
  await removed.engine.removeConnection(PERSON, removed.reviewer.id);
  assert.equal(removed.supplier.held(), false);
  // A vault that cannot answer without waiting holds nothing for this check.
  const blind = await keyCard();
  const vault = blind.engine.vault;
  blind.engine.vault = {use:handle => vault.use(handle), has:handle => vault.has(handle)};
  assert.equal(await blind.supplier(), KEY_A);
  assert.equal(blind.supplier.held(), false);
});

test('a key the vault drops while the last key read is answered never reaches the launcher', async t => {
  const card = await keyCard();
  const runs = [];
  const check = realCheck(t, {status:keyStatus, runs});
  const vault = card.engine.vault, use = vault.use.bind(vault);
  let dropped = 0;
  // The read after the second status call, the supervisor's last wait: the vault removes the key as that read is answered,
  // before the supervisor goes on, as a Forget that is under way can.
  vault.use = async handle => {
    const key = await use(handle);
    if (runs.length === 2 && !dropped++) queueMicrotask(() => { vault.remove(handle); });
    return key;
  };
  const seen = await dispatch(t, {readings:(index, options) => check(options), approvedSignIn:typedKey, choice:'api_key', apiKey:card.supplier});
  assert.deepEqual([...outcome(seen), dropped], ['CLAUDE_KEY_WITHDRAWN', 1, 0, 1]);
  assert.equal(await vault.has(card.engine.state.connections[card.reviewer.id].keyHandle), false);
});

// ---------- a competing API key in the environment (finding 3) ----------

test('a launch carries an Anthropic API key only when Claude Code reported signing in with that key', async t => {
  for (const [choice, signIn, kept] of [['plan', plan, undefined], ['plan', claudeSignIn('setup_token', 'firstParty'), undefined],
      ['other', consoleLogin, undefined], ['other', helper, undefined], ['other', bedrock, undefined], ['other', bearer, undefined],
      ['other', envKey, AMBIENT]]) {
    const env = {PATH:'synthetic path', ANTHROPIC_API_KEY:AMBIENT, ...(signIn === bearer ? {ANTHROPIC_AUTH_TOKEN:'synthetic-token-0123456789'} : {})};
    const seen = await dispatch(t, {readings:[reading(signIn, {env})], approvedSignIn:signIn, choice});
    assert.deepEqual(outcome(seen), [null, 1, 1], signIn.via);
    assert.equal(seen.launches[0].ANTHROPIC_API_KEY, kept, signIn.via);
    assert.equal(seen.launches[0].PATH, 'synthetic path');
    if (signIn === bearer) assert.equal(seen.launches[0].ANTHROPIC_AUTH_TOKEN, 'synthetic-token-0123456789');
  }
  const typed = await dispatch(t, {readings:[reading(typedKey, {env:{ANTHROPIC_API_KEY:KEY_A}})], approvedSignIn:typedKey, choice:'api_key',
    apiKey:async () => KEY_A});
  assert.equal(typed.launches[0].ANTHROPIC_API_KEY, KEY_A);
});

test('beside a plan login the status call still sees an API key from the environment, and the plan launch does not get it', async t => {
  const runs = [];
  const check = realCheck(t, {status:planStatus(), env:{ANTHROPIC_API_KEY:AMBIENT}, runs});
  const seen = await dispatch(t, {readings:(index, options) => check(options), approvedSignIn:plan, choice:'plan'});
  assert.deepEqual(outcome(seen), [null, 1, 1]);
  assert.deepEqual(runs.map(run => run.env.ANTHROPIC_API_KEY === AMBIENT), [true, true]);
  assert.equal(seen.launches[0].ANTHROPIC_API_KEY, undefined);
  // Everything else the status call ran with reaches the session.
  const {ANTHROPIC_API_KEY, ...rest} = runs[1].env;
  assert.equal(ANTHROPIC_API_KEY === AMBIENT, true);
  assert.deepEqual(seen.launches[0], rest);
});

test('the session environment drops only an Anthropic API key the reported sign-in does not use, in upper or lower letters, from a copy', () => {
  const env = {PATH:'p', anthropic_api_key:AMBIENT, ANTHROPIC_AUTH_TOKEN:'t', AWS_PROFILE:'a'};
  assert.deepEqual(claudeLaunchEnvironment(env, plan), {PATH:'p', ANTHROPIC_AUTH_TOKEN:'t', AWS_PROFILE:'a'});
  assert.equal(env.anthropic_api_key, AMBIENT, 'the reading itself is unchanged');
  for (const signIn of [typedKey, envKey]) assert.deepEqual(claudeLaunchEnvironment(env, signIn), env);
  assert.deepEqual(claudeLaunchEnvironment({ANTHROPIC_API_KEY:''}, plan), {});
  for (const signIn of [null, undefined, {}, {via:'other'}]) assert.deepEqual(claudeLaunchEnvironment({ANTHROPIC_API_KEY:AMBIENT}, signIn), {});
});

// ---------- the job page (finding 2) ----------

test('the job page names a launch\'s sign-in as the reading Claude Code gave right before that launch', () => {
  const card = {primaryProvider:'anthropic_subscription', primarySignIn:'chosen_at_each_start'};
  const launched = signIn => ({events:[{type:'attempt.sent', data:{attemptId:'a'}}, {type:'trial.native_launch_intent', data:{attemptId:'a', signIn}}]});
  const after = ', as Claude Code reported right before its launch';
  assert.deepEqual(claudeDestination(card, launched(plan)), {provider:'Anthropic', route:'Claude Code, signed in with a Claude plan (Pro)' + after});
  assert.deepEqual(claudeDestination(card, launched(typedKey)), {provider:'Anthropic', route:'Claude Code, signed in with your Anthropic API key in SPIRALMESH' + after});
  // beta.10 phase 1: a sign-in no real run has gone through is named so wherever it is named.
  assert.deepEqual(claudeDestination(card, launched(bedrock)), {provider:'Amazon Bedrock', route:'Claude Code, signed in with Amazon Bedrock (not seen in a real run)' + after});
  assert.deepEqual(claudeDestination(card, launched(claudeSignIn('third_party', 'mantle'))), {provider:'Amazon Bedrock (Mantle)',
    route:'Claude Code, signed in with Amazon Bedrock (Mantle, not seen in a real run)' + after});
  assert.deepEqual(claudeDestination(card, launched(claudeSignIn('third_party', 'vertex'))), {provider:'Google Cloud Agent Platform',
    route:'Claude Code, signed in with Google Cloud Agent Platform' + after});
  // Before any launch, and on a card made before the sign-in choice, the page keeps its words.
  assert.deepEqual(claudeDestination(card, {events:[]}), {provider:'The company behind Claude Code’s sign-in', route:'Claude Code, signed in as you choose at each Start'});
  assert.deepEqual(claudeDestination({primaryProvider:'anthropic_subscription'}, launched(plan)), {provider:'Anthropic', route:'Claude Code on your subscription'});
});

// ---------- the beta.9 fix review ----------

// The custody check's handle comparison is the only one that refuses while a new key is being saved: the connection names
// the new handle at once, and the vault drops the old key only after an awaited digest.
test('while a new key replaces the one read, the custody check refuses at once, before the vault drops the old key', async () => {
  const card = await keyCard();
  assert.equal(await card.supplier(), KEY_A);
  const vault = card.engine.vault, remove = vault.remove.bind(vault);
  const oldHandle = card.engine.state.connections[card.reviewer.id].keyHandle;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  vault.remove = async handle => { await gate; return remove(handle); };
  const replacing = card.engine.replaceKey(PERSON, card.reviewer.id, KEY_B);
  while (card.engine.state.connections[card.reviewer.id].keyHandle === oldHandle) await new Promise(resolve => setImmediate(resolve));
  assert.equal(vault.holds(oldHandle), true, 'the old key is still in the vault');
  assert.equal(card.supplier.held(), false, 'the connection names another handle');
  release();
  await replacing;
  assert.equal(vault.holds(oldHandle), false);
});

// A reading that could not observe the sign-in at all is not a missing sign-in: it keeps its own code, and after the
// launch claim one status that could not be read is read once more before the launch stops.
test('a launch-time reading that cannot observe the sign-in stops the launch with its own code, and an unreadable second status is read again', async t => {
  for (const code of ['CLAUDE_STATUS_UNREADABLE', 'CLAUDE_SETTINGS_UNREADABLE', 'CLAUDE_CLIENT_REQUIRED', 'CLAUDE_ROUTING_OVERRIDE']) {
    const seen = await dispatch(t, {readings:[refused(code)], approvedSignIn:plan, choice:'plan'});
    assert.deepEqual(outcome(seen), ['CLAUDE_SIGN_IN_UNCONFIRMED', 0, 0], code);
  }
  for (const code of ['CLAUDE_SIGN_IN_REQUIRED', 'CLAUDE_SIGN_IN_UNKNOWN']) {
    const seen = await dispatch(t, {readings:[refused(code)], approvedSignIn:plan, choice:'plan'});
    assert.deepEqual(outcome(seen), ['CLAUDE_SIGN_IN_REQUIRED', 0, 0], code);
  }
  // After the claim: one unreadable status is read again, and the launch goes ahead when the next reading is good.
  const once = await dispatch(t, {readings:[reading(plan), refused('CLAUDE_STATUS_UNREADABLE'), reading(plan)], approvedSignIn:plan, choice:'plan'});
  assert.deepEqual([...outcome(once), once.reads], [null, 1, 1, 3]);
  const twice = await dispatch(t, {readings:[reading(plan), refused('CLAUDE_STATUS_UNREADABLE')], approvedSignIn:plan, choice:'plan'});
  assert.deepEqual([...outcome(twice), twice.reads, twice.interrupts], ['CLAUDE_SIGN_IN_UNCONFIRMED', 1, 0, 3, 1]);
  // Only an unreadable status is read again.
  for (const [code, stop] of [['CLAUDE_SETTINGS_UNREADABLE', 'CLAUDE_SIGN_IN_UNCONFIRMED'], ['CLAUDE_SIGN_IN_REQUIRED', 'CLAUDE_SIGN_IN_REQUIRED']]) {
    const seen = await dispatch(t, {readings:[reading(plan), refused(code), reading(plan)], approvedSignIn:plan, choice:'plan'});
    assert.deepEqual([...outcome(seen), seen.reads], [stop, 1, 0, 2], code);
  }
  // Through the real check: the second status call fails once (a timeout, for example), and the launch goes ahead.
  const failOnce = realCheck(t, {status:planStatus(), beforeStatus:call => { if (call === 2) throw Error('synthetic timeout'); }});
  const real = await dispatch(t, {readings:(index, options) => failOnce(options), approvedSignIn:plan, choice:'plan'});
  assert.deepEqual([...outcome(real), real.reads], [null, 1, 1, 3]);
});

// A credential that changed after the Start's own check and before the first launch-time reading, under the same way of
// signing in, is caught as well: the first reading must find what the Start's check found.
test('the first launch-time reading must find the credential variables and helper commands of the Start\'s own check', async t => {
  for (const [label, signIn, startCheck, first] of [
      ['an API key set outside SPIRALMESH, replaced by another', envKey, {env:{ANTHROPIC_API_KEY:'synthetic-env-key-A-0123'}, helpers:{}},
        {env:{ANTHROPIC_API_KEY:'synthetic-env-key-B-0123'}}],
      ['another key helper command', helper, {env:{PATH:'synthetic path'}, helpers:{apiKeyHelper:'synthetic helper a'}},
        {helpers:{apiKeyHelper:'synthetic helper b'}}],
      ['a helper that was not there', helper, {env:{PATH:'synthetic path'}, helpers:{}}, {helpers:{apiKeyHelper:'synthetic helper b'}}],
      ['another AWS profile', claudeSignIn('third_party', 'vertex'), {env:{AWS_PROFILE:'synthetic-a'}, helpers:{}}, {env:{AWS_PROFILE:'synthetic-b'}}]]) {
    const seen = await dispatch(t, {readings:[reading(signIn, first)], approvedSignIn:signIn, choice:'other', startCheck});
    assert.deepEqual([...outcome(seen), seen.reads], ['CLAUDE_SIGN_IN_CHANGED', 0, 0, 1], label);
  }
  const same = await dispatch(t, {readings:[reading(helper, {helpers:{apiKeyHelper:'synthetic helper a'}})], approvedSignIn:helper, choice:'other',
    startCheck:{env:{PATH:'synthetic path'}, helpers:{apiKeyHelper:'synthetic helper a'}}});
  assert.deepEqual(outcome(same), [null, 1, 1]);
});

// An Anthropic API key Claude Code was told not to use stops the launch, before or after its claim, with its own code.
test('a key Claude Code was told not to use stops the launch with its own code', async t => {
  const declined = {result:{available:true, signedIn:false, signIn:typedKey, code:'CLAUDE_KEY_DECLINED'}};
  const before = await dispatch(t, {readings:[declined], approvedSignIn:typedKey, choice:'api_key', apiKey:async () => KEY_A});
  assert.deepEqual(outcome(before), ['CLAUDE_KEY_DECLINED', 0, 0]);
  const after = await dispatch(t, {readings:[reading(typedKey, {env:{ANTHROPIC_API_KEY:KEY_A}}), declined], approvedSignIn:typedKey, choice:'api_key',
    apiKey:async () => KEY_A});
  assert.deepEqual(outcome(after), ['CLAUDE_KEY_DECLINED', 1, 0]);
  const other = await dispatch(t, {readings:[{result:{...declined.result, signIn:envKey}}], approvedSignIn:envKey, choice:'other'});
  assert.deepEqual(outcome(other), ['CLAUDE_KEY_DECLINED', 0, 0]);
});

// The session settings file holds the helper commands copied from Claude Code's user settings, which can carry a
// credential: it is removed once no Claude Code process can read it, on every way a Start ends, and never left in a
// preparation kept as evidence. While a stopped process tree is unconfirmed the file stays, so a running session keeps its
// hooks.
const LITERAL = 'synthetic-inline-helper-literal-0123456789';
function filesHolding(root, text) {
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (fs.readFileSync(file, 'utf8').includes(text)) found.push(path.relative(root, file).split(path.sep).join('/'));
    }
  };
  walk(root);
  return found;
}
async function helperStart(t, {readings, claim, stopped = {writerStopped:true, writesSettled:true, commandsSettled:true}, retry = false}) {
  const base = temp(t), root = path.join(base, 'data');
  const files = {'source.js':'original', 'spiralmesh-project.json':'{"commands":[]}'};
  const attempt = new AttemptFiles(root), ids = {jobId:'j', attemptId:'a'};
  let claimed = false;
  const {directory} = attempt.prepare({...ids, files, writablePaths:['source.js']}, () => { if (claimed) throw Error('NATIVE_LAUNCH_ALREADY_CLAIMED'); });
  const input = fs.mkdtempSync(path.join(path.dirname(directory), 'native-input-'));
  fs.writeFileSync(path.join(input, 'source.js'), files['source.js']);
  const seen = {launches:0, during:null, reads:0};
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(base, 'cfg');
  try {
    const controller = superviseClaude({directory:input, saveDirectory:directory, project:{request:'Update source.js', files}, editableFiles:['source.js'],
      baselineRun:{results:[]}, assertAuthority() {}, onSaved() {}, async onInterrupt() {}, maxRuntimeMs:RUN, approvedSignIn:helper, signInChoice:'other',
      claimLaunch:async () => { await claim?.(); claimed = true; }, verify:async () => readings(seen.reads++),
      executable:async () => 'inert-client.exe', openChannel:async () => ({assignment:type => ({type}), close() {}}),
      launch() { seen.launches++; seen.during = filesHolding(root, LITERAL); return {stop:async () => stopped}; }});
    seen.error = await controller.started.then(() => null, error => error.message);
    if (!seen.error) await controller.stop();
    await new Promise(resolve => setTimeout(resolve, 50));
    if (retry) attempt.prepare({...ids, files, writablePaths:['source.js']}, () => {});
  } finally {
    if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = configDir;
  }
  seen.after = filesHolding(root, LITERAL);
  return seen;
}
test('the session settings file with the copied helper commands is removed once no Claude Code process can read it', async t => {
  const withHelper = reading(helper, {helpers:{apiKeyHelper:'echo ' + LITERAL}});
  // Launched, then stopped by the owner: the session had the file while it ran.
  const stopped = await helperStart(t, {readings:() => withHelper});
  assert.deepEqual([stopped.error, stopped.launches, stopped.during.length, stopped.after], [null, 1, 1, []]);
  // The second reading changed after the claim: nothing launched.
  const changed = await helperStart(t, {readings:index => index === 0 ? withHelper : reading(consoleLogin)});
  assert.deepEqual([changed.error, changed.launches, changed.after], ['CLAUDE_SIGN_IN_CHANGED', 0, []]);
  // The claim refused, and the same attempt prepared again: the kept preparation holds no copy either.
  const refusedClaim = await helperStart(t, {readings:() => withHelper, claim:async () => { throw Error('CLAUDE_INDIVIDUAL_PLAN_REQUIRED'); }, retry:true});
  assert.deepEqual([refusedClaim.error, refusedClaim.launches, refusedClaim.after], ['CLAUDE_INDIVIDUAL_PLAN_REQUIRED', 0, []]);
  // A process tree whose stop is not confirmed keeps the file: the session may still be running with it.
  const unconfirmed = await helperStart(t, {readings:() => withHelper, stopped:{writerStopped:false, writesSettled:false, commandsSettled:false}});
  assert.deepEqual([unconfirmed.error, unconfirmed.launches, unconfirmed.after.length], [null, 1, 1]);
});
