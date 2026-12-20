#!/usr/bin/env node
// SPIRALMESH Brain Guardian, run on demand (Beta 1 part 3; THE_BRIDGE's Directive 009 item 5; Codex's security review).
//
// Read-only and alarm-only. Without changing anything it checks:
//   1. the Shared Brain store, on a read-only connection: the event chain, the append-only triggers and every record the
//      work reads (src/brain-integrity.js, the same check the Shared Brain runs before every action);
//   2. the plain JSON copy beside it: current, behind the store (stale: the copy is written after each change and can lag
//      after a crash), or different from it (an alarm);
//   3. SPIRALMESH's own files against SHA256SUMS;
//   4. the instruction and settings files that steer the AI windows SPIRALMESH opens, against a baseline the owner records.
// It never repairs and never sends anything. It compares digests and prints labels: no file content, no AI note, no path
// with a person's name. It makes no model call. New work is held by the Shared Brain itself on a mismatch; the Guardian
// only reports, so it never stands in the way of work.
// Not in this build: a schedule, and a fingerprint kept off this PC. Both wait for the owner's yes.
//
// Usage: node bin/brain-guardian.mjs --data-dir <folder> [--record-baseline] [--json]
//   --record-baseline  records the digests of SHA256SUMS and the instruction and settings files, as they are now, in
//                      <folder>/guardian/baseline.json (the only file the Guardian ever writes).
// Exit: 0 no alarm (notices may be printed), 1 alarm, 2 could not check.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { canonical, chainOf, sourceSummary } from '../src/brain.js';
import { brainIntegrity } from '../src/brain-integrity.js';
import { projectMemory } from '../src/project-memory.js';
import { CODEX_WORK_FOLDER } from '../src/connector-setup.js';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_FORMAT = 'spiralmesh-guardian-baseline/1';
const sha = text => createHash('sha256').update(text).digest('hex');

export function fileDigest(file) {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(1 << 20);
    for (let n = readSync(fd, chunk, 0, chunk.length, null); n > 0; n = readSync(fd, chunk, 0, chunk.length, null)) hash.update(chunk.subarray(0, n));
  } finally { closeSync(fd); }
  return hash.digest('hex');
}

// A folder as one digest: every file under it, by relative path and content. A link is recorded as a link, never followed.
function treeDigest(dir) {
  if (!existsSync(dir)) return null;
  const entries = [];
  const walk = (folder, prefix) => {
    for (const name of readdirSync(folder).sort()) {
      const full = path.join(folder, name);
      const rel = prefix ? prefix + '/' + name : name;
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) entries.push(rel + ' link');
      else if (stat.isDirectory()) walk(full, rel);
      else if (stat.isFile()) entries.push(rel + ' ' + fileDigest(full));
    }
  };
  walk(dir, '');
  return sha(entries.join('\n'));
}

// The files that steer the AI work: the Claude Code windows SPIRALMESH opens and the person's own Codex app. Settings can
// hold hooks that run in the Claude window; the instruction files are the ones Directive 009 names; the Codex config is the
// one Tally's 009 commitment names. In Beta 1 SPIRALMESH starts no Codex: Codex runs in the person's own Codex app, with
// the person's own Codex settings, so this digest is a first line of defense, not a second one (Tally's ruling G1). The
// SPIRALMESH Codex folder's config is the one file Team and setup writes in that folder, and it names the program the Codex
// app starts for SPIRALMESH; the folder is found by the setup's own rule, CODEX_WORK_FOLDER in the profile folder
// (src/connector-setup.js connectorPaths). Until the person makes that folder the file is absent, which is no change
// against a baseline recorded then (ruling G2). The Claude window's own folder is created empty by SPIRALMESH, so anything
// that appears there is reported. Digests only: no content is printed, and no sign-in or credential file (such as Codex's
// auth.json) is in this list.
export function instructionTargets({ dataDir, home = os.homedir(), programData = process.env.ProgramData ?? process.env.PROGRAMDATA }) {
  const targets = [
    ['claude-user-settings', 'file', path.join(home, '.claude', 'settings.json')],
    ['claude-user-instructions', 'file', path.join(home, '.claude', 'CLAUDE.md')],
    ['codex-user-config', 'file', path.join(home, '.codex', 'config.toml')],
    ['codex-user-instructions', 'file', path.join(home, '.codex', 'AGENTS.md')],
    ['codex-spiralmesh-folder-config', 'file', path.join(home, CODEX_WORK_FOLDER, '.codex', 'config.toml')],
    ['claude-window-folder', 'tree', path.join(dataDir, 'brain-work-claude')],
  ];
  if (typeof programData === 'string' && path.isAbsolute(programData))
    targets.push(['claude-managed-settings', 'file', path.join(programData, 'ClaudeCode', 'managed-settings.json')]);
  return targets;
}
const digestOf = ([, kind, target]) => (kind === 'tree' ? treeDigest(target) : existsSync(target) ? fileDigest(target) : null);

