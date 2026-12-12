#!/usr/bin/env node
// SPIRALMESH connector for Codex in the person's own app: the Codex CLI, the IDE extension or the ChatGPT desktop app
// (DESIGN-CONNECTOR-001-r2 1.1 and 2.6). It runs the connector of bin/terminal-mcp.mjs as --client codex with the default data
// folder and takes no arguments, so the one Command Prompt line and the desktop app's Add server form each need exactly one
// argument: this file's path.
import { runEntry } from './terminal-mcp.mjs';

await runEntry('codex', process.argv.slice(2));
