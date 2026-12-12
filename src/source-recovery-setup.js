import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import { verifyInstalledRunner, runnerSocket, isWindowsTarMissing, windowsTarDetail } from './runner-identity.js';
import { IMAGE } from './project-command.js';
import { qualifyOllama } from './adapters/local-project.js';
import { CLEAN_MODEL, CLEAN_MANIFEST, cleanProfile, buildSpec, reviewSpec } from './worker-profile.js';
import { modelSetupStatus } from './setup-worker-models.js';
import { LOCAL_BASE_URL } from './local-service.js';
import { REVIEW_MANIFEST, REVIEW_MODEL } from './adapters/local-review.js';

const exec = promisify(execFile);
// SPIRALMESH no longer installs, signs in or runs Codex (plan 2, Phase 1): the Codex check, its pinned 0.145.0 version, its
// managed profile homes and their environment are gone, so the setup check runs no Codex executable on any platform and
// reports no Codex item.
export async function runnerReadiness({run=exec,verify=verifyInstalledRunner}={}) {
  const socket=runnerSocket;
  const docker=async args=>(await run('docker',['--host',socket,...args],{windowsHide:true,timeout:15000,maxBuffer:8192})).stdout.trim();
  try { await docker(['info','--format','{{.OSType}}']); }
  catch { return {available:false,engine:false,detail:'Start a local Docker Desktop Linux engine to run protected tests.'}; }
  try {
    if(await docker(['image','inspect','--format','{{.Id}} {{.Os}}/{{.Architecture}}',IMAGE])!==IMAGE+' linux/amd64')
      throw Error('image mismatch');
  } catch { return {available:false,engine:true,imagePresent:false,detail:'The pinned Node test image is missing. The download is about 77 MB.'}; }
  try {
    const identity=await verify();
    const version=await docker(['run','--pull=never','--rm','--read-only','--network','none','--cap-drop','ALL',
      '--security-opt','no-new-privileges','--pids-limit','32','--memory','96m','--user','65534:65534','--entrypoint','/usr/local/bin/node',IMAGE,'--version']);
    if(version!=='v25.2.1')throw Error('Node version');
    return {available:true,engine:true,imagePresent:true,...identity,detail:'The isolated Node test process ran successfully.'};
  }catch(error) { return {available:false,engine:true,imagePresent:true,detail:isWindowsTarMissing(error)?windowsTarDetail:'The pinned image exists, but the isolated Node test process did not pass.'}; }
}
let qualification;
export async function recoveryReadiness(force=false) {
  if(qualification && !force && Date.now()-qualification.at < 12000) return qualification.result;
  const result=Promise.all([
    runnerReadiness(),
    qualifyOllama({connection:{kind:'ollama',baseUrl:LOCAL_BASE_URL,model:CLEAN_MODEL,pin:{digest:CLEAN_MANIFEST}},timeoutMs:15000})
      .then(q=>({available:true,model:q.model,digest:q.digest,transport:q.transport,profileId:q.profileId,profileDigest:q.profileDigest,detail:'The public model weights, configuration, and signed local runtime match this release.'}))
      .catch(()=>({available:false,model:CLEAN_MODEL,digest:CLEAN_MANIFEST,detail:'Choose Prepare local workers to verify the builder. If setup reports damaged files, follow the repair shown there and recheck.'})),
    qualifyOllama({connection:{kind:'ollama',baseUrl:LOCAL_BASE_URL,model:REVIEW_MODEL,pin:{digest:REVIEW_MANIFEST}},timeoutMs:15000})
      .then(q=>({available:true,model:q.model,digest:q.digest,detail:'The reviewer weights, its published template and the signed local runtime match this release.'}))
      .catch(()=>({available:false,model:REVIEW_MODEL,detail:'Start the signed Windows Ollama app, choose Prepare local workers to download the pinned reviewer, then Recheck setup.'})),
  ]).then(([docker,local,review])=>({docker,local,review,
    hardware:{ramGiB:Math.round(os.totalmem()/2**30),freeGiB:Math.round(os.freemem()/2**30),architecture:process.arch},
    modelSetup:modelSetupStatus(),selection:{builderModel:CLEAN_MODEL,builderProfile:cleanProfile.id,reviewerModel:REVIEW_MODEL,builderBytes:buildSpec.bytes,reviewerBytes:reviewSpec.bytes,builderLicense:buildSpec.licenseUrl,reviewerLicense:reviewSpec.licenseUrl}}));
  qualification={at:Date.now(),result};
  return result;
}

