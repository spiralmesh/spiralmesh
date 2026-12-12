// SPIRALMESH project connector: the app's side (DESIGN-CONNECTOR-001-r2 1.8, 2.3 and 6.1).
//
// The person adds SPIRALMESH once to their own Codex and their own Claude Code; that app then starts the connector process
// (bin/terminal-mcp.mjs and its two entry scripts) and the connector calls this app on its loopback port. Every call carries
// a ticket scoped to one approved job (or a client's install token, which may only say hello) and the connector process's
// random session id. This service checks the call and hands it to the engine, which re-checks everything under the job lock.
// It also keeps the owner-only connector files, one per client, that tell the connector where the app listens and which
// tickets it holds; rotates every ticket at each start; writes a stopped marker at a clean close; runs the engine's tick;
// and answers the Connect AIs page from memory.
//
// A ticket lives only in this process's memory and in its client's file in the owner-only folder; the engine keeps its
// SHA-256 (the SHA-256 of the ticket's 64 lowercase hex characters, the same rule for install tokens). No ticket, install
// token, lease token or session id reaches a log line, an answer or an error. A connection's name, version and model are
// reported, not observed: any program running under the person's account can use a connection.
//
// Import rule (design section 8): this file never imports src/jobs.js. The server passes the engine in, and the key screen
// (secretIn) with it.
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONNECTOR_CLIENTS, ERRORS, LIMITS, PROTOCOL_VERSIONS, SESSION_HEADER, STOP_REASONS, clientFamily, personalDataIn,
  validNoteText } from './connector-protocol.js';
import { privateDirectory as ownerOnlyDirectory } from './terminal-bridge.js';

const HEX64 = /^[a-f0-9]{64}$/;
const SESSION_ID = /^[a-f0-9]{32}$/;
const BEARER = /^Bearer ([a-f0-9]{64})$/;
const JOB_CODE = /^[0-9A-HJKMNP-TV-Z]{6}(?:[0-9A-HJKMNP-TV-Z]{2}){0,2}$/;
const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
// The hello map holds the newest sessions only; a session the map forgot calls on with null reported fields.
const MAX_SESSIONS = 64;
const MINUTE = 60_000, HOUR = 60 * MINUTE;
const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// What a log line may say about a failure: its code, never its message (a message can hold a path).
const codeOf = error => [error?.code, error?.message].find(value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,47}$/.test(value)) ?? 'ERROR';

// The ticket routes of design 1.8, each with the engine method it calls and the body fields it takes. A field holds a lease
// token or a fingerprint (64 lowercase hex), a part number, a stop reason or text; text is screened by the engine. leased:
// the route writes under a lease, so a call without one is NO_LEASE_HERE before the engine is asked.
const FIELD = {
  lease: value => typeof value === 'string' && HEX64.test(value),
  fingerprint: value => typeof value === 'string' && HEX64.test(value),
  part: value => Number.isSafeInteger(value) && value >= 1 && value <= LIMITS.taskParts,
  reason: value => STOP_REASONS.includes(value),
  text: value => typeof value === 'string',
};
const ROUTES = Object.freeze({
  status: { method: 'connectorStatus', fields: { lease: 'lease' } },
  'take-step': { method: 'connectorTakeStep', fields: { reportedModel: 'text', lease: 'lease' } },
  'read-task': { method: 'connectorReadTask', fields: { lease: 'lease', part: 'part' } },
  'save-file': { method: 'connectorSaveFile', fields: { lease: 'lease', path: 'text', content: 'text' }, required: ['path', 'content'], leased: true },
  checkpoint: { method: 'connectorCheckpoint', fields: { lease: 'lease', fingerprint: 'fingerprint' }, leased: true },
  'report-stop': { method: 'connectorReportStop', fields: { lease: 'lease', reason: 'reason', detail: 'text' }, required: ['reason'], leased: true },
  finish: { method: 'connectorFinish', fields: { lease: 'lease', fingerprint: 'fingerprint' }, required: ['fingerprint'], leased: true },
  'add-note': { method: 'connectorAddNote', fields: { text: 'text' }, required: ['text'] },
});
export const CONNECTOR_ROUTES = Object.freeze(['hello', ...Object.keys(ROUTES)]);
const HELLO_FIELDS = ['client', 'clientName', 'clientVersion', 'protocolVersion', 'mismatch'];
const PROTOCOLS = [PROTOCOL_VERSIONS.modern, ...PROTOCOL_VERSIONS.legacy];

