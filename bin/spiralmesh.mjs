#!/usr/bin/env node
import { mkdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createApp, PRODUCT } from '../src/server.js';
import { MemoryVault } from '../src/vault.js';
import { qualificationSettings } from '../src/reviewer-qualification.js';

const { values } = parseArgs({ options: {
  port: { type: 'string', default: '0' },
  'data-dir': { type: 'string', default: '.spiralmesh-review-data' },
  demo: { type: 'boolean' },
  workspace: { type: 'boolean' },
  'open-browser': { type: 'boolean' },
  'attended-catalog': { type: 'boolean' },
  // Beta 1: open on the project screen with the Shared Brain (src/brain.js). Only with --workspace.
  beta1: { type: 'boolean' },
  // Beta 1.1 (design 1, R3), a developer option that spiralmesh.cmd never passes: the Claude Code window that Open Claude
  // Code opens asks Claude Code for the SPIRALMESH channel, so that SPIRALMESH can ring that window.
  'claude-ring': { type: 'boolean' },
}});
const port = Number(values.port);
if (!Number.isInteger(port) || (port !== 0 && (port < 1024 || port > 65535))) {
  throw new Error('--port must be 0 or between 1024 and 65535');
}
if (!process.allowedNodeEnvironmentFlags.has('--allow-net')) {
  throw new Error('Start SPIRALMESH with the included runtime or install Node.js 26 LTS.');
}
const attended = Boolean(values['attended-catalog']);
const workspace = Boolean(values.workspace);
if (workspace && attended) throw Error('Choose one launch profile.');
const dataDir = resolve(attended ? '.spiralmesh-attended-catalog' : values['data-dir'] === '.spiralmesh-review-data' && workspace ? '.spiralmesh-workspace' : values['data-dir']);
let witnessKey;
if (attended) {
  witnessKey = process.env.SPIRALMESH_ANTHROPIC_KEY;
  if (!witnessKey) throw Error('The attended catalog profile requires a provider key supplied privately for the approved run.');
  delete process.env.SPIRALMESH_ANTHROPIC_KEY;
  // Atomic reservation prevents two invocations from opening paid runs in this installation.
  // Reopen completed receipts with the offline launcher using --data-dir .spiralmesh-attended-catalog.
  await mkdir(dataDir, {mode:0o700});
}
const offlineOnly = !attended && (!workspace || Boolean(values.demo));
// The bounded reviewer qualification runner (src/reviewer-qualification.js): only with both of its settings, only in the
// project workspace. One setting without the other stops the launch.
const reviewerQualification = qualificationSettings(process.env);
if (reviewerQualification && (!workspace || attended || offlineOnly))
  throw Error('The reviewer qualification runs only in the project workspace: start spiralmesh.cmd with no arguments.');
// The file store serializes writes inside one process. A kernel-backed SQLite
// writer lease also excludes a second launcher pointed at the same store.
await mkdir(dataDir,{recursive:true,mode:0o700});
const lease = new DatabaseSync(resolve(await realpath(dataDir),'.single-writer.sqlite'));
try { lease.exec('BEGIN IMMEDIATE'); }
catch (error) { lease.close(); throw Error('This workspace is already open or its writer lock is unavailable.',{cause:error}); }
if (values.beta1 && !workspace) throw Error('Beta 1 opens only in the project workspace: add --workspace.');
const app = await createApp({ dataDir, demo: !attended, projectWorkspace: workspace, offlineOnly, witnessKey, vault: new MemoryVault(),
  beta1: Boolean(values.beta1), claudeRing: Boolean(values['claude-ring']),
  ...(reviewerQualification ? { reviewerQualification } : {}) });
const { launchUrl } = await app.listen(port);
if (reviewerQualification) console.log('Reviewer qualification runner on for the packet whose PAIR-FREEZE.json SHA-256 starts ' +
  reviewerQualification.freezeSha256.slice(0, 16) + '. It sends one case only when you ask for it.');
console.log(PRODUCT.name + ' ' + PRODUCT.version + ' | Local workspace');
console.log('Open this private link in your browser on this computer:\n' + launchUrl);
if (values.beta1) console.log('This link signs in once. To sign in again, close this window and start SPIRALMESH again from its shortcut.');
console.log('Jobs are saved in ' + dataDir + '. Use this folder again to resume.');
console.log(attended ? 'Attended catalog. One approved job, up to four provider calls and $0.10 total.' :
  offlineOnly ? 'Controlled mode. Project checks run locally. Model spending is $0.' :
    'Project workspace. Choose a stand-in or connect your own providers in the browser. A new job requires consent.');
if (values['open-browser']) {
  const windows = process.platform === 'win32';
  const browser = spawn(windows ? 'rundll32.exe' : 'xdg-open', windows ? ['url.dll,FileProtocolHandler', launchUrl] : [launchUrl],
    {detached:true,stdio:'ignore',windowsHide:true});
  browser.on('error', () => console.log('Open the local link printed above in your browser.'));
  browser.unref();
}
console.log('Press Ctrl+C to stop the service.');
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await app.close();
  lease.close();
}
// Ctrl+C, a stop request, the console window being closed (SIGHUP, with about 10 seconds to finish) and Ctrl+Break: each
// closes the app, which writes the stopped marker to both connector files.
for (const signal of SHUTDOWN_SIGNALS) process.on(signal, shutdown);
