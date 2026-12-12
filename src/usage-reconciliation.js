// The reconciliation of a reply's reported usage with itself and with its own request (Codex's review of 7701d60, correction
// 1, and the runner review of the corrections to 7701d60). The reviewer qualification runner (src/reviewer-qualification.js)
// holds a frozen reply on it. Since Codex's review of 307d56f ("Ordinary customer jobs") every ordinary Anthropic reply is held
// on the same checks: the Anthropic adapter reports what each usage block says (usageReport, read in src/adapters/models.js),
// and the engine's settlement holds a reply whose usage contradicts itself or its request, or cannot be read, before anything
// from it is used or any further paid call is scheduled (src/jobs.js #settle). Since Codex's review of 73e7548
// every paid OpenAI reply is held the same way, from the OpenAI adapter's report (chatUsageReport below).
// usage is the adapter's decoded usage (two counts by then); raw is the usage block as the reply sent it. Each check returns
// the first contradiction, or null.
import { estimateUsage } from './job-billing.js';

const count = n => Number.isSafeInteger(n) && n >= 0;
// An output breakdown is absent or null, or an object whose thinking tokens, a portion of the billed output, are a count no
// greater than the output where it names them, and whose every other member is a count too: a member that is not a count
// (text, null, a fraction, a negative number, a list or an object) is output_details_malformed, as OpenAI's completion
// breakdown holds such a member (chatUsageReport below; the review of 0.8.8-beta.8). The thinking check runs first.
export function detailsContradiction(details, outputTokens) {
  if (details === undefined || details === null) return null;
  if (typeof details !== 'object' || Array.isArray(details)) return 'output_details_malformed';
  const thinking = details.thinking_tokens;
  if (!(thinking === undefined || (count(thinking) && thinking <= outputTokens))) return 'thinking_exceeds_output';
  return Object.values(details).every(count) ? null : 'output_details_malformed';
}
// A usage step (usage.iterations, which the adapter admits with at most one entry) is the reply's own message: the
// documented type 'message', the approved model where it names one, the top level's input and output counts, its own
// thinking within its output, no other count but zero, and the standard tier and speed and global inference where it names
// them. The requests ask for no fallback, advisor, compaction, tool or cache, so any other step is usage they cannot have
// produced (the runner review of the corrections to 7701d60). Its cache write and cache read counts, which the provider's
// step schema types as whole numbers, are absent or zero; one written as text or given as null does not agree. Every block
// or list it holds other than its output breakdown (which the check above reads) holds only zeros: a cache or server tool
// block, any other block, a list, or usage steps of its own (the review of 0.8.8-beta.8).
const STEP_TOKENS = new Set(['input_tokens', 'output_tokens']);
const STEP_LABELS = [['service_tier', 'standard'], ['speed', 'standard'], ['inference_geo', 'global']];
const STEP_CACHE_COUNTS = ['cache_creation_input_tokens', 'cache_read_input_tokens'];
const stepAgrees = (step, usage, model) => Boolean(step) && typeof step === 'object' && !Array.isArray(step) && step.type === 'message' &&
  (step.model === undefined || step.model === model) && step.input_tokens === usage.inputTokens &&
  step.output_tokens === usage.outputTokens && !detailsContradiction(step.output_tokens_details, step.output_tokens) &&
  STEP_LABELS.every(([name, value]) => step[name] === undefined || step[name] === value) &&
  STEP_CACHE_COUNTS.every(name => step[name] === undefined || step[name] === 0) &&
  Object.entries(step).every(([name, v]) => typeof v === 'number' ? STEP_TOKENS.has(name) || v === 0
    : name === 'output_tokens_details' || !v || typeof v !== 'object' || Object.values(v).every(n => n === 0));
