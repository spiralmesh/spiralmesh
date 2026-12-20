// The Beta 1 work runner (Slice 2: Work). It hands each ready task of an approved plan to its AI, inside this
// workspace process, and nothing else:
// - Codex on the codex-exec route (codexRoute codex-exec, only when the runner is given a Codex launcher; Beta 1 gives it
//   none, so there only a test's stand-in launcher runs this route): SPIRALMESH starts Codex's own app on the owner's
//   ChatGPT plan for that one task (src/shared-project-codex.js, mode brain-work), covered by the owner's plan approval.
//   One run, one task, one dispatch token. A launch that cannot begin (no Codex app, or not signed in) starts nothing and
//   shows the owner one line.
// - Codex on route (ii) (codexRoute codex-app, the default when the runner is given no Codex launcher): SPIRALMESH starts
//   no Codex process and cannot ring Codex. The task waits until the person types one line in a chat in the person's
//   own Codex app, whose SPIRALMESH tools open and save the task. Such a chat is no Claude window and never counts as one.
// - Claude: Claude works only in a Claude Code window the owner opened himself (bin/spiralmesh-claude-work.mjs). That
//   window's SPIRALMESH tools ask this runner for a bell, and the runner rings exactly one window per task, an idle one
//   first. With no window open, the owner sees one line and one button (Open Claude). SPIRALMESH never runs Claude
//   unattended. When the owner stops the work or the goal changes, the window holding the task is told.
//   Beta 1.1 (design 1, R2 to R4): only a window that asks to be rung is rung or told. By default a window does not
//   ask: its calls show only that it is open, and its task stays reserved until the owner types the line in it.
// - A project that continues the owner's current project is checked against that project before every hand-off: if
//   it changed, or the project connection cannot be read, nothing starts and the owner sees one line.
// The project's own state lives in the Shared Brain (src/brain-work.js). This runner keeps only process handles, the
// seats' local tickets and which window is listening, so a restart starts no new AI work.
import { createHash, randomBytes } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { privateDirectory } from './terminal-bridge.js';
import { CODEX_APP_ROUTE, STALL, TASK_CODE, WINDOW_SIGN_INS, WORK_ROUTES, routeAllowed, taskCodeOf } from './brain-work.js';
import { localParticipation } from './participant-local.js';
import { REPORT_AUDIENCE, REPORT_AUDIENCE_HEADER } from './connector-protocol.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const fail = (code, status = 409) => Object.assign(new Error(code), { code, status });
const HEX64 = /^[a-f0-9]{64}$/;
const HEX32 = /^[a-f0-9]{32}$/;
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const CLIENTS = ['claude', 'codex'];
export const WAIT_MS = 25_000;
// A Claude window that has not called for this long is treated as closed, and its task may ring another.
export const WINDOW_GONE_MS = 120_000;
// S11 (the final review of the store, finding 2): a holder this run has not heard from yet, because the workspace was
// started again while a window held a task. A window that is still open asks again within seconds: its bridge reads the
// new ticket and tries again every five seconds (bin/terminal-mcp.mjs listen). So such a holder counts as present for
// this long after the start, and not for the two minutes a window gets between two of its calls. Before, the line typed in
// a new window was answered "no task" for two minutes after every restart, while the screen asked for exactly that line.
export const RESTART_GRACE_MS = 30_000;

// S10 (the review of S2, finding 1): Home's rows come from the store, which does not know whether the window that opened a
// task is still there. The runner does (live().claudeUnheld below). A project whose Claude Code task lost its window is
// listed as needing the person, with that task's number, as a task no window has opened is. A row that is on hold or that
// already needs the person for another reason stays as it is.
// S22: the row carries the task's code too, as the row of a task no window has opened does. A line with no code opens
// no new task, so the line Home shows for this row must end with the code.
export function homeWithUnheld(view, unheld) {
  if (!view || view.__status || !Array.isArray(view.projects) || !Array.isArray(unheld) || !unheld.length) return view;
  return { ...view, projects: view.projects.map(row => {
    const gone = unheld.find(item => item.project === row.id);
    return gone && !row.held && !row.needsYou ? { ...row, needsYou: true, claudeLine: gone.position, claudeCode: gone.code } : row;
  }) };
}

