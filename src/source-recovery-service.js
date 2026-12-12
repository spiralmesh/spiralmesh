import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isJavaScriptProject, source } from './javascript-project.js';
import { recoveryReadiness } from './source-recovery-setup.js';
import { superviseClaude } from './native-claude.js';
import { claudeChoiceCard,claudeIndividualPlan,claudeModel,claudeProvider,claudeSignInChoices,claudeSignInLabel,claudeSignInMatches,validClaudeSignIn } from './native-claude-contract.js';
import { claudePayerBinding,claudeReadinessCodes,isClaudePayerBinding } from './native-claude-setup.js';
import { isPinnedLocalOllama } from './adapters/local-project.js';
import { CARD_LIMITS, CONNECT_AIS_TEXTS, apiOf, claudeKeyCard, isConnectorCard } from './connector-protocol.js';
import { nativeRepairContext } from './jobs.js';

// The API key choice (src/native-claude-contract.js claudeSignInChoices): the Anthropic key the person typed into
// SPIRALMESH for the card's reviewer, held in the vault for Anthropic's own API. It is read only when Claude Code is
// checked or started with that choice, and goes only into Claude Code's process environment as ANTHROPIC_API_KEY.
// held() answers without waiting whether the key the supplier last returned is still the one SPIRALMESH holds for that
// reviewer: the same connection, not removed, under the same vault handle, which the vault still holds. A Forget, a new key
// or a removed connection makes it false at once. The supervisor asks it right before the launch claim and right before the
// launch, after its last wait (src/native-claude.js superviseClaude), so a key withdrawn while a read was answered never
// reaches Claude Code.
// One supplier serves one Start, and the first read that returns a key pins its vault handle: that is the
// key the first check of the Start approved (the route check at Agree and start or at Start, src/server.js, which passes the
// same supplier to the Start, or else the Start's own check). Every later read under another handle returns
// no key, and held() is then false, so a key that was forgotten or replaced after that check, even by a new key typed before
// the next read, never reaches Claude Code. checked() says whether a read of this supplier returned a key.
export function claudeApiKey(engine,job) {
  let read=null,pinned=null;
  const supplier=async()=>{
    read=null;
    const connection=engine.state.connections[job?.recoveryTrial?.reviewer];
    if(!connection || connection.removed || connection.kind!=='anthropic' || connection.baseUrl!=='https://api.anthropic.com' ||
      !connection.keyHandle || !engine.vault)return null;
    const handle=connection.keyHandle;
    if(pinned!==null && handle!==pinned)return null;
    let key;
    try{key=await engine.vault.use(handle);}catch{return null;}
    if(typeof key==='string' && key!==''){read={connection,handle};pinned??=handle;}
    return key;
  };
  supplier.checked=()=>pinned!==null;
  supplier.held=()=>{
    if(!read)return false;
    const {connection,handle}=read;
    return engine.state.connections[job?.recoveryTrial?.reviewer]===connection && !connection.removed && connection.keyHandle===handle &&
      typeof engine.vault?.holds==='function' && engine.vault.holds(handle)===true;
  };
  return supplier;
}
const fail=(error,detail)=>({__status:409,payload:{error,detail}});
// The refusals of Claude Code's supervisor at its launch (src/native-claude.js superviseClaude), which a Start reports with
// their own code and reason, as it reports the refusals of its own check: the cause and what to do, never a credential,
// account or setting value. A refusal before the launch claim leaves the attempt unused, so the same attempt can start
// again. One after the claim comes once the attempt's launch is recorded, although Claude Code never started.
const launchStops={
  CLAUDE_SIGN_IN_CHANGED:['Right before the launch, Claude Code reported another sign-in, another account or organization, or other credential settings or key helper commands, than the check at this Start found.',
    'Start again to check the sign-in Claude Code reports now and to confirm how its use is billed.'],
  CLAUDE_PAYER_UNVERIFIED:['Right before the launch, Claude Code no longer named the account and organization that the check at this Start found, so SPIRALMESH could not confirm who pays for its use.',
    'Start again to check the sign-in Claude Code reports now and to confirm how its use is billed.'],
  CLAUDE_SIGN_IN_REQUIRED:['Right before the launch, Claude Code reported no sign-in that fits your choice.','Sign in to Claude Code the way you chose, then start again.'],
  CLAUDE_SIGN_IN_UNCONFIRMED:['Right before the launch, SPIRALMESH could not read how Claude Code signs in: its status did not arrive in time or in the expected form, or its client, its user settings file or a routing setting changed.',
    'Press Recheck setup to see what Claude Code reports now, then start again.'],
  CLAUDE_PLAN_TOKEN_IN_SETTINGS:['Right before the launch, Claude Code\'s user settings file (settings.json) set CLAUDE_CODE_OAUTH_TOKEN, a Claude plan token, in its env block. SPIRALMESH does not use a Claude plan token from that file.',
    'Remove it from that file. Then set the token in Windows as a user environment variable and restart SPIRALMESH, or sign in with your Claude account in Claude Code. Then start again.'],
  CLAUDE_LOGIN_EXPIRED:['Claude Code\'s Claude account login has expired.','Sign in again in Claude Code, then start again.'],
  CLAUDE_LOGIN_EXPIRES_DURING_RUN:['Claude Code\'s Claude account login can end before this run could end: Claude Code says such a login can end at any time in the 3 days before its expiry date, and it could then switch to another sign-in that is billed another way.',
    'Sign in again in Claude Code, then start again.'],
  CLAUDE_KEY_WITHDRAWN:['The Anthropic API key SPIRALMESH holds for this job\'s reviewer was forgotten or replaced after the check at this Start, so Claude Code did not get it.',
    CONNECT_AIS_TEXTS.claudeKeyWithdrawnNext],
  CLAUDE_KEY_DECLINED:['Right before the launch, Claude Code\'s own settings showed that it was told not to use this Anthropic API key, so it would use another sign-in saved in it, billed another way.',
    'Turn on Use custom API key for this key in Claude Code, as the setup guide says, then start again.'],
};
function launchStop(code,claimed) {
  const [cause,next]=launchStops[code];
  return fail(code,cause+(claimed?' Claude Code did not start, but its launch on this attempt was already recorded. The job page shows what the job allows next.':
    ' Claude Code did not start, and this attempt is still unused. '+next));
}
const choiceDetail='Choose how Claude Code signs in: your Claude plan, your Anthropic API key in SPIRALMESH, or another sign-in set up in Claude Code.';
// What a Claude Code Start carries about its sign-in, checked before anything is checked or prepared, here and in the
// server's own route check (src/server.js verifyCustomerRoute). On a card made with the sign-in choice
// (src/native-claude-contract.js claudeChoiceCard) the Start names the person's choice (claudeSignIn) and, ticked at this
// Start, the acknowledgment of how Claude Code's use is billed with that choice (claudeBilling, the same choice). Nothing
// is chosen for the person, so a Start without a choice is refused, and the usage-credits confirmation of earlier cards is
// refused too. The API key choice needs a card whose reviewer is Anthropic on the person's key (claudeKeyCard: the cloud
// card, or a connector card whose first AI is Claude Code started by SPIRALMESH). A card made before the choice keeps its
// rule: the usage-credits confirmation, which each caller checks first with its own words, and a Claude plan, held to the
// exact rule that card was approved with once Claude Code is checked (claudeEarlierCardRefusal).
// Returns {refusal}, or the choice with the acknowledged choice (none on a card made before the choice).
export function claudeStartTerms(job,body) {
  const policy=job?.recoveryTrial;
  if(claudeChoiceCard(policy)){
    if(Object.hasOwn(body,'subscriptionOnlyConfirmed'))
      return {refusal:fail('RECOVERY_SCOPE','The usage-credits confirmation belongs to Claude Code cards made before the sign-in choice. Confirm how Claude Code\'s use on this job is billed instead.')};
    if(!claudeSignInChoices.includes(body.claudeSignIn))return {refusal:fail('CLAUDE_SIGN_IN_CHOICE',choiceDetail)};
    if(body.claudeSignIn==='api_key' && !claudeKeyCard(policy))
      return {refusal:fail('CLAUDE_SIGN_IN_CHOICE','Your Anthropic API key in SPIRALMESH signs in Claude Code only where SPIRALMESH holds it for the reviewer: on the cloud route, or when Claude Code is first and Codex continues. For this job, choose your Claude plan or another sign-in set up in Claude Code.')};
    if(body.claudeBilling!==body.claudeSignIn)
      return {refusal:fail('CLAUDE_BILLING_ACK','Tick the box that confirms how Claude Code\'s use on this job is billed with the sign-in you chose, then start again. The box starts unticked at every Start.')};
    return {choice:body.claudeSignIn,acknowledged:body.claudeSignIn};
  }
  if(Object.hasOwn(body,'claudeBilling'))
    return {refusal:fail('RECOVERY_SCOPE','The billing confirmation belongs to Claude Code cards made with the sign-in choice. This card needs the usage-credits confirmation.')};
  if((Object.hasOwn(body,'claudeSignIn')?body.claudeSignIn:'plan')!=='plan')
    return {refusal:fail('CLAUDE_SIGN_IN_CHOICE','This job\'s card was approved before the sign-in choice, for a Claude plan only. Start it with your Claude plan, or start a new job to choose another sign-in.')};
  return {choice:'plan'};
}

