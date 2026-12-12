import http from 'node:http';
import { randomBytes } from 'node:crypto';

// A different IP, not merely a different port: browsers scope cookies by host.
// Only the controller can mint a URL. This service has no sessions, files, or POST routes.
export function createPreviewService() {
  const host = '127.0.0.2';
  const pages = new Map();
  let ready;
  const server = http.createServer((req, res) => {
    const address = server.address();
    const valid = address && req.headers.host === host + ':' + address.port &&
      req.method === 'GET' && pages.has(req.url);
    res.writeHead(valid ? 200 : 404, {
      'content-type': valid ? 'text/html; charset=utf-8' : 'text/plain',
      'content-security-policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'cross-origin-opener-policy':'same-origin', 'referrer-policy':'no-referrer',
      'x-content-type-options':'nosniff','cache-control':'no-store',
      'permissions-policy':'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()',
    });
    res.end(valid ? pages.get(req.url).html : 'Preview unavailable');
  });
  return {
    async open(id, html) {
      if (!ready) ready = new Promise((resolve, reject) => {
        const failed = err => { ready = undefined; reject(err); };
        server.once('error', failed);
        server.listen(0, host, () => { server.off('error', failed); resolve(); });
      });
      await ready;
      let route = [...pages].find(([, page]) => page.id === id)?.[0];
      if (!route) {
        if (pages.size >= 32) pages.delete(pages.keys().next().value);
        route = '/result/' + randomBytes(20).toString('hex');
        pages.set(route, { id, html });
      }
      return 'http://' + host + ':' + server.address().port + route;
    },
    async close() {
      if (!server.listening) return;
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      pages.clear();
    },
  };
}
