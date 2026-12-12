import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const hash = /^[a-f0-9]{64}$/;
const seat = /^ps_[a-z0-9]{8,64}$/;
// The owner can name the installed project reader. Do not let local account paths, network
// locations, shell syntax or arguments travel in an otherwise fixed-format notification.
const localReader = /^[a-z]:\/(?:[a-z0-9_-]{1,64}\/){1,8}native-demo\/Read Shared Brain\.cmd$/i;
const fail = (code, status = 409) => Object.assign(new Error(code), {code, status});
const routes = {
  codex: {from:'CODEX_ACTIVE', to:'S18_TALLY_ACTIVE', recipient:'claude', channel:'claude_code_channel'},
  claude: {from:'S18_TALLY_ACTIVE', to:'CODEX_ACTIVE', recipient:'codex', channel:'codex_chat_queue'},
};

function verifiedGrant(config, source) {
  const g = config.handoffs?.[source];
  const route = Object.hasOwn(routes, source) ? routes[source] : null;
  if (!g || !route || g.taskId !== config.taskId || !/^T-[0-9a-f]{8}$/.test(g.taskId) ||
      !hash.test(g.binding) || !seat.test(g.sourceSeat) || !seat.test(g.toSeat) || g.sourceSeat === g.toSeat ||
      typeof g.path !== 'string' || !g.path || g.path.length > 220 ||
      (g.readerPath !== undefined && (typeof g.readerPath !== 'string' || g.readerPath.length > 250 ||
        !localReader.test(g.readerPath) || /\/users\//i.test(g.readerPath))) ||
      g.fromAgent !== route.from || g.toAgent !== route.to) return null;
  const grantId = digest([g.taskId, g.binding, source, g.sourceSeat, g.toSeat, route.from, route.to, g.path]);
  return {g, route, grantId};
}

function adapterSettings(config) {
  const a = config.handoffAdapter;
  if (!a || ![a.stateDir, a.pythonExe, a.relayCli, a.relayHome].every(p => typeof p === 'string' && path.isAbsolute(p)) ||
      path.basename(a.relayCli) !== 'relay.py' || !existsSync(a.pythonExe) || !existsSync(a.relayCli) ||
      !existsSync(path.join(a.relayHome, 'relay.db'))) throw fail('PROJECT_WAKE_UNAVAILABLE', 503);
  return a;
}

function withLedger(dir, use) {
  const db = new DatabaseSync(path.join(dir, 'handoffs.sqlite'));
  try {
    db.exec(`PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS offers(
        grantId TEXT PRIMARY KEY, eventId TEXT NOT NULL UNIQUE, artifact TEXT NOT NULL,
        state TEXT NOT NULL, messageId TEXT, deliveryId TEXT
      )`);
    return use(db);
  } finally { db.close(); }
}

function pointer(grant, sha) {
  const lines = [
    `Project ${grant.taskId}. Submitted draft SHA-256 ${sha}.`,
    "Open this project's already configured continue_this_project connection and check the draft against the current decision.",
  ];
  if (grant.readerPath) lines.push(`The local project reader is ${grant.readerPath}`);
  return lines.concat([
    "Reply on this thread with the draft hash, the requirement you checked and the original Relay message ID as your correlation.",
    `Moves: submitted draft ready for independent readback | Next: ${grant.toAgent} | Waiting on: readback or a concrete blocker`,
  ]).join('\n');
}

// A matching Relay row, including its immutable request key and bytes, is the send receipt.
// A missing row after a lost child response is an unknown outcome and must never trigger a retry.
function readRelay(a, value, eventId, sha) {
  const db = new DatabaseSync(path.join(a.relayHome, 'relay.db'), {readOnly:true});
  try {
    const correlation = 'SB1-' + eventId;
    const thread = 'SPIRALMESH-PROJECT-' + value.g.taskId;
    const r = db.prepare(`SELECT m.message_id, m.created_at, m.provenance_status, d.delivery_id, d.state,
        d.delivered_at, d.acknowledged_at, d.response_message_id
        FROM messages m JOIN deliveries d USING(message_id)
        WHERE m.idempotency_key=? AND m.from_agent=? AND d.to_agent=? AND m.thread_id=?
          AND m.correlation_id=? AND m.body=? AND m.authority='discussion' AND m.message_type='coordination'`)
      .get(correlation, value.route.from, value.route.to, thread, correlation, pointer(value.g, sha));
    if (!r) return null;
    const reply = db.prepare(`SELECT m.message_id, m.created_at, m.provenance_status
        FROM messages m JOIN deliveries d USING(message_id)
        WHERE m.from_agent=? AND d.to_agent=? AND m.thread_id=? AND m.created_at>=? AND
          (m.message_id=? OR m.correlation_id IN (?,?))
        ORDER BY m.created_at,m.message_id LIMIT 1`)
      .get(value.route.to, value.route.from, thread, r.created_at, r.response_message_id ?? '', r.message_id, r.delivery_id);
    return {r, reply};
  } finally { db.close(); }
}

async function readNotification(a, value, r) {
  const file = typeof a.receipts === 'string' ? a.receipts : a.receipts?.[value.g.toAgent];
  if (typeof file !== 'string' || !path.isAbsolute(file) || !existsSync(file)) return null;
  const stream = createReadStream(file, {encoding:'utf8'});
  try {
    for await (const line of createInterface({input:stream, crlfDelay:Infinity})) {
      if (!line.includes(r.delivery_id)) continue;
      const record = JSON.parse(line);
      if (!Number.isFinite(Date.parse(record.at)) || Date.parse(record.at) < Date.parse(r.created_at)) continue;
      if (value.route.channel === 'claude_code_channel' && record.event === 'rang' &&
          record.keys?.includes('relay:' + r.delivery_id)) return {state:'written_to_client', at:record.at};
      if (value.route.channel === 'codex_chat_queue' && record.event === 'queued' &&
          record.delivery_id === r.delivery_id && record.queue_id) return {state:'client_input_queued', at:record.at};
    }
  } catch { /* No verifiable adapter receipt. The Relay observation remains valid. */ }
  finally { stream.destroy(); }
  return null;
}

export async function offerProjectHandoff(config, {client, taskId, binding, sourceSeat, artifactSha256, path:targetPath}) {
  const value = verifiedGrant(config, client);
  if (!value || taskId !== value.g.taskId || binding !== value.g.binding || targetPath !== value.g.path ||
      sourceSeat !== value.g.sourceSeat || !hash.test(artifactSha256)) throw fail('PROJECT_WAKE_NOT_GRANTED', 403);
  const a = adapterSettings(config);
  const eventId = digest([value.grantId, artifactSha256, pointer(value.g, artifactSha256)]);
  // One durable slot per owner-approved route and work revision, including across process restarts.
  const first = withLedger(a.stateDir, db => {
    const inserted = db.prepare("INSERT OR IGNORE INTO offers(grantId,eventId,artifact,state) VALUES(?,?,?,'intent')")
      .run(value.grantId, eventId, artifactSha256);
    const current = db.prepare('SELECT eventId FROM offers WHERE grantId=?').get(value.grantId);
    if (current?.eventId !== eventId) throw fail('PROJECT_WAKE_GRANT_USED');
    return inserted.changes === 1;
  });
  if (first) {
    const correlation = 'SB1-' + eventId;
    // No shell, caller-supplied prose, model call or provider credentials. The existing Relay
    // emits the ordinary delivery. The recipient's existing authorized adapter handles it.
    const env = {};
    for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TMP', 'TEMP', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'HOME'])
      if (process.env[key]) env[key] = process.env[key];
    try {
      await runFile(a.pythonExe, ['-I','-B',a.relayCli,'--home',a.relayHome,'send',
        '--from-agent',value.route.from,'--to',value.route.to,'--subject','Shared project draft ready',
        '--body',pointer(value.g, artifactSha256),'--type','coordination','--thread-id','SPIRALMESH-PROJECT-' + taskId,
        '--authority','discussion','--correlation-id',correlation,'--idempotency-key',correlation],
      {env, windowsHide:true, timeout:15_000, maxBuffer:256 * 1024});
    } catch { /* Reconcile independent storage for both failure and success. */ }
  }
  let found;
  try { found = readRelay(a, value, eventId, artifactSha256); } catch { /* Never retry an uncertain send. */ }
  if (!found) return {state:'outcome_unknown', resend:false, recipient:value.g.toAgent};
  const {r} = found;
  withLedger(a.stateDir, db => db.prepare("UPDATE offers SET state='emitted',messageId=?,deliveryId=? WHERE eventId=?")
    .run(r.message_id, r.delivery_id, eventId));
  return receipt(a, value, found);
}

async function receipt(a, value, {r, reply}) {
  const notification = await readNotification(a, value, r);
  return {
    state:reply ? 'partner_replied' : r.acknowledged_at ? 'recipient_acknowledged' : notification ? 'adapter_received' : 'relay_emitted',
    recipient:value.g.toAgent, messageId:r.message_id, deliveryId:r.delivery_id,
    relayState:r.state, relayProvenance:r.provenance_status, deliveredAt:r.delivered_at,
    notification, acknowledgedAt:r.acknowledged_at, reply:reply ? {messageId:reply.message_id, at:reply.created_at,
      relayProvenance:reply.provenance_status} : null,
  };
}

function matchesOwnerHistory(config, source, grant, current) {
  const before = grant.history;
  if (!before || source !== config.viewAs || current.sourceSeat !== grant.sourceSeat ||
      typeof before.workspace !== 'string' || !/^[a-f0-9]{32}$/.test(before.workspace) ||
      before.workspace !== current.workspace || !hash.test(current.revision) ||
      !hash.test(before.revision) || before.revision === current.revision ||
      !before.bindings || !Array.isArray(before.artifacts)) return false;
  // Authenticate the history pin against the binding of the original offer. Copying a
  // receipt into another project's local configuration must not make it visible there.
  return digest([before.workspace,grant.taskId,before.revision,before.bindings,before.artifacts]) === grant.binding;
}

// Only the owner view calls this function. An earlier charter's receipt can survive a
// correction without releasing any earlier draft bytes to the owner view or a peer.
export async function inspectProjectHandoffs(config, current) {
  const {taskId, binding} = current;
  if (taskId !== config.taskId || !hash.test(binding)) return [];
  const a = config.handoffAdapter;
  if (!a || typeof a.stateDir !== 'string' || !path.isAbsolute(a.stateDir)) return [];
  const file = path.join(a.stateDir, 'handoffs.sqlite');
  if (!existsSync(file)) return [];
  const result = [];
  for (const source of Object.keys(config.handoffs ?? {})) {
    const value = verifiedGrant(config, source);
    if (!value) continue;
    const historical = value.g.binding !== binding;
    if (historical && !matchesOwnerHistory(config, source, value.g, current)) continue;
    const item = {recipient:value.g.toAgent, path:value.g.path};
    if (historical) item.revisionScope = 'earlier';
    let row;
    try {
      const db = new DatabaseSync(file, {readOnly:true});
      try { row = db.prepare('SELECT eventId,artifact FROM offers WHERE grantId=?').get(value.grantId); }
      finally { db.close(); }
      if (!row) continue;
      if (!hash.test(row.artifact) || row.eventId !== digest([value.grantId,row.artifact,pointer(value.g,row.artifact)])) {
        if (!historical) result.push({...item, state:'receipt_unavailable'});
        continue;
      }
      item.sha256 = row.artifact;
      if (typeof a.relayHome !== 'string' || !path.isAbsolute(a.relayHome)) throw fail('PROJECT_WAKE_UNAVAILABLE');
      const found = readRelay(a, value, row.eventId, row.artifact);
      if (historical && !found) continue;
      const observed = found ? await receipt(a, value, found) : {state:'outcome_unknown'};
      result.push({...item, ...observed});
    } catch {
      if (!historical) result.push({...item, state:'receipt_unavailable'});
    }
  }
  return result;
}

export function handedArtifactFor(config, {client, taskId, binding, sourceSeat}) {
  if (!config.handoffs || !config.handoffAdapter || !Object.hasOwn(routes, client)) return [];
  const allowed = [];
  for (const source of Object.keys(config.handoffs)) {
    const value = verifiedGrant(config, source);
    if (!value || value.route.recipient !== client || sourceSeat !== value.g.toSeat ||
        taskId !== value.g.taskId || binding !== value.g.binding) continue;
    const dir = config.handoffAdapter.stateDir;
    if (!path.isAbsolute(dir) || !existsSync(path.join(dir, 'handoffs.sqlite'))) continue;
    const db = new DatabaseSync(path.join(dir, 'handoffs.sqlite'), {readOnly:true});
    try {
      const row = db.prepare('SELECT eventId,artifact,state FROM offers WHERE grantId=?').get(value.grantId);
      if (!row || !hash.test(row.artifact) || row.eventId !== digest([value.grantId, row.artifact, pointer(value.g, row.artifact)])) continue;
      if (row.state !== 'emitted') {
        // An unusually fast recipient or a restarted sender can observe the Relay delivery
        // before the writer marked it in the local ledger. Only the exact Relay row releases it.
        let reconciled;
        try { reconciled = readRelay(adapterSettings(config), value, row.eventId, row.artifact); }
        catch { continue; }
        if (!reconciled) continue;
      }
      allowed.push({path:value.g.path, sha256:row.artifact});
    } finally { db.close(); }
  }
  return allowed;
}
