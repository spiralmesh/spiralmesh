import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {JobEngine,verifyReceipt} from '../src/jobs.js';
import {MemoryVault} from '../src/vault.js';
import {MemoryStore} from '../src/store.js';
import {canonical} from '../src/canon.js';
import {siteZip} from '../src/site-zip.js';

const root=path.resolve(process.argv[2]??'../replay');
const json=async(name)=>JSON.parse(await readFile(path.join(root,name),'utf8'));
const sha=x=>createHash('sha256').update(x).digest('hex');
const [identity,state,receipt,checkpoint,archive]=await Promise.all([json('identity.json'),json('state.json'),json('receipt.json'),json('checkpoint.json'),readFile(path.join(root,'checked-output.zip'))]);
assert.deepEqual(Object.keys(state.jobs),[identity.jobId]);assert.equal(sha(canonical(state)),identity.portableStateCanonicalSha256);
assert.equal(state.jobs[identity.jobId].inflight,null);assert.equal(state.jobs[identity.jobId].status,'paused');
assert(Object.values(state.connections).every(c=>['fake','manual'].includes(c.kind)&&!c.keyHandle));
assert(state.jobs[identity.jobId].attempts.every(a=>!a.callbackToken));assert(!Object.keys(state.requestClaims??{}).length);
let attemptedDispatches=0;
const disabled={call(){attemptedDispatches++;throw Error('Provider dispatch disabled in replay.');}};
const store=new MemoryStore();await store.save(state);
const engine=new JobEngine({store,vault:new MemoryVault(),personVerifier:async()=>({ok:false}),workers:{fake:disabled}});
await engine.init();await engine.idle();
const job=engine.state.jobs[identity.jobId];
assert.equal(job.project.request,identity.request);assert.deepEqual(job.counters,identity.dispatchCounters);
assert.deepEqual(engine.checkpoint(job.id),checkpoint);assert.deepEqual(checkpoint,{jobId:job.id,...identity.anchor});
const reopened=await engine.receipt(job.id);
assert.deepEqual(reopened,receipt);assert.equal(reopened.payloadDigest,identity.receiptDigest);
assert((await verifyReceipt(reopened,checkpoint)).ok);
const bytes=siteZip(job.artifactSnapshots[job.candidates.at(-1).version]);
assert.deepEqual(bytes,archive);assert.equal(sha(bytes),identity.archiveSha256);assert.equal(attemptedDispatches,0);
console.log(JSON.stringify({status:'passed',case:identity.case,jobId:job.id,events:checkpoint.count,head:checkpoint.head,
  receipt:reopened.payloadDigest,archiveSha256:sha(bytes),attemptedDispatchesAfterRestart:attemptedDispatches,
  retainedEngineCalls:job.counters.calls,independentReview:job.blocked.reason,portableStateIdentity:identity.portableStateCanonicalSha256}));

