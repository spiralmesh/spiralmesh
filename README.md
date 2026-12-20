# SPIRALMESH Central Neural Brain · Beta 1.2 RC2

A Windows workspace for coordinating a project across AI applications. Keep the request, current decisions,
selected files, work in progress, results and receipts together. Start with [the first-use guide](START_HERE.md).
Windows 11 x64 prerelease · packaging revision P1. Try it with fictional projects only.
Keep your earlier installation intact. Online sharing is off by default. No hosted access is included.

**First try** — Extract the entire Windows ZIP to a new folder and double-click
`spiralmesh.cmd`. Choose **New project**, type “Write a three-step tea guide for two people”
and choose **Propose a plan**. Pause there to inspect the work before authorizing any AI app.
The plan stays on this PC. Close the launcher and reopen the same file to find the saved project.
The [first-use guide](START_HERE.md) covers optional sign-in and how to stop.

SPIRALMESH is not made or endorsed by Anthropic or OpenAI.

## What you can use

- **On this PC** you can plan in plain English, check who will receive selected files, review the proposed
  work, correct decisions and return to saved work. Review [privacy and permissions](PRIVACY.md)
  before sharing. One approval covers the current plan. Review requests for changes separately.
- **Claude Code and Codex** work in their own applications. Use the current task line in the named app and
  folder when prompted. A Claude Code task starts when you type one line in the Claude Code window you
  open from the project screen. A Codex task starts when you type one line in a new Codex chat in the SPIRALMESH Codex folder. The screen shows each line, with Copy, and each line ends with a code that names its task. Use the latest task code. For the dedicated window's sign-in check,
  SPIRALMESH does not use your password or API key. It only checks what kind of sign-in Claude Code reports.
- **Claude and ChatGPT** require an invited pilot account for online sharing. Gemini and Grok are experimental. Multiple
  chats in one app can share a seat. On Home, **Connect Article 11** uses a separate hosted service.
  The desktop keeps its sign-in in memory. Hosted access is unavailable while the pilot is off.
- **Local AI** requires a supported, approved local connection and a verified model. No local model is
  included. A name on a partner list does not indicate an active model. Check [the limitations](RELEASE_STATUS.md).

A task can be offered, accepted or declined. Review who actually checked each result and any work left
unchecked. Inspect the draft before using it. You decide whether to publish or send it.

## If you have Beta 1 or Beta 1.1

1. Close SPIRALMESH (its window), any SPIRALMESH Claude window, and the Codex app.
2. Leave the old installation and its shortcut in place. Back up its entire folder, including the hidden
   `.spiralmesh-workspace`, to a private local location. Keep that backup closed.
3. Extract `SPIRALMESH-Beta1.2-RC2-P1-Windows.zip` into a fresh folder. Choose a location whose path has none of these characters: `" % ! ^ & | < >`. Start there with a fictional project.
   Use the old version in its original location to read your earlier results. Do not copy an older installation
   over this one, move a running job or merge workspace folders.
4. This candidate uses the same workspace folder name. To recover with the same version, stop both copies
   first and restore a complete offline backup to its original path. Never open a newer working copy with
   an older app. If a data check fails, leave the affected folder intact.
5. For rollback, close this version completely and open the untouched older installation. New work stays
   with the new version. Stop remote work and check its status first. Restore cannot recall shared copies.

A pre-existing SPIRALMESH Codex folder may still point to your old app. Check the path before trusting it.
If setup reports a conflict, close both apps. Preserve the old folder and any personal files. Use the earlier
app for existing work until you can set up a separate folder safely.

## What the Claude Code window does

Open Claude Code opens your own Claude Code in a new window, with only SPIRALMESH's four tools: `continue_this_project`,
`read_project_file`, `save_task_result` and `report_blocked`. The window keeps the privacy switches you set: each of
`DISABLE_TELEMETRY`, `DO_NOT_TRACK`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and `CLAUDE_CODE_DISABLE_FEATURE_FLAGS`
that you set as a Windows environment variable, or in the `env` block of Claude Code's own settings file, goes into the
window with your value, and SPIRALMESH turns the first and the third on itself unless you set them. To see the second
kind, SPIRALMESH opens that settings file (`settings.json` in the folder of Claude Code) and looks only at those four
names in its `env` block; it uses nothing else from the file, keeps nothing of it and changes nothing in it. Where both
places name a switch, the value in the settings file is the one carried. If that file cannot be read as settings, the
window turns all four on and says so; a value there that is a list or an object, or that holds a control character,
counts as that switch being on. A switch you set in Windows while SPIRALMESH is running is seen after you close
SPIRALMESH and start it again. The window asks Claude Code for no development channel, and SPIRALMESH does not ring the
window: you type the line.

Whichever account your Claude Code is signed in with pays. The window names what Claude Code reports that sign-in to be.
When the report is not a Claude plan, the window says which account pays and waits for you to press Enter before Claude
Code starts. Only Enter alone opens it: if you type anything first, or close the window, Claude Code is not opened. A
key pressed before that line is shown does not count. The project screen and the receipt show what each window
reported beside who pays; SPIRALMESH does not verify it.

Apart from those four switches, the window gets none of your own environment variables: no key, no provider setting,
no proxy or certificate setting, no `CLAUDE_CONFIG_DIR` and no model choice. The window also opens Claude Code so that
the settings file of Claude Code is left aside. Claude Code signs in there with a sign-in that Claude Code has stored:
your Claude plan, or an Anthropic Console account. If your Claude Code signs in only through an environment variable or
a settings entry, or if you moved the folder of Claude Code with `CLAUDE_CONFIG_DIR`, the window reports no sign-in, or
a different one than your own Claude Code uses; the window names the sign-in found before Claude Code starts. If your PC
reaches the internet only through a proxy that you set as a variable, Claude Code in that window cannot connect.

## Check this copy

Check the ZIP hash against the release hash before opening it. From the extracted folder, the optional
PowerShell command `.\spiralmesh.cmd verify` compares the installed files against `SHA256SUMS`.
This check runs at startup as well. It leaves your workspace alone. It does not run automated project tests
or prove who created an archive. If a file is changed or unexpected, keep your data and extract a fresh copy.
The line at the bottom of the SPIRALMESH page says SPIRALMESH Beta 1.2 RC2 and names the package version, 1.2.0-rc.2.

## Help and license

[Report a bug or suggest an idea](https://github.com/spiralmesh/spiralmesh/issues/new/choose).
Public issues are visible to everyone. Use fictional examples only and leave out project files, receipts,
account details and sign-in links.
For security concerns, use [the private reporting instructions](SECURITY.md).
See the [Apache License 2.0](LICENSE), [trademarks and notices](NOTICE),
[third-party software](docs/THIRD-PARTY-NOTICES.md) and [credits](CREDITS.md).