// A Claude Code card made before the sign-in choice (no primarySignIn, as 0.8.8-beta.8 and earlier made every Claude Code
// card) keeps the plan-only sign-in rule it was approved with, that release's own (its src/native-claude-setup.js
// claudeReadiness): Claude Code signed in with a claude.ai login on an individual Claude plan, Pro, Max or Ultra, connected
// directly to Anthropic (src/native-claude-contract.js claudeIndividualPlan), while none of these ten variables is set in the
// environment SPIRALMESH runs in. This release's refusals of routing settings and of a Claude account login that has expired
// or can end during the run apply to it as well. The Start applies the rule before and after its check of Claude Code and
// again right before the launch, and the server's route check before and after its own check of Claude Code (src/server.js
// verifyCustomerRoute); the launch claim and the receipt verifier hold a launch record on such a card to the same sign-in
// (src/jobs.js). A Team or Enterprise plan, a login that names no plan tier, a plan token, an API key beside the login and
// every other sign-in stay refused on such a card, and the reason tells the person to start a new job, whose card offers the
// sign-in choices.
const earlierCardVariables=Object.freeze(['ANTHROPIC_BASE_URL','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_USE_FOUNDRY','CLAUDE_CODE_USE_GATEWAY','ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST']);
const earlierCardRule='This job\'s card was approved before the sign-in choice, for Claude Code signed in with a claude.ai login on an individual Claude plan (Pro, Max or Ultra), connected directly to Anthropic, with none of the ten sign-in and routing variables that release refused (docs/SOURCE_RECOVERY.md lists them) set in the Windows environment SPIRALMESH starts with.';
const earlierCardNewJob='To use another sign-in, start a new job: its new card lets you choose how Claude Code signs in.';
const earlierCardLabel=signIn=>!validClaudeSignIn(signIn)?'no sign-in this card allows':
  signIn.via==='claude_login' && signIn.plan===null?'a Claude plan login that names no plan tier':claudeSignInLabel(signIn);
