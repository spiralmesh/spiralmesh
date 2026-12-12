// beta.10 phase 1, item 1: Claude Code on Amazon Bedrock and on its Mantle endpoint is accepted (beta.9 refused both with
// CLAUDE_PROVIDER_UNVERIFIED). Its served model ids come from src/native-claude-contract.js, Bedrock's under every region
// prefix of Claude Code 2.1.332; its name says it has not been seen in a real run wherever it is named; and within one Start a
// change of AWS profile, region or provider settings is a changed sign-in: in SPIRALMESH's environment, in the env block or
// the helper commands of Claude Code's user settings, or in the AWS shared config and credentials files, which SPIRALMESH
// stamps with a keyed hash of their bytes made with the Start's own key (beta.10 phase 1 review); and an AWS shared file
// named by a path that is not a full path is refused. Through the product's own check, payer binding, supervisor and Start, with made-up status output,
// a stand-in client and an inert launch: no Claude Code, AWS, network or provider is used, and every value is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { rcExample, recoveryService } from '../src/source-recovery-service.js';
import { claudeAwsSettingsFiles, claudePayerBinding, inspectClaude } from '../src/native-claude-setup.js';
import { superviseClaude } from '../src/native-claude.js';
import { claudeModel, claudeProvider, claudeSignIn, claudeSignInLabel, claudeSignInRule, claudeUnseenProviders, servesClaudeModel }
  from '../src/native-claude-contract.js';
import { claudeDestination } from '../src/jobs.js';
import { LOCAL_MODEL_DIGEST } from '../src/adapters/local-project.js';
import { PERSON, setup } from './job_helpers.js';

const status = provider => ({ loggedIn: true, authMethod: 'third_party', apiProvider: provider });
const changed = 'Since the first check at this Start, Claude Code reports another sign-in, another account or organization, or other credential ' +
  'settings or key helper commands, so someone else could pay for its use. Start again to check the sign-in Claude Code reports now and to confirm how ' +
  'its use is billed.';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-b10p1-aws-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// A home folder with AWS shared config and credentials files in it, as the AWS SDK finds them from USERPROFILE.
function awsHome(t) {
  const home = temp(t);
  fs.mkdirSync(path.join(home, '.aws'));
  fs.writeFileSync(path.join(home, '.aws', 'config'), '[profile synthetic-a]\nregion = eu-west-1\n');
  fs.writeFileSync(path.join(home, '.aws', 'credentials'), '[synthetic-a]\naws_access_key_id = SYNTHETICKEYID0123\n');
  return home;
}
// One reading of the product's check through a payer binding: the status output, SPIRALMESH's environment and Claude Code's
// user settings are given; everything else is the product's own.
async function reading(t, payer, { provider = 'bedrock', env = {}, settings, choice = 'other' } = {}) {
  const dir = temp(t);
  const settingsFile = path.join(dir, 'settings.json');
  if (settings) fs.writeFileSync(settingsFile, JSON.stringify(settings));
  return inspectClaude({ choice, payer, env, settingsFile, workRoot: dir, executable: async () => 'inert-client.exe',
    run: async () => ({ code: 0, stdout: JSON.stringify(status(provider)) }) });
}

test('the AWS shared files are where the session\'s AWS SDK would find them', () => {
  const home = path.resolve('synthetic-home');
  assert.deepEqual(claudeAwsSettingsFiles({}, home), [path.join(home, '.aws', 'config'), path.join(home, '.aws', 'credentials')]);
  assert.deepEqual(claudeAwsSettingsFiles({ USERPROFILE: path.join(home, 'u') }, home),
    [path.join(home, 'u', '.aws', 'config'), path.join(home, 'u', '.aws', 'credentials')]);
  assert.deepEqual(claudeAwsSettingsFiles({ HOME: path.join(home, 'h'), USERPROFILE: path.join(home, 'u') }, home),
    [path.join(home, 'h', '.aws', 'config'), path.join(home, 'h', '.aws', 'credentials')]);
  assert.deepEqual(claudeAwsSettingsFiles({ USERPROFILE: path.join(home, 'u'), AWS_CONFIG_FILE: path.join(home, 'c', 'config'),
    AWS_SHARED_CREDENTIALS_FILE: '~/creds' }, home), [path.join(home, 'c', 'config'), path.join(home, 'u', 'creds')]);
  assert.deepEqual(claudeAwsSettingsFiles({ HOME: '', AWS_CONFIG_FILE: '' }, home), [path.join(home, '.aws', 'config'), path.join(home, '.aws', 'credentials')]);
  // beta.10 phase 1 review: a path that is not a full path is left as it is, never resolved against SPIRALMESH's own folder
  // (the check refuses it, below).
  const notFull = ['synthetic-config', path.join('..', 'synthetic-credentials')];
  assert.deepEqual(claudeAwsSettingsFiles({ USERPROFILE: path.join(home, 'u'), AWS_CONFIG_FILE: notFull[0], AWS_SHARED_CREDENTIALS_FILE: notFull[1] }, home),
    notFull);
  if (process.platform === 'win32')
    assert.deepEqual(claudeAwsSettingsFiles({ AWS_CONFIG_FILE: '\\synthetic\\config', AWS_SHARED_CREDENTIALS_FILE: 'C:synthetic-credentials' }, home),
      ['\\synthetic\\config', 'C:synthetic-credentials']);
});

