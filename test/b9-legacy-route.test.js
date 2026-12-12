// beta.9 review, finding 5 at the server: Agree and start on a Claude Code card made before the sign-in choice is held to
// the exact rule that card was approved with (src/source-recovery-service.js claudeEarlierCardRefusal) before any consent
// is recorded, as its Start holds it: the variables in SPIRALMESH's own environment before Claude Code is checked, and the
// sign-in Claude Code reports once it is checked. Claude Code is a stand-in: module hooks put a made-up status command and
// client behind the real readiness rules for the server, so the real client is never run or asked for its sign-in. This
// workspace has no recovery service, so a route check that passes ends at RECOVERY_SCOPE before any consent or Start. The
// keys and values are made up; the ten variables are cleared in this test process and restored after it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'spiralmesh-b9-legacy-route-')));
const variables = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_GATEWAY', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST'];
const kept = Object.fromEntries(variables.filter(name => Object.hasOwn(process.env, name)).map(name => [name, process.env[name]]));
for (const name of variables) delete process.env[name];

// claude auth status as the stand-in client reports it: whatever this test sets, from an empty environment.
let reported = null;
const checks = [];
const src = new URL('../src/', import.meta.url).href;
const setup = await import(new URL('native-claude-setup.js', src).href);
globalThis.__b9LegacyRouteCheck = options => {
  checks.push({ choice: options.choice ?? null, apiKey: options.apiKey ?? null });
  return setup.claudeReadiness({ ...options, env: {}, settingsFile: path.join(scratch, 'no-claude-settings.json'), workRoot: scratch,
    executable: async () => 'stand-in-claude',
    run: async (exe, args) => {
      assert.deepEqual([exe, args], ['stand-in-claude', ['auth', 'status']]);
      return { code: reported.loggedIn ? 0 : 1, stdout: JSON.stringify(reported) };
    } });
};
const wrapped = new URL('native-claude-setup.js', src).href;
const wrapper = 'data:text/javascript,' + encodeURIComponent('export * from ' + JSON.stringify(wrapped) + ';\n' +
  'export const claudeReadiness=globalThis.__b9LegacyRouteCheck;');
registerHooks({ resolve(specifier, context, next) {
  const found = next(specifier, context);
  return context.parentURL?.startsWith(src) && found.url === wrapped ? { url: wrapper, shortCircuit: true } : found;
} });
const { createApp } = await import(new URL('server.js', src).href);
const { IMAGE } = await import(new URL('project-command.js', src).href);
const { developerSource } = await import(new URL('project-router-v2.js', src).href);
const { FAKE_KEY } = await import('./job_helpers.js');

const host = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const hasImage = spawnSync('docker', ['--host', host, 'image', 'inspect', IMAGE], { stdio: 'ignore', windowsHide: true, timeout: 5000 }).status === 0;
const docker = { skip: !hasImage && 'Pinned project-test image unavailable' };

const rule = 'This job\'s card was approved before the sign-in choice, for Claude Code signed in with a claude.ai login on an individual Claude plan (Pro, Max or Ultra), connected directly to Anthropic, with none of the ten sign-in and routing variables that release refused (docs/SOURCE_RECOVERY.md lists them) set in the Windows environment SPIRALMESH starts with.';
const newCard = 'To use another sign-in, start a new job: its new card lets you choose how Claude Code signs in.';
const earlier = detail => ({ error: 'CLAUDE_INDIVIDUAL_PLAN_REQUIRED', detail });
const reportedRefusal = label => earlier(rule + ' Claude Code reports ' + label + '. Sign in to Claude Code that way, then start again. ' + newCard);
const variableRefusal = name => earlier(rule + ' ' + name + ' is set in that environment. Remove it, restart SPIRALMESH and start again. ' + newCard);
const notStarted = { error: 'RECOVERY_SCOPE', detail: 'Select and qualify the recovery workers before starting.' };
const status = (authMethod, extra = {}) => ({ loggedIn: true, apiProvider: 'firstParty', authMethod, ...extra });

const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js'], commands: [['node', 'test/index.js']],
  changes: [{ request: 'Export the sum of two inputs.', examples: ['Adding two and three returns five.'] }] };
