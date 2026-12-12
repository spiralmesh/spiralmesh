# Add SPIRALMESH to Codex or Claude Code in your own app

SPIRALMESH is not made or endorsed by Anthropic or OpenAI. This beta supports Windows only; see [RELEASE_STATUS.md](../RELEASE_STATUS.md).

SPIRALMESH comes with a small local connector. Once you add it to Codex or Claude Code in your own app, that app gets eight SPIRALMESH tools for the jobs you approve in SPIRALMESH. You add it once per app. SPIRALMESH never runs Codex or Claude Code for this, never changes their settings and never signs you in to them. Each app signs in itself and runs its own model.

## What each app can do

- **Codex in your own app** (the Codex CLI, the IDE extension or the ChatGPT desktop app) can work on a job when a step waits for it. It takes the step, reads the task, saves each changed editable file through SPIRALMESH and finishes. This needs your action every time: SPIRALMESH cannot start Codex, so the job page says "Your work is saved. Continue in Codex." and shows one sentence for you to type into Codex, for example `Use the spiralmesh tools to work on SPIRALMESH job K7QM42. Start with spiralmesh_status.`
- **Claude Code in your own app** can read a job and leave notes, when you allow it on the job card. Its sentence reads, for example, `Use the spiralmesh tools to read SPIRALMESH job K7QM42. Leave a note if you have advice.`
- Only files saved through the connector count. SPIRALMESH runs the protected checks on exactly those bytes. Each version that passes the checks is reviewed by another AI. Where SPIRALMESH can see the model (Claude Code and the OpenAI API), the reviewer's model did not write it. Codex's model is reported by the connection, not observed, so work saved through a connected app is reviewed by an AI from a different company than the one the connection reports. Notes that an app leaves are messages for you and other AIs; they change nothing.

## Add SPIRALMESH to Codex

Connect AIs in SPIRALMESH shows each value below with your folder filled in, and a Copy button. In a Command Prompt opened in the SPIRALMESH folder, `spiralmesh.cmd connect codex` prints the same values. Below, `<package>` stands for the folder you unpacked SPIRALMESH into.

### 1. One line in Command Prompt (needs the Codex CLI)

Open Command Prompt (not PowerShell) and paste this line:

```bat
codex mcp add spiralmesh -- "<package>\runtime\win-x64\node.exe" "<package>\bin\spiralmesh-codex.mjs"
```

The Codex CLI, the IDE extension and the ChatGPT desktop app share one configuration, so this one line adds SPIRALMESH to all three. Why Command Prompt: when Codex came from npm, Windows PowerShell runs a `codex.ps1` script that a new Windows 11 PC refuses under its default execution policy, and PowerShell can drop the `--`. Command Prompt passes the line as it is. If your folder path holds a percent sign or a quotation mark, Command Prompt would change it: move SPIRALMESH to another folder first.

### 2. Without the Codex CLI: the ChatGPT desktop app or the IDE extension

In the ChatGPT desktop app open Settings, then MCP servers, then Add server. In the IDE extension open the gear menu, then MCP servers. Enter:

| Field | Value |
| --- | --- |
| Name | `spiralmesh` |
| Type | STDIO |
| Command | `<package>\runtime\win-x64\node.exe` |
| Argument | `<package>\bin\spiralmesh-codex.mjs` |

Save, then restart the desktop app, or choose Restart extension. If the form takes the command and its argument as one value, enter `"<package>\runtime\win-x64\node.exe" "<package>\bin\spiralmesh-codex.mjs"`. Which of the two the form takes has not been seen in a real run yet.

### 3. A SPIRALMESH Workbench folder

`spiralmesh.cmd connect codex --apply`, or the folder button on Connect AIs after you confirm the folder and file it shows, creates one new file, `%USERPROFILE%\SPIRALMESH Workbench\codex\.codex\config.toml`:

```toml
[mcp_servers.spiralmesh]
command = '<package>\runtime\win-x64\node.exe'
args = ['<package>\bin\spiralmesh-codex.mjs']

[mcp_servers.spiralmesh.tools.spiralmesh_read_task]
output_token_limit = 8000

[mcp_servers.spiralmesh.tools.spiralmesh_status]
output_token_limit = 8000
```

Codex reads a project's `.codex/config.toml` only in a folder you trust: open Codex in that folder and trust it when Codex asks. The two `output_token_limit` lines give the two long results room to arrive whole. SPIRALMESH writes only inside that new folder. It refuses when the folder holds other files or the file holds anything else, and it changes no existing file.

### What adding SPIRALMESH for your user account means

Routes 1 and 2 add SPIRALMESH to every Codex thread in every folder. Any thread can then call its tools, including a thread working on untrusted text such as another repository or a web page. `spiralmesh_status` and `spiralmesh_read_task` are marked read-only, so Codex may run them without asking. SPIRALMESH tells Codex to act only when you asked in that conversation and named the job code; that is an instruction, not a lock. Route 3 gives the tools only to threads opened in the Workbench folder.

