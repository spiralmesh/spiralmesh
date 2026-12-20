// Project tools only. Native sign-in handles the host grant in memory.
import { keyIdFor, isId } from './share-proof.js';
const refused = () => Error('Connector session unavailable. Open normally for local work.');
const endpoints = new Set(['https://connect.article11.ai/mcp']);
const protocol = '2025-11-25';
const allowed = new Set(['NOT_FOUND','INVALID','STALE','CONFLICT','PAUSED','RESTRICTED','UNAVAILABLE','LIMIT']);
export function projectSession({ endpoint, accessToken, expiresAt, key, seats, seat, app }, send = fetch) {
  if (!endpoints.has(endpoint) || typeof accessToken !== 'string' || !/^[a-zA-Z0-9._~-]{20,8192}$/.test(accessToken) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now()+86400000 ||
      !isId('seat',seat) || !/^a_[a-f0-9]{32}$/.test(app) ||
      key?.kty !== 'OKP' || key.crv !== 'Ed25519' || !/^[a-zA-Z0-9_-]{43}$/.test(key.x) ||
      key.kid !== keyIdFor(key.x) || key.d || !Array.isArray(seats) || seats.length>32 ||
      new Set(seats.map(x=>x.seat)).size !== seats.length ||
      new Set(seats.map(x=>x.name.toLowerCase())).size !== seats.length ||
      seats.some(x=> !isId('seat',x.seat) || x.seat===seat || !/^[A-Za-z0-9][A-Za-z0-9 -]{0,31}$/.test(x.name))) throw refused();
  let n = 0;
  async function rpc(method,params,notify = false) {
    if (Date.now() >= expiresAt) throw refused();
    const id = ++n;
    const res = await send(endpoint,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
      signal:AbortSignal.timeout(6000),headers:{authorization:'Bearer '+accessToken,'content-type':'application/json',
      accept:'application/json, text/event-stream','mcp-protocol-version':protocol},
      body:JSON.stringify({jsonrpc:'2.0',...(notify?{}:{id}),method,params})});
    if (!res.ok || res.redirected || Date.now() >= expiresAt) throw refused();
    if (notify) { await res.body?.cancel(); return; }
    const type=(res.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
    if (!['application/json','text/event-stream'].includes(type)) throw refused();
    const chunks = []; let len=0;
    for await(const chunk of res.body) {
      len+=chunk.length;
      if(len>4194304) throw refused();
      chunks.push(chunk);
    }
    let raw=Buffer.concat(chunks).toString('utf8');
    if(type==='text/event-stream'){
      const messages=raw.split(/\r?\n/).filter(s=>s.startsWith('data:'));
      if(messages.length!==1) throw refused();
      raw=messages[0].slice(5);
    }
    const response=JSON.parse(raw);
    if(response.jsonrpc!=='2.0' || response.id!==id || response.error || !response.result) throw refused();
    return response.result;
  }
  async function tool(name,args) {
    const result=await rpc('tools/call',{name,arguments:args});
    if(result.content?.length!==1 || result.content[0].type!=='text') throw refused();
    const out=JSON.parse(result.content[0].text);
    if(result.isError) {
      if(!allowed.has(out.code)) throw refused();
      throw Object.assign(Error(out.code),{code:out.code});
    }
    return out;
  }
  async function handshake(){
    const server = await rpc('initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:'spiralmesh',version:'1.2.0-rc.2'}});
    if(server.protocolVersion!==protocol || !server.capabilities?.tools || !['0.4.0','0.4.0+project-only.1'].includes(server.serverInfo?.version)) throw refused();
    await rpc('notifications/initialized',{},true);
    const who=await tool('project_read',{v:1,op:'whoami'});
    if(who.v!==1 || who.host!==true || who.seat!==seat || who.app!==app) throw refused();
    return who;
  }
  let session;
  return {provisioned:true,shareKey:{kty:key.kty,crv:key.crv,kid:key.kid,x:key.x},
    shareSeats:seats.map(({name,seat})=>({name,seat})),
    shareTransport:{async call(name,args) {
      if(Date.now()>=expiresAt || !['project_read','project_write'].includes(name) || args?.v!==1) throw refused();
      const who = await (session ??= handshake().catch(err=>{session=null;throw err;}));
      return name==='project_read' && args.op==='whoami'?{...who}:tool(name,args);
    }}};
}