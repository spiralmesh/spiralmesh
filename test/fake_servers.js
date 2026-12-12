// Fake model servers on loopback ports the system assigns. They answer in the OpenAI chat format, the Ollama
// chat format or the Anthropic Messages format, using the stand-in worker to write the content, so the real
// adapters are exercised end to end with no model, key or network beyond this machine's loopback.
import http from 'node:http';
import { createFakeWorker } from '../src/adapters/fake.js';

export async function startFakeServer(kind, opts = {}) {
  const worker = createFakeWorker();
  const requests = [];
  const persona = opts.persona ?? kind + '-stand-in';
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    requests.push({ method: req.method, url: req.url, headers: { ...req.headers }, body });
    const send = (status, obj, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(typeof obj === 'string' ? obj : JSON.stringify(obj)); };
    const mode = typeof opts.mode === 'function' ? opts.mode(requests.length) : opts.mode;
    if (mode === 'rate_limit') return send(429, { error: { type: 'rate_limit_error' } }, { 'retry-after': '7' });
    if (mode === 'auth') return send(401, { error: { type: 'authentication_error' } });
    if (mode === 'bad') return send(400, { error: { type: 'invalid_request_error' } });
    if (mode === 'server') return send(500, { error: { type: 'api_error' } });
    if (mode === 'slow') { await new Promise((r) => setTimeout(r, opts.slowMs ?? 2000)); }
    if (typeof opts.gate === 'function') await opts.gate(requests.length);
    if (mode === 'huge') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"x":"' + 'a'.repeat(opts.hugeBytes ?? 5_000_000) + '"}'); return; }
    if (mode === 'refusal' && kind === 'anthropic') return send(200, { model: persona, content: [], stop_reason: 'refusal', usage: { input_tokens: 10, output_tokens: 1 } });
    try {
      if (kind === 'openai' && req.url.endsWith('/models')) return send(200, { data: [{ id: persona }] });
      if (kind === 'ollama' && req.url === '/api/tags') return send(200, { models: [{ name: persona, digest: typeof opts.digest === 'function' ? opts.digest() : (opts.digest ?? 'sha256:' + 'b'.repeat(64)) }] });
      if (kind === 'anthropic' && req.url === '/v1/models') return send(200, { data: [{ id: persona }] });
      let system;
      let user;
      if (kind === 'anthropic') { system = body.system; user = body.messages[0].content; } else { system = body.messages[0].content; user = body.messages[1].content; }
      const r = await worker.call({ connection: { id: persona, label: opts.label ?? persona, model: persona, fakeScript: opts.script ?? {} }, system, user });
      const model = opts.reportModel ?? persona;
      if (kind === 'openai') return send(200, { model, choices: [{ message: { role: 'assistant', content: r.text }, finish_reason: 'stop' }], usage: opts.noUsage ? undefined : { prompt_tokens: r.usage.inputTokens, completion_tokens: r.usage.outputTokens } });
      if (kind === 'ollama') return send(200, { model, message: { role: 'assistant', content: r.text }, done: true, done_reason: 'stop', prompt_eval_count: r.usage.inputTokens, eval_count: r.usage.outputTokens });
      return send(200, { model, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: r.text }], stop_reason: 'end_turn', usage: { input_tokens: r.usage.inputTokens, output_tokens: r.usage.outputTokens } });
    } catch (e) {
      return send(500, { error: { type: 'fake_server', message: String(e.message).slice(0, 100) } });
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    port, requests,
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