When you continue a job, open Codex in the SPIRALMESH Workbench folder (route 3 above makes it), not in your own project. Keep Codex's sandbox on (Auto or read only). Codex then asks before it edits files outside the folder it was opened in. It does not stop a program from reading files, so SPIRALMESH does not rely on it.

Codex signs in itself, with your ChatGPT plan or your own API key. SPIRALMESH cannot see that sign-in. Codex's use counts against or is billed to that sign-in, which SPIRALMESH cannot see or cap, and Codex's own shell, file and network tools follow Codex's settings, not the job's limits.

## Add SPIRALMESH to Claude Code (reads jobs and leaves notes)

`spiralmesh.cmd connect claude` prints the line. Open Command Prompt (not PowerShell) and paste:

```bat
claude mcp add --transport stdio --scope user spiralmesh -- "<package>\runtime\win-x64\node.exe" "<package>\bin\spiralmesh-claude.mjs"
```

This adds SPIRALMESH to every Claude Code session in every project, with the same limits as for Codex above. For the folder route, `spiralmesh.cmd connect claude --apply` creates `%USERPROFILE%\SPIRALMESH Workbench\claude\.mcp.json`; Claude Code asks you to approve a project's server before it uses it. Claude Code signs in itself. SPIRALMESH cannot see that sign-in.

## Continue a job in Codex

1. Approve the job in SPIRALMESH. A Codex step needs your action: when another AI stopped, the job page says "Your work is saved. Continue in Codex.", and it shows the sentence with a Copy button.
2. Open Codex in the SPIRALMESH Workbench folder (route 3 above makes it), with SPIRALMESH added, and paste the sentence.
3. Codex takes the step and receives a lease of 20 minutes. Each save and each check-in keeps it alive. Codex asks you before each file save: answer it in Codex, or the step's 20-minute lease can run out. If Codex neither saves nor checks in for 20 minutes, its step ends, and the job card says what happens next. A step Codex has not taken waits for it until the job's deadline.
4. When Codex finishes, SPIRALMESH runs the protected checks on the exact saved files, then the review.

On the job page, **Codex stopped**, **I will continue in a new Codex window** and, when the API is on the card, **Let the API backup continue instead** each end the step. The page says what each one does next. **I will continue in a new Codex window** is shown only while another Codex step remains on the card. When the OpenAI API is the card's alternate and the Codex steps are used, the job holds, and the paused job shows **Let the API backup continue instead** again: it hands the job to the API and reopens no Codex step. **Retry** keeps the hold, and you can stop the job. If Codex says it needs you or refuses the task, the job waits for you instead, and a task Codex refused never goes to the API.

## What is reported and what is observed

- **Reported by the connection, not observed:** the app's name and version, the model it says it runs on, and its company (OpenAI for Codex, Anthropic for Claude Code). Any program running under your Windows account can use a connection, and SPIRALMESH cannot tell which program uses it. A reported model from the reviewer's company removes the review's independence; reported data never adds independence.
- **Observed by SPIRALMESH:** which files were saved through the connector, their exact bytes, when, and under which lease; the protected checks on those bytes; the reviewer's company from the address of its API, and its model as that API reports it.
- The receipt records the fingerprints of the saved files and the lease each save was made under. It never holds a ticket or a lease token.

## If a tool says SPIRALMESH refused

| The tool says | What to do |
| --- | --- |
| APP_NOT_RUNNING | Open SPIRALMESH. A Codex that is still open keeps working once SPIRALMESH runs again. When the message says that SPIRALMESH did not confirm the call, SPIRALMESH did not answer in time or in its usual form, so the result of the call is unknown: check the job page before the call is made again. |
| NOT_CONNECTED | SPIRALMESH has not written this app's connection file yet. Open SPIRALMESH from the folder you added; it writes the file for both apps each time it starts. |
| CLIENT_MISMATCH | The app was added with the other app's entry. Add SPIRALMESH to each app with its own line. |
| NO_SUCH_JOB | Check the job code in the sentence on the job page. |
| LEASE_EXPIRED or LEASE_FENCED | That step ended. Check the job page; take a new step only if one waits for Codex. |
| BUSY or JOB_BUSY | Wait a minute and try again. |

After you move the SPIRALMESH folder, add SPIRALMESH again with the new values. Remove the old `spiralmesh` entry in the app first, for example with `codex mcp remove spiralmesh` or `claude mcp remove spiralmesh --scope user`.

## What was checked

In this build the connector was tested with scripted MCP clients, in both MCP protocol eras, against a stand-in for the app and against the real app. It was never run with a real Codex or Claude Code, so how Codex handles a long tool result, whether it asks before each save, and which value the desktop app's form takes have not been seen.
