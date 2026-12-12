// Accepted logic is capability-free JavaScript. The parser is a positive grammar, not a text blacklist.
// Only local values, declared fields, three string methods and two pure functions are expressible.
const methods = new Map([['trim', 0], ['toLowerCase', 0], ['includes', 1]]);
const fields = new Set(['id', 'title', 'description', 'category']);
const precedences = new Map([['||', 1], ['&&', 2], ['===', 3], ['!==', 3], ['+', 4]]);
const functionArgs = { matches: ['item', 'query', 'category'], resetFilters: ['query', 'category'] };
const lexical = /(?:\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[A-Za-z_$][A-Za-z_$0-9]*|'(?:[^'\\\r\n]|\\['"\\nrt])*'|"(?:[^"\\\r\n]|\\['"\\nrt])*"|===|!==|&&|\|\||[.:,;!?=+(){}])/gy;
const validVar = /^[a-zA-Z_$][a-zA-Z_$0-9]*$/;
const reserved = new Set(['constructor','__proto__','prototype','arguments','eval','await','yield',
  'function','return','this','new','globalThis','undefined','null','true','false','class','const','var','let',
  'import','export','default','super','if','else','switch','case','catch','try','void','delete','typeof',
  'for','of','while','do','throw','with','break','continue','instanceof','in','debugger','static','async']);

export function validateLogic(source) {
  const fail = () => { throw new Error('Unsupported app.js. Use matches(item, query, category) and resetFilters(query, category) with local consts, returns, comparisons, boolean expressions and string trim/toLowerCase/includes.'); };
  if (typeof source !== 'string' || Buffer.byteLength(source) > 12000 || source.includes('<')) fail();
  const tokens = [];
  lexical.lastIndex = 0;
  while (lexical.lastIndex < source.length) {
    const hit = lexical.exec(source);
    if (!hit) fail();
    if (!/^(?:\s|\/\/|\/\*)/.test(hit[0])) tokens.push(hit[0]);
    if (tokens.length > 1000) fail();
  }
  let at = 0;
  if (tokens.filter(x=>x === '+').length > 4) fail(); // bound string growth, including browser previews
  let depth = 0;
  let vars;
  const peek = () => tokens[at];
  const take = (v) => { if (peek() !== v) fail(); at++; };
  function atom() {
    if (peek() === '!') { at++; expression(5); return; }
    if (peek() === '(') {
      at++; expression(); take(')');
    } else if (peek() === '{') {
      at++; const keys = new Set();
      do {
        const key = tokens[at++];
        if (!['query','category'].includes(key) || keys.has(key)) fail();
        keys.add(key);
        if (peek() === ':') { at++; expression(); }
        else if (!vars.has(key)) fail();
        if (peek() !== ',') break;
        at++;
      } while (true);
      if (keys.size !== 2) fail();
      take('}');
    } else {
      const t = tokens[at++];
      if (!t || !(vars.has(t) || /^['"]/.test(t) || ['false','true'].includes(t))) fail();
    }
    while (peek() === '.') {
      at++;
      const prop = tokens[at++];
      if (methods.has(prop)) {
        take('(');
        if (methods.get(prop)) expression();
        take(')');
      } else if (!fields.has(prop)) fail();
    }
  }
  function expression(min = 0) {
    if (++depth > 64) fail();
    atom();
    while ((precedences.get(peek()) ?? -1) >= min) {
      const p = precedences.get(tokens[at++]);
      expression(p + 1);
    }
    if (min === 0 && peek() === '?') {
      at++; expression(); take(':'); expression();
    }
    depth--;
  }
  const seen = new Set();
  while (at < tokens.length) {
    take('function');
    const name = tokens[at++];
    if (!Object.hasOwn(functionArgs,name) || seen.has(name)) fail();
    seen.add(name);
    const args = functionArgs[name];
    take('(');
    args.forEach((arg,i) => { if (i) take(','); take(arg); });
    take(')'); take('{');
    vars = new Set(args);
    while (peek() === 'const') {
      at++;
      const v = tokens[at++];
      if (!v || !validVar.test(v) || vars.has(v) || reserved.has(v) || vars.size > 16) fail();
      take('='); expression(); take(';'); vars.add(v);
    }
    take('return'); expression(); take(';'); take('}');
  }
  if (seen.size !== 2) fail();
  return source;
}
