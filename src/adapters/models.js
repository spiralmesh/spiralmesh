// Adapters for real AIs. Each one turns (system, user, max output) into one request and returns
// { text, usage: { inputTokens, outputTokens } | null, model, stopReason }. None of them retries on its own:
// retries, handoffs and money decisions belong to the job engine, so every call stays one recorded attempt.
//
// openai_compat  POST <base>/chat/completions, GET <base>/models. Works with local servers that speak the
//                OpenAI chat format (llama.cpp server, LM Studio, vLLM, Jan, LocalAI, Ollama's compatibility
//                path) and with cloud services that do. Enter the base address including its version path.
// ollama         POST <base>/api/chat, GET <base>/api/tags (the tags list carries each model's digest).
// anthropic      POST <base>/v1/messages with anthropic-version 2026-10-21. That version refuses temperature,
//                top_p and top_k, so none are sent. Text blocks are joined; a refusal stop reason is passed on.
import { requestJson, joinUrl, WorkerError } from './http.js';
import { qualifyOllama, runLocalProjectTurn, localRequest, localGuard } from './local-project.js';
import { runCloudTurn } from './cloud-project.js';
import { categoriesReadable, chatUsageReport, usageReport, USAGE_CATEGORIES } from '../usage-reconciliation.js';

export const ANTHROPIC_VERSION = '2026-10-21';

const tokenCount = n => Number.isSafeInteger(n) && n >= 0;

// Every usage category the chat format documents is reconciled before a charge is computed:
// input, cached input, output, the reasoning tokens counted inside the output, and the text tokens of either side, a
// breakdown priced at that side's rate. Audio, image, cache-write and predicted-output categories are never requested and
// have no configured price. An inconsistent block leaves the usage unknown, so the engine keeps the reservation, and names
// the problem.
const zero = n => n === undefined || n === null || n === 0;
// The categories each detail block may report. Any other category with a count is a charge no price here covers (review
// B, problem 6; a cache write, for one, has its own tariff), so the usage stays unknown and is flagged unpriced_category,
// which holds every further call under the grant (the engine's #settle). text_tokens is documented in both blocks by OpenAI's
// Chat Completions reference (read 2026-12-03), and is no other category (adversarial review of fada47e).
const PROMPT_DETAILS = new Set(['cached_tokens', 'audio_tokens', 'text_tokens']);
const COMPLETION_DETAILS = new Set(['reasoning_tokens', 'audio_tokens', 'accepted_prediction_tokens', 'rejected_prediction_tokens', 'text_tokens']);
const otherCategory = (block, known) => Object.entries(block).some(([name, n]) => !known.has(name) && !zero(n));
// The usage members the same reference documents. On OpenAI's own endpoint any other member that carries a count (a number other
// than zero, or a block holding anything other than zero) is a charge no price here covers too: a cache write reported at
// the top level or in an undocumented block, or input_tokens-style counts (adversarial review of fada47e). A label, such as a
// string, carries no count and is left alone. A compatible server elsewhere is decoded as before.
const CHAT_USAGE = new Set(['prompt_tokens', 'completion_tokens', 'total_tokens', 'prompt_tokens_details', 'completion_tokens_details']);
const counted = n => typeof n === 'number' ? n !== 0 : Boolean(n && typeof n === 'object' && Object.values(n).some(v => !zero(v)));
function chatUsage(u, direct = false) {
  if (u === undefined || u === null) return { usage: null, problem: 'missing' };
  if (typeof u !== 'object') return { usage: null, problem: 'malformed' };
  const input = u.prompt_tokens_details ?? {}, output = u.completion_tokens_details ?? {};
  // A category no price covers is named before any other problem, whatever else the block reports: its charge may pass the
  // reservation, so it must reach the engine's hold rather than settle as an ordinary inconsistency.
  if ((typeof input === 'object' && (!zero(input.audio_tokens) || otherCategory(input, PROMPT_DETAILS))) ||
      (typeof output === 'object' && (![output.audio_tokens, output.accepted_prediction_tokens, output.rejected_prediction_tokens].every(zero) ||
        otherCategory(output, COMPLETION_DETAILS))) ||
      (direct && Object.entries(u).some(([name, n]) => !CHAT_USAGE.has(name) && counted(n))))
    return { usage: null, problem: 'unpriced_category' };
  const i = u.prompt_tokens ?? u.input_tokens;
  const o = u.completion_tokens ?? u.output_tokens;
  const cached = input.cached_tokens, reasoning = output.reasoning_tokens, textIn = input.text_tokens, textOut = output.text_tokens;
  if (!tokenCount(i) || !tokenCount(o) || typeof input !== 'object' || typeof output !== 'object') return { usage: null, problem: 'malformed' };
  if (cached !== undefined && (!tokenCount(cached) || cached > i)) return { usage: null, problem: 'cached_exceeds_input' };
  if (reasoning !== undefined && (!tokenCount(reasoning) || reasoning > o)) return { usage: null, problem: 'reasoning_exceeds_output' };
  if (textIn !== undefined && (!tokenCount(textIn) || textIn > i)) return { usage: null, problem: 'text_exceeds_input' };
  if (textOut !== undefined && (!tokenCount(textOut) || textOut > o)) return { usage: null, problem: 'text_exceeds_output' };
  if (u.total_tokens !== undefined && u.total_tokens !== i + o) return { usage: null, problem: 'total_mismatch' };
  return { usage: { inputTokens: i, outputTokens: o, ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
    ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}) }, problem: null };
}

