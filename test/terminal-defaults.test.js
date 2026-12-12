import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { setup, PERSON } from './job_helpers.js';

test('terminal drafts offer 30 minutes, honor explicit limits and preserve the other route defaults', async () => {
  const { engine } = setup();
  const checker = await engine.addConnection(PERSON, { kind:'fake', label:'Stand-in checker', persona:'checker' });
  async function draft(builder, caps) {
    const { job } = await engine.createJob(PERSON, {goal:'Describe the project', builder:builder.id, checker:checker.id, caps});
    return engine.view(job.id).limits.maxMinutes;
  }
  for (const label of ['Claude Code terminal (MCP)', 'Codex terminal (MCP)', 'Grok Build terminal (MCP)']) {
    const builder = await engine.addConnection(PERSON, {kind:'manual', label});
    assert.equal(await draft(builder),30, label);
    assert.equal(await draft(builder,{maxMinutes:5}),5, label);
  }
  const paste = await engine.addConnection(PERSON, {kind:'manual', label:'My Claude chat (manual)'});
  assert.equal(await draft(paste),60);
});

test('project builder changes suggest a time limit until the owner enters or reopens one', async () => {
  const context = { document: {getElementById: () => null} };
  const source = await readFile(new URL('../ui/developer-ui.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  const ui = context.DeveloperUI;
  const conns = [
    {id:'b', label:'Stand-in builder', kind:'fake', simulated:true},
    {id:'c', label:'Stand-in checker', kind:'fake', simulated:true},
    {id:'t', label:'Claude Code terminal (MCP)', kind:'manual'},
    {id:'g', label:'Grok Build terminal (MCP)', kind:'manual'}
  ];
  const controls = new Map();
  const w = {
    h(tag, attrs, ...children) { if (attrs.id) controls.set(attrs.id, attrs); return {tag, attrs, children}; },
    conns, options:{requests:['Search'],offlineLinkRequest:'Fix links'}, go() {}, render() { ui.project(w); }
  };
  w.render();
  const minutes = () => Number(controls.get('project-maxMinutes').value);
  const builder = id => controls.get('project-builder').onchange({target:{value:id}});
  assert.equal(minutes(),5);
  builder('t'); assert.equal(minutes(),30);
  builder('b'); assert.equal(minutes(),5);
  controls.get('project-maxMinutes').oninput({target:{value:'12'}});
  builder('t'); assert.equal(minutes(),12);
  builder('g'); assert.equal(minutes(),12);
  ui.edit(w,{id:'draft',revision:1,draftSpec:{builder:'t',checker:'c',backups:[],project:{files:{},request:'Search'},caps:{maxMinutes:5}}});
  w.render();
  builder('g'); assert.equal(minutes(),5);
});
