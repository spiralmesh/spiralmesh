// Offline integrity check for the extracted Windows distribution. Check the ZIP hash
// separately against the publisher's copy before running anything in it.
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
function check(value) { if (!value) throw Error('INTEGRITY'); }
function plain(name) {
  const s = lstatSync(join(root, name));
  check(s.isFile() && !s.isSymbolicLink());
}
async function verify() {
  plain('SHA256SUMS');
  const inventory = new Map();
  const lines = readFileSync(join(root, 'SHA256SUMS'), 'utf8').trimEnd().split(/\r?\n/);
  for (const line of lines) {
    const row = /^([a-f0-9]{64})  ([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*)$/.exec(line);
    check(row && row[2].split('/').every(segment => segment !== '..' && segment !== '.'));
    const [, hash, name] = row;
    check(!inventory.has(name) && name !== 'SHA256SUMS' && !name.startsWith('.'));
    inventory.set(name, hash);
  }
  for (const name of ['bin/spiralmesh.mjs','bin/check-install.mjs','spiralmesh.cmd','runtime/win-x64/node.exe',
    'ui/index.html','ui/app.js','src/server.js','src/brain.js','package.json']) check(inventory.has(name));
  // Refuse unexpected code before Node resolves imports. Never walk the user's workspace.
  function audit(folder = '') {
    for (const e of readdirSync(join(root, folder), { withFileTypes:true })) {
      const name = folder + e.name;
      if (name === '.spiralmesh-workspace') { check(e.isDirectory() && !e.isSymbolicLink()); continue; }
      if (name === 'SHA256SUMS') continue;
      check(!e.isSymbolicLink());
      if (e.isDirectory()) {
        check([...inventory.keys()].some(file => file.startsWith(name + '/')));
        audit(name + '/');
      } else check(e.isFile() && inventory.has(name));
    }
  }
  audit();
  for (const [name, expected] of inventory) {
    plain(name);
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(join(root, name))) digest.update(chunk);
    check(digest.digest('hex') === expected);
  }
  process.stdout.write('SPIRALMESH installation verified. ' + inventory.size + ' files match SHA256SUMS.\n');
}
try { await verify(); }
catch {
  console.error('SPIRALMESH could not confirm the installed files. Use the entire Windows ZIP in a clean folder.');
  process.exitCode = 1;
}
