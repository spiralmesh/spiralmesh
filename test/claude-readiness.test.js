// beta.9: the Claude Code readiness check (src/native-claude-setup.js inspectClaude) on every sign-in Claude Code 2.1.332
// offers. An injected runner returns made-up claude auth status output; no Claude Code runs and no provider is called.
// Every refusal has its own code. The result never holds an e-mail, organization, folder or credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AttemptFiles } from '../src/attempt-files.js';
import { claudeSignIn, claudeSignInChoices, validClaudeSignIn } from '../src/native-claude-contract.js';
import { claudeCredentialNames, claudeEnvironment, claudeHelperKeys, claudePayerBinding, claudeReadiness, claudeReadinessCodes, claudeRoutingNames,
  claudeSessionEnv, claudeUserSettingsFile, claudeGlobalConfigFile, inspectClaude, isClaudePayerBinding, readClaudeKeyAnswers,
  readClaudeSignInSettings } from '../src/native-claude-setup.js';
import { superviseClaude } from '../src/native-claude.js';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const SECRET = 'synthetic-secret-value-7f3a9c';
const PRIVATE = {email:'person@example.invalid', orgId:'org-synthetic-4411', orgName:'Synthetic Organization 4411',
  configDirectory:'C:\\Users\\synthetic\\.claude', projectsDirectory:'C:\\Users\\synthetic\\.claude\\projects', accountUuid:'acct-synthetic-55'};
const seen = new Set();

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-claude-ready-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  return dir;
}

// One readiness check. status is the made-up auth status output (an object, a raw string, or a runner function); env is
// SPIRALMESH's own environment; settings is Claude Code's user settings file and config its global config file (each an
// object, a raw string, or absent); payer, when given, is the payer binding of the Start the check belongs to.
async function check(t, {status = {loggedIn:true, authMethod:'claude.ai', apiProvider:'firstParty', subscriptionType:'max'}, code = 0,
    env = {}, settings, config, choice = null, key, now = NOW, client = true, payer} = {}) {
  const dir = temp(t), workRoot = path.join(dir, 'work'), settingsFile = path.join(dir, 'settings.json');
  fs.mkdirSync(workRoot);
  if (settings !== undefined) fs.writeFileSync(settingsFile, typeof settings === 'string' ? settings : JSON.stringify(settings));
  // Claude Code's global config file, beside the settings file this check names.
  if (config !== undefined) fs.writeFileSync(path.join(dir, '.claude.json'), typeof config === 'string' ? config : JSON.stringify(config));
  const calls = [], keys = [];
  const run = async (exe, args, options) => {
    calls.push({exe, args, options, folder:fs.readdirSync(options.cwd), inside:path.dirname(options.cwd) === workRoot});
    if (typeof status === 'function') return status();
    return {code, stdout:typeof status === 'string' ? status : JSON.stringify(status)};
  };
  const inspected = await inspectClaude({choice, env, settingsFile, run, workRoot, now:() => now, ...(payer === undefined ? {} : {payer}),
    executable:client ? async () => 'synthetic-claude.exe' : async () => { throw Error('NATIVE_CLIENT_MISMATCH'); },
    ...(key === undefined ? {} : {apiKey:async () => { keys.push(true); if (key instanceof Error) throw key; return key; }})});
  if (inspected.result.code) seen.add(inspected.result.code);
  // The status folder was empty, inside the work root, and is gone afterwards.
  for (const call of calls) assert.deepEqual([call.folder, call.inside], [[], true]);
  assert.deepEqual(fs.readdirSync(workRoot), []);
  // Nothing private, and no credential value, reaches the result.
  const text = JSON.stringify(inspected.result);
  for (const value of [...Object.values(PRIVATE), SECRET]) assert.equal(text.includes(value), false, value);
  return {...inspected, calls, keys};
}
const plan = tier => claudeSignIn('claude_login', 'firstParty', tier);

test('every Claude plan login is accepted on any tier, and the result keeps only the sign-in, never account fields', async t => {
  for (const [tier, recorded, label] of [['pro','pro',' (Pro)'],['max','max',' (Max)'],['ultra','ultra',' (Ultra)'],['team','team',' (Team)'],
      ['enterprise','enterprise',' (Enterprise)'],[null,null,''],['starter',null,''],[undefined,null,'']]) {
    const {result, calls} = await check(t, {status:{loggedIn:true, authMethod:'claude.ai', apiProvider:'firstParty', ...PRIVATE,
      ...(tier === undefined ? {} : {subscriptionType:tier}), planTier:'synthetic', loginExpiresAt:NOW + 3600000}});
    assert.deepEqual(result, {available:true, signedIn:true, version:'2.1.332', digest:result.digest, model:'claude-sonnet-5-5',
      subscriptionType:recorded, signIn:plan(recorded), choice:null, code:null, detail:result.detail}, String(tier));
    assert.match(result.detail, new RegExp('^Signed in with a Claude plan' + label.replace(/[()]/g, '\\$&') + '\\. Its use counts against that plan; if paid usage credits are on'));
    assert.deepEqual(calls.map(c => [c.exe, c.args, c.options.timeout, c.options.maxBuffer, c.options.windowsHide]),
      [['synthetic-claude.exe', ['auth','status'], 10000, 16384, true]]);
  }
});

// What claude auth status reports for each built-in sign-in, and how SPIRALMESH records it. oauth_token is split by the
// documented order of the variables present: ANTHROPIC_AUTH_TOKEN, then CLAUDE_CODE_OAUTH_TOKEN, then a profile.
const firstParty = {loggedIn:true, apiProvider:'firstParty'};
const table = [
  ['a bearer token', {...firstParty, authMethod:'oauth_token'}, {env:{ANTHROPIC_AUTH_TOKEN:SECRET}}, claudeSignIn('bearer_token','firstParty')],
  ['a bearer token before a plan token', {...firstParty, authMethod:'oauth_token'}, {env:{ANTHROPIC_AUTH_TOKEN:SECRET, CLAUDE_CODE_OAUTH_TOKEN:SECRET}},
    claudeSignIn('bearer_token','firstParty')],
  ['a plan token from claude setup-token', {...firstParty, authMethod:'oauth_token'}, {env:{CLAUDE_CODE_OAUTH_TOKEN:SECRET}}, claudeSignIn('setup_token','firstParty')],
  ['a plan token naming its tier', {...firstParty, authMethod:'oauth_token', subscriptionType:'pro'}, {env:{CLAUDE_CODE_OAUTH_TOKEN:SECRET}},
    claudeSignIn('setup_token','firstParty','pro')],
  // beta.10 phase 1: a plan token in Claude Code's user settings is refused, never read (the test after this table).
  ['a bearer token set in Claude Code\'s user settings', {...firstParty, authMethod:'oauth_token'}, {env:{CLAUDE_CODE_OAUTH_TOKEN:SECRET},
    settings:{env:{anthropic_auth_token:SECRET}}}, claudeSignIn('bearer_token','firstParty')],
  ['an Anthropic profile', {...firstParty, authMethod:'oauth_token'}, {env:{ANTHROPIC_PROFILE:'synthetic'}}, claudeSignIn('anthropic_profile','firstParty')],
  ['an empty token variable', {...firstParty, authMethod:'oauth_token'}, {env:{ANTHROPIC_AUTH_TOKEN:''}}, claudeSignIn('anthropic_profile','firstParty')],
  ['an API key in the environment', {...firstParty, authMethod:'api_key', apiKeySource:'ANTHROPIC_API_KEY'}, {env:{ANTHROPIC_API_KEY:SECRET}},
    claudeSignIn('api_key_env','firstParty')],
  ['a Console login that saved a key', {...firstParty, authMethod:'api_key', apiKeySource:'/login managed key', ...PRIVATE}, {},
    claudeSignIn('console_login','firstParty')],
  ['an API key helper', {...firstParty, authMethod:'api_key_helper'}, {settings:{apiKeyHelper:'synthetic helper'}}, claudeSignIn('key_helper','firstParty')],
  ...['vertex','foundry','anthropicAws','anthropicGoogleCloud','gateway'].map(provider =>
    ['a sign-in through ' + provider, {loggedIn:true, authMethod:'third_party', apiProvider:provider, ...PRIVATE}, {}, claudeSignIn('third_party', provider)]),
];
for (const [label, status, options, signIn] of table)
  test('readiness records ' + label, async t => {
    assert.equal(validClaudeSignIn(signIn), true);
    const {result} = await check(t, {status, ...options});
    assert.deepEqual([result.signedIn, result.code, result.signIn], [true, null, signIn]);
    assert.equal(result.subscriptionType, signIn.plan);
  });

