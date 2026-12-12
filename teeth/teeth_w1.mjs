// Teeth check for W1 (round 2): break one rule at a time on a scratch copy; the tests must fail for every
// mutant. An unchanged control must pass first, and every anchor must appear exactly once.
// Scratch copies are made writable, so this runs from a read-only frozen copy too (rules review, check 001).
// Usage: node teeth/teeth_w1.mjs
import { chmodSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TESTS = ['test/acceptance.test.js', 'test/units.test.js', 'test/round2.test.js'];

const S = 'spine.js';
const MUTANTS = [
  ['control', null, null, null],
  // who is calling
  ['caller label taken as a person', S, 'res = await this.personVerifier.verify(ctx);', 'res = ctx && ctx.personId ? { ok: true, personId: ctx.personId } : await this.personVerifier.verify(ctx);'],
  ['app taken from the request body', S, 'const app = await this.#verifiedApp(actor.ctx);', "const app = typeof actor.app === 'string' ? actor.app : await this.#verifiedApp(actor.ctx);"],
  ['approver list not checked for decisions', S, "    if (!run.approvers.includes(pid)) refuse('NOT_AN_APPROVER');\n    return pid;", '    return pid;'],
  ['approver list not checked for members', S, "      if (!run.approvers.includes(pid)) refuse('NOT_AN_APPROVER');\n      return { kind: 'person', id: pid };", "      return { kind: 'person', id: pid };"],
  ['receipt without membership', S, '  async receipt(runId, actor) {\n    const run = this.#run(runId);\n    await this.#member(run, actor);\n', '  async receipt(runId, actor) {\n    const run = this.#run(runId);\n'],
  ['ingest without membership', S, '    await this.#member(run, actor);\n    if (!item ||', '    if (!item ||'],
  // approvals
  ['consequential step runs without approval', S, "const approval = c.consequential ? this.#takeApproval(run, 'step:' + step.id, sd) : null;", 'const approval = null;'],
  ['used approval accepted again', S, "const ok = list.find((a) => a.state === 'granted' && a.digest === sd && now < a.expiresAt);", "const ok = list.find((a) => (a.state === 'granted' || a.state === 'used') && a.digest === sd && now < a.expiresAt);"],
  ['approval not bound to the revision', S, "const ok = list.find((a) => a.state === 'granted' && a.digest === sd && now < a.expiresAt);", "const ok = list.find((a) => a.state === 'granted' && now < a.expiresAt);"],
  ['approval never expires', S, "const ok = list.find((a) => a.state === 'granted' && a.digest === sd && now < a.expiresAt);", "const ok = list.find((a) => a.state === 'granted' && a.digest === sd);"],
  ['grant ignores a changed target', S, "    if (t.digest !== a.digest) refuse('APPROVAL_STALE');\n", ''],
  ['refusal does not stand', S, "    if (run.refusals.some((r) => r.key === key && r.substance === t.substance)) refuse('REFUSAL_STANDS');\n", ''],
  ['refusal does not void overlapping requests', S, "      if (o !== a && o.key === a.key && o.substance === a.substance && (o.state === 'pending' || o.state === 'granted')) {", '      if (false) {'],
  ['refusal cannot revoke an unused grant', S, "    if (a.state !== 'pending' && a.state !== 'granted') refuse('APPROVAL_NOT_PENDING');\n    const now = this.clock();\n    a.state = 'refused';", "    if (a.state !== 'pending') refuse('APPROVAL_NOT_PENDING');\n    const now = this.clock();\n    a.state = 'refused';"],
  ['refusal matched on the title too', S, 'return { run: run.id, id: step.id, action: step.action, input: step.input, assignedSeat: step.assignedSeat };', 'return { run: run.id, id: step.id, title: step.title, action: step.action, input: step.input, assignedSeat: step.assignedSeat };'],
  ['plan and step targets not typed', S, "    if (target && target.type === 'step' && typeof target.stepId === 'string') return 'step:' + target.stepId;", "    if (target && target.type === 'step' && typeof target.stepId === 'string') return target.stepId;"],
  ['steps run before the plan is approved', S, "    if (run.state === 'draft' && !allowDraft) refuse('PLAN_NOT_APPROVED');\n", ''],
  // revisions, edits and races
  ['agent edits after plan approval', S, "    if (run.state !== 'draft' && by.kind !== 'person') refuse('EDIT_NEEDS_PERSON');\n    const step = this.#step(run, stepId);\n    if (step.status !== 'pending') refuse('STEP_NOT_PENDING');\n    const p = plainCopy", "    const step = this.#step(run, stepId);\n    if (step.status !== 'pending') refuse('STEP_NOT_PENDING');\n    const p = plainCopy"],
  ['agent reassigns after plan approval', S, "    if (run.state !== 'draft' && by.kind !== 'person') refuse('EDIT_NEEDS_PERSON');\n    const step = this.#step(run, stepId);\n    if (step.status !== 'pending') refuse('STEP_NOT_PENDING');\n    this.#checkAssign", "    const step = this.#step(run, stepId);\n    if (step.status !== 'pending') refuse('STEP_NOT_PENDING');\n    this.#checkAssign"],
  ['patch may carry any field', S, "    exactKeys(p, ['title', 'input'], 'BAD_STEP', 'patch');\n", ''],
  ['plan step may carry any field', S, "      exactKeys(s, ['id', 'title', 'action', 'input', 'assignedSeat'], 'BAD_STEP', 'step');\n", ''],
  // Round 2's survivor: the seat in the snapshot and the revision bump on reassignment back each other up, so
  // removing one alone changes nothing a test can see. This mutant removes both.
  ['seat neither in the approved revision nor in the revision count', S, [
    ['input: step.input, assignedSeat: step.assignedSeat, toolPin }', 'input: step.input, toolPin }'],
    ['    step.assignedSeat = seatId;\n    step.rev += 1;', '    step.assignedSeat = seatId;'],
  ], null],
  ['tool version not in the approved revision', S, "const toolPin = a.kind === 'tool_call' ? run.toolPins[a.tool] ?? null : null;", 'const toolPin = null;'],
  ['no status re-check after the awaits', S, "    if (run.state === 'held') refuse('RUN_HELD');\n    if (step.status !== 'pending') refuse('STEP_NOT_PENDING');\n    if (step.rev !== snap.rev) refuse('STEP_CHANGED');", "    if (run.state === 'held') refuse('RUN_HELD');\n    if (step.rev !== snap.rev) refuse('STEP_CHANGED');"],
  ['no revision re-check after the awaits', S, "    if (step.rev !== snap.rev) refuse('STEP_CHANGED');\n", ''],
  ['no tool pin re-check after the awaits', S, "    if (action.kind === 'tool_call' && run.toolPins[action.tool] !== snap.toolPin) refuse('STEP_CHANGED', 'tool re-pinned');\n", ''],
  ['no seat re-check after the awaits', S, "    if (step.assignedSeat !== by.seatId) refuse('NOT_ASSIGNED_SEAT');\n", ''],
  ['attempt key not per attempt', S, 'step.attemptKey = `${run.id}:${step.id}:${step.attempt}`;', 'step.attemptKey = `${run.id}:${step.id}`;'],
  // builder and checker
  ['builder may check its own step', S, "      if (by.seatId === builder.seatId) refuse('SAME_SEAT_BUILDER_CHECKER');\n", ''],
  ['same app counts as independent', S, "      if (by.app === builder.app) refuse('CHECKER_NOT_INDEPENDENT', 'same app as the builder');\n", ''],
  ['check without a real evidence digest', S, "    if (typeof review.evidenceDigest !== 'string' || !HEX64.test(review.evidenceDigest)) refuse('BAD_CHECK', 'evidenceDigest');\n", ''],
  ['check of other evidence accepted', S, "    if (review.evidenceDigest !== step.evidenceDigest) refuse('CHECK_WRONG_EVIDENCE');\n", ''],
  ['close without a check', S, 'const last = [...s.checks].reverse().find((c) => c.evidenceDigest === s.evidenceDigest);', "const last = { verdict: 'pass' };"],
  ['close over a failed check', S, "      if (last.verdict !== 'pass') refuse('CLOSE_WITH_FAILED_CHECK', s.id);\n", ''],
  // the brake and stop
  ['brake does not stop steps', S, "    if (run.state === 'stopped') refuse('RUN_STOPPED');\n    if (run.state === 'closed') refuse('RUN_CLOSED');\n    if (run.state === 'draft'", "    if (run.state === 'closed') refuse('RUN_CLOSED');\n    if (run.state === 'draft'"],
  ['brake lists reversible work as committed', S, '(this.#action(s).reversible ? lists.reversible : lists.committed).push(s.id);', 'lists.committed.push(s.id);'],
  ['brake lists undispatched work as unobserved', S, "else if (s.status === 'pending' || (s.status === 'running' && s.phase === 'starting')) lists.pending.push(s.id);", "else if (s.status === 'pending') lists.pending.push(s.id);"],
  ['brake leaves approvals usable', S, "      if (a.state === 'pending' || a.state === 'granted') {", '      if (false) {'],
  ['no stop check right before dispatch', S, "    if (run.state === 'stopped') {\n      step.status = 'not_dispatched';", "    if (false) {\n      step.status = 'not_dispatched';"],
  ['reservation kept when not dispatched', S, '      if (reserved) {\n        run.budget.usedCalls -= 1;', '      if (false) {\n        run.budget.usedCalls -= 1;'],
  ['tool re-pin can reopen a stopped run', S, '    // Stop is terminal: re-check after the awaits before changing anything.\n    this.#live(run);\n', '    // Stop is terminal: re-check after the awaits before changing anything.\n'],
  ['uncertain effect treated as a plain failure', S, "      step.status = 'uncertain';\n      this.#hold(run, { reason: 'UNCERTAIN_EFFECT', stepId });", "      step.status = 'failed';"],
  ['uncertain effect not held', S, "      step.status = 'uncertain';\n      this.#hold(run, { reason: 'UNCERTAIN_EFFECT', stepId });", "      step.status = 'uncertain';"],
  // dissent and labels
  ['close drops dissent', S, "    run.state = 'closed';\n", "    run.state = 'closed';\n    run.dissents = [];\n"],
  ['unlabeled claim accepted', 'labels.js', "    if (typeof c.label !== 'string' || !LABELS.includes(c.label)) refuse('UNLABELED_CLAIM', `claim ${i}`);\n", ''],
  ['labels matched loosely', 'labels.js', '!LABELS.includes(c.label)', '!LABELS.includes(c.label.trim().toUpperCase())'],
  ['claim without source accepted', 'labels.js', "    if (typeof c.source !== 'string' || c.source.trim() === '' || c.source.length > 1000) refuse('CLAIM_WITHOUT_SOURCE', `claim ${i}`);\n", ''],
  ['handoff skips the claim check', S, '    checkClaims(p.claims);\n', ''],
  // seats and tools
  ['seat tools not checked', S, "if (a.kind !== 'note' && !seat.tools.includes(need)) refuse('SEAT_LACKS_TOOL', `${seatId} lacks ${need}`);", ''],
  ['same-app seats shown as distinguishable', S, 'distinguishable: byApp[s.app] === 1,', 'distinguishable: true,'],
  ['changed tool not held', S, 'if (action.kind === \'tool_call\' && seen !== run.toolPins[action.tool]) {', 'if (false) {'],
  ['tool release takes any definition', S, "    if (d !== hold.seen) refuse('TOOL_NOT_REVIEWED');\n", ''],
  // the ledger
  ['ledger hash not checked', 'ledger.js', "    if (actual !== hash) return { ok: false, brokenSeq: e.seq, reason: 'HASH' };\n", ''],
  ['ledger link not checked', 'ledger.js', "    if (e.prev !== prev) return { ok: false, brokenSeq: e.seq, reason: 'PREV' };\n", ''],
  ['ledger anchor count not checked', 'ledger.js', "    if (anchor.count !== entries.length) return { ok: false, brokenSeq: entries.length + 1, reason: 'COUNT' };\n", ''],
  // caps and spend
  ['call cap not checked', S, "      if (b.usedCalls + 1 > b.maxCalls) refuse('CAP_REACHED', 'calls');\n", ''],
  ['spend cap not checked', S, "      if (b.usedSpendMicros + bound > b.maxSpendMicros) refuse('CAP_REACHED', 'spend');\n", ''],
  ['spend not reserved before the call', S, '      b.usedSpendMicros += bound;\n', ''],
  ['bound ignores the input', S, 'return (utf8Bytes(input.prompt) + action.inputOverheadBytes) * action.inputMicrosPerByte + action.maxOutputTokens * action.outputMicrosPerToken;', 'return action.maxOutputTokens * action.outputMicrosPerToken;'],
  ['executor not told the input limit', S, 'maxInputBytes: utf8Bytes(snap.input.prompt) + action.inputOverheadBytes, ', ''],
  ['overrun not held', S, "          this.#hold(run, { reason: 'SPEND_OVERRUN', stepId, reserved, charged: cost });\n", ''],
  // text is data, and it is flagged
  ['memory text not scanned', S, 'const patterns = this.#flag(run, `${item.source}:${item.ref}`, item.text);', 'const patterns = [];'],
  ['tool descriptions not scanned at creation', S, "      this.#flag(run, 'tool:' + t, JSON.stringify(def));\n", ''],
  // risk and digests
  ['unknown effect treated as safe', 'risk.js', '        items.add(7);\n        unknown.push(String(e));', '        unknown.push(String(e));'],
  ['undefined dropped from digests', 'canon.js', 'for (const k of Object.keys(v).sort()) out[k] = normalize(v[k]);', 'for (const k of Object.keys(v).sort()) if (v[k] !== undefined) out[k] = normalize(v[k]);'],
];

function makeWritable(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    chmodSync(p, st.isDirectory() ? 0o755 : 0o644);
    if (st.isDirectory()) makeWritable(p);
  }
}

