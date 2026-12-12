// Legacy compatibility (the cloud route design, item 8): every receipt and checkpoint this tree already carries verifies
// unchanged under the cloud route's new rules, with and without its checkpoint. The new rules read only records that
// these receipts do not have: model admission, approved-input requests and the cloud card.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyReceipt } from '../src/jobs.js';

const root = fileURLToPath(new URL('..', import.meta.url));
function receipts() {
  const found = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/receipt.*\.json$/.test(entry.name)) found.push(file);
    }
  };
  walk(path.join(root, 'evidence'));
  walk(path.join(root, 'test', 'fixtures'));
  return found.map(file => {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    let checkpoint = null;
    try { checkpoint = JSON.parse(readFileSync(path.join(path.dirname(file), 'checkpoint.json'), 'utf8')); } catch { /* none kept beside it */ }
    const wrapped = value.format === undefined && value.receipt;
    return { name: path.relative(root, file).replaceAll('\\', '/'), receipt: wrapped ? value.receipt : value, checkpoint: wrapped ? value.checkpoint : checkpoint };
  });
}

test('every receipt fixture in this tree still verifies, with and without its checkpoint', async () => {
  const all = receipts();
  // The package ships a pruned evidence folder (tools/package_beta.py), so the walk must find what always ships: every
  // receipt fixture under test/fixtures and the bundled demo receipt that verify.mjs checks. The repository has more.
  const names = new Set(all.map(r => r.name));
  for (const name of ['evidence/demo/receipt.json', 'test/fixtures/legacy-builder-approved-receipt.json',
    'test/fixtures/legacy-claude-receipt.json', 'test/fixtures/legacy-codex-approved-receipt.json',
    'test/fixtures/legacy-codex-interrupt-receipt.json', 'test/fixtures/legacy-reviewer-approved-receipt.json'])
    assert.ok(names.has(name), 'present: ' + name + ' (found ' + all.length + ')');
  for (const { name, receipt, checkpoint } of all) {
    const plain = await verifyReceipt(receipt);
    assert.equal(plain.ok, true, name + ': ' + JSON.stringify(plain));
    if (checkpoint) {
      const anchored = await verifyReceipt(receipt, checkpoint);
      assert.deepEqual([anchored.ok, anchored.anchored], [true, true], name + ': ' + JSON.stringify(anchored));
    }
    assert.ok(!receipt.events.some(e => ['model.not_admitted', 'cost.usage_unreconciled', 'continuation.planned'].includes(e.type)), name);
    assert.ok(!(receipt.attempts ?? []).some(a => a.modelAdmission || a.cloudInputs || a.cloudRequest), name);
  }
});
