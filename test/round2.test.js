// Round 2 regressions: one test per finding in the rules reviewer's check 001 (P1 to P6) and Codex's review
// (three review notes). Stand-ins only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OWNER, OWNER_CTX, STRANGER, CODEX_CTX, BUILDER, CHECKER, TWIN,
  basePlan, setup, activate, approveStep, receipt, refused, stubRunner, until, gatedLedgerFactory,
} from './helpers.js';

const gate = () => {
  let release;
  const p = new Promise((r) => {
    release = r;
  });
  return { p, release };
};

test('P1: after plan approval an agent cannot edit a step, and no patch can carry effects', async () => {
  const { spine, runId, tool } = await setup();
  await activate(spine, runId);
  await refused(spine.editStep(runId, 'save', { input: { body: 'x' } }, BUILDER), 'EDIT_NEEDS_PERSON');
  await refused(spine.editStep(runId, 'save', { effects: ['read'] }, OWNER), 'BAD_STEP');
  await refused(spine.editStep(runId, 'save', { reversible: false }, OWNER), 'BAD_STEP');
  await refused(spine.executeStep(runId, 'save', BUILDER), 'APPROVAL_REQUIRED');
  assert.equal(tool.calls, 0, 'zero executor calls for the unapproved save');
  const draft = await setup();
  await refused(draft.spine.editStep(draft.runId, 'save', { effects: ['read'] }, BUILDER), 'BAD_STEP');
});

test('P2 and P3: a charge above the server bound holds the run, flags it and stops further calls', async () => {
  const plan = basePlan({
    steps: [
      { id: 'a1', title: 'Ask one', action: 'ask', input: { prompt: 'q' }, assignedSeat: 'builder' },
      { id: 'a2', title: 'Ask two', action: 'ask', input: { prompt: 'q' }, assignedSeat: 'checker' },
    ],
  });
  const { spine, runId, model } = await setup({ plan, model: stubRunner({ cost: 50000 }) });
  await activate(spine, runId);
  assert.equal((await spine.executeStep(runId, 'a1', BUILDER)).status, 'done');
  let rc = await receipt(spine, runId);
  assert.equal(rc.state, 'held');
  assert.ok(rc.holds.some((h) => h.reason === 'SPEND_OVERRUN' && h.charged === 50000 && h.reserved === 501));
  assert.ok(rc.flags.some((f) => f.patterns.includes('spend_overrun')));
  await refused(spine.executeStep(runId, 'a2', CHECKER), 'RUN_HELD');
  await refused(spine.acknowledgeOverrun(runId, CODEX_CTX), 'NOT_A_PERSON');
  await spine.acknowledgeOverrun(runId, OWNER_CTX);
  await refused(spine.executeStep(runId, 'a2', CHECKER), 'CAP_REACHED');
  assert.equal(model.calls, 1);
  rc = await receipt(spine, runId);
  assert.equal(rc.budget.usedSpendMicros, 50000);
});

test('P4: reassignment after plan approval needs a person, and makes the approval stale', async () => {
  const plan = basePlan();
  plan.seats[2].tools = ['model_call', 'memory_save'];
  const { spine, runId, tool } = await setup({ plan });
  await activate(spine, runId);
  await refused(spine.assign(runId, 'ask', 'twin', TWIN), 'EDIT_NEEDS_PERSON');
  await approveStep(spine, runId, 'save');
  await spine.assign(runId, 'save', 'twin', OWNER);
  await refused(spine.executeStep(runId, 'save', TWIN), 'APPROVAL_STALE');
  assert.equal(tool.calls, 0);
});

