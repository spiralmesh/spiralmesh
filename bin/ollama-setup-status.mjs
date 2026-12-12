#!/usr/bin/env node
import { ollamaSetupStatus } from '../src/ollama-setup-status.js';

try {
  if (process.argv.length !== 2) throw Error();
  process.stdout.write(JSON.stringify(ollamaSetupStatus()) + '\n');
} catch {
  // Never forward arguments, an exception, a stack, or process data to the tool log.
  process.stderr.write('Local Ollama setup diagnostic unavailable.\n');
  process.exitCode = 1;
}
