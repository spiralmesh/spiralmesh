import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ollamaSetupStatus } from '../src/ollama-setup-status.js';

const command = fileURLToPath(new URL('../bin/ollama-setup-status.mjs', import.meta.url));
const standard = {
  hostSetting: 'standard_loopback', modelsDirectorySetting: 'configured', noCloudSetting: 'requested',
};
const unavailable = 'Local Ollama setup diagnostic unavailable.\n';

function syntheticEnvironment(canary) {
  // Keep operating-system essentials for Windows. No account or provider values
  // are inherited from the test runner.
  const env = {};
  for (const name of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return {
    ...env, OLLAMA_API_KEY: canary, OLLAMA_ANOTHER_SECRET: canary,
    OLLAMA_HOST: 'https://user:' + canary + '@example.invalid',
    OLLAMA_MODELS: canary, OLLAMA_NO_CLOUD: canary,
  };
}

test('historical PowerShell diagnostic exposes the synthetic credential in its captured table',
  { skip: process.platform !== 'win32' }, () => {
    const canary = randomUUID();
    const env = syntheticEnvironment(canary);
    const executable = path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // Positive control uses only synthetic variables inside this separate child.
    const child = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-Command',
      'Get-ChildItem Env:OLLAMA* -ErrorAction SilentlyContinue | Select-Object Name,Value | Out-String -Width 256'],
    { env, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(child.status, 0);
    assert.ok(child.stdout.split(/\r?\n/).some(line => line.includes('OLLAMA_API_KEY') && line.includes(canary)),
      'positive control failed to detect the synthetic exposure');
  });

test('local setup reads three named settings and never enumerates the environment', () => {
  const values = { OLLAMA_HOST: 'http://127.0.0.1:11434', OLLAMA_MODELS: 'private', OLLAMA_NO_CLOUD: '1' };
  const env = new Proxy(values, {
    get(target, key) {
      assert.ok(Object.hasOwn(target, key), 'unexpected environment lookup');
      return target[key];
    },
    ownKeys() { assert.fail('environment enumerated'); },
  });
  assert.deepEqual(ollamaSetupStatus(env), standard);
  assert.deepEqual(ollamaSetupStatus({}), {
    hostSetting: 'unset', modelsDirectorySetting: 'default', noCloudSetting: 'unset',
  });
});

test('setup CLI tool output omits synthetic keys, settings, arguments and diagnostic errors', () => {
  const canary = randomUUID();
  const env = syntheticEnvironment(canary);
  const failure = { status: 1, stdout: '', stderr: unavailable };
  const run = (args, expected) => {
    const child = spawnSync(process.execPath, args, { env, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    const report = { status: child.status, stdout: child.stdout, stderr: child.stderr };
    // These are exactly the two streams forwarded by the shell tool; compare
    // both, including the serialized diagnostic record and failure path.
    assert.ok(!JSON.stringify(report).includes(canary), 'synthetic data reached diagnostic output');
    assert.deepEqual(report, expected);
  };
  run([command], { status: 0, stdout: JSON.stringify({
    hostSetting: 'other', modelsDirectorySetting: 'configured', noCloudSetting: 'other',
  }) + '\n', stderr: '' });
  run([command, canary], failure);
  const preload = 'const old=process.env; process.env=new Proxy(old,{get(target,key){' +
    'if(key==="OLLAMA_MODELS")throw new Error("Authorization: Bearer "+target.OLLAMA_API_KEY);' +
    'return target[key];}});';
  run(['--import', 'data:text/javascript,' + encodeURIComponent(preload), command], failure);
});
