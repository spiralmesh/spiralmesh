// SpiralMesh rule spine (W1, round 2). The server-side gate every run goes through.
// Round 2 follows the rules reviewer's check 001 and Codex's review note:
// - effects, reversibility, tool names and model pricing come from a registered server-side action, never
//   from the plan or a caller; current tool definitions come from a server-side tool source;
// - one immutable step revision is digested, approved and dispatched; the state change re-checks the
//   revision, the seat, the tool pin and the run state with no await in between;
// - stop is terminal; work that was never dispatched is listed as pending; an executor that throws leaves an
//   uncertain effect that holds the run for a person and is never replayed;
// - spend is bounded server-side before a call and reconciled after; an overrun holds the run;
// - agents are known through a server-side app verifier; every route checks run membership;
// - after the plan is approved, only a person edits or reassigns a step;
// - a refusal voids overlapping requests and stands until the substance changes.
// Text from memories, tools, handoffs, checks and dissents is data: scanned and flagged, never followed.
import { canonical, deepFreeze, digest } from './canon.js';
import { refuse } from './refusal.js';
import { checkClaims } from './labels.js';
import { classify } from './risk.js';
import { Ledger } from './ledger.js';
import { scanText } from './screen.js';

export const STEP_KINDS = Object.freeze(['model_call', 'tool_call', 'note']);
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const LIMITS = Object.freeze({ goal: 2000, text: 8000, prompt: 100000, seats: 12, steps: 50 });

function isText(v, max) {
  return typeof v === 'string' && v.trim() !== '' && v.length <= max;
}

function exactKeys(obj, allowed, code, what) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) refuse(code, what + ' must be an object');
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) refuse(code, `${what}: unknown field ${k}`);
}

function plainCopy(code, v) {
  try {
    const c = structuredClone(v);
    canonical(c);
    return c;
  } catch {
    return refuse(code, 'not plain JSON data');
  }
}

function utf8Bytes(s) {
  return new TextEncoder().encode(s).length;
}

// The registry is the server's own list of what a step may do. It is checked once, then frozen.
export function validateActions(actions) {
  const out = {};
  for (const [name, a] of Object.entries(actions ?? {})) {
    if (!ID_RE.test(name)) throw new TypeError('action name ' + name);
    if (!a || !STEP_KINDS.includes(a.kind)) throw new TypeError('action kind ' + name);
    if (!Array.isArray(a.effects) || !a.effects.every((e) => typeof e === 'string')) throw new TypeError('action effects ' + name);
    if (a.kind === 'tool_call' && !isText(a.tool, 100)) throw new TypeError('action tool ' + name);
    if (a.kind === 'model_call') {
      if (!isText(a.provider, 100) || !isText(a.model, 200)) throw new TypeError('action model ' + name);
      for (const k of ['inputMicrosPerByte', 'outputMicrosPerToken', 'maxOutputTokens']) {
        if (!Number.isSafeInteger(a[k]) || a[k] < 0) throw new TypeError(`action ${name} ${k}`);
      }
      if (a.maxOutputTokens < 1) throw new TypeError(`action ${name} maxOutputTokens`);
      if (a.inputOverheadBytes !== undefined && (!Number.isSafeInteger(a.inputOverheadBytes) || a.inputOverheadBytes < 0)) throw new TypeError(`action ${name} inputOverheadBytes`);
    }
    out[name] = deepFreeze(structuredClone({ ...a, reversible: a.reversible === true, inputOverheadBytes: a.inputOverheadBytes ?? 0 }));
  }
  return Object.freeze(out);
}

export class Spine {
  constructor(opts = {}) {
    const {
      personVerifier,
      appVerifier,
      actions,
      toolSource,
      executors = {},
      clock = () => Date.now(),
      declaredClasses = [],
      approvalTtlMs = 15 * 60 * 1000,
      newId = () => crypto.randomUUID(),
      ledgerFactory = (c) => new Ledger(c),
    } = opts;
    if (!personVerifier || typeof personVerifier.verify !== 'function') throw new TypeError('personVerifier required');
    if (!appVerifier || typeof appVerifier.verify !== 'function') throw new TypeError('appVerifier required');
    if (!toolSource || typeof toolSource.current !== 'function') throw new TypeError('toolSource required');
    this.personVerifier = personVerifier;
    this.appVerifier = appVerifier;
    this.actions = validateActions(actions);
    this.toolSource = toolSource;
    this.executors = executors;
    this.clock = clock;
    this.declaredClasses = [...declaredClasses];
    this.approvalTtlMs = approvalTtlMs;
    this.newId = newId;
    this.ledgerFactory = ledgerFactory;
    this.runs = new Map();
  }

  // ---- who is calling ---------------------------------------------------------------------------------

  // A person is whoever the server-side verifier confirms from the request context in this call.
  async person(ctx) {
    let res = null;
    try {
      res = await this.personVerifier.verify(ctx);
    } catch {
      res = null;
    }
    if (!res || res.ok !== true || typeof res.personId !== 'string' || res.personId.length === 0) refuse('NOT_A_PERSON');
    return res.personId;
  }

