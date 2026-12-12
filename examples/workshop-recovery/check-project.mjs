// Project-owned, reviewable acceptance command. Reads the workshop as data.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const policy = JSON.parse(readFileSync('spiralmesh-project.json', 'utf8'));
const config = JSON.parse(readFileSync(policy.editableFile, 'utf8'));
const { timeout, max_rounds, ...otherFields } = config;
const variants = { standard: [90, 4], short: [60, 3] };
const variant = process.argv[2];
if (!Object.hasOwn(variants, variant)) throw Error('Unknown workshop change');
const [seconds, rounds] = variants[variant];
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])]));
  return value;
}
const protectedHash = createHash('sha256').update(JSON.stringify(sorted(otherFields))).digest('hex');
const outcomes = [
  [timeout === seconds, `timeout: expected ${seconds}, observed ${timeout}`],
  [max_rounds === rounds, `max_rounds: expected ${rounds}, observed ${max_rounds}`],
  [protectedHash === '87f80764786a88a5a08f3fc8b8afb4f1f666d7891e88ab05b65b145999d15591', 'Original workshop instructions, participants, and other fields'],
];
for (const [pass, label] of outcomes) console.log(`${pass ? 'PASS' : 'FAIL'} ${label}`);
process.exitCode = outcomes.every(([pass]) => pass) ? 0 : 1;
