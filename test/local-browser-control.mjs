import { once } from 'node:events';
export async function openControl(port,id) {
  const list=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const target=list.find(t=>t.type==='page' && (!id || t.id===id));
  const ws=new WebSocket(target.webSocketDebuggerUrl);
  await once(ws,'open');
  const pending=new Map();
  let serial=0;
  ws.addEventListener('message',({data})=>{
    const message=JSON.parse(data), entry=pending.get(message.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(message.id);
    if (message.error) entry.reject(Error(message.error.message));
    else entry.resolve(message.result);
  });
  function command(method,params={}) {
    return new Promise((resolve,reject)=>{
      const id=++serial;
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('Browser did not answer '+method));},10_000);
      pending.set(id,{resolve,reject,timer});
      ws.send(JSON.stringify({id,method,params}));
    });
  }
  async function evaluate(expression) {
    const res=await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if (res.exceptionDetails) throw Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result.value;
  }
  return {command,evaluate,ws,id:target.id};
}
