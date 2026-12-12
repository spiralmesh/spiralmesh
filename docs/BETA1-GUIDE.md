# SPIRALMESH Beta 1: your guide

SPIRALMESH keeps your project decisions and saved work together, sends tasks between Claude Code and Codex, and records
their results and checks. You approve the plan once; changes to its requirements remain your decision.

Every button below is written in square brackets, exactly as the screen shows it. The label test checks that the button
names in this guide appear in this build's screens. If this guide and a screen ever disagree, please report it as a
bug (see README.md).

## What you need today

- A Windows PC.
- The Claude Code app on this PC, signed in with your Claude plan.
- The Codex app on this PC, signed in with your ChatGPT plan. Codex works there, in a chat you start; SPIRALMESH does
  not start Codex.

Coming features, not in this beta yet: Local AI, your own API key, Gemini and Grok through the Article 11 AI Connector,
names and roles for your AIs, and a page for each AI in that AI's own words. None of them is needed for this beta.
[Team and setup] shows them as Coming.

Your plans' own usage limits apply. SPIRALMESH sets no dollar cap and makes no paid API calls in this beta.

## 1. Open SPIRALMESH

Open SPIRALMESH from its desktop shortcut. START_HERE.md in the download says how to make the shortcut once. The screen
opens on [Home] with Your goal at the top. The line at the bottom names the build (SpiralMesh and its version), so you can
check it is the one you expect.

The private link that opens the page signs you in once. If the page says it is not signed in, or the link says it was
already used, close the SPIRALMESH window and start SPIRALMESH again from the shortcut. Your work is saved.

## 2. Team and setup (once): names, and the Codex folder

Press [Team and setup], then [Change names]. Type the name your AI chose, if there is one, and press [Save names]. The
screens then show it beside the product, for example Claude Code (Tally). A name is a label only: it changes nothing an
AI may do.

The same screen lists what only you can do for each app:

- Claude Code: when a task is for Claude Code and no Claude Code window is open, your project shows [Open Claude Code].
- Codex: Codex works in your own Codex app, on your own ChatGPT plan. SPIRALMESH does not start Codex or sign you in,
  and cannot see your sign-in or model. The tools of the Codex app follow your Codex settings.

Before the first Codex task, set up the SPIRALMESH Codex folder once. [Team and setup] shows its path, in your user
folder, before you press anything. Press [Make the SPIRALMESH Codex folder]: SPIRALMESH makes that one new folder, with
one file in it that lets the Codex app open your SPIRALMESH tasks, and changes no file that is already there. Then open
this folder in the Codex app and trust it. If the screen says that a different SPIRALMESH Codex settings file is already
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

- Each AI in your plan reads those exact files through SPIRALMESH, and nothing else from this PC. No AI gets a way to
  open folders or files by itself.
- SPIRALMESH keeps its own copy from the moment you press [Propose a plan]. Changing or deleting the file on your PC
  afterwards changes nothing for this project. To use a newer version, start another project and pick the file again.
- Your project screen lists the files you gave, each with its size and the start of its SHA-256, and your approval
  receipt names them.
- An AI treats what a file says as information to read and check against. Your ask, your goal, your decisions and the
  plan you approve stay its only instructions, so a sentence inside a file cannot give an AI an order.
- A task's result is not saved until the AI doing it has read every file you gave.

## 4. Read the plan, then approve it once

Review your plan shows, before you approve:

- each task, who does it, and its Backup: the other AI, which takes the same task if the first one stalls. A check's
  Backup checks only if the work under that check moves to the AI named on the check first, so work is never checked by the AI that did it;
- Who pays for each task: your Claude plan or your ChatGPT plan, and which plan pays if the backup works;
- what each result must make true;
- who sees the project: only the AIs in the plan, and only what their own tasks need.

The When you approve box says what happens:

- tasks run in order; a Claude Code task starts in the Claude Code window you open from the project screen, and a Codex
  task starts when you type the line in a Codex chat;
- a check that fails sends the work back once;
- when an AI stalls: Claude Code if no window opens the task within 10 minutes or there is no result within 45; Codex if
  no Codex chat opens the task within 10 minutes or there is no result within 45;
- a check is never done by the AI that wrote the work;
- when one check covers several tasks by the same AI, a stall there waits for you instead of switching AIs.

If Before you can approve shows, use the buttons it shows first.

To change the plan before approving, press [Edit plan].

When it is right, press [Approve plan]. This is your one approval. It records a decision with a receipt, and the work
starts. It covers the backups too.

## 5. Open Claude Code, or type the line in Codex, when the screen asks

When the screen says Claude Code has a task, press [Open Claude Code]. A Claude Code window opens on your own Claude plan.
While that button shows, the top line of The work says Needs you.

Claude Code then shows a warning: Loading development channels, with server:spiralmesh in the list. That is
SPIRALMESH itself, on this PC. Choose "I am using this for local development". This one choice lets SPIRALMESH ring the
window when a task is ready, so you type nothing there. Claude Code asks it each time the window opens, and SPIRALMESH
cannot answer it for you.

Then leave the window open. SPIRALMESH rings again every 25 seconds until Claude Code takes the task, so a ring that
came while the window was still opening is not missed. If Claude Code says the channel is not available, or the screen shows a task for Claude
Code and nothing happens in the window, click into the window and type: Continue this project

Opening the window is not an approval: it records no decision and approves nothing. The window does only the task
SPIRALMESH gives it.

When the screen says a task is for Codex: SPIRALMESH cannot start Codex or ring a Codex chat. In the Codex app, start a
new chat in the SPIRALMESH Codex folder and type the line the screen shows:

    Continue this project. Open your SPIRALMESH task with continue_this_project.

[Copy] beside the line copies the line for you. Type the line once for each Codex task. When the chat opens the task,
the screen says so; if that chat stopped before saving a result, type the line there again or in a new chat. If no Codex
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
  over. No new approval is needed. The stall times count from the hand-off, from your last [Ring Claude Code again], or
  from when you started SPIRALMESH, whichever is latest. So ringing again or restarting is never a stall in that moment.
- **When nothing moves:** if no backup can take the task, the work waits and the screen says why. A backup never moves a
  task when that would make an AI check the work that AI did. Usually the screen shows a button to start the task again. If no
  AI the plan names can check a piece of work independently, it shows [Stop this work] instead, and you plan again.
- **Giving the work to the other AI together:** when the stalled task shares its check with other tasks, the screen also
  offers one button that gives all of those tasks to the other AI together. That AI then does all of that work, paid by
  the plan of that AI, and the first AI checks it. It is your decision, with a receipt. The button is not offered when part of
  that work is already finished, or when the plan names no backup for one of the tasks.
- **An AI that cannot do a task says so:** you see the one line that AI wrote, for example that a document the task
  needs is missing.
  Nothing is saved for that task, and no other AI takes it, because what one AI lacks the other lacks too. If a
  decision of yours answers it, record it under Change a decision, then start the task again. If a file is missing,
  stop the work and start a new project with that file: the files of a project cannot change.
- **A closed Claude Code window:** if the window closes while it has a task, the screen offers [Open Claude Code]
  again within about two and a half minutes. Press it: the task rings in the new window, which reads your files
  again itself.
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
