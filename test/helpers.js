// Stand-ins only: made-up session strings, fake person and app verifiers, a fake tool source and fake
// executors. No real key, account, model or Connector is used anywhere in these tests.
import assert from 'node:assert/strict';
import { Spine, Ledger } from '../src/index.js';

export const OWNER_CTX = 'stand-in-person-session-owner';
export const STRANGER_CTX = 'stand-in-person-session-stranger';
export const CODEX_CTX = 'stand-in-app-session-codex';
export const CLAUDE_CTX = 'stand-in-app-session-claude';

export const OWNER = { kind: 'person', ctx: OWNER_CTX };
export const STRANGER = { kind: 'person', ctx: STRANGER_CTX };
export const BUILDER = { kind: 'agent', ctx: CODEX_CTX, seatId: 'builder' };
export const TWIN = { kind: 'agent', ctx: CODEX_CTX, seatId: 'twin' };
export const CHECKER = { kind: 'agent', ctx: CLAUDE_CTX, seatId: 'checker' };

export function personVerifier() {
  const people = new Map([[OWNER_CTX, 'p_owner'], [STRANGER_CTX, 'p_stranger']]);
  return { verify: async (ctx) => (typeof ctx === 'string' && people.has(ctx) ? { ok: true, personId: people.get(ctx) } : { ok: false }) };
}

export function appVerifier() {
  const apps = new Map([[CODEX_CTX, 'app-openai-codex'], [CLAUDE_CTX, 'app-anthropic-claude']]);
  return { verify: async (ctx) => (typeof ctx === 'string' && apps.has(ctx) ? { ok: true, app: apps.get(ctx) } : { ok: false }) };
}

export const TOOL_SAVE = {
  name: 'memory_save',
  description: 'Save a memory for the signed-in person.',
  inputSchema: { type: 'object', properties: { body: { type: 'string' } } },
};

export function toolSource(defs = { memory_save: TOOL_SAVE }) {
  const t = {
    defs: structuredClone(defs),
    calls: 0,
    gate: null,
    hit: false,
    async current(name) {
      t.calls += 1;
      if (t.gate) {
        t.hit = true;
        await t.gate;
      }
      if (!Object.hasOwn(t.defs, name)) throw new Error('no such tool');
      return structuredClone(t.defs[name]);
    },
  };
  return t;
}

// mode: 'ok' | 'throw' | 'definite' ; cost: what the stand-in provider reports it charged
export function stubRunner({ cost = 100 } = {}) {
  const r = {
    calls: 0,
    mode: 'ok',
    cost,
    gate: null,
    requests: [],
    async run(req) {
      r.calls += 1;
      r.requests.push(req);
      if (r.gate) await r.gate;
      if (r.mode === 'throw') throw new Error('stand-in failure');
      if (r.mode === 'definite') return { ok: false, definite: true };
      return { ok: true, output: 'stand-in answer for ' + req.stepId, costMicros: r.cost };
    },
  };
  return r;
}

export const ACTIONS = {
  ask: { kind: 'model_call', effects: ['model_call'], provider: 'stand-in', model: 'stand-in-model', inputMicrosPerByte: 1, outputMicrosPerToken: 2, maxOutputTokens: 200, inputOverheadBytes: 100 },
  tiny_out: { kind: 'model_call', effects: ['model_call'], provider: 'stand-in', model: 'stand-in-model', inputMicrosPerByte: 1, outputMicrosPerToken: 1, maxOutputTokens: 1 },
  save: { kind: 'tool_call', tool: 'memory_save', effects: ['durable_memory'], reversible: true },
  note: { kind: 'note', effects: ['draft'] },
  note_undo: { kind: 'note', effects: ['draft'], reversible: true },
};

export function makeClock(start = Date.parse('2026-11-29T00:00:00Z')) {
  const c = { t: start };
  c.now = () => c.t;
  c.advance = (ms) => {
    c.t += ms;
  };
  return c;
}

// A ledger whose append for one entry type waits on a gate, so a test can act inside that window.
export function gatedLedgerFactory(gateType) {
  const g = { gate: null, hit: false, release: null };
  g.gate = new Promise((r) => {
    g.release = r;
  });
  g.factory = (clock) => {
    const inner = new Ledger(clock);
    return {
      async append(type, runId, data) {
        if (type === gateType) {
          g.hit = true;
          await g.gate;
        }
        return inner.append(type, runId, data);
      },
      entries: () => inner.entries(),
      head: () => inner.head(),
    };
  };
  return g;
}

export function basePlan(over = {}) {
  return {
    goal: 'Check a pasted claim with two other AIs',
    budget: { maxCalls: 5, maxSpendMicros: 10000 },
    seats: [
      { seatId: 'builder', label: 'Codex', app: 'app-openai-codex', tools: ['model_call', 'memory_save'] },
      { seatId: 'checker', label: 'Claude', app: 'app-anthropic-claude', tools: ['model_call'] },
      { seatId: 'twin', label: 'Second Codex', app: 'app-openai-codex', tools: ['model_call'] },
    ],
    steps: [
      { id: 'ask', title: 'Ask for a second opinion', action: 'ask', input: { prompt: 'Is this claim true?' }, assignedSeat: 'builder' },
      { id: 'save', title: 'Save the result to memory', action: 'save', input: { body: 'result' }, assignedSeat: 'builder' },
    ],
    ...over,
  };
}

export async function setup({ plan, clock, model, tool, tools, ttl, ledgerFactory, actions } = {}) {
  const c = clock ?? makeClock();
  const m = model ?? stubRunner();
  const t = tool ?? stubRunner({ cost: 0 });
  const src = tools ?? toolSource();
  const spine = new Spine({
    personVerifier: personVerifier(),
    appVerifier: appVerifier(),
    actions: actions ?? ACTIONS,
    toolSource: src,
    executors: { model_call: m, tool_call: t },
    clock: c.now,
    ...(ttl ? { approvalTtlMs: ttl } : {}),
    ...(ledgerFactory ? { ledgerFactory } : {}),
  });
  const { runId, planDigest } = await spine.createRun(OWNER_CTX, plan ?? basePlan());
  return { spine, runId, planDigest, clock: c, model: m, tool: t, tools: src };
}

export async function activate(spine, runId) {
  const a = await spine.requestApproval(runId, OWNER, { type: 'plan' });
  await spine.approve(runId, a.id, OWNER_CTX);
}

export async function approveStep(spine, runId, stepId) {
  const a = await spine.requestApproval(runId, OWNER, { type: 'step', stepId });
  await spine.approve(runId, a.id, OWNER_CTX);
  return a.id;
}

export async function receipt(spine, runId) {
  return spine.receipt(runId, OWNER);
}

export async function until(pred, tries = 2000) {
  for (let i = 0; i < tries && !(await pred()); i++) await new Promise((r) => setImmediate(r));
  assert.ok(await pred(), 'condition not reached');
}

export async function refused(promise, code) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.name, 'Refused', 'expected a Refused error, got ' + e);
    assert.equal(e.code, code);
    return true;
  });
}
