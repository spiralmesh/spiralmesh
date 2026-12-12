import { createHash, createHmac, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { closeSync, createReadStream, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeApiProviders, claudeModel, claudePlanTiers, claudeSignIn, claudeSignInChoices, claudeSignInLabel, claudeSignInMatches, claudeUnseenProviders,
  sameClaudeSignIn } from './native-claude-contract.js';

export { claudeModel, claudeSignInLabel };
export const claudeVersion = '2.1.332';
export const claudeDigest = 'e6652f9170a07df45f1db3e0520f1df0f7b385181ff74f70f49398a67b5fd320';
const cache = new Map();

// Set in the session settings env and in the launch environment. Claude Code 2.1.332 parses each with its boolean or
// tri-state environment parser, where '1' is true and '0' false. The advisor tool and the refusal, availability and
// model-access fallbacks would let a second model drive the saved change. Compaction is a separate model request with
// its own fallback. Blocking MCP startup keeps the first request from going out without the SPIRALMESH tools.
// Exported (also from src/native-claude.js) so that a replay harness launches with exactly these values.
// DISABLE_AUTOUPDATER keeps a session SPIRALMESH starts from updating the installed Claude Code (claudeProcessEnv sets it
// for every launch as well).
export const claudeSessionEnv=Object.freeze({CLAUDE_CODE_DISABLE_ADVISOR_TOOL:'1',CLAUDE_CODE_NO_MODEL_FALLBACK:'1',
  CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK:'1',CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK:'1',DISABLE_AUTO_COMPACT:'1',DISABLE_COMPACT:'1',
  MCP_CONNECTION_NONBLOCKING:'0',DISABLE_AUTOUPDATER:'1'});

// The credential and provider variables that Claude Code 2.1.332 documents for its built-in sign-ins, by exact name (no
// pattern). They pass from SPIRALMESH's environment, and from the env block of Claude Code's user settings, to the status
// call and the session alike, except CLAUDE_CODE_OAUTH_TOKEN, a Claude plan token: it passes from SPIRALMESH's environment
// only; in that env block it is refused by its name and its value never used (readClaudeSignInSettings, beta.10 phase 1). Model
// selection, proxies, NODE_OPTIONS and every other variable stay out.
export const claudeCredentialNames=Object.freeze([
  // Anthropic: an API key, a bearer token, a plan token from claude setup-token, profiles and workload identity federation.
  'ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN','ANTHROPIC_PROFILE','ANTHROPIC_ORGANIZATION_ID',
  'ANTHROPIC_FEDERATION_RULE_ID',
  // The provider selectors.
  'CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_MANTLE','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_USE_FOUNDRY','CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD','CLAUDE_CODE_USE_GATEWAY',
  // Amazon Web Services: credentials, session, profile, region and configuration files, and the Bedrock bearer token.
  'AWS_ACCESS_KEY_ID','AWS_SECRET_ACCESS_KEY','AWS_SESSION_TOKEN','AWS_PROFILE','AWS_DEFAULT_PROFILE','AWS_REGION','AWS_DEFAULT_REGION',
  'AWS_CONFIG_FILE','AWS_SHARED_CREDENTIALS_FILE','AWS_BEARER_TOKEN_BEDROCK','ANTHROPIC_BEDROCK_REGION_PREFIX',
  // Google Cloud.
  'ANTHROPIC_VERTEX_PROJECT_ID','CLOUD_ML_REGION','VERTEX_REGION_CLAUDE_5_5_SONNET','GOOGLE_APPLICATION_CREDENTIALS','GOOGLE_CLOUD_PROJECT',
  // Microsoft Foundry and Entra ID.
  'ANTHROPIC_FOUNDRY_API_KEY','ANTHROPIC_FOUNDRY_AUTH_TOKEN','ANTHROPIC_FOUNDRY_RESOURCE','AZURE_CLIENT_ID','AZURE_TENANT_ID',
  'AZURE_CLIENT_SECRET','AZURE_CLIENT_CERTIFICATE_PATH','AZURE_CLIENT_CERTIFICATE_PASSWORD','AZURE_FEDERATED_TOKEN_FILE',
  // Claude Platform on AWS and Claude on Google Cloud.
  'ANTHROPIC_AWS_API_KEY','ANTHROPIC_AWS_WORKSPACE_ID','ANTHROPIC_GOOGLE_CLOUD_PROJECT','ANTHROPIC_GOOGLE_CLOUD_LOCATION',
  'ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID',
  // A provider endpoint, which passes only on a host its provider owns (claudeRoutingNames).
  'ANTHROPIC_BEDROCK_BASE_URL','ANTHROPIC_BEDROCK_MANTLE_BASE_URL','ANTHROPIC_AWS_BASE_URL','ANTHROPIC_VERTEX_BASE_URL',
  'ANTHROPIC_GOOGLE_CLOUD_BASE_URL','ANTHROPIC_FOUNDRY_BASE_URL']);

// Routing and header settings are not sign-in methods. SPIRALMESH cannot say where requests sent with them go or who bills
// them, so it does not start Claude Code while one is set, in its own environment or in the env block of Claude Code's user
// settings. ANTHROPIC_BASE_URL passes only as the default Anthropic API, and a provider endpoint only over https on a host
// of that provider's own service, as Claude Code names it (providerEndpoints). Every switch below is refused at any value
// that is not empty.
const routingSwitches=['ANTHROPIC_CUSTOM_HEADERS','CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST','AWS_ENDPOINT_URL','AWS_ENDPOINT_URL_BEDROCK_RUNTIME',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH','CLAUDE_CODE_SKIP_VERTEX_AUTH','CLAUDE_CODE_SKIP_FOUNDRY_AUTH','CLAUDE_CODE_SKIP_MANTLE_AUTH'];
// The hosts of each provider endpoint's own service: a host a customer can create under the same company's domain (an API
// gateway or a cloud app, for example) is not one, so it is refused. Region and resource names are single labels.
const providerEndpoints=Object.freeze({
  ANTHROPIC_BEDROCK_BASE_URL:[/^bedrock-runtime(-fips)?\.[a-z0-9-]+\.amazonaws\.com$/,/^vpce-[a-z0-9-]+\.bedrock-runtime\.[a-z0-9-]+\.vpce\.amazonaws\.com$/],
  ANTHROPIC_BEDROCK_MANTLE_BASE_URL:[/^bedrock-mantle\.[a-z0-9-]+\.api\.aws$/],
  ANTHROPIC_AWS_BASE_URL:[/^aws-external-anthropic\.[a-z0-9-]+\.api\.aws$/],
  ANTHROPIC_VERTEX_BASE_URL:[/^([a-z0-9-]+-)?aiplatform\.googleapis\.com$/,/^aiplatform\.[a-z0-9-]+\.rep\.googleapis\.com$/],
  ANTHROPIC_GOOGLE_CLOUD_BASE_URL:[/^claude\.googleapis\.com$/],
  ANTHROPIC_FOUNDRY_BASE_URL:[/^[a-z0-9-]+\.services\.ai\.azure\.com$/]});
export const claudeRoutingNames=Object.freeze(['ANTHROPIC_BASE_URL',...routingSwitches,...Object.keys(providerEndpoints)]);
const parsed=value=>{try{return new URL(value);}catch{return null;}};
const defaultAnthropic=value=>parsed(value)?.href==='https://api.anthropic.com/';
function ownedEndpoint(value,hosts) {
  const url=parsed(value);
  return Boolean(url) && url.protocol==='https:' && !url.username && !url.password && url.port==='' && !url.search && !url.hash &&
    hosts.some(host=>host.test(url.hostname));
}
// The first routing setting found, or null. Names compare without case, as Windows reads them.
function routingOverride(entries,where) {
  for (const variable of claudeRoutingNames) {
    const value=entries.get(variable);
    if (value===undefined || value==='') continue;
    if (variable==='ANTHROPIC_BASE_URL' ? defaultAnthropic(value) :
      Object.hasOwn(providerEndpoints,variable) && ownedEndpoint(value,providerEndpoints[variable])) continue;
    return {variable,where};
  }
  return null;
}
const upperEntries=source=>{
  const entries=new Map();
  for (const [name,value] of Object.entries(source ?? {})) if (typeof value==='string') entries.set(name.toUpperCase(),value);
  return entries;
};

export function claudeProcessEnv(source=process.env) {
  const env={};
  // The native client locates its own existing profile. Unrelated process credentials, provider redirects, shell startup
  // hooks and proxies stay out; the documented sign-in variables pass by exact name.
  for (const key of ['PATH','PATHEXT','SystemRoot','SystemDrive','WINDIR','COMSPEC','TEMP','TMP',
    'HOME','USERPROFILE','LOCALAPPDATA','APPDATA','PROGRAMDATA','ProgramFiles','ProgramFiles(x86)',
    'PROCESSOR_ARCHITECTURE','LANG','LC_ALL']) {
    if (typeof source[key]==='string') env[key]=source[key];
  }
  if (source.CLAUDE_CONFIG_DIR && path.isAbsolute(source.CLAUDE_CONFIG_DIR))
    env.CLAUDE_CONFIG_DIR=source.CLAUDE_CONFIG_DIR;
  const entries=upperEntries(source);
  for (const name of claudeCredentialNames) if (entries.get(name)) env[name]=entries.get(name);
  // A client SPIRALMESH starts never updates the installed Claude Code. During a qualification job on 2026-12-03 the
  // session it started, 03:24:40 to 03:24:57 UTC, wrote Claude Code 2.1.335 at 03:24:52; 2.1.332, the version this
  // release needs, was later no longer installed, and the native route stopped being ready.
  env.DISABLE_AUTOUPDATER='1';
  return env;
}

// The one environment that the status call and the session both get: claudeProcessEnv, then the allowlisted entries of the
// env block in Claude Code's user settings over the process values (as a session that reads that file applies them; that
// block never holds a Claude plan token, which readClaudeSignInSettings refuses there before reading any value), then,
// for the API key choice only, the Anthropic key typed into SPIRALMESH, then the fixed session values. It stays in memory:
// it goes only to the child processes, never to disk, a log, a receipt, the evidence or the page. The session gets it
// through claudeLaunchEnvironment below.
export function claudeEnvironment({source=process.env,settingsEnv={},apiKey=null}={}) {
  return {...claudeProcessEnv(source),...settingsEnv,...(apiKey?{ANTHROPIC_API_KEY:apiKey}:{}),...claudeSessionEnv};
}

// The session's environment: the one its launch-time status call ran with, less an Anthropic API key that Claude Code did not
// report signing in with. Claude Code 2.1.332 can ask in its session whether to use an API key it finds in its environment,
// and could fall back to one when a Claude account login expires; either would bill that key instead of the sign-in the
// person chose and acknowledged. So ANTHROPIC_API_KEY reaches the session only when the reported sign-in is that key (the
// key typed into SPIRALMESH, or one set outside it for another sign-in). Leaving it out cannot change what the status call
// reported: Claude Code chose that sign-in with the key present.
const keySignIns=['spiralmesh_key','api_key_env'];
export function claudeLaunchEnvironment(env,signIn) {
  const launch={...env};
  if (!keySignIns.includes(signIn?.via)) for (const name of Object.keys(launch)) if (name.toUpperCase()==='ANTHROPIC_API_KEY') delete launch[name];
  return launch;
}

// The sign-in keys of Claude Code's user settings file. The session runs with --restricted, which ignores that file, so
// they are copied: these four helper commands into the session's settings file, and the allowlisted env entries into its
// environment only. The routing entries of that env block are returned for the routing check.
export const claudeHelperKeys=Object.freeze(['apiKeyHelper','awsAuthRefresh','awsCredentialExport','gcpAuthRefresh']);
export function claudeUserSettingsFile(source=process.env,home=os.homedir()) {
  const config=typeof source.CLAUDE_CONFIG_DIR==='string' && path.isAbsolute(source.CLAUDE_CONFIG_DIR) ? source.CLAUDE_CONFIG_DIR : path.join(home,'.claude');
  return path.join(config,'settings.json');
}
const unreadable=()=>Error('CLAUDE_SETTINGS_UNREADABLE');
// beta.10 phase 1: SPIRALMESH never uses a Claude plan token's value from Claude Code's user settings. Because the session
// runs with --restricted, which ignores that file, a CLAUDE_CODE_OAUTH_TOKEN in its env block was once read and put in the
// session's environment. The file is still read and parsed as a whole, so its bytes are in memory while it is checked, but
// an entry of that name, in any case and at any value, now refuses the file with this code as soon as the env block is
// found, before any value of the block is looked at, so the token reaches no status call, session, seal, result, log or
// file. The person removes it from that file and sets the token in Windows instead, or signs in with their Claude account
// in Claude Code.
const planTokenName='CLAUDE_CODE_OAUTH_TOKEN';
const planTokenPlaced=()=>Error('CLAUDE_PLAN_TOKEN_IN_SETTINGS');
// No file means no settings. A file that cannot be read as settings fails closed, and so does a sign-in key or an env entry
// of a name checked here that is not text. A Claude plan token in the env block is refused (planTokenPlaced). Other entries
// are left to Claude Code.
export function readClaudeSignInSettings(file) {
  let text;
  try {
    if (statSync(file).size>1024*1024) throw unreadable();
    text=readFileSync(file,'utf8');
  } catch (error) {
    if (error?.code==='ENOENT') return {helpers:{},env:{},routing:new Map()};
    throw unreadable();
  }
  let settings;
  try { settings=JSON.parse(text.replace(/^﻿/,'')); } catch { throw unreadable(); }
  if (!settings || typeof settings!=='object' || Array.isArray(settings)) throw unreadable();
  const helpers={},env={},routing=new Map();
  for (const key of claudeHelperKeys) {
    if (!Object.hasOwn(settings,key)) continue;
    if (typeof settings[key]!=='string') throw unreadable();
    if (settings[key].trim()) helpers[key]=settings[key];
  }
  if (Object.hasOwn(settings,'env')) {
    const block=settings.env;
    if (!block || typeof block!=='object' || Array.isArray(block)) throw unreadable();
    // By name alone: no value of the block has been looked at yet.
    if (Object.keys(block).some(name=>name.toUpperCase()===planTokenName)) throw planTokenPlaced();
    for (const [name,value] of Object.entries(block)) {
      const upper=name.toUpperCase();
      const credential=claudeCredentialNames.includes(upper),route=claudeRoutingNames.includes(upper);
      if (!credential && !route) continue;
      if (typeof value!=='string') throw unreadable();
      if (route) routing.set(upper,value);
      if (credential) env[upper]=value;
    }
  }
  return {helpers,env,routing};
}

// Claude Code's global config file: .claude.json in the folder CLAUDE_CONFIG_DIR names, otherwise in the profile folder.
export function claudeGlobalConfigFile(source=process.env,home=os.homedir()) {
  return path.join(typeof source.CLAUDE_CONFIG_DIR==='string' && path.isAbsolute(source.CLAUDE_CONFIG_DIR) ? source.CLAUDE_CONFIG_DIR : home,'.claude.json');
}
// The Anthropic API keys Claude Code was told not to use, by the last 20 characters of each key after trimming, as Claude
// Code keeps its answers in customApiKeyResponses (read in the 2.1.333 and 2.1.335 executables as bytes, never run). Its
// interactive session uses ANTHROPIC_API_KEY only when that key's ending is in the approved list, asks only about a key in
// neither list, and after a no uses another sign-in saved in it, without asking again; claude auth status, which does not
// run interactively, reports the key whatever the answer. No file means no answers. A file that cannot be read as that
// config fails closed. Only that list is kept, in memory; nothing else in the file is read on.
export function readClaudeKeyAnswers(file) {
  let text;
  try {
    if (statSync(file).size>64*1024*1024) throw unreadable();
    text=readFileSync(file,'utf8');
  } catch (error) {
    if (error?.code==='ENOENT') return {rejected:[]};
    throw unreadable();
  }
  let config;
  try { config=JSON.parse(text.replace(/^﻿/,'')); } catch { throw unreadable(); }
  if (!config || typeof config!=='object' || Array.isArray(config)) throw unreadable();
  const rejected=config.customApiKeyResponses?.rejected;
  return {rejected:Array.isArray(rejected)?rejected.filter(value=>typeof value==='string'):[]};
}
const keyEnding=key=>key.trim().slice(-20);

// The status call's runner: exit 0 with its output, or another exit code without its output (1: not signed in). A spawn
// failure, a timeout or an output over the limit rejects.
export function runClaudeStatus(exe,args,options) {
  return new Promise((resolve,reject)=>{
    execFile(exe,args,options,(error,stdout)=>{
      if (!error) return resolve({code:0,stdout:String(stdout)});
      if (Number.isSafeInteger(error.code) && !error.killed && error.signal==null) return resolve({code:error.code,stdout:''});
      reject(Error('CLAUDE_STATUS_UNREADABLE'));
    });
  });
}

// The only fields of claude auth status that are read. E-mail, organization, folder and every other field are dropped
// here, when the output is parsed, and are never kept, logged or shown. Only a Start's payer binding reads the account and
// organization identifiers before they are dropped, and it keeps sealed values alone (claudePayerBinding below).
const statusFields=['loggedIn','authMethod','apiProvider','apiKeySource','subscriptionType','loginExpiresAt'];
function statusOf(raw) {
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) return null;
  return Object.fromEntries(statusFields.filter(key=>Object.hasOwn(raw,key)).map(key=>[key,raw[key]]));
}

// The fields of claude auth status that say who pays for Claude Code's use. The pinned Claude Code 2.1.332 (claudeDigest,
// e6652f9170a07df4...), read as bytes, not run, builds its status with the account's e-mail address (email) and its
// organization's id and name (orgId, orgName) for a Claude account login (claude.ai) and for a saved Console login (/login
// managed key), with the e-mail (email) of a Claude apps gateway sign-in, and with organizationSignInOrgId, an organization
// sign-in that settings set. storedLoginOrganizationUuid, the organization of the stored Claude account login, appears only
// from 2.1.333 on, so the pinned client never names it and it compares nothing here. When the first reading of a Start
// names none of these fields, as with a plan token from claude setup-token, later readings are compared by sign-in record
// and credential source, and one that names any of them is a changed sign-in (claudePayerBinding).
const payerFields=Object.freeze(['email','orgId','orgName','storedLoginOrganizationUuid','organizationSignInOrgId']);
const sortedEntries=value=>JSON.stringify(Object.entries(value && typeof value==='object'?value:{}).sort(([a],[b])=>a<b?-1:a>b?1:0));
const payerBindings=new WeakSet();

// beta.10 phase 1: the AWS shared config and credentials files behind a sign-in that Amazon Web Services bills (Amazon
// Bedrock, its Mantle endpoint, Claude Platform on AWS). They say what an AWS profile signs in with, and, when the
// environment sets no AWS region, they give the region Claude Code 2.1.332 uses for Bedrock (read in the pinned executable
// as bytes, never run). Their paths are those of AWS_CONFIG_FILE and AWS_SHARED_CREDENTIALS_FILE, or .aws/config and
// .aws/credentials in the home folder the AWS SDK takes from the session's environment (HOME, then USERPROFILE, then the
// system's), as the session would find them. A path that is not a full path once a leading ~/ is expanded (fullPath) is
// returned as it is, never resolved against SPIRALMESH's own folder: the status call runs in an empty folder of its own and
// the session in the attempt's folder, so such a path can name another file for each (beta.10 phase 1 review). For either
// variable the check refuses it (CLAUDE_AWS_FILE_RELATIVE), and the stamp never looks at it.
// A full path names the same file from every folder: on Windows it starts with a drive letter and a slash, or it is a network
// path (two slashes and a server name); elsewhere it starts with a slash. On Windows a path that starts with one slash, or
// with a drive letter and no slash, still depends on the drive or the folder a process runs in.
const fullPath=file=>process.platform==='win32' ? /^(?:[a-zA-Z]:[\\/]|[\\/]{2}[^\\/])/.test(file) : path.isAbsolute(file);
export function claudeAwsSettingsFiles(env,home=os.homedir()) {
  const text=name=>typeof env?.[name]==='string' && env[name]!=='' ? env[name] : null;
  const base=text('HOME') ?? text('USERPROFILE') ?? home;
  const file=(name,fallback)=>{
    const named=text(name);
    if (named===null) return fallback;
    const expanded=/^~[\\/]/.test(named) ? path.join(base,named.slice(2)) : named;
    return fullPath(expanded) ? path.resolve(expanded) : expanded;
  };
  return [file('AWS_CONFIG_FILE',path.join(base,'.aws','config')),file('AWS_SHARED_CREDENTIALS_FILE',path.join(base,'.aws','credentials'))];
}
// The first of AWS_CONFIG_FILE and AWS_SHARED_CREDENTIALS_FILE that env sets to a path that is not a full path, or null; files
// are claudeAwsSettingsFiles(env).
const awsFileVariables=Object.freeze(['AWS_CONFIG_FILE','AWS_SHARED_CREDENTIALS_FILE']);
const relativeAwsFile=(env,files)=>awsFileVariables.find((name,index)=>typeof env?.[name]==='string' && env[name]!=='' &&
  !fullPath(files[index])) ?? null;
// What a payer binding keeps of those files, made with that binding's own key (claudePayerBinding): for each, whether it
// exists, its kind, identity, size and last write time, and for a file a keyed hash of its bytes (HMAC-SHA-256 with that
// key, as the identifiers are sealed). The bytes go only into that hash, in memory, and are never kept, written, logged or
// shown, and the stamp goes only into the binding's sealed credential source. So an edit, a replacement or a removal of
// either file between two readings of one Start is a changed sign-in, also an edit that keeps the file's size and lands
// within the same step of its last write time, which the file's times cannot show (beta.10 phase 1 review). A file whose
// bytes cannot be read keeps the reason in place of the hash, and its size and last write time still count. A path that is
// not a full path is never looked at.
function awsSettingsStamp(files,keyed) {
  return files.map(file=>{
    if (!fullPath(file)) return 'relative';
    let stat;
    try { stat=statSync(file,{bigint:true}); }
    catch (error) { return error?.code==='ENOENT' || error?.code==='ENOTDIR' ? 'none' : 'unreadable:'+String(error?.code); }
    const stamp=[stat.isFile()?'file':'other',stat.dev,stat.ino,stat.size,stat.mtimeNs];
    if (stat.isFile()) stamp.push(bytesHash(file,keyed));
    return stamp.join('/');
  });
}
// The keyed hash of one file's bytes, read in chunks into the hash alone, the chunk wiped afterwards; or the reason they
// cannot be read.
function bytesHash(file,keyed) {
  const chunk=Buffer.alloc(64*1024);
  let fd=null;
  try {
    fd=openSync(file,'r');
    const hash=keyed();
    for (let read;(read=readSync(fd,chunk,0,chunk.length,null))>0;) hash.update(chunk.subarray(0,read));
    return hash.digest('base64');
  } catch (error) { return 'unreadable:'+String(error?.code); }
  finally {
    chunk.fill(0);
    if (fd!==null) try { closeSync(fd); } catch { /* It is closed already. */ }
  }
}
// A Start's payer binding (beta.9 recheck): who pays for Claude Code's use, as the first check of one Start found it, held in
// memory for that Start alone. The route check of a Start (src/server.js, at Start and at Agree and start) makes one and
// hands it to the Start (src/source-recovery-service.js), which hands it to its own check, to the supervisor's two
// launch-time readings and to its launch claim (src/native-claude.js); a Start given none makes its own, and its own check is
// then the first. The first reading that reports a sign-in binds it: the sign-in record, the credential source (the
// environment the status call ran with, and so every AWS profile, region and provider variable in it, the key helper
// commands, and for a sign-in that Amazon Web Services bills the stamp of the AWS shared config and credentials files,
// with a keyed hash of their bytes) and the account and organization identifiers the status names (payerFields). Each is
// sealed with a key made for this binding alone (HMAC-SHA-256), so no identifier, no byte of those files, and no hash that
// could be matched to either, is kept; none reaches a readiness result, the page, a log, an error text, a receipt, the
// evidence or the disk. Every later reading must report the same: another sign-in, another source or another identifier is
// a changed sign-in (CLAUDE_SIGN_IN_CHANGED), and an identifier the first reading named that a later one no longer names
// leaves who pays unverified (CLAUDE_PAYER_UNVERIFIED). Either way the person starts again and acknowledges the sign-in
// Claude Code reports then.
export function claudePayerBinding() {
  const key=randomBytes(32);
  const seal=text=>createHmac('sha256',key).update(text).digest('base64');
  let bound=null;
  const binding=Object.freeze({
    // The identifiers a parsed status names, each sealed, or null for each it does not name. The status is not kept.
    identify:status=>Object.freeze(payerFields.map(field=>{
      const value=status && typeof status==='object' && !Array.isArray(status)?status[field]:undefined;
      return value===undefined || value===null || value===''?null:seal(JSON.stringify(value));
    })),
    // The refusal code for one reading measured against the first, or null. The first reading binds the payer. files are the
    // paths of the AWS shared files (claudeAwsSettingsFiles), empty for a sign-in another company bills; the binding stamps
    // them itself, with its own key (awsSettingsStamp).
    admit({signIn,env,helpers,identity,files=[]}) {
      if (!Array.isArray(identity) || identity.length!==payerFields.length) throw TypeError('A reading names its payer through identify.');
      if (!Array.isArray(files) || files.some(file=>typeof file!=='string')) throw TypeError('A reading names the AWS shared files by their paths.');
      const stamp=awsSettingsStamp(files,()=>createHmac('sha256',key));
      const reading={signIn,source:seal(sortedEntries(env)+'\n'+sortedEntries(helpers)+'\n'+JSON.stringify(stamp)),identity};
      if (!bound) { bound=reading; return null; }
      if (!sameClaudeSignIn(bound.signIn,signIn) || bound.source!==reading.source ||
        identity.some((value,index)=>value!==null && value!==bound.identity[index])) return 'CLAUDE_SIGN_IN_CHANGED';
      if (identity.some((value,index)=>value===null && bound.identity[index]!==null)) return 'CLAUDE_PAYER_UNVERIFIED';
      return null;
    },
    // Whether a launch may claim this sign-in record: only the bound one. Every check of a Start reads through its binding
    // before the launch claim, so the claim finds it bound. A binding that no reading has bound holds no sign-in at all, so a
    // claim through it fails closed (src/source-recovery-service.js refuses it with CLAUDE_SIGN_IN_CHANGED).
    holds:signIn=>bound!==null && sameClaudeSignIn(bound.signIn,signIn),
  });
  payerBindings.add(binding);
  return binding;
}
export const isClaudePayerBinding=value=>payerBindings.has(value);
// What claude auth status reports for each built-in sign-in, as Claude Code 2.1.332 documents it and its code shows. An
// oauth_token sign-in is split by the documented order of the variables present: ANTHROPIC_AUTH_TOKEN is a bearer token
// whose biller is unknown; otherwise CLAUDE_CODE_OAUTH_TOKEN is a Claude plan token; otherwise it is an Anthropic profile.
// Anything else, or a combination that does not fit, is unknown (null) and fails closed.
function classify(status,env,choice) {
  const {authMethod,apiProvider}=status;
  if (!Object.hasOwn(claudeApiProviders,apiProvider ?? '')) return null;
  const set=name=>typeof env[name]==='string' && env[name]!=='';
  let via;
  if (authMethod==='third_party') via='third_party';
  else if (authMethod==='claude.ai') via='claude_login';
  else if (authMethod==='oauth_token') via=set('ANTHROPIC_AUTH_TOKEN')?'bearer_token':set('CLAUDE_CODE_OAUTH_TOKEN')?'setup_token':'anthropic_profile';
  else if (authMethod==='api_key' && status.apiKeySource==='ANTHROPIC_API_KEY') via=choice==='api_key'?'spiralmesh_key':'api_key_env';
  else if (authMethod==='api_key' && status.apiKeySource==='/login managed key') via='console_login';
  else if (authMethod==='api_key_helper') via='key_helper';
  else return null;
  const plan=['claude_login','setup_token'].includes(via) && claudePlanTiers.includes(status.subscriptionType)?status.subscriptionType:null;
  return claudeSignIn(via,apiProvider,plan);
}
// loginExpiresAt, reported since 2.1.318: epoch milliseconds or seconds, or a date. Null when absent; NaN when it cannot be read.
function expiresAt(value) {
  if (value===undefined || value===null) return null;
  if (typeof value==='number') return Number.isFinite(value) && value>0 ? (value<1e11 ? value*1000 : value) : NaN;
  if (typeof value==='string' && value.trim()) return /^\d+$/.test(value.trim()) ? expiresAt(Number(value.trim())) : Date.parse(value);
  return NaN;
}

const billerNames={anthropic:'Anthropic',aws:'Amazon Web Services',google:'Google Cloud',microsoft:'Microsoft',
  gateway_operator:'The organization that runs your Claude apps gateway'};
const choiceNames={plan:'your Claude plan',api_key:'your Anthropic API key in SPIRALMESH',other:'another sign-in set up in Claude Code'};
// What SPIRALMESH can bound of a per-use sign-in's spending: the session's time, not its dollars.
const sessionBound='Stop, or the end of the 30 minutes, ends Claude Code\'s session, and a request already sent may still be billed.';
// beta.10 phase 1: what a sign-in that no real run has gone through adds to its detail (claudeUnseenProviders).
const unseenNote=' This sign-in has not been seen in a real run: if Claude Code names its model there under an id this release does not expect, the attempt ends uncertain and the job holds.';
function signedInDetail(signIn) {
  const label=claudeSignInLabel(signIn);
  if (signIn.billing==='plan') return 'Signed in with '+label+'. Its use counts against that plan; if paid usage credits are on in that Claude account, use past the plan\'s limits is charged to it. SPIRALMESH does not measure or limit Claude Code\'s use.';
  if (signIn.billing==='per_use') return 'Signed in with '+label+'. '+billerNames[signIn.biller]+' bills Claude Code\'s use per request to the account behind that sign-in. SPIRALMESH cannot cap that spending; '+sessionBound+
    (claudeUnseenProviders.includes(signIn.provider)?unseenNote:'');
  return 'Signed in with '+label+'. SPIRALMESH cannot tell who bills Claude Code\'s use and cannot cap that spending; '+sessionBound;
}
const details={
  CLAUDE_SIGN_IN_CHOICE:'Choose how Claude Code signs in: your Claude plan, your Anthropic API key in SPIRALMESH, or another sign-in set up in Claude Code.',
  CLAUDE_CLIENT_REQUIRED:'Install the released Windows x64 Claude Code '+claudeVersion+' native client with the official installer and that version number (see the setup guide). Newer Claude Code versions are not yet qualified with this release.',
  CLAUDE_SETTINGS_UNREADABLE:'SPIRALMESH could not read Claude Code\'s user settings file (settings.json) as settings, so it cannot tell how Claude Code signs in. Correct that file, then press Recheck setup.',
  CLAUDE_PLAN_TOKEN_IN_SETTINGS:'Claude Code\'s user settings file (settings.json) sets CLAUDE_CODE_OAUTH_TOKEN, a Claude plan token, in its env block. SPIRALMESH does not use a Claude plan token from that file, so it does not start Claude Code while the token is there. Remove it from that file. Then set the token in Windows as a user environment variable and restart SPIRALMESH, or sign in with your Claude account in Claude Code. Then press Recheck setup.',
  CLAUDE_KEY_REQUIRED:'You chose your Anthropic API key, but SPIRALMESH holds no Anthropic API key to give Claude Code. Type your Anthropic key under Connect AIs, then try again.',
  CLAUDE_STATUS_UNREADABLE:'Claude Code did not report its sign-in in time or in the expected form. Press Recheck setup to try again.',
  CLAUDE_SIGN_IN_REQUIRED:'Claude Code is not signed in. Sign in to Claude Code the way you choose (see the setup guide), then press Recheck setup.',
  CLAUDE_SIGN_IN_UNKNOWN:'Claude Code reported a sign-in that this release does not recognize, so SPIRALMESH does not start it. Sign in to Claude Code another way, then press Recheck setup.',
  CLAUDE_LOGIN_EXPIRED:'Claude Code\'s Claude account login has expired. Sign in again in Claude Code, then press Recheck setup. With an expired login, Claude Code could switch to another saved sign-in that is billed differently.',
  CLAUDE_KEY_DECLINED:'Claude Code was told before not to use this Anthropic API key, and it keeps that answer: it would not ask again, and would use another sign-in saved in it, billed another way. To use the key, open Claude Code once in PowerShell with the key set in ANTHROPIC_API_KEY, turn on Use custom API key in /config, close Claude Code, then press Recheck setup. Or choose another sign-in.',
  // Only a check given a Start's payer binding refuses with these two (claudePayerBinding).
  CLAUDE_SIGN_IN_CHANGED:'Since the first check at this Start, Claude Code reports another sign-in, another account or organization, or other credential settings or key helper commands, so someone else could pay for its use. Start again to check the sign-in Claude Code reports now and to confirm how its use is billed.',
  CLAUDE_PAYER_UNVERIFIED:'The first check at this Start read which account and organization Claude Code signs in with, and a later check no longer names them, so SPIRALMESH cannot confirm who pays for Claude Code\'s use. Start again to check the sign-in Claude Code reports now and to confirm how its use is billed.',
};
// The same code when Claude Code's global config file, where it keeps its answers about API keys, cannot be read.
const answersUnreadable='SPIRALMESH could not read Claude Code\'s global config file (.claude.json), where Claude Code keeps its answer whether to use an API key it finds in its environment, so it cannot tell whether Claude Code would use this key. Correct that file, then press Recheck setup.';
// The same code when a key helper in Claude Code's user settings file did not apply to the sign-in Claude Code reports.
const helperIgnored='Claude Code\'s user settings file sets an API key helper, but Claude Code reports a sign-in that the helper would take the place of, so Claude Code did not apply that file as SPIRALMESH reads it. SPIRALMESH cannot tell which sign-in Claude Code\'s session would use, so it does not start Claude Code. Correct that file, or remove the helper from it, then press Recheck setup.';
// Every code a readiness check can refuse with. Each names one cause; the detail never holds a value from the environment,
// the settings or the status output.
// beta.10 phase 1: Amazon Bedrock and its Mantle endpoint are accepted, so CLAUDE_PROVIDER_UNVERIFIED, beta.9's refusal of
// them, is no longer among these; a Claude plan token in Claude Code's user settings is (CLAUDE_PLAN_TOKEN_IN_SETTINGS), and
// so is an AWS shared file named by a path that is not a full path (CLAUDE_AWS_FILE_RELATIVE, beta.10 phase 1 review).
export const claudeReadinessCodes=Object.freeze([...Object.keys(details),'CLAUDE_ROUTING_OVERRIDE','CLAUDE_SIGN_IN_MISMATCH','CLAUDE_AWS_FILE_RELATIVE']);
const routingDetail=({variable,where})=>'Claude Code is set up with '+variable+', a setting that changes where its requests go or how they are authenticated. SPIRALMESH cannot say where those requests would go or who would bill them, so it does not start Claude Code with it. Remove '+variable+' from '+
  (where==='settings'?'the env block of Claude Code\'s user settings':'the Windows environment SPIRALMESH starts with')+', then press Recheck setup.';
const relativeAwsDetail=(variable,where)=>variable+' is not set to a full path. SPIRALMESH checks Claude Code\'s sign-in from one folder and Claude Code\'s session runs in another, so each could read a different file, and SPIRALMESH could not confirm who pays for Claude Code\'s use. Set '+variable+' to the file\'s full path, one that starts with a drive letter or with ~/ for your home folder, in '+
  (where==='settings'?'the env block of Claude Code\'s user settings':'the Windows environment SPIRALMESH starts with')+', then press Recheck setup.';
const mismatchDetail=(choice,signIn)=>'Claude Code reports '+claudeSignInLabel(signIn)+', which does not match the sign-in chosen for it: '+choiceNames[choice]+'. Choose the matching option, or change how Claude Code signs in, then press Recheck setup.';
// The sign-ins a key helper in Claude Code's user settings takes the place of, by Claude Code's order of credentials.
const helperOutranks=Object.freeze(['claude_login','setup_token','console_login']);

async function matchesBinary(exe,expectedDigest) {
  const identity = () => {
    const stat = statSync(exe, {bigint:true});
    if (!stat.isFile()) return null;
    return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('/');
  };
  const key = identity();
  if (!key)return false;
  const bound=expectedDigest+'/'+key;
  if (cache.get(exe) !== bound) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(exe)) hash.update(chunk);
    if (hash.digest('hex') !== expectedDigest || identity() !== key)return false;
    cache.set(exe,bound);
  }
  return true;
}

