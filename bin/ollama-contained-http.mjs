// Fetch fixed Ollama endpoints from inside an isolated inference container.
// No user URL or command is accepted. The transport sends one bounded JSON request over stdin.
import { readFileSync } from 'node:fs';
const {path,body} = JSON.parse(readFileSync(0, 'utf8'));
if (!['/api/tags','/api/show','/api/ps','/api/version','/api/status','/api/chat','/api/generate'].includes(path)) process.exit(2);
const response = await fetch('http://127.0.0.1:11434'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'}, body:body===undefined?undefined:JSON.stringify(body),redirect:'error'});
if (!response.ok) process.exit(3);
process.stdout.write(await response.text());
