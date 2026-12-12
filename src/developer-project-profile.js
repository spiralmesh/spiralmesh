// Admission boundary for the supported static project. The original bytes are retained as provided.
import { createHash } from 'node:crypto';
import { validateLogic } from './developer-project-grammar.js';

export const FILES = Object.freeze(['index.html', 'style.css', 'items.js', 'app.js', 'ui.js']);
export const REQUESTS = Object.freeze([
  'Search titles and descriptions within the selected category. Reset clears search and category. Preserve all item IDs and data.',
  'Search titles only within the selected category. Reset clears search and category. Preserve all item IDs and data.',
]);
export const sha = value => createHash('sha256').update(value).digest('hex');
const cssLink = '<link rel="stylesheet" href="style.css">';
const scripts = ['items.js','app.js','ui.js'];
const scriptTag = name => '<script defer src="' + name + '"></script>';
const allowedUi = '7dcf9f6370d8494b6db2944bb3602c58a7e9b03eb30ec386e7471f4493a83ee0';
const allowedTags = new Set('html head meta title link body main header h1 h2 p section label input select option button ul footer small script div span'.split(' '));
const voidTags = new Set(['meta','input','link']);
const allowedIds = {query:'input',category:'select',reset:'button',results:'ul',summary:'p'};
const parents = {
  html:[''], head:['html'], body:['html'], title:['head'], meta:['head'], link:['head'],
  main:['body'], header:['body','main','section'], footer:['body','main','section'], script:['body'],
  input:['main','section','div','label'], select:['main','section','div','label'],
  option:['select'], button:['main','section','div'], label:['main','section','div'],
};
const deny = msg => { throw new Error('Unsupported developer project: ' + msg); };
const simple = value => typeof value === 'string' && value.trim() && value.isWellFormed() && !/[<>\x00-\x1f\x7f]/u.test(value);

function validateHtml(html) {
  if (!html.startsWith('<!doctype html>') || /&(?!(?:amp|quot|lt|gt|apos);)/u.test(html)) {
    deny('use a static HTML document with simple text and local assets.');
  }
  const seen = new Set();
  const resources = [];
  const stack = [];
  const counts = new Map();
  const labels = new Set();
  const tags = /<([^<>]+)>|([^<>]+)/gy;
  let position = '<!doctype html>'.length;
  tags.lastIndex = position;
  while (position < html.length) {
    const match = tags.exec(html);
    if (!match) deny('unsupported HTML markup.');
    position = tags.lastIndex;
    if (match[2]) continue;
    const raw = match[1];
    if (raw[0] === '/') {
      if (stack.pop() !== raw.slice(1)) deny('unbalanced HTML elements.');
      continue;
    }
    const head = /^([a-z][a-z0-9]*)([\s\S]*)$/.exec(raw);
    if (!head || !allowedTags.has(head[1])) deny('unsupported HTML element.');
    const tag = head[1];
    const parent = stack.at(-1) ?? '';
    if (!(parents[tag] ?? ['main','header','footer','section','div']).includes(parent)) deny('unsupported HTML nesting.');
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
    if (tag==='body' && !counts.has('head')) deny('the document head must precede its body.');
    if (tag === 'script' || tag === 'link') {
      const allowed = [cssLink,...scripts.map(scriptTag).map(s => s.slice(0, -'</script>'.length))];
      if (!allowed.includes('<' + raw + '>')) deny('only the four documented local asset references are supported.');
      resources.push('<' + raw + '>');
      if (tag === 'script' && !html.startsWith('</script>',position)) deny('inline script is unsupported.');
    } else {
      const attrs = head[2];
      const re = /\s+([a-z][a-z0-9-]*)="([^"&<>]*)"/gy;
      const keys = new Set();
      let end = 0;
      while (end < attrs.length) {
        const a = re.exec(attrs);
        if (!a) deny('use simple quoted attributes.');
        end = re.lastIndex;
        const [,k,v] = a;
        if (keys.has(k)) deny('duplicate HTML attribute.');
        keys.add(k);
        const local =
          (k === 'class' && /^[a-z0-9 -]{1,80}$/i.test(v)) ||
          (k === 'id' && Object.hasOwn(allowedIds,v) && allowedIds[v] === tag) ||
          (tag==='html' && k==='lang' && /^[a-zA-Z-]{2,15}$/.test(v)) ||
          (tag==='meta' && ((k==='charset' && v==='utf-8') || (k==='name' && v==='viewport') ||
            (k==='content' && v==='width=device-width, initial-scale=1'))) ||
          (tag==='label' && k==='for' && ['query','category'].includes(v)) ||
          (tag==='input' && ((k==='type' && v==='search') || (k==='placeholder' && simple(v)))) ||
          (tag==='option' && k==='value' && v==='') ||
          (tag==='button' && k==='type' && v==='button') ||
          (k==='aria-label' && simple(v) && v.length<=100) ||
          (k==='aria-live' && v==='polite') || (k==='role' && v==='status');
        if (!local) deny('unsupported HTML attribute ' + k + '.');
        if (k==='id') {
          if (seen.has(v)) deny('duplicate UI element.');
          seen.add(v);
        }
        if (tag==='label' && k==='for') labels.add(v);
      }
      if (['html','head','body','main','title','input','select','option','button'].includes(tag) && counts.get(tag)>1) {
        deny('use one each of the required structure and filter controls.');
      }
      if (tag==='option' && !keys.has('value')) deny('include the initial empty all-categories option.');
    }
    if (!voidTags.has(tag)) stack.push(tag);
  }
  const expected=[cssLink,...scripts.map(n=>scriptTag(n).slice(0,-'</script>'.length))];
  if (stack.length || !['html','head','body','main','title','option'].every(t=>counts.get(t)===1) ||
      labels.size!==2 || JSON.stringify(resources)!==JSON.stringify(expected) || seen.size!==Object.keys(allowedIds).length) {
    deny('use one stylesheet and items.js, app.js, ui.js in order, with the five required controls.');
  }
}

