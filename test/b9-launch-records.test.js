// beta.9 fix review: a launch record, and the evidence beside it, may name only a sign-in its card allows, in the engine's
// launch claim and in the receipt verifier alike (src/jobs.js launchSignInFits). A Claude Code card made before the sign-in
// choice allows one sign-in, a claude.ai login on an individual Claude plan, as its Start does; a card made with the choice
// allows the API key choice on the cloud card only, whose reviewer key it is. The committed legacy receipt is changed only
// in its launch record and evidence and resealed as the receipt tests do; every value is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verifyReceipt } from '../src/jobs.js';
import { digest } from '../src/canon.js';
import { claudeIndividualPlan, claudeModel, claudeProvider, claudeSignIn, claudeSignInRule } from '../src/native-claude-contract.js';
import { setup } from './job_helpers.js';

const wrapped = JSON.parse(await readFile(new URL('fixtures/legacy-claude-receipt.json', import.meta.url), 'utf8'));
const receipt = wrapped.receipt;
async function resealed(change) {
  const altered = structuredClone(receipt);
  await change(altered);
  let prev = '0'.repeat(64);
  for (const e of altered.events) { e.prev = prev; const { hash, ...body } = e; e.hash = await digest(body); prev = e.hash; }
  altered.anchor = { count: altered.events.length, head: prev };
  delete altered.payloadDigest;
  altered.payloadDigest = await digest(altered);
  return altered;
}
const launchOf = r => r.events.find(e => e.type === 'trial.native_launch_intent');
const build = r => r.attempts.find(a => a.nativeEvidence);
const fenceOf = r => r.events.find(e => e.type === 'terminal.writer_fenced' && e.data.attemptId === build(r).id);
// The sign-in, and an acknowledged choice when given, on the launch record and on both copies of the evidence.
const named = (signIn, extra = {}) => r => {
  Object.assign(launchOf(r).data, { signIn, ...extra });
  for (const proof of [build(r).nativeEvidence, fenceOf(r).data.nativeEvidence]) Object.assign(proof, { signIn, ...extra });
};
const policies = r => [r.recoveryTrial, ...r.events.filter(e => e.type === 'job.created' || e.type === 'job.draft_revised').map(e => e.data.recoveryTrial).filter(Boolean)];
const choiceCard = (signIn, acknowledged) => async r => {
  for (const p of policies(r)) p.primarySignIn = claudeSignInRule;
  await named(signIn, { billingAcknowledged: acknowledged })(r);
};
const verdict = async r => { const v = await verifyReceipt(r); return [v.ok, v.reason ?? null]; };
const individual = ['pro', 'max', 'ultra'].map(tier => claudeSignIn('claude_login', 'firstParty', tier));
const otherSignIns = [claudeSignIn('claude_login', 'firstParty', 'team'), claudeSignIn('claude_login', 'firstParty', 'enterprise'),
  claudeSignIn('claude_login', 'firstParty'), claudeSignIn('setup_token', 'firstParty'), claudeSignIn('setup_token', 'firstParty', 'pro'),
  claudeSignIn('spiralmesh_key', 'firstParty'), claudeSignIn('api_key_env', 'firstParty'), claudeSignIn('console_login', 'firstParty'),
  claudeSignIn('key_helper', 'firstParty'), claudeSignIn('anthropic_profile', 'firstParty'), claudeSignIn('bearer_token', 'firstParty'),
  claudeSignIn('third_party', 'bedrock'), claudeSignIn('third_party', 'vertex')];

test('the one sign-in a card made before the choice allows is a claude.ai login on an individual Claude plan', () => {
  for (const signIn of individual) assert.equal(claudeIndividualPlan(signIn), true, signIn.plan);
  for (const signIn of [...otherSignIns, null, undefined, {}, { ...individual[0], extra: 1 }, { ...individual[0], billing: 'per_use' }])
    assert.equal(claudeIndividualPlan(signIn), false, JSON.stringify(signIn));
});

