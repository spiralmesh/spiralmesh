#!/usr/bin/env node
// SPIRALMESH Beta 1 work tools for a chat in the person's own Codex app, on the person's own ChatGPT plan (route (ii),
// THE_BRIDGE's item 4). The person's Codex app starts this file from the SPIRALMESH Codex folder (src/connector-setup.js
// codexWorkProject); SPIRALMESH never starts Codex. It runs the work bridge of bin/terminal-mcp.mjs in its app mode
// (--brain-work-app --client codex) with the default data folder and takes no arguments, so the folder's file names exactly
// one argument: this file's path. Another data folder uses the flag form of bin/terminal-mcp.mjs.
import { runCodexWorkEntry } from './terminal-mcp.mjs';

await runCodexWorkEntry(process.argv.slice(2));