// claude is Claude Code's readiness (src/native-claude-setup.js claudeReadiness), or null to check the variables alone before
// Claude Code is checked, and environment the variables SPIRALMESH runs with: their names compare without case, as Windows
// reads them, and an empty value is not set. Returns the refusal (CLAUDE_INDIVIDUAL_PLAN_REQUIRED), whose reason names a
// variable or the reported sign-in and never a value, or null: on every other card, when the rule holds, and when the check
// refused for another cause, which keeps its own code. A sign-in the check refused for not fitting a Claude plan
// (CLAUDE_SIGN_IN_MISMATCH) gets this card's reason, since such a card offers no other option to choose.
export function claudeEarlierCardRefusal(job,claude,environment=process.env) {
  const policy=job?.recoveryTrial;
  if(!policy || policy.primaryProvider!==claudeProvider || claudeChoiceCard(policy))return null;
  const set=new Set(Object.entries(environment ?? {}).filter(([,value])=>typeof value==='string' && value!=='').map(([name])=>name.toUpperCase()));
  const variable=earlierCardVariables.find(name=>set.has(name));
  if(variable)return fail('CLAUDE_INDIVIDUAL_PLAN_REQUIRED',earlierCardRule+' '+variable+' is set in that environment. Remove it, restart SPIRALMESH and start again. '+earlierCardNewJob);
  if(claude?.signedIn!==true && claude?.code!=='CLAUDE_SIGN_IN_MISMATCH')return null;
  const signIn=claude.signIn;
  if(claudeIndividualPlan(signIn))return null;
  return fail('CLAUDE_INDIVIDUAL_PLAN_REQUIRED',earlierCardRule+' Claude Code reports '+earlierCardLabel(signIn)+'. Sign in to Claude Code that way, then start again. '+earlierCardNewJob);
}

