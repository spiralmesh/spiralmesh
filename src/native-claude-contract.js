export const claudeModel = 'claude-sonnet-5-5';
// The route id of every Claude Code card. It stays anthropic_subscription in this build for every sign-in; the sign-in
// itself is recorded as optional fields on each launch record and on the evidence (claudeSignIn below).
export const claudeProvider = 'anthropic_subscription';
export const claudeSource = 'claude_code_interactive';
// The supervisor path that decided a Claude Code attempt (src/native-claude.js finish): the launch, the startup or prompt
// hook, a model switch, a PreToolUse, a save as it ran, the Stop answer, the audit after Stop, a StopFailure, the audit at
// exit, the session's end, the owner's Stop, withdrawn authority or the deadline. Evidence from before this field names none.
export const claudeDecisionPaths = Object.freeze(['launch','startup','prompt','model_switch','pretooluse','save','stop','settle',
  'stop_failure','exit_audit','session_end','owner_stop','authority','deadline']);

// How the person chooses that Claude Code signs in: (plan) with a Claude plan, (api_key) with the Anthropic API key the
// person typed into SPIRALMESH, which SPIRALMESH gives Claude Code only through ANTHROPIC_API_KEY in its process
// environment, or (other) with another sign-in set up in Claude Code itself.
export const claudeSignInChoices = Object.freeze(['plan','api_key','other']);
// The sign-in rule a Claude Code card made by this release records (recoveryTrial.primarySignIn). The card binds no sign-in:
// at each Start the person chooses one of claudeSignInChoices and ticks the acknowledgment of how Claude Code's use is
// billed with that choice, and the launch record and the evidence name that acknowledged choice (billingAcknowledged)
// beside the sign-in Claude Code reported. A card without the rule was made before the choice: its Start keeps the
// usage-credits confirmation and a Claude plan.
export const claudeSignInRule = 'chosen_at_each_start';
export const claudeChoiceCard = policy => Boolean(policy) && policy.primaryProvider === claudeProvider && policy.primarySignIn === claudeSignInRule;
// Every apiProvider value Claude Code 2.1.332 reports, with the company that bills use through it.
export const claudeApiProviders = Object.freeze({firstParty:'anthropic', bedrock:'aws', mantle:'aws', anthropicAws:'aws',
  vertex:'google', anthropicGoogleCloud:'google', foundry:'microsoft', gateway:'gateway_operator'});
// The service each apiProvider names: where Claude Code sends the task and the project copy, for the page and the card.
export const claudeProviderNames = Object.freeze({firstParty:'Anthropic', bedrock:'Amazon Bedrock', mantle:'Amazon Bedrock (Mantle)',
  vertex:'Google Cloud Agent Platform', foundry:'Microsoft Foundry', anthropicAws:'Claude Platform on AWS',
  anthropicGoogleCloud:'Claude on Google Cloud', gateway:'a Claude apps gateway'});