// OpenAI reports the prompt tokens a request wrote to its prompt cache in prompt_tokens_details.cache_write_tokens. A cache
// write has its own tariff (USD 2.50 per million input tokens for gpt-6.2-sol at 30 minutes), above the input rate every
// reservation uses, so a reply that reports one is held unpriced before its content is read, as a reply on a tier outside
// the price rule is (Codex's billing review of b313812, problem 2). A count that is present and not zero counts as a write.
const cacheWritten = u => Boolean(u && typeof u === 'object' && u.prompt_tokens_details && typeof u.prompt_tokens_details === 'object' &&
  !zero(u.prompt_tokens_details.cache_write_tokens));

// The models on OpenAI's own endpoint whose request takes prompt_cache_options ("Supported for gpt-5.6 and later models", the
// Chat Completions reference read 2026-12-03); of the models priced here, gpt-6.2-sol. Every request to one of them turns the
// implicit cache breakpoint off, on any job, so the generic route writes no cache either (adversarial review of fada47e). An
// older model is sent no such field.
const CACHE_OPTION_MODELS = new Set(['gpt-6.2-sol']);

// A cloud route turn (src/adapters/cloud-project.js) sends its approved request through the same transport, with promptCache
// 'off': OpenAI's implicit cache breakpoint is turned off (prompt_cache_options mode explicit) and the request names no
// explicit one, so it writes no cache entry ("If there are no explicit breakpoints, the request does not use prompt caching").
async function openaiRequest({ connection, secret, system, user, maxOutputTokens, timeoutMs, promptCache = null }) {
  const headers = { 'content-type': 'application/json' };
  if (secret) headers.authorization = 'Bearer ' + secret;
  // OpenAI's own service takes max_completion_tokens for current models; local servers take max_tokens.
  const direct = connection.origin === 'https://api.openai.com';
  const tokenField = direct ? 'max_completion_tokens' : 'max_tokens';
  const cacheOff = direct && (promptCache === 'off' || CACHE_OPTION_MODELS.has(connection.model));
  const body = { model: connection.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], stream: false, [tokenField]: maxOutputTokens,
    ...(direct ? {service_tier:'default', ...(cacheOff ? {prompt_cache_options:{mode:'explicit'}} : {})} : {}) };
  const r = await requestJson(joinUrl(connection.baseUrl, '/chat/completions'), { headers, body, timeoutMs });
  const { usage, problem } = chatUsage(r.json.usage, direct);
  // The reported tier is returned so the engine can hold a reply whose tier its price rule does not cover.
  const billing = { serviceTier: typeof r.json.service_tier === 'string' ? r.json.service_tier : null, ...(problem ? { usageProblem: problem } : {}) };
  // Every reply that is read names its model, its tier and its usage problem, also when it cannot be used, so the engine
  // admits it and applies its price rule first (review A, problem 5; Codex's billing review of b313812, problem 1).
  const reply = { model: typeof r.json.model === 'string' ? r.json.model : null, ...billing };
  // What the usage block reports (src/usage-reconciliation.js), as numbers and a fixed code, travels with every reply read,
  // usable or not, so the engine reconciles it with itself and with this request's limits before anything from the reply is
  // used (Codex's review of 73e7548). A reply refused below for its tier or category carries it too: it is
  // never reconciled, but the engine keeps its counts with its held charge (the same review, its model-mismatch control).
  // On OpenAI's own endpoint the report also reads the usage members its reference does not document (the review of
  // 0.8.8-beta.8).
  const report = { usageReport: chatUsageReport(r.json.usage, direct) };
  if (direct && r.json.service_tier !== undefined && r.json.service_tier !== 'default') {
    throw new WorkerError('unpriced_billing_tier','The response reported a billing tier outside the standard tariff.', { reply: { ...reply, ...report } });
  }
  if (direct && cacheWritten(r.json.usage)) {
    throw new WorkerError('unpriced_billing_tier','The response reported a billing category outside the configured standard tariff.', { reply: { ...reply, ...report } });
  }
  const choice = Array.isArray(r.json.choices) ? r.json.choices[0] : null;
  const text = choice?.message?.content;
  if (choice?.finish_reason === 'content_filter' || (typeof choice?.message?.refusal === 'string' && choice.message.refusal.trim())) {
    return {text:'',usage,model:typeof r.json.model==='string'?r.json.model:null,stopReason:'refusal',...billing,...report};
  }
  if (typeof text !== 'string') throw new WorkerError('provider_error', 'the reply had no message text', { usage, reply: { ...reply, ...report } });
  return { text, usage, model: typeof r.json.model === 'string' ? r.json.model : null, stopReason: choice.finish_reason ?? null, ...billing, ...report };
}

