import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { canonical, sha256Hex } from '../src/canon.js';
import { compareWorkbenchReference } from '../bin/workbench-reference.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const revision = '5244084550ea35d4851fb7b26ea7ace835533417';
const out = new URL('../evidence/integration/', import.meta.url);
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));

async function localFixture(directory, repo, receipt) {
  const archive = path.join(directory, 'workbench.zip');
  const code = path.join(directory, 'source');
  const python = process.env.PYTHON || 'python';
  await exec('git', ['-C', repo, 'archive', '-o', archive, revision, 'runtime', 'CALLS.md']);
  await mkdir(code);
  const unpack = 'import pathlib,sys,zipfile; target=pathlib.Path(sys.argv[2]).resolve(); z=zipfile.ZipFile(sys.argv[1]); assert all((target/p).resolve().is_relative_to(target) for p in z.namelist()); z.extractall(target)';
  await exec(python, ['-I', '-B', '-c', unpack, archive, code]);
  // -E ignores inherited Python configuration. The fixture's checked-in sibling modules are required.
  const processHandle = spawn(python, ['-E', '-s', '-B', 'server.py', '--continue-fixture', '--port', '0',
    '--data-dir', path.join(directory, 'fixture-data')], {
    cwd: path.join(code, 'runtime'), shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: processHandle.stdout });
  const closed = new Promise(resolve => processHandle.once('close', resolve));
  let stderr = '';
  processHandle.stderr.on('data', b => { stderr = (stderr + b).slice(-2000); });
  try {
    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Workbench fixture startup timed out')), 15_000);
      lines.on('line', line => {
        const m = line.match(/(http:\/\/127\.0\.0\.1:\d+)\//);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      processHandle.once('error', e => { clearTimeout(timer); reject(e); });
      processHandle.once('close', () => { clearTimeout(timer); reject(Error('Workbench fixture failed to start: ' + stderr)); });
    });
    let bearer;
    async function call(route, body) {
      const url = new URL(route, origin);
      assert.equal(url.origin, origin);
      const headers = {};
      if (bearer) headers.authorization = 'Bearer ' + bearer;
      if (body !== undefined) { headers['content-type'] = 'application/json'; headers['idempotency-key'] = randomUUID(); }
      const r = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers,
        body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000) });
      const result = await r.json();
      assert.ok(r.ok, route + ' failed: ' + (result.error?.code ?? result.error ?? r.status));
      return result;
    }
    const discovery = await call('/v0/discovery');
    assert.equal(discovery.continue_project.fixture, true);
    const login = await call('/v0/fixture/login', { principal: 'garden-editor', password: 'garden-demo' });
    bearer = login.token;
    assert.ok(bearer);
    const accepted = receipt.candidates.find(c => c.hash === receipt.acceptance.candidateHash);
    const w = '/v0/projects/garden/workbench/jobs';
    const job = await call(w, { title: 'Reading-kit catalog evidence fixture', sources: [{
      name: 'catalog-settings.json', base64: Buffer.from(accepted.content).toString('base64'), sha256: accepted.hash,
    }] });
    const j = w + '/' + job.job_id;
    const before = await call(j);
    const preview = await call(j + '/export-preview', { include_notes: false });
    const packet = await call(j + '/export', { include_notes: false, packet_sha256: preview.packet_sha256 });
    const after = await call(j);
    assert.equal(before.job_id, after.job_id);
    assert.equal(before.revision, after.revision);
    assert.deepEqual(before, after, 'export preserved original Workbench job state');
    assert.equal(packet.packet_sha256, preview.packet_sha256);
    assert.equal(packet.packet.report, null);
    assert.ok(packet.packet.sources.every(s => !Object.hasOwn(s, 'base64')));
    return { packet, facts: { revision, fixtureJobId: job.job_id, fixture: discovery.continue_project.fixture,
      reader: discovery.continue_project.reader, originalJobRevision: before.revision, finalJobRevision: after.revision,
      originalJobStatus: before.status, finalJobStatus: after.status, sameJobViewAfterExport: true,
      exportedNotes: false, saved: Boolean(after.saved), packetSha256: preview.packet_sha256,
      catalogSha256: accepted.hash, modelCalls: 0, network: 'ephemeral loopback fixture only' } };
  } finally {
    if (processHandle.exitCode === null && processHandle.signalCode === null) processHandle.kill('SIGTERM');
    await closed;
    lines.close();
  }
}

test('an accepted catalog matches an original references-only Workbench export', { timeout: 60_000 }, async () => {
  const base = await realpath(tmpdir());
  const temp = await mkdtemp(path.join(base, 'sm-ref-workbench-'));
  try {
    const result = path.join(temp, 'catalog');
    await exec(process.execPath, [path.join(root, 'bin', 'verify-journey.mjs'), '--reference-labels', '--out', result], { timeout: 30_000 });
    const receipt = await readJson(path.join(result, 'receipt.json'));
    const checkpoint = await readJson(path.join(result, 'checkpoint.json'));
    let packet;
    if (process.env.WORKBENCH_FIXTURE_ROOT) {
      const measured = await localFixture(temp, process.env.WORKBENCH_FIXTURE_ROOT, receipt);
      packet = measured.packet;
      if (process.env.WORKBENCH_CAPTURE_PACKET === '1') {
        await mkdir(out, { recursive: true });
        for (const [name, data] of [['fixture-packet.json', packet], ['fixture-measurement.json', measured.facts]]) {
          await writeFile(new URL(name, out), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
        }
      }
    } else {
      packet = await readJson(new URL('fixture-packet.json', out));
    }
    const proof = await compareWorkbenchReference(receipt, checkpoint, packet);
    assert.ok(proof.verified);
    assert.equal(proof.source.sha256, receipt.acceptance.candidateHash);
    const changed = structuredClone(packet);
    changed.packet.sources[0].bytes++;
    await assert.rejects(compareWorkbenchReference(receipt, checkpoint, changed), /digest mismatch/);
    changed.packet_sha256 = await sha256Hex(canonical(changed.packet));
    await assert.rejects(compareWorkbenchReference(receipt, checkpoint, changed), /matching/);
    const full = structuredClone(packet);
    full.packet.include_notes = true;
    await assert.rejects(compareWorkbenchReference(receipt, checkpoint, full), /references-only/);
    await assert.rejects(compareWorkbenchReference(receipt, { ...checkpoint, head: '0'.repeat(64) }, packet), /verification/);
  } finally {
    const dir = await realpath(temp);
    assert.equal(path.dirname(dir), base);
    assert.match(path.basename(dir), /^sm-ref-workbench-/);
    await rm(dir, { recursive: true });
  }
});
