import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const bundle = new URL('../examples/club-catalog/', import.meta.url);
const assets = ['index.html', 'catalog.css', 'catalog.mjs', 'catalog-page.mjs'];
const settingsFile = 'catalog-settings.json';
const checkerFile = 'check-project.mjs';
const itemsFile = 'catalog-items.json';
const expectedFile = 'expected-settings.json';
export const CATALOG_FILES = Object.freeze([...assets, settingsFile, itemsFile]);
const starterItems = JSON.parse(await readFile(new URL(itemsFile, bundle), 'utf8'));
export const SAMPLE_LABELS = Object.freeze({ emptyMessage: 'No kits found', resetLabel: 'Show all kits' });
const writeJson = value => JSON.stringify(value, null, 2) + '\n';
const maxBytes = 4096;
const deadlineMs = 5000;
const outputLimit = 16 * 1024;
const heapMiB = 64;
const digest = value => createHash('sha256').update(value).digest('hex');
const restrictions = ['net', 'child', 'worker', 'addons', 'wasi', 'fs.write'];

function plainText(value, limit) {
  return typeof value === 'string' && value.trim() && [...value].length <= limit &&
    value.isWellFormed() && !/[\x00-\x1f\x7f]/u.test(value);
}

export function normalizeCatalog(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) ||
      Object.keys(spec).some(key => !['items', 'emptyMessage', 'resetLabel'].includes(key))) {
    throw Error('Choose catalog items and the two labels before starting.');
  }
  if (!plainText(spec.emptyMessage, 120) || !plainText(spec.resetLabel, 120)) {
    throw Error('Each requested label must contain 1 to 120 printable characters.');
  }
  const rows = Object.hasOwn(spec, 'items') ? spec.items : starterItems;
  if (!Array.isArray(rows) || !rows.length || rows.length > 40) throw Error('Choose 1 to 40 catalog items.');
  const items = rows.map(row => {
    if (!row || typeof row !== 'object' || Object.keys(row).sort().join(',') !== 'description,title' ||
        !plainText(row.title, 100) || !plainText(row.description, 240)) {
      throw Error('Each item needs only a title (1–100 characters) and description (1–240 characters).');
    }
    return { title: row.title, description: row.description };
  });
  if (Buffer.byteLength(JSON.stringify(items)) > 16384) throw Error('The catalog must fit in 16 KiB.');
  return { items, emptyMessage: spec.emptyMessage, resetLabel: spec.resetLabel };
}

export function catalogRequirements(catalog) {
  const { emptyMessage, resetLabel } = catalog;
  const checks = [
    { id: 'catalog-search', label: 'Search finds matching catalog items' },
    { id: 'catalog-empty', label: 'Empty searches say ' + JSON.stringify(emptyMessage) },
    { id: 'catalog-reset', label: JSON.stringify(resetLabel) + ' clears the search and restores every item' },
  ];
  const goal = 'Set the empty search message to ' + JSON.stringify(emptyMessage) +
    ' and the reset button to ' + JSON.stringify(resetLabel) + '.';
  return { goal, criteria: checks.map(check => check.label), checks };
}

export const CATALOG_CHECKS = Object.freeze(catalogRequirements(SAMPLE_LABELS).checks.map(Object.freeze));

export function catalogSource(catalog) {
  return { itemCount: catalog.items.length, itemsSha256: digest(writeJson(catalog.items)),
    emptyMessage: catalog.emptyMessage, resetLabel: catalog.resetLabel };
}

function validate(candidateText) {
  if (typeof candidateText !== 'string' || Buffer.byteLength(candidateText) > maxBytes) {
    throw new Error('Catalog settings must be JSON text of at most 4096 bytes');
  }
  let settings;
  try { settings = JSON.parse(candidateText); } catch { throw new Error('Catalog settings must be valid JSON'); }
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings) ||
      Object.keys(settings).sort().join(',') !== 'emptyMessage,resetLabel') {
    throw new Error('Catalog settings require exactly emptyMessage and resetLabel');
  }
  if (Object.values(settings).some(value => typeof value !== 'string' || !value.trim() ||
      [...value].length > 120 || /[\x00-\x1f\x7f]/u.test(value))) {
    throw new Error('Both catalog labels must be plain text of 1 to 120 characters');
  }
}

async function readTemplates() {
  const sources = await Promise.all([...assets, checkerFile].map(async name =>
    [name, await readFile(new URL(name, bundle), 'utf8')]));
  return Object.fromEntries(sources);
}

function definition(templates, catalog) {
  return digest(JSON.stringify({
    profile: 'spiralmesh.catalog.checks.v2',
    source: catalogSource(catalog), checks: catalogRequirements(catalog).checks,
    files: Object.entries(templates).map(([name, value]) => [name, digest(value)]),
    policy: { deadlineMs, outputLimit, heapMiB, restrictions, fsRead: 'project directory', shell: false },
  }));
}

export async function catalogDefinitionDigest(catalog = normalizeCatalog(SAMPLE_LABELS)) {
  return definition(await readTemplates(), catalog);
}

function publicFiles(candidateText, templates, catalog) {
  validate(candidateText);
  return { ...Object.fromEntries(assets.map(name => [name, templates[name]])), [settingsFile]: candidateText, [itemsFile]: writeJson(catalog.items) };
}

export async function legacyCatalogFiles(candidateText) {
  validate(candidateText);
  const files = {};
  for (const name of assets) files[name] = await readFile(new URL('../club-catalog-0.7.0/' + name, bundle), 'utf8');
  return { ...files, [settingsFile]: candidateText };
}

export async function catalogFiles(candidateText, catalog = normalizeCatalog(SAMPLE_LABELS)) {
  return publicFiles(candidateText, await readTemplates(), catalog);
}