// What Connect AIs says when the connector files cannot be kept (design 6.1). The page shows it beside the three items.
export const CONNECTOR_PROBLEMS = Object.freeze({
  start: 'SPIRALMESH could not prepare its connection files when it started, so Codex and Claude Code in your own apps cannot reach it now. Restart SPIRALMESH to try again.',
  folder: 'The connection folder inside the SPIRALMESH data folder was replaced, so SPIRALMESH stopped writing to it. Restart SPIRALMESH.',
});

// dataDir: the app's data folder. engine: the job engine (src/jobs.js), with the connector methods of design 3.9. clock: the
// engine clock. tickMs: how often the engine's tick runs (design 3.7). secretIn(text): the engine's key screen (the vault's
// saved keys and the key shapes), which the server passes in. log: a line for the app's log, which never holds a value from
// a call. setup: src/connector-setup.js (connectorPaths, commandLine, desktopFormValues, folderConfig, folderNext, prepare
// and ROUTE_TEXTS), or a stand-in with the same functions, loaded when Connect AIs first asks. privateDirectory: the
// owner-only folder helper (src/terminal-bridge.js); names: this PC's user and host names for the personal-data screen, read
// from the operating system into memory unless given.
export function createConnectorService({ dataDir, engine, clock = Date.now, tickMs = LIMITS.tickMs, secretIn = () => false,
    log = () => {}, setup = null, privateDirectory = ownerOnlyDirectory, names = osNames() } = {}) {
  if (typeof dataDir !== 'string' || !dataDir || !engine) throw Error('The connector service needs the data folder and the engine.');
  let state = 'new';          // new, running, unavailable or closed
  let problem = null;         // a key of CONNECTOR_PROBLEMS, shown on Connect AIs
  let origin = null, dir = null, folderId = null, install = null, timer = null, ticking = null, tickCode = null, loaded = null;
  const tickets = new Map();  // client + ':' + jobId -> {jobId, jobCode, bindingId, client, token, expiresAt}
  const written = new Map();  // client -> the content last written to its file
  const hellos = new Map();   // session SHA-256 -> what the session reported, screened
  const lastHeard = Object.fromEntries(CONNECTOR_CLIENTS.map(client => [client, null]));
  const calls = new Map();    // rate key -> call times within the last hour
  const screenNames = Object.freeze({ userName: names?.userName ?? null, hostName: names?.hostName ?? null });

  // The engine's screens of text an AI writes use the same two names (design section 5), in memory only.
  engine.textScreenContext = screenNames;
  // New tickets from a consent or a Reconnect (design 2.2 and 2.4), in memory, for the owner-only files only. The engine
  // calls this once the new bindings are stored, so connectorBindingByTokenHash finds them.
  const onTokens = (jobId, list) => {
    if (state !== 'running') return;
    for (const item of Array.isArray(list) ? list : []) {
      const ticket = ticketOf({ ...item, jobId });
      if (ticket) tickets.set(ticket.client + ':' + jobId, ticket);
      else log('connector ticket refused: BAD_TICKET');
    }
    guarded('write', writeChanged);
  };
  // A revocation or a closed job (design 2.4), once stored: that job's tickets that the engine no longer knows as live
  // leave the files.
  const onChange = jobId => {
    if (state !== 'running') return;
    guarded('write', () => rewrite(typeof jobId === 'string' ? jobId : undefined));
  };
  engine.onConnectorTokens = onTokens;
  engine.onConnectorChange = onChange;

  function ticketOf({ jobId, jobCode, bindingId, client, token, expiresAt }) {
    return typeof jobId === 'string' && jobId && typeof jobCode === 'string' && JOB_CODE.test(jobCode) &&
      typeof bindingId === 'string' && bindingId && CONNECTOR_CLIENTS.includes(client) && typeof token === 'string' &&
      HEX64.test(token) && typeof expiresAt === 'string' && ISO_TIME.test(expiresAt) && Number.isFinite(Date.parse(expiresAt))
      ? { jobId, jobCode, bindingId, client, token, expiresAt } : null;
  }

  // ---------- the owner-only folder and the files ----------

  // privateDirectory runs a PowerShell helper on Windows that blocks the event loop while it runs (at most two tries of
  // 30 seconds on a very busy PC, src/terminal-bridge.js), so it runs once
  // when the service starts; each later write only checks that the folder is still that directory (design 2.3).
  function protect() {
    dir = privateDirectory(dataDir, 'connector');
    const stat = lstatSync(dir, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Object.assign(Error('CONNECTOR_FOLDER_REPLACED'), { code: 'CONNECTOR_FOLDER_REPLACED' });
    folderId = { dev: stat.dev, ino: stat.ino };
  }
  // Before each write: the same directory goes on; a link or a file in its place refuses the write; a missing folder or
  // a plain folder put in its place is made owner-only again first.
  function folder() {
    let stat = null;
    try { stat = lstatSync(dir, { bigint: true }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
      problem = 'folder';
      throw Object.assign(Error('CONNECTOR_FOLDER_REPLACED'), { code: 'CONNECTOR_FOLDER_REPLACED' });
    }
    if (stat && stat.dev === folderId.dev && stat.ino === folderId.ino) return;
    protect();
  }
  function writeFile(client, content) {
    if (Buffer.byteLength(content, 'utf8') > LIMITS.connectorFileBytes) throw Object.assign(Error('CONNECTOR_FILE_TOO_LARGE'), { code: 'CONNECTOR_FILE_TOO_LARGE' });
    folder();
    const temporary = path.join(dir, '.write-' + randomBytes(12).toString('hex'));
    try {
      writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
      renameSync(temporary, path.join(dir, client + '.json'));
    } finally { rmSync(temporary, { force: true }); }
    written.set(client, content);
    if (problem === 'folder') problem = null;
  }
  // The running shape (design 2.3): version 2, the loopback origin, the client, its install token and at most 32 jobs, each
  // with its code, ticket and expiry. A ticket past its expiry is left out.
  function running(client) {
    const now = clock(), codes = new Set();
    const jobs = [...tickets.values()].filter(t => t.client === client && Date.parse(t.expiresAt) > now)
      .sort((a, b) => (a.jobCode < b.jobCode ? -1 : a.jobCode > b.jobCode ? 1 : 0))
      .filter(t => !codes.has(t.jobCode) && codes.add(t.jobCode)).slice(0, LIMITS.jobsPerClient)
      .map(t => ({ job: t.jobCode, ticket: t.token, expiresAt: t.expiresAt }));
    return JSON.stringify({ version: 2, origin, client, install: install[client], jobs });
  }
  const stopped = client => JSON.stringify({ version: 2, client, stopped: true });
  function writeChanged() {
    for (const client of CONNECTOR_CLIENTS) {
      const content = running(client);
      if (written.get(client) !== content) writeFile(client, content);
    }
  }
  // Drops the tickets of one job (or of every job) that the engine no longer knows as live bindings, then writes the files
  // that changed.
  function rewrite(jobId) {
    if (state !== 'running') return;
    const now = clock();
    for (const [key, ticket] of tickets) {
      if (jobId !== undefined && ticket.jobId !== jobId) continue;
      if (!(Date.parse(ticket.expiresAt) > now) || !liveBinding(ticket)) tickets.delete(key);
    }
    writeChanged();
  }
  function liveBinding(ticket) {
    let binding;
    try { binding = engine.connectorBindingByTokenHash(sha256(ticket.token)); }
    catch (error) { log('connector binding check: ' + codeOf(error)); return true; }
    return plainObject(binding) && binding.install !== true && binding.jobId === ticket.jobId && binding.bindingId === ticket.bindingId &&
      binding.client === ticket.client;
  }
  function guarded(where, action) {
    try { action(); }
    catch (error) { log('connector ' + where + ': ' + codeOf(error)); }
  }

  // ---------- start, tick and close ----------

  // At every app start, after the server listens (design 2.3): the owner-only folder, a new ticket for every live binding
  // and for each client's install token, then both files with the new port. Any failure leaves the connector unavailable,
  // never half-open: both files become the stopped marker where the folder allows, and the app itself keeps running.
  async function start(at) {
    if (state !== 'new') throw Error('The connector service starts once.');
    const port = LOOPBACK_ORIGIN.exec(String(at ?? ''))?.[1];
    if (!port || Number(port) > 65535) throw Error('The connector service needs the loopback origin.');
    origin = at;
    try {
      protect();
      const rotated = await engine.connectorRotateAll();
      if (!plainObject(rotated) || !Array.isArray(rotated.tickets) || !plainObject(rotated.install) ||
          !CONNECTOR_CLIENTS.every(client => typeof rotated.install[client] === 'string' && HEX64.test(rotated.install[client])))
        throw Object.assign(Error('BAD_ROTATION'), { code: 'BAD_ROTATION' });
      const fresh = rotated.tickets.map(ticketOf);
      if (fresh.includes(null)) throw Object.assign(Error('BAD_ROTATION'), { code: 'BAD_ROTATION' });
      if (state !== 'new') return;
      install = { ...rotated.install };
      for (const ticket of fresh) tickets.set(ticket.client + ':' + ticket.jobId, ticket);
      state = 'running';
      writeChanged();
    } catch (error) {
      if (state === 'closed') return;
      state = 'unavailable';
      problem = 'start';
      tickets.clear();
      install = null;
      log('connector unavailable: ' + codeOf(error));
      if (folderId) for (const client of CONNECTOR_CLIENTS) guarded('stop marker', () => writeFile(client, stopped(client)));
      return;
    }
    tick();
    timer = setInterval(tick, tickMs);
    timer.unref?.();
  }
  // Every tickMs, and once at start (design 3.7): the engine's tick handles lease expiry, deadlines and binding expiry; then
  // the files drop what the engine no longer knows as live. One tick at a time; a failing tick is logged once per code.
  function tick() {
    if (state !== 'running') return Promise.resolve();
    ticking ??= (async () => {
      try { await engine.connectorTick(); tickCode = null; }
      catch (error) {
        const code = codeOf(error);
        if (code !== tickCode) log('connector tick: ' + code);
        tickCode = code;
      }
      guarded('write', () => rewrite());
      const now = clock();
      for (const [key, times] of calls) if (!times.some(time => time > now - HOUR)) calls.delete(key);
    })().finally(() => { ticking = null; });
    return ticking;
  }
  // A clean close (design 2.3) writes each client's file as the stopped marker: the connector then answers APP_NOT_RUNNING
  // without a call, and no live ticket stays on disk for whatever later listens on this port.
  async function close() {
    if (state === 'closed') return;
    const hadFiles = Boolean(folderId);
    state = 'closed';
    clearInterval(timer);
    if (engine.onConnectorTokens === onTokens) engine.onConnectorTokens = null;
    if (engine.onConnectorChange === onChange) engine.onConnectorChange = null;
    if (hadFiles) for (const client of CONNECTOR_CLIENTS) guarded('stop marker', () => writeFile(client, stopped(client)));
    tickets.clear();
    install = null;
    hellos.clear();
    calls.clear();
  }

  // ---------- the loopback routes (design 1.8) ----------

  const answer = (status, payload) => ({ status, payload });
  const refuse = (code, detail) => answer(ERRORS[code].http, { error: code, detail: detail ?? ERRORS[code].message });
  const unavailable = () => answer(503, { error: 'CONNECTOR_UNAVAILABLE', detail: state === 'closed' ? 'SPIRALMESH is closing.' :
    state === 'new' ? 'SPIRALMESH is starting. Try again in a moment.' : CONNECTOR_PROBLEMS.start });
  // 120 calls a minute and 2,000 an hour for each binding, and for each client's install token (design 1.6). A refused call
  // does not count.
  function allowed(key) {
    const now = clock();
    const times = (calls.get(key) ?? []).filter(time => time > now - HOUR);
    if (times.filter(time => time > now - MINUTE).length >= LIMITS.callsPerMinute || times.length >= LIMITS.callsPerHour) {
      calls.set(key, times);
      return false;
    }
    times.push(now);
    calls.set(key, times);
    return true;
  }
  // The engine's answer for the presented ticket's SHA-256: a live job binding, a client's install token, or nothing.
  function lookup(token) {
    const found = engine.connectorBindingByTokenHash(sha256(token));
    if (!plainObject(found) || !CONNECTOR_CLIENTS.includes(found.client)) return null;
    if (found.install === true) return { client: found.client, install: true };
    return typeof found.jobId === 'string' && found.jobId && typeof found.bindingId === 'string' && found.bindingId &&
      Array.isArray(found.scopes) && found.scopes.every(scope => typeof scope === 'string')
      ? { jobId: found.jobId, bindingId: found.bindingId, client: found.client, scopes: [...found.scopes] } : null;
  }
  // The session the engine is given: the session id's SHA-256 and what its hello reported, null before a hello.
  function sessionOf(sessionSha256) {
    const said = hellos.get(sessionSha256);
    return { sha256: sessionSha256, clientName: said?.clientName ?? null, clientVersion: said?.clientVersion ?? null, family: said?.family ?? null };
  }
  // A hello's name and version as stored: cut to 64 and 32 characters, then screened as text an AI writes (characters,
  // keys, personal data). A field that fails is stored as unknown. So is one that holds a ticket or an install token this
  // service holds (a model that read a connection file and quoted it), so Connect AIs never shows one.
  function heldSecretIn(value) {
    const text = value.toLowerCase();
    return [...tickets.values()].some(ticket => text.includes(ticket.token)) || Object.values(install ?? {}).some(token => text.includes(token));
  }
  function screened(value, kind) {
    if (typeof value !== 'string' || value === '') return null;
    return validNoteText(value, kind) === null && !secretIn(value) && !heldSecretIn(value) && !personalDataIn(value, screenNames) ? value : 'unknown';
  }
  function hello(client, sessionSha256, body) {
    if (Object.keys(body).some(key => !HELLO_FIELDS.includes(key)) || body.client !== client ||
        !['clientName', 'clientVersion', 'protocolVersion'].every(key => body[key] === undefined || body[key] === null || typeof body[key] === 'string') ||
        !(body.mismatch === undefined || body.mismatch === null || typeof body.mismatch === 'boolean'))
      return refuse('BAD_INPUT');
    const name = typeof body.clientName === 'string' ? body.clientName.slice(0, LIMITS.helloNameChars) : null;
    const version = typeof body.clientVersion === 'string' ? body.clientVersion.slice(0, LIMITS.helloVersionChars) : null;
    // The family comes from the name as reported, before the screens, so a name that the screens store as unknown can still
    // show the honest mistake of Claude Code using the Codex entry (CLIENT_MISMATCH, design 1.1). It is one of three words.
    const family = clientFamily(name);
    const said = { client, clientName: screened(name, 'hello_name'), clientVersion: screened(version, 'hello_version'), family,
      protocolVersion: PROTOCOLS.includes(body.protocolVersion) ? body.protocolVersion : null,
      mismatch: body.mismatch === true || (family !== 'unknown' && family !== client), at: new Date(clock()).toISOString() };
    hellos.delete(sessionSha256);
    hellos.set(sessionSha256, said);
    while (hellos.size > MAX_SESSIONS) hellos.delete(hellos.keys().next().value);
    lastHeard[client] = { lastHeardAt: said.at, clientName: said.clientName, clientVersion: said.clientVersion, mismatch: said.mismatch };
    return answer(200, { received: true });
  }
  // The arguments of a ticket route: only the route's own fields, each of its type. Returns the arguments, or a refusal.
  function argumentsOf(route, body) {
    const keys = Object.keys(body);
    if (keys.some(key => !Object.hasOwn(route.fields, key) || !FIELD[route.fields[key]](body[key])) ||
        (route.required ?? []).some(key => !Object.hasOwn(body, key))) return refuse('BAD_INPUT');
    if (route.leased && !Object.hasOwn(body, 'lease')) return refuse('NO_LEASE_HERE');
    const args = Object.fromEntries(keys.map(key => [key, body[key]]));
    if (route.method === 'connectorReadTask' && args.part === undefined) args.part = 1;
    return { args };
  }
  // One loopback call: POST /api/connector/<route> with the JSON body the server read. Returns {status, payload}.
  async function handle(routePath, headers, body) {
    const name = /^\/api\/connector\/([a-z-]+)$/.exec(String(routePath ?? ''))?.[1];
    if (!name || !CONNECTOR_ROUTES.includes(name)) return answer(404, { error: 'NOT_FOUND' });
    if (state !== 'running') return unavailable();
    const session = headers?.[SESSION_HEADER];
    if (typeof session !== 'string' || !SESSION_ID.test(session)) return refuse('BAD_INPUT', 'The call carries no valid SPIRALMESH session header.');
    const token = BEARER.exec(typeof headers?.authorization === 'string' ? headers.authorization : '')?.[1];
    let binding = null;
    try { binding = token ? lookup(token) : null; }
    catch (error) { log('connector ' + name + ': ' + codeOf(error)); return answer(500, { error: 'INTERNAL' }); }
    // The install token may only say hello, and a job ticket may never say it.
    if (!binding || (name === 'hello') !== (binding.install === true)) return refuse('BINDING_UNKNOWN');
    if (!allowed(binding.install ? 'install:' + binding.client : 'binding:' + binding.bindingId)) return refuse('RATE_LIMITED');
    if (!plainObject(body)) return refuse('BAD_INPUT');
    const sessionSha256 = sha256(session);
    if (name === 'hello') return hello(binding.client, sessionSha256, body);
    const route = ROUTES[name];
    const parsed = argumentsOf(route, body);
    if (!parsed.args) return parsed;
    let result;
    try { result = await engine[route.method](binding, { session: sessionOf(sessionSha256), ...parsed.args }); }
    catch (error) {
      if (error?.name === 'JobRefused' && Object.hasOwn(ERRORS, error.code) && Number.isInteger(ERRORS[error.code].http))
        return refuse(error.code, typeof error.detail === 'string' && error.detail ? error.detail : undefined);
      log('connector ' + name + ': ' + codeOf(error));
      return answer(500, { error: 'INTERNAL' });
    }
    const text = plainObject(result) ? JSON.stringify(result) : null;
    // An answer never carries the presented ticket or the session id back, and never passes the connector's response bound.
    if (text === null || text.includes(token) || text.includes(session) || Buffer.byteLength(text, 'utf8') > LIMITS.loopbackResponseBytes) {
      log('connector ' + name + ': BAD_ANSWER');
      return answer(500, { error: 'INTERNAL' });
    }
    return answer(200, result);
  }

  // ---------- Connect AIs (design 6.1) ----------

  async function setupModule() {
    loaded ??= setup ? Promise.resolve(setup) : import('./connector-setup.js');
    return loaded;
  }
  // The values for this installation and this app's data folder: the one-argument entry script for the default data folder,
  // the flag form for any other, so the connector reads the files this service writes.
  const pathsFor = values => values.connectorPaths({ dataDir });
  // A value of the setup (a line, the form, the folder) or the plain reason it cannot be given, for example a package path
  // that Command Prompt would change. The reason goes to the page only, never to a log.
  function attempt(make) {
    try { return { value: make() }; }
    catch (error) { return { problem: typeof error?.message === 'string' && error.message ? error.message.slice(0, 400) : 'This value could not be made.' }; }
  }
  // Whether the Workbench folder's file holds exactly the content the folder button writes.
  function prepared(project) {
    try {
      const stat = lstatSync(project.filename);
      return stat.isFile() && readFileSync(project.filename, 'utf8') === project.body;
    } catch { return false; }
  }
  // In-memory state only (no external program runs): the last hello of each client, the values the person copies into each
  // app with the setup's plain sentences, and whether each Workbench folder is prepared. The API keys come from the server,
  // which holds the vault.
  async function connectAis() {
    const values = await setupModule();
    const paths = attempt(() => pathsFor(values));
    const view = { available: state === 'running', problem: problem ? CONNECTOR_PROBLEMS[problem] : null, texts: values.ROUTE_TEXTS ?? null };
    for (const client of CONNECTOR_CLIENTS) {
      const routes = { desktop: null, cli: { line: null }, folder: { path: null, prepared: false } };
      if (paths.problem) routes.problem = paths.problem;
      else {
        const desktop = attempt(() => values.desktopFormValues(client, paths.value));
        const line = attempt(() => values.commandLine(client, paths.value));
        const project = attempt(() => values.folderConfig(client, paths.value));
        const form = desktop.value;
        routes.desktop = form ? { name: form.name, type: form.type, command: form.command, argument: form.argument, oneLine: form.oneLine ?? null } :
          desktop.problem ? { problem: desktop.problem } : null;
        routes.cli = line.problem ? { line: null, problem: line.problem } : { line: line.value };
        routes.folder = project.problem ? { path: null, prepared: false, problem: project.problem } :
          { path: project.value.folder, prepared: prepared(project.value) };
      }
      view[client] = { ...(lastHeard[client] ?? { lastHeardAt: null, clientName: null, clientVersion: null, mismatch: false }), routes };
    }
    return view;
  }
  // The folder button (design 2.6 and 2.7), after the person confirmed the exact folder: the setup's prepare writes only
  // inside a new folder SPIRALMESH owns and refuses when the file exists with other content.
  async function prepareFolder(client) {
    if (!CONNECTOR_CLIENTS.includes(client)) throw Error('Unknown client');
    const values = await setupModule();
    let project;
    try {
      project = values.folderConfig(client, pathsFor(values));
      await values.prepare(project);
    } catch (error) {
      return { __status: 409, payload: { error: 'FOLDER_NOT_PREPARED',
        detail: typeof error?.message === 'string' && error.message ? error.message.slice(0, 400) : 'The folder could not be prepared.' } };
    }
    return { prepared: true, folder: project.folder, next: values.folderNext(project) };
  }

  return {
    start, handle, rewrite: jobId => guarded('write', () => rewrite(jobId)), tick, close, connectAis, prepareFolder,
    // Whether a live connector lease holds that attempt (the recovery service asks before a Claude Code Start).
    leaseHeld: (jobId, attemptId) => engine.connectorLeaseHeld(jobId, attemptId) === true,
    get state() { return state; },
  };
}

// This PC's user and host names, for the personal-data screen only: read into memory, never written, logged or shown.
function osNames() {
  let userName = null;
  try { userName = os.userInfo().username; } catch { userName = null; }
  let hostName = null;
  try { hostName = os.hostname(); } catch { hostName = null; }
  return { userName: typeof userName === 'string' && userName ? userName : null, hostName: typeof hostName === 'string' && hostName ? hostName : null };
}
