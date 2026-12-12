// Trusted project checker, invoked as a fixed command. Only catalog-settings.json is supplied by the builder.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mountCatalog } from './catalog.mjs';

const settingsBytes = readFileSync(new URL('./catalog-settings.json', import.meta.url));
const settings = JSON.parse(settingsBytes);
const index = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const ids = [...index.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);

class FixtureElement extends EventTarget {
  value = '';
  textContent = '';
  children = [];
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  focus() {}
}

const fields = new Map(ids.map(id => [id, new FixtureElement()]));
const doc = {
  getElementById: id => fields.get(id),
  createElement: () => new FixtureElement(),
};
const rows = JSON.parse(readFileSync(new URL('./catalog-items.json', import.meta.url)));
const required = JSON.parse(readFileSync(new URL('./expected-settings.json', import.meta.url)));
mountCatalog(doc, settings, rows);
const query = fields.get('query');
const reset = fields.get('reset');
const summary = fields.get('summary');
const shown = () => fields.get('kits').children.map(row => ({
  title: row.children[0].textContent, description: row.children[1].textContent,
}));
const contents = items => ({
  count: items.length, sha256: createHash('sha256').update(JSON.stringify(items)).digest('hex'),
});
function search(text) {
  query.value = text;
  query.dispatchEvent(new Event('input'));
}
const results = [];
function check(id, expected, actual) {
  results.push({ id, status: JSON.stringify(expected) === JSON.stringify(actual) ? 'passed' : 'failed', expected, actual });
}
// Check the rows actually rendered, including ordering and descriptions. Report only counts and hashes.
const term = rows[0].title.trim().toLowerCase();
search('  ' + term + '  ');
const matches = rows.filter(item => [item.title, item.description].some(value => value.toLowerCase().includes(term)));
check('catalog-search', contents(matches), contents(shown()));
search('x'.repeat(241)); // Longer than every permitted title and description.
check('catalog-empty', { count: 0, message: required.emptyMessage }, { count: shown().length, message: summary.textContent });
reset.dispatchEvent(new Event('click'));
check('catalog-reset',
  { label: required.resetLabel, query: '', items: contents(rows) },
  { label: reset.textContent, query: query.value, items: contents(shown()) }
);

const denied = ['net', 'child', 'worker', 'addons', 'wasi', 'fs.write'];
const permissions = Object.fromEntries(denied.map(name => [name, process.permission.has(name)]));
if (Object.values(permissions).some(Boolean)) throw new Error('Unexpected project checker permission');
console.log(JSON.stringify({
  candidateHash: createHash('sha256').update(settingsBytes).digest('hex'),
  permissions,
  results,
}));
process.exitCode = results.every(result => result.status === 'passed') ? 0 : 1;