const tierNames = {pro:'Pro', max:'Max', ultra:'Ultra', team:'Team', enterprise:'Enterprise'};
// beta.10 phase 1: the providers whose sign-in this release accepts although no real run has gone through it. Amazon Bedrock
// and its Mantle endpoint serve the approved model under their own ids (claudeServedModels below), which SPIRALMESH read in
// Claude Code's code only. Wherever such a sign-in is named to the person, its name says so; a session that names another
// model id there ends uncertain under the served-model rule (src/claude-native-event.js).
export const claudeUnseenProviders = Object.freeze(['bedrock', 'mantle']);
const unseenNames = Object.freeze({bedrock:'Amazon Bedrock (not seen in a real run)', mantle:'Amazon Bedrock (Mantle, not seen in a real run)'});
// The plain name of a sign-in record, for the page and the card.
export function claudeSignInLabel(signIn) {
  switch (signIn.via) {
    case 'claude_login': return 'a Claude plan'+(signIn.plan?' ('+tierNames[signIn.plan]+')':'');
    case 'setup_token': return 'a Claude plan token from claude setup-token';
    case 'spiralmesh_key': return 'your Anthropic API key in SPIRALMESH';
    case 'api_key_env': return 'an Anthropic API key set in ANTHROPIC_API_KEY';
    case 'console_login': return 'a Claude Console login';
    case 'key_helper': return 'an API key helper';
    case 'anthropic_profile': return 'an Anthropic profile';
    case 'bearer_token': return 'a bearer token';
    default: return Object.hasOwn(unseenNames, signIn.provider) ? unseenNames[signIn.provider] : claudeProviderNames[signIn.provider];
  }
}
// The plan tiers a sign-in record may name. Any other reported tier is recorded as unknown (null).
export const claudePlanTiers = Object.freeze(['pro','max','ultra','team','enterprise']);
// Each way a sign-in reaches Claude Code (via), with its kind and how its use is billed. A record names the way, never a
// credential, account, e-mail, organization or folder.
const signInWays = Object.freeze({
  claude_login: {kind:'plan', billing:'plan'},              // a Claude account login, on any plan tier
  setup_token: {kind:'plan', billing:'plan'},               // CLAUDE_CODE_OAUTH_TOKEN, made by claude setup-token
  spiralmesh_key: {kind:'api_key', billing:'per_use'},      // the Anthropic key typed into SPIRALMESH (choice api_key)
  api_key_env: {kind:'api_key', billing:'per_use'},         // ANTHROPIC_API_KEY set outside SPIRALMESH
  console_login: {kind:'other', billing:'per_use'},         // a key a Claude Console login saved
  key_helper: {kind:'other', billing:'per_use'},            // an apiKeyHelper command
  anthropic_profile: {kind:'other', billing:'per_use'},     // an Anthropic profile or workload identity federation
  bearer_token: {kind:'unknown_biller', billing:'unknown'}, // ANTHROPIC_AUTH_TOKEN: who bills it is unknown
  third_party: {kind:'other', billing:'per_use'},           // a cloud provider or a Claude apps gateway
});
export const claudeSignInWays = Object.freeze(Object.keys(signInWays));

// The sign-in record for a way, a provider and a plan tier, or null when they do not fit together: a cloud provider or
// gateway signs in only as third_party, every other way only at first party, and only a plan names a tier.
export function claudeSignIn(via, provider, plan = null) {
  if (!Object.hasOwn(signInWays, via) || !Object.hasOwn(claudeApiProviders, provider) ||
      (via === 'third_party') === (provider === 'firstParty')) return null;
  const {kind, billing} = signInWays[via];
  if (!(plan === null || (kind === 'plan' && claudePlanTiers.includes(plan)))) return null;
  return {kind, via, provider, billing, biller: kind === 'unknown_biller' ? null : claudeApiProviders[provider], plan};
}

// A recorded sign-in holds exactly the fields claudeSignIn builds, with the values it builds from its way, provider and tier.
const signInKeys = 'biller,billing,kind,plan,provider,via';
export function validClaudeSignIn(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).sort().join() !== signInKeys) return false;
  const built = claudeSignIn(raw.via, raw.provider, raw.plan);
  return Boolean(built) && Object.keys(built).every(key => built[key] === raw[key]);
}

// The launch-time re-checks (src/native-claude.js start): exactly the sign-in approved for this Start, field for field. The
// same kind and biller are not enough. A key helper and a saved Console login are both billed per use by Anthropic, but
// each can bill another account, and so can a plan token in place of a plan login or another plan tier. Each such switch
// could change who pays, so the person starts again and acknowledges the sign-in Claude Code reports then.
export function sameClaudeSignIn(left, right) {
  return validClaudeSignIn(left) && validClaudeSignIn(right) && ['kind','via','provider','billing','biller','plan'].every(key => left[key] === right[key]);
}

// The one sign-in a Claude Code card made before the sign-in choice allows (0.8.8-beta.8 and earlier): a claude.ai login on
// an individual Claude plan, Pro, Max or Ultra, connected directly to Anthropic (a valid claude_login record is always first
// party). The Start, the server's route check, the launch claim and the receipt verifier hold such a card to it.
export const claudeIndividualPlans = Object.freeze(['pro','max','ultra']);
export function claudeIndividualPlan(signIn) {
  return validClaudeSignIn(signIn) && signIn.via === 'claude_login' && claudeIndividualPlans.includes(signIn.plan);
}

// Whether the sign-in Claude Code reports fits the person's choice. The API key choice is met only by the key SPIRALMESH
// supplied; an Anthropic API key set outside SPIRALMESH is another sign-in set up for Claude Code.
export function claudeSignInMatches(choice, signIn) {
  if (!validClaudeSignIn(signIn)) return false;
  if (choice === 'plan') return signIn.kind === 'plan';
  if (choice === 'api_key') return signIn.via === 'spiralmesh_key';
  if (choice === 'other') return signIn.kind === 'other' || signIn.kind === 'unknown_biller' || signIn.via === 'api_key_env';
  return false;
}

