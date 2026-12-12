import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export async function openLocal(dataDir, launcher = fileURLToPath(new URL('./spiralmesh.mjs', import.meta.url)), flags=[], localRuntime=false) {
  const dir = tmpdir();
  const env = process.platform === 'win32'
    ? { SystemRoot: process.env.SystemRoot, TEMP: dir, TMP: dir }
    : { TMPDIR: dir };
  if (localRuntime) {
    // OLLAMA_MODELS: the app verifies weight files in the service's model store, which may not be the default folder.
    for (const k of ['PATH','WINDIR','USERPROFILE','HOME','PROGRAMDATA','OLLAMA_MODELS','SPIRALMESH_OFFLINE_OLLAMA','SPIRALMESH_LOCAL_PORT','SPIRALMESH_BUILD_GPU_LAYERS','SPIRALMESH_REVIEW_GPU_LAYERS']) {
      if (process.env[k]) env[k]=process.env[k];
    }
  }
  const child = spawn(process.execPath, [launcher, ...flags, '--data-dir', dataDir, '--port', '0'], {
    env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise(resolve => child.once('close', resolve));
  let stderr = '';
  child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-1000); });
  async function close() {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
    lines.close();
  }
  try {
    const launchUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out starting the portable service')), 10_000);
      lines.on('line', line => {
        if (/^http:\/\/127\.0\.0\.1:\d{1,5}\/launch\?t=[a-f\d]{48}$/.test(line.trim())) {
          clearTimeout(timer);
          resolve(line.trim());
        }
      });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', code => {
        clearTimeout(timer);
        reject(new Error('Launcher exited before printing its local URL (code ' + code + '): ' + stderr));
      });
    });
    const url = new URL(launchUrl).origin;
    const launch = await fetch(launchUrl, { redirect: 'manual' });
    assert.equal(launch.status, 303, 'loopback launch session');
    const cookie = launch.headers.get('set-cookie').split(';')[0];
    async function request(route, body, expected = 200) {
      const target = new URL(route, url);
      assert.equal(target.origin, new URL(url).origin);
      const headers = { cookie };
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
        headers['idempotency-key'] = randomUUID();
      }
      const response = await fetch(target, { method: body === undefined ? 'GET' : 'POST',
        headers, body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error', signal: AbortSignal.timeout(localRuntime?120_000:15_000) });
      if (response.status !== expected) {
        throw new Error(route + ' returned HTTP ' + response.status + ': ' + (await response.text()).slice(0, 300));
      }
      return response;
    }
    return { close, pid: child.pid, request, json: async (...args) => (await request(...args)).json() };
  } catch (error) {
    await close();
    throw error;
  }
}