export const openaiCompat = {
  async call(args) { return args.cloudTurn ? runCloudTurn(openaiRequest, args) : openaiRequest(args); },
  async listModels({ connection, secret, timeoutMs }) {
    const headers = {};
    if (secret) headers.authorization = 'Bearer ' + secret;
    const r = await requestJson(joinUrl(connection.baseUrl, '/models'), { method: 'GET', headers, timeoutMs });
    const data = Array.isArray(r.json.data) ? r.json.data : [];
    return { models: data.filter((m) => m && typeof m.id === 'string').map((m) => ({ id: m.id })) };
  },
};

export const ollama = {
  qualify: qualifyOllama,
  // The engine reads this before sending local work, so nothing is sent behind an unreleased request.
  localGuard,
  async call({ connection, system, user, maxOutputTokens, timeoutMs, projectTurn }) {
    if (projectTurn) return runLocalProjectTurn({connection, projectTurn, maxOutputTokens, timeoutMs}, {guard: localGuard});
    const body = { model: connection.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], stream: false, options: { num_predict: maxOutputTokens } };
    const r = await requestJson(joinUrl(connection.baseUrl, '/api/chat'), { headers: { 'content-type': 'application/json' }, body, timeoutMs });
    const text = r.json?.message?.content;
    const i = r.json?.prompt_eval_count;
    const o = r.json?.eval_count;
    const usage = Number.isSafeInteger(i) && Number.isSafeInteger(o) ? { inputTokens: i, outputTokens: o } : null;
    if (typeof text !== 'string') throw new WorkerError('provider_error', 'the reply had no message text', { usage });
    return { text, usage, model: typeof r.json.model === 'string' ? r.json.model : null, stopReason: r.json.done_reason ?? null };
  },
  async listModels({ connection, timeoutMs }) {
    const local = connection.baseUrl === 'http://127.0.0.1:11434' && connection.model === 'article11:3.0' && process.env.SPIRALMESH_OFFLINE_OLLAMA;
    const tags = local ? await localRequest('/api/tags', undefined, timeoutMs) :
      (await requestJson(joinUrl(connection.baseUrl, '/api/tags'), {method:'GET',timeoutMs})).json;
    const list = Array.isArray(tags.models) ? tags.models : [];
    return { models: list.filter((m) => m && typeof (m.name ?? m.model) === 'string').map((m) => ({ id: m.name ?? m.model, digest: typeof m.digest === 'string' ? m.digest : null })) };
  },
};

// The usage fields this adapter knows. Another top-level count, or a usage that reports more than one attempt (each
// attempt bills on its own), is a charge no price here covers: the usage stays unknown and is flagged (review B,
// problem 6). So is another block or list that holds anything other than zero, as on OpenAI's own endpoint (the review of
// 0.8.8-beta.8); the output breakdown is read by the usage report instead. Labels such as a region carry no count and are
// left alone.
const ANTHROPIC_USAGE = new Set(['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'cache_creation',
  'server_tool_use', 'service_tier', 'speed', 'inference_geo', 'iterations']);