// Usage that contradicts itself: its output breakdown, or a usage step, does not agree with the counts it reports. model is
// the approved model.
export function selfContradiction(usage, raw, model) {
  const details = detailsContradiction(raw?.output_tokens_details, usage.outputTokens);
  if (details) return details;
  const steps = raw?.iterations;
  return steps === undefined || (Array.isArray(steps) && steps.every(step => stepAgrees(step, usage, model))) ? null : 'iteration_contradicts_usage';
}
// Usage that contradicts its request: its input past the request's input bound, or its output past its output limit.
export function limitContradiction(usage, limits) {
  if (usage.inputTokens > limits.inputBound) return 'input_exceeds_bound';
  return usage.outputTokens > limits.maxOutputTokens ? 'output_exceeds_limit' : null;
}
// A charge in micro-dollars that a ledger entry can carry: at most the largest safe integer.
export const safeMicros = micros => Math.min(micros, Number.MAX_SAFE_INTEGER);
// A token count a reply reports, read only to price a liability: any number that is not negative, a fraction or a number
// past the safe integers included. Anything else reports none.
const reportedTokens = n => typeof n === 'number' && n >= 0 ? n : 0;
// The largest input and the largest output a usage block reports: its thinking tokens and each usage step included, and a
// count reported alone priced alone.
export function reportedUsage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { inputTokens: 0, outputTokens: 0 };
  const parts = [raw, ...(Array.isArray(raw.iterations) ? raw.iterations.filter(step => step && typeof step === 'object') : [])];
  return { inputTokens: Math.max(...parts.map(u => reportedTokens(u.input_tokens))),
    outputTokens: Math.max(...parts.flatMap(u => [reportedTokens(u.output_tokens), reportedTokens(u.output_tokens_details?.thinking_tokens)])) };
}
// The usage a reply reported, priced at the trusted price (bound.rates and bound.tariff): its largest input and its largest
// output. A known liability that a charge left unknown is never counted below (the same correction, and the runner review
// of the corrections to 7701d60).
export function reportedMicros(raw, bound) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 0;
  return safeMicros(estimateUsage({ prices: bound.rates }, reportedUsage(raw), bound.tariff).actual);
}

// The usage categories an Anthropic usage block, and each of its usage steps, may report as a block of counts: cache writes
// by duration (cache_creation) and server tool requests (server_tool_use). Each block is absent or an object whose every
// member is a count, an explicit zero included. A block that is anything else (null, a list, text or a number), or a member
// that is not a count (a fraction, text, a negative number, null, a list or an object), cannot be read: the adapter decodes
// no usage from it and the report below names it usage_unreadable, so the engine holds the reply as it holds any usage it
// cannot read (a billing-input review of 0.8.8-beta.7). A count other than zero in a block that can be read is a category no
// price here covers, which the adapter refuses unread as before. The provider's schema allows either block to be null at the
// top level, and cache_creation to be null in a usage step. Null fails closed here on purpose, as a null tier, speed,
// geography, cache count or list of usage steps does; no recorded reply carries one (the review of 0.8.8-beta.8).
export const USAGE_CATEGORIES = ['cache_creation', 'server_tool_use'];
const countBlock = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(count);
export function categoriesReadable(u) {
  if (!u || typeof u !== 'object' || Array.isArray(u)) return true;
  return USAGE_CATEGORIES.every(name => u[name] === undefined || countBlock(u[name])) &&
    (!Array.isArray(u.iterations) || u.iterations.every(categoriesReadable));
}

