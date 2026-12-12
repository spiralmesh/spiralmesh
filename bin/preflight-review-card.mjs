// Simulate both wire protocols for the proposed card. Fetch is replaced before any request can leave the process.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createFakeWorker } from '../src/adapters/fake.js';
import { anthropic, openaiCompat } from '../src/adapters/models.js';
import { DEVELOPER_FILES, DEVELOPER_REQUESTS } from '../src/developer-project.js';
import { PERSON, FAKE_KEY, setup, start } from '../test/job_helpers.js';
const bModel='claude-sonnet-5-5', cModel='gpt-5.4-mini-2026-03-17';
const simulate = createFakeWorker();
const transports = [];
globalThis.fetch = async (url, req) => {
  const body=JSON.parse(req.body);
  const builder=url==='https://api.anthropic.com/v1/messages';
  assert.ok(builder || url==='https://api.openai.com/v1/chat/completions');
  assert.equal(body.model,builder?bModel:cModel);
  assert.equal(builder?body.max_tokens:body.max_completion_tokens,1024);
  const answer=await simulate.call({connection:{id:body.model,label:body.model,model:body.model},
    system:builder?body.system:body.messages[0].content,user:body.messages.at(-1).content});
  assert.ok(answer.usage.outputTokens<=1024);
  transports.push({endpoint:url,model:body.model,outputBytes:Buffer.byteLength(answer.text),simulatedUsage:answer.usage});
  return Response.json(builder ?
    {model:body.model,content:[{type:'text',text:answer.text}],stop_reason:'end_turn',usage:{input_tokens:answer.usage.inputTokens,output_tokens:answer.usage.outputTokens}} :
    {model:body.model,service_tier:'default',choices:[{message:{content:answer.text},finish_reason:'stop'}],usage:{prompt_tokens:answer.usage.inputTokens,completion_tokens:answer.usage.outputTokens}});
};
const {engine}=setup({workers:{anthropic,openai_compat:openaiCompat},syntheticTransport:true});
const route=(kind,model,baseUrl)=>engine.addConnection(PERSON,{kind,model,baseUrl,key:FAKE_KEY,maxOutputTokens:1024,timeoutMs:60000});
const builder=await route('anthropic',bModel,'https://api.anthropic.com');
const primary=await engine.addConnection(PERSON,{kind:'fake',label:'Stand-in checker that goes offline',persona:'stand-in-offline',fakeScript:{unavailable:true}});
const backup=await route('openai_compat',cModel,'https://api.openai.com/v1');
const files=Object.fromEntries(await Promise.all(DEVELOPER_FILES.map(async name=>[name,await readFile(new URL('../examples/developer-tool-library/'+name,import.meta.url),'utf8')])));
const job=await start(engine,builder,primary,{projectId:'static-project-repair',project:{files,request:DEVELOPER_REQUESTS[1]},backups:[backup.id],autoContinue:true,
  caps:{maxCalls:4,maxMinutes:5,maxCostUsd:.1,maxRepairRounds:2}});
assert.equal(job.status,'complete');assert.equal(job.handoffs.length,1);
const receipt=await engine.receipt(job.id);
assert.equal(transports.length,2);assert.equal(receipt.attempts.length,3);
assert.equal(receipt.billing.unknownLiabilityUsd,'0.000000');
console.log(JSON.stringify({status:'PASS',mode:'intercepted protocols, stand-in outputs and usage',realCalls:0,actualChargeUsd:0,
  project:'developer-tool-library',goal:job.goal,transports,attempts:receipt.attempts.map(a=>({role:a.role,state:a.state,reservedMicros:a.reservedMicros})),
  costLimitUsd:0.10,maxMinutes:5,maxAttempts:4,maxRepairRounds:2,maxOutputTokens:1024,timeoutSeconds:60,
  simulatedEstimateUsd:receipt.billing.usageEstimateUsd,providerInvoice:null},null,2));