// The store, read on a read-only connection, and the plain copy beside it compared with the store in the same session.
export function checkStore(dataDir) {
  const file = path.join(dataDir, 'brain', 'brain.sqlite');
  if (!existsSync(file)) return { store: { status: 'missing' }, copy: { status: 'not-checked' } };
  let db;
  try { db = new DatabaseSync(file, { readOnly: true }); } catch { return { store: { status: 'unreadable' }, copy: { status: 'not-checked' } }; }
  try {
    // Interface v1, section 5: the memory rows are checked by the module that wrote them, on this read-only connection.
    // It is handed an event writer that refuses, so it can write nothing here. A store that no build with memory has
    // opened has no such table; then the module cannot be made and there is nothing of it to check.
    let memory = null;
    try {
      memory = projectMemory({ db, sha, canonical, append: () => { throw new Error('READ_ONLY'); },
        fail: (code, status = 409) => Object.assign(new Error(code), { code, status }) });
    } catch { memory = null; }
    const integrity = brainIntegrity({ db, sha, canonical, verifyChain: () => chainOf(db), sourceSummary,
      ...(memory ? { memoryIntegrity: (project, tools) => memory.integrity(project, tools) } : {}) })('*');
    const store = { status: integrity.ok ? 'ok' : 'alarm', events: integrity.chain.events, head: integrity.chain.head ?? null,
      problems: integrity.problems, more: integrity.more };
    let copy;
    try { copy = checkCopy(db, path.join(dataDir, 'brain', 'brain.json')); } catch { copy = { status: 'differs', reason: 'unreadable' }; }
    return { store, copy };
  } catch { return { store: { status: 'unreadable' }, copy: { status: 'not-checked' } }; } finally { db.close(); }
}

