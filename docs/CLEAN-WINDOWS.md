# Set up SPIRALMESH on Windows

This guide sets up the SPIRALMESH cloud route on a Windows 11 PC with an x64 processor. Claude Code builds your change, signed in the way you choose, and its own use is billed to that sign-in. If Claude Code stops before the work is finished and SPIRALMESH can confirm how it stopped, OpenAI gpt-6.2-sol continues from the files Claude Code saved; if SPIRALMESH cannot confirm it, the job holds and sends nothing to another AI. Within the job's limits, Anthropic claude-opus-5-5 reviews each version that passes your project's checks. Your project's own checks run on your PC in Docker Desktop, with no network. Codex in your own app can also build first or continue a job, and each Codex step needs your action (see [Codex in your own app](#codex-in-your-own-app-optional)). This route needs no graphics card (GPU) and no local AI model. The cloud route was tested with real providers on build 0.8.8-beta.6; this build passed its offline tests only (the download itself is checked separately before release), and no job with real providers has run on it. The [release status](../RELEASE_STATUS.md) says what has been tested and what has not.

## What you need

- A Windows 11 PC with an x64 processor, and a web browser on it.
- A way for Claude Code to sign in: your Claude plan (any plan, Team and Enterprise included), your Anthropic API key (the same key as in the next line), or another sign-in set up in Claude Code, such as a Claude Console login, Google Cloud, Microsoft Foundry or Amazon Bedrock (not seen in a real run). Claude Code's own use is billed to that sign-in; step 6 says what each choice costs.
- Your own OpenAI API key and your own Anthropic API key, on accounts set up to pay for API calls. OpenAI and Anthropic bill the calls made with these keys to your accounts. If Claude Code uses your Anthropic API key, Anthropic bills Claude Code's use to that key too.
- Docker Desktop for Windows with Linux containers; step 4 installs it.
- Optional, for a job with Codex: Codex in your own app (the Codex CLI, the IDE extension or the ChatGPT desktop app), signed in by itself. SPIRALMESH never installs, signs in or starts Codex.

Setup time, download size and disk space have not been measured on a newly installed PC yet.

## Steps

### 1. Check the ZIP