function runTests(dir) {
  const r = spawnSync(process.execPath, ['--test', ...TESTS], { cwd: dir, encoding: 'utf8', timeout: 180000 });
  return r.status;
}

const results = [];
for (const [name, file, before, after] of MUTANTS) {
  const dir = mkdtempSync(join(tmpdir(), 'teeth-w1-'));
  try {
    cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true });
    cpSync(join(ROOT, 'test'), join(dir, 'test'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), readFileSync(join(ROOT, 'package.json')));
    makeWritable(dir);
    if (file) {
      const p = join(dir, 'src', file);
      let t = readFileSync(p, 'utf8');
      // a mutant is one [before, after] pair, or a list of pairs applied together (for guards that back each other up)
      const pairs = Array.isArray(before) ? before : [[before, after]];
      for (const [b, a] of pairs) {
        const n = t.split(b).length - 1;
        if (n !== 1) {
          console.log(`ANCHOR NOT UNIQUE (${n}): ${name}`);
          process.exit(2);
        }
        t = t.replace(b, () => a);
      }
      writeFileSync(p, t);
    }
    const code = runTests(dir);
    const failed = code !== 0;
    results.push([name, failed]);
    console.log(`${name}: exit ${code} -> ${file ? (failed ? 'caught' : 'NOT CAUGHT') : failed ? 'CONTROL FAILED' : 'control passes'}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const control = results[0][1] === false;
const caught = results.slice(1).filter(([, f]) => f).length;
const total = results.length - 1;
console.log(`TEETH ${control && caught === total ? 'PASS' : 'FAIL'}: control ${control ? 'passes' : 'FAILS'}, ${caught}/${total} mutants caught`);
process.exit(control && caught === total ? 0 : 1);