test('within one Start, a change of AWS profile, region or provider settings is a changed sign-in; the same settings are not', async t => {
  const home = awsHome(t);
  const base = { USERPROFILE: home, CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'synthetic-a', AWS_REGION: 'eu-west-1' };
  const later = [
    ['another AWS profile', { env: { ...base, AWS_PROFILE: 'synthetic-b' } }],
    ['another default AWS profile', { env: { ...base, AWS_DEFAULT_PROFILE: 'synthetic-b' } }],
    ['another AWS region', { env: { ...base, AWS_REGION: 'us-east-1' } }],
    ['another default AWS region', { env: { ...base, AWS_DEFAULT_REGION: 'us-east-1' } }],
    ['a Bedrock region prefix', { env: { ...base, ANTHROPIC_BEDROCK_REGION_PREFIX: 'global' } }],
    ['a Bedrock endpoint of the provider\'s own', { env: { ...base, ANTHROPIC_BEDROCK_BASE_URL: 'https://bedrock-runtime.eu-west-1.amazonaws.com' } }],
    ['another AWS config file', { env: { ...base, AWS_CONFIG_FILE: path.join(home, 'synthetic-config') } }],
    ['AWS keys in the environment', { env: { ...base, AWS_ACCESS_KEY_ID: 'SYNTHETICKEYID0123', AWS_SECRET_ACCESS_KEY: 'synthetic-secret-0123' } }],
    ['a Bedrock bearer token', { env: { ...base, AWS_BEARER_TOKEN_BEDROCK: 'synthetic-bearer-0123' } }],
    ['a region in Claude Code\'s user settings', { env: base, settings: { env: { AWS_REGION: 'us-east-1' } } }],
    ['an AWS credential refresh command', { env: base, settings: { awsAuthRefresh: 'synthetic refresh' } }],
    ['an AWS credential export command', { env: base, settings: { awsCredentialExport: 'synthetic export' } }],
    ['Mantle in place of Bedrock', { env: { ...base, CLAUDE_CODE_USE_MANTLE: '1' }, provider: 'mantle' }],
  ];
  for (const [label, options] of later) {
    const payer = claudePayerBinding();
    const first = await reading(t, payer, { env: base });
    assert.deepEqual([first.result.code, first.result.signedIn], [null, true], label);
    const second = await reading(t, payer, options);
    assert.deepEqual([second.result.code, second.result.detail, second.result.signedIn], ['CLAUDE_SIGN_IN_CHANGED', changed, false], label);
    // Outside a Start the same setup is read as it is.
    assert.equal((await reading(t, null, options)).result.signedIn, true, label);
  }
  // The control: the same settings at every reading of one Start.
  const payer = claudePayerBinding();
  for (let i = 0; i < 3; i++) assert.deepEqual((await reading(t, payer, { env: base, settings: { awsAuthRefresh: 'synthetic refresh' } })).result.code, null);
});