Before you open anything, compare the ZIP's SHA-256 fingerprint with the value given with the download. In Windows PowerShell, run this line and type the full path of the ZIP when it asks:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath (Read-Host 'Full path of the file to check')
```

Go on only if the two values match.

### 2. Extract the ZIP

In Explorer, choose **Extract All** and extract the whole ZIP into a new, empty folder. Keep that folder: SPIRALMESH saves your jobs inside it.

### 3. Open SPIRALMESH

In the extracted folder, double-click **Open SPIRALMESH.cmd**. A SPIRALMESH window opens and stays open while the app runs. SPIRALMESH includes its own Node.js runtime (version 26.14.0), so you do not install Node.js or run npm. The app then opens in your web browser at this computer's own address. If Windows shows a prompt, read it before you answer. The SPIRALMESH window also prints a private link that signs you in to the app on this PC: do not share it.

### 4. Install Docker Desktop and get the pinned test image

1. Install Docker Desktop with Docker's official Windows installer and follow its prompts. [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/)
2. Check Docker's own license and system requirements for your use.
3. Start Docker Desktop with Linux containers and its containerd image store.
4. If an installer asks you to restart Windows, sign in again as the same Windows user and double-click **Open SPIRALMESH.cmd** again in the same folder.
5. In SPIRALMESH, press **Connect AIs**. Lower on that page, **Recovery setup** lists **Claude Code** and **Isolated test runner**.
6. If **Isolated test runner** says **Needs setup**, press **Start Docker Desktop** or **Download the pinned Node image (77 MB)**, whichever is offered. Then press **Recheck setup** until it says **Ready**. If neither button is offered, the pinned image is already there but its test run did not pass: read the message under **Isolated test runner**, because pressing **Recheck setup** again may not change it.

SPIRALMESH checks the image's pinned identity before it uses it. Allow about 77 MB of download and about 323 MB of disk space for the image, as measured on one PC. The **Recovery setup** list on the home page also shows **Local builder** and **Independent local reviewer**. The cloud route does not use them: do not press **Prepare local workers**, which can download the local model files (about 31.78 GB in total).

### 5. Install Claude Code 2.1.332

SPIRALMESH works only with Claude Code 2.1.332, the official, unmodified Windows x64 client.

1. In PowerShell, run `& ([scriptblock]::Create((irm https://claude.ai/install.ps1))) 2.1.332`. Before SPIRALMESH starts Claude Code, it checks that the installed client's SHA-256 matches the value this release pins for version 2.1.332.
2. Run `claude --version` and check that it prints 2.1.332.

You sign Claude Code in, or choose your Anthropic API key for it, in step 6.

Claude Code updates itself in the background and can later remove version 2.1.332. Sessions that SPIRALMESH starts run with automatic updates off, but updates outside SPIRALMESH can still remove it. If that happens, SPIRALMESH stops before it starts Claude Code and says so, and your saved work stays: run the install line above again. Turning off updates in Claude Code's own settings keeps 2.1.332 but also stops newer Claude Code fixes; that choice is yours.

### 6. Choose how Claude Code signs in

Claude Code's own use is billed to the sign-in it uses, never by SPIRALMESH, and never counts under the dollar cap you set in step 10. On the home page, press **Connect AIs** and find **How Claude Code signs in** under **Claude Code on this PC**. Nothing is chosen there the first time, and SPIRALMESH chooses nothing for you. Your pick is saved (the choice only, never a key) and shown again, and before each start you confirm it and how its use is billed.

1. Read the three options and the cost line under each, then pick one:
   - **My Claude plan**: Claude Code signs in with your Claude plan, any plan, Team and Enterprise included. Its use counts against the plan. If paid usage credits are on in your Claude account, use past the plan's limits is charged to that account. To keep to what your plan includes, turn paid usage credits off at [claude.ai/settings/usage](https://claude.ai/settings/usage); SPIRALMESH cannot read that setting.
   - **My Anthropic API key**: SPIRALMESH gives Claude Code the Anthropic key you type in step 7 for the reviewer, only through ANTHROPIC_API_KEY in Claude Code's own process. Anthropic bills each use to that key at API prices. SPIRALMESH cannot cap Claude Code's spending; Stop, or the end of the 30 minutes, ends Claude Code's session, and a request already sent may still be billed. To limit dollars, set a spend limit in the Claude Console for that key's account before you start. This option works on the cloud route, or when Claude Code is first and Codex continues.
   - **Another sign-in set up in Claude Code**: Claude Code uses a sign-in you set up in it yourself, such as a Claude Console login, an API key helper, Google Cloud, Microsoft Foundry, a Claude apps gateway or Amazon Bedrock (not seen in a real run), or an Anthropic API key you set in ANTHROPIC_API_KEY. The company that provides that sign-in bills its use, and SPIRALMESH cannot cap that spending; Stop, or the end of the 30 minutes, ends Claude Code's session, and a request already sent may still be billed. A bearer token (ANTHROPIC_AUTH_TOKEN) is shown as billing unknown, because SPIRALMESH cannot tell who bills it. To limit dollars, use that account's own spending controls, if it has them.
2. Set up the option you picked:
   - **My Claude plan**: in PowerShell, run `claude`, complete Claude Code's own sign-in with your Claude account, then close Claude Code. Instead, you can create a token with `claude setup-token` and set it as the Windows user environment variable CLAUDE_CODE_OAUTH_TOKEN. Do not put that token in the env block of Claude Code's user settings: SPIRALMESH does not use it from there, and it refuses the start (CLAUDE_PLAN_TOKEN_IN_SETTINGS). If another sign-in setting, such as ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or CLAUDE_CODE_USE_BEDROCK, is set in Windows or in Claude Code's user settings, remove it: Claude Code can use it instead of your plan, and SPIRALMESH refuses the start when Claude Code reports a sign-in that does not match your pick.
   - **My Anthropic API key**: nothing to set up in Claude Code. You type the key in step 7. When Claude Code starts with the key, it may ask whether to use it; step 12 says how to answer.
   - **Another sign-in set up in Claude Code**: set it up as [Claude Code's authentication guide](https://code.claude.com/docs/en/authentication) describes, with Windows user environment variables or in the env block of Claude Code's user settings (settings.json in the .claude folder of your Windows profile, or in the folder that CLAUDE_CONFIG_DIR names). SPIRALMESH gives the session it starts the documented sign-in variables from those two places and the key helper commands from that file (apiKeyHelper, awsAuthRefresh, awsCredentialExport and gcpAuthRefresh); Claude Code's other user settings do not apply in that session.
3. If you changed a Windows environment variable while SPIRALMESH was open, close SPIRALMESH (press Ctrl+C in its window) and double-click **Open SPIRALMESH.cmd** again, so that it sees the change.
4. Press **Recheck setup**. **Claude Code** now checks the sign-in you picked, as each start checks it: **Ready with** your pick, **Not ready with** your pick and why, or **Choose a sign-in**. With **My Anthropic API key** it checks Claude Code with the key you type in step 7, so until then it says **Not ready with My Anthropic API key**; it also says that Claude Code asks whether to use that key the first time it finds it, and keeps your answer (step 12 says how to answer). The line **Claude Code's own sign-in on this PC** names what Claude Code reports by itself, without a key from SPIRALMESH; it is not how a job is billed.

SPIRALMESH does not start Claude Code while a setting that changes where its requests go, or how they are authenticated, is set in Windows or in Claude Code's user settings: for example ANTHROPIC_BASE_URL set to anything other than https://api.anthropic.com, ANTHROPIC_CUSTOM_HEADERS, or a provider endpoint on a host that provider does not own. **Claude Code** then says **Not ready with** your pick, and the line for Claude Code's own sign-in says **Needs attention**; each names that setting, never its value: remove it and press **Recheck setup**. Gateways reached through a custom address, proxies and private endpoints are not supported in this beta. To see the sign-in Claude Code itself reports, run `claude auth status --text` in PowerShell.

### 7. Connect your OpenAI and Anthropic keys

1. On the home page, press **Connect AIs**.
2. Read **Required software** at the top of the page and **Charges** under **API keys**. **Charges** says that Claude Code's use is billed to the sign-in you choose, never by SPIRALMESH, and never counts under the cap you set for the calls SPIRALMESH sends. It also lists the API prices: gpt-6.2-sol costs $2 per million input tokens, $0.10 per million cached input tokens and $10 per million output tokens on OpenAI's standard tier, and claude-opus-5-5 costs $4 per million input tokens and $20 per million output tokens.
3. Type your OpenAI key into **OpenAI API key** and press **Connect OpenAI**.
4. Type your Anthropic key into **Anthropic API key** and press **Connect Anthropic**.
5. After each key, the app says **Connected. No request was sent to the provider.** When both keys are in, the panel shows **Recovery ready**.

Each key goes straight from the app to its own provider. It stays only in the app's memory until you close the app or forget the key, and it never appears in a receipt, a log or a message. If you picked **My Anthropic API key** in step 6, the app also gives the Anthropic key to Claude Code on this PC when a job starts, only in Claude Code's process environment.

### 8. Open your project

SPIRALMESH works with JavaScript projects whose checks are test files that run with node. Choose a copy of your project folder without hidden files or folders (for example .git) and without any file named CLAUDE.md, CLAUDE.local.md, AGENTS.md or AGENTS.override.md (in capital or small letters) in any of its folders: SPIRALMESH will not start Claude Code on a project that has one. The browser accepts up to 511 text (UTF-8) files (the app adds one file of its own), 256 KiB each, within about 600 KB in total. File and folder names may use only the letters A to Z, digits, dots, hyphens, underscores and @ (no spaces), with each name up to 96 characters, each file's path up to 220 characters and no file more than 11 folders deep. The files the AIs may change must add up to no more than about 90 KB. If Claude Code stops before it finishes, or a repair is needed, the whole request to OpenAI (including the files the AIs may change, the protected test files and the check output) must fit within about 100 KB; a larger request is not sent, and the job pauses.

1. On the home page, press **Open project**, then use **Choose a project folder**.
2. Your browser may ask whether to upload the files to this site. The site is SPIRALMESH on your own PC.

SPIRALMESH works on its own copy. A job never changes your original project folder.

### 9. Describe the change

1. Under **Describe the change**, write one line in **What should change?** (up to 1,500 characters).
2. In **Done when (one expected behavior per line)**, write 1 to 12 expected behaviors, one per line, each up to 500 characters.
3. Under **Files the workers may change**, tick the 1 to 8 JavaScript files the AIs may edit. Under **Existing Node checks to run**, tick 1 to 8 test files. A check can never also be a file the AIs may change.
4. Press **Preview this scope**. **Check before starting** then lists the files the AIs may change and the check commands. No project code runs yet.

At least one chosen check must fail on your project as it is now: that failing check shows the change is still to be made. Each check runs `node` on one test file, using Node.js 25.2.1 from the pinned test image. That Node.js version is past its upstream end of life and lacks the later Node.js 25 security fixes; see the [release status](../RELEASE_STATUS.md). It runs with no network, a read-only copy of your project, one processor, 192 MB of memory (64 MB for JavaScript objects) and a 15-second time limit, and it must not print more than about 128 KB. Nothing is installed before a check runs, and a check cannot start other programs or load native add-ons.

### 10. Set API calls and the dollar cap

1. Go to **Cloud recovery route**. Do not press the buttons in the other sections on that page (**Local builder and reviewer**, **Local recovery route** and **Choose your AIs**): they choose other routes.
2. In the **Local recovery route** section just above it, leave **Test a deliberate interruption after the first saved edit** unticked. The cloud job uses this box too: it makes SPIRALMESH stop Claude Code on purpose after its first saved file, to test recovery.
3. Set **API calls SPIRALMESH sends (4 to 12)** and **Dollar cap for those calls (USD)**, above $0 and at most $50. The defaults are 6 calls and $2. Each API call first reserves its whole output allowance at the listed prices ($0.16 for a gpt-6.2-sol call, $0.32 for a claude-opus-5-5 review) plus its input. If the next call's reservation does not fit in what is left of the cap, the job pauses and sends nothing, so a very small cap can stop a job before its review.
4. Check that the section says **Recovery ready**, then press **Use the cloud recovery route**. It then says **Claude Code, the OpenAI replacement and the Anthropic reviewer are selected.**
5. Leave the greyed-out **Workers** and **Limits for the whole job** boxes as they are, and press **Run the displayed check and review plan**.

The calls and the cap cover only the calls SPIRALMESH sends to OpenAI and Anthropic with your keys. Before each call, SPIRALMESH reserves that call's worst case at the listed prices (its full request and its whole output allowance) and never sends a call that could pass the cap at those prices. A reply may still cost more than its reservation, for example one from another model, so the counted total can pass the cap; SPIRALMESH then sends no further paid call under that approval. Claude Code's own use is billed to its sign-in and never counts under this cap, even when Claude Code uses your Anthropic API key: SPIRALMESH cannot cap that spending and bounds only its launches and its time. Stop, or the end of the 30 minutes from Start, ends Claude Code's session, and a request already sent may still be billed. To limit what Claude Code's use can cost, use the spending controls of the account it bills, if that account has them. To size the cap, compare the two trial jobs in the [release status](../RELEASE_STATUS.md): each on a small example project, with caps of 4 calls with $0.70 and 5 calls with $0.80, they used 1 and 2 calls. A job that needs a repair can use more calls, and a larger project costs more per call.

After you press **Run the displayed check and review plan**, SPIRALMESH runs your checks once on the unchanged copy and prepares the job. No AI receives anything until you agree. If every check already passes, it says **This source already satisfies the selected change.**

### 11. Read the card

The job page shows **Read this, then agree** with the card for this job. Read all of it. The card names the job, who builds, who continues and who reviews, what each provider receives, the check commands, the limits and the API prices. It says that you choose how Claude Code signs in at each start and confirm how its use is billed, that Claude Code's own use is billed to that sign-in and never counts under the cap on the card, and that SPIRALMESH cannot cap that spending: Stop, or the end of the 30 minutes, ends Claude Code's session, and a request already sent may still be billed. Its **What each provider sees** line says that the task and the project copy go, through Claude Code, to the company behind Claude Code's sign-in: Anthropic with a Claude plan or an Anthropic API key, or the company that provides another sign-in. It also says that the reviewer and the builder are both Anthropic models, so the review is independent by model, not by company.

- The limits line should show 1 Claude Code launch, the API calls SPIRALMESH sends and your dollar cap for those calls, 30 minutes from Start and 1 repair round.
- If the card mentions a **Controlled interruption test**, an interruption box was ticked. Do not start this job: set up a new one from **Open project** with both interruption boxes unticked.
- The consent ends at the time the card shows. Changing the goal, checks, limits or AIs needs your OK again.

### 12. Confirm the sign-in and press Agree and start

1. Under **How Claude Code signs in**, check which option is picked. Your last pick from step 6 is shown; if none is picked, pick one.
2. Read the box under the options and tick it. It starts **I understand that** and says how Claude Code's use on this job is billed with the option you picked. It is unticked every time, and it unticks again if you change the pick.
3. Press **Agree and start**.

SPIRALMESH first checks that the sign-in Claude Code reports matches your pick. If no option is picked, the box is not ticked, or Claude Code's sign-in does not match your pick or cannot be used, nothing starts and SPIRALMESH says why: fix what it names and press **Agree and start** again.

Right before it opens Claude Code, SPIRALMESH checks the sign-in again. If Claude Code then reports another sign-in, or its Claude account login has expired or can end before the 30 minutes end (Claude Code says such a login can end at any time in the 3 days before its expiry date), Claude Code does not open, and SPIRALMESH says why and whether you can start the same attempt again. The same happens with **My Anthropic API key** if the key was forgotten or replaced after the first check, even by a new key typed in between: start again to use the new key.

SPIRALMESH then opens Claude Code on this PC with your task. If Claude Code asks you to sign in, to trust the folder or whether to use the API key it was given, that prompt is yours to answer. With **My Anthropic API key**, answer that you want to use the key. Claude Code asks only the first time it finds a key and keeps your answer for that key. If you decline it, Claude Code uses another sign-in saved in it, billed another way, for this job, and SPIRALMESH cannot see your answer; at the next start SPIRALMESH sees the stored no and refuses to start until you turn the key back on: open Claude Code once in PowerShell with the key set in ANTHROPIC_API_KEY, turn on Use custom API key in /config, and close it.

### 13. While it runs

The job page shows what is happening, the saved files, the next worker and the remaining limits. Until the job says **Done and checked**:

- Apart from answering the prompts in step 12, do not type into the Claude Code window or change its model. A model change ends the attempt, and a new prompt can end it as cancelled.
- Do not press **Continue with another AI**. It hands the job to a different AI and cuts off the current one.
- Do not close the SPIRALMESH window or press Ctrl+C in it. That stops the app, and the app forgets your keys. If Claude Code was working at that moment, the job holds after the restart with Claude Code's last saved files and sends nothing to another AI on its own, and that job cannot launch Claude Code again.
- Press **Stop this job**, or **Stop everything** at the top of the page, only if you want to end the job. A stopped job keeps its saved files and its receipt, and **Resume saved work** reopens it without sending anything.
- If the job pauses or asks you to decide, read its message before you press anything. **Start the next permitted attempt** can send more paid API calls within your limits, and some decision choices raise a limit or accept a result whose checks failed.

### 14. Download the project, receipt and checkpoint

When the job says **Done and checked**, its result is headed **Your checked project**.

1. Press **Download project ZIP** and **Download the receipt**, and save both in a new folder.
2. Press **Copy a checkpoint**, paste it into a new text file and save it in the same folder, for example as checkpoint.json. Keep a copy somewhere else too: the checkpoint lets you prove later that a receipt was not cut short.
3. Write down the **Remaining** line and the **API usage estimate** from the job page.

The project ZIP holds the changed copy. Applying it to your original folder is a separate step you take. Read a receipt before you share it: it contains your project's files, the AI replies, the check output and local folder paths.

### 15. Restart and check that the same result comes back

1. In the SPIRALMESH window, press Ctrl+C, as the window says, and close the window once the app has stopped.
2. Double-click **Open SPIRALMESH.cmd** again in the same extracted folder and use the new browser tab. An older tab from before the restart cannot reach the app any more, because the app gets a new local address each time it starts: close that tab.
3. Check that the bottom of the page shows the same version as before.
4. Under **Recent jobs**, open your job; its line starts with **Done and checked**. The job page will still say that the app no longer holds your keys and offer fields to type them again: you do not need them to download a finished job, so leave those fields empty.
5. Download the project ZIP and the receipt again into a different new folder, and press **Copy a checkpoint** again.
6. Compare each new file with the one from step 14, using the Get-FileHash line from step 1: the SHA-256 values should match. The new checkpoint text should match the one you kept.
7. Press **Check a receipt** at the top of the page, load the new receipt under **Receipt file**, paste the checkpoint you kept into **Checkpoint you kept (optional)** and press **Check it**. It should say **Consistent**.
8. Check that the **Remaining** line shows the same Claude Code launches, API calls, dollars and repair round as before (its minutes keep counting down from Start, even for a finished job), and that the **API usage estimate** is the same. Reopening a finished job sends no new calls.

This shows that the saved result came back unchanged. It does not show that the AI's change is right.

## Keys after a restart

SPIRALMESH keeps your API keys only in its memory while it runs. After a restart, **Recovery ready** turns off, and Claude Code cannot start until you type both keys again. Under **Connect AIs**, in **API keys**, type each key and press **Enter the key again for OpenAI** or **Enter the key again for Anthropic**. On a job page, use **Enter the OpenAI key again** and **Enter the Anthropic key again**. The same connection takes the key, so a job you already approved keeps its card and its saved work. To remove a key before you close the app, press **Forget key** under that connection on the **Connect AIs** page. You do not need the keys to reopen and download a finished job.

## What this beta does not cover

- Mac and Linux. This beta supports Windows only.
- A newly installed Windows PC. The full setup on a clean Windows installation has not been tested yet.
- Projects other than JavaScript projects whose checks run with node.
- Claude Code settings that change where its requests go or how they are authenticated: a gateway or another service reached through a custom ANTHROPIC_BASE_URL, custom headers and private endpoints, and Claude Code settings that an organization or administrator manages, which SPIRALMESH does not check. SPIRALMESH also does not pass proxy settings to Claude Code, so a network that reaches Anthropic or a cloud provider only through a proxy cannot use this route.
- A real job with any Claude Code sign-in on this build. Each sign-in has been tested offline only; the two trials ran on an earlier build with a Claude plan login. No real job has gone through Amazon Bedrock or its Mantle endpoint. See the [release status](../RELEASE_STATUS.md).
- Recovery after a real quota run-out or a dropped Claude Code session. Only a stop that SPIRALMESH controls has been tried; see the [release status](../RELEASE_STATUS.md).
- Applying the result to your original folder.
- Invoices. The dollar amounts SPIRALMESH shows are its own measurement from the providers' reported usage at list prices, not invoices. Check your provider statements.
- The choices under **Advanced** on the **Connect AIs** page: **Use an API key**, **Use Ollama on this PC (experimental)** and **Use my Claude chat**.
- A job with a real Codex. The Codex lane has offline tests only; see below.

## Codex in your own app (optional)

Codex in your own app (the Codex CLI, the IDE extension or the ChatGPT desktop app) can build first, or continue when Claude Code stops. SPIRALMESH never installs, starts or signs in Codex, and never changes Codex's settings. Codex signs in itself, with your ChatGPT plan or your own API key; its use counts against or is billed to that sign-in, which SPIRALMESH cannot see or cap. Codex sends what it reads to the provider it is set to use (OpenAI when it is signed in with ChatGPT), and its own shell, file and network tools follow Codex's settings, not the job's limits. A Codex step always needs your action. This lane has offline tests only, with a scripted client in place of Codex; no job has run with a real Codex (see the [release status](../RELEASE_STATUS.md)).

### Add SPIRALMESH to Codex once

On the home page, press **Connect AIs** and find **Codex in your own app**. It shows each value with a **Copy** button, for this folder's SPIRALMESH. Use one of these ways:

1. **One command for your user (needs the Codex CLI).** Open Command Prompt (not PowerShell) and paste the line the page shows. It starts `codex mcp add spiralmesh --` and names the included Node.js and SPIRALMESH's Codex entry script in the folder you extracted. The Codex CLI, the IDE extension and the ChatGPT desktop app share one configuration, so all three then have SPIRALMESH. Use Command Prompt: in Windows PowerShell 5.1 with its default settings, a Codex installed with npm may not run there, because its codex.ps1 script is blocked, and PowerShell can drop the `--` from the line.
2. **A SPIRALMESH Workbench folder.** Press **Prepare a SPIRALMESH folder for Codex**. The page names the new folder and the one file it will write in it (.codex/config.toml) and asks first; press **Prepare this folder**. SPIRALMESH writes nothing else and changes no file of yours. Open Codex in that folder and trust it when Codex asks: only threads opened there get SPIRALMESH's tools. Whether Codex reads a folder's own settings file this way has not been checked with a real Codex yet, so the command above comes first.
3. **The ChatGPT desktop app or the IDE extension.** In the ChatGPT desktop app, open Settings, MCP servers, Add server; in the IDE extension, open the gear menu, MCP servers. Type the values the page shows: Name spiralmesh, Type STDIO, the Command (the included node.exe) and the Argument (the Codex entry script). Save, then restart the app or the extension. If the form has one field for the whole command, use the one value the page shows instead. Which of the two the form takes has not been checked yet.

The command and the desktop values add SPIRALMESH to every Codex thread in every folder. Any thread can then use its tools, including a thread working on text from elsewhere, such as another repository or a web page. SPIRALMESH tells Codex to act only when you ask in that conversation and name the job code; that is an instruction, not a lock. Keep Codex's sandbox on (Auto or read only): Codex then asks before it edits files outside the folder it was opened in. It does not stop a program from reading files, so SPIRALMESH does not rely on it.

After Codex first uses one of SPIRALMESH's tools, **Codex in your own app** says when SPIRALMESH last heard from Codex and the name Codex reported, which is reported, not observed. **Claude Code in your own app**, lower on the page, shows the same kind of command for your own Claude Code, which can read a job you approve for it and leave notes; in this beta it does not build through SPIRALMESH.

### Choose Codex for a job

Open your project and describe the change (steps 8 and 9). Under **Choose your AIs**, pick the first AI and the approved backup:

- **Codex in your own app** first, with **OpenAI API on your key** as the backup, or with no backup. With no backup you can also allow the OpenAI API only when you press **Let the API backup continue instead**, which works while a Codex step waits or runs, and once the Codex steps are used: the job then holds, and the same button on the paused job hands it to the API, or you can stop the job. If Codex says it needs you or refuses the task, the job waits for you instead, and a task Codex refused never goes to the API.
- **Claude Code on this PC** first, with **Codex in your own app** as the backup. You can also allow the OpenAI API in the same way, only when you press **Let the API backup continue instead**.

Set the Codex steps (1 to 6), the API calls SPIRALMESH sends, the dollar cap for those calls and the deadline (1 to 24 hours from your approval), then press **Use these AIs** and **Run the displayed check and review plan**. The card names every AI with what it receives and from when, and says that Codex's company and model are reported by the connection, not observed. Every job with Codex needs your Anthropic key for the reviewer, and your OpenAI key too when the OpenAI API is on its card. A card with Codex first takes **Agree**; one with Claude Code first keeps **Agree and start**.

### Continue in Codex

When a step waits for Codex, the job page shows **Your work is saved. Continue in Codex.** with one sentence and a **Copy** button. Open Codex in the SPIRALMESH Workbench folder (**Prepare a SPIRALMESH folder for Codex** makes it), not in your own project, and paste the sentence. Codex reads the task from SPIRALMESH, saves each file it changes through SPIRALMESH and finishes. Codex asks you before each file save: answer it in Codex, or the step's 20-minute lease can run out. Only files it saves that way count: the protected checks and the Anthropic review run on exactly those bytes, and anything Codex keeps elsewhere stays there.

If Codex stops, press **Codex stopped**. It shuts that Codex window out of the job. With the OpenAI API backup on the card, OpenAI gpt-6.2-sol on your key continues from the saved files; otherwise the next step is offered to Codex again while Codex steps remain, which needs your action: paste the sentence into a new Codex window. To move the job to another Codex window while another Codex step remains, press **I will continue in a new Codex window** and paste the sentence there; the old window can no longer take the job's steps. When the OpenAI API is on the card, **Let the API backup continue instead** hands the step to OpenAI gpt-6.2-sol on your key, while a Codex step waits or runs. When the OpenAI API is the card's alternate and the Codex steps are used, the job holds: the paused job shows the same button, which hands the job to gpt-6.2-sol, and **Stop this job**; **Retry** keeps the hold. If Codex says it needs you or refuses the task, the job waits for you instead, and a task Codex refused never goes to the API. Once Codex takes a step, a step that neither saves a file nor checks in for 20 minutes ends: with the OpenAI API backup, gpt-6.2-sol continues from the saved files; otherwise the next step is offered to Codex again while Codex steps remain, which needs your action. A step Codex has not taken waits for it until the deadline. After the job's deadline nothing new starts.

## Experimental: local-only route (Ollama, GPU and local model files)

This route is experimental and runs only on this PC. The cloud route above does not need it. It uses the Ollama app on this PC with a local builder (Google Gemma 4 26B A4B) and a local reviewer (OpenAI gpt-oss-20b). In every recorded run so far, all on earlier builds, the local builder has not produced a passing version of the bundled example's change; no local-only job has run on this version yet.

The two model files total about 31.78 GB. Plan for about 18.6 GB of memory for the builder and about 14.7 GB for the reviewer, with one model loaded at a time: Ollama reported these sizes in one measurement on a PC with about 64 GiB of memory and an RTX 5090 graphics card, with part of each model on the graphics card. Minimum hardware, and the download size on a newly installed PC, are not measured.

1. Install and start the signed Windows Ollama app. [Ollama for Windows](https://ollama.com/download/windows)
2. Under **Recovery setup** on the home page, read the **Builder terms** and **Reviewer terms**, then press **Prepare local workers**. Setup checks each model's published manifest against this release before the download and checks the files afterwards. If setup is interrupted, press the same button again and then **Recheck setup**; matching files already downloaded are reused.
3. Open your project and press **Run on this PC**.

During a **Run on this PC** job, SPIRALMESH sends the job to no internet service. Windows and the Ollama app itself can still use the network.

**Repairing a model cache.** If the builder's tag matches this release but its files are missing, run `ollama pull gemma4:26b-a4b-it-q4_K_M` and press **Recheck setup**. If setup reports a conflicting tag or damaged files, keep the original cache and use a separate one: quit Ollama and SPIRALMESH, create an empty folder with enough space, set your Windows user's OLLAMA_MODELS to that folder's full path, restart both, and press **Prepare local workers**. Set OLLAMA_MODELS back to its earlier value to return to the original cache; this affects other apps that use the same Ollama service. More detail: [Local workers](CUSTOMER-WORKERS.md).
