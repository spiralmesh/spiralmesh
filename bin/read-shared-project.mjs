#!/usr/bin/env node
// Display a draft already handed to the Claude seat through its installed project MCP.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const sha256 = /^[0-9a-f]{64}$/;
const taskId = /^T-[a-f0-9]{8}$/;

function verifiedDraft(draft) {
  const {path, sha256: digest, text} = draft ?? {};
  if (typeof path !== 'string' || !path || typeof text !== 'string' || !sha256.test(digest) ||
      createHash('sha256').update(text, 'utf8').digest('hex') !== digest) {
    throw new Error('The handed draft did not match its receipt.');
  }
  return {path, sha256: digest, text};
}

// Project only typed account-visible fields. Even an unexpectedly wider response must
// not forward additional records, nested objects or error details into the conversation.
export function currentAssignment(view, expectedTask) {
  const {task, decisions} = view ?? {};
  if (!task || typeof task.id !== 'string' || !taskId.test(task.id) || (expectedTask && task.id !== expectedTask) ||
      typeof task.revision !== 'string' || !sha256.test(task.revision) || ![task.title,task.goal,task.status].every(v => typeof v === 'string') ||
      !Array.isArray(decisions)) throw new Error('The requested project is unavailable.');
  const safeDecisions = decisions.map(decision => {
    const {id,text,check,revision} = decision ?? {};
    if (!(typeof id === 'string' || Number.isSafeInteger(id)) || typeof text !== 'string' ||
        (check != null && typeof check !== 'string') ||
        (revision != null && typeof revision !== 'string' && !Number.isSafeInteger(revision))) {
      throw new Error('The project decision could not be read.');
    }
    return {id,text,check,revision};
  });
  return {task:{id:task.id,title:task.title,goal:task.goal,status:task.status,revision:task.revision},
    decisions:safeDecisions, draft:verifiedDraft(view.draft)};
}

// A finished piece of Beta 1 work the owner let this seat read: typed fields only, and the result's and the receipt's
// digests checked here again before anything is shown.
export function completedWork(view, expectedTask) {
  const base = currentAssignment({ ...view, draft: { path: 'unused', sha256: createHash('sha256').update('', 'utf8').digest('hex'), text: '' } }, expectedTask);
  const c = view?.completed ?? {};
  const r = c.result ?? {};
  const receiptText = JSON.stringify(c.receipt, null, 2);
  if (typeof c.project?.id !== 'string' || !/^P-[a-f0-9]{8}$/.test(c.project.id) || typeof r.text !== 'string' || typeof r.path !== 'string' ||
      !sha256.test(r.sha256 ?? '') || createHash('sha256').update(r.text, 'utf8').digest('hex') !== r.sha256 || !Number.isSafeInteger(r.bytes) ||
      Buffer.byteLength(r.text, 'utf8') !== r.bytes || !sha256.test(c.receiptId ?? '') || c.receipt?.receiptId !== c.receiptId ||
      typeof receiptText !== 'string' || createHash('sha256').update(receiptText, 'utf8').digest('hex') !== c.receiptDownloadSha256) {
    throw new Error('The finished work did not match its receipt.');
  }
  return { task: base.task, decisions: base.decisions,
    completed: { project: { id: c.project.id, title: String(c.project.title ?? '') },
      result: { task: String(r.task), attempt: r.attempt, ai: String(r.ai), path: r.path, sha256: r.sha256, bytes: r.bytes, text: r.text },
      receiptId: c.receiptId, receiptDownloadSha256: c.receiptDownloadSha256, receipt: c.receipt } };
}

export function handedDraft(view, expectedTask) {
  const { project, work } = view?.context ?? {};
  if (!project || !work || !Array.isArray(project.decisions) ||
      typeof project.task_id !== 'string' || (expectedTask && project.task_id !== expectedTask)) {
    throw new Error('The shared project differs from the requested project.');
  }
  if (!Array.isArray(view.drafts) || view.drafts.length !== 1) {
    throw new Error('This seat needs exactly one handed draft. Verify its handoff in the workspace.');
  }
  return {
    task: { id: project.task_id, title: project.title, goal: project.goal, status: project.status,
      next_actor: work.next_actor, next_item: work.next_item, stopped: view.stopped },
    decisions: project.decisions.map(({id, text, check, revision}) => ({id, text, check, revision})),
    draft: verifiedDraft(view.drafts[0])
  };
}

async function readProject(dataDir, readCurrent, completed = false) {
  const cli = fileURLToPath(new URL('./terminal-mcp.mjs', import.meta.url));
  const mode = completed ? '--shared-project-completed-read' : readCurrent ? '--shared-project-read' : '--shared-project';
  const child = spawn(process.execPath, [cli, mode, '--client', 'claude', '--data-dir', dataDir],
    {windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
  const lines = createInterface({input: child.stdout, crlfDelay: Infinity});
  const iterator = lines[Symbol.asyncIterator]();
  const timer = setTimeout(() => child.kill(), 20000);
  // Broken pipes and missing replies are reported through the same read-only failure.
  child.stdin.on('error', () => {});
  child.on('error', () => lines.close());
  function send(message) {
    child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...message}) + '\n');
  }
  async function receive(id) {
    const {value, done} = await iterator.next();
    if (done) throw new Error('Project connection unavailable. Open the shared workspace and try again.');
    const reply = JSON.parse(value);
    if (reply.id !== id || !reply.result || reply.error || reply.result.isError) {
      throw new Error('The project connection could not open this seat’s current project.');
    }
    return reply.result;
  }
  try {
    send({id:1, method:'initialize', params:{protocolVersion:'2025-11-25', capabilities:{},
      clientInfo:{name:'spiralmesh-handoff-reader', version:'1'}}});
    const peer = await receive(1);
    if (peer.serverInfo?.name !== 'spiralmesh-shared-project') throw new Error('Unexpected project server.');
    send({method:'notifications/initialized'});
    send({id:2, method:'tools/call', params:{name:'continue_this_project', arguments:{}}});
    const result = await receive(2);
    return JSON.parse(result.content.find(item => item.type === 'text').text);
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    lines.close();
    child.kill();
  }
}

async function main() {
  const {values} = parseArgs({options:{'data-dir':{type:'string'}, 'task':{type:'string'},'current-assignment':{type:'boolean'},
    'completed-work':{type:'boolean'}}});
  const dir = values['data-dir'];
  if (!dir || !isAbsolute(dir) || (values.task && !taskId.test(values.task))) {
    throw new Error('Supply --data-dir with a local absolute folder and optionally --task with a task ID.');
  }
  const readCurrent = values['current-assignment'];
  const completed = values['completed-work'];
  if ((readCurrent || completed) && !values.task) throw new Error('Supply the expected project ID with --task for this read.');
  if (readCurrent && completed) throw new Error('Choose one read.');
  const project = await readProject(dir, readCurrent, completed);
  const result = completed ? project : readCurrent ? currentAssignment(project, values.task) : handedDraft(project, values.task);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    const message = error instanceof SyntaxError ? 'The project server returned an invalid response.' : error.message;
    process.stderr.write(message + '\n');
    process.exitCode = 1;
  });
}