test('within one Start, an edit, replacement or removal of the AWS shared config or credentials file is a changed sign-in, for each sign-in AWS bills', async t => {
  const config = home => path.join(home, '.aws', 'config'), credentials = home => path.join(home, '.aws', 'credentials');
  // before prepares the files ahead of the first reading; after makes the change between the two readings.
  const edits = [
    ['the profile\'s region edited in the config file', {after: home => fs.appendFileSync(config(home), 'region = us-east-1\n')}],
    // The same length as before: only the last write time and the bytes differ.
    ['the credentials file rewritten', {after: home => fs.writeFileSync(credentials(home), '[synthetic-a]\naws_access_key_id = SYNTHETICKEYID9999\n')}],
    ['the config file replaced by a copy', {after: home => { const text = fs.readFileSync(config(home));
      fs.writeFileSync(config(home) + '.new', text); fs.rmSync(config(home)); fs.renameSync(config(home) + '.new', config(home)); }}],
    ['the credentials file removed', {after: home => fs.rmSync(credentials(home))}],
    ['a credentials file written where there was none', {before: home => fs.rmSync(credentials(home)),
      after: home => fs.writeFileSync(credentials(home), '[synthetic-a]\n')}],
  ];
  for (const provider of ['bedrock', 'mantle', 'anthropicAws']) for (const [label, {before, after}] of edits) {
    const home = awsHome(t);
    const env = { USERPROFILE: home, AWS_PROFILE: 'synthetic-a' };
    before?.(home);
    const payer = claudePayerBinding();
    assert.equal((await reading(t, payer, { provider, env })).result.code, null, provider + ': ' + label);
    // No wait for the clock's step (beta.10 phase 1 review): the keyed hash of the bytes shows an edit in place at once.
    after(home);
    const second = await reading(t, payer, { provider, env });
    assert.deepEqual([second.result.code, second.result.signedIn], ['CLAUDE_SIGN_IN_CHANGED', false], provider + ': ' + label);
  }
  // The control: nothing changed between three readings.
  const home = awsHome(t);
  const payer = claudePayerBinding();
  for (let i = 0; i < 3; i++) assert.equal((await reading(t, payer, { env: { USERPROFILE: home } })).result.code, null);
  // A sign-in another company bills does not depend on those files, so an edit of them changes nothing there.
  const vertexHome = awsHome(t);
  const vertexPayer = claudePayerBinding();
  assert.equal((await reading(t, vertexPayer, { provider: 'vertex', env: { USERPROFILE: vertexHome } })).result.code, null);
  fs.appendFileSync(path.join(vertexHome, '.aws', 'config'), 'region = us-east-1\n');
  assert.equal((await reading(t, vertexPayer, { provider: 'vertex', env: { USERPROFILE: vertexHome } })).result.code, null);
});

// beta.10 phase 1 review: within a Start whose sign-in AWS bills, the payer binding reads both files into a keyed hash made
// with its own key, so that a change the files' times cannot show still shows. Outside a Start, and for a sign-in another
// company bills, neither file is opened, and no byte of either reaches an answer, an environment or the binding's view.
test('the AWS shared files are read only within a Start, for a sign-in AWS bills, and only into a keyed hash that nothing else gets', async t => {
  const canary = 'canary-b10p1-aws-bytes-3e91c04d7b25';
  const home = awsHome(t);
  fs.appendFileSync(path.join(home, '.aws', 'credentials'), 'aws_secret_access_key = ' + canary + '\n');
  const files = claudeAwsSettingsFiles({ USERPROFILE: home });
  const settings = { env: { AWS_PROFILE: 'synthetic-a' } };
  const opened = [];
  const original = { readFileSync: fs.readFileSync, openSync: fs.openSync, createReadStream: fs.createReadStream };
  const watch = name => function (file, ...rest) { opened.push(String(file)); return original[name].call(this, file, ...rest); };
  const awsOpened = () => opened.filter(file => files.some(aws => path.resolve(file) === path.resolve(aws))).length;
  const answers = [], payers = [];
  for (const name of Object.keys(original)) fs[name] = watch(name);
  syncBuiltinESMExports();
  try {
    for (const provider of ['bedrock', 'mantle', 'anthropicAws']) answers.push(await reading(t, null, { provider, env: { USERPROFILE: home }, settings }));
    const vertex = claudePayerBinding();
    for (let i = 0; i < 2; i++) answers.push(await reading(t, vertex, { provider: 'vertex', env: { USERPROFILE: home }, settings }));
    assert.ok(opened.length > 0, 'the watch saw the check read its own files');
    assert.equal(awsOpened(), 0);
    for (const provider of ['bedrock', 'mantle', 'anthropicAws']) {
      const payer = claudePayerBinding();
      payers.push(payer);
      for (let i = 0; i < 2; i++) answers.push(await reading(t, payer, { provider, env: { USERPROFILE: home }, settings }));
    }
    // Each reading of each of those Starts opens each file once, for the keyed hash.
    assert.equal(awsOpened(), 3 * 2 * files.length);
  } finally {
    Object.assign(fs, original);
    syncBuiltinESMExports();
  }
  for (const answer of answers) {
    assert.equal(answer.result.code, null);
    assert.equal(JSON.stringify([answer.result, answer.env ?? null, answer.helpers ?? null]).includes(canary), false);
  }
  for (const payer of payers) assert.deepEqual([JSON.stringify(payer), Object.keys(payer).sort()], ['{}', ['admit', 'holds', 'identify']]);
});