test('a receipt of a card made before the choice verifies only with that card\'s one sign-in on its launch record', async () => {
  assert.equal((await verifyReceipt(receipt, wrapped.checkpoint)).ok, true, 'the committed receipt');
  assert.deepEqual(await verdict(await resealed(() => {})), [true, null], 'resealed unchanged');
  assert.equal(receipt.recoveryTrial.policy, 'rc-native-local-v1');
  assert.equal(Object.hasOwn(receipt.recoveryTrial, 'primarySignIn'), false);
  for (const signIn of individual) assert.deepEqual(await verdict(await resealed(named(signIn))), [true, null], signIn.plan);
  for (const signIn of otherSignIns)
    assert.deepEqual(await verdict(await resealed(named(signIn))), [false, 'RECOVERY_TRIAL_USAGE'], JSON.stringify(signIn));
  assert.deepEqual(await verdict(await resealed(named(individual[0], { billingAcknowledged: 'plan' }))), [false, 'RECOVERY_TRIAL_USAGE']);
});

test('a local card made with the choice never records the API key choice, which belongs to the cloud card', async () => {
  assert.deepEqual(await verdict(await resealed(choiceCard(individual[1], 'plan'))), [true, null]);
  assert.deepEqual(await verdict(await resealed(choiceCard(claudeSignIn('console_login', 'firstParty'), 'other'))), [true, null]);
  assert.deepEqual(await verdict(await resealed(choiceCard(claudeSignIn('spiralmesh_key', 'firstParty'), 'api_key'))), [false, 'RECOVERY_TRIAL_USAGE']);
  assert.deepEqual(await verdict(await resealed(choiceCard(claudeSignIn('spiralmesh_key', 'firstParty'), 'plan'))), [false, 'RECOVERY_TRIAL_USAGE']);
});

// The engine's launch claim applies the same rule before anything is recorded. The stand-in job has no consent or lease, so a
// record that passes the rule stops right after it, at the lease check, with another error than the record's BAD_CONTENT.
function claimOn(recoveryTrial) {
  const { engine } = setup();
  engine.state.jobs.j = { id: 'j', rootId: 'j', recoveryTrial: { primaryModel: claudeModel, primaryProvider: claudeProvider, primary: 'c', ...recoveryTrial },
    attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }], events: [] };
  return record => engine.claimNativeTrialStart('j', 'a', record);
}
const refusedRecord = { code: 'BAD_CONTENT' };
const notRefused = error => error?.code !== 'BAD_CONTENT';

test('the launch claim on a card made before the choice records only that card\'s one sign-in', async () => {
  for (const policy of ['rc-native-local-v1', 'rc-native-cloud-v1']) {
    const claim = claimOn({ policy });
    for (const signIn of otherSignIns) await assert.rejects(claim({ signIn }), refusedRecord, policy + ' ' + JSON.stringify(signIn));
    for (const signIn of individual) await assert.rejects(claim({ signIn }), notRefused, policy + ' ' + signIn.plan);
    await assert.rejects(claim({}), notRefused, 'a launch that names none, as before the field');
    await assert.rejects(claim({ signIn: individual[0], billingAcknowledged: 'plan' }), refusedRecord);
  }
});

test('the launch claim on a local card made with the choice refuses the API key choice; the cloud card takes it', async () => {
  const typedKey = claudeSignIn('spiralmesh_key', 'firstParty');
  const local = claimOn({ policy: 'rc-native-local-v1', primarySignIn: claudeSignInRule });
  await assert.rejects(local({ signIn: typedKey, billingAcknowledged: 'api_key' }), refusedRecord);
  await assert.rejects(local({ signIn: individual[0], billingAcknowledged: 'plan' }), notRefused);
  const cloud = claimOn({ policy: 'rc-native-cloud-v1', primarySignIn: claudeSignInRule });
  await assert.rejects(cloud({ signIn: typedKey, billingAcknowledged: 'api_key' }), notRefused);
  await assert.rejects(cloud({ signIn: typedKey, billingAcknowledged: 'plan' }), refusedRecord);
});
