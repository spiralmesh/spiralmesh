// SPIRALMESH's own generation requests on this computer's local model service (product owner decision, 2026-12-01).
//
// The service runs one model at a time. A request sent while another is still running waits inside the service and
// spends its own time limit there, invisibly (measured 2026-12-01: after Stop, the next job's builder call ran out
// its 120 seconds behind the stopped review). So SPIRALMESH records every generation request it sends:
//   running   from just before it is sent until its reply arrives;
//   abandoned when SPIRALMESH gives up before a reply (Stop cancels it, or its time limit closes the connection).
// Closing a connection does not prove that the runtime stopped. An abandoned request therefore counts as busy until
// the service's own report confirms the release: the model is no longer loaded, or the model's expiry time has
// settled (two reads agree) on a value different from the one read just before the request was sent. The runtime
// resets that expiry only when the model's last running request ends (measured on the installed runtime 0.40.10: it
// stays fixed while a request runs, and a cancelled generation reset it within 0.2 s while the runner's CPU use fell
// to zero). A loaded model is never taken as proof that it is idle.
//
// The acceptance reviewer's review of the pinned scheduler: the scheduler records a request as finished when its HTTP
// context ends, so a reset expiry can follow the connection closing rather than the runner stopping. A release by the
// expiry path therefore also needs the service's runner processes to be idle, measured directly (readActivity: CPU
// milliseconds per wall second over about a second; measured during generation about 11,700, idle 0 to 22). If that
// cannot be read, the release is not confirmed. A model that is no longer loaded has no runner, so it needs no reading.
export function createLocalGuard(readModels, { pauseMs = 400, now = Date.now, readActivity = null, idleCpuMsPerSecond = 250 } = {}) {
  const running = new Map(), abandoned = new Map();
  let next = 0;
  const expiryOf = (models, model) => {
    const m = (Array.isArray(models) ? models : []).find((x) => x && (x.name === model || x.model === model));
    return m ? String(m.expires_at ?? '') : null;
  };
  const earliest = (map, key) => Math.min(...[...map.values()].map((r) => r[key]));
  return {
    // The model's expiry just before a request is sent: null when it is not loaded, undefined when unreadable. The read
    // is bounded by the time the caller has left.
    async expiryBefore(model, timeoutMs) {
      try { return expiryOf(await readModels(timeoutMs), model); } catch { return undefined; }
    },
    begin(model, expiryBefore, attemptId = null) {
      const id = ++next;
      running.set(id, { id, model, expiryBefore, attemptId, sentAt: now() });
      return id;
    },
    // A reply arrived (including a refusal): the runtime finished this request.
    end(id) { running.delete(id); },
    // No reply: the runtime may still be working on it until its release is confirmed.
    abandon(id, reason) {
      const r = running.get(id);
      running.delete(id);
      if (r) abandoned.set(id, { ...r, reason, abandonedAt: now() });
    },
    // { busy, kind: 'running' | 'releasing', since, released: [confirmed releases since the last call] }
    async state() {
      if (running.size) return { busy: true, kind: 'running', since: earliest(running, 'sentAt'), released: [] };
      if (!abandoned.size) return { busy: false, released: [] };
      let first, second;
      try {
        first = await readModels();
        await new Promise((resolve) => setTimeout(resolve, pauseMs));
        second = await readModels();
      } catch {
        return { busy: true, kind: 'releasing', since: earliest(abandoned, 'abandonedAt'), released: [], detail: 'the local model service did not answer' };
      }
      const released = [], byExpiry = [];
      const confirm = (id, a, evidence) => {
        abandoned.delete(id);
        released.push({ attemptId: a.attemptId, model: a.model, reason: a.reason, abandonedAt: new Date(a.abandonedAt).toISOString(),
          confirmedAt: new Date(now()).toISOString(), evidence });
      };
      for (const [id, a] of abandoned) {
        const e1 = expiryOf(first, a.model), e2 = expiryOf(second, a.model);
        if (e2 === null) confirm(id, a, 'model no longer loaded');
        else if (e1 === e2 && a.expiryBefore !== undefined && e2 !== a.expiryBefore) byExpiry.push([id, a]);
      }
      let detail;
      if (byExpiry.length) {
        let cpu = null;
        try { cpu = readActivity ? await readActivity() : null; } catch { cpu = null; }
        if (Number.isFinite(cpu) && cpu < idleCpuMsPerSecond) {
          for (const [id, a] of byExpiry) confirm(id, a, `model expiry reset after the request ended, and the runtime was idle (${Math.round(cpu)} CPU-ms per second)`);
        } else detail = Number.isFinite(cpu) ? `the local runtime is still computing (${Math.round(cpu)} CPU-ms per second)` : 'the local runtime activity could not be read';
      }
      return abandoned.size ? { busy: true, kind: 'releasing', since: earliest(abandoned, 'abandonedAt'), released, ...(detail ? { detail } : {}) } : { busy: false, released };
    },
  };
}