// The official installer retains versioned executables even when its bin alias updates.
// Both status and the interactive supervisor call verifiedClaude with release-owned pins.
export async function findPinnedInstallation(userHome,version,expectedDigest) {
  const base=path.join(userHome,'.local');
  for(const exe of [path.join(base,'bin','claude.exe'),path.join(base,'share','claude','versions',version)]){
    try{if(await matchesBinary(exe,expectedDigest))return exe;}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  throw Error('NATIVE_CLIENT_MISMATCH');
}
export async function verifiedClaude() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('NATIVE_WINDOWS_REQUIRED');
  return findPinnedInstallation(os.homedir(),claudeVersion,claudeDigest);
}

// Leave account selection and sign-in in the native client. Read only its supported status command, run with exactly the
// environment the session gets, from an empty folder this check creates and removes. Project data, raw command output and
// authentication files stay out. result is the readiness the page may show; env (which can hold the API key) and helpers
// go only to the supervisor's launch (src/native-claude.js start), so the session gets what the status call got, less an
// API key Claude Code did not report signing in with (claudeLaunchEnvironment).
// loginExpiresAt (epoch milliseconds, or null when none is reported) is the known expiry of a Claude account login, which
// the supervisor carries to the launch; like env it is never part of result.
// choice is the person's sign-in choice, or null to report the sign-in without matching it. apiKey supplies the
// Anthropic key typed into SPIRALMESH and is called only for the API key choice. payer is the payer binding of the Start
// this check belongs to (claudePayerBinding), or null for a check outside a Start (the setup page's). run, executable,
// settingsFile, globalConfigFile, now and workRoot are injectable for tests. A settings file a caller names has its global
// config file beside it, unless the caller names that too, so a test or a harness never reads the profile's own.
export async function inspectClaude({choice=null,apiKey=null,payer=null,env=process.env,settingsFile=claudeUserSettingsFile(env),
    globalConfigFile=settingsFile===claudeUserSettingsFile(env)?claudeGlobalConfigFile(env):path.join(path.dirname(settingsFile),'.claude.json'),
    run=runClaudeStatus,executable=verifiedClaude,now=Date.now,workRoot=os.tmpdir()}={}) {
  if (payer!==null && !isClaudePayerBinding(payer)) throw TypeError('A payer binding comes from claudePayerBinding.');
  const base={available:false,signedIn:false,version:null,digest:null,model:claudeModel,subscriptionType:null,signIn:null,
    choice:claudeSignInChoices.includes(choice)?choice:null,code:null,detail:null};
  const refuse=(code,detail=details[code],extra={})=>({result:{...base,...extra,code,detail}});
  if (choice!==null && !claudeSignInChoices.includes(choice)) return refuse('CLAUDE_SIGN_IN_CHOICE');
  let exe;
  try { exe=await executable(); } catch { return refuse('CLAUDE_CLIENT_REQUIRED'); }
  Object.assign(base,{available:true,version:claudeVersion,digest:claudeDigest});
  let settings;
  // A Claude plan token in that file is refused with its own code before any status call, so its value reaches nothing.
  try { settings=readClaudeSignInSettings(settingsFile); }
  catch (error) { return refuse(error?.message==='CLAUDE_PLAN_TOKEN_IN_SETTINGS'?'CLAUDE_PLAN_TOKEN_IN_SETTINGS':'CLAUDE_SETTINGS_UNREADABLE'); }
  const override=routingOverride(upperEntries(env),'environment') ?? routingOverride(settings.routing,'settings');
  if (override) return refuse('CLAUDE_ROUTING_OVERRIDE',routingDetail(override),{variable:override.variable});
  let key=null;
  if (choice==='api_key') {
    try { key=await apiKey?.(); } catch { key=null; }
    if (typeof key!=='string' || key.length<8 || /[\0-\x1f\x7f]/.test(key)) return refuse('CLAUDE_KEY_REQUIRED');
  }
  const childEnv=claudeEnvironment({source:env,settingsEnv:settings.env,apiKey:key});
  let status,identity=null,dir;
  try {
    dir=mkdtempSync(path.join(workRoot,'spiralmesh-claude-status-'));
    const {code,stdout}=await run(exe,['auth','status'],{cwd:dir,env:childEnv,windowsHide:true,timeout:10000,maxBuffer:16384});
    if (code===1) return refuse('CLAUDE_SIGN_IN_REQUIRED');
    if (code!==0) return refuse('CLAUDE_STATUS_UNREADABLE');
    const parsed=JSON.parse(stdout);
    status=statusOf(parsed);
    // Who pays, for this Start's payer binding only, sealed as it is read; the parsed output is not kept.
    if (status && payer) identity=payer.identify(parsed);
  } catch { return refuse('CLAUDE_STATUS_UNREADABLE'); }
  finally { if (dir) try { rmSync(dir,{recursive:true,force:true}); } catch { /* A busy folder is left for the system to clear. */ } }
  if (!status) return refuse('CLAUDE_STATUS_UNREADABLE');
  if (status.loggedIn!==true || status.authMethod==='none') return refuse('CLAUDE_SIGN_IN_REQUIRED');
  const signIn=classify(status,childEnv,choice);
  if (!signIn) return refuse('CLAUDE_SIGN_IN_UNKNOWN');
  // Within a Start, every reading after the first must report the payer the first one bound (claudePayerBinding). A change
  // is named before any other cause, as the launch-time checks name it (src/native-claude.js admit). For a sign-in that
  // Amazon Web Services bills, the binding also stamps the AWS shared config and credentials files that the session's
  // environment names, with its own key.
  const awsFiles=signIn.biller==='aws'?claudeAwsSettingsFiles(childEnv):[];
  const payerChange=payer?payer.admit({signIn,env:childEnv,helpers:settings.helpers,identity,files:awsFiles}):null;
  if (payerChange) return refuse(payerChange,details[payerChange],{signIn});
  // A key helper outranks these sign-ins in Claude Code's order of credentials. A status that reports one of them beside a
  // helper did not apply the user settings file (Claude Code skips a settings file it cannot accept), while the session,
  // which gets the helper through its own settings file, would use the helper and bill the account behind it.
  if (settings.helpers.apiKeyHelper && helperOutranks.includes(signIn.via)) return refuse('CLAUDE_SETTINGS_UNREADABLE',helperIgnored,{signIn});
  // The client can fall back from an expired Claude account login to another saved sign-in, billed another way.
  let loginExpiresAt=null;
  if (signIn.via==='claude_login') {
    const expiry=expiresAt(status.loginExpiresAt);
    if (Number.isNaN(expiry)) return refuse('CLAUDE_SIGN_IN_UNKNOWN');
    if (expiry!==null && expiry<=now()) return refuse('CLAUDE_LOGIN_EXPIRED');
    loginExpiresAt=expiry;
  }
  if (choice!==null && !claudeSignInMatches(choice,signIn)) return refuse('CLAUDE_SIGN_IN_MISMATCH',mismatchDetail(choice,signIn),{signIn});
  // beta.10 phase 1 review: an AWS shared file named by a path that is not a full path would be another file for the status
  // call above, which ran in an empty folder of its own, and for the session, which runs in the attempt's folder, so a sign-in
  // that Amazon Web Services bills is refused with it. Within a Start, a later reading that names such a path where the first
  // did not has stopped above as a changed sign-in.
  const relative=signIn.biller==='aws'?relativeAwsFile(childEnv,awsFiles):null;
  if (relative) return refuse('CLAUDE_AWS_FILE_RELATIVE',relativeAwsDetail(relative,Object.hasOwn(settings.env,relative)?'settings':'environment'),
    {signIn,variable:relative});
  // beta.10 phase 1: Amazon Bedrock and its Mantle endpoint are accepted like every other cloud provider. Their names say they
  // have not been seen in a real run (src/native-claude-contract.js claudeSignInLabel), and a session there that names
  // another model id than one its provider serves the approved model under ends uncertain (src/claude-native-event.js).
  // An Anthropic API key Claude Code was told not to use: its session would use another sign-in without asking, while the
  // status call still reports the key.
  if (keySignIns.includes(signIn.via)) {
    let answers;
    try { answers=readClaudeKeyAnswers(globalConfigFile); } catch { return refuse('CLAUDE_SETTINGS_UNREADABLE',answersUnreadable,{signIn}); }
    const used=childEnv.ANTHROPIC_API_KEY;
    if (typeof used==='string' && answers.rejected.includes(keyEnding(used))) return refuse('CLAUDE_KEY_DECLINED',details.CLAUDE_KEY_DECLINED,{signIn});
  }
  return {result:{...base,signedIn:true,signIn,subscriptionType:signIn.plan,detail:signedInDetail(signIn)},env:childEnv,helpers:settings.helpers,loginExpiresAt};
}

// The readiness the page and the Start checks read: never the environment, a key or the helper commands.
export async function claudeReadiness(options={}) {
  return (await inspectClaude(options)).result;
}