// What a plain copy must agree with: for every row the copy's history covers, the fields that never change after the row
// is written. Fields that change later with the work (status, state, a run's goal after a confirmation) are not compared;
// the store's own check covers them. Sections and order are those of exportJson in src/brain.js.
const COPY_TABLES = [
  { section: 'goals', sql: 'SELECT * FROM goals ORDER BY version', anchor: 'event', fields: ['version', 'text', 'at', 'actor', 'event'] },
  { section: 'projects', sql: 'SELECT * FROM projects ORDER BY created_at, id', anchor: 'event', fields: ['id', 'title', 'ask', 'created_at', 'event'] },
  { section: 'plans', sql: 'SELECT * FROM plans ORDER BY project, revision', anchor: 'event',
    fields: ['project', 'revision', 'source', 'sha256', 'at', 'actor', 'event'], canonical: ['body'] },
  { section: 'decisions', sql: 'SELECT * FROM decisions ORDER BY event', anchor: 'event',
    fields: ['id', 'project', 'kind', 'text', 'at', 'actor', 'event'], json: ['receipt'] },
  { section: 'projectSources', sql: 'SELECT * FROM project_sources ORDER BY event', anchor: 'event', fields: ['project', 'sha256', 'at', 'event'],
    canonical: ['body'] },
  { section: 'projectSourceVersions', sql: 'SELECT * FROM project_source_versions ORDER BY event', anchor: 'event',
    fields: ['project', 'version', 'sha256', 'at', 'event'], canonical: ['body'] },
  { section: 'projectFiles', sql: 'SELECT project, position, name, sha256, bytes, at, event FROM project_files ORDER BY event, position', anchor: 'event',
    fields: ['project', 'position', 'name', 'sha256', 'bytes', 'at', 'event'] },
  { section: 'workRuns', sql: 'SELECT * FROM work_runs ORDER BY started_event', anchor: 'started_event',
    fields: ['project', 'plan_revision', 'plan_sha256', 'approval', 'payers', 'started_event'] },
  { section: 'workTasks', sql: 'SELECT t.*, r.started_event AS anchor FROM work_tasks t JOIN work_runs r ON r.project = t.project ORDER BY t.project, t.position',
    anchor: 'anchor', fields: ['project', 'task', 'position', 'role', 'ai'] },
  { section: 'workDispatches', sql: 'SELECT * FROM work_dispatches ORDER BY event', anchor: 'event',
    fields: ['id', 'project', 'task', 'attempt', 'ai', 'route', 'payer', 'at', 'event'] },
  { section: 'workFiles', sql: 'SELECT * FROM work_files ORDER BY event', anchor: 'event',
    fields: ['project', 'task', 'attempt', 'path', 'sha256', 'bytes', 'text', 'ai', 'dispatch', 'delivery', 'verdicts', 'at', 'event'], json: ['ask'] },
  // Interface v1, section 5: the memory rows, as src/project-memory.js exportRows writes them. A field a version does not
  // have (a retraction has no text) is left out of the copy; sources and supersedes are stored as canonical text.
  { section: 'memoryRecords', sql: 'SELECT * FROM memory_records ORDER BY event', anchor: 'event',
    fields: ['project', 'record', 'version', 'kind', 'assertor', 'writtenBy', 'sha256', 'at', 'event'],
    optional: ['statement_type', 'content', 'contentSha256', 'uncertainty'], canonical: ['sources'], canonicalOrNull: ['supersedes'] },
];

// The copy's history must be the store's history, or the start of it, each copied event hashing to its own digest; every
// other section must agree with the store for the rows that history covers. A copy that is only behind is stale.
export function checkCopy(db, file) {
  if (!existsSync(file)) return { status: 'missing' };
  let copy;
  try { copy = JSON.parse(readFileSync(file, 'utf8')); } catch { return { status: 'differs', reason: 'unreadable' }; }
  if (!Array.isArray(copy?.events)) return { status: 'differs', reason: 'no-history' };
  const digests = db.prepare('SELECT seq, sha256 FROM events ORDER BY seq').all();
  if (copy.events.length > digests.length) return { status: 'differs', section: 'events', reason: 'ahead-of-store' };
  let prev = '0'.repeat(64);
  for (const [i, event] of copy.events.entries()) {
    const mine = sha(prev + '\n' + canonical({ seq: event?.seq, at: event?.at, actor: event?.actor, kind: event?.kind, project: event?.project, body: event?.body }));
    if (event?.seq !== digests[i].seq || event.sha256 !== digests[i].sha256 || mine !== digests[i].sha256 || event.prev !== prev)
      return { status: 'differs', section: 'events', at: i + 1 };
    prev = mine;
  }
  const last = copy.events.length ? copy.events.at(-1).seq : 0;
  for (const spec of COPY_TABLES) {
    const rows = copy[spec.section] ?? [];
    let stored;
    try { stored = db.prepare(spec.sql).all().filter(row => row[spec.anchor] <= last); } catch { stored = []; }
    if (!Array.isArray(rows) || rows.length !== stored.length) return { status: 'differs', section: spec.section };
    for (const [i, row] of stored.entries()) {
      const mine = rows[i];
      const same = mine && spec.fields.every(field => mine[field] === row[field]) &&
        (spec.canonical ?? []).every(field => canonical(mine[field] ?? null) === row[field]) &&
        (spec.optional ?? []).every(field => (mine[field] ?? null) === (row[field] ?? null)) &&
        (spec.canonicalOrNull ?? []).every(field => (mine[field] == null ? null : canonical(mine[field])) === (row[field] ?? null)) &&
        (spec.json ?? []).every(field => canonical(mine[field] ?? null) === canonical(JSON.parse(row[field])));
      if (!same) return { status: 'differs', section: spec.section, at: i + 1 };
    }
  }
  const behind = digests.length - copy.events.length;
  return behind ? { status: 'stale', behind } : { status: 'current' };
}

