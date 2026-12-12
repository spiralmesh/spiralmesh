// Standard, global inference in USD per million tokens. The adapter does not request cache writes,
// priority capacity, fast mode or paid tools. A trusted price applies to the exact model and base URL.
const PRICE_SOURCE = 'https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-11-28)';

const ANTHROPIC = ['https://api.anthropic.com'];
const SOL_SOURCE = 'https://developers.openai.com/api/docs/models/gpt-6.2-sol (standard tier, short context)';
// SPIRALMESH's own input bound for the short-context rates. A request whose input bound (one token per prompt byte plus
// message overhead) exceeds it is refused before it is sent, because the long-context rate is not configured here.
export const SHORT_CONTEXT_TOKENS = 100000;

export const DEFAULT_PRICES = Object.freeze({
  'openai_compat:gpt-5.4-mini-2026-03-17': { inputPerMTok: 0.75, cachedInputPerMTok: 0.075, outputPerMTok: 4.5,
    baseUrls: ['https://api.openai.com/v1'], source: 'https://developers.openai.com/api/docs/pricing/ (standard global)' },
  // The cloud route's replacement builder: the standard tier only (sent and required back as "default"), short context
  // only. Cached input has its own rate; reasoning tokens are counted inside the output tokens.
  'openai_compat:gpt-6.2-sol': { inputPerMTok: 2, cachedInputPerMTok: 0.1, outputPerMTok: 10, serviceTier: 'default',
    shortContext: { maxInputTokens: SHORT_CONTEXT_TOKENS }, baseUrls: ['https://api.openai.com/v1'], source: SOL_SOURCE },
  'anthropic:claude-opus-5-5': { inputPerMTok: 4, outputPerMTok: 20, baseUrls: ANTHROPIC, source: PRICE_SOURCE },
  'anthropic:claude-sonnet-5-5': { inputPerMTok: 2, outputPerMTok: 10, baseUrls: ANTHROPIC, source: PRICE_SOURCE },
  'anthropic:claude-fable-5-2': { inputPerMTok: 8, outputPerMTok: 40, baseUrls: ANTHROPIC, source: PRICE_SOURCE },
  'anthropic:claude-haiku-5-5': { inputPerMTok: 0.5, outputPerMTok: 2.5,
    shortPrompt: { maxInputTokens: 100000, inputPerMTok: 0.10, outputPerMTok: 0.50 },
    baseUrls: ANTHROPIC, source: PRICE_SOURCE + ' (upper prompt tier reserved)' },
});

// Resolves the model names that point at one model to one identity: case, surrounding space, a provider prefix
// (anthropic., anthropic/, openai/), a dated snapshot suffix, a Bedrock-style version suffix and Ollama's
// ":latest" tag. Two names this does not join may still serve the same model; that limit is stated on the page.
export function canonicalModel(name) {
  let m = String(name ?? '').trim().toLowerCase();
  m = m.replace(/^(anthropic|openai|google|meta|mistral)[./]/, '');
  m = m.replace(/-v\d+(:\d+)?$/, '');
  m = m.replace(/[-@](20\d{6}|20\d{2}-\d{2}-\d{2})$/, '');
  m = m.replace(/:latest$/, '');
  return m;
}

// Model admission (Codex's preflight). Before any output of a reply is admitted, the
// model the provider reported must equal the approved model exactly or appear in this table under that model's route.
// Nothing else joins two names: not a label, a key, letter case or a dated suffix (canonicalModel serves independence,
// never admission). An entry needs a provider document that names the reported id for that route. None is recorded yet,
// so only the exact approved ids are admitted.
export const REPORTED_MODEL_IDS = Object.freeze({});

export function modelAdmission(table, kind, approved, reported) {
  if (typeof reported !== 'string' || !reported) return { admitted: false, reason: 'missing' };
  if (reported === approved) return { admitted: true, basis: 'exact' };
  const key = `${kind}:${approved}`;
  const listed = table && Object.hasOwn(table, key) ? table[key] : null;
  return Array.isArray(listed) && listed.includes(reported) ? { admitted: true, basis: 'mapped' } : { admitted: false, reason: 'mismatch' };
}

// A price rule that names a billing tier covers replies on that tier only: a reply that reports any other tier, or none, is
// unpriced. A rule that names no tier covers any. The engine applies this one predicate to every reply it reads: the cloud
// turn returns an uncovered reply unread, before any content is parsed, and settlement holds it unpriced before any usage is
// priced, whether or not its content could be used (Codex's billing review of b313812, problem 1).
export function tierCovered(requiredTier, reportedTier) {
  return !requiredTier || reportedTier === requiredTier;
}

// A price applies only to its own model at one of its own billing endpoints.
export function trustedPrice(table, kind, model, baseUrl) {
  const t = table[`${kind}:${model}`];
  if (!t || !Array.isArray(t.baseUrls) || !t.baseUrls.includes(baseUrl)) return null;
  if (![t.inputPerMTok, t.outputPerMTok].every(rate => Number.isFinite(rate) && rate >= 0 && Number.isSafeInteger(rate * 1e6))) return null;
  return t;
}