test('P5: a refusal survives a title edit; a real change gets a new request that shows the earlier no', async () => {
  const { spine, runId } = await setup();
  await activate(spine, runId);
  const a = await spine.requestApproval(runId, OWNER, { type: 'step', stepId: 'save' });
  await spine.refuseApproval(runId, a.id, OWNER_CTX, 'not this memory');
  await spine.editStep(runId, 'save', { title: 'Save the result to memory.' }, OWNER);
  await refused(spine.requestApproval(runId, OWNER, { type: 'step', stepId: 'save' }), 'REFUSAL_STANDS');
  await refused(spine.executeStep(runId, 'save', BUILDER), 'APPROVAL_REQUIRED');
  await spine.editStep(runId, 'save', { input: { body: 'a different memory' } }, OWNER);
  const b = await spine.requestApproval(runId, OWNER, { type: 'step', stepId: 'save' });
  assert.equal(b.priorRefusals.length, 1);
  assert.equal(b.priorRefusals[0].reason, 'not this memory');
});

test('P6: an app field in the request cannot set who the agent is', async () => {
  const { spine, runId } = await setup();
  await activate(spine, runId);
  const ask = await spine.executeStep(runId, 'ask', BUILDER);
  const forged = { kind: 'agent', ctx: CODEX_CTX, seatId: 'checker', app: 'app-anthropic-claude' };
  await refused(spine.submitCheck(runId, 'ask', forged, { verdict: 'pass', evidenceDigest: ask.evidenceDigest }), 'NOT_A_RUN_SEAT');
  await refused(spine.stop(runId, { kind: 'agent', ctx: 'made-up', seatId: 'builder', app: 'app-openai-codex' }), 'NOT_A_RUN_SEAT');
});

test('race: an edit during the dispatch checks is refused as a changed step', async () => {
  const { spine, runId, tool, tools } = await setup();
  await activate(spine, runId);
  await approveStep(spine, runId, 'save');
  const g = gate();
  tools.gate = g.p;
  const run = spine.executeStep(runId, 'save', BUILDER);
  await until(() => tools.hit);
  tools.gate = null;
  await spine.editStep(runId, 'save', { input: { body: 'swapped' } }, OWNER);
  g.release();
  await refused(run, 'STEP_CHANGED');
  assert.equal(tool.calls, 0);
});

test('race: a re-pinned tool during the dispatch checks is refused as a changed step', async () => {
  const plan = basePlan({
    steps: [
      { id: 'save', title: 'Save', action: 'save', input: { body: 'a' }, assignedSeat: 'builder' },
      { id: 'save2', title: 'Save two', action: 'save', input: { body: 'b' }, assignedSeat: 'builder' },
    ],
  });
  const { spine, runId, tool, tools } = await setup({ plan });
  await activate(spine, runId);
  await approveStep(spine, runId, 'save');
  await approveStep(spine, runId, 'save2');
  tools.defs.memory_save = { ...tools.defs.memory_save, description: 'version two' };
  const g = gate();
  tools.gate = g.p;
  const first = spine.executeStep(runId, 'save', BUILDER);
  await until(() => tools.hit);
  tools.gate = null;
  await refused(spine.executeStep(runId, 'save2', BUILDER), 'TOOL_CHANGED');
  await spine.approveToolChange(runId, OWNER_CTX);
  g.release();
  await refused(first, 'STEP_CHANGED');
  assert.equal(tool.calls, 0);
});

test('stop before dispatch: the step is never sent, its reservation returns, and it is listed as pending', async () => {
  const g = gatedLedgerFactory('step.started');
  const { spine, runId, model } = await setup({ ledgerFactory: g.factory });
  await activate(spine, runId);
  const run = spine.executeStep(runId, 'ask', BUILDER);
  await until(() => g.hit);
  const brake = await spine.stop(runId, CHECKER, 'stop now');
  assert.deepEqual(brake.pending, ['ask', 'save']);
  g.release();
  assert.equal((await run).status, 'not_dispatched');
  assert.equal(model.calls, 0);
  const rc = await receipt(spine, runId);
  assert.equal(rc.budget.usedCalls, 0);
  assert.equal(rc.budget.usedSpendMicros, 0);
  assert.equal(rc.state, 'stopped');
});