// A last write time in whole seconds, which the file system keeps exactly, so that a row can put a file's time back; what the
// file system shows of a file; and the four fields the stamp takes from it besides the keyed hash.
const FIXED = 1764892800;
const setTime = (file, at = FIXED) => fs.utimesSync(file, at, at);
const statOf = file => { const s = fs.statSync(file, { bigint: true }); return { dev: s.dev, ino: s.ino, size: s.size, mtimeNs: s.mtimeNs }; };
const fields = ['dev', 'ino', 'size', 'mtimeNs'];

test('within one Start, a change of an AWS shared file that its times cannot show is a changed sign-in: its bytes, size, file id and time each count', async t => {
  const config = home => path.join(home, '.aws', 'config'), credentials = home => path.join(home, '.aws', 'credentials');
  // Each row changes one file between the two readings, and names what the file system then shows unchanged of that file.
  const rows = [
    ['the credentials file rewritten in place with the same size, its time put back', credentials, ['dev', 'ino', 'size', 'mtimeNs'], home => {
      fs.writeFileSync(credentials(home), '[synthetic-a]\naws_access_key_id = SYNTHETICKEYID9999\n'); setTime(credentials(home)); }],
    ['the config file rewritten in place with another size, its time put back', config, ['dev', 'ino', 'mtimeNs'], home => {
      fs.writeFileSync(config(home), '[profile synthetic-a]\nregion = us-east-1\n\n'); setTime(config(home)); }],
    ['the config file replaced by a renamed copy of the same bytes and time', config, ['dev', 'size', 'mtimeNs'], home => {
      fs.writeFileSync(config(home) + '.new', fs.readFileSync(config(home))); setTime(config(home) + '.new');
      fs.rmSync(config(home)); fs.renameSync(config(home) + '.new', config(home)); }],
    ['the credentials file written again in place with the same bytes at another time', credentials, ['dev', 'ino', 'size'], home => {
      fs.writeFileSync(credentials(home), fs.readFileSync(credentials(home))); setTime(credentials(home), FIXED + 60); }],
  ];
  for (const provider of ['bedrock', 'mantle', 'anthropicAws']) for (const [label, file, same, change] of rows) {
    const home = awsHome(t);
    setTime(config(home)); setTime(credentials(home));
    const env = { USERPROFILE: home, AWS_PROFILE: 'synthetic-a' };
    const payer = claudePayerBinding();
    assert.equal((await reading(t, payer, { provider, env })).result.code, null, provider + ': ' + label);
    const before = statOf(file(home));
    change(home);
    const after = statOf(file(home));
    // The row shows what it says: exactly the named fields are unchanged.
    assert.deepEqual(fields.filter(field => before[field] === after[field]), same, provider + ': ' + label);
    const second = await reading(t, payer, { provider, env });
    assert.deepEqual([second.result.code, second.result.signedIn], ['CLAUDE_SIGN_IN_CHANGED', false], provider + ': ' + label);
  }
});

