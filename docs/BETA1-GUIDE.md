# SPIRALMESH Beta 1.1: your guide

SPIRALMESH keeps your project decisions and saved work together, sends tasks between Claude Code and Codex, and records
their results and checks. You approve the plan once; changes to its requirements remain your decision.

Every button below is written in square brackets, exactly as the screen shows it. The label test checks that the button
names in this guide appear in this build's screens. If this guide and a screen ever disagree, please report it as a
bug (see README.md).

## What you need today

- A Windows 11 PC, 64-bit (x64).
- The Claude Code app on this PC, signed in: with your Claude plan, or with another account if you signed Claude Code in
  differently.
- The Codex app on this PC, signed in with your ChatGPT plan. Codex works there, in a chat you start; SPIRALMESH does
  not start Codex.

Coming features, not in this beta yet: Local AI, your own API key, Gemini and Grok through the Article 11 AI Connector,
names and roles for your AIs, and a page for each AI in that AI's own words. None of them is needed for this beta.
[Team and setup] shows them as Coming.

Each account's own limits and prices apply. SPIRALMESH sets no dollar cap and makes no paid API calls itself in this
beta. If your Claude Code is signed in with an account that is not a Claude plan, that account pays for the work Claude
Code does, and the Claude Code window says so before Claude Code starts (step 5).

## 1. Open SPIRALMESH

Open SPIRALMESH from its desktop shortcut. START_HERE.md in the download says how to make the shortcut once. The screen
opens on [Home] with Your goal at the top. The line at the bottom names the build (SPIRALMESH Beta 1.1 and the package
version), so you can check it is the one you expect.

The private link that opens the page signs you in once. If the page says it is not signed in, or the link says it was
already used, close the SPIRALMESH window and start SPIRALMESH again from the shortcut. Your work is saved.

## 2. Team and setup (once): names, and the Codex folder

Press [Team and setup], then [Change names]. Type the name your AI chose, if there is one, and press [Save names]. The
screens then show it beside the product, for example Claude Code (Tally). A name is a label only: it changes nothing an
AI may do.

The same screen lists what only you can do for each app:

- Claude Code: when a task is for Claude Code and no Claude Code window is open, your project shows [Open Claude Code].
  Press it, then type the line the screen shows in that window.
- Codex: Codex works in your own Codex app, on your own ChatGPT plan. SPIRALMESH does not start Codex or sign you in,
  and cannot see your sign-in or model. The tools of the Codex app follow your Codex settings.

Before the first Codex task, set up the SPIRALMESH Codex folder once. [Team and setup] shows its path, in your user
folder, before you press anything. Press [Make the SPIRALMESH Codex folder]: SPIRALMESH makes that one new folder, with
one file in it that lets the Codex app open your SPIRALMESH tasks, and changes no file that is already there. Then, in
the Codex app, press Ctrl+O (Open folder) and choose this folder. If Codex asks whether you trust the folder, answer yes.
If the screen says that a different SPIRALMESH Codex settings file is already
there, maybe from an earlier SPIRALMESH, rename the folder SPIRALMESH Codex in your user folder, then press the button
again.

## 3. Start a fresh project

1. On [Home], if a project is open, press [Start another project].
2. If you see Your current project with "Continue this project", untick it to start fresh. Leave it ticked only when the
   new plan should carry that project's decisions.
3. Type your project in What do you want done?, in your own words.
4. If your AIs need your documents for this project, press [Choose files] under Files your AI team may read, and pick
   them. Pick text files only, such as .txt or .md. A PDF or Word file has to be saved as text first; the screen names
   any file it cannot use and says why. A project takes up to 12 files, 32 KB each and 64 KB together. Press
   [Add more files] to pick from another folder, and [Remove] to take a file off the list.
5. Press [Propose a plan].

Nothing runs yet. SPIRALMESH's starter planner writes the plan from your words; no AI is used for that.

About the files you pick:

- SPIRALMESH gives each AI in your plan those exact files, and nothing else from this PC. In the Claude Code window,
  SPIRALMESH's four tools are the only tools Claude Code has. Your Codex app keeps its own tool permissions (step 2):
  what Codex can open on this PC follows your Codex settings, not SPIRALMESH.
- SPIRALMESH keeps its own copy from the moment you press [Propose a plan]. Changing or deleting the file on your PC
  afterwards changes nothing for this project. To use a newer version, start another project and pick the file again.
