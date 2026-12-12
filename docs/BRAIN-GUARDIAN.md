# The Shared Brain's integrity hold and the Brain Guardian

SPIRALMESH Beta 1.

## What protects the Shared Brain

- **A check before every action.** Before SPIRALMESH approves a plan, hands a task to an AI, delivers that task's material or accepts a result, it checks three things:
  - the event chain;
  - the append-only triggers;
  - every record the work reads, against the event that wrote it (`src/brain-integrity.js`).

  If anything does not match, new work is held until a good copy is restored. While held, Stop, the screens and the saved files keep working. Nothing is repaired automatically.
- **Data, not orders.** Every delivery to an AI marks which parts are the owner's instructions and which are information:
  - **Instructions:** the ask, the goal, the decisions, the approved plan and the task.
  - **Information:** the inputs.

  SPIRALMESH stamps each input's writer from the connection that saved it, never from the text. A saved note cannot add a task, change the payer, count as a check or become a decision (`test/brain-note-permission.test.js`).
- **Fixed bells.** The bell that wakes Claude carries numbers and ids only, never a title or other text.
- **A check is the reviewer's judgment.** The screens say "Reviewer approved (Codex)", never a bare "Pass". SPIRALMESH runs no tests in this build.
- **Open Claude Code verifies the Claude Code app.** Windows checks that its signature is valid and Anthropic's. The same bytes must still be there right before the window starts.

## The Brain Guardian, on demand

```
node bin/brain-guardian.mjs --data-dir <your SPIRALMESH data folder>
node bin/brain-guardian.mjs --data-dir <folder> --record-baseline
```

Record the baseline once, when your AI settings are as you want them. Record it again after you change them on purpose.

The Guardian reports four things:
- the Shared Brain;
- the plain copy, as current, behind (stale) or different (an alarm);
- SPIRALMESH's own files against `SHA256SUMS`;
- the AI instruction and settings files against your baseline.

It exits 0 with no alarm, 1 on an alarm and 2 when it could not check.

It is read-only. The only file it ever writes is `guardian/baseline.json`, and only when asked, holding digests only. It prints labels: no file content, no AI note and no folder path. It makes no model call and sends nothing.

The files it watches, by digest:
- `.claude/settings.json` (whose hooks run in the Claude window);
- `.claude/CLAUDE.md`;
- `.codex/config.toml`, your own Codex settings. In Beta 1, SPIRALMESH starts no Codex: Codex runs in your own Codex app,
  with your own Codex settings, so this check is a first line of defense, not a second one;
- `.codex/AGENTS.md`;
- `SPIRALMESH Codex/.codex/config.toml` in your user folder: the one file that the Make the SPIRALMESH Codex folder button on
  Team and setup writes. It names the program the Codex app starts for SPIRALMESH. Until you make that folder, the file is
  not there, and that is not reported. If you make the folder after recording the baseline, the Guardian reports this
  file as added, an alarm, until you record the baseline again. A baseline recorded by an earlier build names this file
  under "Not in the baseline yet" until you record the baseline again;
- Claude Code's managed settings (`ProgramData/ClaudeCode/managed-settings.json`);
- the Claude window's own folder, `<data>/brain-work-claude`. SPIRALMESH creates it empty, so anything that appears there is reported.

It never reads a sign-in or credential file.

## Limits, stated

- **A full rewrite passes locally.** A consistent rewrite of the whole store on this PC passes these local checks. Only a fingerprint kept off this PC catches that. The Guardian prints the history fingerprint (the chain head). Keeping it elsewhere is the owner's choice and is not in this build.
- **No schedule.** Run the Guardian when you want. This beta does not schedule it.
- **The baseline lives on this PC.** Someone who can rewrite it can hide a change from it.