test('within one Start, an AWS shared file whose bytes cannot be read still counts by its size, and one that cannot be looked at is not taken for no file', async t => {
  const config = home => path.join(home, '.aws', 'config');
  const original = { openSync: fs.openSync, statSync: fs.statSync };
  let busy = null, denied = null;
  // Stand-ins: another program holds the file, so its bytes cannot be read; or the account may not look at it at all.
  fs.openSync = function (file, ...rest) {
    if (busy && path.resolve(String(file)) === busy) throw Object.assign(Error('stand-in: the file is in use'), { code: 'EBUSY' });
    return original.openSync.call(this, file, ...rest);
  };
  fs.statSync = function (file, ...rest) {
    if (denied && path.resolve(String(file)) === denied) throw Object.assign(Error('stand-in: not permitted'), { code: 'EPERM' });
    return original.statSync.call(this, file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    for (const provider of ['bedrock', 'mantle', 'anthropicAws']) {
      // Unreadable at both readings; between them rewritten in place with another size, its time put back.
      const home = awsHome(t);
      setTime(config(home));
      const env = { USERPROFILE: home, AWS_PROFILE: 'synthetic-a' };
      const payer = claudePayerBinding();
      busy = path.resolve(config(home));
      assert.equal((await reading(t, payer, { provider, env })).result.code, null, provider);
      busy = null;
      const before = statOf(config(home));
      fs.writeFileSync(config(home), '[profile synthetic-a]\nregion = us-east-1\n\n');
      setTime(config(home));
      assert.deepEqual(fields.filter(field => before[field] === statOf(config(home))[field]), ['dev', 'ino', 'mtimeNs'], provider);
      busy = path.resolve(config(home));
      const second = await reading(t, payer, { provider, env });
      assert.deepEqual([second.result.code, second.result.signedIn], ['CLAUDE_SIGN_IN_CHANGED', false], provider);
      // The control: unreadable and unchanged at every reading, it does not stop a Start.
      const still = claudePayerBinding();
      for (let i = 0; i < 2; i++) assert.equal((await reading(t, still, { provider, env })).result.code, null, provider);
      busy = null;
      // No file at the first reading; at the second, a file there that the account may not look at.
      const absent = awsHome(t);
      fs.rmSync(config(absent));
      const absentEnv = { USERPROFILE: absent, AWS_PROFILE: 'synthetic-a' };
      const watched = claudePayerBinding();
      assert.equal((await reading(t, watched, { provider, env: absentEnv })).result.code, null, provider);
      denied = path.resolve(config(absent));
      const third = await reading(t, watched, { provider, env: absentEnv });
      denied = null;
      assert.deepEqual([third.result.code, third.result.signedIn], ['CLAUDE_SIGN_IN_CHANGED', false], provider);
    }
  } finally {
    Object.assign(fs, original);
    syncBuiltinESMExports();
  }
});

test('within one Start, the AWS shared files that the env block of Claude Code\'s user settings names are the ones stamped', async t => {
  for (const variable of ['AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE']) for (const provider of ['bedrock', 'mantle', 'anthropicAws']) {
    const home = awsHome(t), elsewhere = temp(t);
    const named = path.join(elsewhere, 'synthetic-' + variable.toLowerCase());
    fs.writeFileSync(named, '[synthetic-a]\nregion = eu-west-1\n');
    const env = { USERPROFILE: home, AWS_PROFILE: 'synthetic-a' }, settings = { env: { [variable]: named } };
    const label = provider + ': ' + variable;
    // An edit of the file that the settings name stops the launch.
    const payer = claudePayerBinding();
    assert.equal((await reading(t, payer, { provider, env, settings })).result.code, null, label);
    fs.appendFileSync(named, 'region = us-east-1\n');
    const second = await reading(t, payer, { provider, env, settings });
    assert.deepEqual([second.result.code, second.result.signedIn], ['CLAUDE_SIGN_IN_CHANGED', false], label);
    // An edit of the file in the home folder that the settings take the place of does not: the session would not read it.
    const replaced = path.join(home, '.aws', variable === 'AWS_CONFIG_FILE' ? 'config' : 'credentials');
    const control = claudePayerBinding();
    assert.equal((await reading(t, control, { provider, env, settings })).result.code, null, label);
    fs.appendFileSync(replaced, '[synthetic-b]\n');
    assert.equal((await reading(t, control, { provider, env, settings })).result.code, null, label);
  }
});

// beta.10 phase 1 review: an AWS shared file named by a path that is not a full path would be another file for the status
// call, the session and the stamp, so a sign-in that AWS bills is refused with it, at a Start and outside one.
const relativeDetail = (variable, where) => variable + ' is not set to a full path. SPIRALMESH checks Claude Code\'s sign-in from one folder and Claude ' +
  'Code\'s session runs in another, so each could read a different file, and SPIRALMESH could not confirm who pays for Claude Code\'s use. Set ' +
  variable + ' to the file\'s full path, one that starts with a drive letter or with ~/ for your home folder, in ' + where + ', then press Recheck setup.';
const inEnvironment = 'the Windows environment SPIRALMESH starts with', inSettings = 'the env block of Claude Code\'s user settings';

test('a sign-in that AWS bills is refused while an AWS shared file is named by a path that is not a full path, and that path is never looked at', async t => {
  const home = awsHome(t);
  const notFull = ['synthetic-aws-file', path.join('..', 'synthetic-aws-file'),
    ...(process.platform === 'win32' ? ['\\synthetic-aws-file', 'C:synthetic-aws-file'] : [])];
  const looked = [];
  const original = { statSync: fs.statSync, openSync: fs.openSync };
  const watch = name => function (file, ...rest) { looked.push(String(file)); return original[name].call(this, file, ...rest); };
  for (const name of Object.keys(original)) fs[name] = watch(name);
  syncBuiltinESMExports();
  try {
    for (const variable of ['AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE']) for (const value of notFull) for (const where of ['environment', 'settings'])
      for (const provider of ['bedrock', 'mantle', 'anthropicAws']) for (const payer of [claudePayerBinding(), null]) {
        const label = [variable, value, where, provider, payer ? 'Start' : 'setup'].join(' ');
        const { result } = await reading(t, payer, { provider, env: { USERPROFILE: home, ...(where === 'environment' ? { [variable]: value } : {}) },
          ...(where === 'settings' ? { settings: { env: { [variable]: value } } } : {}) });
        assert.deepEqual([result.code, result.detail, result.signedIn, result.signIn, result.variable], ['CLAUDE_AWS_FILE_RELATIVE',
          relativeDetail(variable, where === 'settings' ? inSettings : inEnvironment), false, claudeSignIn('third_party', provider), variable], label);
      }
  } finally {
    Object.assign(fs, original);
    syncBuiltinESMExports();
  }
  assert.ok(looked.length > 0, 'the watch saw the check look at files');
  assert.deepEqual(looked.filter(file => path.basename(file) === 'synthetic-aws-file'), []);
  // A full path and a path in the home folder pass; a sign-in that another company bills does not depend on those files.
  for (const value of [path.join(home, 'synthetic-aws-file'), '~/synthetic-aws-file'])
    assert.equal((await reading(t, claudePayerBinding(), { env: { USERPROFILE: home, AWS_CONFIG_FILE: value } })).result.code, null, value);
  for (const provider of ['vertex', 'foundry'])
    assert.equal((await reading(t, claudePayerBinding(), { provider, env: { USERPROFILE: home, AWS_CONFIG_FILE: 'synthetic-aws-file' } })).result.code, null, provider);
  // Within one Start, such a path where the first reading had a full one is a changed sign-in, named first.
  const payer = claudePayerBinding();
  assert.equal((await reading(t, payer, { env: { USERPROFILE: home, AWS_CONFIG_FILE: path.join(home, '.aws', 'config') } })).result.code, null);
  assert.equal((await reading(t, payer, { env: { USERPROFILE: home, AWS_CONFIG_FILE: 'synthetic-aws-file' } })).result.code, 'CLAUDE_SIGN_IN_CHANGED');
});

test('the sign-in is named as not seen in a real run in its label, readiness, mismatch and job page, and nowhere else', async t => {
  assert.deepEqual([...claudeUnseenProviders], ['bedrock', 'mantle']);
  const bedrock = claudeSignIn('third_party', 'bedrock'), mantle = claudeSignIn('third_party', 'mantle');
  assert.deepEqual([claudeSignInLabel(bedrock), claudeSignInLabel(mantle)], ['Amazon Bedrock (not seen in a real run)', 'Amazon Bedrock (Mantle, not seen in a real run)']);
  for (const provider of ['vertex', 'foundry', 'anthropicAws', 'anthropicGoogleCloud', 'gateway'])
    assert.equal(claudeSignInLabel(claudeSignIn('third_party', provider)).includes('real run'), false, provider);
  const card = { primaryProvider: claudeProvider, primarySignIn: claudeSignInRule };
  const launched = signIn => ({ events: [{ type: 'trial.native_launch_intent', data: { attemptId: 'a', signIn } }] });
  assert.match(claudeDestination(card, launched(bedrock)).route, /^Claude Code, signed in with Amazon Bedrock \(not seen in a real run\), as Claude Code reported/);
  const ready = await reading(t, null, { provider: 'mantle' });
  assert.match(ready.result.detail, /^Signed in with Amazon Bedrock \(Mantle, not seen in a real run\)\. .* This sign-in has not been seen in a real run: if Claude Code names its model there under an id this release does not expect, the attempt ends uncertain and the job holds\.$/);
  const mismatch = await reading(t, null, { provider: 'bedrock', choice: 'plan' });
  assert.match(mismatch.result.detail, /^Claude Code reports Amazon Bedrock \(not seen in a real run\), which does not match the sign-in chosen for it: your Claude plan\./);
  // The served ids: every region prefix for Bedrock, none for Mantle, and never each other's.
  for (const prefix of ['us', 'eu', 'apac', 'jp', 'au', 'us-gov', 'global']) {
    assert.equal(servesClaudeModel('bedrock', prefix + '.anthropic.' + claudeModel), true, prefix);
    assert.equal(servesClaudeModel('mantle', prefix + '.anthropic.' + claudeModel), false, prefix);
  }
  assert.deepEqual([servesClaudeModel('mantle', 'anthropic.' + claudeModel), servesClaudeModel('bedrock', 'anthropic.' + claudeModel),
    servesClaudeModel('bedrock', claudeModel), servesClaudeModel('firstParty', 'us.anthropic.' + claudeModel), servesClaudeModel('__proto__', claudeModel),
    servesClaudeModel('bedrock', undefined)], [true, false, false, false, false, false]);
});

// The product's Start as the server runs it, on a cloud card with the other-sign-in choice: a real engine and vault, the product's
// check through the Start's payer binding, the real supervisor and an inert launch. env is SPIRALMESH's own environment, and
// onStatus(n) runs inside the n-th status call (the Start's own check is the first, the supervisor's two readings follow).
async function productStart(t, { provider = 'bedrock', env = {}, onStatus } = {}) {
  const root = temp(t);
  const { engine } = setup();
  const backup = await engine.addConnection(PERSON, { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1',
    key: 'synthetic-backup-key-0123456789', capabilities: ['build'] });
  const reviewer = await engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com',
    key: 'synthetic-reviewer-key-0123456789', capabilities: ['review'] });
  engine.state.connections.l = { kind: 'ollama', capabilities: ['build'], baseUrl: 'http://127.0.0.1:' + (11433 + 1), model: 'article11:3.0',
    costBound: 'qualified_local', pin: { digest: LOCAL_MODEL_DIGEST }, localQualification: { format: 'spiralmesh.local-ollama.v1',
      model: 'article11:3.0', digest: LOCAL_MODEL_DIGEST, transport: 'docker-network-none', runtimeId: 'a'.repeat(64), tools: true } };
  const example = rcExample();
  const job = { project: { ...example, request: JSON.parse(example.files['spiralmesh-project.json']).changes[0].request }, revision: 1, inflight: 'a',
    autoContinue: true, allowedConnections: ['l'], attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }], events: [],
    recoveryTrial: { policy: 'rc-native-cloud-v1', controlledInterruption: false, primaryModel: claudeModel, primaryProvider: claudeProvider,
      primarySignIn: claudeSignInRule, primary: 'c', backup: backup.id, reviewer: reviewer.id } };
  engine.state.jobs.j = job;
  engine.view = () => ({ cloudRoute: { recoveryReady: true } });
  engine.terminalTask = () => ({ deadline: engine.clock() + 30 * 60 * 1000 });
  engine.receiveFilesystemInterruption = async () => {};
  const seen = { statusCalls: 0, records: [], launches: [] };
  engine.claimNativeTrialStart = async (id, attemptId, record) => {
    seen.records.push(record);
    job.events.push({ type: 'trial.native_launch_intent', data: { attemptId, ...record } });
  };
  const check = options => inspectClaude({ ...options, env, settingsFile: path.join(root, 'no-settings.json'), workRoot: root,
    executable: async () => 'inert-client.exe',
    run: async () => { const call = ++seen.statusCalls; await onStatus?.(call); return { code: 0, stdout: JSON.stringify(status(provider)) }; } });
  const attemptFiles = {
    prepare({ files }, validate) {
      validate?.();
      const directory = fs.mkdtempSync(path.join(root, 'attempt-'));
      for (const [name, text] of Object.entries(files)) {
        const file = path.join(directory, ...name.split('/'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
      return { directory, sealLaunch() {} };
    },
    observeSaved: () => ({ status: 'observed' }),
    async fenceAndCapture({ reconcile }) { await reconcile(); return { status: 'captured' }; } };
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'cfg');
  const service = recoveryService({ engine, attemptFiles, connectors: { leaseHeld: () => false }, environment: env,
    readiness: async (bounded, options) => {
      const inspected = await check({ choice: options.claudeSignIn, apiKey: options.apiKey, payer: options.payer });
      return { claude: inspected.result, claudeLaunch: { env: inspected.env, helpers: inspected.helpers }, local: { available: true },
        docker: { available: true }, review: { available: true } };
    },
    interactiveClaude: options => superviseClaude({ ...options, executable: async () => 'inert-client.exe', verify: check,
      openChannel: async () => ({ assignment: type => ({ type }), close() {} }),
      launch: ({ env: launchEnv, args }) => {
        // The hook binding holds the provider whose served ids the session start and the transcript audit accept.
        seen.launches.push({ env: { ...launchEnv }, settings: args[args.indexOf('--settings') + 1] });
        return { stop: async () => ({ writerStopped: true, writesSettled: true, commandsSettled: true }) };
      } }) });
  try {
    seen.outcome = await service.start(PERSON, 'j', { attemptId: 'a', expectedRevision: 1, controlledInterruption: false,
      claudeSignIn: 'other', claudeBilling: 'other' });
  } finally {
    await service.close();
    if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = configDir;
  }
  return seen;
}

test('through the product\'s Start, Bedrock and Mantle start once with their AWS settings, and a change of those settings stops the launch before its claim', async t => {
  for (const provider of ['bedrock', 'mantle']) {
    const home = awsHome(t);
    const env = { USERPROFILE: home, AWS_PROFILE: 'synthetic-a', AWS_REGION: 'eu-west-1', [provider === 'bedrock' ? 'CLAUDE_CODE_USE_BEDROCK' : 'CLAUDE_CODE_USE_MANTLE']: '1' };
    const started = await productStart(t, { provider, env });
    assert.deepEqual([started.outcome, started.statusCalls, started.records], [{ started: true, attemptId: 'a' }, 3,
      [{ signIn: claudeSignIn('third_party', provider), billingAcknowledged: 'other' }]], provider);
    assert.deepEqual(started.launches.map(({ env: launchEnv }) => [launchEnv.AWS_PROFILE, launchEnv.AWS_REGION, launchEnv.ANTHROPIC_API_KEY]),
      [['synthetic-a', 'eu-west-1', undefined]], provider);
    // An edit of the AWS config file during the supervisor's first reading, before the launch claim: nothing is claimed or launched.
    const editHome = awsHome(t);
    const edited = await productStart(t, { provider, env: { ...env, USERPROFILE: editHome }, onStatus: async call => {
      if (call !== 2) return;
      await new Promise(resolve => setTimeout(resolve, 20));
      fs.appendFileSync(path.join(editHome, '.aws', 'config'), 'region = us-east-1\n');
    } });
    assert.deepEqual([edited.outcome.payload?.error, edited.statusCalls, edited.records, edited.launches], ['CLAUDE_SIGN_IN_CHANGED', 2, [], []], provider);
  }
});

test('through the product\'s Start, an AWS shared file named by a path that is not a full path is refused before any claim or launch', async t => {
  for (const provider of ['bedrock', 'mantle']) {
    const home = awsHome(t);
    const env = { USERPROFILE: home, AWS_PROFILE: 'synthetic-a', AWS_REGION: 'eu-west-1', AWS_SHARED_CREDENTIALS_FILE: 'synthetic-credentials',
      [provider === 'bedrock' ? 'CLAUDE_CODE_USE_BEDROCK' : 'CLAUDE_CODE_USE_MANTLE']: '1' };
    const refused = await productStart(t, { provider, env });
    assert.deepEqual([refused.outcome, refused.statusCalls, refused.records, refused.launches], [{ __status: 409, payload: {
      error: 'CLAUDE_AWS_FILE_RELATIVE', detail: relativeDetail('AWS_SHARED_CREDENTIALS_FILE', inEnvironment) } }, 1, [], []], provider);
  }
});