// The request body of one Anthropic turn. The reviewer qualification runner (src/reviewer-qualification.js) rebuilds each
// frozen request with it and refuses any whose bytes differ before anything is sent.
export function anthropicBody(connection, system, user, maxOutputTokens) {
  return { model: connection.model, max_tokens: maxOutputTokens, system, messages: [{ role: 'user', content: user }],
    inference_geo: 'global', service_tier: 'standard_only' };
}
// expectBody and capture (requestJson's options, src/adapters/http.js) come only from the reviewer qualification runner: the
// frozen bytes the request must equal, and a record of the exchange. The engine passes neither.
async function anthropicRequest({ connection, secret, system, user, maxOutputTokens, timeoutMs, expectBody = null, capture = null }) {
  if (!secret) throw new WorkerError('auth_failed', 'no key');
  const headers = { 'content-type': 'application/json', 'x-api-key': secret, 'anthropic-version': ANTHROPIC_VERSION };
  const body = anthropicBody(connection, system, user, maxOutputTokens);
  const r = await requestJson(joinUrl(connection.baseUrl, '/v1/messages'), { headers, body, timeoutMs, expectBody, capture });
  const u = r.json.usage ?? {};
  // This adapter requests no cache operations: Anthropic writes or reads a prompt cache only where a request names a
  // breakpoint (cache_control on a block, or the top-level automatic cache_control), and this body names none (its system
  // prompt and its one message are plain strings). Unexpected cache categories have a separate tariff.
  // Fast mode and server tools are never requested either; each has its own tariff. The request names global inference and
  // usage.inference_geo reports where inference ran: any other geography (US-only inference is billed at 1.1 times the
  // standard rate) is outside the configured tariff too (adversarial review of fada47e). Such a reply is refused unread with
  // what its usage block reports (src/usage-reconciliation.js), which the engine keeps with its held charge and never
  // reconciles (Codex's review of 73e7548, its model-mismatch control).
  if ((u.service_tier !== undefined && u.service_tier !== 'standard') || (u.speed !== undefined && u.speed !== 'standard') ||
      (u.inference_geo !== undefined && u.inference_geo !== 'global') ||
      [u.cache_creation_input_tokens,u.cache_read_input_tokens].some(n=>tokenCount(n) && n>0) ||
      USAGE_CATEGORIES.some(name => u[name] && typeof u[name] === 'object' && !Array.isArray(u[name]) && Object.values(u[name]).some(n=>tokenCount(n) && n>0))) {
    throw new WorkerError('unpriced_billing_tier','The response reported a billing category outside the configured standard tariff.',
      { reply: { model: typeof r.json.model === 'string' ? r.json.model : null, serviceTier: typeof u.service_tier === 'string' ? u.service_tier : null,
        usageReport: usageReport(r.json.usage, connection.model, r.json.model) } });
  }
  const cached = [u.cache_creation_input_tokens, u.cache_read_input_tokens];
  const otherCount = Object.entries(u).some(([name, n]) => !ANTHROPIC_USAGE.has(name) && (typeof n === 'number' ? n !== 0
    : name !== 'output_tokens_details' && Boolean(n) && typeof n === 'object' && Object.values(n).some(v => v !== 0))) ||
    (u.iterations !== undefined && (!Array.isArray(u.iterations) || u.iterations.length > 1));
  // A category block (cache_creation or server_tool_use, at the top level or in a usage step) that is no object, or that holds
  // a member that is not a count, cannot be read (src/usage-reconciliation.js): no usage is decoded and the report names it
  // usage_unreadable, so the engine holds the reply as for any usage it cannot read. An explicit zero is a count.
  const usage = !otherCount && tokenCount(u.input_tokens) && tokenCount(u.output_tokens) && cached.every(n => n === undefined || n === 0) &&
    categoriesReadable(u) ? { inputTokens: u.input_tokens, outputTokens: u.output_tokens } : null;
  const blocks = Array.isArray(r.json.content) ? r.json.content : [];
  const text = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
  // A reply also reports what its usage block says (src/usage-reconciliation.js) whenever that is more than the two counts
  // decoded above: when the block names an output breakdown or usage steps, or could not be decoded at all (missing,
  // unreadable, or with a category no price here covers). The report says whether the block contradicts itself or cannot be
  // read, its largest counts, and its top-level counts and thinking subtotal. The engine reconciles it and the counts with
  // the request before anything from the reply is used (Codex's review of 307d56f, "Ordinary customer jobs"; the adversarial
  // review of e022e21, problems 1 and 2). A block decoded into its two counts that names neither reports nothing more. The
  // report also flags a usage step that names another model or route than the reply (Codex's later review note).
  const reported = !usage || u.output_tokens_details !== undefined || u.iterations !== undefined;
  return { text, usage, model: typeof r.json.model === 'string' ? r.json.model : null, stopReason: r.json.stop_reason ?? null,
    serviceTier: typeof u.service_tier === 'string' ? u.service_tier : null,
    ...(reported ? { usageReport: usageReport(r.json.usage, connection.model, r.json.model) } : {}),
    ...(usage ? {} : { usageProblem: !r.json.usage ? 'missing' : otherCount ? 'unpriced_category' : 'malformed' }) };
}

export const anthropic = {
  async call(args) { return args.cloudTurn ? runCloudTurn(anthropicRequest, args) : anthropicRequest(args); },
  async listModels({ connection, secret, timeoutMs }) {
    if (!secret) throw new WorkerError('auth_failed', 'no key');
    const r = await requestJson(joinUrl(connection.baseUrl, '/v1/models'), { method: 'GET', headers: { 'x-api-key': secret, 'anthropic-version': ANTHROPIC_VERSION }, timeoutMs });
    const data = Array.isArray(r.json.data) ? r.json.data : [];
    return { models: data.filter((m) => m && typeof m.id === 'string').map((m) => ({ id: m.id })) };
  },
};
