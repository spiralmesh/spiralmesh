// The import is inert HTML input. Only the trusted HTML parser and URL resolver run.
// The full original is the patch boundary: an accepted edit may change only identified href values.
import { createHash } from 'node:crypto';
import { readFileSync,readdirSync } from 'node:fs';
import { parse } from './vendor/parse5/lib/index.js';

export const LINK_REQUEST='Make homepage links to included HTML pages work after download. Preserve all other content and links.';
export const LINK_PROFILE='offline-html-links.v1';
const sha=s=>createHash('sha256').update(s).digest('hex');
const utf8Size=s=>Buffer.byteLength(s,'utf8');
const checkDefinitions=[
  {id:'local-destination',label:'Each included page opens from the same folder as the homepage.'},
  {id:'original-homepage',label:'Only the approved link destinations changed in the homepage.'},
  {id:'companion-pages',label:'Every companion page retains its original bytes.'}
];
const docBase='file:///offline-review/downloaded-site/index.html';
const fixedCode=new URL('./vendor/parse5/',import.meta.url);
function parserFiles(dir) {
  return readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1).flatMap(e=>{
    const url=new URL(e.name+(e.isDirectory()?'/':''),dir);
    return e.isDirectory()?parserFiles(url):[[url.href.slice(fixedCode.href.length),sha(readFileSync(url))]];
  });
}
const verifierIdentity=sha(JSON.stringify([
  sha(readFileSync(new URL(import.meta.url))),sha(readFileSync(new URL('./project-router.js',import.meta.url))),...parserFiles(fixedCode)
]));

