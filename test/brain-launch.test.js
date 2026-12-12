// Security review F01 (THE_BRIDGE's hardening directive of 2026-12-08): in Beta 1 the launch link signs in once. It is
// printed on the console and handed to the browser as a program argument, so any program under the owner's Windows
// account can read it. A second sign-in from it would be a second owner that no screen shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';

async function boot(t, options = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-launch-'));
  const app = await createApp({ demo: true, log: () => {}, dataDir, openClaudeWindow: async () => {},
    prepareCodexWork: async () => ({ async start() { throw Error('no AI runs in this test'); } }), ...options });
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const { url, launchUrl, port } = await app.listen(0);
  const open = (link, headers = {}) => fetch(link, { redirect: 'manual', headers });
  return { app, base: url.replace(/\/$/, ''), launchUrl, port, open };
}
const cookieOf = response => response.headers.get('set-cookie')?.split(';')[0] ?? null;
const wrong = link => link.replace(/.$/, last => (last === '0' ? '1' : '0'));

test('Beta 1: the launch link signs in once; a second use without that session is refused and gets no session', async t => {
  const s = await boot(t, { beta1: true });
  const first = await s.open(s.launchUrl);
  const session = cookieOf(first);
  assert.deepEqual([first.status, first.headers.get('location'), Boolean(session)], [303, '/', true]);
  assert.equal((await fetch(s.base + '/api/brain', { headers: { cookie: session } })).status, 200);

  // Another program opens the same link: refused, with no session.
  const second = await s.open(s.launchUrl);
  assert.deepEqual([second.status, (await second.json()).error, cookieOf(second)], [403, 'LAUNCH_LINK_USED', null]);
  // A made-up session value does not pass a used link either.
  const forged = await s.open(s.launchUrl, { cookie: `sm_session_${s.port}=${'f'.repeat(48)}` });
  assert.deepEqual([forged.status, (await forged.json()).error, cookieOf(forged)], [403, 'LAUNCH_LINK_USED', null]);
  assert.equal(s.app.sessions.size, 1, 'one sign-in, one session');
  assert.equal((await fetch(s.base + '/api/brain')).status, 401, 'no session, no page data');

  // The owner's own browser, which holds the session, is sent to the page and gets no second session.
  const again = await s.open(s.launchUrl, { cookie: session });
  assert.deepEqual([again.status, again.headers.get('location'), cookieOf(again)], [303, '/', null]);
  assert.equal(s.app.sessions.size, 1);
  // A wrong link is still a wrong link.
  assert.equal((await (await s.open(wrong(s.launchUrl))).json()).error, 'BAD_LAUNCH_LINK');
});

test('Beta 1: a wrong link does not use the link up, so no one can lock the owner out by guessing', async t => {
  const s = await boot(t, { beta1: true });
  for (let i = 0; i < 3; i++) assert.equal((await (await s.open(wrong(s.launchUrl))).json()).error, 'BAD_LAUNCH_LINK');
  const first = await s.open(s.launchUrl);
  assert.deepEqual([first.status, Boolean(cookieOf(first))], [303, true]);
});

test('launch link control: outside Beta 1 the link works as before, so this change is scoped to Beta 1', async t => {
  const s = await boot(t);
  const one = await s.open(s.launchUrl);
  const two = await s.open(s.launchUrl);
  assert.deepEqual([one.status, two.status], [303, 303]);
  assert.notEqual(cookieOf(one), cookieOf(two));
  assert.ok(cookieOf(one) && cookieOf(two));
});
