import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { handedDraft } from '../bin/read-shared-project.mjs';

const runner = fileURLToPath(new URL('../bin/read-shared-project.mjs', import.meta.url));
const text = '# Proposed edit\r\nOne exact café draft.\n';
const digest = createHash('sha256').update(text).digest('hex');
const draft = {path:'checklist.md', text, sha256:digest};
const decision = {id:'item1', text:'PC only', check:'One machine', revision:'0123'};
function view(drafts) {
  return {context:{
    project:{task_id:'T-12345678', title:'Check the product', goal:'Finish the proof', status:'active', decisions:[decision]},
    work:{next_actor:'reviewer', next_item:'item1'},
    memory:{preferences:[{text:'excluded field'}]}
  }, files:[{text:'unhanded body'}], drafts, stopped:false};
}

test('fails closed on no handoff, multiple handoffs, changed text or the wrong project', () => {
  for (const drafts of [[], [draft,draft], [{...draft,text:text+'!'}]]) {
    assert.throws(() => handedDraft(view(drafts),'T-12345678'));
  }
  assert.throws(() => handedDraft(view([draft]),'T-99999999'));
});

test('normal CLI opens through the product Claude stdio MCP and displays only the handed bytes', async t => {
  const dir=await mkdtemp(join(tmpdir(),'spiralmesh-read-handoff-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const requests=[];
  const service=createServer((req,res) => {
    requests.push({method:req.method,path:req.url});
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify(view([draft])));
  });
  await new Promise(resolve => service.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve=>service.close(resolve)));
  const subdir=join(dir,'shared-project');
  await mkdir(subdir);
  const origin='http://127.0.0.1:'+service.address().port;
  await writeFile(join(subdir,'claude.json'),JSON.stringify({origin,token:randomBytes(32).toString('hex')}));
  const {stdout,stderr} = await promisify(execFile)(process.execPath,[runner,'--data-dir',dir,'--task','T-12345678']);
  const output=JSON.parse(stdout);
  assert.deepEqual(Object.keys(output),['task','decisions','draft']);
  assert.deepEqual(output.draft,draft);
  assert.deepEqual(output.decisions,[decision]);
  assert.equal(output.task.next_actor,'reviewer');
  assert.deepEqual(requests,[{method:'POST',path:'/api/connector/shared-project/open'}]);
  assert.doesNotMatch(stdout,/excluded field|unhanded body|token/);
  assert.equal(stderr,'');
});