function parseLinks(html) {
  if (typeof html!=='string'||utf8Size(html)>32768 || !html.isWellFormed()) throw Error('Homepage must fit in 32 KiB of UTF-8.');
  const root=parse(html,{sourceCodeLocationInfo:true,scriptingEnabled:true});
  const nodes=[root], links=[];
  while (nodes.length) {
    const node=nodes.pop();
    if (node.childNodes) for(let i=node.childNodes.length-1;i>=0;i--) nodes.push(node.childNodes[i]);
    if (node.namespaceURI!=='http://www.w3.org/1999/xhtml') continue;
    if (node.tagName==='base') throw Error('Pages with a base URL are outside the local link profile.');
    if (node.tagName!=='a') continue;
    const href=node.attrs.find(a=>a.name==='href');
    if (!href) continue;
    const loc=node.sourceCodeLocation?.attrs?.href;
    if (!loc) throw Error('Every link needs a unique location in the homepage source.');
    links.push({value:href.value,start:loc.startOffset,end:loc.endOffset});
    if (links.length>128) throw Error('The homepage may contain up to 128 links.');
  }
  return links;
}
function localTarget(href,files) {
  const match=/^\/([a-z0-9][a-z0-9-]{0,47})(?:\.html)?([?#][a-zA-Z0-9._~=&%?#-]{1,100})?$/.exec(href);
  const name=match && match[1]+'.html';
  return name && name!=='index.html' && Object.hasOwn(files,name)?name+(match[2]||''):null;
}
function edits(files) {
  const page=files['index.html'];
  return parseLinks(page).flatMap((link,index)=>{
    const target=localTarget(link.value,files);
    if (!target) return [];
    const attr=page.slice(link.start,link.end);
    const match=/^(href\s*=\s*)(["'])([^"']*)\2$/i.exec(attr);
    // Do not replace normalized/encoded text outside the declared grammar.
    if (!match||match[3]!==link.value) throw Error('Use a quoted, literal href for an included page.');
    const start=link.start+match[1].length+1;
    return [{index,start,end:start+link.value.length,from:link.value,target}];
  });
}
export function admitLinks(spec) {
  if (!spec || Object.getPrototypeOf(spec)!==Object.prototype || Object.keys(spec).some(k=>!['request','files'].includes(k)) ||
      spec.request!==LINK_REQUEST || !spec.files || Object.getPrototypeOf(spec.files)!==Object.prototype) throw Error('Choose the offline homepage link change.');
  const names=Object.keys(spec.files).sort();
  if (names.length<2||names.length>12||!names.includes('index.html')||names.some(n=>
    !/^[a-z0-9][a-z0-9-]{0,47}\.html$/.test(n)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(n))) throw Error('Choose a flat folder containing index.html and 1–11 companion .html pages with simple lowercase names.');
  const files={};
  let total=0;
  for(const name of names) {
    const content=spec.files[name];
    if (typeof content!=='string'||!content.isWellFormed()||content.startsWith('\uFEFF')||
      !/^\s*<!doctype html\s*>/i.test(content)||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content)||utf8Size(content)>32768) throw Error('Each page must be a UTF-8 HTML document of at most 32 KiB.');
    total+=utf8Size(content);files[name]=content;
  }
  if (total>65536) throw Error('All pages together must fit in 64 KiB.');
  return {files,request:LINK_REQUEST};
}
export const linkSource=p=>{
  const {files}=admitLinks(p), hashes=Object.fromEntries(Object.entries(files).map(([n,s])=>[n,sha(s)]));
  return {profile:LINK_PROFILE,files:hashes,baselineDigest:sha(JSON.stringify(hashes)),editableFile:'index.html'};
};
export function linkRequirements(p) {
  admitLinks(p);
  return {goal:LINK_REQUEST,criteria:checkDefinitions.map(c=>c.label),checks:checkDefinitions.map(c=>({...c}))};
}
export function linkDefinition(p) {return sha(JSON.stringify({source:linkSource(p),checks:linkRequirements(p),verifierIdentity}));}
export function linkExamples(p) {
  return edits(p.files).map(v=>v.from+' → '+v.target);
}
export function patchLinks(p) {
  const {files}=admitLinks(p);
  let result=files['index.html'];
  for(const edit of edits(files).reverse()) result=result.slice(0,edit.start)+edit.target+result.slice(edit.end);
  return result;
}
export function checkLinks(candidate,p,capture) {
  const {files}=admitLinks(p), started=Date.now();
  const res={status:'blocked',candidateHash:typeof candidate==='string'?sha(candidate):null,definitionDigest:linkDefinition(p),fileHashes:{},
    results:checkDefinitions.map(c=>({...c,status:'blocked',expected:null,actual:null})),invocation:{operation:'parse HTML and resolve anchors against an offline folder',parser:'parse5 6.0.1'},
    environment:{node:process.version,platform:process.platform,arch:process.arch},permissions:{projectCodeExecuted:false,networkRequests:0},
    stdout:'',stderr:'',exitCode:null,signal:null};
  try {
    const original=files['index.html'], required=edits(files), actualLinks=parseLinks(candidate);
    const expectedDest=required.map(e=>new URL(e.target,docBase).href);
    const actualDest=required.map(e=>{try{return new URL(actualLinks[e.index].value,docBase).href;}catch{return null;}});
    // Check preservation independently of the worker: mask only the candidate's approved href values,
    // and compare all surrounding bytes, including quotes, marks, whitespace and original line endings.
    let normalized=candidate;
    for(const e of required.toReversed()){
      const l=actualLinks[e.index]; if(!l) continue;
      const attr=candidate.slice(l.start,l.end);
      const m=/^(href\s*=\s*)(["'])([^"']*)\2$/i.exec(attr);
      if(!m || m[3]!==e.target) continue;
      const start=l.start+m[1].length+1;
      normalized=normalized.slice(0,start)+e.from+normalized.slice(start+m[3].length);
    }
    const site={...files,'index.html':candidate};
    const companions=Object.keys(files).filter(n=>n!=='index.html');
    const observations=[
      [expectedDest,actualDest],
      [sha(original),sha(normalized)],
      [companions.map(n=>[n,sha(files[n])]),companions.map(n=>[n,sha(site[n])])]
    ];
    res.fileHashes=Object.fromEntries(Object.entries(site).map(([n,s])=>[n,sha(s)]));
    res.results=checkDefinitions.map((check,i)=>{
      const [expected,actual]=observations[i],ok=JSON.stringify(expected)===JSON.stringify(actual);
      return {...check,expected,actual,status:ok?'passed':'failed',detail:ok?'Matches the approved imported copy.':check.label};
    });
    res.status=res.results.every(c=>c.status==='passed')?'passed':'failed';res.exitCode=res.status==='passed'?0:1;
    if(typeof capture==='function')capture(site);
  }catch(err){res.reason=err.message;}
  res.elapsedMs=Date.now()-started;
  return res;
}
const escape=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function linkPreview(files){
  const project=admitLinks({files,request:LINK_REQUEST});
  const links=parseLinks(project.files['index.html']).filter(l=>Object.hasOwn(project.files,l.value.split(/[?#]/)[0]));
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'"><title>Downloaded site links</title><h1>Downloaded site links</h1><p>These homepage links open pages in your downloaded folder. Open index.html from the extracted ZIP to use the original site.</p><ul>'+
    links.map(l=>'<li>'+escape(l.value)+'</li>').join('')+'</ul></html>';
}