// What an Anthropic usage block reports, read from the block as the reply sent it, for the engine's reconciliation of an
// ordinary reply (Codex's review of 307d56f, "Ordinary customer jobs"; the adversarial review of e022e21, problems 1, 2 and
// 4). The adapter attaches it whenever the block says more than the two counts it decoded, or could not be decoded at all
// (src/adapters/models.js):
// - problem: the first contradiction the block shows on its own, or null. It is usage_unreadable when the block is no
//   object or its top-level input or output is not a count (missing, null, text, negative, a fraction or past the safe
//   integers), or when a category block it or one of its usage steps names cannot be read (above), as the runner holds any
//   usage it cannot read; otherwise the checks above, with the approved model; otherwise
//   iteration_contradicts_usage for more than one usage step, since a reply is one message (the adapter flags such a list
//   as a category no price here covers); last, usage_unreadable for a top-level number that is not a count (a fraction, a
//   negative number, or one past the safe integers), or for a block other than the usage steps that holds a member that is
//   not a count. The adapter alone flags such a number as a category no price here covers, whose reply would be used, and
//   such a block as one too, or lets it settle (the review of 0.8.8-beta.8).
// - inputTokens and outputTokens: its largest input and output (reportedUsage), which a held reply's liability is priced
//   from; a count past the safe integers is the largest one.
// - reportedInput, reportedOutput and thinkingTokens: its top-level input and output and its thinking subtotal, each where
//   it is a finite number, which the record of a held reply names.
// - routeConflict: true where its route evidence conflicts (routeConflict below), and absent otherwise.
// Only numbers, a fixed code and that flag cross, never the block's text. reportedModel is the model the reply names.
const SELF_CODES = new Set(['usage_unreadable', 'output_details_malformed', 'thinking_exceeds_output', 'iteration_contradicts_usage']);
const safeCount = n => Math.min(n, Number.MAX_SAFE_INTEGER);
const finite = n => typeof n === 'number' && Number.isFinite(n);
// A reply reports its route in more than one place: the model the reply names and each usage step's, and the tier, speed and
// geography its usage block names and each step's. A step that names one of them otherwise than the reply does (or, where
// the reply names none, otherwise than the standard route the request asked for) is route evidence that conflicts, and no
// trusted rate applies to such a reply's held charge (src/jobs.js #unpricedUsage; Codex's later review note: a
// claude-fable-5-2 reply whose usage block named the standard tier and whose step named the priority tier was priced at the
// standard rate).
const routeConflict = (block, reportedModel) => Array.isArray(block?.iterations) && block.iterations.some(step =>
  Boolean(step) && typeof step === 'object' && !Array.isArray(step) && ((step.model !== undefined && step.model !== reportedModel) ||
    STEP_LABELS.some(([name, value]) => step[name] !== undefined && step[name] !== (block[name] ?? value))));