- Your project screen lists the files you gave, each with its size and the start of its SHA-256, and your approval
  receipt names them.
- An AI treats what a file says as information to read and check against. Your ask, your goal, your decisions and the
  plan you approve stay that AI's only instructions, so a sentence inside a file cannot give an AI an order.
- A task's result is not saved until the AI doing it has read every file you gave.

## 4. Read the plan, then approve it once

Review your plan shows, before you approve:

- each task, who does it, and its Backup: the other AI, which takes the same task if the first one stalls. A check's
  Backup checks only if the work under that check moves to the AI named on the check first, so work is never checked by the AI that did it;
- Who pays for each task: the account your Claude Code is signed in with or your ChatGPT plan, and who pays if the
  backup works;
- what each result must make true;
- who sees the project: only the AIs in the plan, and only what their own tasks need.

The When you approve box says what happens:

- tasks run in order; a Claude Code task starts when you type the line in the Claude Code window you open from the
  project screen, and a Codex task starts when you type the line in a Codex chat;
- a check that fails sends the work back once;
- when an AI stalls: Claude Code if no window opens the task within 10 minutes or there is no result within 45; Codex if
  no Codex chat opens the task within 10 minutes or there is no result within 45;
- a check is never done by the AI that wrote the work;
- when one check covers several tasks by the same AI, a stall there waits for you instead of switching AIs.

If Before you can approve shows, use the buttons it shows first.

To change the plan before approving, press [Edit plan].

When it is right, press [Approve plan]. This is your one approval. It records a decision with a receipt, and the work
starts. It covers the backups too.

## 5. Open Claude Code and type the line, or type the line in Codex, when the screen asks

Each time a task waits for you, the project screen shows three numbered steps, in the box at the top of your project,
right under its title. Do one task at a time, in the order the screen gives. In short:

For a Claude Code task:

1. On the taskbar at the bottom of your screen, click the window named SPIRALMESH Claude. Look for the spiral icon, or hold
   the mouse over an icon to read its name. It is its own window, not the Claude desktop app. If no such window is open,
   press [Open Claude Code] on the project screen first, and wait until the new window shows Claude Code.
2. Type the line the screen shows in that window.
3. Press Enter. Then come back to the SPIRALMESH page in your browser: it updates by itself.

For a Codex task:

1. Open the Codex app and open a chat in the SPIRALMESH Codex folder: a chat you already have in that folder, or a new one.
   The screen shows where the folder is, with a Copy button. If the Codex app does not show that folder yet, press Ctrl+O
   (Open folder) and choose it. You can paste the address. Step 2 of this guide says the same in full.
2. Type the line the screen shows in that chat.
3. Press Enter. Then come back to the SPIRALMESH page in your browser: it updates by itself.

Shortcut for a Codex task: under the three steps, [Open in Codex] opens the Codex app with a new chat in that folder and
the line already written. If Codex asks whether you trust the folder, check that it is the folder step 1 shows, then
answer yes. Send the line there, then come back to the SPIRALMESH page. It is a link the Codex app documents; SPIRALMESH
sends nothing and starts nothing when you click it. If nothing opens, do the three steps.

If you help someone else through these steps, in person or as an AI assistant, give one step at a time, name the window
or the button exactly as it is written here, and wait until the person says it is done.

The spiral icon shows where Windows opens the window in its own console window (measured on Windows 11). If your PC opens
it in Windows Terminal instead, the icon may be the one of Windows Terminal: find the window by its name. To give the
window its name and icon, [Open Claude Code] writes one shortcut file, SPIRALMESH Claude, into SPIRALMESH's own data
folder (`.spiralmesh-workspace`, in `brain-work`) and starts the window from it. It writes that same file again each
time.

The rest of this step says the same in full.

When the screen says Claude Code has a task, press [Open Claude Code]. A Claude Code window opens on your own Claude Code
sign-in. The window names what Claude Code reports that sign-in to be. When the report is not a Claude plan, the window
says which account pays and waits for you to press Enter before Claude Code starts. Only Enter alone opens it: if you
type anything first, Claude Code is not opened. Close the window to open nothing. A key pressed before that line is
shown does not count: the window says so and asks again.

Click into the window and type the line the screen shows:

    Continue this project. Task code 3f9a2c1b

