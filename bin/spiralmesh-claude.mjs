#!/usr/bin/env node
// SPIRALMESH connector for Claude Code in the person's own app (DESIGN-CONNECTOR-001-r2 1.1 and 2.7). It runs the connector of
// bin/terminal-mcp.mjs as --client claude with the default data folder and takes no arguments, so the one Command Prompt line
// needs exactly one argument: this file's path.
import { runEntry } from './terminal-mcp.mjs';

await runEntry('claude', process.argv.slice(2));