export function usageReport(raw, model, reportedModel) {
  const block = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const counts = block && count(block.input_tokens) && count(block.output_tokens) ? { inputTokens: block.input_tokens, outputTokens: block.output_tokens } : null;
  const problem = !counts || !categoriesReadable(block) ? 'usage_unreadable' : selfContradiction(counts, block, model) ??
    (Array.isArray(block.iterations) && block.iterations.length > 1 ? 'iteration_contradicts_usage'
      : Object.entries(block).some(([name, v]) => name !== 'iterations' && (typeof v === 'number' ? !count(v)
        : Boolean(v) && typeof v === 'object' && !Object.values(v).every(count))) ? 'usage_unreadable' : null);
  const largest = reportedUsage(block), thinking = block?.output_tokens_details?.thinking_tokens;
  return { problem, inputTokens: safeCount(largest.inputTokens), outputTokens: safeCount(largest.outputTokens),
    ...(finite(block?.input_tokens) ? { reportedInput: block.input_tokens } : {}),
    ...(finite(block?.output_tokens) ? { reportedOutput: block.output_tokens } : {}),
    ...(finite(thinking) ? { thinkingTokens: thinking } : {}), ...(routeConflict(block, reportedModel) ? { routeConflict: true } : {}) };
}
// What an OpenAI chat usage block reports, read from the block as the reply sent it, for the engine's reconciliation of a
// paid OpenAI reply (Codex's review of 73e7548: a gpt-6.2-sol reply that reported 4,097 completion tokens
// against the 4,096 it was sent was measured and used, and the next paid calls followed). The adapter attaches it to every
// reply it reads past its own tier and category checks, usable or not (src/adapters/models.js). The reader there (chatUsage)
// is unchanged; this report reads the same block on its own, so a contradiction beside a category no price here covers is
// named too. As above, only numbers and a fixed code cross:
// - problem: the first contradiction the block shows on its own, or null. It is usage_unreadable when the block is no
//   object, its prompt or completion count is not a count (missing, null, text, negative, a fraction or past the safe
//   integers), or its prompt breakdown is present and not null but no object (what the reader calls missing or malformed);
//   output_details_malformed when its completion breakdown is present and not null but no object; then, under the reader's
//   own codes, a cached, reasoning or text subtotal that is not a count or passes the count it is part of, and a total that
//   is not the prompt and completion counts added. A compatible server's input_tokens and output_tokens are its counts where
//   it names no prompt or completion count, as the reader decodes them. Then, under codes of its own (the adversarial review
//   of e225994), an audio subtotal of either side, or an accepted or rejected prediction subtotal of the completion, that is
//   not a count or passes the count it is part of (the reader flags such a count as a category no price here covers), and
//   a second name for the prompt or completion count (input_tokens beside prompt_tokens, output_tokens beside
//   completion_tokens) that names another value. Subtotals within their count, and names that agree or are absent, change
//   nothing. Last, a member of either breakdown that none of these checks names (image_tokens, cache_write_tokens or any
//   other) and that is not a count (a fraction, text, a negative number, null, a list or an object) is usage_unreadable, as
//   for the category blocks of an Anthropic reply above: the reader reads null there as zero and any other such value as a
//   category no price here covers, whose reply it would use. An explicit zero is a count, and a count other than zero keeps
//   the reader's rule for a category no price here covers. On OpenAI's own endpoint (direct, the reader's own scope), last, a
//   usage member the checks above do not name that is a number but not a count, or a block holding a member that is not a
//   count (null included), is usage_unreadable too: the reader flags the first as a category no price here covers, whose
//   reply it would use, and reads a null member as zero (the review of 0.8.8-beta.8). A member that is text or null at the
//   top level stays a label, and a count other than zero keeps the reader's rule.
// - inputTokens and outputTokens: its largest prompt count (the prompt count, its second name, its cached and its text
//   subtotal) and its largest completion count (the completion count, its second name, its reasoning and its text subtotal),
//   which a held reply's liability is priced from; a count past the safe integers is the largest one. An audio or prediction
//   subtotal is never priced: no price here covers it.
// - reportedInput, reportedOutput, reasoningTokens and totalTokens: its prompt and completion counts, its reasoning subtotal
//   and its total, each where it is a finite number, which the record of a held reply names.
export const CHAT_CONTRADICTIONS = new Set(['cached_exceeds_input', 'reasoning_exceeds_output', 'text_exceeds_input', 'text_exceeds_output', 'total_mismatch',
  'audio_exceeds_input', 'audio_exceeds_output', 'accepted_prediction_exceeds_output', 'rejected_prediction_exceeds_output', 'input_count_mismatch',
  'output_count_mismatch']);
const objectOf = v => v && typeof v === 'object' && !Array.isArray(v) ? v : null;
const given = v => v !== undefined && v !== null;
const renamed = (first, second) => given(first) && given(second) && first !== second;
const CHAT_NAMED = new Set(['prompt_tokens', 'completion_tokens', 'total_tokens', 'input_tokens', 'output_tokens', 'prompt_tokens_details', 'completion_tokens_details']);
export function chatUsageReport(raw, direct = false) {
  const u = objectOf(raw);
  const input = u?.prompt_tokens ?? u?.input_tokens, output = u?.completion_tokens ?? u?.output_tokens;
  const ins = objectOf(u?.prompt_tokens_details) ?? {}, outs = objectOf(u?.completion_tokens_details) ?? {};
  const within = (part, whole) => part === undefined || (count(part) && part <= whole);
  const problem = !u || !count(input) || !count(output) || (given(u.prompt_tokens_details) && !objectOf(u.prompt_tokens_details)) ? 'usage_unreadable'
    : given(u.completion_tokens_details) && !objectOf(u.completion_tokens_details) ? 'output_details_malformed'
      : !within(ins.cached_tokens, input) ? 'cached_exceeds_input' : !within(outs.reasoning_tokens, output) ? 'reasoning_exceeds_output'
        : !within(ins.text_tokens, input) ? 'text_exceeds_input' : !within(outs.text_tokens, output) ? 'text_exceeds_output'
          : u.total_tokens !== undefined && u.total_tokens !== input + output ? 'total_mismatch'
            : !within(ins.audio_tokens, input) ? 'audio_exceeds_input' : !within(outs.audio_tokens, output) ? 'audio_exceeds_output'
              : !within(outs.accepted_prediction_tokens, output) ? 'accepted_prediction_exceeds_output'
                : !within(outs.rejected_prediction_tokens, output) ? 'rejected_prediction_exceeds_output'
                  : renamed(u.prompt_tokens, u.input_tokens) ? 'input_count_mismatch' : renamed(u.completion_tokens, u.output_tokens) ? 'output_count_mismatch'
                    : ![...Object.values(ins), ...Object.values(outs)].every(count) ? 'usage_unreadable'
                      : direct && Object.entries(u).some(([name, v]) => !CHAT_NAMED.has(name) && (typeof v === 'number' ? !count(v)
                        : Boolean(v) && typeof v === 'object' && !Object.values(v).every(count))) ? 'usage_unreadable' : null;
  return { problem,
    inputTokens: safeCount(Math.max(reportedTokens(input), reportedTokens(u?.input_tokens), reportedTokens(ins.cached_tokens), reportedTokens(ins.text_tokens))),
    outputTokens: safeCount(Math.max(reportedTokens(output), reportedTokens(u?.output_tokens), reportedTokens(outs.reasoning_tokens), reportedTokens(outs.text_tokens))),
    ...(finite(input) ? { reportedInput: input } : {}), ...(finite(output) ? { reportedOutput: output } : {}),
    ...(finite(outs.reasoning_tokens) ? { reasoningTokens: outs.reasoning_tokens } : {}),
    ...(finite(u?.total_tokens) ? { totalTokens: u.total_tokens } : {}) };
}

