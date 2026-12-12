import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { LINK_REQUEST, admitLinks, patchLinks, checkLinks, linkExamples, linkPreview } from '../src/offline-links.js';
const page=async name=>readFile(new URL('../examples/fork-kit-pages/'+name,import.meta.url),'utf8');
const files={'index.html':await page('index.html'),'constitution.html':await page('constitution.html')};
const project={files,request:LINK_REQUEST};
test('actual fork kit folder reveals and repairs an offline navigation failure, while preserving unrelated routes',()=>{
  assert.deepEqual(linkExamples(project),['/constitution → constitution.html']);
  assert.equal(checkLinks(files['index.html'],project).status,'failed');
  const fixed=patchLinks(project);
  assert.equal(fixed,files['index.html'].replace('href="/constitution"','href="constitution.html"'));
  const result=checkLinks(fixed,project);
  assert.equal(result.status,'passed');
  assert.equal(result.permissions.projectCodeExecuted,false);
  assert.equal(linkPreview({...files,'index.html':fixed}).includes('/live-sync.js'),false);
});
test('independent page names, quote style and fragments follow the imported structure',()=>{
  const original='<!doctype html><title>Courses</title><!-- <a href="/course">omitted</a> --><main><a HREF = \'/course#times\'>Times</a><a href="/info.html">Info</a><a href="/open">Other</a></main>';
  const p={request:LINK_REQUEST,files:{'course.html':'<!doctype html><p id="times">Times</p>','index.html':original,'info.html':'<!doctype html><p>Info</p>'}};
  const fixed=patchLinks(p);
  assert.equal(fixed,original.replace("'/course#times'","'course.html#times'").replace('href="/info.html"','href="info.html"'));
  assert.equal(checkLinks(fixed,p).status,'passed');
  assert.equal(checkLinks(fixed.replace('>Times</a>','>Changed</a>'),p).status,'failed');
  assert.equal(checkLinks(fixed.replace("'course.html#times'","'/course#times'"),p).status,'failed');
});
test('profile bounds all imported files, validates requested change and refuses alternate base URLs',()=>{
  assert.throws(()=>admitLinks({...project,files:{...files,'a/b.html':files['index.html']}}));
  assert.throws(()=>admitLinks({...project,files:{...files,'large.html':'<!doctype html>'+' '.repeat(32768)}}));
  assert.throws(()=>admitLinks({...project,request:'Other'}));
  assert.throws(()=>linkExamples({...project,files:{...files,'index.html':'<!doctype html><base href="/data/"><a href="/constitution">Read</a>'}}));
});

