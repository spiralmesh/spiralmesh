#!/usr/bin/env node
// Local comparison only: neither Workbench nor its database is contacted by this command.
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { canonical } from '../src/canon.js';
import { verifyReceipt } from '../src/jobs.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pin = /^[a-f0-9]{64}$/;
const exactKeys = (object, keys) => object && !Array.isArray(object) &&
  typeof object === 'object' && Object.keys(object).sort().join(',') === [...keys].sort().join(',');

export async function compareWorkbenchReference(receipt, checkpoint, exported) {
  if (!exactKeys(exported, ['packet', 'packet_sha256'])) throw Error('Expected a Workbench packet export');
  const packet = exported.packet;
  if (!exactKeys(packet, ['schema', 'sources', 'history', 'report', 'include_notes']) ||
      packet.schema !== 'spiralmesh.workbench.packet.v0' || packet.include_notes !== false || packet.report !== null) {
    throw Error('Choose a Workbench references-only packet exported with include_notes=false');
  }
  if (!Array.isArray(packet.sources) || !packet.sources.length || packet.sources.length > 24 ||
      packet.sources.some(s => !exactKeys(s, ['name', 'bytes', 'sha256']) ||
        typeof s.name !== 'string' || !Number.isSafeInteger(s.bytes) || s.bytes < 0 || !pin.test(s.sha256)) ||
      !exactKeys(packet.history, ['status', 'revision', 'saved_sha256', 'events']) ||
      !['planned','running','done','blocked','unknown'].includes(packet.history.status) ||
      !Number.isInteger(packet.history.revision) || packet.history.revision < 0 || packet.history.revision > 65535 ||
      !(packet.history.saved_sha256 === null || pin.test(packet.history.saved_sha256)) ||
      !Array.isArray(packet.history.events) || packet.history.events.length > 100 ||
      packet.history.events.some(event => typeof event !== 'string' || !/^[a-z_]{1,32}$/.test(event))) {
    throw Error('Invalid Workbench reference metadata');
  }
  const packetDigest = hash(canonical(packet));
  if (packetDigest !== exported.packet_sha256) throw Error('Workbench packet digest mismatch');
  if (!checkpoint || !receipt || checkpoint.jobId !== receipt.job?.id) throw Error('The selected checkpoint must identify the catalog job');
  const verified = await verifyReceipt(receipt, checkpoint);
  if (!verified.ok || !verified.anchored) throw Error('Catalog receipt or checkpoint failed verification');
  const acceptance = receipt.acceptance;
  if (receipt.job.projectRunner !== 'club-catalog.v1' || receipt.job.status !== 'complete' || acceptance?.exception !== false) {
    throw Error('A checked and accepted catalog job is required');
  }
  const candidate = receipt.candidates.find(c => c.version === acceptance.version && c.hash === acceptance.candidateHash);
  if (!candidate || typeof candidate.content !== 'string' || hash(candidate.content) !== acceptance.candidateHash) {
    throw Error('Accepted catalog artifact hash mismatch');
  }
  const byteCount = Buffer.byteLength(candidate.content, 'utf8');
  const matches = packet.sources.filter(s => s.name === 'catalog-settings.json');
  if (matches.length !== 1 || matches[0].bytes !== byteCount || matches[0].sha256 !== candidate.hash) {
    throw Error('Workbench has no unique source reference matching the accepted catalog settings');
  }
  return {
    format: 'spiralmesh.workbench-reference.v1', verified: true,
    catalogJobId: receipt.job.id, catalogVersion: candidate.version, catalogReceiptDigest: receipt.payloadDigest,
    checkpointHead: checkpoint.head, workbenchPacketDigest: packetDigest,
    source: { name: 'catalog-settings.json', sha256: candidate.hash, bytes: byteCount },
    workbenchStatus: packet.history.status, workbenchRevision: packet.history.revision,
    meaning: 'The Workbench export cites the same bytes as the accepted catalog settings.',
  };
}

async function readJson(filename, maxSize) {
  if (!filename) throw Error('Provide --receipt, --checkpoint and --packet file paths');
  const s = await stat(filename);
  if (!s.isFile() || s.size > maxSize) throw Error('Input exceeds the allowed file size');
  return JSON.parse(await readFile(filename, 'utf8'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: { receipt: { type: 'string' }, checkpoint: { type: 'string' }, packet: { type: 'string' } } });
    const inputs = await Promise.all([
      readJson(values.receipt, 4 * 1024 * 1024), readJson(values.checkpoint, 8192), readJson(values.packet, 96 * 1024),
    ]);
    console.log(JSON.stringify(await compareWorkbenchReference(...inputs), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