export function checkSoftware(appRoot) {
  const sums = path.join(appRoot, 'SHA256SUMS');
  if (!existsSync(sums)) return { status: 'missing' };
  const changed = [];
  const missing = [];
  let files = 0;
  for (const line of readFileSync(sums, 'utf8').trimEnd().split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match || path.isAbsolute(match[2]) || match[2].includes('\\') || match[2].split('/').some(part => !part || part === '.' || part === '..'))
      return { status: 'unreadable' };
    files += 1;
    const file = path.join(appRoot, match[2]);
    if (!existsSync(file)) missing.push(match[2]);
    else if (fileDigest(file) !== match[1]) changed.push(match[2]);
  }
  return { status: changed.length || missing.length ? 'alarm' : 'ok', files, changed, missing, manifest: fileDigest(sums) };
}

export function readBaseline(dataDir) {
  const file = path.join(dataDir, 'guardian', 'baseline.json');
  if (!existsSync(file)) return null;
  try {
    const baseline = JSON.parse(readFileSync(file, 'utf8'));
    return baseline?.format === BASELINE_FORMAT && baseline.files && typeof baseline.files === 'object' ? baseline : { format: 'unreadable' };
  } catch { return { format: 'unreadable' }; }
}

export function checkInstructions(targets, baseline) {
  if (!baseline) return { status: 'baseline-missing', checked: targets.length };
  if (baseline.format !== BASELINE_FORMAT) return { status: 'alarm', checked: targets.length, changed: [{ label: 'baseline', change: 'unreadable' }] };
  const changed = [];
  const unknown = [];
  for (const target of targets) {
    const [label] = target;
    const now = digestOf(target);
    if (!Object.hasOwn(baseline.files, label)) { unknown.push(label); continue; }
    const was = baseline.files[label];
    if (now !== was) changed.push({ label, change: was === null ? 'added' : now === null ? 'removed' : 'changed' });
  }
  return { status: changed.length ? 'alarm' : 'ok', checked: targets.length, changed, unknown, recordedAt: baseline.recordedAt };
}