export function rcExample() {
  const root=fileURLToPath(new URL('../examples/rc-recovery/',import.meta.url));
  const files={};
  function visit(prefix) {
    for(const entry of readdirSync(path.join(root,prefix),{withFileTypes:true})){
      const name=prefix+entry.name;
      if(entry.isDirectory())visit(name+'/');
      else if(entry.isFile())files[name]=readFileSync(path.join(root,name),'utf8');
      else throw Error('Invalid bundled file.');
    }
  }
  visit('');return {files};
}

// SPIRALMESH no longer starts Codex (plan 2, Phase 1). The server refuses the Start of a card whose first AI is Codex before
// anything is checked (src/server.js, CODEX_ROUTE_REMOVED), and the setup check reports no Codex item
// (src/source-recovery-setup.js). Should such a Start reach this service anyway, its default supervisor refuses before any
// launch claim, process, transport or save.
const codexLaunchRemoved=()=>{throw Object.assign(Error('SPIRALMESH no longer starts Codex. Start a new job and choose another route.'),{code:'CODEX_LAUNCH_REMOVED'});};
// environment: the variables SPIRALMESH runs with, which a Claude Code card made before the sign-in choice is held against
// (claudeEarlierCardRefusal); a test passes its own.
// start's claudeKey is the key supplier (claudeApiKey) of the request that checked this Start's route first (src/server.js):
// the Start reads the Anthropic key through it for the API key choice, so the key that check approved is the only key the
// launch can get. Without one the Start makes its own, and its own check is then the first. payer is the payer binding
// (src/native-claude-setup.js claudePayerBinding) that the same route check read Claude Code's sign-in through: the Start
// hands it to its own check, to the supervisor's two launch-time readings and to its launch claim, so each is held to who
// pays as that first check found it. Without one the Start makes its own, and its own check is then the first.
// connectors: the project connector service (src/connector-service.js); a Start never takes an attempt that a connector
// lease holds.
export function recoveryService({engine,attemptFiles,connectors,readiness=recoveryReadiness,supervise=codexLaunchRemoved,interactiveClaude=superviseClaude,
    environment=process.env}) {
  const running=new Map();
  let closed=false;
  return {
    active:(id,attemptId)=>Boolean(attemptId && running.get(id)?.attemptId===attemptId),
    async start(sid,id,body,claudeKey,payer) {
      // A connector card whose first AI is Codex in the person's own app names no AI that SPIRALMESH starts (the server
      // answers the same): refused before anything is checked, never as a local route with a missing local backup.
      const card=engine.state.jobs[id]?.recoveryTrial;
      if(isConnectorCard(card) && card.firstLane!=='claude_code')return fail('RECOVERY_SCOPE','This job\'s card names no AI that SPIRALMESH starts.');
      if(closed)return fail('SERVICE_CLOSED','The workspace is closing.');
      if(Object.keys(body).some(k=>!['controlledInterruption','expectedRevision','attemptId','subscriptionOnlyConfirmed','claudeSignIn','claudeBilling'].includes(k)) ||
        (body.controlledInterruption!==undefined && typeof body.controlledInterruption!=='boolean') || !Number.isSafeInteger(body.expectedRevision) || typeof body.attemptId!=='string')
        return fail('RECOVERY_SCOPE','Review the current attempt and its approved execution mode.');
      const job=engine.state.jobs[id];
      if(!job || !isJavaScriptProject(job.project) || !job.autoContinue || job.strictTotalSpend)
        return fail('RECOVERY_SCOPE','A JavaScript project needs preapproved recovery and consent to provider-managed native usage.');
      const claude=job.recoveryTrial?.primaryProvider===claudeProvider;
      // The cloud card (rc-native-cloud-v1) starts the same owner-started Claude Code attempt; its recovery workers are API workers.
      const cloud=job.recoveryTrial?.policy==='rc-native-cloud-v1';
      // So does a connector card whose first AI is Claude Code (rc-connector-v1): Codex in the person's own app continues if it
      // stops, and the reviewer, and any OpenAI API worker on the card, are API workers on the person's keys (design 3.3).
      const connector=isConnectorCard(job.recoveryTrial) && job.recoveryTrial.firstLane==='claude_code';
      const choiceCard=claudeChoiceCard(job.recoveryTrial);
      const approvedRoute=claude && (['rc-native-local-v1','rc-native-cloud-v1'].includes(job.recoveryTrial.policy) || connector) &&
        job.recoveryTrial.primaryModel===claudeModel;
      // A card made before the sign-in choice keeps its check and its words.
      if(claude && !choiceCard && (!approvedRoute || body.subscriptionOnlyConfirmed!==true))
        return fail('SUBSCRIPTION_CHECK','Check that usage credits are off on your Claude account before starting this subscription-only attempt.');
      if(choiceCard && !approvedRoute)return fail('RECOVERY_SCOPE','Review the current attempt and its approved execution mode.');
      if(!claude && Object.hasOwn(body,'subscriptionOnlyConfirmed'))return fail('RECOVERY_SCOPE','The account confirmation belongs to a different route.');
      if(!claude && Object.hasOwn(body,'claudeSignIn'))return fail('RECOVERY_SCOPE','The Claude Code sign-in choice belongs to a different route.');
      if(!claude && Object.hasOwn(body,'claudeBilling'))return fail('RECOVERY_SCOPE','The Claude Code billing confirmation belongs to a different route.');
      const terms=claude?claudeStartTerms(job,body):null;
      if(terms?.refusal)return terms.refusal;
      const signInChoice=terms?.choice;
      // The acknowledged choice, on a card made with the sign-in choice only: the supervisor's evidence and the launch
      // record name it beside the sign-in Claude Code reported.
      const acknowledged=terms?.acknowledged===undefined?{}:{billingAcknowledged:terms.acknowledged};
      const apiKey=signInChoice==='api_key'?(typeof claudeKey==='function'?claudeKey:claudeApiKey(engine,job)):null;
      // Who pays, as the first check of this Start found it: the route check's binding, or this Start's own.
      const payerBinding=claude?(isClaudePayerBinding(payer)?payer:claudePayerBinding()):null;
      const blockedParts=['.codex','.agents','agents.md','agents.override.md'];
      if(claude)blockedParts.push('.claude','.claude.json','claude.md','claude.local.md','.mcp.json');
      if(Object.keys(job.project.files).some(name=>name.split('/').some(part=>blockedParts.includes(part.toLowerCase()))))
        return fail('RECOVERY_SCOPE','This native route requires a source tree without client configuration or additional instruction files.');
      const controlledInterruption = body.controlledInterruption ?? false;
      const approvedMode = job.recoveryTrial?.controlledInterruption ?? true; // Older trial cards authorized the forced interruption.
      if (job.recoveryTrial && controlledInterruption !== approvedMode)
        return fail('RECOVERY_SCOPE','The requested execution mode differs from the approved job card.');
      const attemptId=body.attemptId;
      const assertAuthority=()=>engine.terminalTask(id,attemptId,claude?'claude':'codex');
      const check=()=>{
        if(closed)throw Error('SERVICE_CLOSED');
        assertAuthority();
        if(job.revision!==body.expectedRevision || job.inflight!==attemptId) throw Error('STALE_RECOVERY');
        // A connector lease never shares the attempt a Start takes: the engine is asked on every card.
        if(connectors.leaseHeld(id,attemptId))throw Error('CONNECTOR_HOLDS_ATTEMPT');
      };
      const earlier=running.get(id);
      if(earlier?.attemptId===attemptId)return fail('ALREADY_RUNNING','A native worker already owns this attempt.');
      check();
      // One Start per job at a time. A Start that Stop overtook before its launch claim, for example while it checks
      // readiness, ends at its next check; the attempt that Resume prepared can start after that.
      if(earlier)return fail('ALREADY_RUNNING','An earlier Start for this job has not finished yet. Try again in a moment.');
      // A native repair works on the exact current version with its failing checks or review findings.
      let repairContext=null;
      try{repairContext=claude?nativeRepairContext(job,attemptId):null;}
      catch{return fail('RECOVERY_SCOPE','This repair attempt has no current version to repair.');}
      const files=repairContext?repairContext.files:job.project.files;
      if(connector ? engine.view(id).connectorRoute?.recoveryReady!==true : cloud ? engine.view(id).cloudRoute?.recoveryReady!==true :
        !job.allowedConnections.some(cid=>isPinnedLocalOllama(engine.state.connections[cid])))
        return fail('RECOVERY_SCOPE',connector?CONNECT_AIS_TEXTS.connectorKeysNotReady:cloud?'Recovery is not ready: connect the approved OpenAI replacement and Anthropic reviewer with your own keys before Claude Code starts.':'The approved workers must include the pinned local backup.');
      // A Claude Code card made before the sign-in choice keeps the rule it was approved with (claudeEarlierCardRefusal, null on
      // every other card): its variables before Claude Code is checked, as that card's release checked them, its sign-in once
      // Claude Code reports one, and both again right before the launch.
      const earlierVariables=claude?claudeEarlierCardRefusal(job,null,environment):null;
      if(earlierVariables)return earlierVariables;
      const marker={attemptId,controller:null};running.set(id,marker);
      let launched=false,earlierStop=null,launchClaimed=false;
      try {
        const boundedTrial=job.recoveryTrial?.policy==='rc-native-local-v1';
        // Claude Code is checked with the person's sign-in choice (src/native-claude-setup.js inspectClaude), through the
        // Start's payer binding.
        const ready=await (claude?readiness(boundedTrial,{claudeSignIn:signInChoice,apiKey,payer:payerBinding}):readiness(boundedTrial));check();
        if(boundedTrial && ready.review?.available!==true)
          return fail('PREREQUISITE_MISSING','The approved independent local reviewer must pass a fresh qualification before the native attempt can start.');
        const primary=claude?ready.claude:ready.codex;
        // A key that an earlier check of this Start read, and that this check no longer finds under the same vault handle, was
        // forgotten or replaced after that check.
        if(apiKey && primary?.code==='CLAUDE_KEY_REQUIRED' && apiKey.checked?.()===true)return launchStop('CLAUDE_KEY_WITHDRAWN',false);
        // The rule of a card made before the sign-in choice, with the sign-in Claude Code reports.
        const earlierRefused=claude?claudeEarlierCardRefusal(job,primary,environment):null;
        if(earlierRefused)return earlierRefused;
        // A Claude Code sign-in that the check refused keeps its own code and detail.
        if(claude && primary?.available && !primary.signedIn && claudeReadinessCodes.includes(primary.code))return fail(primary.code,primary.detail);
        if(!primary?.available || !primary.signedIn || (claude && !claudeSignInMatches(signInChoice,primary.signIn)) ||
          !ready.docker.available || (!cloud && !connector && !ready.local.available))
          return fail('PREREQUISITE_MISSING',cloud || connector?'Check the Claude Code sign-in and Docker Desktop for the protected checks before starting.':'Review native sign-in, local model qualification and the protected runner before starting.');
        // The card's API keys must be in the vault now, right before the one launch, not only named by a saved handle: a key
        // forgotten or lost in a restart would leave an unfinished primary with nobody to continue it. On the cloud card they
        // are the OpenAI replacement's and the Anthropic reviewer's; on a connector card the reviewer's and that of any OpenAI
        // API worker on the card (apiOf: the backup, or the alternate the person's button hands to).
        if(cloud || connector){
          const keyed=cloud?[job.recoveryTrial.backup,job.recoveryTrial.reviewer]:
            [job.recoveryTrial.reviewer,...(apiOf(job.recoveryTrial)===null?[]:[apiOf(job.recoveryTrial)])];
          const held=await Promise.all(keyed.map(async cid=>{
            const handle=engine.state.connections[cid]?.keyHandle;
            return Boolean(handle && engine.vault && await engine.vault.has(handle));
          }));
          check();
          const route=cloud?engine.view(id).cloudRoute:engine.view(id).connectorRoute;
          if(!held.every(Boolean) || route?.recoveryReady!==true)
            return fail('RECOVERY_SCOPE',cloud?CONNECT_AIS_TEXTS.cloudKeysNotReady:CONNECT_AIS_TEXTS.connectorKeysNotReady);
        }
        const {editableFiles}=source(job.project);
        // One launch per native attempt: none before the build; exactly the build's before its native repair.
        const assertUnlaunched=()=>{
          check();
          const intents=Array.isArray(job.events)?job.events.filter(e=>e.type==='trial.native_launch_intent'):null;
          if(!intents || intents.some(e=>e.data?.attemptId===attemptId) || intents.length!==(repairContext?1:0))
            throw Error('NATIVE_LAUNCH_ALREADY_CLAIMED');
        };
        if(claude)assertUnlaunched();
        const {directory,sealLaunch}=attemptFiles.prepare({jobId:id,attemptId,files,writablePaths:editableFiles},claude?assertUnlaunched:undefined);
        check();
        // Keep the full recovery tree outside the native read scope. The native model
        // can only see the same approved source files included in its prompt.
        const nativeInput=mkdtempSync(path.join(path.dirname(directory),'native-input-'));
        for (const name of editableFiles) {
          const file=path.join(nativeInput,...name.split('/'));
          mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
          writeFileSync(file,files[name],{encoding:'utf8',flag:'wx',mode:0o600});
        }
        check();
        if (boundedTrial && !claude) {
          // The default supervisor refuses Codex before this launch claim, so a card that names Codex records no launch.
          if (supervise===codexLaunchRemoved) codexLaunchRemoved();
          await engine.claimNativeTrialStart(id,attemptId);
          check();
        }
        // On a connector card the authority's deadline is the job's, up to 24 hours away; Claude Code's one launch still runs
        // at most 30 minutes there (design 3.3).
        const untilDeadline=assertAuthority().deadline-engine.clock();
        const maxRuntimeMs=connector?Math.min(untilDeadline,CARD_LIMITS.claudeLaunchMinutes*60_000):untilDeadline;
        if(maxRuntimeMs<=0)return fail('SCOPE_EXPIRED','The approved task time has elapsed.');
        marker.controller=(claude?interactiveClaude:supervise)({directory:nativeInput,saveDirectory:directory,
          project:repairContext?{...job.project,files}:job.project,...(repairContext?{repair:repairContext.repair}:{}),
          editableFiles,baselineRun:job.baselineRun,controlledInterruption,assertAuthority,maxRuntimeMs,
          // The sign-in this check approved; Claude Code is checked again with the same choice before the launch claim and right
          // before the launch, and the launch record names the sign-in the first of those checks reported. The first of them
          // must also find the credential variables and helper commands this check found (startCheck), when the readiness
          // passes them (src/server.js customerReadiness): in memory only, never on the page, in a log or in a receipt. Both
          // read through the Start's payer binding.
          ...(claude?{approvedSignIn:primary.signIn,signInChoice,...acknowledged,...(apiKey?{apiKey}:{}),payer:payerBinding,
            ...(ready.claudeLaunch?{startCheck:ready.claudeLaunch}:{})}:{}),
          claimLaunch:async signIn=>{
            check();
            // Right before the launch a card made before the sign-in choice is held to its rule again, with the sign-in that
            // launch-time check reported (a launch that reports none keeps the one approved here). Otherwise nothing is claimed.
            // The launch claims only the sign-in the Start's payer binding holds.
            if(claude){
              if(!payerBinding.holds(signIn===undefined?primary.signIn:signIn))throw Error('CLAUDE_SIGN_IN_CHANGED');
              earlierStop=claudeEarlierCardRefusal(job,{signedIn:true,signIn:signIn===undefined?primary.signIn:signIn},environment);
              if(earlierStop)throw Error(earlierStop.payload.error);
            }
            await engine.claimNativeTrialStart(id,attemptId,claude && signIn!==undefined?{signIn,...acknowledged}:{});launchClaimed=true;check();if(claude)sealLaunch();
          },
          onSaved:()=>{
            const observed=attemptFiles.observeSaved({jobId:id,attemptId,writesSettled:true,commandsSettled:true});
            if(observed.status==='ambiguous')throw Error('AMBIGUOUS_SAVE');
          },
          onInterrupt:async interruption=>{
            let captured;
            const reconcileAndCapture=()=>captured ??= attemptFiles.fenceAndCapture({jobId:id,attemptId,reconcile:interruption.reconcile});
            try {
              // A Claude Code signal names the supervisor path that decided it, also when no served model was confirmed (R5).
              await engine.receiveFilesystemInterruption(sid,id,{attemptId,expectedRevision:job.revision,kind:interruption.kind,source:interruption.source,
                ...(interruption.evidence.model && interruption.evidence.modelProvider ? {nativeEvidence:interruption.evidence} : {}),
                ...(claude ? {decidedBy:interruption.evidence.decidedBy} : {}),
                reconcileAndCapture});
            } finally {
              // Owner Stop can retire the engine epoch before this final signal arrives.
              // Fence the private tree even when the stopped job correctly refuses its result.
              try{await reconcileAndCapture();}finally{running.delete(id);}
            }
          }});
        // A launch the card's rule stopped right before its claim claimed nothing: the Start answers with that refusal, and the
        // same attempt can start once the rule holds. A launch refusal of Claude Code's supervisor keeps its code too
        // (launchStops), and its reason says whether the attempt is still unused.
        if(marker.controller?.started){
          try{await marker.controller.started;}
          catch(error){
            if(earlierStop)return earlierStop;
            if(claude && Object.hasOwn(launchStops,error?.message))return launchStop(error.message,launchClaimed);
            throw error;
          }
        }
        launched=true;
        return {started:true,attemptId};
      }finally{if(!launched)running.delete(id);}
    },
    async close(){closed=true;await Promise.allSettled([...running.values()].map(item=>item.controller?.stop()));}
  };
}

