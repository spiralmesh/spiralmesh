import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { catalogDefinitionDigest, catalogFiles, materializeCatalog, runCatalogChecks } from '../src/catalog-project.js';

const baseline = await readFile(new URL('../examples/club-catalog/catalog-settings.json', import.meta.url), 'utf8');
const ready = JSON.stringify({ emptyMessage: 'No kits found', resetLabel: 'Show all kits' }, null, 2) + '\n';
const hash = text => createHash('sha256').update(text).digest('hex');

test('actual catalog search succeeds at baseline, while the two requested changes fail', async () => {
  const result = await runCatalogChecks(baseline);
  assert.equal(result.status, 'failed', result.reason);
  assert.equal(result.exitCode, 1);
  assert.equal(result.candidateHash, hash(baseline));
  assert.deepEqual(result.results.map(row => [row.id, row.status]), [
    ['catalog-search', 'passed'], ['catalog-empty', 'failed'], ['catalog-reset', 'failed'],
  ]);
  assert.equal(result.results[1].actual.message, 'Nothing here');
  assert.equal(result.results[2].actual.label, 'Reset');
});

test('the approved settings pass the same fixed command and materialized files match the receipt', async () => {
  const result = await runCatalogChecks(ready);
  assert.equal(result.status, 'passed', result.reason);
  assert.equal(result.definitionDigest, await catalogDefinitionDigest());
  assert.equal(result.exitCode, 0);
  assert.equal(result.fileHashes['catalog-settings.json'], hash(ready));
  assert.equal(JSON.parse(result.stdout).candidateHash, result.candidateHash);
  assert.equal(result.invocation.shell, false);
  assert.equal(result.invocation.arguments.at(-1), 'check-project.mjs');
  assert.deepEqual(result.permissions.childReadback, {
    net: false, child: false, worker: false, addons: false, wasi: false, 'fs.write': false,
  });
  assert.ok(result.environment.inheritedVariables.every(name => name === 'SystemRoot'));
  assert.equal(result.stderr, '');

  const temporaryRoot = await realpath(tmpdir());
  const target = await mkdtemp(path.join(temporaryRoot, 'sm-club-export-test-'));
  try {
    const exported = await materializeCatalog(ready, target);
    const files = await catalogFiles(ready);
    assert.equal(exported.candidateHash, result.candidateHash);
    assert.deepEqual(Object.keys(files).sort(), (await readdir(target)).sort());
    for (const [name, text] of Object.entries(files)) {
      assert.equal(await readFile(path.join(target, name), 'utf8'), text);
      assert.equal(hash(text), result.fileHashes[name]);
    }
    await assert.rejects(materializeCatalog(baseline, target), /empty directory/);
    assert.equal(await readFile(path.join(target, 'catalog-settings.json'), 'utf8'), ready);
  } finally {
    const actual = await realpath(target);
    assert.equal(path.dirname(actual), temporaryRoot);
    assert.match(path.basename(actual), /^sm-club-export-test-/);
    await rm(actual, { recursive: true });
  }
});

test('a subsequent edit gets its own directory, exact content hash, and fresh results', async () => {
  const edit = ready.replace('Show all kits', 'Show kits');
  const [original, revised] = await Promise.all([runCatalogChecks(ready), runCatalogChecks(edit)]);
  assert.equal(original.status, 'passed', original.reason);
  assert.equal(revised.status, 'failed', revised.reason);
  assert.equal(revised.definitionDigest, original.definitionDigest);
  assert.notEqual(revised.invocation.cwd, original.invocation.cwd);
  assert.notEqual(revised.candidateHash, original.candidateHash);
  assert.equal(revised.fileHashes['catalog-settings.json'], hash(edit));
  assert.deepEqual(revised.results.filter(row => row.status === 'failed').map(row => row.id), ['catalog-reset']);
});

test('unsupported project content is blocked before any process runs', async () => {
  for (const input of ['not JSON', '{"emptyMessage":"a","resetLabel":"b","unexpected":true}', 'x'.repeat(4097)]) {
    const report = await runCatalogChecks(input);
    assert.equal(report.status, 'blocked');
    assert.equal(report.invocation, null);
    assert.equal(report.candidateHash, hash(input));
    assert.equal(report.results.filter(row => row.status === 'blocked').length, 3);
  }
});