const project = { files: { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': 'module.exports=(a,b)=>a-b;\n',
  'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);" }, request: manifest.changes[0].request };
async function cloudDraft(engine, sid) {
  const primary = await engine.addConnection(sid, { kind: 'manual', label: 'Claude Code terminal (MCP)', capabilities: ['build'] });
  const replacement = await engine.addConnection(sid, { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1', key: FAKE_KEY + '-openai', capabilities: ['build'] });
  const reviewer = await engine.addConnection(sid, { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', key: FAKE_KEY + '-anthropic', capabilities: ['review'] });
  const source = developerSource(project);
  const spec = { projectId: 'static-project-repair', project, builder: primary.id, checker: reviewer.id, backups: [replacement.id], autoContinue: true,
    recoveryTrial: 'rc-native-cloud-v1', approvedCheck: { request: project.request, command: source.acceptance.command, filesDigest: source.baselineDigest },
    caps: { maxCalls: 5, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 1 } };
  return { spec, ...(await engine.createJob(sid, spec)) };
}

test('over HTTP, Agree and start on a card stored before the choice is held to its exact rule before any consent, as its Start is', docker, async t => {
  t.after(() => {
    for (const name of variables) delete process.env[name];
    Object.assign(process.env, kept);
    rmSync(scratch, { recursive: true, force: true });
  });
  const app = await createApp({ demo: true, log: () => {} });
  t.after(() => app.close());
  const { url, launchUrl } = await app.listen(0);
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const sid = 'synthetic-session-' + Date.now();
  app.sessions.add(sid);
  // A draft that a release before the choice stored names no sign-in rule; revising it in this release keeps that.
  const draft = await cloudDraft(app.engine, sid);
  delete app.engine.state.jobs[draft.job.id].recoveryTrial.primarySignIn;
  const legacy = await app.engine.reviseDraft(sid, draft.job.id, { ...draft.spec, expectedRevision: draft.job.revision });
  assert.equal(Object.hasOwn(legacy.job.recoveryTrial, 'primarySignIn'), false);
  let n = 0;
  const consent = async (job, card, extra) => {
    const response = await fetch(url + 'api/jobs/' + job.id + '/consent', { method: 'POST', headers: { cookie, 'content-type': 'application/json',
      'idempotency-key': 'b9-legacy-route-' + (++n) + '-' + Date.now() }, body: JSON.stringify({ cardDigest: card.digest, expectedRevision: job.revision,
      startNative: true, ...extra }) });
    return { status: response.status, body: await response.json() };
  };
  const earlierStart = { subscriptionOnlyConfirmed: true };
  const attempt = async (state, environment = {}) => {
    reported = state;
    checks.length = 0;
    Object.assign(process.env, environment);
    try { return await consent(legacy.job, legacy.card, earlierStart); }
    finally { for (const name of Object.keys(environment)) delete process.env[name]; }
  };

  // A variable beta.8 refused, in SPIRALMESH's environment: refused before Claude Code is checked, naming the variable and
  // never its value.
  for (const name of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST']) {
    const refused = await attempt(status('claude.ai', { subscriptionType: 'pro' }), { [name]: 'synthetic-value-0805' });
    assert.deepEqual([refused.status, refused.body, checks.length], [409, variableRefusal(name), 0], name);
    assert.equal(JSON.stringify(refused.body).includes('synthetic-value-0805'), false);
  }
  // A sign-in beta.8 refused, as Claude Code reports it, also one the Claude plan check refuses as another kind.
  for (const [state, label] of [[status('claude.ai', { subscriptionType: 'team' }), 'a Claude plan (Team)'],
      [status('claude.ai', { subscriptionType: 'enterprise' }), 'a Claude plan (Enterprise)'],
      [status('claude.ai'), 'a Claude plan login that names no plan tier'],
      [status('api_key', { apiKeySource: '/login managed key' }), 'a Claude Console login'],
      [status('api_key_helper'), 'an API key helper']]) {
    const refused = await attempt(state);
    assert.deepEqual([refused.status, refused.body, checks], [409, reportedRefusal(label), [{ choice: 'plan', apiKey: null }]], label);
  }
  // A check that refused for another cause keeps its own code.
  const signedOut = await attempt({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' });
  assert.deepEqual([signedOut.status, signedOut.body.error], [409, 'CLAUDE_SIGN_IN_REQUIRED']);
  // The card's own sign-in passes the route check: here the workspace has no recovery service, so the request ends there.
  for (const tier of ['pro', 'max', 'ultra']) {
    const passed = await attempt(status('claude.ai', { subscriptionType: tier }));
    assert.deepEqual([passed.status, passed.body, checks.length], [409, notStarted, 1], tier);
  }
  assert.equal(app.engine.view(legacy.job.id).status, 'draft', 'nothing was consented');

  // A card made with the sign-in choice is left to its own rule: its Claude plan option takes a Team login.
  const choice = await cloudDraft(app.engine, sid);
  reported = status('claude.ai', { subscriptionType: 'team' });
  checks.length = 0;
  const chosen = await consent(choice.job, choice.card, { claudeSignIn: 'plan', claudeBilling: 'plan' });
  assert.deepEqual([chosen.status, chosen.body, checks], [409, notStarted, [{ choice: 'plan', apiKey: null }]]);
  assert.equal(app.engine.view(choice.job.id).status, 'draft');
});
