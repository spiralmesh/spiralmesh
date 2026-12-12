import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { REVIEW_MODEL, REVIEW_OUTPUT_LIMIT } from '../src/adapters/local-review.js';

// The browser UI creates the reviewer connection with its own constants. A reviewer change once left the UI pointing
// at the previous model with a 2048-token allowance that would cut the new reasoning reviewer short. These must match.
test('the UI reviewer connection uses the server reviewer model, its full output allowance and a timeout inside the job limit', async () => {
  const ui = await readFile(new URL('../ui/developer-ui.js', import.meta.url), 'utf8');
  const constant = (name) => /^\s*const\s+\w+\s*=\s*(?:'([^']*)'|(\d+));/m.exec(ui.slice(ui.indexOf('const ' + name + '=')))?.slice(1).find((v) => v !== undefined);
  assert.equal(constant('reviewerModel'), REVIEW_MODEL);
  assert.equal(Number(constant('reviewerOutputTokens')), REVIEW_OUTPUT_LIMIT);
  const timeout = Number(constant('reviewerTimeoutMs'));
  assert.ok(timeout >= 600000 && timeout <= 1800000, 'reviewer timeout between 10 and 30 minutes');
  assert.doesNotMatch(ui, /timeoutMs:240000/);
  assert.doesNotMatch(ui, /Granite|IBM/);
});
