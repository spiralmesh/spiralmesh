// Deterministic checks the server runs itself against the exact bytes of a candidate. Their results are
// MEASURED by this process, unlike an AI reviewer's verdict, which is a labeled statement from that AI.
// Nothing here executes candidate text: js_syntax only compiles it (node:vm Script), it never runs it.
// The comparison words match Release Checks (fixed, regressed, still_failing, unchanged, blocked,
// changed_coverage) so a later import can keep one vocabulary.
import vm from 'node:vm';
import { digest } from './canon.js';

export const CHECK_KINDS = Object.freeze(['contains', 'not_contains', 'regex', 'min_chars', 'max_chars', 'json_valid', 'js_syntax']);
const MAX_CHECKS = 20;
const MAX_ARG = 300;
const MAX_CONTENT = 200_000;

export class CheckSpecError extends Error {
  constructor(detail) {
    super('BAD_CHECKS: ' + detail);
    this.code = 'BAD_CHECKS';
  }
}

// Returns a normalized copy. Each check needs a unique id, a known kind and the argument that kind needs.
export function validateChecks(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > MAX_CHECKS) throw new CheckSpecError('a list of at most 20 checks');
  const seen = new Set();
  return list.map((c, i) => {
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new CheckSpecError(`check ${i} is not an object`);
    const id = typeof c.id === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(c.id) ? c.id : `check-${i + 1}`;
    if (seen.has(id)) throw new CheckSpecError(`duplicate id ${id}`);
    seen.add(id);
    if (!CHECK_KINDS.includes(c.kind)) throw new CheckSpecError(`check ${id} kind`);
    const label = typeof c.label === 'string' && c.label.trim() ? c.label.trim().slice(0, 200) : defaultLabel(c);
    let arg = null;
    if (['contains', 'not_contains', 'regex'].includes(c.kind)) {
      if (typeof c.arg !== 'string' || c.arg.length === 0 || c.arg.length > MAX_ARG) throw new CheckSpecError(`check ${id} needs text up to 300 characters`);
      arg = c.arg;
      if (c.kind === 'regex') {
        const flags = typeof c.flags === 'string' ? c.flags : '';
        if (!/^[imsu]{0,4}$/.test(flags)) throw new CheckSpecError(`check ${id} flags`);
        try { new RegExp(arg, flags); } catch { throw new CheckSpecError(`check ${id} pattern`); }
        return { id, kind: c.kind, arg, flags, label };
      }
    } else if (['min_chars', 'max_chars'].includes(c.kind)) {
      if (!Number.isSafeInteger(c.arg) || c.arg < 0 || c.arg > MAX_CONTENT) throw new CheckSpecError(`check ${id} needs a whole number`);
      arg = c.arg;
    }
    return { id, kind: c.kind, arg, flags: null, label };
  });
}

function defaultLabel(c) {
  switch (c.kind) {
    case 'contains': return `Includes "${String(c.arg).slice(0, 60)}"`;
    case 'not_contains': return `Does not include "${String(c.arg).slice(0, 60)}"`;
    case 'regex': return 'Matches the pattern';
    case 'min_chars': return `At least ${c.arg} characters`;
    case 'max_chars': return `At most ${c.arg} characters`;
    case 'json_valid': return 'Is valid JSON';
    case 'js_syntax': return 'JavaScript parses (not run)';
    default: return c.kind;
  }
}

export async function definitionDigest(checks) {
  return digest({ format: 'spiralmesh.checks.v1', checks });
}

// Runs every check on the exact content. A check that cannot be evaluated is "blocked", never "passed".
export function runChecks(checks, content) {
  const results = checks.map((c) => {
    if (typeof content !== 'string') return { id: c.id, kind: c.kind, label: c.label, status: 'blocked', detail: 'no content' };
    if (content.length > MAX_CONTENT) return { id: c.id, kind: c.kind, label: c.label, status: 'blocked', detail: 'content too large to check' };
    try {
      return { id: c.id, kind: c.kind, label: c.label, ...evaluate(c, content) };
    } catch (e) {
      return { id: c.id, kind: c.kind, label: c.label, status: 'blocked', detail: 'check could not run: ' + String(e && e.message).slice(0, 200) };
    }
  });
  const status = results.some((r) => r.status === 'failed') ? 'failed' : results.some((r) => r.status === 'blocked') ? 'blocked' : 'passed';
  return { status, results };
}

function evaluate(c, content) {
  switch (c.kind) {
    case 'contains': return content.includes(c.arg) ? ok('found') : bad('not found');
    case 'not_contains': return content.includes(c.arg) ? bad('found') : ok('absent');
    case 'regex': return new RegExp(c.arg, c.flags || '').test(content) ? ok('matched') : bad('no match');
    case 'min_chars': return content.length >= c.arg ? ok(`${content.length} characters`) : bad(`${content.length} characters`);
    case 'max_chars': return content.length <= c.arg ? ok(`${content.length} characters`) : bad(`${content.length} characters`);
    case 'json_valid':
      try { JSON.parse(content); return ok('parsed'); } catch (e) { return bad('does not parse: ' + String(e.message).slice(0, 160)); }
    case 'js_syntax':
      try { new vm.Script(content, { filename: 'candidate.js' }); return ok('parsed, not run'); } catch (e) { return bad('does not parse: ' + String(e.message).slice(0, 160)); }
    default: return { status: 'blocked', detail: 'unknown kind' };
  }
}

function ok(detail) { return { status: 'passed', detail }; }
function bad(detail) { return { status: 'failed', detail }; }

// Compares two runs of the same definition, in the Release Checks words.
export function compareRuns(before, after) {
  if (!before || !after) return { kind: 'blocked', reason: 'a run is missing' };
  if (before.definitionDigest !== after.definitionDigest) return { kind: 'changed_coverage', reason: 'the check definition changed between runs' };
  if (before.status === 'blocked' || after.status === 'blocked') return { kind: 'blocked', reason: 'a run could not finish every check' };
  if (before.status === 'failed' && after.status === 'passed') return { kind: 'fixed' };
  if (before.status === 'passed' && after.status === 'failed') return { kind: 'regressed' };
  if (after.status === 'failed') return { kind: 'still_failing' };
  return { kind: 'unchanged' };
}