The line ends with a task code, eight characters that are different for each task (the one above is an example). The
code names this one task, so the line of one project never opens the task of another. [Copy] beside the line copies
the line with its code. If the task that a line names is no longer waiting (stopped, finished or handed off again),
the window opens nothing and tells you to copy the line the screen shows now. A line without a code opens no new
task, even when only one project waits: the window asks you for the line from the page of the project you mean. Only a
window that already has a task open shows you that same task again.

Type the line once for each Claude Code task, and leave the window open
between tasks. Until a window opens the task, the top line of The work says Needs you. While no project is open, [Home]
also lists the project under Needs you with the task number, the line and [Copy]. SPIRALMESH does not ring the window
and asks Claude Code for no development channel.

Opening the window is not an approval: it records no decision and approves nothing. The window does only the task
SPIRALMESH gives it.

The developer option (`--claude-ring`) is for people developing with SPIRALMESH. It is off unless you start the workspace
yourself, in the SPIRALMESH folder, with that word added to the usual start:

    runtime\win-x64\node.exe bin\spiralmesh.mjs --workspace --beta1 --open-browser --claude-ring

The shortcut, `spiralmesh.cmd` and the screens never turn it on. With it, the window asks Claude Code for one development
channel, so that SPIRALMESH can ring the window when a task is ready. Claude Code then shows the warning about
development channels, with server:spiralmesh in the list: that is SPIRALMESH itself, on this PC, and SPIRALMESH cannot
answer the warning for you. The option never removes a switch you set: if you set any of the four privacy switches that
README.md names, the window opens without the channel and says so, and the screens show the typed line as they do
without the option. The screens speak of ringing only while a window that asked for the channel is open. If you set
none of the four, that window leaves off the
two that SPIRALMESH otherwise turns on itself, because Claude Code offers no channel while either is on. The typed line
always works. A ring opens the task it was rung for and no other: if that task is no longer waiting, the ring opens
nothing.

When the screen says a task is for Codex: SPIRALMESH cannot start Codex or ring a Codex chat. In the Codex app, start a
new chat in the SPIRALMESH Codex folder and type the line the screen shows:

    Continue this project. Open your SPIRALMESH task with continue_this_project. Task code 3f9a2c1b

The line ends with a task code, eight characters that are different for each task (the one above is an example). The
code names this one task, so the line of one project never opens the task of another. [Copy] beside the line copies
the line with its code, and [Open in Codex] writes it for you. If the task that a line names is no longer waiting
(stopped, finished, taken over or handed off again), the chat opens nothing and tells you to copy the line the screen
shows now. A line without a code opens no new task, even when only one project waits: the chat asks you for the line
from the page of the project you mean. Only a chat that already has a task open shows you that same task again.

Type the line once for each Codex task. When the chat opens the task,
the screen says so; if that chat stopped before saving a result, type the line there again or in a new chat. If you
send the line for the same task in a second chat, the task moves to that chat and the first chat stops: it can read and
save nothing more for that task. The screen notes the move under What happened, and the work receipt lists it. If no Codex
chat opens the task within 10 minutes, or there is no result within 45 minutes, Codex has stalled: the backup named on
the plan takes the task, or the task waits for you. Typing the line when no Codex task waits is a safe test: the chat is
told there is no SPIRALMESH task right now.

Until a chat opens the task, the top line of The work says Needs you. While no project is open, [Home] also lists the
project under Needs you with the task number, the line and [Copy].

SPIRALMESH does not start Codex, sign you in, type into Codex or ring a Codex chat, and cannot see which model your
Codex app uses.

## 6. While the work runs

- **Status:** the top line of The work says what happens now, with a word on its color: Working, Needs you, On hold,
  Stopped or Finished.
- **A stall:** if an AI stalls, the backup on that task takes the same task, and you see one line: who stalled, why, and who took
  over. No new approval is needed. The stall times count from the hand-off or from when you started SPIRALMESH, whichever
  is later; with the developer option, also from your last [Ring Claude Code again]. So restarting is never a stall in
  that moment. When another Claude Code window takes an open task over by the typed line, the time for a result starts
  again for that window.
- **When nothing moves:** if no backup can take the task, the work waits and the screen says why. A backup never moves a
  task when that would make an AI check the work that AI did. Usually the screen shows a button to start the task again. If no
  AI the plan names can check a piece of work independently, it shows [Stop this work] instead, and you plan again.