async function writeFiles(files, directory) {
  await Promise.all(Object.entries(files).map(([name, body]) =>
    writeFile(path.join(directory, name), body, { encoding: 'utf8', flag: 'wx', mode: 0o600 })));
}

export async function materializeCatalog(candidateText, directory) {
  const files = await catalogFiles(candidateText);
  await mkdir(directory, { recursive: true });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (await readdir(directory)).length) {
    throw new Error('Choose an empty directory for the catalog export');
  }
  await writeFiles(files, directory);
  return { directory, files: Object.keys(files), candidateHash: digest(candidateText) };
}

function launch(directory) {
  const args = [
    '--permission', '--allow-fs-read=' + directory, '--no-addons',
    '--disable-proto=throw', '--disallow-code-generation-from-strings',
    '--max-old-space-size=' + heapMiB, checkerFile,
  ];
  // Windows needs its installation directory for some runtime services; no keys, user PATH or NODE_OPTIONS.
  const env = process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
  return {
    invocation: { executable: process.execPath, arguments: args, cwd: directory, shell: false },
    environment: { inheritedVariables: Object.keys(env), environmentDigest: digest(JSON.stringify(env)),
      nodeVersion: process.version, timeoutMs: deadlineMs,
      maxOutputBytesPerStream: outputLimit, maxHeapMiB: heapMiB },
    done: new Promise(resolve => {
      execFile(process.execPath, args, {
        cwd: directory, shell: false, env, timeout: deadlineMs, maxBuffer: outputLimit,
        windowsHide: true, encoding: 'utf8', killSignal: 'SIGKILL',
      }, (error, stdout, stderr) => {
        resolve({ stdout: stdout.slice(0, outputLimit), stderr: stderr.slice(0, outputLimit),
          exitCode: error ? (Number.isInteger(error.code) ? error.code : null) : 0,
          signal: error?.signal ?? null, failure: error?.killed ? 'Project checker exceeded its deadline' : error?.message });
      });
    }),
  };
}

export async function runCatalogChecks(candidateText, catalog = normalizeCatalog(SAMPLE_LABELS), capture) {
  const started = Date.now();
  const templates = await readTemplates();
  const { checks } = catalogRequirements(catalog);
  const receipt = {
    status: 'blocked', candidateHash: typeof candidateText === 'string' ? digest(candidateText) : null,
    definitionDigest: definition(templates, catalog), invocation: null, environment: null,
    permissions: null, fileHashes: {}, stdout: '', stderr: '', exitCode: null, signal: null,
    results: checks.map(check => ({ ...check, status: 'blocked', expected: null, actual: null })),
  };
  let directory;
  try {
    const site = publicFiles(candidateText, templates, catalog);
    const files = { ...site, [checkerFile]: templates[checkerFile],
      [expectedFile]: writeJson({ emptyMessage: catalog.emptyMessage, resetLabel: catalog.resetLabel }) };
    if (!process.allowedNodeEnvironmentFlags.has('--allow-net')) {
      throw new Error('The project checker requires Node with network permission controls');
    }
    directory = await mkdtemp(path.join(await realpath(tmpdir()), 'spiralmesh-catalog-'));
    await writeFiles(files, directory);
    const hashes = await Promise.all(Object.keys(files).map(async name =>
      [name, digest(await readFile(path.join(directory, name)))]));
    receipt.fileHashes = Object.fromEntries(hashes);
    for (const [name, hash] of hashes) {
      if (hash !== digest(files[name])) throw new Error('Materialized project hash mismatch');
    }
    const child = launch(directory);
    receipt.invocation = child.invocation;
    receipt.environment = child.environment;
    const run = await child.done;
    Object.assign(receipt, { stdout: run.stdout, stderr: run.stderr, exitCode: run.exitCode, signal: run.signal });
    if (run.exitCode !== 0 && run.exitCode !== 1) throw new Error(run.failure || 'Project checker could not complete');
    let report;
    try { report = JSON.parse(run.stdout); } catch { throw new Error('Project checker returned no valid report'); }
    if (report.candidateHash !== receipt.candidateHash ||
        !restrictions.every(key => report.permissions?.[key] === false) ||
        !Array.isArray(report.results) || report.results.length !== CATALOG_CHECKS.length) {
      throw new Error('Project checker returned inconsistent evidence');
    }
    const results = checks.map((check, index) => {
      const row = report.results[index];
      if (row?.id !== check.id || !Object.hasOwn(row, 'expected') || !Object.hasOwn(row, 'actual') ||
          row.status !== (JSON.stringify(row.expected) === JSON.stringify(row.actual) ? 'passed' : 'failed')) {
        throw new Error('Project checker returned an inconsistent behavior result');
      }
      return { ...check, status: row.status, expected: row.expected, actual: row.actual };
    });
    const passed = results.every(row => row.status === 'passed');
    if (passed !== (run.exitCode === 0)) throw new Error('Project checker exit status disagrees with its report');
    receipt.permissions = { read: directory, write: false, network: false, subprocess: false,
      workers: false, nativeAddons: false, wasi: false, childReadback: report.permissions };
    receipt.results = results;
    receipt.status = passed ? 'passed' : 'failed';
    if (capture) capture(site);
  } catch (error) {
    receipt.reason = error.message;
  } finally {
    if (directory) {
      // mkdtemp returns a fresh immediate child. Verify the resolved target before recursive cleanup.
      const root = await realpath(tmpdir());
      const target = await realpath(directory);
      if (path.dirname(target) !== root || !path.basename(target).startsWith('spiralmesh-catalog-')) {
        throw new Error('Unexpected catalog cleanup target');
      }
      await rm(target, { recursive: true });
    }
  }
  receipt.elapsedMs = Date.now() - started;
  return receipt;
}
