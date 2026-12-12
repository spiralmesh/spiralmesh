// Candidate 4, the v1.6 look (THE_BRIDGE's item 2, CSS first) and the Windows font (item 6). This file reads ui/styles.css,
// ui/index.html and src/server.js only; it starts nothing. FONT: the page uses the Windows font and downloads none. WORDS: no
// style rule changes the words the screens show, which the browser journeys read as innerText. DARK: every color has a dark
// value, the same for Windows dark and the dark switch. CONTRAST: words keep 4.5 to 1 in light and in Windows dark, and input
// borders and the focus ring keep 3 to 1.
// COLOR (CASE's rule, Tally's edit after the look's review): amber for what needs the person, On hold and Stopped; red only for
// Stop everything, the danger button, error toasts and real failure lines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const CSS = read('ui/styles.css');

// A small reader for this stylesheet: rules with their selector, the at-rules around them and their declarations, and the
// statement at-rules (such as @import). Comments are dropped first.
function declarations(body) {
  const out = [];
  let depth = 0, quote = null, start = 0;
  for (let i = 0; i <= body.length; i++) {
    const c = body[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if ((c === ';' && depth === 0) || i === body.length) {
      const text = body.slice(start, i).trim();
      start = i + 1;
      if (!text) continue;
      const colon = text.indexOf(':');
      assert.ok(colon > 0, 'a declaration without a name: ' + text);
      out.push({ name: text.slice(0, colon).trim().toLowerCase(), value: text.slice(colon + 1).trim().replace(/\s+/g, ' ') });
    }
  }
  return out;
}
function parse(text) {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const rules = [], statements = [];
  const walk = (s, media) => {
    let i = 0;
    while (i < s.length) {
      while (i < s.length && /\s/.test(s[i])) i++;
      if (i >= s.length) break;
      const brace = s.indexOf('{', i), semi = s.indexOf(';', i);
      if (s[i] === '@' && semi !== -1 && (brace === -1 || semi < brace)) { statements.push(s.slice(i, semi).trim()); i = semi + 1; continue; }
      assert.ok(brace !== -1, 'text outside a rule: ' + s.slice(i, i + 60));
      let depth = 1, j = brace + 1;
      for (; j < s.length && depth; j++) { if (s[j] === '{') depth++; else if (s[j] === '}') depth--; }
      assert.equal(depth, 0, 'unbalanced braces after: ' + s.slice(i, i + 60));
      const prelude = s.slice(i, brace).trim().replace(/\s+/g, ' ');
      const body = s.slice(brace + 1, j - 1);
      if (prelude.startsWith('@')) walk(body, [...media, prelude]);
      else rules.push({ selector: prelude, media, decls: declarations(body) });
      i = j;
    }
  };
  walk(src, []);
  return { rules, statements };
}
const { rules, statements } = parse(CSS);
const find = (selector, media = []) => {
  const found = rules.filter(rule => rule.selector === selector && rule.media.join('|') === media.join('|'));
  assert.equal(found.length, 1, 'one rule for ' + selector + (media.length ? ' in ' + media.join(' ') : ''));
  return found[0];
};
const valueOf = (rule, name) => rule.decls.filter(decl => decl.name === name).map(decl => decl.value);
const LIGHT = find(':root');
const WINDOWS_DARK = find(':root:not([data-theme="light"])', ['@media (prefers-color-scheme: dark)']);
const SWITCH_DARK = find(':root[data-theme="dark"]');
const tokens = rule => {
  const map = {};
  for (const { name, value } of rule.decls.filter(decl => decl.name.startsWith('--'))) {
    assert.equal(Object.hasOwn(map, name), false, name + ' is set once in its block');
    map[name] = value;
  }
  return map;
};

test('v1.6: the page uses the Windows font and downloads no font', () => {
  const light = tokens(LIGHT);
  // THE_BRIDGE's item 6: Segoe UI Variable first, then Segoe UI, ending in a generic family; Consolas for code.
  assert.equal(light['--sans'], '"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif');
  assert.equal(light['--sans-display'], '"Segoe UI Variable Display", "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif');
  assert.equal(light['--mono'], 'Consolas, ui-monospace, SFMono-Regular, Menlo, monospace');
  for (const name of ['--sans', '--sans-display']) {
    const families = light[name].split(',').map(item => item.trim().replace(/^"|"$/g, ''));
    assert.match(families[0], /^Segoe UI Variable /, name);
    assert.deepEqual(families.slice(1, 3), ['Segoe UI Variable', 'Segoe UI'], name);
    assert.equal(families.at(-1), 'sans-serif', name);
  }
  // Body text and headings use the two stacks.
  assert.deepEqual(valueOf(find('html, body'), 'font'), ['1rem/1.55 var(--sans)']);
  assert.deepEqual([valueOf(find('h1, h2, h3'), 'font-family'), valueOf(find('h1, h2, h3'), 'font-weight')], [['var(--sans-display)'], ['600']]);
  // Every other font names a stack by its token, or inherits; no family is named anywhere else.
  const stacks = /^(?:inherit|var\(--(?:sans|sans-display|mono)\))$/;
  for (const rule of rules) {
    for (const { name, value } of rule.decls) {
      if (name === 'font-family') assert.match(value, stacks, rule.selector);
      if (name === 'font' && value !== 'inherit') assert.match(value, /(?:^|\s)var\(--(?:sans|sans-display|mono)\)$/, rule.selector + ' font: ' + value);
    }
  }
  // Nothing is downloaded: no @import, no @font-face, and no url( except a data: URL.
  assert.deepEqual(statements.filter(item => /^@import/i.test(item)), [], 'no @import');
  assert.doesNotMatch(CSS, /@import|@font-face/i);
  assert.deepEqual([...CSS.matchAll(/url\(\s*(['"]?)([^'")\s]*)/gi)].map(m => m[2]).filter(target => !/^data:/i.test(target)), [], 'no url( except data:');
  // No weight above 700: Segoe UI Variable stops at 700, and a heavier weight would fall back to Segoe UI Black.
  const heavy = [];
  for (const rule of rules) {
    for (const { name, value } of rule.decls) {
      const weight = name === 'font-weight' ? value : name === 'font' ? (/(?:^|\s)(\d{3}|bold|bolder|normal|lighter)(?=\s)/.exec(value)?.[1] ?? null) : null;
      if (weight === null) continue;
      if (weight === 'bolder' || (/^\d+$/.test(weight) && Number(weight) > 700)) heavy.push(rule.selector + ' ' + name + ': ' + value);
    }
  }
  assert.deepEqual(heavy, [], 'no font weight above 700');
  // The page links this one stylesheet, and its CSP lets no font load at all.
  const page = read('ui/index.html');
  assert.deepEqual([...page.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]), ['<link rel="stylesheet" href="/styles.css">']);
  assert.doesNotMatch(page, /<style\b|fonts\.g(?:oogleapis|static)/i);
  const csp = /const CSP = "([^"]+)";/.exec(read('src/server.js'))?.[1];
  assert.ok(csp && csp.includes("default-src 'none'") && csp.includes("style-src 'self'"), 'the CSP keeps its default and style sources');
  assert.doesNotMatch(csp, /font-src/);
});

test('v1.6: no style rule changes the words the screens show', () => {
  // The journeys read main's innerText, which follows text-transform, display and visibility. Only the header's brand and the
  // older view's question labels change case, and only [hidden] hides anything.
  const withValue = (name, match) => rules.filter(rule => rule.decls.some(decl => decl.name === name && match(decl.value))).map(rule => rule.selector);
  assert.deepEqual(withValue('text-transform', value => value !== 'none').sort(), ['.brand strong', '.q-t']);
  assert.deepEqual(withValue('display', value => /^none\b/.test(value)), ['[hidden]']);
  assert.deepEqual(withValue('visibility', value => value !== 'visible'), [], 'no visibility: hidden');
  assert.deepEqual(withValue('text-overflow', value => value !== 'clip'), [], 'no word is cut off with an ellipsis');
  assert.deepEqual(rules.filter(rule => rule.decls.some(decl => /line-clamp$/.test(decl.name))).map(rule => rule.selector), [], 'no line clamp');
  // Text drawn by CSS: no ::before or ::after content has letters, except the two badge letters, which stay out of innerText
  // and are aria-hidden in the markup.
  const BADGES = { '.ai-badge[data-ai="claude"]::before': '"CC"', '.ai-badge[data-ai="codex"]::before': '"Cx"' };
  const drawn = [];
  for (const rule of rules) {
    for (const { name, value } of rule.decls) {
      if (name !== 'content') continue;
      const strings = [...value.matchAll(/"([^"]*)"|'([^']*)'/g)].map(m => m[1] ?? m[2]);
      if (strings.some(text => /\p{L}/u.test(text)) && BADGES[rule.selector] !== value) drawn.push(rule.selector + ' content: ' + value);
    }
  }
  assert.deepEqual(drawn, [], 'no words drawn by CSS');
  for (const [selector, value] of Object.entries(BADGES)) assert.deepEqual(valueOf(find(selector), 'content'), [value], selector);
});

test('v1.6: every color has a dark value, the same for Windows dark and the dark switch', () => {
  const light = tokens(LIGHT), windows = tokens(WINDOWS_DARK), toggle = tokens(SWITCH_DARK);
  // The two dark blocks are the same, declaration for declaration.
  assert.deepEqual(SWITCH_DARK.decls, WINDOWS_DARK.decls, 'the dark switch block equals the Windows dark block');
  const colors = Object.keys(light).filter(name => /^#[0-9a-f]{6}$/i.test(light[name]));
  assert.ok(colors.length >= 28, 'the light block sets its colors as #RRGGBB tokens');
  for (const [label, dark] of [['Windows dark', windows], ['the dark switch', toggle]]) {
    assert.deepEqual(colors.filter(name => !/^#[0-9a-f]{6}$/i.test(dark[name] ?? '')), [], 'every light color has a value in ' + label);
    assert.deepEqual(Object.keys(dark).filter(name => !Object.hasOwn(light, name)), [], label + ' sets only tokens the light block has');
    assert.equal(dark['--shadow'], 'none', label + ' has no shadow');
  }
  // The background the browser journeys pin (browser-brain.mjs, check d).
  assert.deepEqual([light['--bg'], windows['--bg']], ['#F7F7F4', '#111418']);
});

// WCAG 2 contrast: relative luminance of each sRGB color.
const luminance = hex => {
  assert.match(hex, /^#[0-9a-f]{6}$/i, hex);
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// Text on its background, each at 4.5 to 1; input borders and the focus ring at 3 to 1 (WCAG 1.4.3 and 1.4.11).
const PAIRS = [
  ['--ink', '--bg', 4.5, 'page text'], ['--ink', '--panel', 4.5, 'card text'], ['--muted', '--bg', 4.5, 'muted text on the page'],
  ['--muted', '--panel', 4.5, 'muted text on a card and the header links'], ['--muted', '--soft', 4.5, 'muted text on a tile, a track stop and Coming'],
  ['--ink', '--soft', 4.5, 'tile numbers and what must be true'], ['--brand', '--panel', 4.5, 'the plan label, links and link buttons'],
  ['--brand-ink', '--brand', 4.5, 'the main button'], ['--brand-ink', '--brand-hover', 4.5, 'the main button under the pointer'],
  ['--tint-ink', '--tint', 4.5, 'the current page and the goal card'], ['--ok', '--ok-pale', 4.5, 'the Done and Finished chip'],
  ['--info', '--info-pale', 4.5, 'the Working chip'], ['--info', '--soft', 4.5, 'the track stop that is working now'],
  ['--warn', '--warn-pale', 4.5, 'the amber chip: Needs you, On hold, Stopped'], ['--warn', '--soft', 4.5, 'the track stop that needs you'],
  ['--ink', '--warn-pale', 4.5, 'the amber card text: the step that needs you'], ['--muted', '--warn-pale', 4.5, 'muted text on the amber card'],
  ['--warn', '--panel', 4.5, 'the Draft, not sent chip and the on-hold line'], ['--bg', '--bad', 4.5, 'the error toast and the danger button'],
  ['--bad', '--panel', 4.5, 'Stop everything and a refused file'], ['--bad', '--bad-pale', 4.5, 'Stop everything under the pointer'],
  ['--bg', '--ink', 4.5, 'the toast'], ['--cc-ink', '--cc-bg', 4.5, 'the CC badge'], ['--cx-ink', '--cx-bg', 4.5, 'the Cx badge'],
  ['--ink', '--info-pale', 4.5, 'the banner and the older pills'],
  ['--input-line', '--panel', 3, 'an input border'], ['--input-line', '--warn-pale', 3, 'an input border on the amber card'],
  ['--focus', '--bg', 3, 'the focus ring on the page'], ['--focus', '--panel', 3, 'the focus ring on a card'],
  ['--focus', '--tint', 3, 'the focus ring on the goal card'], ['--focus', '--warn-pale', 3, 'the focus ring on the amber card'],
];

test('v1.6: words keep a 4.5 to 1 contrast in light and dark', () => {
  assert.ok(PAIRS.filter(([, , min]) => min === 4.5).length >= 14, 'at least 14 text pairs');
  const light = tokens(LIGHT);
  const schemes = { light, 'Windows dark': { ...light, ...tokens(WINDOWS_DARK) } };
  const low = [];
  for (const [scheme, colors] of Object.entries(schemes)) {
    for (const [fg, bg, min, what] of PAIRS) {
      const value = ratio(colors[fg], colors[bg]);
      if (!(value >= min)) low.push(scheme + ': ' + what + ' (' + fg + ' ' + colors[fg] + ' on ' + bg + ' ' + colors[bg] + ') is ' + value.toFixed(2) + ' to 1, under ' + min);
    }
  }
  assert.deepEqual(low, []);
});

// CASE's color rule (look.md A4): amber for what needs the person, On hold and Stopped; red only for Stop everything, the danger
// button, an error toast and a real failure line (in Beta 1 a refused file; the older views keep their failure marks).
test('v1.6: the color rule: amber for Needs you, On hold and Stopped, red only for Stop everything, the danger button, errors and real failures', () => {
  const red = rules.filter(rule => rule.decls.some(decl => decl.value.includes('var(--bad'))).map(rule => rule.selector);
  assert.deepEqual(red, ['.btn.danger', '#stop-all.btn.danger', '#stop-all.btn.danger:hover', '.toast.bad', '.badcard', '.checks li.failed::before',
    '.step.bad', '.timeline li.bad p b', '.brain-file-refused'], 'only these rules use red');
  const colorAndBackground = selector => [valueOf(find(selector), 'color'), valueOf(find(selector), 'background')];
  // The chip that says Needs you, On hold or Stopped (statusChip, workChip and taskChip in ui/app.js), and the older views' pills.
  assert.deepEqual(colorAndBackground('.chip.needs, .chip.stopped'), [['var(--warn)'], ['var(--warn-pale)']]);
  assert.deepEqual(colorAndBackground('.pill.needs_decision, .pill.paused, .pill.draft, .pill.failed, .pill.blocked, .pill.stopped, .pill.unresolved'),
    [['var(--warn)'], ['var(--warn-pale)']]);
  // The cards that need the person: the top line's card, the Needs you card on Home, and the Beta 1 cards that hold a project.
  for (const selector of ['.brain-now-card.needs', '.brain .card.brain-needs.needs', '.brain .card[role="alert"], .brain .card.brain-problems, .brain .card.brain-held'])
    assert.deepEqual(valueOf(find(selector), 'background'), ['var(--warn-pale)'], selector);
  // The progress stops: one that needs the person on the amber line, a stopped one on amber.
  assert.deepEqual(valueOf(find('.brain-stop.needs'), 'border-top-color'), ['var(--warn-line)']);
  assert.deepEqual(valueOf(find('.brain-stop.stopped'), 'border-top-color'), ['var(--warn)']);
});
