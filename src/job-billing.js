// The controller may reserve a conservative upper tier. Settlement uses reported usage and the
// applicable standard tariff. Provider statements are external to this local ledger.
export function estimateUsage(conn, usage, tariff) {
  let input = conn.prices.inMicrosPerMTok / 1e6;
  let output = conn.prices.outMicrosPerMTok / 1e6;
  let tier = 'standard';
  if (tariff?.shortPrompt && usage.inputTokens <= tariff.shortPrompt.maxInputTokens) {
    ({ inputPerMTok: input, outputPerMTok: output } = tariff.shortPrompt);
    tier = 'short prompt';
  } else if (tariff?.shortPrompt) tier = 'long prompt';
  let cached = 0;
  let cachedRate = input;
  if (tariff?.cachedInputPerMTok !== undefined && Number.isSafeInteger(usage.cachedInputTokens)
      && usage.cachedInputTokens >= 0 && usage.cachedInputTokens <= usage.inputTokens) {
    cached = usage.cachedInputTokens;
    cachedRate = tariff.cachedInputPerMTok;
  }
  const actual = Math.ceil((usage.inputTokens - cached) * input + cached * cachedRate)
    + Math.ceil(usage.outputTokens * output);
  return { actual, tier, inputPerMTok: input, outputPerMTok: output, cachedInputPerMTok: cachedRate,
    cachedTokensApplied: cached, currency: 'USD', basis: 'provider-reported usage and configured tariff' };
}

export function billingView(counters, fundingMode) {
  const dollars = micros => (micros / 1e6).toFixed(6);
  if (fundingMode === 'chatgpt_plan') return {
    fundingMode, currency:'USD', apiKeySpendUsd:'0.000000', reservedUsd:'0.000000',
    usageEstimateUsd:null, confirmedChargeUsd:null, unknownLiabilityUsd:null, remainingPlanAllowance:null,
    note:'This job uses your ChatGPT plan. API-key spend is $0. OpenAI manages your subscription, account credits and usage limits. Plan usage and account charges have no local dollar estimate.',
  };
  return {
    currency: 'USD', reservedUsd: dollars(counters.reservedMicros),
    usageEstimateUsd: dollars(counters.spentMicros), confirmedChargeUsd: null,
    unknownLiabilityUsd: dollars(counters.unknownMicros),
    ...(counters.unpricedHold ? {unpricedExposure:true, noteOnHold:'The quoted reserve is held. The actual external price is unknown and may exceed the reserve.'} : {}),
    note: 'Usage estimates use reported token counts. Provider-confirmed charges require an independent billing record.',
  };
}
