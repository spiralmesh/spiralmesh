'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const rc = require('..')

const originalDirectory = process.cwd()
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-parser-path-'))
const name = 'spiralmeshfixture' + process.pid
const defaults = path.join('settings', 'defaults.json')
const override = '.' + name + 'rc'
const defaultText = '{ "source": "defaults", "defaultOnly": 1, "priority": "default" }\n'
const overrideText = '{ "source": "override", "overrideOnly": 2, "priority": "override" }\n'
const checks = {}
const observations = {}

function checkTwoFileParser(label, name, argv) {
  const calls = []
  function parser(text, filename) {
    calls.push({ text, filename: filename === undefined ? null : filename })
    const parsed = JSON.parse(text)
    parsed[parsed.source + 'Parsed'] = true
    return parsed
  }
  const config = rc(name, defaults, argv, parser)
  const expected = [
    { text: defaultText, filename: path.resolve(defaults) },
    { text: overrideText, filename: path.resolve(override) }
  ]
  observations[label] = calls
  checks[label + ' default text and absolute path'] =
    calls.length > 0 && calls[0].text === expected[0].text && calls[0].filename === expected[0].filename
  checks[label + ' override text and absolute path'] =
    calls.some(call => call.text === expected[1].text && call.filename === expected[1].filename)
  checks[label + ' parses exactly both files in precedence order'] =
    calls.length === 2 && calls[0].text === defaultText && calls[1].text === overrideText
  checks[label + ' uses custom parser results for both files'] =
    config.defaultsParsed === true && config.overrideParsed === true
  checks[label + ' preserves defaults and override precedence'] =
    config.defaultOnly === 1 && config.overrideOnly === 2 && config.priority === 'override'
}

try {
  process.chdir(scratch)
  fs.mkdirSync('settings')
  fs.writeFileSync(defaults, defaultText)
  fs.writeFileSync(override, overrideText)

  checkTwoFileParser('project discovery', name, {})
  checkTwoFileParser('relative config argument', name + 'explicit', { config: override })

  // This is the established one-argument API with ordinary object defaults.
  const legacy = rc(name, { keep: 7, priority: 'default' }, {}, function parse(text) {
    return { transformed: JSON.parse(text).source.toUpperCase(), priority: 'override' }
  })
  checks['existing one-argument parser'] =
    legacy.keep === 7 && legacy.transformed === 'OVERRIDE' && legacy.priority === 'override'

  fs.writeFileSync('existing.ini', '_file=owner-value\nmode=live\n')
  fs.writeFileSync('absent.ini', 'mode=live\n')
  const existing = rc(name + 'existingini', {}, { config: 'existing.ini' })
  const absent = rc(name + 'absentini', {}, { config: 'absent.ini' })
  checks['built-in INI preserves existing _file'] = existing._file === 'owner-value'
  checks['built-in INI leaves absent _file absent'] = !Object.hasOwn(absent, '_file')
  checks['relative explicit config retains returned path spelling'] =
    existing.config === 'existing.ini' && existing.configs.includes('existing.ini')

  let nonString
  try { nonString = rc(name + 'nonstring', { mode: 'default' }, { config: 7 }) }
  catch (error) { observations.nonStringConfig = error.code }
  checks['legacy non-string explicit config is ignored'] = nonString?.mode === 'default'

  // Existing behavior without a custom parser must survive a repair: a defaults file still loads with the built-in
  // parser, object defaults are still used, and no defaults still gives a configuration. A crash fails the check.
  function builtIn(label, run) {
    try { checks[label] = run() === true }
    catch (error) { checks[label] = false; observations[label] = error.name + ': ' + error.message }
  }
  builtIn('built-in parser still loads a defaults file', () => rc(name + 'builtindefaults', defaults, {}).defaultOnly === 1)
  builtIn('built-in parser still uses object defaults', () => rc(name + 'builtinobject', { fromObject: 3 }, {}).fromObject === 3)
  builtIn('no defaults still returns a configuration', () => {
    const config = rc(name + 'builtinnone', undefined, {})
    return config !== null && typeof config === 'object'
  })

  console.log(JSON.stringify({ checks, observations }, null, 2))
  assert.deepEqual(Object.keys(checks).filter(key => !checks[key]), [],
    'Public parser contract failed. See individual checks and calls above.')
} finally {
  process.chdir(originalDirectory)
  fs.rmSync(scratch, { recursive: true, force: true })
}
