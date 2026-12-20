// Native OAuth public client. The browser never handles tokens, an endpoint,
// an operator credential, or the receipt key. Only an owner action starts I/O.
import {createServer} from 'node:http';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {isId,keyIdFor} from './share-proof.js';
import {projectSession} from './connector-session.js';

const resource = 'https://connect.article11.ai/mcp';
const issuer = 'https://visionary-milestone-64.authkit.app';
const callback = 'http://127.0.0.1:49731/article11/callback';
const pinned = 'kCHmD7ZypYAozCx_xesaYoeUEDGvwVFNDsSQptZgl9k';
const digest = (val,encoding='hex')=>createHash('sha256').update(val).digest(encoding);
const opaque = ()=>randomBytes(32).toString('hex');
const appId = client=>'a_'+digest(JSON.stringify(['app',issuer,client])).slice(0,32);
const requireOk = ok=>{ if(!ok) throw Error('SIGN_IN_UNAVAILABLE'); };
const same = (a,b)=>typeof a==='string' && /^[a-f0-9]{64}$/.test(a) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
const privacy = {'cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",'x-content-type-options':'nosniff','content-type':'text/plain; charset=utf-8'};
const once = (query,key)=>query.getAll(key).length===1 ? query.get(key) : null;

async function responseJson(send,url,init,signal) {
  const response=await send(url,{...init,redirect:'error',credentials:'omit',cache:'no-store',
    signal:AbortSignal.any([signal, AbortSignal.timeout(9000)])});
  requireOk(response.status===200 && !response.redirected && /^application\/json\b/i.test(response.headers.get('content-type')||''));
  let size=0; const chunks=[];
  for await(const chunk of response.body) {
    size+=chunk.length; requireOk(size<=65536); chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Dependency injection is at construction for the isolated harness only.
// No configuration comes from an incoming browser or model request.
export function article11Link(onSession, send=fetch, trust=pinned) {
  let state='idle', flow=null, session=null;
  function clear(next) {
    const prev=flow;
    flow=null; session=null; state=next;
    if(prev) {
      clearTimeout(prev.timer);
      prev.server?.close();
      prev.abort.abort();
      if(prev.linked) onSession(null);
    }
  }
  function status() {
    if(flow && flow.deadline<=Date.now()) clear('expired');
    return {available:true,state,seats:session?.shareSeats??[],...(session?{expiresAt:session.expiresAt}:{})};
  }
  function valid(f) {requireOk(flow===f && f.deadline>Date.now() && !f.abort.signal.aborted);}
  function arm(f,ms) {
    clearTimeout(f.timer);
    f.deadline=Date.now()+ms;
    f.timer=setTimeout(()=>{if(flow===f) clear('expired');},ms);
    f.timer.unref();
  }
  async function finish(f,code) {
    valid(f);
    const tok=await responseJson(send,issuer+'/oauth2/token',{method:'POST',
      headers:{accept:'application/json','content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'authorization_code',client_id:f.client,code,code_verifier:f.secret,
        redirect_uri:callback,resource}).toString()},f.abort.signal);
    valid(f);
    requireOk(/^bearer$/i.test(tok.token_type) && Number.isSafeInteger(tok.expires_in) && tok.expires_in>0 &&
      typeof tok.access_token==='string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(tok.access_token) &&
      tok.access_token.length<=8192);
    // These fields can only narrow the session. The Worker authenticates the
    // signature, claims and account again on bootstrap and every MCP call.
    const claims=JSON.parse(Buffer.from(tok.access_token.split('.')[1],'base64url').toString('utf8'));
    requireOk(claims.iss===issuer && claims.aud===resource && Number.isSafeInteger(claims.exp) &&
      typeof claims.sub==='string' && claims.sub.length && !claims.act && claims.sub_profile!=='ai_agent' &&
      (claims.client_id??claims.azp)===f.client && (!claims.azp || claims.azp===f.client));
    const expiresAt=Math.min(Date.now()+Math.min(3600,tok.expires_in)*1000,claims.exp*1000);
    requireOk(expiresAt>Date.now());
    const result=await responseJson(send,new URL('/project/bootstrap',resource).href,{
      method:'GET',headers:{accept:'application/json',authorization:'Bearer '+tok.access_token}},f.abort.signal);
    valid(f);
    const key=result.receipt_key;
    const expectedSeat='s_'+digest(JSON.stringify(['oi-0146/1',issuer,claims.sub,f.client])).slice(0,32);
    requireOk(result.v===1 && result.version==='0.4.0' && result.host===true &&
      result.seat===expectedSeat && result.app===appId(f.client) &&
      key?.x===trust && key.kid===keyIdFor(trust) && !Object.hasOwn(key,'d') &&
      Array.isArray(result.partners) && result.partners.length<=32);
    const seats=result.partners.map(p=>{
      requireOk(isId('seat',p.seat) && /^a_[a-f0-9]{32}$/.test(p.app) && p.app!==result.app && typeof p.label==='string');
      return {name:p.label,seat:p.seat};
    });
    const transport=projectSession({endpoint:resource,accessToken:tok.access_token,expiresAt,key,seats,seat:result.seat,app:result.app},
      (url,init)=>{
        valid(f);
        requireOk(url===resource && Date.now()<expiresAt);
        return send(url,{...init,signal:AbortSignal.any([f.abort.signal,init.signal])});
      });
    await transport.shareTransport.call('project_read',{v:1,op:'whoami'});
    valid(f); requireOk(expiresAt>Date.now());
    // Only the authenticated host bootstrap can offer this option. It never
    // changes the lease or the lifetime of the desktop sign-in.
    session={...transport,seat:result.seat,app:result.app,expiresAt,
      ...(result.invite_briefs===1 ? {invite_briefs:1} : {}),
      ...(result.reply_seconds===300 ? {reply_seconds:300} : {})};
    f.linked=true;
    onSession(session);
    f.secret=f.url=f.state=f.browser=f.ticket=null;
    state='connected';
    arm(f,expiresAt-Date.now());
  }
  async function receive(f,req,res) {
    const reply=(code,body,headers={})=>{res.writeHead(code,{...privacy,connection:'close',...headers});res.end(body);};
    if(flow!==f || f.consumed || !f.started || req.method!=='GET' || req.headers.host!=='127.0.0.1:49731' ||
       !req.url?.startsWith('/article11/callback?') || req.url.length>8192)
      return reply(400,'This sign-in is not available.');
    const q=new URL(req.url,callback).searchParams;
    const cookies=(req.headers.cookie??'').split(/;\s*/).filter(x=>x.startsWith('sm_flow='));
    if(cookies.length!==1 || !same(cookies[0].slice(8),f.browser) || !same(once(q,'state'),f.state))
      return reply(400,'This reply does not match your sign-in. Return to SPIRALMESH.');
    f.consumed=true;
    // Only this matched callback can wait for the bounded token, bootstrap
    // and three MCP exchanges (9 + 9 + 6 + 6 + 6 seconds).
    req.socket.setTimeout(45000);
    f.server.close();
    try {
      const code=once(q,'code');
      requireOk(!q.has('error') && (!q.has('iss') || once(q,'iss')===issuer) && code && /^[A-Za-z0-9._~-]{1,4096}$/.test(code));
      await finish(f,code);
    } catch { if(flow===f) clear('failed'); }
    reply(200,flow===f && state==='connected'?'Connected to Article 11. Close this tab and return to SPIRALMESH. Sharing still requires your choice.':
      'Sign-in did not complete. Return to SPIRALMESH. Local work is available.',{'set-cookie':'sm_flow=; HttpOnly; SameSite=Lax; Path=/article11/callback; Max-Age=0'});
  }
  async function connect(owner) {
    if(flow) throw Error('SIGN_IN_BUSY');
    const f={abort:new AbortController(),owner,ticket:opaque(),state:opaque(),browser:opaque(),secret:opaque()};
    flow=f; state='pending'; arm(f,180000);
    try {
      const meta=await responseJson(send,new URL('/.well-known/spiralmesh-desktop.json',resource).href,
        {method:'GET',headers:{accept:'application/json'}},f.abort.signal);
      valid(f);
      requireOk(meta.v===1 && meta.issuer===issuer && typeof meta.client_id==='string' && /^[a-zA-Z0-9_-]{6,200}$/.test(meta.client_id));
      f.client=meta.client_id;
      const qs=new URLSearchParams({response_type:'code',client_id:f.client,redirect_uri:callback,
        scope:'openid',resource,state:f.state,code_challenge:digest(f.secret,'base64url'),code_challenge_method:'S256'});
      f.url=issuer+'/oauth2/authorize?'+qs;
      const server=f.server=createServer({maxHeaderSize:16384,headersTimeout:12000,requestTimeout:15000},(req,res)=>{
        receive(f,req,res).catch(()=>{if(flow===f)clear('failed');res.destroy();});
      });
      server.maxConnections=8;
      server.setTimeout(30000,s=>s.destroy());
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen({port:49731,host:'127.0.0.1',exclusive:true},resolve);});
      if(flow!==f){server.close();throw Error('SIGN_IN_CANCELLED');}
      server.on('error',()=>{if(flow===f)clear('failed');});
      return {url:'/article11/signin?attempt='+f.ticket};
    } catch { if(flow===f) clear('failed');throw Error('SIGN_IN_UNAVAILABLE'); }
  }
  function redirect(owner,ticket,res) {
    const f=flow;
    if(state!=='pending'|| !f || f.deadline<=Date.now() || f.owner!==owner || f.started || !f.url || !same(ticket,f.ticket)) return false;
    f.started=true;
    res.writeHead(303,{...privacy,location:f.url,'set-cookie':'sm_flow='+f.browser+'; HttpOnly; SameSite=Lax; Path=/article11/callback; Max-Age=180'});
    res.end(); return true;
  }
  return {status,connect,redirect,disconnect(){clear('idle');return status();}};
}
