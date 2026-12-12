// Shared stand-ins for the connector engine tests (builder C, DESIGN-CONNECTOR-001-r2 sections 3 to 5 and 7.2). A small
// JavaScript project with two editable files; the card's connections with made-up keys; an in-memory transport in place of
// the network for OpenAI gpt-6.2-sol and Anthropic claude-opus-5-5; the tickets the engine hands its sink; and made-up
// connector sessions that call the engine's ticket routes as the connector service would. No provider, account, real client
// or real Codex is used. Protected checks run for real in the pinned Docker image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { IMAGE } from '../src/project-command.js';
import { openaiCompat, anthropic } from '../src/adapters/models.js';
import { developerSource } from '../src/project-router-v2.js';
import { canonical, digest } from '../src/canon.js';
import { JobEngine } from '../src/jobs.js';
import { MemoryStore } from '../src/store.js';
import { MemoryVault } from '../src/vault.js';

export const PERSON = 'stand-in-person-session';
export const T0 = Date.parse('2026-12-08T13:00:00Z');
const host = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const hasImage = spawnSync('docker', ['--host', host, 'image', 'inspect', IMAGE], { stdio: 'ignore', windowsHide: true, timeout: 5000 }).status === 0;
export const docker = { skip: !hasImage && 'Pinned project-test image unavailable' };

export const OPENAI = 'https://api.openai.com/v1', ANTHROPIC = 'https://api.anthropic.com';
export const SOL = 'gpt-6.2-sol', OPUS = 'claude-opus-5-5';
export const REQUEST = 'Export the sum of two inputs.';
export const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
export const MINUTE = 60_000;

// Two editable files: index.js re-exports lib/op.js, which subtracts.
export function projectOf({ bigText = '' } = {}) {
  const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js', 'lib/op.js'], commands: [['node', 'test/index.js']],
    changes: [{ request: REQUEST, examples: ['Adding two and three returns five.'] }] };
  const files = { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': "module.exports=require('./lib/op');\n" + (bigText ? '// ' + bigText + '\n' : ''),
    'lib/op.js': 'module.exports=(a,b)=>a-b;\n', 'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);" };
  return { files, request: REQUEST };
}
export const FIXED_OP = 'module.exports=(a,b)=>a+b;\n';
export const editable = files => canonical({ 'index.js': files['index.js'], 'lib/op.js': files['lib/op.js'] });

// The in-memory transport: every outgoing request is captured at the transport boundary. handlers.replacement(inputs, n) and
// handlers.reviewer(payload, n) return the reply object; the defaults fix the operator and pass the review.
const reviewerInputs = payload => JSON.parse(payload.messages[0].content.slice(0, payload.messages[0].content.lastIndexOf('\n\n')));
export function transport(t, handlers = {}) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const payload = JSON.parse(opts.body);
    const openai = String(url) === OPENAI + '/chat/completions';
    assert.ok(openai || String(url) === ANTHROPIC + '/v1/messages', String(url));
    const record = { provider: openai ? 'openai' : 'anthropic', raw: opts.body, payload };
    sent.push(record);
    const n = sent.filter(s => s.provider === record.provider).length;
    if (handlers.gate) await handlers.gate(record, n);
    if (openai) {
      const inputs = JSON.parse(payload.messages[1].content.slice('APPROVED INPUTS:\n'.length));
      record.inputs = inputs;
      // The default replacement fixes the operator in the saved files it was given, whichever wrong one they hold.
      const wrong = ['a-b', 'a*b', 'a/b'].find(op => inputs.editableFiles['lib/op.js'].includes(op));
      const reply = (handlers.replacement ?? (() => ({ tool: 'check_edit', edits: wrong ? [{ path: 'lib/op.js', find: wrong, replace: 'a+b' }] : [] })))(inputs, n);
      return Response.json({ model: SOL, service_tier: 'default', choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400, completion_tokens_details: { reasoning_tokens: 120 } } });
    }
    record.inputs = reviewerInputs(payload);
    const reply = (handlers.reviewer ?? (p => ({ decision: 'pass', findings: [], reviewBinding: reviewerInputs(p).reviewBinding })))(payload, n);
    return Response.json({ model: OPUS, content: [{ type: 'text', text: JSON.stringify(reply) }], stop_reason: 'end_turn',
      usage: { input_tokens: 2000, output_tokens: 300, service_tier: 'standard' } });
  });
  return sent;
}