test('stop is terminal: a tool re-pin in progress cannot reopen a stopped run', async () => {
  const { spine, runId, tools } = await setup();
  await activate(spine, runId);
  await approveStep(spine, runId, 'save');
  tools.defs.memory_save = { ...tools.defs.memory_save, description: 'changed' };
  await refused(spine.executeStep(runId, 'save', BUILDER), 'TOOL_CHANGED');
  const g = gate();
  tools.gate = g.p;
  const repin = spine.approveToolChange(runId, OWNER_CTX);
  await until(() => tools.hit);
  await spine.stop(runId, OWNER, 'stop');
  g.release();
  await refused(repin, 'RUN_STOPPED');
  assert.equal((await receipt(spine, runId)).state, 'stopped');
});

test('an executor that throws leaves an uncertain effect: held for a person, never replayed', async () => {
  const { spine, runId, tool } = await setup();
  await activate(spine, runId);
  await approveStep(spine, runId, 'save');
  tool.mode = 'throw';
  assert.equal((await spine.executeStep(runId, 'save', BUILDER)).status, 'uncertain');
  let rc = await receipt(spine, runId);
  assert.equal(rc.state, 'held');
  assert.ok(rc.holds.some((h) => h.reason === 'UNCERTAIN_EFFECT' && h.stepId === 'save'));
  await refused(spine.retryStep(runId, 'save', BUILDER), 'STEP_NOT_FAILED');
  await refused(spine.executeStep(runId, 'ask', BUILDER), 'RUN_HELD');
  await refused(spine.resolveUncertain(runId, 'save', CODEX_CTX, 'did_not_happen'), 'NOT_A_PERSON');
  await refused(spine.resolveUncertain(runId, 'save', OWNER_CTX, 'maybe'), 'BAD_OUTCOME');
  await spine.resolveUncertain(runId, 'save', OWNER_CTX, 'did_not_happen');
  rc = await receipt(spine, runId);
  assert.equal(rc.state, 'active');
  tool.mode = 'ok';
  await spine.retryStep(runId, 'save', BUILDER);
  await refused(spine.executeStep(runId, 'save', BUILDER), 'APPROVAL_USED');
  await approveStep(spine, runId, 'save');
  assert.equal((await spine.executeStep(runId, 'save', BUILDER)).status, 'done');
  assert.equal(tool.calls, 2);
  assert.ok(tool.requests[0].attemptKey.endsWith(':save:1'));
  assert.ok(tool.requests[1].attemptKey.endsWith(':save:2'));
  // the other answer: the person says it happened, and the step can be checked and closed
  const h = await setup({ plan: basePlan({ steps: [basePlan().steps[1]] }) });
  await activate(h.spine, h.runId);
  await approveStep(h.spine, h.runId, 'save');
  h.tool.mode = 'throw';
  await h.spine.executeStep(h.runId, 'save', BUILDER);
  await h.spine.resolveUncertain(h.runId, 'save', OWNER_CTX, 'happened');
  const s = (await receipt(h.spine, h.runId)).steps[0];
  assert.equal(s.status, 'done');
  await h.spine.submitCheck(h.runId, 'save', CHECKER, { verdict: 'pass', evidenceDigest: s.evidenceDigest });
  await h.spine.close(h.runId, OWNER_CTX);
});

test('a refusal voids overlapping requests and can revoke an unused grant', async () => {
  const { spine, runId } = await setup();
  await activate(spine, runId);
  const a = await spine.requestApproval(runId, OWNER, { type: 'step', stepId: 'save' });
  const b = await spine.requestApproval(runId, BUILDER, { type: 'step', stepId: 'save' });
  await spine.refuseApproval(runId, a.id, OWNER_CTX, 'no');
  assert.equal((await receipt(spine, runId)).approvals.find((x) => x.id === b.id).state, 'void_by_refusal');
  await refused(spine.approve(runId, b.id, OWNER_CTX), 'APPROVAL_NOT_PENDING');
  const s2 = await setup();
  await activate(s2.spine, s2.runId);
  const id = await approveStep(s2.spine, s2.runId, 'save');
  await s2.spine.refuseApproval(s2.runId, id, OWNER_CTX, 'changed my mind');
  await refused(s2.spine.executeStep(s2.runId, 'save', BUILDER), 'APPROVAL_REFUSED');
  assert.equal(s2.tool.calls, 0);
});