// beta.10 phase 1: SPIRALMESH never uses a Claude plan token's value from Claude Code's user settings. A CLAUDE_CODE_OAUTH_TOKEN
// in their env block, by any case of its name and at any value, refuses the check with its own code before any status call,
// and the value reaches neither the result nor an environment. The same token set in Windows is a plan token as before.
const planTokenInSettings = 'Claude Code\'s user settings file (settings.json) sets CLAUDE_CODE_OAUTH_TOKEN, a Claude plan token, in its env block. ' +
  'SPIRALMESH does not use a Claude plan token from that file, so it does not start Claude Code while the token is there. Remove it from that file. ' +
  'Then set the token in Windows as a user environment variable and restart SPIRALMESH, or sign in with your Claude account in Claude Code. Then press Recheck setup.';
test('a Claude plan token in the env block of Claude Code\'s user settings is refused before any status call, and its value is never read', async t => {
  const token = {...firstParty, authMethod:'oauth_token'};
  for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'claude_code_oauth_token', 'Claude_Code_OAuth_Token'])
    for (const value of [SECRET, '', 7, null]) for (const choice of [null, 'plan', 'other']) {
      // Beside other sign-in entries, one of which is no text: the token's name refuses the file before any value is looked at.
      const inspected = await check(t, {status:token, choice, settings:{apiKeyHelper:'synthetic helper', env:{AWS_PROFILE:1, [name]:value}}});
      assert.deepEqual([inspected.result.code, inspected.result.signedIn, inspected.result.signIn, inspected.calls.length, inspected.env, inspected.helpers],
        ['CLAUDE_PLAN_TOKEN_IN_SETTINGS', false, null, 0, undefined, undefined], name + '=' + JSON.stringify(value) + ' ' + choice);
      assert.equal(inspected.result.detail, planTokenInSettings);
    }
  // Set in Windows, the token is Claude Code's plan token, and the status call and the session get it from there.
  const windows = await check(t, {status:token, choice:'plan', env:{CLAUDE_CODE_OAUTH_TOKEN:SECRET}, settings:{env:{AWS_PROFILE:'synthetic'}}});
  assert.deepEqual([windows.result.code, windows.result.signIn], [null, claudeSignIn('setup_token', 'firstParty')]);
  assert.deepEqual([windows.calls[0].options.env.CLAUDE_CODE_OAUTH_TOKEN, windows.env.CLAUDE_CODE_OAUTH_TOKEN], [SECRET, SECRET]);
});

// beta.10 phase 1 review: an AWS shared file named by a path that is not a full path refuses a sign-in that Amazon Web
// Services bills; the reason names the variable and where it is set, never its value.
test('readiness refuses a sign-in that Amazon Web Services bills while an AWS shared file is named by a path that is not a full path', async t => {
  const bedrock = {loggedIn:true, authMethod:'third_party', apiProvider:'bedrock'};
  const {result, calls} = await check(t, {status:bedrock, choice:'other', env:{AWS_SHARED_CREDENTIALS_FILE:'synthetic-credentials'}});
  assert.deepEqual([result.code, result.signedIn, result.signIn, result.variable, calls.length],
    ['CLAUDE_AWS_FILE_RELATIVE', false, claudeSignIn('third_party', 'bedrock'), 'AWS_SHARED_CREDENTIALS_FILE', 1]);
  assert.match(result.detail, /^AWS_SHARED_CREDENTIALS_FILE is not set to a full path\. .* in the Windows environment SPIRALMESH starts with, then press Recheck setup\.$/);
  assert.equal(result.detail.includes('synthetic-credentials'), false);
  // A sign-in that another company bills does not depend on those files, so the same setting is not refused there.
  assert.equal((await check(t, {status:{loggedIn:true, authMethod:'third_party', apiProvider:'vertex'}, choice:'other',
    env:{AWS_SHARED_CREDENTIALS_FILE:'synthetic-credentials'}})).result.code, null);
});

test('each billing kind gets its own detail, naming who bills and never a value', async t => {
  const detail = async (status, options = {}) => (await check(t, {status, ...options})).result.detail;
  const bound = ' Stop, or the end of the 30 minutes, ends Claude Code\'s session, and a request already sent may still be billed.';
  assert.equal(await detail({loggedIn:true, authMethod:'third_party', apiProvider:'vertex'}),
    'Signed in with Google Cloud Agent Platform. Google Cloud bills Claude Code\'s use per request to the account behind that sign-in. SPIRALMESH cannot cap that spending;' + bound);
  assert.equal(await detail({loggedIn:true, authMethod:'third_party', apiProvider:'gateway'}),
    'Signed in with a Claude apps gateway. The organization that runs your Claude apps gateway bills Claude Code\'s use per request to the account behind that sign-in. SPIRALMESH cannot cap that spending;' + bound);
  assert.equal(await detail({...firstParty, authMethod:'oauth_token'}, {env:{ANTHROPIC_AUTH_TOKEN:SECRET}}),
    'Signed in with a bearer token. SPIRALMESH cannot tell who bills Claude Code\'s use and cannot cap that spending;' + bound);
  assert.equal(await detail({...firstParty, authMethod:'claude.ai', subscriptionType:'team'}),
    'Signed in with a Claude plan (Team). Its use counts against that plan; if paid usage credits are on in that Claude account, use past the plan\'s limits is charged to it. SPIRALMESH does not measure or limit Claude Code\'s use.');
});