// An engine on a controlled clock, with the API adapters, the made-up keys' vault and an in-memory store. tickets collects what
// the engine hands the connector service's sink; changes counts the file rewrites it asks for.
export function engineOf({ store = new MemoryStore(), vault = new MemoryVault(), lockWaitMs = 200 } = {}) {
  let now = T0, n = 0;
  const tickets = [], changes = [];
  const engine = new JobEngine({ personVerifier: async ctx => ctx === PERSON ? { ok: true, personId: 'owner' } : { ok: false },
    workers: { openai_compat: openaiCompat, anthropic }, vault, store, clock: () => now, lockWaitMs,
    newId: prefix => `${prefix}-${String(++n).padStart(3, '0')}` });
  engine.onConnectorTokens = (jobId, list) => tickets.push(...list.map(ticket => ({ jobId, ...ticket })));
  engine.onConnectorChange = jobId => changes.push(jobId);
  return { engine, store, vault, tickets, changes, clock: () => now, advance: ms => { now += ms; }, set: ms => { now = ms; } };
}

export async function connections(engine, { reader = false } = {}) {
  const codex = await engine.addConnection(PERSON, { kind: 'manual', connector: { client: 'codex' } });
  const replacement = await engine.addConnection(PERSON, { kind: 'openai_compat', label: 'OpenAI gpt-6.2-sol', model: SOL, baseUrl: OPENAI,
    key: 'made-up-openai-key-for-tests-0123', capabilities: ['build'], maxOutputTokens: 4096, timeoutMs: 60_000 });
  const reviewer = await engine.addConnection(PERSON, { kind: 'anthropic', label: 'Anthropic claude-opus-5-5', model: OPUS, baseUrl: ANTHROPIC,
    key: 'made-up-anthropic-key-for-tests-0123', capabilities: ['review'], maxOutputTokens: 8000, timeoutMs: 60_000 });
  const claude = await engine.addConnection(PERSON, { kind: 'manual', label: 'Claude Code terminal (MCP)', capabilities: ['build'] });
  const readerConn = reader ? await engine.addConnection(PERSON, { kind: 'manual', connector: { client: 'claude' } }) : null;
  return { codex, replacement, reviewer, claude, reader: readerConn };
}

// The spec of a connector card, in the shape the page sends (ui/developer-ui.js connectorCardSpec): the Codex steps beside the
// caps, from which the engine reads the API calls, the deadline and the dollars. first: 'codex' or 'claude'; backup: 'api',
// 'codex' or 'none'; alternate and reader: booleans.
export function cardSpec(project, w, { first = 'codex', backup = 'api', alternate = false, reader = false, steps = 3, apiCalls = 6, usd = 2,
  minutes = 240, controlledInterruption, extra = {} } = {}) {
  const source = developerSource(project);
  const launches = first === 'claude' ? 1 : 0;
  return { projectId: 'static-project-repair', project, builder: (first === 'claude' ? w.claude : w.codex).id, checker: w.reviewer.id,
    backups: backup === 'api' ? [w.replacement.id] : backup === 'codex' ? [w.codex.id] : [], alternates: alternate ? [w.replacement.id] : [],
    readers: reader ? [w.reader.id] : [], autoContinue: true, recoveryTrial: 'rc-connector-v1',
    approvedCheck: { request: project.request, command: source.acceptance.command, filesDigest: source.baselineDigest },
    codexSteps: steps, strictTotalSpend: false,
    ...(controlledInterruption === undefined ? {} : { controlledInterruption }),
    caps: { maxCalls: launches + steps + apiCalls, maxRepairRounds: 1, maxMinutes: minutes, maxCostUsd: usd }, ...extra };
}

// A made-up connector process: its session id (only the SHA-256 reaches the engine) and what its hello reported.
export function session(n = 1, { name = 'codex-mcp-client', version = '0.150.0', family = 'codex' } = {}) {
  return { sha256: sha('made-up-session-' + n), clientName: name, clientVersion: version, family };
}
export const READER_SESSION = session(90, { name: 'claude-code', version: '2.1.332', family: 'claude' });

// Waits until no call or follow-up is still running in the engine.
export async function quiet(engine) {
  const deadline = performance.now() + 25_000;
  while (performance.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5));
    if (engine.inflightCount() === 0) {
      await new Promise(resolve => setImmediate(resolve));
      if (engine.inflightCount() === 0) return;
    }
  }
  throw new Error('the engine never went quiet');
}

export async function refused(promise, code) {
  try {
    await promise;
  } catch (e) {
    assert.equal(e.code, code, e.message);
    return e;
  }
  assert.fail('expected ' + code + ', but it was allowed');
}