export function brainRunner(brain, { dataDir, checkOnline = async()=>true, mayExecute = ()=>true, prepareCodex, openClaude, checkSource = async () => ({ ok: true }),
  now = () => Date.now(), waitMs = WAIT_MS, stall = STALL, codexRoute = prepareCodex ? WORK_ROUTES.codex : CODEX_APP_ROUTE,
  claudeRing = false, localFixtures = null }) {
  // A route that is not one of Codex's two is refused here, so that a slip never falls back to starting Codex.
  if (!routeAllowed('codex', codexRoute)) throw fail('WORK_ROUTE_INVALID', 500);
  // Review S7: the codex-exec route starts Codex through the launcher, so with no launcher it is refused here too, before
  // any task is handed out, rather than failing each Codex task at its preflight.
  if (codexRoute === WORK_ROUTES.codex && !prepareCodex) throw fail('WORK_ROUTE_INVALID', 500);
  const work = brain.work;
  const tickets = new Map();
  const active = new Map();
  const localDispatches = new Map();
  const preparing = new Set();
  const waiters = new Map();
  const seen = new Map();
  const notices = new Map();
  // Beta 1.1 (design 1, R3 and R4): the windows that ask to be rung, as each one's latest wait said (the header
  // x-spiralmesh-work-ring, which only the bridge's ring mode sends), and only in a workspace that runs with the developer
  // option. Without the option this set stays empty, whatever a window sends (S10: a ring window left open from a run that
  // had the option is a plain window here). No other window is rung, marked rung or sent a notice.
  const ringable = new Set();
  // Beta 1.1 (design 1, R6): what each Claude Code window said its Claude Code is signed in with (the header
  // x-spiralmesh-work-sign-in, one word of the closed list), as that window's first call that named one said. A window
  // is one sign-in from start to end, so a later, different word never replaces the first. It goes to the store with each
  // open, as a report: nothing here checks it.
  const signIns = new Map();
  const startedAt = now();
  let enabled = false, closed = false, timer = null, running = false, again = false, stallTimer = null;

  const alive = session => waiters.has(session) ||
    (seen.has(session) ? now() - seen.get(session) < WINDOW_GONE_MS : now() - startedAt < RESTART_GRACE_MS);
  // F-W5 (CASE's witness run of 2026-12-10, THE_BRIDGE's run of 2026-12-11): the window the owner opens with Open Claude
  // Code connects only after he answers Claude Code's warning, so SPIRALMESH cannot see it until then, and the window
  // time ran out while it waited. The runner remembers the owner's last press and the first window to connect after
  // it. Until a window connects, for at most the result time after the press, the window time does not run; a window
  // that connects later gets the window time from when it connected. The result time still ends a hand-off.
  let pressedAt = null, joinedAt = null;
  // F-W5 (Codex's read of cee9ade, RMSG-e1787f5b): each Claude window's first call in this run. Only a window the app
  // first saw at or after the press ends the wait; an older window's poll does not. First contact is all the app can
  // see: it does not prove which window the press launched (Codex, RMSG-ce4f98df). Kept for the whole run, one entry
  // per window, so a window that went quiet and calls again with the same session is still old.
  const firstSeen = new Map();
  const pending = () => pressedAt !== null && (joinedAt === null || joinedAt < pressedAt) && now() - pressedAt < stall.resultMs;
  const code = (error, fallback) => (CODE.test(error?.code ?? '') ? error.code : fallback);
  const quietly = fn => { try { return fn(); } catch { return undefined; } };

  function schedule() {
    if (!enabled || closed) return;
    if (running) { again = true; return; }
    if (!timer) { timer = setTimeout(tick, 0); timer.unref?.(); }
  }

  // A project that continues the owner's current project is read again before each hand-off.
  async function sourceStillCurrent(task) {
    let verdict;
    try { verdict = await checkSource(task.project); } catch { verdict = { ok: false, code: 'CURRENT_PROJECT_UNAVAILABLE' }; }
    if (verdict?.ok) return true;
    quietly(() => work.block(task, CODE.test(verdict?.code ?? '') ? verdict.code : 'CURRENT_PROJECT_UNAVAILABLE'));
    return false;
  }

  // Directive 010 item 2: a Claude Code task that no window opened within the window time, or that has no result within
  // the result time, has stalled. Its dispatch ends (so a late save is refused), the window holding it is told, and the
  // plan's backup may take the task (src/brain-work.js). One timer, set for the next deadline; nothing polls.
  function guardRunning() {
    if(closed) return;
    for(const {project} of work.openForGuard()) {
      if(mayExecute(project)) continue;
      const holders = work.claudeHolders(project);
      const ended = work.interruptHosted(project);
      abort(ended);
      notify(project, holders, 'the current project permission could not be confirmed.');
    }
  }
  function checkStalls() {
    guardRunning();
    if (closed || !enabled) return;
    const at = now();
    let next = Infinity;
    for (const d of work.claudeOpen()) {
      // Security review F20: the clock starts at the latest of the hand-off, the owner's last ring-again or goal
      // confirmation for it, and the start of this run. So a re-ring or a restart is never a stall in the same moment,
      // and a restart starts no backup by itself; the stall rule then runs from that point as usual.
      const from = Math.max(Date.parse(d.at), d.rungAt ? Date.parse(d.rungAt) : 0, startedAt);
      const since = at - from;
      const windowFrom = Math.max(from, pressedAt !== null && joinedAt !== null && joinedAt >= pressedAt ? joinedAt : 0);
      const waiting = pending();
      const reason = since >= stall.resultMs ? 'NO_RESULT_IN_TIME'
        : d.state !== 'opened' && !waiting && at - windowFrom >= stall.windowMs ? 'CLAUDE_WINDOW_NOT_OPEN' : null;
      if (!reason) {
        // F-W5 (Codex's read of cee9ade): the result time bounds every planned check, so a window that connects late
        // never keeps a task handed out past its result time.
        next = Math.min(next, d.state === 'opened' ? from + stall.resultMs
          : waiting ? Math.min(from + stall.resultMs, pressedAt + stall.resultMs)
            : Math.min(from + stall.resultMs, windowFrom + stall.windowMs));
        continue;
      }
      const endedNow = quietly(() => work.ended(d.id, reason));
      if (endedNow) schedule();
      if (endedNow && d.session)
        notify(d.project, [{ session: d.session, task: d.task, position: d.position }], 'this task had no result in time, so it went to its backup or waits for the owner.');
    }
    // Route (ii): nothing rings Codex, so a codex-app task that no Codex chat opened within the window time has stalled
    // (CODEX_CHAT_NOT_OPEN), and so has one with no result within the result time. The clock starts at the latest of the
    // start of this run, the hand-off, and the owner's goal confirmation or ring-again for that task (codexAppOpen). No
    // chat is told: a chat has no bell, and a late save from a chat is refused. The next check is never later than the
    // result deadline (as F-W5 case 1 did for the loop above).
    for (const d of work.codexAppOpen()) {
      const from = Math.max(startedAt, Date.parse(d.at), d.rungAt ? Date.parse(d.rungAt) : 0);
      const reason = at - from >= stall.resultMs ? 'NO_RESULT_IN_TIME'
        : d.state !== 'opened' && at - from >= stall.windowMs ? 'CODEX_CHAT_NOT_OPEN' : null;
      if (!reason) {
        next = Math.min(next, from + stall.resultMs, d.state === 'opened' ? Infinity : from + stall.windowMs);
        continue;
      }
      if (quietly(() => work.ended(d.id, reason))) schedule();
    }
    clearTimeout(stallTimer);
    stallTimer = Number.isFinite(next) ? setTimeout(schedule, Math.max(0, next - at) + 10) : null;
    stallTimer?.unref?.();
  }

  async function tick() {
    timer = null;
    if (!enabled || closed) return;
    running = true;
    try {
      checkStalls();
      for (const task of work.readyTasks()) {
        if (closed || !enabled) break;
        try {
          // Records that no longer match their history hold new work (src/brain-integrity.js). The task stays as it is.
          if (!brain.integrity(task.project).ok) continue;
          if (!(await sourceStillCurrent(task)) || closed || !enabled) continue;
          if (!(await checkOnline(task.project)) || closed || !enabled || !mayExecute(task.project)) {
            if(!closed) guardRunning();
            continue;
          }
          if (task.ai === 'claude') work.reserve(task, { route: WORK_ROUTES.claude });
          // Route (ii): the task waits for a chat in the person's own Codex app. SPIRALMESH starts nothing.
          else if (task.ai === 'codex' && codexRoute === CODEX_APP_ROUTE) work.reserve(task, { route: CODEX_APP_ROUTE });
          else if (task.ai === 'codex') await launchCodex(task);
          else if (task.ai === 'local' && brain.localInvites) launchLocal(task);
          else if (task.ai === 'local') quietly(() => work.block(task, 'LOCAL_SEAT_NOT_JOINED'));
        } catch {
          // This task changed meanwhile; the Shared Brain keeps its rows as they are.
        }
      }
      ringClaude();
      // The hand-offs this tick made have deadlines too.
      checkStalls();
    } finally {
      running = false;
      if (again) { again = false; schedule(); }
    }
  }

  function launchLocal(task) {
    const tokenHash = sha(randomBytes(32));
    const d = work.reserve(task, { route: WORK_ROUTES.local, tokenHash });
    if (!d?.id) return; // A selection is still needed or the action is held.
    if (localDispatches.size) { work.ended(d.id, 'LOCAL_SERVICE_BUSY'); return; }
    const controller = new AbortController();
    localDispatches.set(d.id, d.project);
    active.set(d.id, controller);
    work.started(d.id);
    const auth = { dispatch: d.id, tokenHash };
    localParticipation({ work, auth, signal: controller.signal, online: () => checkOnline(d.project) }, localFixtures).catch(error => {
      if (closed || controller.signal.aborted) return;
      const reason = ['LOCAL_CARD_TOO_BIG', 'LOCAL_SERVICE_BUSY', 'LOCAL_DECLINED', 'LOCAL_REPLY_UNVERIFIED',
        'LOCAL_INVITATION_ENDED', 'LOCAL_TIMED_OUT'].includes(error?.code) ? error.code : 'LOCAL_IDENTITY_UNVERIFIED';
      quietly(() => work.ended(d.id, reason));
    }).finally(() => {
      localDispatches.delete(d.id);
      if (active.get(d.id) === controller) active.delete(d.id);
      if (!closed) schedule();
    });
  }

  async function launchCodex(task) {
    const key = `${task.project}/${task.task}/${task.attempt}`;
    if (preparing.has(key)) return;
    preparing.add(key);
    try {
      let prepared;
      // Preflight reads the installed Codex app and its sign-in; it starts no model work.
      try { prepared = await prepareCodex({ dataDir }); } catch (error) { quietly(() => work.block(task, code(error, 'CODEX_PREFLIGHT_FAILED'))); schedule(); return; }
      if (closed || !enabled) return;
      const token = randomBytes(32).toString('hex');
      let d;
      try { d = work.reserve(task, { route: WORK_ROUTES.codex, tokenHash: sha(token) }); } catch { return; }
      // Interface v1, N1: a scoped task with no selection that holds is not handed out; it waits for the owner.
      if (!d?.id) return;
      const controller = new AbortController();
      active.set(d.id, controller);
      const ended = reason => {
        if (active.get(d.id) === controller) active.delete(d.id);
        if (!closed) { quietly(() => work.ended(d.id, reason)); schedule(); }
      };
      try {
        const child = await prepared.start({ assignmentId: d.id, sessionToken: token, signal: controller.signal,
          async beforeSpawn() { if (controller.signal.aborted || !work.stillDispatched(d.id)) throw fail('WORK_START_INTERRUPTED'); } });
        if (controller.signal.aborted) throw fail('WORK_START_INTERRUPTED');
        work.started(d.id);
        if (child?.completion) Promise.resolve(child.completion).then(() => ended('CODEX_ENDED_WITHOUT_SAVING'), () => ended('CODEX_ENDED_WITHOUT_SAVING'));
      } catch (error) {
        ended(code(error, 'CODEX_START_FAILED'));
      }
    } finally {
      preparing.delete(key);
    }
  }

  // Codex's security review, priority 3: the bell carries references only (numbers and ids), never a title or other
  // text. The task itself arrives through continue_this_project, where everything is labelled by who wrote it.
  function ringOf(d) {
    const tasks = work.view(d.project).tasks;
    const task = tasks.find(item => item.id === d.task);
    return { dispatch: d.id, project: d.project, task: d.task, position: task.position, of: tasks.length, attempt: d.attempt };
  }

  function answer(session, value) {
    const waiter = waiters.get(session);
    if (!waiter) return false;
    waiters.delete(session);
    clearTimeout(waiter.timer);
    seen.set(session, now());
    waiter.resolve(value);
    return true;
  }

  // One bell per open Claude task, to one listening window, an idle one first. A window that went away lets its task
  // ring another.
  function ringClaude() {
    if (closed) return;
    for (const [session, queue] of notices) if (queue.length && ringable.has(session) && waiters.has(session)) answer(session, { notice: queue.shift() });
    const open = work.claudeOpen();
    const heldNow = new Map();
    const held = project => { if (!heldNow.has(project)) heldNow.set(project, !brain.integrity(project).ok); return heldNow.get(project); };
    for (const d of open) {
      if (d.session && alive(d.session)) continue;
      // A project whose records do not match their history is held (src/brain-integrity.js): no bell for it.
      if (held(d.project) || !mayExecute(d.project)) continue;
      const listening = [...waiters.keys()].filter(item => ringable.has(item));
      if (!listening.length) return;
      const busy = new Set(open.filter(other => other.id !== d.id && other.session && alive(other.session)).map(other => other.session));
      const session = listening.find(item => !busy.has(item)) ?? listening[0];
      // OI-0134: the window that had opened this task is gone. The task is handed out again before it is rung.
      if (d.state === 'opened') quietly(() => work.windowGone(d.id));
      if (quietly(() => work.rung(d.id, session))) answer(session, { ring: ringOf(d) });
    }
  }

  function wait(session, ring) {
    seen.set(session, now());
    // S10: a window that stops asking is a plain window from then on. What was queued for it is dropped, and a wait of
    // its answers neither a notice nor a repeat of an earlier bell.
    if (ring) ringable.add(session); else { ringable.delete(session); notices.delete(session); }
    const prior = waiters.get(session);
    if (prior) { waiters.delete(session); clearTimeout(prior.timer); prior.resolve({ ring: null }); }
    const queued = notices.get(session);
    if (queued?.length) return Promise.resolve({ notice: queued.shift() });
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (waiters.get(session)?.resolve === resolve) waiters.delete(session);
        seen.set(session, now());
        // OI-0131: one bell is not enough. A bell that reaches Claude Code while it is still starting, or before the owner
        // has answered Claude Code's own question about the channel, is lost. So a window that was rung and has not
        // opened its task gets the same bell again at the end of each wait, until it opens the task. A repeat is a
        // reminder only: it is no new hand-off and adds nothing to the history.
        const unopened = closed || !ringable.has(session) ? null : quietly(() => work.claudeOpen().find(d => d.state === 'rung' && d.session === session &&
          brain.integrity(d.project).ok));
        resolve({ ring: unopened ? ringOf(unopened) : null });
      }, waitMs);
      timer.unref?.();
      waiters.set(session, { resolve, timer });
      ringClaude();
    });
  }

  // Tell the windows that hold one of this project's Claude tasks to stop work on it. A window that did not ask to be rung
  // gets no notice (R4): it learns of the stop or the pause from the answer to its next call (src/brain-work.js).
  function notify(project, holders, text) {
    for (const holder of holders) {
      if (!ringable.has(holder.session)) continue;
      const queue = notices.get(holder.session) ?? [];
      queue.push({ project, task: holder.task, kind: 'stop', text: `SPIRALMESH: ${text} Stop work on task ${holder.position} and do not save it.` });
      notices.set(holder.session, queue);
    }
    ringClaude();
  }

  function abort(ids) {
    for (const id of ids) {
      const controller = active.get(id);
      active.delete(id);
      localDispatches.delete(id);
      controller?.abort();
    }
  }

  return {
    // Goalpost step 5: a decision the owner records ends the Codex runs under way on the old one (src/brain-work.js
    // decideWork); their tasks are ready again and start under the new decision.
    decisionChanged(ids) { abort(ids); schedule(); },

    transfer(id, body) {
      const holders = work.claudeHolders(id).filter(holder => holder.task === body?.task);
      const out = work.transfer(id, body, 'owner');
      abort(out.ended);
      notify(id, holders, 'the owner reassigned this task to the approved backup.');
      return { decision: out.decision, to: out.to };
    },

    // The seats' local tickets: <data folder>/brain-work/<seat>.json, owner-only, rewritten at every start. The
    // SPIRALMESH tools in a Claude window or a Codex run read them on every call.
    start(origin, { enabled: allowed = true } = {}) {
      if (closed) return;
      const dir = privateDirectory(dataDir, 'brain-work');
      for (const client of CLIENTS) {
        const token = randomBytes(32).toString('hex');
        tickets.set(token, client);
        const target = path.join(dir, client + '.json');
        const tmp = target + '.tmp-' + randomBytes(8).toString('hex');
        writeFileSync(tmp, JSON.stringify({ origin, token }), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, target);
      }
      enabled = allowed;
      schedule();
    },

    schedule, guardRunning,

    async handle(action, headers, body) {
      if (closed) throw fail('WORK_CONNECTION_UNAVAILABLE', 503);
      const client = tickets.get(/^Bearer ([0-9a-f]{64})$/.exec(headers.authorization ?? '')?.[1]);
      const session = headers['x-spiralmesh-work-session'];
      if (!client || typeof session !== 'string' || !HEX32.test(session)) throw fail('WORK_SIGN_IN_REQUIRED', 403);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('WORK_REQUEST_INVALID', 400);
      const dispatch = headers['x-spiralmesh-work-dispatch'];
      const token = headers['x-spiralmesh-work-token'];
      if (dispatch !== undefined && (typeof dispatch !== 'string' || !HEX64.test(dispatch))) throw fail('WORK_DISPATCH_INVALID', 403);
      let auth;
      if (client === 'codex' && codexRoute !== CODEX_APP_ROUTE) {
        // Only a Codex run that this workspace started, for its own task.
        if (typeof dispatch !== 'string' || typeof token !== 'string' || !HEX64.test(token)) throw fail('WORK_DISPATCH_REQUIRED', 403);
        if (!active.has(dispatch)) throw fail('WORK_DISPATCH_INVALID', 403);
        auth = { dispatch, tokenHash: sha(token) };
      } else if (client === 'codex') {
        // Route (ii): a chat in the person's own Codex app. SPIRALMESH started no run for a chat, so a run token from a
        // chat is refused. A chat is no Claude Code window (critique C1): nothing here touches seen, firstSeen, joinedAt or
        // the wait for the window Open Claude Code opened, so live() never counts a chat as a window and a chat never ends
        // that wait.
        if (token !== undefined) throw fail('WORK_DISPATCH_INVALID', 403);
        auth = { dispatch, session };
      } else {
        if (token !== undefined) throw fail('WORK_DISPATCH_INVALID', 403);
        // R6: the report is matched whole against the closed list. Anything else is refused, never trimmed or guessed.
        const reported = headers['x-spiralmesh-work-sign-in'];
        if (reported !== undefined && !WINDOW_SIGN_INS.includes(reported)) throw fail('WORK_SIGN_IN_INVALID', 403);
        if (reported !== undefined && !signIns.has(session)) signIns.set(session, reported);
        seen.set(session, now());
        if (!firstSeen.has(session)) firstSeen.set(session, now());
        // F-W5: the first fresh window to connect after the owner's press starts the window time; the stall timer is
        // planned again.
        if (pressedAt !== null && (joinedAt === null || joinedAt < pressedAt) && firstSeen.get(session) >= pressedAt) { joinedAt = now(); schedule(); }
        auth = { dispatch, session, signIn: signIns.get(session) ?? null, holderAlive: holder => holder !== session && alive(holder) };
      }
      if (action === 'open') {
        // S19: a chat in the person's own Codex app may name its task by the task code in the person's line. Nothing else
        // travels in the body of an open. S21: a Claude Code window names its task the same way. A Codex run that
        // SPIRALMESH starts itself names its hand-off by its token, and no code.
        const chat = client === 'claude' || (client === 'codex' && codexRoute === CODEX_APP_ROUTE);
        if (Object.keys(body).some(key => !(chat && key === 'code')) || (body.code !== undefined && (typeof body.code !== 'string' || !TASK_CODE.test(body.code))))
          throw fail('WORK_REQUEST_INVALID', 400);
        const named=body.code!==undefined ? {...auth,code:body.code} : auth;
        const project=work.targetProject(client,named,false);
        if(!await checkOnline(project) || closed || !mayExecute(project) || work.targetProject(client,named,false)!==project)
          throw fail('SHARE_PAUSED',409);
        return work.open(client,named);
      }
      if (action==='save' || action==='read') {
        const project=work.targetProject(client,auth,true);
        if(!await checkOnline(project) || closed || !mayExecute(project)) throw fail('SHARE_PAUSED',409);
      }
      if (action === 'save') {
        const { advanced, ...saved } = work.save(client, auth, body);
        if (advanced) schedule();
        return saved;
      }
      // OI-0132: one part of a file the owner gave the project, for the task this seat holds open.
      if (action === 'read') return work.readFile(client, auth, body);
      // OI-0134: the AI says in one line that it cannot do the task it opened. Nothing moves on; the owner decides.
      // OI-0146, 5.D: whether the AI was told that the next AI reads its line is what its bridge says in the header;
      // a missing header, or any other value, is an AI told that only the owner reads it.
      if (action === 'blocked') return work.reportBlocked(client, auth, body, headers[REPORT_AUDIENCE_HEADER] === REPORT_AUDIENCE);
      if (action === 'wait') {
        if (client !== 'claude' || Object.keys(body).length) throw fail('WORK_REQUEST_INVALID', 400);
        // R3: the header asks; only a workspace that runs with the developer option answers it.
        return wait(session, claudeRing && headers['x-spiralmesh-work-ring'] === '1');
      }
      throw fail('WORK_REQUEST_INVALID', 400);
    },

    // What the project screen needs to say who acts next: is a Claude window listening, which Codex runs are live, and
    // which route Codex works on (codex-app: in the person's own Codex app, where SPIRALMESH starts nothing).
    // claudeRing: whether this workspace runs with the developer option (R3). The next window it opens then asks for the
    // ring, unless the owner's own switches keep it off (the launcher opens that window plain).
    // claudeRingWindows (S8): how many of the open windows asked to be rung on their latest wait. The screens speak of a
    // ring only while there is such a window, whatever the option says.
    live() {
      for (const session of [...seen.keys()]) if (!alive(session)) seen.delete(session);
      const open = new Set([...seen.keys(), ...waiters.keys()]);
      // S10: the Claude Code tasks that a window opened and whose window is gone. Nothing changes in the store for them:
      // the window may come back and save, and a new window's typed line takes the task. The screens say the line is due.
      const claudeUnheld = quietly(() => work.claudeOpen().filter(d => d.state === 'opened' && !(d.session && alive(d.session)))
        .map(d => ({ project: d.project, task: d.task, position: d.position, code: taskCodeOf(d.id) }))) ?? [];
      return { claudeWindows: open.size, claudeRingWindows: [...open].filter(session => ringable.has(session)).length, claudeUnheld,
        codexRunning: [...active.keys()].filter(id => !localDispatches.has(id)).length, codexRoute, claudeRing,
        // F-W5: when the owner opened a Claude Code window that has not connected yet.
        claudePending: pending() ? new Date(pressedAt).toISOString() : null };
    },

    // The owner's one button for the step only a person can take: open Claude Code on this PC with SPIRALMESH's tools.
    async openClaude() {
      if (closed) throw fail('WORK_CONNECTION_UNAVAILABLE', 503);
      if (!openClaude) throw fail('CLAUDE_WINDOW_UNAVAILABLE', 503);
      try { await openClaude({ dataDir, ring: claudeRing }); } catch (error) { throw fail(code(error, 'CLAUDE_WINDOW_FAILED')); }
      // F-W5: the press is remembered; the stall check reads it when its timer fires.
      pressedAt = now();
      return { opened: true };
    },

    // The owner's Stop for one project: its record first, then the Codex run it covers, then the Claude window told.
    stopProject(id, body) {
      const running = [...work.runningCodex(id), ...[...localDispatches].filter(([, project]) => project === id).map(([run]) => run)];
      const holders = work.claudeHolders(id);
      const view = brain.stopWork(id, body, 'owner');
      abort(running);
      notify(id, holders, 'the owner stopped the work on this project.');
      return view;
    },

    // Stop everything (Directive 010, part 3): every working project, the Codex runs and the Claude windows holding its
    // tasks. It answers with the projects it stopped, so the owner is told which.
    stopAll() {
      const stopped = [];
      for (const project of brain.view().projects.filter(item => item.status === 'working')) {
        try { this.stopProject(project.id, {}); stopped.push({ id: project.id, title: project.title }); } catch { /* already stopped */ }
      }
      abort([...work.runningCodex(), ...localDispatches.keys()]);
      return stopped;
    },

    // After the goal changed: a Codex run on paused work is stopped (its result could not be saved), and the Claude
    // window holding paused work is told to wait. The owner's confirmation starts both again.
    pauseCheck() {
      for (const id of [...active.keys()]) {
        const project = work.projectOf(id);
        if (!project || !work.pausedProject(project)) continue;
        const controller = active.get(id);
        active.delete(id);
        localDispatches.delete(id);
        quietly(() => work.ended(id, 'GOAL_CHANGED'));
        controller?.abort();
      }
      for (const project of brain.view().projects.filter(item => item.status === 'working')) {
        if (!work.pausedProject(project.id)) continue;
        const holders = work.claudeHolders(project.id).filter(holder => !(notices.get(holder.session) ?? []).some(n => n.project === project.id && n.task === holder.task));
        notify(project.id, holders, 'the owner changed the goal, so this work is paused until the owner confirms the plan.');
      }
    },

    close() {
      if (closed) return;
      const running = [...active.keys()];
      for (const id of running) quietly(() => work.ended(id, 'WORKSPACE_CLOSED'));
      closed = true;
      enabled = false;
      clearTimeout(timer);
      clearTimeout(stallTimer);
      timer = null;
      for (const [session, waiter] of waiters) { clearTimeout(waiter.timer); waiter.resolve({ ring: null }); waiters.delete(session); }
      abort(running);
    },
  };
}
