# SPIRALMESH Beta 1

SPIRALMESH lets the AI apps you already use on your Windows PC work on one project together: Claude Code on your own
Claude plan, and the Codex app on your own ChatGPT plan. You ask once, in your own words. SPIRALMESH proposes a plan, you
approve it once, and the AIs take the tasks in order. Each piece of work is checked by a different AI than the one that
did it, unless you choose to leave a task unchecked. Every step goes into a receipt, and Stop everything is always on
screen.

SPIRALMESH is free and open source under the Apache License 2.0. This is a beta: try it on small projects first.

SPIRALMESH is not made or endorsed by Anthropic or OpenAI.

## What you need

- Windows 11, 64-bit (x64).
- Claude Code, installed with Anthropic's native Windows installer (it puts `claude.exe` in `.local\bin` in your user
  folder) and signed in with your own Claude plan. A Claude Code installed through npm is not found.
- The Codex app, signed in with your own ChatGPT plan.

SPIRALMESH does not sign you in to either app and never reads a password or a key; it only checks that Claude Code reports
a sign-in with a Claude plan. Each plan's own usage limits apply, and SPIRALMESH sets no dollar cap. The AI apps you
approve receive what their tasks need; SPIRALMESH itself emails, publishes, submits and pays for nothing.

## Start

1. Download `SPIRALMESH-Beta1-Windows.zip` from this repository's Releases page. Not the green Code button: that copy
   has no Node.js runtime and cannot run.
2. Check it. In PowerShell, `Get-FileHash .\SPIRALMESH-Beta1-Windows.zip` must show the SHA-256 given in the release
   notes (in Command Prompt: `certutil -hashfile SPIRALMESH-Beta1-Windows.zip SHA256`).
3. If Windows shows an Unblock box in the ZIP's Properties, tick it, so Windows does not stop the scripts inside. Unpack
   all of it into a folder of its own whose path has none of these characters: `" % ! ^ & | < >`.
4. Keep that folder: SPIRALMESH runs from it and saves your projects inside it, in `.spiralmesh-workspace`.
5. In that folder, run `make-shortcut.cmd` once. It puts a SPIRALMESH shortcut on your desktop. It needs no administrator
   rights and no internet, and it leaves an existing shortcut with the same name as it is.
6. Start SPIRALMESH from the shortcut. A SPIRALMESH window opens (leave it open while you work), and the page opens in
   your browser.
7. Open Team and setup once, and make the SPIRALMESH Codex folder that the Codex app uses.

The guide, [docs/BETA1-GUIDE.md](docs/BETA1-GUIDE.md), goes through every screen.

## How a project runs

- **Ask.** Type what you want done, in your own words. You can add text files.
- **Plan.** SPIRALMESH's starter planner proposes a plan from your words; no AI is used for it. Each task names the AI that
  does it, its backup, who pays, and what must be true.
- **Approve once.** Your one approval covers the plan's tasks, in order, and nothing outside them.
- **Work.** A Claude Code task starts in the Claude Code window you open from the project screen. A Codex task starts when
  you type one fixed line in a new Codex chat in the SPIRALMESH Codex folder; the screen shows the line, with Copy. You
  copy no work between the AIs.
- **Checks.** The other AI checks each piece of work against what must be true. A change to a requirement comes to you as
  one yes or no.
- **Finished.** The results are drafts for you to review. The receipt names who did and who checked each part, under which
  decisions, and whose plan paid. Nothing is emailed, submitted, signed or paid.

## Coming features

Not in this beta yet: Local AI, your own API key, Gemini and Grok through the Article 11 AI Connector, role titles for your
AIs (you can already name them), and a page for each AI in that AI's own words.

## Check this copy

In the SPIRALMESH folder, run `.\spiralmesh.cmd verify` in PowerShell, or `spiralmesh.cmd verify` in Command Prompt. It
checks the files against `SHA256SUMS` and runs the tests and, in Chrome or Edge, the browser journeys, offline, with
stand-in AIs. Some tests of the earlier workbench need Docker and a pinned test image, and are skipped without them. With
Docker, the check on our test PC has stopped at one of those tests (in `test/cloud-route.test.js` or
`test/recovery-trial-budget.test.js`) a few times, and the next run passed; the cause is not yet known. If the check
stops there, run it again, or run that file on its own.

The line at the bottom of the SPIRALMESH page names the package version, 0.8.8-beta.9: that is Beta 1.

## This repository and the download

- The download ZIP is what you run. It holds this repository's files and the Node.js 26.14.0 runtime in `runtime/`:
  official binaries from nodejs.org, which `runtime/README.md` names with their SHA-256.
- This repository leaves out those two Node.js binaries (the Linux one is larger than GitHub allows for one file). To run
  a clone, put the official binaries in `runtime/` first; `SHA256SUMS` lists them with the rest of the download.
- The repository also carries the code of the earlier SPIRALMESH workbench, with its examples, tests and evidence and
  four of its documents (`docs/CLEAN-WINDOWS.md`, `docs/CONNECTOR.md`, `docs/CUSTOMER-WORKERS.md` and
  `docs/SOURCE_RECOVERY.md`). Beta 1's screens
  do not show it, and Beta 1 does not support its cloud and local routes.

## Feedback and security

- To report a bug or suggest an idea, open an issue in this repository: Issues, then New issue. Issues are public, so
  leave out anything private.
- To report a security problem, please use the private route in [SECURITY.md](SECURITY.md).

## License

Apache License 2.0: see [LICENSE](LICENSE). [NOTICE](NOTICE) covers the trademarks and the third-party software, and
[CREDITS.md](CREDITS.md) names who made it.