// A world: an engine, the card's connections, a job made from spec and approved by the person. bind(client) looks the ticket of
// that client up the way the service does (the SHA-256 of the ticket it holds).
export async function world(t, { card = {}, handlers, reader = card.reader, engine: given, project = projectOf(), approve = true } = {}) {
  const sent = transport(t, handlers);
  const w = given ?? engineOf();
  const conns = await connections(w.engine, { reader });
  const spec = cardSpec(project, conns, card);
  const { job, card: drawn } = await w.engine.createJob(PERSON, spec);
  if (approve) await w.engine.consent(PERSON, job.id, { cardDigest: drawn.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  const bind = client => {
    const ticket = w.tickets.filter(x => x.jobId === job.id && x.client === client).at(-1);
    return ticket ? w.engine.connectorBindingByTokenHash(sha(ticket.token)) : null;
  };
  return { ...w, ...conns, sent, id: job.id, spec, card: drawn, project, bind, job: () => w.engine.state.jobs[job.id], view: () => w.engine.view(job.id) };
}

// A Codex step taken, as the scripted client would take it.
export async function take(w, { s = session(1), reportedModel, lease } = {}) {
  const result = await w.engine.connectorTakeStep(w.bind('codex'), { session: s, ...(reportedModel ? { reportedModel } : {}), ...(lease ? { lease } : {}) });
  return { s, token: result.lease.token, result };
}

// The receipt of a job resealed after a change, for tamper cases.
export async function resealed(receipt, change) {
  const altered = structuredClone(receipt);
  await change(altered);
  let prev = '0'.repeat(64);
  for (const e of altered.events) { e.prev = prev; const { hash, ...body } = e; e.hash = await digest(body); prev = e.hash; }
  altered.anchor = { count: altered.events.length, head: prev };
  delete altered.payloadDigest;
  altered.payloadDigest = await digest(altered);
  return altered;
}

// A store whose next save waits until the test releases it, so a test can hold the job's lock from inside one write.
export class GatedStore extends MemoryStore {
  constructor() { super(); this.gate = null; this.held = null; }
  arm() {
    let release, reached;
    const opened = new Promise(resolve => { release = resolve; });
    const at = new Promise(resolve => { reached = resolve; });
    this.gate = { opened, reached };
    return { release, reached: at };
  }
  async save(state) {
    const gate = this.gate;
    if (gate) { this.gate = null; gate.reached(); await gate.opened; }
    return super.save(state);
  }
}

// What keeps a value from fitting a tool's outputSchema, as a list of places (empty when it fits). It covers the keywords the
// contract's schemas use and reports any other keyword, so a schema change cannot be skipped quietly. The MCP client checks a
// tool's structured result against the same schema, so a result outside it fails in the person's app.
const SCHEMA_WORDS = new Set(['type', 'required', 'properties', 'additionalProperties', 'const', 'enum', 'items', 'maxItems', 'minItems',
  'pattern', 'maxLength', 'minLength', 'minimum', 'maximum', 'oneOf', '$ref', '$defs', 'description', 'title']);
const kindOf = v => v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v;
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function schemaErrors(schema, value, at = '', root = schema, out = []) {
  for (const word of Object.keys(schema)) if (!SCHEMA_WORDS.has(word)) out.push(at + ': unknown keyword ' + word);
  if (schema.$ref) return schemaErrors(root.$defs[schema.$ref.replace('#/$defs/', '')], value, at, root, out);
  if (schema.type) {
    const types = [schema.type].flat(), kind = kindOf(value);
    if (!types.includes(kind) && !(kind === 'integer' && types.includes('number'))) { out.push(at + ': ' + kind + ', not ' + types.join(' or ')); return out; }
  }
  if (Object.hasOwn(schema, 'const') && !sameValue(schema.const, value)) out.push(at + ': not the fixed value');
  if (schema.enum && !schema.enum.some(e => sameValue(e, value))) out.push(at + ': not one of the listed values');
  if (typeof value === 'string') {
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) out.push(at + ': pattern');
    if (schema.maxLength !== undefined && [...value].length > schema.maxLength) out.push(at + ': longer than maxLength');
    if (schema.minLength !== undefined && [...value].length < schema.minLength) out.push(at + ': shorter than minLength');
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) out.push(at + ': below minimum');
    if (schema.maximum !== undefined && value > schema.maximum) out.push(at + ': above maximum');
  }
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) out.push(at + ': more than maxItems');
    if (schema.minItems !== undefined && value.length < schema.minItems) out.push(at + ': fewer than minItems');
    if (schema.items) value.forEach((v, i) => schemaErrors(schema.items, v, at + '[' + i + ']', root, out));
  }
  if (schema.oneOf) {
    const fits = schema.oneOf.filter(s => schemaErrors(s, value, at, root, []).length === 0).length;
    if (fits !== 1) out.push(at + ': fits ' + fits + ' of oneOf');
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const name of schema.required ?? []) if (!Object.hasOwn(value, name)) out.push(at + ': missing ' + name);
    for (const [name, v] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, name)) schemaErrors(schema.properties[name], v, at + '.' + name, root, out);
      else if (schema.additionalProperties === false) out.push(at + ': extra property ' + name);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') schemaErrors(schema.additionalProperties, v, at + '.' + name, root, out);
    }
  }
  return out;
}
