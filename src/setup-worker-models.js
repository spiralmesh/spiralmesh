import http from 'node:http';
import { createHash } from 'node:crypto';
import { attest, localRequest, qualifyOllama } from './adapters/local-project.js';
import { buildSpec, reviewSpec, graniteSource } from './worker-profile.js';
import { LOCAL_PORT, LOCAL_BASE_URL } from './local-service.js';
import { weightIdentity } from './adapters/local-review.js';

let status={state:'idle'};
export const modelSetupStatus=()=>({...status});
class SetupProblem extends Error {}
export const isModelSetupProblem=error=>error instanceof SetupProblem;

async function checkPublishedManifest(spec){
  const response=await fetch(spec.manifestUrl,{redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw new SetupProblem('The official registry is unavailable. Check the connection and try again.');
  const reader=response.body.getReader(), chunks=[];
  let length=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      length+=value.length;
      if(length>65536)throw new SetupProblem('The official registry returned an unexpected manifest.');
      chunks.push(value);
    }
  }finally{await reader.cancel();}
  const bytes=Buffer.concat(chunks);
  if(createHash('sha256').update(bytes).digest('hex')!==spec.digest)throw new SetupProblem('The published model differs from this release. Setup stopped before pulling the changed tag.');
  const manifest=JSON.parse(bytes);
  return new Map([manifest.config,...manifest.layers].map(row=>[row.digest,row.size]));
}

function pullModel(spec,progress){
  return new Promise((resolve,reject)=>{
    const body=Buffer.from(JSON.stringify({model:spec.model,stream:true}));
    let terminal=false;
    const req=http.request({hostname:'127.0.0.1',port:LOCAL_PORT,path:'/api/pull',method:'POST',agent:false,
      headers:{'Content-Type':'application/json','Content-Length':body.length}},response=>{
      if(response.statusCode!==200){response.resume();reject(new SetupProblem('The installed Ollama service refused the model download.'));return;}
      let pending='';
      response.setEncoding('utf8');
      response.on('data',chunk=>{
        try{
          pending+=chunk;
          let cut;
          while((cut=pending.indexOf('\n'))!==-1){
            const line=pending.slice(0,cut);pending=pending.slice(cut+1);
            if(!line.trim())continue;
            const event=JSON.parse(line);
            if(event.error)throw new SetupProblem('Ollama could not fetch the model. Check free disk space and registry connectivity, then retry.');
            if(event.status==='success')terminal=true;
            if(event.digest || event.total || event.completed)
              progress({model:spec.model,digest:event.digest,layerBytes:event.completed??0,layerTotal:event.total});
          }
          if(pending.length>65536)throw new Error('Unexpected local progress response.');
        }catch(error){req.destroy(error);}
      });
      response.on('error',reject);
      response.on('end',()=>terminal?resolve():reject(new SetupProblem('The model download ended before Ollama confirmed completion. Retry to reuse verified layers.')));
    });
    req.setTimeout(300000,()=>req.destroy(new SetupProblem('The active model download stalled. Retry to continue with locally cached layers.')));
    req.on('error',reject);
    req.end(body);
  });
}
async function checkedGraniteBlob(){
  const layer={mediaType:'application/vnd.ollama.image.model',digest:'sha256:'+reviewSpec.weight,size:reviewSpec.bytes};
  try { await weightIdentity({layers:[layer]},reviewSpec.weight);return true; }
  catch(error){
    if(error.code==='ENOENT')return false;
    throw new SetupProblem('The cached IBM weight file failed verification. Inspect the Ollama cache before retrying.');
  }
}

function checkedTag(rows,spec){
  const existing=rows.find(m=>m.name===spec.model);
  if(existing && existing.digest!==spec.digest)
    throw new SetupProblem('An installed model tag has a different identity. Setup preserved the existing installation. Review the conflicting tag before retrying.');
  return Boolean(existing);
}

export async function prepareCustomerModels({attestLocal=attest,tags=async()=>(await localRequest('/api/tags',undefined,15000,null)).models,
  checkRegistry=checkPublishedManifest,pull=pullModel,qualify=qualifyOllama,graniteBlob=checkedGraniteBlob,
  createLocal=body=>localRequest('/api/create',body,300000,null)}={}) {
  let current;
  const began=Date.now();
  const progress=update=>{status={state:'downloading',...update};};
  async function download(spec){
    const layers=await checkRegistry(spec);
    await pull(spec,update=>{
      const expected=layers.get(update.digest);
      if(!Number.isSafeInteger(expected) || expected!==update.layerTotal || !Number.isSafeInteger(update.layerBytes) ||
          update.layerBytes<0 || update.layerBytes>expected)
        throw new SetupProblem('Ollama reported a download outside the pinned model manifest. Setup stopped. Check the installed version and registry before retrying.');
      progress(update);
    });
  }
  try {
    if(process.env.SPIRALMESH_OFFLINE_OLLAMA)throw new SetupProblem('Start the customer workspace with the signed Windows Ollama installation.');
    try{await attestLocal(null,15000);}catch{throw new SetupProblem('Install or start the official Windows Ollama app and recheck setup.');}
    for(const spec of [buildSpec,reviewSpec]){
      current=spec.model;
      status={state:'preparing',model:current};
      const installed=checkedTag(await tags(),spec);
      // Registry models (the builder, and the gpt-oss reviewer) are pulled against their pinned published manifest.
      const fromRegistry=spec===buildSpec || spec.manifestUrl?.startsWith('https://registry.ollama.ai/');
      if(fromRegistry){
        if(!installed)await download(spec);
      }else{
        // A tag may survive deletion of its blob. Pulling the verified distribution
        // again restores missing content; its template is never used for review.
        if(!await graniteBlob()){
          checkedTag(await tags(),graniteSource);
          await download(graniteSource);
          if(!await graniteBlob())throw new SetupProblem('Ollama did not install the pinned IBM weight file. Check the service model directory and recheck setup.');
        }
        if(!checkedTag(await tags(),spec)){
          status={state:'importing',model:current};
          const imported=await createLocal({model:current,files:{[graniteSource.filename]:'sha256:'+spec.weight},stream:false});
          if(imported?.status!=='success')throw new SetupProblem('The verified IBM file could not be imported. Check Ollama version and free disk space, then retry.');
        }
      }
      status={state:'verifying',model:current};
      try {
        const verified=await qualify({connection:{kind:'ollama',baseUrl:LOCAL_BASE_URL,model:current,pin:{digest:spec.digest}},timeoutMs:30000});
        if(verified.digest!==spec.digest || verified.weightDigest!==spec.weight || verified.transport!=='installed-ollama')
          throw Error('Identity mismatch');
      }catch{
        if(spec===buildSpec)throw new SetupProblem('Builder identity check failed. If its tag still matches this release but layers are missing, run ollama pull '+buildSpec.model+' and choose Recheck setup. For persistent damage, see the clean model cache procedure in docs/CLEAN-WINDOWS.md.');
        throw new SetupProblem('The installed reviewer failed its pinned model verification. Check Ollama and its model directory before running a project.');
      }
    }
    status={state:'ready',elapsedMs:Date.now()-began};
    return 'Both local worker profiles passed identity and configuration checks. Choose Recheck setup.';
  } catch(error){
    status={state:'failed',model:current,elapsedMs:Date.now()-began,detail:isModelSetupProblem(error)?error.message:'Could not verify installed model bytes or contact the local service. Check free disk space, Ollama and registry connectivity.'};
    throw new SetupProblem(status.detail);
  }
}