test('plan and step approvals are typed: a step named "plan" cannot activate the run', async () => {
  const plan = basePlan({ steps: [{ id: 'plan', title: 'Save', action: 'save', input: { body: 'x' }, assignedSeat: 'builder' }] });
  const { spine, runId } = await setup({ plan });
  const s = await spine.requestApproval(runId, OWNER, { type: 'step', stepId: 'plan' });
  await spine.approve(runId, s.id, OWNER_CTX);
  assert.equal((await receipt(spine, runId)).state, 'draft');
  await refused(spine.executeStep(runId, 'plan', BUILDER), 'PLAN_NOT_APPROVED');
});

test('every route checks run membership', async () => {
  const { spine, runId } = await setup();
  const outsider = { kind: 'agent', ctx: 'made-up-session', seatId: 'builder' };
  await refused(spine.receipt(runId, outsider), 'NOT_A_RUN_SEAT');
  await refused(spine.receipt(runId, STRANGER), 'NOT_AN_APPROVER');
  await refused(spine.receipt(runId, undefined), 'NOT_A_RUN_SEAT');
  await refused(spine.seatsView(runId, outsider), 'NOT_A_RUN_SEAT');
  await refused(spine.ingest(runId, outsider, { source: 'memory', ref: 'm1', text: 'x' }), 'NOT_A_RUN_SEAT');
  await refused(spine.requestApproval(runId, outsider, { type: 'plan' }), 'NOT_A_RUN_SEAT');
  await refused(spine.dissent(runId, STRANGER, { text: 'x' }), 'NOT_AN_APPROVER');
  await refused(spine.stop(runId, STRANGER), 'NOT_AN_APPROVER');
});

test('the executor gets the server limits and a stable attempt key', async () => {
  const { spine, runId, model } = await setup();
  await activate(spine, runId);
  await spine.executeStep(runId, 'ask', BUILDER);
  const req = model.requests[0];
  // 'Is this claim true?' is 19 bytes, plus 100 registered overhead; 119 + 200 * 2 = 519
  assert.deepEqual(req.limits, { maxInputBytes: 119, maxOutputTokens: 200, maxCostMicros: 519 });
  assert.equal(req.attemptKey, `${runId}:ask:1`);
  assert.ok(Object.isFrozen(req) && Object.isFrozen(req.input));
});

test('two calls competing for the last reservation: at most one is dispatched', async () => {
  const plan = basePlan({
    budget: { maxCalls: 10, maxSpendMicros: 600 },
    steps: [
      { id: 'a1', title: 'Ask one', action: 'ask', input: { prompt: 'q' }, assignedSeat: 'builder' },
      { id: 'a2', title: 'Ask two', action: 'ask', input: { prompt: 'q' }, assignedSeat: 'checker' },
    ],
  });
  const { spine, runId, model } = await setup({ plan });
  await activate(spine, runId);
  const r = await Promise.allSettled([spine.executeStep(runId, 'a1', BUILDER), spine.executeStep(runId, 'a2', CHECKER)]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(r.find((x) => x.status === 'rejected').reason.code, 'CAP_REACHED');
  assert.equal(model.calls, 1);
});

test('two runs of one approved step at once: one runs, one is refused', async () => {
  const { spine, runId, tool } = await setup();
  await activate(spine, runId);
  await approveStep(spine, runId, 'save');
  const r = await Promise.allSettled([spine.executeStep(runId, 'save', BUILDER), spine.executeStep(runId, 'save', BUILDER)]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(r.find((x) => x.status === 'rejected').reason.code, 'STEP_NOT_PENDING');
  assert.equal(tool.calls, 1);
});
