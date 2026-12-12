// Shared stand-ins for the job engine tests. Stand-in person session, stand-in AIs, a fixed clock.
// No real model, key or account is used anywhere in these tests.
import { JobEngine } from '../src/jobs.js';
import { MemoryStore } from '../src/store.js';
import { MemoryVault } from '../src/vault.js';
import { createFakeWorker } from '../src/adapters/fake.js';

export const PERSON = 'stand-in-person-session';
export const NOT_PERSON = 'stand-in-agent-session';
export const FAKE_KEY = 'fake-key-for-tests-0123456789';
export const CRITERIA = ['Shows "No projects match" when a search finds nothing', 'Offers "Show all projects" to clear the search'];
export const CHECKS = [{ id: 'empty-state', kind: 'contains', arg: 'No projects match' }, { id: 'reset', kind: 'contains', arg: 'Show all projects' }];
export const T0 = Date.parse('2026-11-29T01:00:00Z');

export function setup(opts = {}) {
  let t = T0;
  const clock = () => t;
  const advance = (ms) => { t += ms; };
  const fake = createFakeWorker();
  const vault = opts.vault ?? new MemoryVault();
  const store = opts.store ?? new MemoryStore();
  let n = 0;
  const engine = new JobEngine({
    personVerifier: async (ctx) => (ctx === PERSON ? { ok: true, personId: 'owner' } : { ok: false }),
    workers: { fake, ...(opts.workers ?? {}) },
    vault, store, clock,
    newId: (p) => `${p}-${String(++n).padStart(3, '0')}`,
    defaults: opts.defaults,
    prices: opts.prices, syntheticTransport: opts.syntheticTransport, reportedModels: opts.reportedModels,
  });
  return { engine, fake, vault, store, clock, advance };
}

// The revision the person is looking at, as every job action must send it.
export function rev(engine, jobId) {
  return { expectedRevision: engine.view(jobId).revision };
}

// Trusted prices for the fake cloud model used in adapter tests and the demo (server configuration, not input),
// bound to the fake server's exact address the way real entries are bound to the provider's billing endpoint.
export function fixturePrice(kind, model, baseUrl, inputPerMTok = 0, outputPerMTok = 0) {
  return { [kind + ':' + model]: { inputPerMTok, outputPerMTok, baseUrls: [baseUrl], source: 'test-only stand-in tariff' } };
}

export async function fakes(engine, scripts = {}) {
  const add = (label, persona, script) => engine.addConnection(PERSON, { kind: 'fake', label, persona, fakeScript: script ?? {}, prices: { inputPerMTok: 1, outputPerMTok: 5 } });
  return {
    b: await add('Stand-in builder', 'stand-in-builder', scripts.b),
    c: await add('Stand-in checker', 'stand-in-checker', scripts.c),
    x: await add('Stand-in backup', 'stand-in-backup', scripts.x),
  };
}

// Waits until the only work still running is stand-in calls deliberately held by a test.
export async function quiet(engine) {
  const held = () => engine.workers.fake?.heldCount?.() ?? 0;
  const deadline = performance.now() + 20_000;
  while (performance.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5));
    if (engine.inflightCount() <= held()) {
      await new Promise((r) => setImmediate(r));
      if (engine.inflightCount() <= held()) return;
    }
  }
  throw new Error('the engine never went quiet');
}

export async function start(engine, b, c, extra = {}) {
  const defaults = ['club-catalog','static-project-repair'].includes(extra.projectId) ? {} : { goal: 'Write the help text for the project search', criteria: CRITERIA, checks: CHECKS };
  const { job, card } = await engine.createJob(PERSON, { ...defaults, builder: b.id, checker: c.id, autoContinue: false, ...extra });
  await engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(engine);
  return engine.view(job.id);
}

export async function refusedWith(promise, code) {
  try {
    await promise;
  } catch (e) {
    if (e.code === code) return true;
    throw new Error(`expected ${code}, got ${e.code ?? e.message}`);
  }
  throw new Error(`expected ${code}, but it was allowed`);
}

export function openDecision(view, kind) {
  return view.decisions.find((d) => d.status === 'open' && (!kind || d.kind === kind));
}