// One local turn's generation requests. Codex's verification: the expiry read used to happen inside
// the request wrapper, after the generation was counted and after the caller had computed its remaining time, so a
// slow read could send late with a stale allowance. Now:
//   prepare(model, remainingMs) runs before a generation is counted (the turn's startGeneration calls it first). It
//     refuses when the job was stopped or no time remains, and reads the expiry baseline bounded by that time;
//   request(...) sends with the caller's freshly computed allowance, with no wait between its last Stop check and the
//     transport.
// A refusal or an unreadable reply came back from the service, so only a request that ended without any reply (kind
// 'uncertain': cancelled, timed out or cut off) is abandoned.
const refused = (message, kind, detailCode) => Object.assign(new Error(message), { kind, detailCode });
export function guardSession(request, guard, signal, attemptId = null) {
  let pending = null;
  const stopped = () => refused('SPIRALMESH cancelled this local request before sending it.', 'uncertain', 'local_cancelled');
  return {
    async prepare(model, remainingMs) {
      if (signal?.aborted) throw stopped();
      if (!(remainingMs > 0)) throw refused('No time remains for another local call.', 'local_limit', 'local_deadline');
      pending = { model, expiryBefore: guard ? await guard.expiryBefore(model, remainingMs) : undefined };
      if (signal?.aborted) throw stopped();
    },
    request: (endpoint, body, timeoutMs, id) => sendGuarded(request, guard, signal, attemptId, endpoint, body, timeoutMs, id,
      () => { const p = pending; pending = null; return p && p.model === body?.model ? p.expiryBefore : undefined; }, stopped),
  };
}
// The turn as the adapters see it: its startGeneration first runs prepare (bounded by the job's remaining authority),
// then re-checks that authority, and only then records the generation. A Stop or deadline that wins during the read
// therefore counts no generation and sends nothing.
export function guardTurn(turn, session, model) {
  if (!turn.startGeneration) return turn;
  return { ...turn, startGeneration: async (info) => {
    await session.prepare(model, turn.assertCurrent());
    if (!(turn.assertCurrent() > 0)) throw refused('No time remains for another local call.', 'local_limit', 'local_deadline');
    return turn.startGeneration(info);
  } };
}
async function sendGuarded(request, guard, signal, attemptId, endpoint, body, timeoutMs, id, baseline, stopped) {
    if (endpoint !== '/api/chat' || !guard) return request(endpoint, body, timeoutMs, id, signal);
    if (signal?.aborted) throw stopped();
    const token = guard.begin(body?.model, baseline(), attemptId);
    let replied = false;
    try {
      const reply = await request(endpoint, body, timeoutMs, id, signal);
      replied = true;
      return reply;
    } catch (error) {
      if (error?.kind !== 'uncertain') replied = true;
      throw error;
    } finally {
      if (replied) guard.end(token);
      else guard.abandon(token, signal?.aborted ? 'cancelled' : 'no reply');
    }
}