function validateCss(css) {
  // No @ rules, escapes, functions, URLs, pseudo-selectors, positioning or unbounded CSS content.
  const rule = /\s*([a-zA-Z0-9.#, -]+)\s*\{([^{}]*)\}/gy;
  const props = new Set(('margin margin-top margin-bottom padding padding-top padding-bottom background background-color color '+
    'font-family font-size font-weight font line-height max-width width border border-bottom border-radius list-style display gap').split(' '));
  let last = 0;
  while (last < css.trimEnd().length) {
    const item = rule.exec(css);
    if (!item) deny('CSS must use basic local selectors and values; remote resources and functions are unsupported.');
    for (const decl of item[2].split(';').map(v=>v.trim()).filter(Boolean)) {
      const pair = /^([a-z-]+)\s*:\s*([a-zA-Z0-9#.,% -]+)$/.exec(decl);
      if (!pair || !props.has(pair[1]) || pair[2].length > 100) deny('unsupported CSS declaration.');
      if (pair[1]==='display' && !['block','inline','inline-block','grid','flex'].includes(pair[2].trim())) deny('unsupported display mode.');
    }
    last = rule.lastIndex;
  }
}

export function itemsFromFile(text) {
  const match = /^const CATALOG_ITEMS = (\[[\s\S]*\]);\s*$/u.exec(text);
  if (!match || text.includes('<')) deny('items.js must contain one JSON array declaration.');
  let rows;
  try { rows=JSON.parse(match[1]); } catch { deny('invalid JSON rows in items.js.'); }
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 80) deny('provide 2–80 records.');
  const ids=new Set(), categories=new Set();
  for (const row of rows) {
    if (!row || Object.keys(row).sort().join(',')!=='category,description,id,title' ||
      !Object.values(row).every(value=>simple(value)) || !/^[\w.-]{1,48}$/.test(row.id) ||
      row.title.length>100 || row.description.length>320 || row.category.length>80 || ids.has(row.id)) {
      deny('each row needs a unique ID, title, description and category within the field limits.');
    }
    ids.add(row.id); categories.add(row.category);
  }
  if (categories.size<2) deny('the project needs at least two categories to verify filtered searches.');
  return rows;
}

export function admit(spec) {
  if (!spec || typeof spec!=='object' || Array.isArray(spec) ||
      Object.keys(spec).some(k=>!['files','request'].includes(k))) deny('unexpected project fields.');
  const {files,request=REQUESTS[0]}=spec;
  if (!REQUESTS.includes(request)) deny('choose a supported search and reset change.');
  if (!files || typeof files!=='object' || Array.isArray(files) ||
      Object.keys(files).sort().join(',') !== [...FILES].sort().join(',')) deny('select exactly index.html, style.css, app.js, ui.js and items.js.');
  let total=0;
  for (const n of FILES) {
    const s=files[n];
    if (typeof s==='string' && s.startsWith('\uFEFF')) deny('save UTF-8 without a byte-order mark: '+n+'.');
    if (typeof s!=='string' || !s.isWellFormed() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(s) ||
        Buffer.byteLength(s) > 32768) deny('each file must be plain UTF-8, maximum 32 KiB.');
    total+=Buffer.byteLength(s);
  }
  if (total>65536) deny('the project must fit in 64 KiB.');
  validateHtml(files['index.html']); validateCss(files['style.css']); itemsFromFile(files['items.js']);
  validateLogic(files['app.js']);
  if (sha(files['ui.js'].replace(/\r\n/g,'\n')) !== allowedUi) deny('this release supports the supplied event wiring in ui.js.');
  return {files:Object.fromEntries(FILES.map(n=>[n,files[n]])),request};
}

export function composePreview(input) {
  const {files}=admit({files:input});
  const b64 = str=>createHash('sha256').update(str.replace(/\r\n?/g,'\n')).digest('base64');
  const css=files['style.css'];
  const scriptSources=scripts.map(n=>"'sha256-"+b64(files[n])+"'");
  const policy="default-src 'none'; script-src "+scriptSources.join(' ')+"; style-src 'sha256-"+b64(css)+
    "'; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none';";
  // Replace asset tags in a single pass so literal project text is never reinterpreted as a placeholder.
  const deferred=scripts.map(n=>'<script>'+files[n]+'</script>').join('\n');
  return files['index.html'].replace(/<head(?:\s[^>]*)?>|<link rel="stylesheet" href="style\.css">|<script defer src="(?:items|app|ui)\.js"><\/script>|<\/body>/g,
    tag=>tag.startsWith('<head')?tag+'<meta http-equiv="Content-Security-Policy" content="'+policy+'">':
      tag===cssLink?'<style>'+css+'</style>':tag==='</body>'?deferred+tag:'');
}