- **Giving the work to the other AI together:** when the stalled task shares its check with other tasks, the screen also
  offers one button that gives all of those tasks to the other AI together. That AI then does all of that work, paid by
  the account that AI is signed in with, and the first AI checks it. It is your decision, with a receipt. The button is
  not offered when part of that work is already finished, or when the plan names no backup for one of the tasks.
- **An AI that cannot do a task says so:** you see the one line that AI wrote, for example that a document the task
  needs is missing.
  Nothing is saved for that task, and no other AI takes it, because what one AI lacks the other lacks too. If a
  decision of yours answers it, record it under Change a decision, then start the task again. If a file is missing,
  stop the work and start a new project with that file: the files of a project cannot change.
- **After you close SPIRALMESH and start it again:** a task that was waiting for its line when SPIRALMESH closed did not
  start, and the screen shows [Continue the work]. Press it, then type the line for that task. A task that a Claude Code
  window or a Codex chat had already opened stays with that window or chat. If that Claude Code window is no longer open,
  press [Open Claude Code] and type the line in the new window: it takes the task. For the first half minute after the
  start SPIRALMESH still waits for the earlier window, and Claude Code answers that the task is open in another window;
  type the line again after that.
- **A closed Claude Code window:** if the window closes while it has a task, the screen offers [Open Claude Code]
  again within about two and a half minutes, and [Home] lists the project under Needs you with the line. Press the
  button, then type the line in the new window, which takes the task and reads your files again itself. If another
  SPIRALMESH Claude window is still open, type the line there.
- **A change request:** if an AI asks to drop or change a requirement, you see one line with [Approve the change] and
  [Keep it as planned]. Either way, every AI gets your answer as a decision.
- **A late request:** if an AI asks about work a review has already seen, you see it as a notice. It is not applied, and
  it needs no answer.
- **What happened:** lists your decisions, the takeovers and the change requests, newest first.

## 7. Change a decision

On a project that is working or stopped, The work has Change a decision. Type one decision in your own words and press
[Record this decision]. It is recorded with a receipt, like your approval, and every AI follows it from that AI's next
step. Claude Code and Codex cannot save a result under the old decision; the reopened task carries the new one.

Once you have recorded a decision here, SPIRALMESH asks whether each new one replaces an earlier one. Choose the one it
replaces, or [It adds to my earlier decisions]; SPIRALMESH never guesses from your words. A replaced decision stays in
your history and receipts, marked as replaced, and no AI gets it as an instruction again. Words that equal one of your
decisions in force are not recorded a second time, and characters that do not show on screen are not accepted.

When a plan continues your current project from the Article 11 AI Connector, you can also change that project's
decisions in the Connector. The project screen then shows Your current project changed, with the new decisions and who
can still read the project. Press [Apply this change] to apply it to the plan; that one click is all it needs.

An AI's request to change a requirement is different: it comes as one line with [Approve the change] and [Keep it as
planned] (step 6).

## 8. Stop and start again

- To stop everything, press [Stop everything] at the top right. No new work starts, and nothing you saved is lost. The
  You stopped everything screen shows each project the stop reached. For each AI's task, it says SPIRALMESH stopped
  accepting results for it; it does not claim that an AI's window or app received the stop.
  If no project was working when you pressed it, the screen says so: nothing was stopped, there is nothing to start
  again, and you press [Back to Home].
- When you are ready, press [Start again]. The stopped tasks start again under your goal and decisions as they are now,
  and finished work is kept. Or press [Leave it stopped]. A task that failed its check twice keeps waiting for you
  through a stop: after [Start again], use its button to send it back for another try.
- To stop one project only, press [Stop this work] on its screen, and later [Start again].

## 9. Finish: your result and your receipt

When the work is done, the screen says Finished. It also says whether every piece of work was checked by a different AI,
or which tasks had no independent review because you chose that.

- Each result shows as Draft, not sent. Open it to read it, and use the [Download] link to save it. Nothing was
  emailed, submitted, signed or paid; sending anything is your call.
- Use the [Download the receipt] link to keep the record of who did what, under which decisions, and who paid.
- To come back later: on [Home], press [Continue project], or press the project's name under Your projects.

When a project is Finished, reopening the workspace lets you retrieve its saved result and receipt without starting the
work again.