for (const [label, options, code] of [
  ['not signed in (exit 1)', {code:1, status:{loggedIn:false, authMethod:'none', apiProvider:'firstParty'}}, 'CLAUDE_SIGN_IN_REQUIRED'],
  ['an apps gateway not signed in', {code:1, status:{loggedIn:false, authMethod:'none', apiProvider:'gateway'}}, 'CLAUDE_SIGN_IN_REQUIRED'],
  ['signed out at exit 0', {status:{loggedIn:false, authMethod:'claude.ai', apiProvider:'firstParty'}}, 'CLAUDE_SIGN_IN_REQUIRED'],
  ['no sign-in method at exit 0', {status:{loggedIn:true, authMethod:'none', apiProvider:'firstParty'}}, 'CLAUDE_SIGN_IN_REQUIRED'],
  ['another exit code', {code:2}, 'CLAUDE_STATUS_UNREADABLE'],
  ['output that is no JSON', {status:'Logged in as ' + PRIVATE.email}, 'CLAUDE_STATUS_UNREADABLE'],
  ['a JSON list', {status:'[]'}, 'CLAUDE_STATUS_UNREADABLE'],
  ['JSON null', {status:'null'}, 'CLAUDE_STATUS_UNREADABLE'],
  ['a timeout or an over-long output', {status:() => { throw Error('CLAUDE_STATUS_UNREADABLE'); }}, 'CLAUDE_STATUS_UNREADABLE'],
  ['an unknown sign-in method', {status:{loggedIn:true, authMethod:'sso', apiProvider:'firstParty'}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
  ['an unknown provider', {status:{loggedIn:true, authMethod:'third_party', apiProvider:'azureOpenAi'}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
  ['no provider', {status:{loggedIn:true, authMethod:'claude.ai'}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
  ['a provider name from the object prototype', {status:{loggedIn:true, authMethod:'third_party', apiProvider:'constructor'}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
  ['a cloud provider on a plan login', {status:{loggedIn:true, authMethod:'claude.ai', apiProvider:'bedrock'}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
  ['a cloud sign-in at first party', {status:{loggedIn:true, authMethod:'third_party', apiProvider:'firstParty'}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
  ['a token sign-in through a cloud provider', {status:{loggedIn:true, authMethod:'oauth_token', apiProvider:'vertex'}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
  ['an API key of no known source', {status:{loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'other'}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
  ['an API key without its source', {status:{loggedIn:true, authMethod:'api_key', apiProvider:'firstParty'}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
  ['a plan login whose expiry cannot be read', {status:{loggedIn:true, authMethod:'claude.ai', apiProvider:'firstParty', loginExpiresAt:'soon'}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
  ['a plan login whose expiry is no date', {status:{loggedIn:true, authMethod:'claude.ai', apiProvider:'firstParty', loginExpiresAt:{}}}, 'CLAUDE_SIGN_IN_UNKNOWN'],
])test('readiness refuses ' + label + ' with ' + code, async t => {
  const {result} = await check(t, options);
  assert.deepEqual([result.available, result.signedIn, result.signIn, result.code], [true, false, null, code]);
  assert.equal(typeof result.detail, 'string');
});

// The client can fall back from an expired Claude account login to another saved sign-in, billed another way.
test('an expired Claude plan login is refused, in each form Claude Code may report its expiry; a current one is not', async t => {
  for (const [expiry, code] of [[new Date(NOW - 1000).toISOString(), 'CLAUDE_LOGIN_EXPIRED'], [NOW - 1000, 'CLAUDE_LOGIN_EXPIRED'],
      [Math.floor((NOW - 1000) / 1000), 'CLAUDE_LOGIN_EXPIRED'], [String(NOW - 1000), 'CLAUDE_LOGIN_EXPIRED'], [NOW, 'CLAUDE_LOGIN_EXPIRED'],
      [new Date(NOW + 60000).toISOString(), null], [NOW + 60000, null], [Math.floor(NOW / 1000) + 60, null], [null, null]]) {
    const {result} = await check(t, {status:{loggedIn:true, authMethod:'claude.ai', apiProvider:'firstParty', subscriptionType:'pro', loginExpiresAt:expiry}});
    assert.deepEqual([result.code, result.signedIn], [code, code === null], String(expiry));
    if (code) assert.match(result.detail, /login has expired/);
  }
  // The expiry rule is the Claude account login's; a plan token from claude setup-token is checked by its first request.
  const {result} = await check(t, {status:{loggedIn:true, authMethod:'oauth_token', apiProvider:'firstParty', loginExpiresAt:NOW - 1000},
    env:{CLAUDE_CODE_OAUTH_TOKEN:SECRET}});
  assert.equal(result.signedIn, true);
});

test('the choice must match what Claude Code reports, and an unknown choice is refused before any status call', async t => {
  const bedrock = {loggedIn:true, authMethod:'third_party', apiProvider:'bedrock'};
  const vertex = {loggedIn:true, authMethod:'third_party', apiProvider:'vertex'};
  const envKey = [{loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'ANTHROPIC_API_KEY'}, {env:{ANTHROPIC_API_KEY:SECRET}}];
  const bearer = [{loggedIn:true, authMethod:'oauth_token', apiProvider:'firstParty'}, {env:{ANTHROPIC_AUTH_TOKEN:SECRET}}];
  const login = [{loggedIn:true, authMethod:'claude.ai', apiProvider:'firstParty', subscriptionType:'max'}, {}];
  const token = [{loggedIn:true, authMethod:'oauth_token', apiProvider:'firstParty'}, {env:{CLAUDE_CODE_OAUTH_TOKEN:SECRET}}];
  const helper = [{loggedIn:true, authMethod:'api_key_helper', apiProvider:'firstParty'}, {}];
  for (const [choice, [status, options], signedIn] of [['plan', login, true], ['plan', token, true], ['plan', [bedrock, {}], false],
      ['plan', envKey, false], ['plan', bearer, false], ['plan', helper, false], ['other', [vertex, {}], true], ['plan', [vertex, {}], false], ['other', envKey, true],
      ['other', bearer, true], ['other', helper, true], ['other', login, false], ['other', token, false]]) {
    const {result} = await check(t, {status, choice, ...options});
    assert.deepEqual([result.choice, result.signedIn, result.code], [choice, signedIn, signedIn ? null : 'CLAUDE_SIGN_IN_MISMATCH'], choice + ' ' + JSON.stringify(status));
    if (!signedIn) {
      assert.equal(validClaudeSignIn(result.signIn), true, 'the page can name what Claude Code reports');
      assert.match(result.detail, /^Claude Code reports .+, which does not match the sign-in chosen for it: (your Claude plan|another sign-in set up in Claude Code)\./);
    }
  }
  for (const choice of ['', 'plan ', 'API_KEY', 1, {}, 'subscription']) {
    const {result, calls} = await check(t, {choice});
    assert.deepEqual([result.code, result.choice, result.available, calls.length], ['CLAUDE_SIGN_IN_CHOICE', null, false, 0], String(choice));
  }
  assert.deepEqual([...claudeSignInChoices], ['plan', 'api_key', 'other']);
});

// Option (b): SPIRALMESH gives Claude Code the Anthropic key the person typed into it, only through ANTHROPIC_API_KEY in Claude
// Code's process environment, and only for that choice.
test('the API key choice supplies the typed key to the status call only, and only that choice reads it', async t => {
  const status = {loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'ANTHROPIC_API_KEY'};
  const own = 'synthetic-own-environment-key';
  const supplied = await check(t, {status, choice:'api_key', key:SECRET, env:{ANTHROPIC_API_KEY:own}});
  assert.deepEqual([supplied.result.signedIn, supplied.result.signIn, supplied.keys.length], [true, claudeSignIn('spiralmesh_key','firstParty'), 1]);
  assert.equal(supplied.calls[0].options.env.ANTHROPIC_API_KEY, SECRET, 'the typed key replaces one in SPIRALMESH\'s environment');
  assert.equal(supplied.env.ANTHROPIC_API_KEY, SECRET, 'the launch gets the same key');
  assert.match(supplied.result.detail, /^Signed in with your Anthropic API key in SPIRALMESH\. Anthropic bills Claude Code's use per request/);
  // The key typed into SPIRALMESH also replaces one in Claude Code's user settings, for the session.
  const settingsKey = await check(t, {status, choice:'api_key', key:SECRET, settings:{env:{ANTHROPIC_API_KEY:own}}});
  assert.equal(settingsKey.env.ANTHROPIC_API_KEY, SECRET);
  // Without that choice the key is never read and never passed.
  for (const choice of [null, 'plan', 'other']) {
    const other = await check(t, {status, choice, key:SECRET, env:{ANTHROPIC_API_KEY:own}});
    assert.equal(other.keys.length, 0, String(choice));
    assert.equal(other.calls[0].options.env.ANTHROPIC_API_KEY, own, String(choice));
  }
  // Claude Code reporting a key of another source, or another sign-in, does not meet the API key choice.
  for (const reported of [{...status, apiKeySource:'/login managed key'}, {loggedIn:true, authMethod:'oauth_token', apiProvider:'firstParty'},
      {loggedIn:true, authMethod:'third_party', apiProvider:'bedrock'}])
    assert.equal((await check(t, {status:reported, choice:'api_key', key:SECRET, env:{ANTHROPIC_AUTH_TOKEN:own}})).result.code, 'CLAUDE_SIGN_IN_MISMATCH');
});

test('the API key choice without a usable typed key is refused before any status call', async t => {
  for (const key of [null, undefined, '', 'short', 'synthetic-key\nwith-a-line-break', 'synthetic\u0000key', 42, Error('VAULT_LOCKED')]) {
    const {result, calls} = await check(t, {choice:'api_key', ...(key === undefined ? {} : {key})});
    assert.deepEqual([result.code, result.signedIn, calls.length], ['CLAUDE_KEY_REQUIRED', false, 0], String(key));
    assert.match(result.detail, /Type your Anthropic key under Connect AIs/);
  }
});

// Routing and header settings are refused one at a time, in SPIRALMESH's environment and in the env block of Claude Code's
// user settings, naming the variable and never its value. The default Anthropic API and provider endpoints on hosts the
// provider owns are not routing overrides.
const refusedValues = {
  ANTHROPIC_BASE_URL:['https://gateway.example.invalid', 'http://api.anthropic.com', 'https://api.anthropic.com/v1', 'https://api.anthropic.com:8443',
    'https://user:' + SECRET + '@api.anthropic.com', 'https://api.anthropic.com/?key=' + SECRET, 'not a url'],
  ANTHROPIC_CUSTOM_HEADERS:['Authorization: Bearer ' + SECRET, 'X-Synthetic: 1'],
  CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST:['1', '0', 'true'],
  AWS_ENDPOINT_URL:['https://bedrock-runtime.us-east-1.amazonaws.com'],
  AWS_ENDPOINT_URL_BEDROCK_RUNTIME:['https://bedrock-runtime.us-east-1.amazonaws.com'],
  CLAUDE_CODE_SKIP_BEDROCK_AUTH:['1'], CLAUDE_CODE_SKIP_VERTEX_AUTH:['1'], CLAUDE_CODE_SKIP_FOUNDRY_AUTH:['true'], CLAUDE_CODE_SKIP_MANTLE_AUTH:['1'],
  ANTHROPIC_BEDROCK_BASE_URL:['https://synthetic.execute-api.us-east-1.amazonaws.com', 'https://synthetic.s3.amazonaws.com',
    'https://bedrock-mantle.us-east-1.api.aws', 'https://bedrock-runtime.us-east-1.amazonaws.com.cn',
    'https://proxy.example.invalid', 'http://bedrock-runtime.us-east-1.amazonaws.com', 'https://amazonaws.com.example.invalid',
    'https://bedrock-runtime.us-east-1.amazonaws.com:8443', 'https://bedrock-runtime.notamazonaws.com', 'https://amazonaws.com',
    'https://bedrock-runtime.us-east-1.amazonaws.com/?x=1', 'https://bedrock-runtime.us-east-1.amazonaws.com/#x'],
  ANTHROPIC_BEDROCK_MANTLE_BASE_URL:['https://mantle.example.invalid', 'https://synthetic.execute-api.us-east-1.amazonaws.com', 'https://synthetic.api.aws',
    'https://bedrock-runtime.us-east-1.amazonaws.com', 'https://bedrock-mantle.us-east-1.api.aws.example.invalid'],
  ANTHROPIC_AWS_BASE_URL:['https://claude.example.invalid', 'https://synthetic.execute-api.us-east-1.amazonaws.com', 'https://bedrock-mantle.us-east-1.api.aws',
    'https://synthetic.api.aws'],
  ANTHROPIC_VERTEX_BASE_URL:['https://aiplatform.example.invalid', 'https://us-east5-aiplatform.googleapis.com.example.invalid',
    'https://storage.googleapis.com', 'https://synthetic.cloudfunctions.googleapis.com', 'https://claude.googleapis.com'],
  ANTHROPIC_GOOGLE_CLOUD_BASE_URL:['https://claude.example.invalid', 'https://storage.googleapis.com', 'https://us-east5-aiplatform.googleapis.com'],
  ANTHROPIC_FOUNDRY_BASE_URL:['https://foundry.example.invalid', 'https://' + SECRET + '@synthetic.services.ai.azure.com/anthropic',
    'https://synthetic.eastus.cloudapp.azure.com', 'https://synthetic.azurewebsites.azure.com', 'https://services.ai.azure.com'],
};
test('every routing setting is refused, one at a time, from either environment, naming the variable and never its value', async t => {
  assert.deepEqual(Object.keys(refusedValues).sort(), [...claudeRoutingNames].sort());
  for (const [variable, values] of Object.entries(refusedValues)) for (const value of values) for (const where of ['environment', 'settings']) {
    for (const name of [variable, variable.toLowerCase()]) {
      const options = where === 'environment' ? {env:{[name]:value}} : {settings:{env:{[name]:value}}};
      const {result, calls} = await check(t, options);
      assert.deepEqual([result.code, result.variable, result.signedIn, calls.length], ['CLAUDE_ROUTING_OVERRIDE', variable, false, 0], where + ' ' + name + '=' + value);
      assert.equal(result.detail.includes(value), false);
      assert.match(result.detail, new RegExp('^Claude Code is set up with ' + variable + ', a setting that changes where its requests go'));
      assert.match(result.detail, where === 'settings' ? /from the env block of Claude Code's user settings, then press Recheck setup\.$/ :
        /from the Windows environment SPIRALMESH starts with, then press Recheck setup\.$/);
    }
  }
});

test('the default Anthropic API and endpoints on a host the provider owns are not routing overrides', async t => {
  for (const [variable, value] of [['ANTHROPIC_BASE_URL', 'https://api.anthropic.com'], ['ANTHROPIC_BASE_URL', 'https://api.anthropic.com/'],
      ['ANTHROPIC_BASE_URL', 'https://API.anthropic.com:443'], ['ANTHROPIC_BASE_URL', ''], ['ANTHROPIC_CUSTOM_HEADERS', ''],
      ['ANTHROPIC_BEDROCK_BASE_URL', 'https://bedrock-runtime.us-east-1.amazonaws.com'],
      ['ANTHROPIC_BEDROCK_BASE_URL', 'https://vpce-0a1b.bedrock-runtime.us-east-1.vpce.amazonaws.com'],
      ['ANTHROPIC_BEDROCK_MANTLE_BASE_URL', 'https://bedrock-mantle.us-east-1.api.aws/anthropic'],
      ['ANTHROPIC_VERTEX_BASE_URL', 'https://us-east5-aiplatform.googleapis.com/v1'],
      ['ANTHROPIC_FOUNDRY_BASE_URL', 'https://synthetic.services.ai.azure.com/anthropic'],
      ['ANTHROPIC_BEDROCK_BASE_URL', 'https://bedrock-runtime-fips.us-east-1.amazonaws.com'],
      ['ANTHROPIC_AWS_BASE_URL', 'https://aws-external-anthropic.us-east-1.api.aws'],
      ['ANTHROPIC_VERTEX_BASE_URL', 'https://aiplatform.googleapis.com'], ['ANTHROPIC_VERTEX_BASE_URL', 'https://aiplatform.us.rep.googleapis.com/v1'],
      ['ANTHROPIC_GOOGLE_CLOUD_BASE_URL', 'https://claude.googleapis.com/v1/projects/synthetic']]) {
    for (const options of [{env:{[variable]:value}}, {settings:{env:{[variable]:value}}}]) {
      const {result} = await check(t, options);
      assert.deepEqual([result.code, result.signedIn], [null, true], variable + '=' + value);
    }
  }
  // An owned provider endpoint passes on to Claude Code; ANTHROPIC_BASE_URL never does.
  const {env} = await check(t, {env:{ANTHROPIC_BASE_URL:'https://api.anthropic.com', ANTHROPIC_FOUNDRY_BASE_URL:'https://synthetic.services.ai.azure.com/anthropic'}});
  assert.deepEqual([env.ANTHROPIC_BASE_URL, env.ANTHROPIC_FOUNDRY_BASE_URL], [undefined, 'https://synthetic.services.ai.azure.com/anthropic']);
});

test('Claude Code\'s user settings fail closed when they cannot be read as settings, and are read from the configured folder', async t => {
  for (const [label, settings] of [['no JSON', '{"env":'], ['a list', '[]'], ['JSON null', 'null'], ['an env block that is a list', {env:[]}],
      ['an env block that is text', {env:'x'}], ['a helper that is no text', {apiKeyHelper:1}], ['a sign-in variable that is no text', {env:{AWS_PROFILE:1}}],
      ['a routing variable that is no text', {env:{ANTHROPIC_BASE_URL:null}}], ['a file over 1 MB', JSON.stringify({padding:'x'.repeat(1024 * 1024)})]]) {
    const {result, calls} = await check(t, {settings});
    assert.deepEqual([result.code, result.signedIn, calls.length], ['CLAUDE_SETTINGS_UNREADABLE', false, 0], label);
  }
  // An unrelated entry is Claude Code's own business; a byte order mark and an empty helper are fine.
  for (const settings of [{env:{BASH_DEFAULT_TIMEOUT_MS:60000}, model:'x'}, '\uFEFF{"apiKeyHelper":""}'])
    assert.equal((await check(t, {settings})).result.signedIn, true);
  const dir = temp(t);
  assert.equal(claudeUserSettingsFile({CLAUDE_CONFIG_DIR:dir}, 'synthetic-home'), path.join(dir, 'settings.json'));
  assert.equal(claudeUserSettingsFile({CLAUDE_CONFIG_DIR:'relative'}, dir), path.join(dir, '.claude', 'settings.json'));
  assert.equal(claudeUserSettingsFile({}, dir), path.join(dir, '.claude', 'settings.json'));
  assert.deepEqual(readClaudeSignInSettings(path.join(dir, 'missing.json')), {helpers:{}, env:{}, routing:new Map()});
});

test('the sign-in entries of Claude Code\'s user settings reach the status call over SPIRALMESH\'s own values, and nothing else does', async t => {
  const settings = {apiKeyHelper:'synthetic helper', awsAuthRefresh:'synthetic refresh', gcpAuthRefresh:'synthetic gcp', awsCredentialExport:'synthetic export',
    otherSetting:'x', env:{AWS_PROFILE:'from-settings', aws_region:'from-settings-region', CLAUDE_CODE_USE_VERTEX:'1', ANTHROPIC_MODEL:'synthetic',
      HTTPS_PROXY:'synthetic', NODE_OPTIONS:'synthetic', ANTHROPIC_API_KEY:''}};
  const {result, calls, env, helpers} = await check(t, {status:{loggedIn:true, authMethod:'third_party', apiProvider:'vertex'}, settings,
    env:{PATH:'synthetic-path', AWS_PROFILE:'from-windows', ANTHROPIC_API_KEY:SECRET, NODE_OPTIONS:'synthetic', ANTHROPIC_SMALL_FAST_MODEL:'synthetic'}});
  assert.equal(result.signedIn, true);
  // The one environment both the status call and the session get (claudeEnvironment).
  assert.deepEqual(calls[0].options.env, env);
  assert.deepEqual(env, {PATH:'synthetic-path', AWS_PROFILE:'from-settings', AWS_REGION:'from-settings-region', CLAUDE_CODE_USE_VERTEX:'1',
    ANTHROPIC_API_KEY:'', ...claudeSessionEnv});
  assert.deepEqual(helpers, {apiKeyHelper:'synthetic helper', awsAuthRefresh:'synthetic refresh', awsCredentialExport:'synthetic export', gcpAuthRefresh:'synthetic gcp'});
  assert.deepEqual([...claudeHelperKeys], ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh']);
  assert.deepEqual(claudeEnvironment({source:{}, settingsEnv:{}, apiKey:null}), {DISABLE_AUTOUPDATER:'1', ...claudeSessionEnv});
  assert.ok(claudeRoutingNames.every(name => !['ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS'].includes(name) || !claudeCredentialNames.includes(name)));
});

test('a missing or changed client is refused before anything else is read', async t => {
  const {result, calls} = await check(t, {client:false, settings:'not settings', env:{ANTHROPIC_BASE_URL:'https://gateway.example.invalid'}});
  assert.deepEqual([result.code, result.available, result.version, calls.length], ['CLAUDE_CLIENT_REQUIRED', false, null, 0]);
  assert.match(result.detail, /^Install the released Windows x64 Claude Code 2\.1\.332 native client/);
});

test('the page-facing readiness is the result alone: no environment, key or helper command', async t => {
  const dir = temp(t);
  const settingsFile = path.join(dir, 'settings.json');
  // beta.10 phase 1: the plan token sits in the Windows environment SPIRALMESH starts with; in the env block of the settings it
  // would be refused unread (the plan token test above).
  fs.writeFileSync(settingsFile, JSON.stringify({apiKeyHelper:'synthetic helper', env:{AWS_PROFILE:'synthetic'}}));
  const result = await claudeReadiness({env:{CLAUDE_CODE_OAUTH_TOKEN:SECRET}, settingsFile, workRoot:dir, executable:async () => 'synthetic-claude.exe',
    run:async () => ({code:0, stdout:JSON.stringify({loggedIn:true, authMethod:'oauth_token', apiProvider:'firstParty', ...PRIVATE})})});
  assert.deepEqual(Object.keys(result).sort(), ['available', 'choice', 'code', 'detail', 'digest', 'model', 'signIn', 'signedIn', 'subscriptionType', 'version']);
  assert.deepEqual(result.signIn, claudeSignIn('setup_token', 'firstParty'));
  for (const value of [SECRET, 'synthetic helper', ...Object.values(PRIVATE)]) assert.equal(JSON.stringify(result).includes(value), false, value);
});

// Parity (the sceptical plan): the environment and helper commands the status call works with are exactly what the session
// gets, through the real supervisor and the real check; only the client and the status output are made up.
test('the session gets exactly the environment and helper commands of the launch-time status call', async t => {
  const dir = temp(t), settingsFile = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({apiKeyHelper:'synthetic helper', env:{AWS_PROFILE:'synthetic'}}));
  const files = {'source.js':'original', 'spiralmesh-project.json':'{"commands":[]}'};
  const attempt = new AttemptFiles(dir), ids = {jobId:'j', attemptId:'a'};
  const {directory} = attempt.prepare({...ids, files, writablePaths:['source.js']});
  const input = fs.mkdtempSync(path.join(dir, 'input-'));
  const statusCalls = [];
  let launched, sessionSettings;
  const signIn = claudeSignIn('spiralmesh_key', 'firstParty');
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'cfg');
  try {
    const controller = superviseClaude({directory:input, saveDirectory:directory, project:{request:'Update source.js', files}, editableFiles:['source.js'],
      baselineRun:{results:[]}, assertAuthority() {}, onSaved() {}, onInterrupt() {}, maxRuntimeMs:30000, approvedSignIn:signIn, signInChoice:'api_key',
      apiKey:async () => SECRET, executable:async () => 'synthetic-claude.exe',
      verify:options => inspectClaude({...options, env:{PATH:'synthetic-path', ANTHROPIC_AUTH_TOKEN:''}, settingsFile, workRoot:dir,
        executable:async () => 'synthetic-claude.exe',
        run:async (exe, args, runOptions) => { statusCalls.push(runOptions); return {code:0, stdout:JSON.stringify({loggedIn:true, authMethod:'api_key',
          apiProvider:'firstParty', apiKeySource:'ANTHROPIC_API_KEY'})}; }}),
      launch(options) {
        launched = options;
        sessionSettings = JSON.parse(fs.readFileSync(options.args[options.args.indexOf('--settings') + 1], 'utf8'));
        return {stop:async () => ({writerStopped:true, writesSettled:true, commandsSettled:true})};
      }});
    await controller.started;
    await controller.stop();
  } finally {
    if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = configDir;
  }
  // Two launch-time readings, before the launch claim and right before the launch, with the same environment.
  assert.equal(statusCalls.length, 2);
  for (const call of statusCalls) assert.deepEqual(launched['env'], call['env']);
  assert.equal(launched['env'].ANTHROPIC_API_KEY, SECRET);
  assert.equal(launched['env'].AWS_PROFILE, 'synthetic');
  assert.equal(sessionSettings.apiKeyHelper, 'synthetic helper');
  assert.equal(JSON.stringify(sessionSettings).includes(SECRET), false);
});

// beta.10 phase 1 (beta.9 refused these with CLAUDE_PROVIDER_UNVERIFIED): Claude Code on Amazon Bedrock, and on its Mantle
// endpoint, is accepted like every other cloud provider. It serves the approved model under its own ids there, which no real
// run has shown yet, so wherever the sign-in is named its name says so, and the detail says what happens when a session names
// another id (src/claude-native-event.js holds such a session as uncertain). The AWS settings reach the session as before.
test('Claude Code on Amazon Bedrock or its Mantle endpoint is accepted, and named as not seen in a real run wherever it is named', async t => {
  const aws = {CLAUDE_CODE_USE_BEDROCK:'1', AWS_PROFILE:'synthetic-profile', AWS_REGION:'eu-west-1', ANTHROPIC_BEDROCK_REGION_PREFIX:'global'};
  for (const [provider, label] of [['bedrock', 'Amazon Bedrock (not seen in a real run)'], ['mantle', 'Amazon Bedrock (Mantle, not seen in a real run)']])
    for (const choice of [null, 'other']) {
      const {result, calls, env} = await check(t, {status:{loggedIn:true, authMethod:'third_party', apiProvider:provider, ...PRIVATE}, choice, env:aws});
      assert.deepEqual([result.code, result.signedIn, result.signIn, calls.length], [null, true, claudeSignIn('third_party', provider), 1], provider + ' ' + choice);
      assert.equal(result.detail, 'Signed in with ' + label + '. Amazon Web Services bills Claude Code\'s use per request to the account behind that sign-in. ' +
        'SPIRALMESH cannot cap that spending; Stop, or the end of the 30 minutes, ends Claude Code\'s session, and a request already sent may still be billed. ' +
        'This sign-in has not been seen in a real run: if Claude Code names its model there under an id this release does not expect, the attempt ends ' +
        'uncertain and the job holds.');
      for (const [name, value] of Object.entries(aws)) assert.equal(env[name], value, name);
      // Another choice names it the same way in its mismatch.
      for (const other of ['plan', 'api_key']) {
        const mismatch = await check(t, {status:{loggedIn:true, authMethod:'third_party', apiProvider:provider}, choice:other, key:SECRET});
        assert.equal(mismatch.result.code, 'CLAUDE_SIGN_IN_MISMATCH');
        assert.match(mismatch.result.detail, new RegExp('^Claude Code reports ' + label.replace(/[()]/g, '\\$&') + ', which does not match the sign-in chosen for it'));
      }
    }
  // Every other cloud provider is read as before, with no such words.
  for (const provider of ['vertex', 'foundry', 'anthropicAws', 'anthropicGoogleCloud', 'gateway']) {
    const {result} = await check(t, {status:{loggedIn:true, authMethod:'third_party', apiProvider:provider}, choice:'other'});
    assert.deepEqual([result.signedIn, result.detail.includes('real run')], [true, false], provider);
  }
});

// beta.9 fix review: Claude Code keeps its answer whether to use an Anthropic API key it finds in its environment, by the
// last 20 characters of the key, in its global config file. After a no, its session uses another sign-in without asking,
// while claude auth status still reports the key.
test('an Anthropic API key Claude Code was told not to use is refused, by the ending Claude Code keeps, and nothing else of that file is kept', async t => {
  const status = {loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'ANTHROPIC_API_KEY'};
  const ending = SECRET.trim().slice(-20);
  const answered = rejected => ({oauthAccount:{emailAddress:PRIVATE.email, organizationName:PRIVATE.orgName}, primaryApiKey:SECRET,
    customApiKeyResponses:{approved:[], rejected}});
  for (const [label, options] of [['the key typed into SPIRALMESH', {choice:'api_key', key:SECRET}],
      ['the typed key with spaces around it', {choice:'api_key', key:'  ' + SECRET + '  '}],
      ['an API key set outside SPIRALMESH', {choice:'other', env:{ANTHROPIC_API_KEY:SECRET}}],
      ['an API key Claude Code reports by itself', {env:{ANTHROPIC_API_KEY:SECRET}}]]) {
    const {result, calls} = await check(t, {status, ...options, config:answered(['another-key-ending-01', ending])});
    assert.deepEqual([result.code, result.signedIn, validClaudeSignIn(result.signIn), calls.length], ['CLAUDE_KEY_DECLINED', false, true, 1], label);
    assert.equal(result.detail, 'Claude Code was told before not to use this Anthropic API key, and it keeps that answer: it would not ask again, and would use another ' +
      'sign-in saved in it, billed another way. To use the key, open Claude Code once in PowerShell with the key set in ANTHROPIC_API_KEY, turn on Use custom ' +
      'API key in /config, close Claude Code, then press Recheck setup. Or choose another sign-in.');
  }
  // An approved key, a key in neither list (Claude Code asks), no file, and answers that are no list: the key is ready.
  for (const config of [{customApiKeyResponses:{approved:[ending], rejected:[]}}, answered(['another-key-ending-01']), undefined, {},
      {customApiKeyResponses:null}, {customApiKeyResponses:{rejected:'not a list'}}, answered([SECRET]), answered([ending.slice(1)])]) {
    const {result} = await check(t, {status, choice:'api_key', key:SECRET, config});
    assert.deepEqual([result.code, result.signedIn], [null, true], JSON.stringify(config)?.slice(0, 60));
  }
  // A file that cannot be read as that config fails closed with the settings code; a sign-in without such a key never reads it.
  for (const config of ['{"customApiKeyResponses":', '[]', 'null', JSON.stringify({padding:'x'.repeat(1024)}).slice(0, -2)]) {
    const {result} = await check(t, {status, choice:'api_key', key:SECRET, config});
    assert.deepEqual([result.code, result.signedIn, validClaudeSignIn(result.signIn)], ['CLAUDE_SETTINGS_UNREADABLE', false, true], config.slice(0, 30));
    assert.match(result.detail, /^SPIRALMESH could not read Claude Code's global config file \(\.claude\.json\), where Claude Code keeps its answer/);
  }
  for (const options of [{}, {status:{loggedIn:true, authMethod:'api_key_helper', apiProvider:'firstParty'}}, {status:{loggedIn:true, authMethod:'oauth_token',
      apiProvider:'firstParty'}, env:{CLAUDE_CODE_OAUTH_TOKEN:SECRET}}])
    assert.equal((await check(t, {...options, config:'not json'})).result.signedIn, true, JSON.stringify(options.status ?? 'plan'));
  // The file is .claude.json in the folder CLAUDE_CONFIG_DIR names, else in the profile folder.
  const dir = temp(t);
  assert.equal(claudeGlobalConfigFile({CLAUDE_CONFIG_DIR:dir}, 'synthetic-home'), path.join(dir, '.claude.json'));
  assert.equal(claudeGlobalConfigFile({CLAUDE_CONFIG_DIR:'relative'}, dir), path.join(dir, '.claude.json'));
  assert.equal(claudeGlobalConfigFile({}, dir), path.join(dir, '.claude.json'));
  assert.deepEqual(readClaudeKeyAnswers(path.join(dir, 'missing.json')), {rejected:[]});
});

// beta.9 fix review: a key helper outranks a Claude plan login, a plan token and a saved Console key in Claude Code's order
// of credentials. A status that reports one of them beside a helper in Claude Code's user settings did not apply that file
// (Claude Code skips a settings file it cannot accept), while the session, which gets the helper through its own settings
// file, would use the helper.
test('a key helper that the reported sign-in would give way to is refused, since Claude Code did not apply that settings file', async t => {
  const settings = {apiKeyHelper:'synthetic helper'};
  for (const [label, status, options] of [
      ['a Claude plan login', {loggedIn:true, authMethod:'claude.ai', apiProvider:'firstParty', subscriptionType:'max'}, {}],
      ['a plan token', {loggedIn:true, authMethod:'oauth_token', apiProvider:'firstParty'}, {env:{CLAUDE_CODE_OAUTH_TOKEN:SECRET}}],
      ['a saved Console key', {loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'/login managed key'}, {}]])
    for (const choice of [null, 'plan', 'other']) {
      const {result} = await check(t, {status, settings, choice, ...options});
      assert.deepEqual([result.code, result.signedIn, validClaudeSignIn(result.signIn)], ['CLAUDE_SETTINGS_UNREADABLE', false, true], label + ' ' + choice);
      assert.equal(result.detail, 'Claude Code\'s user settings file sets an API key helper, but Claude Code reports a sign-in that the helper would take the ' +
        'place of, so Claude Code did not apply that file as SPIRALMESH reads it. SPIRALMESH cannot tell which sign-in Claude Code\'s session would use, ' +
        'so it does not start Claude Code. Correct that file, or remove the helper from it, then press Recheck setup.');
    }
  // The helper itself, a cloud provider, a key in the environment and a bearer token outrank it or leave it unused.
  for (const [status, options] of [[{loggedIn:true, authMethod:'api_key_helper', apiProvider:'firstParty'}, {}],
      [{loggedIn:true, authMethod:'third_party', apiProvider:'vertex'}, {}],
      [{loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'ANTHROPIC_API_KEY'}, {env:{ANTHROPIC_API_KEY:SECRET}}],
      [{loggedIn:true, authMethod:'oauth_token', apiProvider:'firstParty'}, {env:{ANTHROPIC_AUTH_TOKEN:SECRET}}]])
    assert.equal((await check(t, {status, settings, ...options})).result.signedIn, true, JSON.stringify(status));
  // The cloud helpers never take a plan login's place, and an empty helper is none.
  for (const other of [{awsAuthRefresh:'synthetic refresh'}, {gcpAuthRefresh:'synthetic gcp'}, {apiKeyHelper:'  '}])
    assert.equal((await check(t, {settings:other})).result.signedIn, true, JSON.stringify(other));
});

// beta.9 recheck (Codex, RMSG-b93c3317): within one Start every reading of Claude Code's sign-in after the first is held to
// who pays as the first reading found it (claudePayerBinding): the same sign-in, the same credential source, and the same
// account and organization where the status names them. Two Pro accounts of different people share every other field. The
// account and organization are compared sealed, in memory, and reach no result.
const payerA = {email:'payer-a@example.invalid', orgId:'0a0a0a0a-0000-4000-8000-00000000000a', orgName:'Synthetic Payer A',
  storedLoginOrganizationUuid:'0a0a0a0a-0000-4000-8000-0000000000aa'};
const payerB = {email:'payer-b@example.invalid', orgId:'0b0b0b0b-0000-4000-8000-00000000000b', orgName:'Synthetic Payer B',
  storedLoginOrganizationUuid:'0b0b0b0b-0000-4000-8000-0000000000bb'};
const payerValues = [...Object.values(payerA), ...Object.values(payerB)];
const proLogin = names => ({loggedIn:true, authMethod:'claude.ai', apiProvider:'firstParty', subscriptionType:'pro', ...names});
const consoleStatus = names => ({loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'/login managed key', ...names});
const helperStatus = names => ({loggedIn:true, authMethod:'api_key_helper', apiProvider:'firstParty', ...names});
const payerChanged = 'Since the first check at this Start, Claude Code reports another sign-in, another account or organization, or other credential ' +
  'settings or key helper commands, so someone else could pay for its use. Start again to check the sign-in Claude Code reports now and to confirm how ' +
  'its use is billed.';
const payerUnverified = 'The first check at this Start read which account and organization Claude Code signs in with, and a later check no longer ' +
  'names them, so SPIRALMESH cannot confirm who pays for Claude Code\'s use. Start again to check the sign-in Claude Code reports now and to confirm ' +
  'how its use is billed.';
// Two readings through one binding: the first binds it, and the second's result is returned. No identifier reaches either.
async function twoReadings(t, first, later, {choice = 'plan', payer = claudePayerBinding()} = {}) {
  const results = [];
  for (const options of [first, later]) {
    const {result} = await check(t, {choice, payer, ...options});
    for (const value of payerValues) assert.equal(JSON.stringify(result).includes(value), false, value);
    results.push(result);
  }
  assert.deepEqual([results[0].code, results[0].signedIn], [null, true], 'the first reading binds the payer');
  return results[1];
}

test('within one Start, a reading that names another account or organization is a changed sign-in, and one that no longer names them leaves who pays unverified', async t => {
  const pro = plan('pro');
  for (const [label, later, code] of [
      ['the same account and organization', proLogin(payerA), null],
      ['another account and organization on the same plan tier', proLogin(payerB), 'CLAUDE_SIGN_IN_CHANGED'],
      ['the same account and organization on another plan tier', proLogin({...payerA, subscriptionType:'max'}), 'CLAUDE_SIGN_IN_CHANGED'],
      ['another account in the same organization', proLogin({...payerA, email:payerB.email}), 'CLAUDE_SIGN_IN_CHANGED'],
      ['the same account in another organization', proLogin({...payerA, orgId:payerB.orgId}), 'CLAUDE_SIGN_IN_CHANGED'],
      ['another organization name', proLogin({...payerA, orgName:payerB.orgName}), 'CLAUDE_SIGN_IN_CHANGED'],
      ['another organization for the stored login', proLogin({...payerA, storedLoginOrganizationUuid:payerB.storedLoginOrganizationUuid}), 'CLAUDE_SIGN_IN_CHANGED'],
      ['an organization sign-in that settings now set', proLogin({...payerA, organizationSignInOrgId:payerB.orgId}), 'CLAUDE_SIGN_IN_CHANGED'],
      ['another account, with the organization no longer named', proLogin({email:payerB.email}), 'CLAUDE_SIGN_IN_CHANGED'],
      ['no account or organization', proLogin({}), 'CLAUDE_PAYER_UNVERIFIED'],
      ['no account or organization, each reported as null', proLogin({email:null, orgId:null, orgName:null}), 'CLAUDE_PAYER_UNVERIFIED'],
      ['the same account with its organization id no longer named', proLogin({...payerA, orgId:null}), 'CLAUDE_PAYER_UNVERIFIED'],
      ['the same organization with an empty e-mail', proLogin({...payerA, email:''}), 'CLAUDE_PAYER_UNVERIFIED']]) {
    const result = await twoReadings(t, {status:proLogin(payerA)}, {status:later});
    // A refusal still names the sign-in the reading reported.
    const reported = plan(later.subscriptionType);
    if (code === null) assert.deepEqual([result.code, result.signedIn, result.signIn], [null, true, pro], label);
    else assert.deepEqual([result.code, result.signedIn, result.signIn, result.detail],
      [code, false, reported, code === 'CLAUDE_SIGN_IN_CHANGED' ? payerChanged : payerUnverified], label);
  }
  // A saved Console login names its account and organization the same way.
  assert.equal((await twoReadings(t, {status:consoleStatus(payerA)}, {status:consoleStatus(payerB)}, {choice:'other'})).code, 'CLAUDE_SIGN_IN_CHANGED');
  assert.equal((await twoReadings(t, {status:consoleStatus(payerA)}, {status:consoleStatus({})}, {choice:'other'})).code, 'CLAUDE_PAYER_UNVERIFIED');
  assert.equal((await twoReadings(t, {status:consoleStatus(payerA)}, {status:consoleStatus(payerA)}, {choice:'other'})).signedIn, true);
});

test('within one Start, another way of signing in or another credential source is a changed sign-in; a sign-in that names no account is held to its source', async t => {
  for (const [label, first, later, code] of [
      // Codex's HTTP case: a key helper the first check found, then a saved Console login.
      ['a key helper, then a saved Console login', {status:helperStatus({}), settings:{apiKeyHelper:'synthetic helper a'}}, {status:consoleStatus({})},
        'CLAUDE_SIGN_IN_CHANGED'],
      ['a saved Console login, then a key helper', {status:consoleStatus(payerA)}, {status:helperStatus({}), settings:{apiKeyHelper:'synthetic helper a'}},
        'CLAUDE_SIGN_IN_CHANGED'],
      ['another key helper command', {status:helperStatus({}), settings:{apiKeyHelper:'synthetic helper a'}},
        {status:helperStatus({}), settings:{apiKeyHelper:'synthetic helper b'}}, 'CLAUDE_SIGN_IN_CHANGED'],
      ['an API key set outside SPIRALMESH replaced by another', {status:{loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'ANTHROPIC_API_KEY'},
        env:{ANTHROPIC_API_KEY:SECRET}}, {status:{loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'ANTHROPIC_API_KEY'},
        env:{ANTHROPIC_API_KEY:SECRET + '-other'}}, 'CLAUDE_SIGN_IN_CHANGED'],
      ['a key helper whose status names an account it did not name before', {status:helperStatus({}), settings:{apiKeyHelper:'synthetic helper a'}},
        {status:helperStatus({email:payerA.email}), settings:{apiKeyHelper:'synthetic helper a'}}, 'CLAUDE_SIGN_IN_CHANGED'],
      ['the same key helper command', {status:helperStatus({}), settings:{apiKeyHelper:'synthetic helper a'}},
        {status:helperStatus({}), settings:{apiKeyHelper:'synthetic helper a'}}, null]]) {
    const result = await twoReadings(t, first, later, {choice:'other'});
    assert.deepEqual([result.code, result.signedIn], code === null ? [null, true] : [code, false], label);
    if (code) assert.equal(result.detail, payerChanged, label);
  }
  // The typed key, unchanged, at every reading of the Start.
  const typed = {status:{loggedIn:true, authMethod:'api_key', apiProvider:'firstParty', apiKeySource:'ANTHROPIC_API_KEY'}, key:SECRET};
  assert.equal((await twoReadings(t, typed, typed, {choice:'api_key'})).signedIn, true);
});

test('a payer binding is one Start\'s own: a check outside a Start is not held to it, a new Start binds anew, and it keeps no identifier', async t => {
  // The setup page's check, and a check given no binding, read each sign-in as it is.
  for (const status of [proLogin(payerA), proLogin(payerB), proLogin({})]) assert.equal((await check(t, {status, choice:'plan'})).result.signedIn, true);
  // A Start refused for another payer binds nothing for the next Start: that Start's own binding takes the new payer.
  const refused = claudePayerBinding();
  assert.equal((await twoReadings(t, {status:proLogin(payerA)}, {status:proLogin(payerB)}, {payer:refused})).code, 'CLAUDE_SIGN_IN_CHANGED');
  assert.equal((await twoReadings(t, {status:proLogin(payerB)}, {status:proLogin(payerB)})).signedIn, true);
  // A reading that refuses before it reports a sign-in leaves the binding as it was.
  const payer = claudePayerBinding();
  assert.equal((await check(t, {status:'not json', payer})).result.code, 'CLAUDE_STATUS_UNREADABLE');
  assert.equal((await check(t, {status:proLogin(payerA), choice:'plan', payer})).result.signedIn, true);
  assert.equal((await check(t, {status:proLogin(payerB), choice:'plan', payer})).result.code, 'CLAUDE_SIGN_IN_CHANGED');
  // Nothing of a binding can be read back: no identifier, and no plain hash of one, in what it holds or seals.
  assert.deepEqual([JSON.stringify(payer), Object.keys(payer).sort(), Object.isFrozen(payer), isClaudePayerBinding(payer)],
    ['{}', ['admit', 'holds', 'identify'], true, true]);
  const sealed = payer.identify(proLogin(payerA)), again = claudePayerBinding().identify(proLogin(payerA));
  const plainHashes = payerValues.flatMap(value => ['hex', 'base64'].flatMap(encoding => [value, JSON.stringify(value)].map(text =>
    createHash('sha256').update(text).digest(encoding))));
  assert.equal(sealed.filter(value => value !== null).length, 4, 'e-mail, organization id and name, and the stored login\'s organization');
  for (const value of sealed.filter(value => value !== null))
    assert.equal([...payerValues, ...plainHashes].some(text => value.includes(text) || text.includes(value)), false);
  assert.equal(sealed.some((value, index) => value !== null && value === again[index]), false, 'each binding seals with its own key');
  // Only a binding claudePayerBinding made is one.
  for (const forged of [{}, {identify() { return []; }, admit() { return null; }, holds() { return true; }}, 'payer'])
    await assert.rejects(inspectClaude({payer:forged, executable:async () => { throw Error('not reached'); }}), TypeError);
});

test('every readiness refusal code above has its own test', () => {
  assert.deepEqual([...seen].sort(), [...claudeReadinessCodes].sort());
});

test('a sign-in record is exact: only the fields and values its way, provider and tier make', () => {
  const record = claudeSignIn('claude_login', 'firstParty', 'max');
  assert.deepEqual(record, {kind:'plan', via:'claude_login', provider:'firstParty', billing:'plan', biller:'anthropic', plan:'max'});
  for (const forged of [{...record, kind:'api_key'}, {...record, billing:'per_use'}, {...record, biller:'aws'}, {...record, plan:'starter'},
      {...record, extra:1}, {...record, provider:'bedrock'}, {kind:'plan', via:'claude_login', provider:'firstParty', billing:'plan', biller:'anthropic'},
      {...claudeSignIn('third_party', 'bedrock'), plan:'max'}, {...claudeSignIn('bearer_token', 'firstParty'), biller:'anthropic'}, null, [], 'plan'])
    assert.equal(validClaudeSignIn(forged), false, JSON.stringify(forged));
  assert.equal(claudeSignIn('third_party', 'firstParty'), null);
  assert.equal(claudeSignIn('api_key_env', 'bedrock'), null);
  assert.equal(claudeSignIn('nothing', 'firstParty'), null);
  assert.equal(claudeSignIn('key_helper', 'firstParty', 'max'), null);
});