// The region prefixes of Claude Code 2.1.332's Amazon Bedrock model ids, exactly as its own list names them (read in the
// pinned executable as bytes, never run). Claude Code serves a Bedrock model under one of them: the prefix of the session's
// AWS region, the one ANTHROPIC_BEDROCK_REGION_PREFIX names, or one under which the account's inference profiles offer the
// model. Mantle takes none.
export const claudeBedrockRegionPrefixes = Object.freeze(['us', 'eu', 'apac', 'jp', 'au', 'us-gov', 'global']);
// The model ids under which each provider serves claudeModel, from the pinned Claude Code 2.1.332 catalog: claudeModel itself
// on first party, Google Cloud Agent Platform, Microsoft Foundry, Claude Platform on AWS, Claude on Google Cloud and an apps
// gateway; the catalog's Bedrock id, anthropic.claudeModel, under every region prefix above (beta.10 phase 1; beta.9 took us.
// alone); and anthropic.claudeModel on Mantle. The SessionStart check and the transcript audit accept only an id of the provider recorded
// for the session (servesClaudeModel), and report the canonical claudeModel. Any other id, such as another model or the
// catalog's fallback model, is refused there, and the attempt ends uncertain.
const servedIds = ids => Object.freeze(ids);
export const claudeServedModels = Object.freeze({firstParty:servedIds([claudeModel]), vertex:servedIds([claudeModel]),
  foundry:servedIds([claudeModel]), anthropicAws:servedIds([claudeModel]), anthropicGoogleCloud:servedIds([claudeModel]),
  gateway:servedIds([claudeModel]), bedrock:servedIds(claudeBedrockRegionPrefixes.map(prefix => prefix + '.anthropic.' + claudeModel)),
  mantle:servedIds(['anthropic.' + claudeModel])});
// Whether provider serves claudeModel under the model id named: an exact, case-sensitive match. An unknown provider serves none.
export function servesClaudeModel(provider, id) {
  return typeof provider === 'string' && Object.hasOwn(claudeServedModels, provider) && typeof id === 'string' &&
    claudeServedModels[provider].includes(id);
}

export function claudeEvidence(raw, writable) {
  const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  if (raw.format !== 'spiralmesh.native-claude.v1' || raw.transport !== 'interactive-mcp-hooks' ||
      raw.model !== claudeModel || raw.modelProvider !== claudeProvider || !uuid(raw.sessionId) ||
      !(raw.turnId === null || uuid(raw.turnId)) || !Array.isArray(raw.savedPaths) || raw.savedPaths.length > 32 ||
      raw.savedPaths.some(p => !writable.includes(p)) || raw.explicitCheckpoints !== 0 || raw.explicitFinals !== 0 ||
      raw.providerRetries !== null || raw.turnUsage !== null || raw.providerCharges !== 'unobserved' ||
      !(raw.decidedBy === undefined || claudeDecisionPaths.includes(raw.decidedBy)) ||
      // The sign-in Claude Code reported right before this launch. Evidence from before this field names none.
      !(raw.signIn === undefined || validClaudeSignIn(raw.signIn)) ||
      // The choice whose billing the person acknowledged at this Start, on a card made with the sign-in choice: it names
      // the reported sign-in beside it, and that sign-in fits it. Evidence of a card made before the choice names none.
      !(raw.billingAcknowledged === undefined || (raw.signIn !== undefined && claudeSignInMatches(raw.billingAcknowledged, raw.signIn)))) return null;
  return {format:raw.format, transport:raw.transport, model:raw.model, modelProvider:raw.modelProvider,
    sessionId:raw.sessionId, turnId:raw.turnId, savedPaths:[...new Set(raw.savedPaths)], explicitCheckpoints:0,
    explicitFinals:0, providerRetries:null, turnUsage:null, providerCharges:'unobserved',
    ...(raw.decidedBy === undefined ? {} : {decidedBy:raw.decidedBy}),
    ...(raw.signIn === undefined ? {} : {signIn:claudeSignIn(raw.signIn.via, raw.signIn.provider, raw.signIn.plan)}),
    ...(raw.billingAcknowledged === undefined ? {} : {billingAcknowledged:raw.billingAcknowledged})};
}
