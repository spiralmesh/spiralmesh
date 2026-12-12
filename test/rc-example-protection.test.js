import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { IMAGE } from '../src/project-command.js';
import { normalizeDeveloperProject, projectCandidate, runDeveloperChecks, developerSource } from '../src/project-router-v2.js';
import { applySourceEdits } from '../src/adapters/javascript-edit.js';
import { rcExample } from '../src/source-recovery-service.js';
import { setup, fakes, start } from './job_helpers.js';

// The bundled rc example is what customers run. Its protected parser test now also checks existing behavior without a
// custom parser. Two development repairs that passed the earlier 15 assertions used the parser before its default
// was set, so a defaults file crashed with the built-in parser. Through the app's own checker and job path, that kind
// of repair is now blocked by a failed protected check, and complete alternatives stay eligible.
const probe = spawnSync('docker', ['--host', process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock',
  'image', 'inspect', '--format', '{{.Id}}', IMAGE], { encoding: 'utf8', timeout: 5000, windowsHide: true });
const docker = { skip: probe.status === 0 && probe.stdout.trim() === IMAGE ? false : 'Pinned local Docker runner unavailable' };

const { files } = rcExample();
const request = JSON.parse(files['spiralmesh-project.json']).changes[0].request;
const project = normalizeDeveloperProject({ files, request });
const initial = projectCandidate(project);
const importResolve = { path: 'index.js', find: "var join = require('path').join\n", replace: "var join = require('path').join\nvar resolve = require('path').resolve\n" };
const overridePath = { path: 'index.js', find: 'configs.push(parse(fileConfig))', replace: 'configs.push(parse(fileConfig, resolve(file)))' };
const defaultsBlock = "  defaults = (\n      'string' === typeof defaults\n    ? cc.json(defaults) : defaults\n    ) || {}\n";
const repairs = {
  // Chooses the parser first, then parses a defaults file with it and its absolute path (like control D).
  direct: [importResolve, overridePath, { path: 'index.js', find: defaultsBlock + "\n  parse = parse || cc.parse\n",
    replace: "  parse = parse || cc.parse\n  if ('string' === typeof defaults) {\n    var defaultsPath = resolve(defaults)\n    var defaultsText = cc.file(defaultsPath)\n    defaults = defaultsText ? parse(defaultsText, defaultsPath) : null\n  }\n  defaults = defaults || {}\n" }],
  // Routes a defaults file through addConfigFile as the first config without listing it (like control K).
  routing: [importResolve, overridePath, { path: 'index.js', find: defaultsBlock + '\n', replace: '' },
    { path: 'index.js', find: '  var configs = [defaults]\n', replace: '  var configs = []\n' },
    { path: 'index.js', find: '  function addConfigFile (file) {\n    if (configFiles.indexOf(file) >= 0) return\n',
      replace: '  function addConfigFile (file, asDefaults) {\n    if (!asDefaults && configFiles.indexOf(file) >= 0) return\n' },
    { path: 'index.js', find: '      configFiles.push(file)\n    }\n  }\n',
      replace: "      if (!asDefaults) configFiles.push(file)\n    }\n  }\n  if ('string' === typeof defaults) addConfigFile(defaults, true)\n  else configs.push(defaults || {})\n" },
    { path: 'index.js', find: "    join(etc, name + 'rc')].forEach(addConfigFile)\n", replace: "    join(etc, name + 'rc')].forEach(function (file) { addConfigFile(file) })\n" },
    { path: 'index.js', find: "    join(home, '.' + name + 'rc')].forEach(addConfigFile)\n", replace: "    join(home, '.' + name + 'rc')].forEach(function (file) { addConfigFile(file) })\n" }],
  // Parses a defaults file with the parser before `parse = parse || cc.parse` runs (the development repairs' defect).
  parserBeforeDefault: [importResolve, overridePath, { path: 'index.js', find: defaultsBlock,
    replace: "  if ('string' === typeof defaults) {\n    var defaultsPath = resolve(defaults)\n    var defaultsText = cc.file(defaultsPath)\n    defaults = defaultsText ? parse(defaultsText, defaultsPath) : {}\n  } else {\n    defaults = defaults || {}\n  }\n" }],
};
const parserChecks = (execution) => {
  for (const run of execution.executions ?? []) {
    try { const out = JSON.parse(run.stdout); if (out?.checks) return out.checks; } catch { /* other commands print text */ }
  }
  return null;
};

test('the bundled example checks built-in-parser behavior: a repair that uses the parser before its default fails, complete alternatives pass 18 of 18', docker, async () => {
  const unchanged = await runDeveloperChecks(initial, project);
  assert.equal(unchanged.status, 'failed');
  const before = parserChecks(unchanged);
  assert.equal(Object.keys(before).length, 18);
  for (const name of ['built-in parser still loads a defaults file', 'built-in parser still uses object defaults', 'no defaults still returns a configuration'])
    assert.equal(before[name], true, 'existing behavior on the unchanged example: ' + name);
  for (const [label, edits] of Object.entries(repairs)) {
    const execution = await runDeveloperChecks(applySourceEdits(initial, edits, project), project);
    const checks = parserChecks(execution);
    const failing = Object.keys(checks).filter((name) => checks[name] !== true);
    if (label === 'parserBeforeDefault') {
      assert.equal(execution.status, 'failed', label);
      assert.deepEqual(failing, ['built-in parser still loads a defaults file'], label);
    } else {
      assert.equal(execution.status, 'passed', label + ': ' + failing.join(', '));
      assert.equal(Object.keys(checks).length, 18, label);
    }
  }
});

test('in a job, the parser-before-default repair keeps a failed check and is never offered for review, while a complete repair proceeds', docker, async () => {
  for (const [label, edits, expected] of [['parserBeforeDefault', repairs.parserBeforeDefault, 'failed'], ['direct', repairs.direct, 'passed']]) {
    const candidate = applySourceEdits(initial, edits, project);
    const worker = { call: async ({ system }) => {
      const ack = /field must be exactly: ([0-9a-f]+)/.exec(system)[1];
      return { text: JSON.stringify({ ack, candidate }), model: 'stand-in-builder', usage: { inputTokens: 1, outputTokens: 1 } };
    } };
    const { engine } = setup({ workers: { fake: worker } });
    const { b, c } = await fakes(engine);
    const src = developerSource(project);
    const job = await start(engine, b, c, { projectId: 'static-project-repair', project, approvedCheck: { request, command: src.acceptance.command, filesDigest: src.baselineDigest } });
    assert.equal(job.checkRuns[0].status, expected, label);
    assert.equal(job.acceptance, null, label);
    if (expected === 'failed') assert.equal(job.reviews.length, 0, label + ': a red candidate is not reviewed as acceptable');
  }
});
