import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../src/canon.js';
import {verifyReceipt} from '../src/jobs.js';
import {requirementChangeWitness} from '../bin/verify-requirement-change.mjs';

test('disagreement revision keeps root limits, prior findings, unknown cost and the independent check on the revised goal',async()=>{
  const {receipt,checkpoint} = await requirementChangeWitness();
  const cases = [
    r=>{r.requirementHistory[0].goal=r.job.goal;},
    r=>{r.requirementHistory[0].baselineRun.results=[];},
    r=>{r.decisions.at(-1).requirementCard.lines=['a different offer'];},
    r=>{r.checkRuns.at(-1).definitionDigest=r.requirementHistory[0].checksDigest;},
    r=>{r.acceptance.checkRunId=r.checkRuns[0].id;},
  ];
  for (const change of cases) {
    const altered=structuredClone(receipt);
    change(altered);
    delete altered.payloadDigest;
    altered.payloadDigest=await digest(altered);
    assert.equal((await verifyReceipt(altered,checkpoint)).ok,false);
  }
});