// The counts the record of a held reply names, under the provider's own names: the top-level counts and the subtotals its
// report names (the decoded counts where no report reached the engine), and the largest counts the block reported where they
// differ, which its liability is priced from (the adversarial review of e022e21, minor 4).
const RECORD_NAMES = {
  anthropic: [['reportedInput', 'input_tokens'], ['reportedOutput', 'output_tokens'], ['thinkingTokens', 'thinking_tokens']],
  openai_compat: [['reportedInput', 'prompt_tokens'], ['reportedOutput', 'completion_tokens'], ['reasoningTokens', 'reasoning_tokens'], ['totalTokens', 'total_tokens']],
};
export function heldCounts(kind, usage, report) {
  const names = RECORD_NAMES[kind === 'openai_compat' ? kind : 'anthropic'], [[, input], [, output]] = names;
  const reported = report ? Object.fromEntries(names.filter(([key]) => report[key] !== undefined).map(([key, name]) => [name, report[key]]))
    : usage ? { [input]: usage.inputTokens, [output]: usage.outputTokens } : {};
  return { reported, ...(report && (report.inputTokens !== reported[input] || report.outputTokens !== reported[output])
    ? { largest: { [input]: report.inputTokens, [output]: report.outputTokens } } : {}) };
}

// A report as it may cross the adapter boundary (readReply, src/adapters/http.js) and reach the settlement: one of the codes
// above or none, two largest counts no less than zero and within the safe integers (fractions included), finite top-level
// counts, thinking or reasoning subtotal and total where it names them, and routeConflict true where it names it. Anything
// else is no report, and no other member crosses.
const reportCount = n => typeof n === 'number' && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
const REPORT_CODES = new Set([...SELF_CODES, ...CHAT_CONTRADICTIONS]);
const NAMED = ['reportedInput', 'reportedOutput', 'thinkingTokens', 'reasoningTokens', 'totalTokens'];
export function usageReportOf(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r) || !(r.problem === null || REPORT_CODES.has(r.problem)) ||
      !reportCount(r.inputTokens) || !reportCount(r.outputTokens) || !NAMED.every(name => r[name] === undefined || finite(r[name])) ||
      !(r.routeConflict === undefined || r.routeConflict === true)) return null;
  return { problem: r.problem, inputTokens: r.inputTokens, outputTokens: r.outputTokens,
    ...Object.fromEntries(NAMED.filter(name => r[name] !== undefined).map(name => [name, r[name]])), ...(r.routeConflict ? { routeConflict: true } : {}) };
}