  // An agent's app comes only from the server-side app verifier. Any app field on the actor is ignored.
  async #verifiedApp(ctx) {
    let res = null;
    try {
      res = await this.appVerifier.verify(ctx);
    } catch {
      res = null;
    }
    if (!res || res.ok !== true || typeof res.app !== 'string' || res.app.length === 0) refuse('NOT_A_RUN_SEAT');
    return res.app;
  }

  // Every route resolves the caller to a run member: a verified approver, or a seat whose app matches.
  async #member(run, actor) {
    if (actor && actor.kind === 'person') {
      const pid = await this.person(actor.ctx);
      if (!run.approvers.includes(pid)) refuse('NOT_AN_APPROVER');
      return { kind: 'person', id: pid };
    }
    if (!actor || actor.kind !== 'agent' || typeof actor.seatId !== 'string') refuse('NOT_A_RUN_SEAT');
    const app = await this.#verifiedApp(actor.ctx);
    const seat = Object.hasOwn(run.seats, actor.seatId) ? run.seats[actor.seatId] : undefined;
    if (!seat || seat.app !== app) refuse('NOT_A_RUN_SEAT');
    return { kind: 'agent', seatId: seat.seatId, app };
  }

  async #approver(run, ctx) {
    const pid = await this.person(ctx);
    if (!run.approvers.includes(pid)) refuse('NOT_AN_APPROVER');
    return pid;
  }

  #run(runId) {
    const r = typeof runId === 'string' ? this.runs.get(runId) : undefined;
    if (!r) refuse('NO_SUCH_RUN');
    return r;
  }

  #step(run, stepId) {
    const s = run.steps.find((x) => x.id === stepId);
    if (!s) refuse('NO_SUCH_STEP');
    return s;
  }

  #live(run, { allowDraft = false } = {}) {
    if (run.state === 'stopped') refuse('RUN_STOPPED');
    if (run.state === 'closed') refuse('RUN_CLOSED');
    if (run.state === 'draft' && !allowDraft) refuse('PLAN_NOT_APPROVED');
  }

  #flag(run, source, text) {
    const found = scanText(text);
    if (found.length) run.flags.push(deepFreeze({ source, patterns: found, at: new Date(this.clock()).toISOString() }));
    return found;
  }

  #hold(run, h) {
    run.holds.push(deepFreeze({ ...h, at: this.clock() }));
    if (run.state === 'active') run.state = 'held';
  }

  #release(run, pred) {
    run.holds = run.holds.filter((h) => !pred(h));
    if (run.state === 'held' && run.holds.length === 0) run.state = 'active';
  }

  #action(step) {
    return this.actions[step.action];
  }

  #checkInput(action, input) {
    if (action.kind === 'model_call') {
      exactKeys(input, ['prompt'], 'BAD_STEP', 'model input');
      if (!isText(input.prompt, LIMITS.prompt)) refuse('BAD_STEP', 'prompt');
    } else if (action.kind === 'note') {
      exactKeys(input, ['text'], 'BAD_STEP', 'note input');
      if (!isText(input.text, LIMITS.text)) refuse('BAD_STEP', 'note text');
    } else if (!input || typeof input !== 'object' || Array.isArray(input)) {
      refuse('BAD_STEP', 'tool input must be an object');
    }
  }

  #checkAssign(run, step, seatId) {
    const seat = Object.hasOwn(run.seats, seatId) ? run.seats[seatId] : undefined;
    if (!seat) refuse('BAD_SEAT', 'unknown seat ' + seatId);
    const a = this.#action(step);
    const need = a.kind === 'tool_call' ? a.tool : a.kind;
    if (a.kind !== 'note' && !seat.tools.includes(need)) refuse('SEAT_LACKS_TOOL', `${seatId} lacks ${need}`);
  }

  // The server's own upper bound for one model call: every prompt byte counted as a token at the input
  // price, plus the registered maximum output at the output price. The executor must enforce the maximum.
  #bound(action, input) {
    return (utf8Bytes(input.prompt) + action.inputOverheadBytes) * action.inputMicrosPerByte + action.maxOutputTokens * action.outputMicrosPerToken;
  }

  // ---- digests ------------------------------------------------------------------------------------------

  // The approved revision includes the tool version, so a re-pinned tool needs a fresh approval.
  // A refusal matches the substance, which leaves out the title and the tool version: renaming a step or
  // updating its tool does not undo a person's no.
  #snapshot(run, step) {
    const a = this.#action(step);
    const toolPin = a.kind === 'tool_call' ? run.toolPins[a.tool] ?? null : null;
    return deepFreeze(structuredClone({ run: run.id, id: step.id, rev: step.rev, title: step.title, action: step.action, input: step.input, assignedSeat: step.assignedSeat, toolPin }));
  }

  #substance(run, step) {
    return { run: run.id, id: step.id, action: step.action, input: step.input, assignedSeat: step.assignedSeat };
  }

  async #planDigests(run) {
    const full = [];
    const sub = [];
    for (const s of run.steps) {
      full.push(await digest(this.#snapshot(run, s)));
      sub.push(await digest(this.#substance(run, s)));
    }
    const base = { run: run.id, goal: run.goal, budget: { maxCalls: run.budget.maxCalls, maxSpendMicros: run.budget.maxSpendMicros }, seats: run.seats, toolPins: run.toolPins };
    return { digest: await digest({ ...base, steps: full }), substance: await digest({ ...base, steps: sub }) };
  }

  async #targetDigests(run, target) {
    if (target.type === 'plan') return this.#planDigests(run);
    const step = this.#step(run, target.stepId);
    return { digest: await digest(this.#snapshot(run, step)), substance: await digest(this.#substance(run, step)) };
  }

  // ---- creating a run -----------------------------------------------------------------------------------

  async createRun(ownerCtx, plan) {
    const ownerId = await this.person(ownerCtx);
    const p = plainCopy('BAD_PLAN', plan ?? {});
    exactKeys(p, ['goal', 'budget', 'seats', 'steps'], 'BAD_PLAN', 'plan');
    if (!isText(p.goal, LIMITS.goal)) refuse('BAD_PLAN', 'goal');
    exactKeys(p.budget, ['maxCalls', 'maxSpendMicros'], 'BAD_PLAN', 'budget');
    if (!Number.isSafeInteger(p.budget.maxCalls) || p.budget.maxCalls < 0) refuse('BAD_PLAN', 'budget.maxCalls');
    if (!Number.isSafeInteger(p.budget.maxSpendMicros) || p.budget.maxSpendMicros < 0) refuse('BAD_PLAN', 'budget.maxSpendMicros');

    const seats = {};
    if (!Array.isArray(p.seats) || p.seats.length === 0 || p.seats.length > LIMITS.seats) refuse('BAD_SEAT', 'seats');
    for (const s of p.seats) {
      exactKeys(s, ['seatId', 'label', 'app', 'tools'], 'BAD_SEAT', 'seat');
      if (typeof s.seatId !== 'string' || !ID_RE.test(s.seatId)) refuse('BAD_SEAT', 'seatId');
      if (Object.hasOwn(seats, s.seatId)) refuse('BAD_SEAT', 'duplicate seat ' + s.seatId);
      if (!isText(s.app, 200)) refuse('BAD_SEAT', 'app');
      if (s.label !== undefined && !isText(s.label, 200)) refuse('BAD_SEAT', 'label');
      if (!Array.isArray(s.tools) || !s.tools.every((t) => isText(t, 100))) refuse('BAD_SEAT', 'tools');
      seats[s.seatId] = { seatId: s.seatId, label: s.label ?? s.seatId, app: s.app, tools: [...s.tools] };
    }

    if (!Array.isArray(p.steps) || p.steps.length === 0 || p.steps.length > LIMITS.steps) refuse('BAD_STEP', 'steps');
    const ids = new Set();
    const steps = [];
    for (const s of p.steps) {
      exactKeys(s, ['id', 'title', 'action', 'input', 'assignedSeat'], 'BAD_STEP', 'step');
      if (typeof s.id !== 'string' || !ID_RE.test(s.id) || ids.has(s.id)) refuse('BAD_STEP', 'id');
      ids.add(s.id);
      if (!isText(s.title, 500)) refuse('BAD_STEP', 'title');
      if (typeof s.action !== 'string' || !Object.hasOwn(this.actions, s.action)) refuse('NO_SUCH_ACTION', String(s.action));
      this.#checkInput(this.actions[s.action], s.input);
      steps.push({ id: s.id, rev: 1, title: s.title, action: s.action, input: s.input, assignedSeat: null, status: 'pending', phase: null, attempt: 1, result: null, evidenceDigest: null, checks: [] });
    }

    const run = {
      id: this.newId(), goal: p.goal, state: 'draft', ownerId, approvers: [ownerId],
      budget: { maxCalls: p.budget.maxCalls, maxSpendMicros: p.budget.maxSpendMicros, usedCalls: 0, usedSpendMicros: 0 },
      seats, toolPins: {}, steps, approvals: {}, refusals: [], dissents: [], handoffs: [], context: [], flags: [], holds: [], brake: null,
      ledger: this.ledgerFactory(this.clock),
    };
    for (const s of p.steps) {
      if (s.assignedSeat !== undefined && s.assignedSeat !== null) {
        const step = run.steps.find((x) => x.id === s.id);
        this.#checkAssign(run, step, s.assignedSeat);
        step.assignedSeat = s.assignedSeat;
      }
    }
    // Pin each tool the plan uses, from the server's own tool source.
    const tools = [...new Set(run.steps.map((s) => this.#action(s)).filter((a) => a.kind === 'tool_call').map((a) => a.tool))];
    for (const t of tools) {
      let def;
      try {
        def = await this.toolSource.current(t);
        run.toolPins[t] = await digest(def);
      } catch {
        refuse('BAD_TOOL', t);
      }
      this.#flag(run, 'tool:' + t, JSON.stringify(def));
    }
    const plan2 = await this.#planDigests(run);
    this.runs.set(run.id, run);
    await run.ledger.append('run.created', run.id, { goal: run.goal, owner: ownerId, planDigest: plan2.digest, toolPins: run.toolPins, seats: Object.keys(seats) });
    return { runId: run.id, planDigest: plan2.digest };
  }

  // Before the plan is approved any member may edit or reassign. After it, only a person may.
  async editStep(runId, stepId, patch, actor) {
    const run = this.#run(runId);
    const by = await this.#member(run, actor);
    this.#live(run, { allowDraft: true });
    if (run.state !== 'draft' && by.kind !== 'person') refuse('EDIT_NEEDS_PERSON');
    const step = this.#step(run, stepId);
    if (step.status !== 'pending') refuse('STEP_NOT_PENDING');
    const p = plainCopy('BAD_STEP', patch ?? {});
    exactKeys(p, ['title', 'input'], 'BAD_STEP', 'patch');
    if (p.title !== undefined && !isText(p.title, 500)) refuse('BAD_STEP', 'title');
    if (p.input !== undefined) this.#checkInput(this.#action(step), p.input);
    if (p.title !== undefined) step.title = p.title;
    if (p.input !== undefined) step.input = p.input;
    step.rev += 1;
    const d = await digest(this.#snapshot(run, step));
    await run.ledger.append('step.edited', run.id, { stepId, rev: step.rev, digest: d, by });
    return d;
  }

  async assign(runId, stepId, seatId, actor) {
    const run = this.#run(runId);
    const by = await this.#member(run, actor);
    this.#live(run, { allowDraft: true });
    if (run.state !== 'draft' && by.kind !== 'person') refuse('EDIT_NEEDS_PERSON');
    const step = this.#step(run, stepId);
    if (step.status !== 'pending') refuse('STEP_NOT_PENDING');
    this.#checkAssign(run, step, seatId);
    step.assignedSeat = seatId;
    step.rev += 1;
    await run.ledger.append('step.assigned', run.id, { stepId, seatId, rev: step.rev, by });
  }

  #seatsView(run) {
    const byApp = {};
    for (const s of Object.values(run.seats)) byApp[s.app] = (byApp[s.app] ?? 0) + 1;
    return Object.values(run.seats).map((s) => ({
      seatId: s.seatId,
      label: s.label,
      app: s.app,
      identity: 'seat declared by the app; the app is verified',
      distinguishable: byApp[s.app] === 1,
      note: byApp[s.app] === 1 ? 'the only seat from this app' : 'same app as another seat: these seats cannot be told apart',
    }));
  }

  async seatsView(runId, actor) {
    const run = this.#run(runId);
    await this.#member(run, actor);
    return this.#seatsView(run);
  }

  // ---- approvals ----------------------------------------------------------------------------------------

  #key(target) {
    if (target && target.type === 'plan') return 'plan';
    if (target && target.type === 'step' && typeof target.stepId === 'string') return 'step:' + target.stepId;
    return refuse('BAD_TARGET');
  }

  async requestApproval(runId, actor, target) {
    const run = this.#run(runId);
    await this.#member(run, actor);
    const key = this.#key(target);
    this.#live(run, { allowDraft: true });
    let items;
    if (key === 'plan') {
      if (run.state !== 'draft') refuse('APPROVAL_NOT_NEEDED', 'plan already approved');
      items = [2];
    } else {
      const step = this.#step(run, target.stepId);
      if (step.status !== 'pending') refuse('STEP_NOT_PENDING');
      const c = classify(this.#action(step), this.declaredClasses);
      if (!c.consequential) refuse('APPROVAL_NOT_NEEDED');
      items = c.items;
    }
    const t = await this.#targetDigests(run, target);
    this.#live(run, { allowDraft: true });
    if (key === 'plan' && run.state !== 'draft') refuse('APPROVAL_NOT_NEEDED');
    if (run.refusals.some((r) => r.key === key && r.substance === t.substance)) refuse('REFUSAL_STANDS');
    const now = this.clock();
    const a = { id: this.newId(), target: structuredClone({ type: target.type, ...(key === 'plan' ? {} : { stepId: target.stepId }) }), key, digest: t.digest, substance: t.substance, items, state: 'pending', requestedAt: now, expiresAt: now + this.approvalTtlMs };
    run.approvals[a.id] = a;
    await run.ledger.append('approval.requested', run.id, { approvalId: a.id, key, digest: a.digest, items, expiresAt: a.expiresAt });
    const priorRefusals = run.refusals.filter((r) => r.key === key).map((r) => structuredClone(r));
    return { ...structuredClone(a), priorRefusals };
  }

  async approve(runId, approvalId, ctx) {
    const run = this.#run(runId);
    const personId = await this.#approver(run, ctx);
    const a = Object.hasOwn(run.approvals, approvalId) ? run.approvals[approvalId] : undefined;
    if (!a) refuse('NO_SUCH_APPROVAL');
    const t = await this.#targetDigests(run, a.target);
    // From here to the ledger write there is no await: the checks and the change happen together.
    this.#live(run, { allowDraft: true });
    if (a.state === 'refused') refuse('APPROVAL_REFUSED');
    if (a.state !== 'pending') refuse('APPROVAL_NOT_PENDING');
    const now = this.clock();
    if (now >= a.expiresAt) refuse('APPROVAL_EXPIRED');
    // A refusal already voided every open request with the same substance (refuseApproval), so a request
    // that is still pending here was not refused.
    if (t.digest !== a.digest) refuse('APPROVAL_STALE');
    if (a.key === 'plan' && run.state !== 'draft') refuse('APPROVAL_NOT_NEEDED');
    a.state = 'granted';
    a.grantedBy = personId;
    a.grantedAt = now;
    if (a.key === 'plan') {
      a.state = 'used';
      a.usedAt = now;
      run.state = 'active';
    }
    await run.ledger.append('approval.granted', run.id, { approvalId, key: a.key, digest: a.digest, by: personId });
    return structuredClone(a);
  }

  // A refusal is authoritative for its target and substance: it also voids every other open request for
  // the same thing, and it can revoke a granted approval that has not been used yet.
  async refuseApproval(runId, approvalId, ctx, reason) {
    const run = this.#run(runId);
    const personId = await this.#approver(run, ctx);
    const a = Object.hasOwn(run.approvals, approvalId) ? run.approvals[approvalId] : undefined;
    if (!a) refuse('NO_SUCH_APPROVAL');
    if (a.state !== 'pending' && a.state !== 'granted') refuse('APPROVAL_NOT_PENDING');
    const now = this.clock();
    a.state = 'refused';
    a.refusedBy = personId;
    a.refusedAt = now;
    a.reason = typeof reason === 'string' ? reason.slice(0, 2000) : '';
    const voided = [];
    for (const o of Object.values(run.approvals)) {
      if (o !== a && o.key === a.key && o.substance === a.substance && (o.state === 'pending' || o.state === 'granted')) {
        o.state = 'void_by_refusal';
        o.voidedAt = now;
        voided.push(o.id);
      }
    }
    run.refusals.push(deepFreeze({ key: a.key, substance: a.substance, approvalId, by: personId, at: now, reason: a.reason }));
    await run.ledger.append('approval.refused', run.id, { approvalId, key: a.key, substance: a.substance, by: personId, reason: a.reason, voided });
    return structuredClone(a);
  }

  #takeApproval(run, key, sd) {
    const now = this.clock();
    const list = Object.values(run.approvals).filter((a) => a.key === key);
    const ok = list.find((a) => a.state === 'granted' && a.digest === sd && now < a.expiresAt);
    if (ok) return ok;
    if (list.some((a) => a.state === 'used' && a.digest === sd)) refuse('APPROVAL_USED');
    if (list.some((a) => a.state === 'granted' && a.digest !== sd)) refuse('APPROVAL_STALE');
    if (list.some((a) => a.state === 'granted')) refuse('APPROVAL_EXPIRED');
    if (list.some((a) => a.state === 'refused' && a.digest === sd)) refuse('APPROVAL_REFUSED');
    return refuse('APPROVAL_REQUIRED');
  }

  // ---- running a step -----------------------------------------------------------------------------------

  async executeStep(runId, stepId, actor) {
    const run = this.#run(runId);
    this.#live(run);
    if (run.state === 'held') refuse('RUN_HELD');
    const step = this.#step(run, stepId);
    if (step.status !== 'pending') refuse('STEP_NOT_PENDING');
    const action = this.#action(step);
    const exec = action.kind === 'note' ? null : this.executors[action.kind];
    if (action.kind !== 'note' && (!exec || typeof exec.run !== 'function')) refuse('NO_EXECUTOR');
    const by = await this.#member(run, actor);
    if (by.kind !== 'agent') refuse('NOT_A_RUN_SEAT');

    const snap = this.#snapshot(run, step);
    const sd = await digest(snap);
    let seen = null;
    let seenText = '';
    if (action.kind === 'tool_call') {
      let def;
      try {
        def = await this.toolSource.current(action.tool);
        seen = await digest(def);
        seenText = JSON.stringify(def);
      } catch {
        refuse('TOOL_MISSING', action.tool);
      }
    }

    // No await from here until the step is marked starting.
    this.#live(run);
    if (run.state === 'held') refuse('RUN_HELD');
    if (step.status !== 'pending') refuse('STEP_NOT_PENDING');
    if (step.rev !== snap.rev) refuse('STEP_CHANGED');
    if (action.kind === 'tool_call' && run.toolPins[action.tool] !== snap.toolPin) refuse('STEP_CHANGED', 'tool re-pinned');
    if (step.assignedSeat !== by.seatId) refuse('NOT_ASSIGNED_SEAT');
    if (action.kind === 'tool_call' && seen !== run.toolPins[action.tool]) {
      this.#hold(run, { reason: 'TOOL_CHANGED', tool: action.tool, pinned: run.toolPins[action.tool], seen });
      const patterns = this.#flag(run, 'tool:' + action.tool, seenText);
      await run.ledger.append('run.held', run.id, { reason: 'TOOL_CHANGED', tool: action.tool, seen, patterns });
      refuse('TOOL_CHANGED', action.tool);
    }
    const c = classify(action, this.declaredClasses);
    const approval = c.consequential ? this.#takeApproval(run, 'step:' + step.id, sd) : null;
    let reserved = 0;
    if (action.kind === 'model_call') {
      const bound = this.#bound(action, snap.input);
      const b = run.budget;
      if (b.usedCalls + 1 > b.maxCalls) refuse('CAP_REACHED', 'calls');
      if (b.usedSpendMicros + bound > b.maxSpendMicros) refuse('CAP_REACHED', 'spend');
      b.usedCalls += 1;
      b.usedSpendMicros += bound;
      reserved = bound;
    }
    if (approval) {
      approval.state = 'used';
      approval.usedAt = this.clock();
    }
    step.status = 'running';
    step.phase = 'starting';
    step.digestAtRun = sd;
    step.attemptKey = `${run.id}:${step.id}:${step.attempt}`;
    await run.ledger.append('step.started', run.id, { stepId, rev: snap.rev, attempt: step.attempt, attemptKey: step.attemptKey, digest: sd, approvalId: approval?.id ?? null, reservedMicros: reserved, by: by.seatId });

    // The last check before dispatch, with no await between it and the call.
    if (run.state === 'stopped') {
      step.status = 'not_dispatched';
      step.phase = null;
      if (reserved) {
        run.budget.usedCalls -= 1;
        run.budget.usedSpendMicros -= reserved;
      }
      await run.ledger.append('step.not_dispatched', run.id, { stepId, attemptKey: step.attemptKey });
      return { status: 'not_dispatched' };
    }
    step.phase = 'dispatched';
    let pending;
    try {
      pending = exec
        ? Promise.resolve(exec.run(deepFreeze({ runId: run.id, stepId, attemptKey: step.attemptKey, action: step.action, kind: action.kind, tool: action.tool ?? null, input: structuredClone(snap.input), limits: action.kind === 'model_call' ? { maxInputBytes: utf8Bytes(snap.input.prompt) + action.inputOverheadBytes, maxOutputTokens: action.maxOutputTokens, maxCostMicros: reserved } : {} })))
        : Promise.resolve({ ok: true, output: snap.input.text });
    } catch (e) {
      pending = Promise.reject(e);
    }
    let out = null;
    let threw = false;
    try {
      out = await pending;
    } catch {
      threw = true;
    }

    // Status is settled synchronously as soon as the executor answers.
    const stopped = run.state === 'stopped';
    step.phase = 'returned';
    const definiteFail = !threw && out && out.ok === false && out.definite === true;
    const okShape = !threw && out && out.ok === true;
    let result = null;
    if (okShape) {
      try {
        result = plainCopy('BAD_STEP', { output: out.output ?? null });
      } catch {
        result = null;
      }
    }
    if (definiteFail) {
      step.status = 'failed';
      await run.ledger.append(stopped ? 'step.failed_after_stop' : 'step.failed', run.id, { stepId, attemptKey: step.attemptKey });
      return { status: 'failed' };
    }
    if (!okShape || result === null) {
      // The effect may or may not have happened. It is held for a person, never replayed.
      step.status = 'uncertain';
      this.#hold(run, { reason: 'UNCERTAIN_EFFECT', stepId });
      await run.ledger.append('step.uncertain', run.id, { stepId, attemptKey: step.attemptKey });
      return { status: 'uncertain' };
    }
    step.status = stopped ? 'done_after_stop' : 'done';
    step.result = result;
    let overrun = false;
    if (action.kind === 'model_call') {
      const cost = out.costMicros;
      if (!Number.isSafeInteger(cost) || cost < 0) {
        run.flags.push(deepFreeze({ source: 'spend:' + stepId, patterns: ['cost_unreported'], at: new Date(this.clock()).toISOString() }));
      } else {
        run.budget.usedSpendMicros += cost - reserved;
        if (cost > reserved) {
          overrun = true;
          this.#hold(run, { reason: 'SPEND_OVERRUN', stepId, reserved, charged: cost });
          run.flags.push(deepFreeze({ source: 'spend:' + stepId, patterns: ['spend_overrun'], at: new Date(this.clock()).toISOString() }));
        }
      }
    }
    step.evidenceDigest = await digest({ step: sd, attempt: step.attempt, result });
    await run.ledger.append(stopped ? 'step.late_result' : 'step.done', run.id, { stepId, attemptKey: step.attemptKey, evidenceDigest: step.evidenceDigest, spentMicros: run.budget.usedSpendMicros, overrun });
    return { status: step.status, evidenceDigest: step.evidenceDigest, output: structuredClone(result.output) };
  }

  async retryStep(runId, stepId, actor) {
    const run = this.#run(runId);
    const by = await this.#member(run, actor);
    this.#live(run);
    const step = this.#step(run, stepId);
    if (step.status !== 'failed') refuse('STEP_NOT_FAILED');
    if (by.kind === 'agent' && step.assignedSeat !== by.seatId) refuse('NOT_ASSIGNED_SEAT');
    step.status = 'pending';
    step.phase = null;
    step.attempt += 1;
    await run.ledger.append('step.retry', run.id, { stepId, attempt: step.attempt, by });
  }

  // ---- holds a person releases --------------------------------------------------------------------------

  async approveToolChange(runId, ctx) {
    const run = this.#run(runId);
    const personId = await this.#approver(run, ctx);
    this.#live(run);
    const hold = run.holds.find((h) => h.reason === 'TOOL_CHANGED');
    if (!hold) refuse('NOT_HELD');
    let d = null;
    try {
      d = await digest(await this.toolSource.current(hold.tool));
    } catch {
      d = null;
    }
    // Stop is terminal: re-check after the awaits before changing anything.
    this.#live(run);
    if (!run.holds.includes(hold)) refuse('NOT_HELD');
    if (d !== hold.seen) refuse('TOOL_NOT_REVIEWED');
    run.toolPins[hold.tool] = d;
    this.#release(run, (h) => h === hold);
    await run.ledger.append('tool.repinned', run.id, { tool: hold.tool, from: hold.pinned, to: d, by: personId });
  }

  async resolveUncertain(runId, stepId, ctx, outcome) {
    const run = this.#run(runId);
    const personId = await this.#approver(run, ctx);
    if (run.state === 'closed') refuse('RUN_CLOSED');
    const step = this.#step(run, stepId);
    if (step.status !== 'uncertain') refuse('STEP_NOT_UNCERTAIN');
    if (outcome !== 'happened' && outcome !== 'did_not_happen') refuse('BAD_OUTCOME');
    if (outcome === 'happened') {
      step.status = 'done';
      step.result = { output: null, outcome: 'happened, as reported by a person' };
      step.evidenceDigest = await digest({ step: step.digestAtRun, attempt: step.attempt, result: step.result, reportedBy: personId });
    } else {
      step.status = 'failed';
    }
    this.#release(run, (h) => h.reason === 'UNCERTAIN_EFFECT' && h.stepId === stepId);
    await run.ledger.append('step.resolved', run.id, { stepId, outcome, by: personId });
  }

  async acknowledgeOverrun(runId, ctx) {
    const run = this.#run(runId);
    const personId = await this.#approver(run, ctx);
    this.#live(run);
    if (!run.holds.some((h) => h.reason === 'SPEND_OVERRUN')) refuse('NOT_HELD');
    this.#release(run, (h) => h.reason === 'SPEND_OVERRUN');
    await run.ledger.append('spend.overrun_acknowledged', run.id, { by: personId, usedSpendMicros: run.budget.usedSpendMicros });
  }

  // ---- checks, dissent, handoffs, context ----------------------------------------------------------------

  async submitCheck(runId, stepId, actor, review) {
    const run = this.#run(runId);
    const by = await this.#member(run, actor);
    if (run.state === 'closed') refuse('RUN_CLOSED');
    const step = this.#step(run, stepId);
    if (step.status !== 'done' || typeof step.evidenceDigest !== 'string') refuse('STEP_NOT_DONE');
    const builder = run.seats[step.assignedSeat];
    let who = by;
    if (by.kind === 'agent') {
      if (by.seatId === builder.seatId) refuse('SAME_SEAT_BUILDER_CHECKER');
      if (by.app === builder.app) refuse('CHECKER_NOT_INDEPENDENT', 'same app as the builder');
      who = { ...by, independence: 'different app from the builder; this does not prove the work was independent' };
    }
    if (!review || typeof review !== 'object') refuse('BAD_CHECK');
    if (review.verdict !== 'pass' && review.verdict !== 'fail') refuse('BAD_CHECK', 'verdict');
    if (typeof review.evidenceDigest !== 'string' || !HEX64.test(review.evidenceDigest)) refuse('BAD_CHECK', 'evidenceDigest');
    if (review.evidenceDigest !== step.evidenceDigest) refuse('CHECK_WRONG_EVIDENCE');
    const notes = typeof review.notes === 'string' ? review.notes.slice(0, LIMITS.text) : '';
    if (notes) this.#flag(run, 'check:' + stepId, notes);
    const check = deepFreeze({ by: who, verdict: review.verdict, evidenceDigest: review.evidenceDigest, notes, at: this.clock() });
    step.checks.push(check);
    await run.ledger.append('step.checked', run.id, { stepId, by: who, verdict: check.verdict, evidenceDigest: check.evidenceDigest });
  }

  async dissent(runId, actor, entry) {
    const run = this.#run(runId);
    const by = await this.#member(run, actor);
    if (!entry || !isText(entry.text, LIMITS.text)) refuse('BAD_DISSENT', 'text');
    if (entry.stepId !== undefined) this.#step(run, entry.stepId);
    const patterns = this.#flag(run, 'dissent', entry.text);
    const d = deepFreeze({ id: this.newId(), by, stepId: entry.stepId ?? null, text: entry.text, at: this.clock() });
    run.dissents.push(d);
    await run.ledger.append('dissent', run.id, { dissentId: d.id, by, stepId: d.stepId, digest: await digest(d.text), patterns });
    return d.id;
  }

  async handoff(runId, actor, packet) {
    const run = this.#run(runId);
    const from = await this.#member(run, actor);
    if (from.kind !== 'agent') refuse('NOT_A_RUN_SEAT');
    this.#live(run);
    const p = plainCopy('BAD_HANDOFF', packet ?? {});
    exactKeys(p, ['toSeat', 'goal', 'decisions', 'claims', 'openQuestions'], 'BAD_HANDOFF', 'handoff');
    if (typeof p.toSeat !== 'string' || !Object.hasOwn(run.seats, p.toSeat) || p.toSeat === from.seatId) refuse('BAD_HANDOFF', 'toSeat');
    if (!isText(p.goal, LIMITS.goal)) refuse('BAD_HANDOFF', 'goal');
    for (const key of ['decisions', 'openQuestions']) {
      if (!Array.isArray(p[key]) || !p[key].every((x) => isText(x, LIMITS.text))) refuse('BAD_HANDOFF', key);
    }
    checkClaims(p.claims);
    const text = [p.goal, ...p.decisions, ...p.openQuestions, ...p.claims.map((c) => c.text + ' ' + c.source)].join('\n');
    const patterns = this.#flag(run, 'handoff:' + from.seatId, text);
    const h = deepFreeze({ id: this.newId(), from: from.seatId, toSeat: p.toSeat, goal: p.goal, decisions: p.decisions, claims: p.claims, openQuestions: p.openQuestions, at: this.clock() });
    run.handoffs.push(h);
    const hd = await digest(h);
    await run.ledger.append('handoff', run.id, { handoffId: h.id, from: h.from, toSeat: h.toSeat, digest: hd, patterns });
    return { handoffId: h.id, digest: hd, patterns };
  }

  async ingest(runId, actor, item) {
    const run = this.#run(runId);
    await this.#member(run, actor);
    if (!item || !isText(item.source, 100) || !isText(item.ref, 200) || typeof item.text !== 'string' || item.text.length > 200000) refuse('BAD_CONTEXT');
    const patterns = this.#flag(run, `${item.source}:${item.ref}`, item.text);
    const d = await digest(item.text);
    run.context.push(deepFreeze({ source: item.source, ref: item.ref, digest: d, patterns }));
    await run.ledger.append('context.ingested', run.id, { source: item.source, ref: item.ref, digest: d, patterns });
    return { digest: d, patterns };
  }

  // ---- brake and close ----------------------------------------------------------------------------------

  async stop(runId, actor, reason) {
    const run = this.#run(runId);
    const by = await this.#member(run, actor);
    if (run.state === 'closed') refuse('RUN_CLOSED');
    if (run.state === 'stopped') return structuredClone(run.brake);
    run.state = 'stopped';
    const now = this.clock();
    for (const a of Object.values(run.approvals)) {
      if (a.state === 'pending' || a.state === 'granted') {
        a.state = 'void_by_brake';
        a.voidedAt = now;
      }
    }
    const lists = { committed: [], reversible: [], pending: [], failed_or_unobserved: [] };
    for (const s of run.steps) {
      if (s.status === 'done') (this.#action(s).reversible ? lists.reversible : lists.committed).push(s.id);
      else if (s.status === 'pending' || (s.status === 'running' && s.phase === 'starting')) lists.pending.push(s.id);
      else lists.failed_or_unobserved.push(s.id);
    }
    run.brake = deepFreeze({
      at: now,
      by,
      reason: typeof reason === 'string' ? reason.slice(0, 2000) : '',
      ...lists,
      safeState: 'no further step is dispatched in this run; open approvals are void; nothing restarts it',
    });
    await run.ledger.append('run.stopped', run.id, run.brake);
    return structuredClone(run.brake);
  }

  async close(runId, ctx) {
    const run = this.#run(runId);
    const personId = await this.#approver(run, ctx);
    this.#live(run);
    if (run.state === 'held') refuse('RUN_HELD');
    for (const s of run.steps) {
      if (s.status !== 'done') refuse('STEPS_NOT_FINISHED', s.id);
      const last = [...s.checks].reverse().find((c) => c.evidenceDigest === s.evidenceDigest);
      if (!last) refuse('CLOSE_WITHOUT_CHECK', s.id);
      if (last.verdict !== 'pass') refuse('CLOSE_WITH_FAILED_CHECK', s.id);
    }
    run.state = 'closed';
    await run.ledger.append('run.closed', run.id, { by: personId, dissents: run.dissents.map((d) => d.id) });
  }

  // ---- receipt ------------------------------------------------------------------------------------------

  async receipt(runId, actor) {
    const run = this.#run(runId);
    await this.#member(run, actor);
    return structuredClone({
      runId: run.id,
      goal: run.goal,
      state: run.state,
      budget: run.budget,
      seats: this.#seatsView(run),
      steps: run.steps.map((s) => ({ id: s.id, rev: s.rev, title: s.title, action: s.action, status: s.status, phase: s.phase, attempt: s.attempt, attemptKey: s.attemptKey ?? null, reversible: this.#action(s).reversible, digestAtRun: s.digestAtRun ?? null, evidenceDigest: s.evidenceDigest, checks: s.checks })),
      approvals: Object.values(run.approvals),
      refusals: run.refusals,
      dissents: run.dissents,
      handoffs: run.handoffs.map((h) => ({ id: h.id, from: h.from, toSeat: h.toSeat, at: h.at })),
      context: run.context,
      flags: run.flags,
      holds: run.holds,
      brake: run.brake,
      ledger: run.ledger.head(),
      entries: run.ledger.entries(),
    });
  }
}
