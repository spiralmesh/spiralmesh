import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

const limit = 2 * 1024 * 1024;
export async function boundedJson(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw Error('OVERSIZED_NATIVE_EVENT');
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}

// Each service instance exists only inside this attempt. Tickets for native
// lifecycle events are distinct from the MCP tool ticket.
export async function openClaudeChannel(dispatch) {
  const tokens = {tool:randomBytes(32).toString('hex'),hook:randomBytes(32).toString('hex')};
  // Exchanges received whose answer has not been sent yet, and the waiters for the moment none is left.
  let pending = 0;
  const waiters = new Set();
  const server = http.createServer({requestTimeout:10000,headersTimeout:5000},async (req,res)=>{
    pending++;
    res.once('close',()=>{if(!--pending)for(const done of waiters)done(true);});
    try {
      const type = req.url === '/hook' ? 'hook' : req.url === '/tool' ? 'tool' : null;
      const credential = Buffer.from(req.headers.authorization ?? '');
      const expected = type && Buffer.from('Bearer '+tokens[type]);
      if (req.method!=='POST' || req.headers.origin || !expected || !server.listening ||
          req.headers.host!=='127.0.0.1:'+server.address().port ||
          credential.length!==expected.length || !timingSafeEqual(credential,expected)) throw Error();
      const result = await dispatch(type,await boundedJson(req));
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(result));
    } catch {
      res.writeHead(409,{'content-type':'application/json'});res.end('{"error":"NATIVE_SCOPE"}');
    }
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port;
  // Closing refuses new exchanges at once but lets an exchange already being answered finish: a Stop hook that
  // decided the attempt receives its answer and exits 0, where a cut connection would exit 2 and, for Stop, make
  // Claude Code continue with another model request. Any connection still open a moment later is cut.
  return {assignment:type=>({port,token:tokens[type],type}),close(){
    server.close();server.closeIdleConnections();
    setTimeout(()=>server.closeAllConnections(),1000).unref();
  },
  // Resolves true once every exchange already received has been answered, false at once when none is open, and true
  // after at most ms when one is still open then.
  answered(ms){
    if(!pending)return Promise.resolve(false);
    return new Promise(resolve=>{
      const done=()=>{clearTimeout(timer);waiters.delete(done);resolve(true);};
      const timer=setTimeout(done,ms);
      waiters.add(done);
    });
  }};
}

export async function nativeExchange(file,type,body,signal) {
  const pair=JSON.parse(readFileSync(file,'utf8'));
  if (pair.type!==type || !Number.isInteger(pair.port) || pair.port<1 || pair.port>65535 ||
      !/^[a-f0-9]{64}$/.test(pair.token)) throw Error('INVALID_NATIVE_BINDING');
  const response=await new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:pair.port,path:'/'+type,method:'POST',
      headers:{authorization:'Bearer '+pair.token,'content-type':'application/json'},agent:false,
      signal:signal??AbortSignal.timeout(10000)},resolve);
    req.on('error',reject);
    req.end(JSON.stringify(body));
  });
  try {
    if(response.statusCode!==200)throw Error('NATIVE_SCOPE');
    return await boundedJson(response);
  } finally {response.destroy();}
}

const empty={type:'object',properties:{},additionalProperties:false};
export const claudeTools=[
  {name:'spiralmesh_read_task',description:'Read the approved change and editable source bytes.',inputSchema:empty},
  {name:'spiralmesh_save_file',description:'Write a complete UTF-8 source file in the private working copy. Use for each useful edit.',inputSchema:{
    type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content'],additionalProperties:false}},
  {name:'spiralmesh_decline',description:'Decline the assignment and stop this job.',inputSchema:empty}
];
