import { readReply } from './adapters/http.js';

// Only these local labels and validated numeric fields may cross the worker error boundary.
const labels = Object.freeze({
  not_sent:'The service could not be reached.',
  rate_limited:'The service is rate limiting requests; quota exhaustion is not established.',
  quota_exhausted:'The terminal operator reported that its account allowance is exhausted.',
  overloaded:'The service is temporarily overloaded.',
  refused_by_model:'The model declined the request.',
  safety_refusal:'The provider declined the request under its safety policy.',
  cancelled:'The operation was cancelled.',
  local_limit:'The approved local execution limit was reached.',
  local_capability:'The local model could not complete the approved task with its bounded tools and context.',
  local_runtime:'The approved local runtime could not be verified or reached.',
  local_unqualified:'The local worker did not satisfy its execution requirements.',
  auth_failed:'The service refused the credential or account.',
  bad_request:'The service refused the request.',
  provider_error:'The provider could not complete the request.',
  uncertain:'The outcome of the request is unknown.',
  worker_lost:'The native worker process stopped before submitting its result.',
  too_large:'The reply exceeded the size limit.',
  unpriced_billing_tier:'The service reported an unpriced billing tier.',
  model_not_admitted:'The provider reported a model other than the approved one, or none. Nothing from the reply was used.',
  invalid_reply:'The reply did not follow the required format. Nothing from it was used.',
  edit_rejected:'The edits in the reply did not apply to the saved files. Nothing from it was used.',
  review_rejected:'The review did not cite existing code in the reviewed files or did not follow the review format. Nothing from it was used.',
  usage_contradiction:'The provider reported usage that contradicts itself or the request, or that could not be read. Nothing from the reply was used.',
});

const localDetails = new Set(['local_capacity','local_read_manifest','local_read_target','local_reply','local_edit','local_review_truncated']);
const count = n => Number.isSafeInteger(n) && n >= 0;
export function providerFailure(error) {
  const kind = typeof error?.kind === 'string' && Object.hasOwn(labels,error.kind) ? error.kind : 'uncertain';
  const status = Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599 ? error.status : null;
  const u = error?.usage;
  const usage = count(u?.inputTokens) && count(u?.outputTokens) ? {
    inputTokens:u.inputTokens, outputTokens:u.outputTokens,
    ...(count(u.cachedInputTokens) && u.cachedInputTokens <= u.inputTokens ? {cachedInputTokens:u.cachedInputTokens} : {}),
  } : null;
  // A read reply's reported model, billing tier and usage problem cross the boundary only for model admission and its price
  // rule (src/jobs.js #settle); they are never stored here.
  const reply = error?.reply && typeof error.reply === 'object' ? {reply:readReply(error.reply)} : {};
  return {kind, status, message:labels[kind], usage, ...reply, ...(kind.startsWith('local_') && localDetails.has(error?.detailCode) ? {detailCode:error.detailCode} : {}), ...(Number.isSafeInteger(error?.retryAfterMs) && error.retryAfterMs >= 0 ? {retryAfterMs:error.retryAfterMs} : {})};
}

// Preserve old checkpoints for fixed diagnostics the bundled adapters could safely emit.
// Any other provider attempt message (including a truncated upstream string) is replaced.
const priorSafe = new Set(['no answer before the deadline','the reply did not finish before the deadline','the reply broke off',
  'usage or rate limit','the key or account was refused','the request was refused','the service failed','the reply was not JSON',
  'the reply was larger than allowed','the reply had no message text','the connection failed','no key',
  'The response reported a billing tier outside the standard tariff.','The response reported a billing category outside the configured standard tariff.',
  'The service reported a usage limit.','stand-in is unavailable','stand-in hit its usage limit','stand-in did not answer in time']);
export function upgradeAttemptDiagnostic(attempt) {
  const old = attempt.error;
  if (!old || !Object.hasOwn(old,'status')) return false;
  const {kind,status,message} = providerFailure(old);
  if (old.kind === kind && old.status === status && (old.message === message || priorSafe.has(old.message))) return false;
  attempt.error = {kind,status,message};
  return true;
}
