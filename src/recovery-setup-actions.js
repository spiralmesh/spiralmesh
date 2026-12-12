import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { prepareCustomerModels, isModelSetupProblem } from './setup-worker-models.js';
import { runnerReference, verifyInstalledRunner, runnerSocket, isWindowsTarMissing, windowsTarDetail } from './runner-identity.js';
export { runnerReference };

const exec = promisify(execFile);
const socket=runnerSocket;

async function prepareRunner() {
  await exec('docker',['--host',socket,'pull','--platform','linux/amd64',runnerReference],
    {windowsHide:true, timeout:300000,maxBuffer:2*1024*1024});
  await verifyInstalledRunner();
  return 'Pinned image verified. Choose Recheck setup to test the runtime.';
}
async function startRunner() {
  if(process.platform!=='win32')throw Error('Desktop startup is supported on Windows only.');
  await exec('docker',['desktop','start','--detach'],{windowsHide:true,timeout:45000});
  return 'Docker Desktop was asked to start. Review any Docker dialog, then recheck setup.';
}

// The setup page's three actions. SPIRALMESH no longer installs Codex or opens a sign-in for it, so neither is an action
// here: a request that names one is refused like any unknown action, before anything runs.
const messages = {models:'Could not prepare the pinned local workers. Check the signed Ollama service and available disk space.',
  image:'The pinned test image could not be prepared. Check Docker Desktop and registry access, then recheck setup.',
  desktop:'Docker Desktop could not start. Use the official Windows installer or open Docker Desktop and review its prompts.'};
export function createRecoverySetupActions(actions={image:prepareRunner,desktop:startRunner,models:prepareCustomerModels}) {
  const busy = new Map();
  return async (name, body) => {
    if(!Object.hasOwn(messages,name) || !body || Object.keys(body).length!==1 || body.confirmed!==true)
      return {__status:400,payload:{error:'SETUP_CONSENT',detail:'Choose the named setup action in the workspace.'}};
    if(busy.has(name)) return {state:'pending',detail:'This setup action is already in progress.'};
    busy.set(name,true);
    try {
      const value = await actions[name]();
      busy.delete(name);
      return {state:'checked',detail:value};
    } catch(error) {
      busy.delete(name);
      return {__status:409,payload:{error:'SETUP_ACTION_FAILED',detail:isModelSetupProblem(error)?error.message:isWindowsTarMissing(error)?windowsTarDetail:messages[name]}};
    }
  };
}