export function recordBaseline({ dataDir, appRoot, targets, now = () => new Date().toISOString() }) {
  const software = checkSoftware(appRoot);
  const baseline = { format: BASELINE_FORMAT, recordedAt: now(), software: software.manifest ?? null,
    files: Object.fromEntries(targets.map(target => [target[0], digestOf(target)])) };
  const dir = path.join(dataDir, 'guardian');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'baseline.json');
  writeFileSync(file + '.tmp', JSON.stringify(baseline, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  renameSync(file + '.tmp', file);
  return baseline;
}

export function guard({ dataDir, appRoot = APP_ROOT, home, programData }) {
  const targets = instructionTargets({ dataDir, home, ...(programData === undefined ? {} : { programData }) });
  const { store, copy } = checkStore(dataDir);
  const software = checkSoftware(appRoot);
  const baseline = readBaseline(dataDir);
  const instructions = checkInstructions(targets, baseline);
  if (baseline?.format === BASELINE_FORMAT && baseline.software && software.manifest && baseline.software !== software.manifest) {
    software.status = 'alarm';
    software.manifestChanged = true;
  }
  const alarms = [];
  const notices = [];
  if (store.status === 'alarm') alarms.push('store');
  if (copy.status === 'differs') alarms.push('copy');
  if (software.status === 'alarm') alarms.push('software');
  if (instructions.status === 'alarm') alarms.push('instructions');
  if (copy.status === 'stale') notices.push('copy-stale');
  if (copy.status === 'missing') notices.push('copy-missing');
  if (software.status === 'missing') notices.push('software-baseline-missing');
  if (instructions.status === 'baseline-missing') notices.push('baseline-missing');
  if (instructions.unknown?.length) notices.push('baseline-incomplete');
  const ran = ['ok', 'alarm'].includes(store.status);
  return { format: 'spiralmesh-guardian-report/1', ran, alarms, notices, store, copy, software, instructions };
}

function describe(report) {
  const lines = ['SPIRALMESH Brain Guardian: a read-only check. Nothing was changed, repaired or sent.'];
  const s = report.store;
  lines.push(s.status === 'ok' ? `Shared Brain: ok. ${s.events} events; history fingerprint ${s.head.slice(0, 16)}.`
    : s.status === 'alarm' ? `Shared Brain: ALARM. Records do not match their history: ${s.problems.map(p => [p.area, p.key, p.check].filter(Boolean).join(' ')).join('; ')}` +
      (s.more ? `; and ${s.more} more.` : '.') + ' New work is held by SPIRALMESH until a good copy is restored.'
      : s.status === 'missing' ? 'Shared Brain: not found in this folder.' : 'Shared Brain: could not be read.');
  const c = report.copy;
  if (c.status === 'current') lines.push('Plain copy: matches the store.');
  else if (c.status === 'stale') lines.push(`Plain copy: behind the store by ${c.behind} event(s). It is rewritten after every change, so this can follow a crash; it is not a change to the history.`);
  else if (c.status === 'differs') lines.push('Plain copy: ALARM. It does not match the store' + (c.section ? ` (${c.section})` : '') + '.');
  else if (c.status === 'missing') lines.push('Plain copy: not found.');
  const w = report.software;
  if (w.status === 'ok') lines.push(`SPIRALMESH files: ok. ${w.files} files match SHA256SUMS.`);
  else if (w.status === 'alarm') lines.push('SPIRALMESH files: ALARM. ' + [w.changed?.length ? `${w.changed.length} changed (${w.changed.slice(0, 5).join(', ')})` : '',
    w.missing?.length ? `${w.missing.length} missing (${w.missing.slice(0, 5).join(', ')})` : '', w.manifestChanged ? 'SHA256SUMS changed since the baseline' : '']
    .filter(Boolean).join('; ') + '.');
  else lines.push('SPIRALMESH files: no SHA256SUMS to check against.');
  const i = report.instructions;
  if (i.status === 'ok') lines.push(`AI instruction and settings files: ok. ${i.checked} checked against the baseline recorded ${i.recordedAt}.`);
  else if (i.status === 'alarm') lines.push('AI instruction and settings files: ALARM. ' + i.changed.map(item => item.label + ' ' + item.change).join('; ') + '.');
  else lines.push('AI instruction and settings files: no baseline yet. Record one with --record-baseline when you know they are as you want them.');
  if (i.unknown?.length) lines.push('Not in the baseline yet: ' + i.unknown.join(', ') + '.');
  lines.push(report.alarms.length ? 'Result: ALARM (' + report.alarms.join(', ') + '). Nothing was repaired; keep this copy as it is for whoever looks at it.'
    : report.ran ? 'Result: no alarm.' : 'Result: could not check.');
  return lines.join('\n');
}

async function main() {
  // --app-root, --home and --program-data point the check at other folders (the tests use them); by default it checks this
  // SPIRALMESH folder and the profile it runs under.
  const { values } = parseArgs({ options: { 'data-dir': { type: 'string' }, 'record-baseline': { type: 'boolean' }, json: { type: 'boolean' },
    'app-root': { type: 'string' }, home: { type: 'string' }, 'program-data': { type: 'string' } } });
  const dataDir = values['data-dir'];
  const absolute = value => value === undefined || path.isAbsolute(value);
  if (!dataDir || !path.isAbsolute(dataDir) || !absolute(values['app-root']) || !absolute(values.home) || !absolute(values['program-data'])) {
    console.error('Give the SPIRALMESH data folder as a full path: --data-dir <folder>.');
    process.exitCode = 2;
    return;
  }
  const appRoot = values['app-root'] ?? APP_ROOT;
  const home = values.home;
  const programData = values['program-data'];
  if (values['record-baseline']) {
    const baseline = recordBaseline({ dataDir, appRoot, targets: instructionTargets({ dataDir, home, ...(programData === undefined ? {} : { programData }) }) });
    console.log(`Baseline recorded ${baseline.recordedAt}: SHA256SUMS and ${Object.keys(baseline.files).length} instruction and settings entries, digests only.`);
  }
  const report = guard({ dataDir, appRoot, home, programData });
  console.log(values.json ? JSON.stringify(report, null, 2) : describe(report));
  process.exitCode = report.alarms.length ? 1 : report.ran ? 0 : 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
