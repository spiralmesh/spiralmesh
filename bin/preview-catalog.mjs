#!/usr/bin/env node
// Preview a materialized catalog on this computer. No model, key or remote service is used.
import assert from 'node:assert/strict';
import http from 'node:http';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

const mediaTypes = {
  'index.html': 'text/html',
  'catalog.css': 'text/css',
  'catalog.mjs': 'text/javascript',
  'catalog-page.mjs': 'text/javascript',
  'catalog-settings.json': 'application/json',
  'catalog-items.json': 'application/json',
};

async function serve() {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: { port: { type: 'string', default: '0' } },
  });
  if (positionals.length !== 1) throw Error('Usage: node bin/preview-catalog.mjs <website-directory> [--port 0]');
  const port = Number(values.port);
  if (!Number.isInteger(port) || (port !== 0 && (port < 1024 || port > 65535))) throw Error('Choose port 0 or a port from 1024 to 65535');
  const directory = await realpath(path.resolve(positionals[0]));
  const files = new Map();
  for (const [name, type] of Object.entries(mediaTypes)) {
    const file = path.join(directory, name);
    const stat = await lstat(file).catch(error => {
      if (name === 'catalog-items.json' && error.code === 'ENOENT') return null; // 0.7.0 catalog
      throw error;
    });
    if (!stat) continue;
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 512 * 1024, 'Expected a regular catalog file: ' + name);
    files.set('/' + name, { type, body: await readFile(file) });
  }
  const server = http.createServer((req, res) => {
    const allowedHost = '127.0.0.1:' + server.address().port;
    if (req.headers.host !== allowedHost) { res.writeHead(421); res.end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }); res.end(); return; }
    const pathname = (req.url ?? '').split('?')[0];
    const file = files.get(pathname === '/' ? '/index.html' : pathname);
    if (!file) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, {
      'content-type': file.type + '; charset=utf-8', 'content-length': file.body.length, 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    });
    res.end(req.method === 'HEAD' ? undefined : file.body);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  console.log('Catalog preview: http://127.0.0.1:' + server.address().port + '/');
  console.log('Press Ctrl+C to close the local preview.');
  const stop = () => { server.closeAllConnections(); server.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

serve().catch(error => { console.error(error.message); process.exitCode = 1; });
