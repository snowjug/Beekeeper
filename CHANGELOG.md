# Changelog

All notable changes to Beekeeper are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **A Rust version of the app, being built (`native/`).** For Windows, macOS and Linux, with the same screens: the
  shortcut, the tray, the bar, the wake word, speech in and out, push-to-talk, dictation, and the first commands (time,
  weather, definitions, calculations, unit conversions, volume, brightness, media keys, screenshots with Capture Studio,
  also from its shortcut and the tray, and its scroll capture (Windows and Linux), timers, alarms, reminders, notes,
  opening, closing and switching apps, websites, system info, dark mode, shutting down, restarting and sleep, the Recycle
  Bin, settings pages, and "repeat that" and "copy that"). Much is not ported yet,
  and the installer still ships the app as before; what works and what does not is in
  [native/PARITY.md](native/PARITY.md). Unit-tested and smoke-tested on Linux; not tried by a person.
- **Extend a screenshot.** Capture Studio has a **Scroll capture** button: it scrolls the window under the picture and stitches what comes next into one long picture (a sticky header appears once), until the page ends,
  you press Esc, move the mouse or press a key; when something else ends it, it says **Not the whole page**. The edges of the preview can now be dragged (or moved with the arrow keys): cut it narrower, or widen and
  heighten it again up to the whole screen that was taken. A long picture is edited at a readable width, scrolled in. Scroll capture is unit-tested and has
  an end-to-end check with Edge and Notepad on a Windows runner of GitHub; not tried by hand. See SC-01 and SC-02 in `docs/WINDOWS-VERIFICATION.md`.
- **Meetings and the routine of a day (TO-17).** With **Meetings and daily routines** on (Settings > Tools, off until you turn it on), `start a meeting`, `meeting note ...` and `action item ...` keep a meeting's notes as ordinary
  notes, `end the meeting` gives the summary with a button that sets a reminder for tomorrow for each of the first five action items, and `wrap up my day` shows what waits tomorrow and what you noted today. No AI model is used. See TO-17 in
  `docs/WINDOWS-VERIFICATION.md`; unit-tested with fakes, and an end-to-end check of the built app passes on a Windows runner; not tried by hand.
- **The Developer Bee can run your project's test command (AG-07c).** Type a **Test command** in Settings > AI (empty, so off): a task may then ask to run it, and each time a window of Windows shows the folder,
  the command as written and the files the task changed. It runs in a job object that ends everything it started when it ends, on Stop, when read-only mode is switched on, when you take the project or the command away (the switch, the folder, the command or file access) or after 5 minutes; variables that carry keys
  or passwords are not given to it, and the end of what it writes is read as data of your project. It is not a sandbox: the command and your code run with your rights. Unit-tested; its Windows checks run on a
  Windows runner of GitHub, and no person has tried it.
- **The Developer Bee's folder can be changed, with your confirmation (AG-07).** With **Let tasks change files of that folder** (Settings > AI, off) the Queen may replace whole lines of a file or make a new one,
  each time after a window of Windows showed every line that is taken out or put in. Never a file of secrets, a link or a file with two names; never over a file that changed meanwhile. Never run on Windows.
- **A Vision Bee that looks at your screen (AG-04).** With **Let bees help** and **Let tasks use the screen** on, and a model that can be shown pictures, the Queen can hand it a question such as
  `what does this dialog say`: it asks for the screen, reads a window or looks at it, and says what it shows. It cannot click or type. Unit-tested with fakes; never run with the real screen engine or a model.
- **Keep the last conversation after a restart (LV-14, off by default).** Settings > Privacy: after a restart, your last few requests of the past 30 minutes are given to your AI model again with your next question
  or task (also a cloud one, as before the restart), and the weather follow-up ("and tomorrow?") and "undo" of a sorting or renaming work again. Kept sealed, without the words (they are read from the History), and
  erased by a private session, a clear and the switch. Its unit and end-to-end tests pass on a Windows runner of GitHub; no person has tried it.
- **Plug-ins of agent tools (AG-17).** A `plugin.json` in the plug-ins folder adds tools that ask a website for an answer (see [docs/PLUGINS.md](docs/PLUGINS.md)). Off until **Let tasks use plug-ins** in Settings > AI;
  each plug-in is approved there in a window of Windows that shows all of it, and every request is asked about with its whole address. No program of a plug-in runs. Unit-tested with fakes, never run on Windows.
- **The microphone has a switch of its own (GU-01).** **Allow the microphone** in Settings > Guardian (on): off, no page of Beekeeper is given the microphone, the wake word and dictation stop, a live conversation ends,
  a window that was given the microphone is closed (and made again without it) whatever its page does, and the audit log records the change. Never run on Windows.
- **Translate a selection in place (VI-01).** In the results of Circle to Search, **Translate here** translates the English text that the offline reading found, with your language model (Settings > AI; the results say which, and
  whether it is on this PC or in the cloud), and draws each translation over its original on the frozen screen. **Show original** puts it aside, and the results list the translations. 18 languages, Hindi to start with; the one
  picked is remembered (not in a private session). Only the text of the selection is sent, as data: no history, memory or instructions of yours, and pieces that look like a password, key or card number are held back. At
  most 60 pieces and 4,000 characters at once. A click on the selection that moves nothing no longer reads it again. Its unit tests and an end-to-end test with a model of the test pass on a Windows runner of GitHub; never
  run against a real model.
- **A live conversation, both ways at once (LV-02, off by default).** Settings > Voice > **Live conversation**: with a service that speaks the OpenAI Realtime protocol (Azure OpenAI with a realtime deployment, or one
  of the models of Settings > AI, or a server on this PC), the speaker button of the bar talks while it listens: your voice streams to the service, its speech streams back, and talking over an answer stops it. While
  an answer plays, silence is sent unless a detector on this PC hears you over it. It has no tools and is given no history or memory; nothing is kept by Beekeeper. It ends after a minute of silence, after ten minutes at
  the latest, when the bar goes, the screen locks, on the emergency stop, a private session or a change of the settings, and the ordinary turn-by-turn conversation is offered when it cannot start. It stays off while
  "Keep questions on this PC" or a monthly spending limit is set for a cloud service. Tested against fakes of the service, the microphone, the player and the detector; never run against a real service or heard on a
  real PC: see LV-02 in `docs/WINDOWS-VERIFICATION.md`.
- **Your own screenshots can black out sensitive programs (GU-06).** With **Black out sensitive programs** in Settings > Guardian (off), screenshots, Capture Studio and Circle to Search paint over the windows of
  password managers, terminals and programs you set to never, whole (also where another window lies over one), and take no picture when Windows cannot say which windows are open. Never run on Windows.
- **Passwords and card numbers are painted over on the pictures a task takes (GU-07).** With **Hide passwords and card numbers from tasks** on, every word of a line of a screen picture in which one was read is blacked
  out before the picture goes to a model; a picture that cannot be checked is not sent, and nothing is clicked on it. The Guardian Bee is no longer told such values either. What the reading misses or misreads stays; a
  picture that you circle and ask about is not changed. Never run on Windows.
- **The tray shows when a task is working your screen (GU-02).** While a task works the screen, the tray icon carries a red dot, its hover text says "using your screen" and its menu starts with **Stop the task that
  is using your screen**, beside the line that the card of the task already shows; the card of a task that looked at your screen still says so after it ends. Never run on Windows.
- **The Developer Bee reads a project folder (AG-07, read-only, off by default).** A new switch in Settings > AI, **Let tasks read a project folder**, and a folder that you choose with the folder window of Windows: a task
  may then list, read and search its files, so that you can ask where something is done in your code or what a function does. The Developer Bee does it while the bees help, the Queen herself when they are off; it asks once
  for a task, as for any look at your files. Reading changes and runs nothing. Files that hold keys or passwords by their name, installed and built files, version-control folders, links and hidden or online-only files are not
  read, the passwords and keys inside a file can be hidden (Guardian), and after a task has read the project every change asks you and what the Developer Bee found is not handed, by name, to a bee that goes on the
  internet. The note that the planning model writes for a bee is its own words and is not checked against what the bees found, so words of your project can reach such a bee that way. Git and a
  terminal are not built. Unit-tested against a fake disk; never run on Windows.
- **Command palette (TO-01, off by default).** Settings > Tools, **Suggest matches as you type**: while you type in the bar, commands, pages of Settings, your apps and your workspaces (and, with **Also suggest file
  names**, your files) are listed over the field. The arrow keys choose one and Enter runs it; with none chosen, Enter sends what you typed, as before. Nothing you type is kept or sent. Unit-tested against fakes; its
  end-to-end test passes on a Windows runner; not tried by hand.
- **Search everything (TO-19, off by default).** "search everything for budget", "find the lease everywhere": one search of the places you switch on in Settings > Tools > Search everything (file names, notes,
  reminders and timers, what you asked before, apps, workspaces), with a button that searches the clipboard history. "open 2" opens a file of the list. Nothing is indexed or kept, nothing leaves the PC, the card is not
  copied by "copy that", and tasks cannot use it. Unit-tested against fakes; an end-to-end check passes on a Windows runner; not tried by hand.
- **Summaries of documents (TO-13, off by default).** Settings > Tools, **Summarize documents**: "summarize budget.docx", "give me a summary of the report in my downloads", "tl;dr notes.md", or after a search "summarize 2".
  The bar finds the document by name in your Documents, Desktop, Downloads and Pictures folders (several fits are offered to choose from), reads Word, PowerPoint, OpenDocument, web page and text files, hides the
  passwords, card numbers, keys and ID numbers it can tell, and asks a model on this PC with no tools to use. A model in the cloud is given the words only with **Let a cloud model read what you ask about** on (off),
  "Keep questions on this PC" off, and your yes to a question that names the document, the model and how much; a list of passwords never goes there. The summary's links cannot be opened, it is not copied by "copy
  that" and not kept in the history. PDF and Excel files are not read yet, and tasks cannot use it. Unit-tested against fakes; the Windows check of finding and reading documents passes on a runner; not tried by hand.
- **Rewriting and translating what you copied (TO-05, off by default).** Settings > Tools, **Rewrite and translate what I copied**: "summarize my clipboard", "make what I copied more polite", "fix the grammar of
  my clipboard", "translate my clipboard into Hindi", or an item of the clipboard history by its number ("translate clipboard item 2 into French"). The copy is read only when you ask, never one that a password
  manager made or one that looks like a password, a key or a card number. A model on this PC answers; a model in the cloud is given the text only with **Let a cloud model read what you ask about** on, "Keep
  questions on this PC" off and your yes to a question that shows how the text begins. The answer is shown as plain text, and your clipboard changes only when you press Copy or say "copy that". A task of the
  Queen can rewrite or translate a copy with a model on this PC only, onto your clipboard, without being shown a word of it. Unit-tested against fakes; reading a real copy passes on Windows in CI.
- **Pasting what you copied into another app (TO-18, off by default).** Settings > Tools, **Paste into other apps**: "paste what I copied into Notepad", "put my clipboard into Word", "send clipboard item 2 to
  Chrome", or "copy the selected text from Chrome into Notepad" (Ctrl+C there first, never in a terminal). The app is found by its program; you see which window gets what and how it begins, and Ctrl+V is pressed
  there only after your yes. Never into a terminal, a remote desktop, File Explorer, Start or a password manager, nor into a program that runs as administrator while Beekeeper does not. Your clipboard is not
  rewritten; an item of the history is left on it. A task of the Queen can paste what you copied into a program that it names, after asking you every time, without being shown a word of it. Unit-tested against
  fakes; pasting between two test apps passes on real Windows in CI.
- **Duplicate files, found and moved to the Recycle Bin (TO-08, off by default).** Settings > Tools, **Find duplicate files** (its own switch, not the one of sorting): "find duplicate files in downloads", "remove
  duplicate photos in my pictures", "find duplicates in documents, keep the newest". The bar compares the files of one of your folders by size and then by SHA-256 and lists **every** file that it would remove next to
  the one of its set that stays; nothing happens before your yes, and then each is read and looked at once more, one at a time with every other change of files, and handed to the Recycle Bin, which never deletes it for
  good (a fixed drive of this PC only). By default only copies that are named as copies ("(2)", "- Copy") or lie next to the kept file are offered; "remove all duplicate files in downloads" includes the rest.
  Programs, projects, games, saved web pages, links, hidden, system and cloud-only files and names that Windows would read as another are left alone. "Undo" afterwards points to the Recycle Bin. There is no tool for
  tasks. Its Windows check passes on a runner; not tried by hand.

- **The program you were in, told to tasks (VI-12, off by default).** A switch in Settings > AI > Using the screen, **Tell tasks which program you were in**: when the bar is opened, Beekeeper notes which program
  had the keys, and the model that plans a task is told its name from a short list of common programs ("Notepad", "Google Chrome", "File Explorer"), never a window's title or anything in it. It needs **Let tasks use
  the screen** on, Guardian's **Your screen** set to Always and no private session; a command line, a password manager, the desktop, the taskbar, a program that Beekeeper does not know and a window that a Guardian
  rule says never are not named. The card of the task says what was told. Its unit tests and a check of the program in front on real Windows pass on a Windows runner of GitHub; no person has tried it.
- **A voice command for a workflow (Settings > Workflows, LE-06).** **Add a voice command…** on the row of a workflow gives it words of your own, such as `begin the morning routine`. Said or typed to the bar, they open
  the window of its steps, exactly as **Run** does, and only **Run workflow** in it starts it: the words run nothing by themselves. They are two words or more, not a command, a stop or a request to the memory of
  Beekeeper's own, and no other workflow's; they are read only when no command matches what was said, never from the text of a screen, and not while workflows are off. They are kept apart from the workflows, so
  that a file that is brought in cannot give itself one, and are deleted with their workflow. A workflow whose values have no default is run from the settings. The automated tests on Windows type such words into the bar;
  it has not been heard spoken: see LE-06 in `docs/WINDOWS-VERIFICATION.md`.
- **A workflow from your words (Settings > Workflows, LE-05).** Write what a new workflow should do, such as `open Notepad, then set the volume to 20`, and press **Draft it…**: a model turns it into steps, which you
  see, with what you wrote, in a window of Windows, with the values that it chose marked, and they are kept only if you say yes there. Nothing is run while it is drafted, and Esc or **Stop** ends the request. The
  model is sent your words and the tools that a workflow can use, and nothing else of yours. The automated tests on Windows draft one from a scripted model, never a real one: see LE-05 in `docs/WINDOWS-VERIFICATION.md`.
- **Offer a workflow at its time (Settings > Workflows, LE-07).** Turn **Offer workflows when they are due** on and give a workflow a time on its row, every day or on some days: at that time a notification says that it is
  due, and a click on it opens the window of its steps, which is what runs it. Nothing runs by itself. A notice that is clicked an hour late, after you said or pressed stop, or after its time was changed or taken
  away, says that it has passed; an emergency stop holds the offers back, after a restart as well, until you turn the switch off and on again. A workflow with a value that was not in your words, one that needs a value
  from you, or one that came from a file is not offered. The automated tests on Windows wait for a time, take its notice and click it; the notification of Windows itself has not been seen: see LE-07 in
  `docs/WINDOWS-VERIFICATION.md`.
- **Let Beekeeper work a workflow out (Settings > Workflows, LE-04, LE-09).** **Work it out…** on a workflow's row hands what it is for and its steps to the agent as a task, which finds another way where
  something has changed instead of repeating the steps; a window of Windows shows the whole task first, and Guardian asks as for any task. The words of the task (the name, what it is for and each step with what it
  was given) go to the models that do a task, so with a model in the cloud they leave this PC. It needs the agent on and a model that can plan. The automated tests on Windows give a workflow to a scripted model;
  no real model has worked one out there: see LE-04 in `docs/WINDOWS-VERIFICATION.md`.
- **Show Beekeeper what to do (Settings > Workflows, LE-01, LE-02).** **Record what you do…** asks in a window of Windows what it may note, then watches which programs you open and how you change the volume, the
  brightness and dark mode until **Stop and review…** (10 minutes at most); the tray icon shows that it records. The steps that it noticed are shown in a window of Windows, and are kept as a workflow only if you
  say yes there. It records no key, click, screen, file or title of a window. The automated tests on Windows keep a recording of a program that they open; none changes a setting while it records: see LE-02 in
  `docs/WINDOWS-VERIFICATION.md`.
- **Edit a workflow (Settings > Workflows, LE-11).** **Edit steps…** on a workflow's row shows its name, what it is for and its steps, which you can move, remove and give other values (an app, a level, a
  text), and a field for new steps in your words, which a model drafts as for a new workflow. **Save changes…** opens a window of Windows that shows every step as it will be, and only your yes there changes it.
  The automated tests on Windows rename a workflow and remove a step, not move one nor add one from words: see LE-11 in `docs/WINDOWS-VERIFICATION.md`.
- **Offer a workflow when something happens (Settings > Workflows, LE-08).** On a workflow's row press **Offer it when something happens…** and choose a new file in a folder, which you name in a window of
  Windows, or a program that opens a window, chosen from those that have one now. With **Offer workflows when they are due** on, a notice then says that it is offered, and a click on it opens the window of its
  steps, which is what runs it. Nothing runs by itself, nothing that happened (a file's name, a window's title) is given to the workflow, and a workflow is offered at most once in ten minutes for its trigger.
  The automated tests on Windows put a file in the folder of a trigger, or open a window of its program, take the notice and run the workflow: see LE-08 in
  `docs/WINDOWS-VERIFICATION.md`.
- **A step that did not work is tried once more when that cannot do anything twice (LE-10).** In a run of a workflow, a step that sets the volume, the brightness or dark or light mode to a value, opens a page of Windows
  Settings or only looks something up is tried again after two seconds, and the answer says which steps worked on the second try. Anything else (an app, a site, a note, a timer) is not done again: the run stops and
  says which step, as before. Unit-tested with fakes, never run on Windows: see LE-10 in `docs/WINDOWS-VERIFICATION.md`.
- **A step that keeps not working is pointed out (LE-16).** With the history of the runs on, a step that did not work in two of the newest five runs of a workflow as it is now is named on its row and beside it in
  **Edit steps…**, where you can change or remove it. Nothing changes a workflow by itself. The automated tests on Windows see it pointed out and remove it.

- **The History of the bar as a timeline (ME-03, ME-09).** The saved requests are grouped by day (Today, Yesterday, the date) and, in a day, by conversation: requests with no more than half an hour between them, worked
  out when the list is drawn, from the whole list of 200, and not kept. The search (every word, in the request or the first line of its answer, in any case) is made on the page, marks the words that matched as plain text and
  never splits a conversation; a filter shows only what was typed, said, or made with the circle. A request, or all the requests of a conversation (it asks first, and says how many are hidden by the search or the filter), can
  be deleted, and the page says "Deleted" only when the file holds it. Deleting or clearing also makes Beekeeper forget those requests in the last five exchanges that it keeps in memory (what a model is given as the earlier
  requests, and what "copy that" copies, also when the answer is still being written), and a request that began before a clear, or while the history was switched off, is not saved after it. A clear is told as made only when the
  file holds it, and a History that is open in the bar is emptied at once when the history is cleared in Settings. The rows ME-03 and ME-09 are built on this narrow reading: the saved requests, as conversations and as a timeline
  (restoring a conversation after a restart is LV-14; tasks in the same list are UX-15). Its unit tests, an end-to-end test and checks on real files pass on a Windows runner of GitHub; no person has tried it.
- **Suggestions in the bar (ME-14, off by default).** A second switch in Settings > Memory, **Suggest things based on what Beekeeper learned**, which works only while "Learn from how I use Beekeeper" is on: now and then,
  when the bar is open and idle, a card says that Beekeeper noticed something about how you open apps and that you decide what it does with it in Settings > Memory, with **Look at it** (opens that page), **Not now**
  (it waits a week, then a month, then for ever) and **Not again**. The card names no app, no word and no number; nothing that was learned or decided is changed by it. It comes only when Settings > Memory has a suggestion
  that is not decided, never while a task runs, in a private session or in read-only mode, at most once a day and three times in a week, and not after the switch was turned off. A card that is showing when a private session
  or read-only mode begins goes at once, and an answer that waits for the disk is not kept across a private session or a switch that was turned off and on again; a Not now or a Not again that could not be kept is told, with a way to Settings,
  since the card may come back. What is kept (the times that it was shown, a
  count, a date and a flag, no word) is in the same sealed file, listed on the page with **Show suggestions again**, and forgotten with everything else. The row ME-14 is built on this narrow reading: Beekeeper points out
  that it noticed something, and the recommendations themselves are the suggestions of ME-07 on the page. Its unit tests, an end-to-end test and checks of its files on real Windows pass on a Windows runner of GitHub; no
  person has seen the card there.
- **Learn from how I use Beekeeper (ME-04, off by default).** A new switch in Settings > Memory makes Beekeeper keep how each of its tasks ended: when, whether it worked,
  did not work or was stopped, the kinds of work its steps were of, the tools that were done, how many steps and how many did not work, whether it asked you or used the
  screen, how many bees and how long it took. Never what you asked, what an answer said, a model's name or a name that a model wrote. It is sealed like the memory (AES-256-GCM,
  the key sealed by Windows) in `%APPDATA%\Beekeeper\learned`, 300 at most, kept in no private session (nor for a task that one overlapped), sent nowhere, given to no model,
  and listed in Settings > Memory, where it is forgotten at any time, also while the switch is off. Unit-tested end to end with the real Queen and the real router; its unit tests, an end-to-end test and checks on real
  files pass on a Windows runner of GitHub, and no person has tried it.
- **Beekeeper counts the apps and the folders that you use (ME-05, with the same switch).** With "Learn from how I use Beekeeper" on, it counts the apps that you ask the bar to open, the words that you said
  when it asked which one you meant with the app that you pressed (only words that begin a word of the name of the app that you pressed, or of another app that the question offered), and the folders of your Documents, Desktop, Downloads and Pictures that hold the files that it opened or showed (by their names below the place,
  never a path). The next time it asks which app you meant, the app that you open most is first; nothing else is chosen or opened for you, and a task of the Queen neither counts an app nor gets its choices in another
  order. Settings > Memory lists the counts, and each app, each folder or all of them can be forgotten. They are in the same sealed file, never kept in a private session and sent nowhere. Its unit tests and checks of its
  files on real Windows pass on a Windows runner of GitHub; no person has tried it.
- **Beekeeper tells you what it noticed, and uses it when you say so (ME-07, with the same switch).** Settings > Memory lists, with the evidence, an app that you picked at least three times, and in at least four of every five of
  the times that it asked which one you meant for the same words, and the browser that you open most when none is remembered. Nothing is used until you press **Use it**: then Beekeeper opens that app without asking when you
  say those words (the card says why, and your history list does not; a task of the Queen is never given it), and you can change it, stop it or forget it. What you kept is looked at again as the last thing before the app
  is started, so that a preference that you forget, say no to or switch off, or a private session that begins, while Windows looks at the app, makes Beekeeper ask which one you meant instead of starting it. A decision that
  you make while a private session is on is refused when it is made, and one that you made just before a private session that began and ended while it waited is not kept (the page says that something changed).
  **Remember it as my browser** makes the memory keep the browser as if you had said it. Its unit tests,
  an end-to-end test and checks of its files on real Windows pass on a Windows runner of GitHub; no person has tried it.
- **Beekeeper points out memories that use nearly the same words (ME-13).** Under the list in Settings > Memory, two memories that use the same words, or three of every four of all their words, are listed side by
  side with when each was kept, and the page says that they may say the same thing twice or the opposite of one another. Nothing is merged, edited or forgotten by Beekeeper: you forget the one that you do not need. It is made
  by the Settings window from the list that it already shows, and nothing of it is kept or sent. Its unit tests and checks of its files on real Windows pass on a Windows runner of GitHub; no person has tried it.
- **What Beekeeper learned is tidied once a day, and the page says what was done (ME-13, with the same switch).** While "Learn from how I use Beekeeper" is on, once a day (and when you press **Tidy up now** under
  **Tidying up** in Settings > Memory, which asks first), tasks that ended more than 30 days before the newest thing that Beekeeper kept are folded into the totals of their month (kept for 24 months), and apps, folders and
  picks that were last used more than 90 days before it are forgotten; what you decided is never aged. A list says what each tidying did, in fixed words with a date and a count and no name, and can be cleared; forgetting a
  part takes its lines with it. It is the newest thing kept that sets the age and not the clock of the PC, there is no timer while learning is off, nothing is tidied in a private session, no model is used, and no memory that
  you asked Beekeeper to keep is read, changed or forgotten. The page is also told of a change without a view being made (it asks again), so that nothing of the memory is read for a page that did not ask. Its unit tests
  and checks of its files on real Windows pass on a Windows runner of GitHub; no person has tried it.
- **One emergency stop (Guardian).** Everything that runs on your behalf now registers with a single stop: a
  pending confirmation, a streamed answer and speech today, and the agent tasks the next versions add. Esc in the
  assistant bar and the `stop` command both trigger it, it never asks a model and never waits for anything to
  finish. Every stop that reached something is written to a new tamper-evident audit log
  (`%APPDATA%\Beekeeper\audit`): who pressed what, what was cancelled and how fast.
- **Settings > Guardian.** Choose how much Beekeeper's future agent features may do on their own (suggest only, ask
  every time, which is the default, ask for risky steps, or autonomous inside an allow-list of apps), switch on
  read-only mode, decide whether agents may look at your screen, clipboard or files (never, ask for each task,
  always) and give single programs a rule (never touch, ask first, allowed; optionally only for windows whose title
  contains some text). Password managers, Windows security prompts, Task Manager, the registry editor and command
  lines are never touched, and no picture is taken for an agent while one of them is on the screen the picture shows
  (in front or beside the one in front). "Try it" shows what Guardian would do with a step and "Stop now" is the
  emergency stop. The agent features start off.
- **Audit log viewer.** Settings > Guardian > Audit log lists the newest entries of the audit log in plain words,
  checks the hash chain ("The chain is intact", or the file and line where it breaks) and can clear the log. Every
  change of the Guardian settings is now recorded there too, so loosening a rule leaves a trace.
- **One-tap questions about a circled region.** The results of Circle to Search have three buttons above the question
  field: **What is this?** (names an object, product, plant, animal, landmark, logo or app and says how sure it is, with
  the brand, the model and what to search for when it is a product), **Explain this** (an error message, log line,
  warning or piece of code: what it says, the likely cause, the first thing to try) and **Explain this chart or
  document**. They send a carefully worded question about the same crop to the AI service that you already set up, by
  the same opt-in path as "Ask about this": nothing new is sent anywhere. The answer card shows the label of the button
  and not the long question, a question you typed is left as it is, the buttons wait while an answer streams, and they
  are not there when no AI service is set up. The answers are the model's guess; none was run against a live service.
- **Reading a window, pointing at a control, and being walked through an app.** A task that you allowed to use the screen
  can read the window in front by name and not by picture, through Windows UI Automation: its controls (buttons, boxes,
  menu items, links, tabs, with whether they are on, off, disabled or have the focus) and, when it asks, the words that are
  in view. It can draw a box around a control that it read, and wait for something in the window to change. "Summarise this
  window", "which buttons are in this window", "where is the save button" and "walk me through saving a file in this app" now
  reach the task planner (they were plain answers); with Suggest only or read-only mode on, the task reads the app, points
  at the control for each step, waits for you and reads again. Nothing is read of a window of a password manager or of a
  program that you listed as never to be touched (and it is not named), nothing is read of a password box or a box
  that is named like a secret, nothing of a window that changes into one of those while it is read is used, and what is read
  is scanned like any text from the screen and never treated as an instruction. The helper that reads the window was never
  run on Windows: see docs/WINDOWS-VERIFICATION.md, "Reading a window", and the notes in SECURITY.md and PRIVACY.md.
- **Private session.** The lock button in the assistant bar (and Settings > Guardian > Private session) starts a
  private session: until you end it or quit Beekeeper nothing you ask is added to the history, and when it ends the
  conversation so far is forgotten. It is off at every start. The audit log notes only that a session started and
  ended.
- **Questions of future agents appear in the bar.** When an agent needs your permission the question is a card
  ("Beekeeper asks permission") that opens the bar and keeps it open until you answer. Allowing a step shows "Allowed",
  never "Done". Closing the bar, Esc, the stop or two minutes without an answer all count as "no".
- **Your own language models (Settings > AI).** Add a model that runs on this PC (Ollama, LM Studio) or any
  OpenAI-compatible cloud service: give it a name, an address, a model name and, for a cloud service, your own key.
  Each model has a "Test connection" button, what it is best for (quick answers, in between, careful thinking),
  switches for tools and pictures, an optional price per million tokens and a "Remove model" button that also deletes
  its key. A key stays with the address it is first used for: change a model's address (or the Azure endpoint) to another
  host and its key is deleted, so it is never sent where it was not entered, and the Azure key of the environment
  (`AZURE_OPENAI_KEY`) is used only with the endpoint of the environment (`AZURE_OPENAI_ENDPOINT`). A new model starts turned off, and the card says in plain words whether questions stay on this PC or go to
  the cloud and what is still missing. A model on this PC gets two minutes to load before its first word, and when it
  does not answer the message says to start it instead of blaming the internet.
- **Choosing between models (Settings > AI).** Once a model is set up, "Choosing a model" lets you pick quick answers
  or careful thinking, a favourite model for each, and "Keep questions on this PC", which asks only models on this PC and
  never sends a question to the cloud, even when the others fail. Beekeeper asks the favourite first and then the models
  that suit the kind of answer best, the ones on this PC before the cheaper cloud ones; a model that cannot do what a task
  needs (looking at a picture, for instance) is not asked for it, and a failing model is skipped with a line on the answer
  card saying so. The Azure OpenAI card has the same "Best for", "Can see pictures" and "Price" rows as the other models.
- **Spending limit and usage (Settings > AI).** "Spending and usage" sets a monthly limit in US dollars: once the
  estimate from the prices you entered reaches it, cloud models are not asked until next month (0 stops every cloud
  model, models on this PC are always free; the "Test" button of a model is the one exception: it asks one tiny
  question that costs a few tokens, which are neither counted nor held back by the limit) and a cloud model without a
  price, which cannot be counted, is not asked while
  a limit is set (a request that was cut off or turned down by a content filter is counted too, also when the server
  says so as an error in the stream, as Azure does, and a count that a
  provider reports as zero or as an impossible number is estimated from what was sent and received); the page says
  which ones before you are surprised. It also lists what each model used this month
  (requests and tokens, an estimate of the cost) with "Refresh" and "Clear usage". Only counts are kept, on this PC.
- **Personality and instructions (Settings > AI).** Choose how a language model sounds (balanced, brief, friendly,
  formal or teacher) and write up to 1,500 characters that Beekeeper should always know or do ("Answer in simple
  English", "I live in Pune, so use Celsius"). They apply to the answers of a model, in the bar and for a circled
  picture, from the next question on; the commands (calculator, timers, unit conversion) do not use them. Without a
  choice the questions are sent exactly as before. The instructions travel with every question to the model that
  answers, and they only change how it answers: they never give it a permission.
- **Tasks with several steps (the Queen, Settings > AI).** Switch on "Plan tasks" and ask for something no single
  command does, such as "open the report, then e-mail it to Priya": a language model that can use tools works out the
  steps and Beekeeper does them one at a time with its commands plus three new ones: look for files by words of their
  name in your Documents, Desktop, Downloads and Pictures folders (names only), open a document, picture, sound or video
  it found (never a program or a script) and write an e-mail draft in your mail app. It never sends anything: the
  draft is yours to read and send. When it needs something only you know it asks, in the bar. Every step goes through
  Guardian: it asks you first at the default level, read-only mode and the apps you never want touched apply (also to
  the program that Windows opens a web address, a file or a draft in: if your browser is "Never touch", a task does not
  open a page in it, also when it says the name of a well-known site as if it were an app, and where Windows cannot say which program it is the step asks; a window whose caption is too long to be read whole is held to your rules for titles as if their words were in the part that was left off), text it
  reads that looks like instructions to it raises every later step to a click and shows a warning on the task, and Esc
  stops everything. A task stops by itself after 24 steps or 10 minutes of work (both can be changed), and only one
  runs at a time. A request that a command knows still goes to that command, as your own order: the rules for programs
  do not hold it ("open github.com" opens the page whatever the rule for your browser says; read-only mode still stops
  it). Only a request in several steps that a command merely guesses at ("open Notepad then Word" and "open Notepad and launch Word" are two apps, not one
  with that name) is the Queen's.
  Questions and chat keep being answered in words, as before, and the whole feature is off until you
  switch it on.
- **The task card (the assistant bar).** A running task is a card with what you asked, what is happening now, a
  "Show steps" list of every step with what became of it and when it began, **Pause**, **Resume** and **Cancel**
  buttons, a "Change the request" field and, when the Queen needs an answer, the question with a field. Pause lets the
  step that is running finish and holds the next one; Cancel ends that task alone. When you close the bar while a task
  goes on, it is still there when you open it again, and a notification tells you when the task asks something or ends.
- **Using the screen (Settings > AI > Using the screen).** Download the screen engine once (DeskDive 0.3.0, about 5.5 MB,
  open source, checked against checksums that are part of Beekeeper) and switch on "Let tasks use the screen": when a step
  cannot be done with a command, a task can look at your screen (one picture, after you allowed it) and click, type, press
  keys and scroll in an app, one step at a time, checking after each step whether the screen changed. Each look and each
  step is asked of Guardian like any other; keys come from a short list (never the Windows key, and Alt+F4 and Delete
  always ask, and so do the keys that send a message: Ctrl+Enter, Enter in a chat, Alt+S in mail; a paste needs the clipboard permission, which is off until you allow it), text that looks like a password or a key is not typed, also when it is split over several steps (where what was typed can no longer be followed, every further piece asks you first), a task checks that the window in front is the one
  you were asked about and that what is written at the place of a click has not become worse since you looked, and Esc stops the engine with everything else. Off until you switch it on, and it needs a model
  that can use tools and see pictures to look at the screen and to click, type or scroll in it (a model that can use tools but
  not see pictures can still read what a window says and wait for it to change, as text, with no picture; Settings says so). Your language model gets the pictures, so with a model in the cloud they leave
  this PC; "Keep questions on this PC" keeps them here (see PRIVACY). After each step a task waits until the screen has
  stopped changing, then says whether the screen changed and which window is in front now, and the step in the task
  card says when it changed nothing. A step that did not work, found another window in front or ended in doubt makes the
  task look again before it acts, a look the engine stumbled over is tried once more by itself, and after three steps in
  a row that changed nothing the task is told to ask you instead of trying more (after five it may not work the screen
  any more). Before a task that worked the screen says that it is done, the model has to look at the result and say what
  it saw: the task card gets a line "Checked the result" and the answer says "Checked: ...". If it finds that something
  is missing it goes back to work, and if it is still not done the task ends as failed and says what is missing. A task
  uses the commands and the file tools first: the tools for the screen are not even shown to the model until it has
  said, with a short reason, that no other tool can do a step (`use_screen`), and then you are asked once about the
  screen for that task ("Your screen" in Settings > Guardian can say never or always instead). When you take the mouse
  or the keyboard while a task works the screen, the screen engine pauses itself and the task is held at once, with a
  line on its card that says why; Resume lets it go on, and it looks at the screen again before it acts. Pressing Esc
  twice stops the engine and, with it, everything Beekeeper is doing for you. Before a click, a move, a scroll or a drag
  a ring (an arrow for a drag) and a few words are drawn over the screen where the step will land, for a moment, so that
  you see it coming; and a task can draw marks to show you where a button, a field or a menu is. With the level "Suggest
  only" (or with read-only mode) in Guardian a task does not click or type at all: it is not even given the tools for it.
  It looks at your screen and shows you, with a ring or an arrow and a few words, where to click and what to type, one
  step at a time, asks you to tell it when you did it and looks again to see that it worked. Settings > AI > Using the
  screen says so when that is how Beekeeper is set. When the screen has more than one monitor, a task is told which
  monitors there are and how big each is, and can look at one of them, larger, and work on that one: a click lands on the
  monitor it last looked at. The screen engine is ended a minute after the last task that used the screen is over, and
  started again by the next one, so that an idle Beekeeper does not carry it; it is never ended while a task works. A
  picture of the screen is not taken for a model while a window of a password manager or of a program you said never
  is on the screen it shows, in front or beside the one in front (it is dropped on this PC, its words are not read, and
  nothing says which window it was), or while Windows cannot say which windows are there. What a model calls a control
  is only its word for it: the words at the place of a click or a drag are read on this PC too, so that a button that
  reads Send or Delete asks whatever the task calls it, a place that reads Paste needs the clipboard permission, and a
  place where nothing can be read (an icon, an empty field) always asks. What is typed, pressed or pasted in File Explorer
  or the Start menu, and every click or drag in File Explorer, the Start menu and search, always asks too, since they start
  programs (a double-click on a file in File Explorer runs it). A task
  that works the screen says so on its card
  ("Using your screen. Press Esc twice to stop it.") for as long as it goes on.
- `npm run verify:windows`: on a Windows PC it runs the checks that can be automated against the real Windows pieces (the
  window probe, the helper scripts under Windows PowerShell 5.1, the reader of windows, on a small window of its own),
  prints PASS, FAIL, SKIPPED or MANUAL for every row of `docs/WINDOWS-VERIFICATION.md` and writes
  `windows-verification-report.md`; on another platform it says so and does nothing, and `-- --coverage` lists the rows
  that have an automated check. A PASS says nothing of the manual steps of a row. The steps that a person makes are listed in
  the report too (`MANUAL`, with the steps and what is expected), and are not counted as passed or failed. Eleven checks run
  the files of the memory (`memory.key`, `memory.bin`) against the real file system of Windows: a file that another program
  holds (as an antivirus or the indexer does), a replacement that Windows refuses for a moment, folders with letters outside
  ASCII, and paths that go past 260 characters.
- A guided task now shows what it says while it works: the instruction of a step ("Click Save, I will wait here") is on the
  task card under the status line while the task waits for you (the newest three things, kept only in memory and gone when
  the task ends; a screen reader says each new one once), and **Show steps** gives the line that tells what came of a mark
  (`Marked button "Save" (r1.1)...`), of a wait ("Something changed..."), or of a step that did not work. Before, the words
  of the model were shown only as the final answer, so on the path where the task waits for you to do the step you were told
  nothing meanwhile.
- **A voice conversation.** The speaker button beside the microphone in the bar begins a conversation: Beekeeper listens, answers,
  and listens again for the next request for up to eight seconds, until you say "stop", press Esc or the button, nobody speaks, a
  question of Guardian comes up, or ten minutes have passed. A command is answered in its own words, and in a conversation the
  answer of a model is spoken too, as its first sentences once it is whole (the code in it is not read out, and what is longer than
  about a minute stays on the screen). The microphone is closed while Beekeeper speaks, so the voice is not heard back (unless you turn on
  Interrupt by talking, below). Typing a request, or a stop from anywhere, ends the conversation. Tested
  against fakes of the microphone and of the voice and not heard on a real PC: see LV-03 in `docs/WINDOWS-VERIFICATION.md`.
- **Talk over an answer.** Settings > Voice > **Interrupt by talking** (off by default; it can be switched on only while the voice is
  the natural one) lets you cut an answer in a conversation by speaking over it. While the answer is spoken the microphone is
  open (the glow, the tray icon and the bar show it, and no sound tells it), and a detector that runs on this PC and has no
  recogniser judges whether a voice is over the answer against what Beekeeper itself played; when it decides that there is, the
  answer stops and the microphone goes on as the capture of your request, from the start of your sentence, with no sound over
  your voice, and a voice that is over just after it cut the answer ("no", "stop") is heard all the same. The voice that cut the
  answer (1.2 seconds of the microphone at the most) and what the microphone hears until the recognizer is ready (3 seconds in
  all at the most) are given to the recognizer as the start of your request, to Azure when that is the recognizer, and are never
  saved; what is kept while a voice is only judged is forgotten when the answer ends with none. A cut that was no voice
  ends the conversation after eight seconds, like a wait that nobody answers; what you say after a cut is the next request, and
  the answer to it can be talked over as well. It is for a conversation only, never for a single request, and the Windows voice,
  Azure and ElevenLabs are never listened over (the first two give no sound to judge by, the third is not tried); the switch is
  read again for each answer and whenever the settings change, so that turned off (or the voice changed) in the middle of a
  conversation it lets go of the microphone that is open at once and opens none over the next answer; Esc,
  "stop", the microphone button and the end of the conversation let the microphone go at once. Tested against fakes of the microphone, the
  room and the detector, with made-up recordings for the detector, and not heard on a real PC: see LV-02 in
  `docs/WINDOWS-VERIFICATION.md`.
- **Ask what a task is doing while it runs.** Say or type "what are you doing", "how is it going", "are you done", "status" (or
  "what is the status", "what are you up to", "how far along are you", "progress", "is it done", "are you finished", with an
  optional "now" or "please") and Beekeeper answers at once, aloud and on a card, in fixed words: working on it (with the step
  number, and whether it is using your screen), waiting for your answer or for your permission, paused or held because you took
  over, finished, failed, stopped, or nothing is running. The words are made from where the task stands and from nothing else,
  so what you asked the task to do, what a model wrote and what was read from the screen never reach them. It changes nothing,
  asks no model, spends no tokens, and works in read-only mode and in a private session (where it is not written to the
  history). Only these whole phrases count: "what are you doing tomorrow" is still a question for the model. A request for a
  second task while one runs is now refused aloud as well as on the card, in words that say what to do: "I am already working
  on a task. Say stop to end it, or wait for it."
- **Answer a question of a task by voice.** The question that a task asks you (an address, a choice) has an **Answer by voice**
  button under its field: it ends what the voice loop was doing (a request, a conversation), listens once, and gives what you say
  to that question, as the words you typed would be given, and never as a new request. While it listens the button reads **Done
  speaking**, and pressing it ends the capture. It ends by itself, and sends nothing, when the question goes (you typed the answer,
  the task ended, the bar was cleared), at any stop, and when a question of Guardian opens; an answer is cut to the 500 letters that
  the task takes. What you say is only ever an answer: a request spoken then is not carried out, and a yes is not a yes to a
  confirmation. Tested against fakes of the microphone and the recognizer and not heard on a real PC: see LV-06 in
  `docs/WINDOWS-VERIFICATION.md`.
- **Your own wake phrase.** Settings > Voice > Wake phrase takes two to four words of letters (for example "okay hive"); empty
  is still "Hey Beekeeper". A phrase with "stop" or "cancel" in it, or made only of everyday words, is refused with a line that
  says why. The wake word acts only on a finished result of the recognizer that has the words of the phrase whole and one after
  the other (so "Hey Beekeepers", "they beekeeper" and the words run together do not wake it, and a wake can come up to a second
  after you stop speaking), a change of the phrase takes effect at once, a wake that was heard for the old phrase does not open
  the bar, and choosing a phrase never turns the wake word on. It was tested against a fake recognizer and has not been heard by
  the real model on Windows: see LV-01 in `docs/WINDOWS-VERIFICATION.md`.
- **Memory: Beekeeper remembers what you ask it to, on this PC, and nothing else (Settings > Memory).** Say or type
  `remember that my sister is called Maya`, `what do you remember`, `forget number 2` or `forget that`. What you ask it to remember is kept, one line each
  (500 at most, 300 characters), in `%APPDATA%\Beekeeper\memory`, encrypted with AES-256-GCM; the key is sealed by Windows (DPAPI), so only
  your Windows account on this PC can open it. It is off until you turn it on, and nothing is made on the disk before there is something
  to keep. Words that name a secret (a password, a PIN, a key) or look like one are not kept. What you say to the memory is answered by
  the memory alone: it is in no history, no log and no audit entry, goes to no command, task, model or web search, and is never spoken
  back (Beekeeper says "Remembered"). No tool of a model can write to it. A private session keeps nothing and forgets nothing, read-only
  mode keeps Beekeeper from changing it by words, and Esc or "stop" ends a change that waits behind another. The page lists what is kept
  (newest first), forgets one memory or all of them (asking first), and starts afresh when the memory cannot be opened (the old files are
  put aside, never deleted). Built and tested against fakes: its files and their sealing by Windows have not been run on Windows, see
  ME-01, ME-11 and ME-12 in `docs/WINDOWS-VERIFICATION.md`.
- **"Open my browser" opens the browser that you told Beekeeper about.** Say `remember that my browser is Edge` and `open my browser` opens Edge in place of
  the Windows default. If another browser is already remembered, Beekeeper says so and offers to forget it first (nothing is replaced
  behind your back); with nothing remembered, or the memory off, it opens nothing: the card says that it does not know your browser yet, that nothing was
  opened, and offers a button that opens the Windows default browser on `https://www.bing.com/` when you press it. The browser that is remembered is only ever opened as that browser: an app that has only a name
  like it (Chrome Remote Desktop, for Chrome) is not opened in its place, and when the browser is not installed the card says to forget
  it first and tell another. A step of a task that was checked as "my browser" while no one browser was known opens nothing, and says why
  (the button for the Windows default is only on the card of the command itself). A model that plans a task is told what came of such a step (your browser
  was opened, it could not be opened, or you were asked which one), and never which browser it is: the card that you see says, and the
  memories go to a model in the cloud only while **Use my memories when a task is planned in the cloud** is on, in the block that is made for
  that. For the same reason what is spoken aloud (a voice in the cloud is given the words that are spoken) says "your browser", and
  "more than one" when two are remembered, and not which, whether the browser was opened, is not installed, or could not be started
  ("Sorry, I couldn't open your browser."): the card says which, and is for you. See ME-02 in
  `docs/WINDOWS-VERIFICATION.md`.
- **A task is given the memories that fit it, asks before it changes anything, and says where they went.** When a task needs a plan,
  Beekeeper finds the memories that fit your words (by their words, and not by a model: at most eight whole lines and 1,200 characters)
  and gives them to the model that plans it as labelled data and never as orders. A model on this PC always gets them; a model in the
  cloud only gets them while **Use my memories when a task is planned in the cloud** is on in Settings > Memory (off by default; read for
  every request, so turning it off holds for the next one). A task whose model was given them is treated like one that read text that
  looks like orders: every step of it that changes something asks for your click, its card says so and names the model in the cloud that
  had them, and the audit log notes that they were given and to whom (never what they say). See ME-08 in
  `docs/WINDOWS-VERIFICATION.md`.
- **Change what Beekeeper remembers (Settings > Memory).** Each row has an **Edit** button beside **Forget**: it turns the row into a field with the
  words in it, a count of the characters (300 at most, an emoji is one), **Save** and **Cancel**. Enter saves, Escape gives the edit up, a line break
  that is pasted becomes a space, and a word that an input method is still composing is left alone. The memory checks the new words as it checks the
  ones that you say to it (one line, and nothing that names a secret) and the page says why it refused, in words of its own that never repeat yours; a
  memory that was changed or forgotten meanwhile is refused, and the list is read again, so that an edit never writes over words that it did not
  see. A memory that sets something (`my browser is Edge`) says so under its words, and when the new words no longer say it the page says that the
  memory is no longer used for that. The buttons are off in a private session. Built and tested against a simulated page: the look, an input
  method and a screen reader are for Windows, see ME-10 and UX-12 in `docs/WINDOWS-VERIFICATION.md`.
- **Workflows: steps that you keep from a task, and that run only when you confirm them (Settings > Workflows, off until you turn it on).** When a task
  goes well, the button **Keep as a workflow** on its card keeps the steps of it that can be in a workflow (opening an app or a site, a search, the volume
  and the brightness, a timer, a note, a sum and a few more: nothing that works the screen, closes or removes something, or sends a word that a model
  wrote), after a window of Windows has shown each of them with the name that the workflow will have and how many steps of the task were left out. The
  page has a **Run** button for each workflow (with fields for what its parameters ask), and pressing it opens a window of Windows that shows every step as
  its tool says it, in as many pages as it takes and without cutting any of it (a workflow that would take more than twelve pages is not run), with
  **Cancel** as the button that Enter, Esc and the close box press: only the button that does the thing, in the last page, starts it. What the workflow
  wrote (its name, a note, an address) is shown on lines that begin with `| ` (`|+` where a line goes on), so that it cannot be mistaken for what Beekeeper says. One such window is
  open at a time for the whole app; Esc, `stop`, a private session or turning the workflows off closes it, and a workflow that was changed or deleted
  meanwhile is not run: what was shown is compared with what is there in the same instant in which the run begins. Every step then goes through Guardian
  as any other step does, under the ceiling of the workflow, and the audit log says only the id of the workflow and "Workflow step 3: set_volume". A
  history of the runs (which workflow, when, how long, how each step went, and no word of what a step said) is kept only if you turn it on, and none of it
  is kept or run in a private session. Nothing runs by itself. The window itself, its size and its default button are for Windows to show: see LE-03 in
  `docs/WINDOWS-VERIFICATION.md`. A run that is started from the page brings the bar up with its card, **Pause** and **Cancel**, without listening, also
  when the bar was away.
- **Settings > Workflows lists what the runs came to, and the step that does not work (LE-14, LE-16).** With **Keep a history of the runs** on, a block **History of the runs** lists the newest 50 runs, each with the
  name that its workflow has now ("A workflow that is not in the list" when it was deleted), how it ended ("Done", "Stopped by you", "A step was refused"), how many of its steps went well, how long it took and when,
  and how many runs are kept in all; and a list, **Steps that did not work**, says for each workflow in which step (counted from 1) and in how many of its runs a step was refused, denied or failed. The page is told
  numbers, the names of the workflows and words of closed lists, never the digest of a workflow, the id of a step or anything that a step said or was given, and nothing of it is fed back to a planner or changes a
  workflow. **Delete history…** deletes the runs: a window of Windows (as for the workflows, with Cancel as the lit button) says how many, and your workflows are not touched; a file of the history that is damaged says
  so, with **Start the history again…**, which puts it aside and never deletes it. The page asks with what it saw of the history (its state, how many records were left out, how many runs and which is the newest), and
  nothing is deleted if the history is another by the time that the user says yes (a run that ended while the window was open, a stop, a private session, the switch; a run whose record is being written at the very
  moment of the answer is the one that can still go with the rest). It works with the history switch off as well, for
  what was kept is the user's to delete, and never in a private session. See LE-14 in `docs/WINDOWS-VERIFICATION.md`.
- **Look for files and folders in plain words (Settings > Tools, off until you turn it on).** Say or type "find PDFs about taxes from last month in my
  downloads", "find large videos", "find files named budget" or "where are my tax documents": Beekeeper reads the words by rules (no model, no network:
  the name, a kind of file such as photos, spreadsheets or PDFs, when it changed, how big it is, and which of your Documents, Desktop, Downloads and
  Pictures folders), says back what it understood, and lists the files and folders that match, the closest name first. "Open 2" opens the second one
  (a document, a picture, sound or video: never a program) and "show 3 in explorer" shows it, or a folder, in File Explorer. It reads names, sizes and
  dates only, builds no index and keeps nothing; the folders are those that tasks may already look in, and a place that Guardian protects, a link, or
  what Windows keeps out of sight is never listed. A task of the Queen has the same search as the tool `search_files`, which asks Guardian in words that
  the code writes from the request. Search by what is inside a file is not built. Built and tested with a simulated disk; its Windows check passes on a runner; not tried by hand: see
  TO-02 in `docs/WINDOWS-VERIFICATION.md`.
- **Sort the files of a folder after a preview, and put them back (Settings > Tools > Organize files and folders, off until you turn it on).** Say or type "organize my downloads by
  type" (or "by month", "by type and month", "tidy up my desktop"; "organize my files" asks which folder). Beekeeper looks at the files that are directly in Documents, Desktop,
  Downloads or Pictures and shows what would go into which folder, what it would leave where it is and why, and moves nothing until you press **Move the files**. A file is moved only
  if it is still the file that was looked at; none is replaced, copied or deleted (a name that is taken gets "(2)"); what Windows keeps out of sight, a file that is only in the
  cloud, one that is still downloading or changed a moment ago, a link, a folder and a file with more than one name stay where they are. The result card has **Undo** ("undo that",
  "put my files back"): every file that is still where the sorting put it goes back, and the folders that it made are removed when they are empty. What is about to be done is written
  to the audit log and to a record on disk (`file-changes.json`: paths, sizes and dates; the last 20 changes that have something to put back and 20 more that have nothing left, for 30 days; in memory only in a private session) before the first file is
  moved, and when either cannot be written nothing is moved. The emergency stop and read-only mode end a sorting between two files. It keeps its own record and not the list of
  Settings > Guardian > Changes you can undo. Not built: watching a folder.
  Built and tested with a simulated disk; the parts that are Windows' own (the hidden attribute, a move that never replaces, a junction) have checks in
  `tests/windows/tools/fileChanges.windows.test.ts`, which pass on a Windows runner, as does an end-to-end check of the built app; not tried by hand: see TO-06 in `docs/WINDOWS-VERIFICATION.md`.
- **Beekeeper suggests how to sort a folder.** "How should I organize my downloads?" (or "suggest a way to sort my pictures") looks once at the files that a sorting would move and says which way it suggests and why:
  your rules when they place some of the files, months when most files are of one kind, both kinds and months when there are many files of several kinds over many months, kinds otherwise, and nothing when every way
  would put all of them into one folder. The card lists what each way would make, and a button for each asks for that sorting with the same preview and the same yes as any other. The rules are code, no model is used
  and nothing leaves the PC; nothing is changed by asking, so read-only mode lets it through. Built and tested with a simulated disk; the sorting's Windows check passes on a runner, the suggestion has not been run on Windows: see TO-06 in `docs/WINDOWS-VERIFICATION.md`.
- **Rules for sorting Downloads (Settings > Tools > Rules for Downloads).** Write up to twenty rules: a folder of Downloads, and the kinds of file (pdf, docx) or the words in the name (invoice, receipt) of the files that go to it,
  or both. "Organize my downloads" now sorts by them: a file that fits a rule goes to the folder of the first rule that it fits (rules are tried in the order of the list, which the arrows change), and every other file goes by its
  kind, after the same preview and the same yes as any sorting; "by my rules" says it, "by type" or "by month" leaves the rules out, and with no rule nothing changes. A rule can only name one folder inside Downloads (no path, no
  name that Windows would refuse), a rule that says nothing of the files is refused, and "undo" puts the files back like any other sorting. The rules are in `settings.json` on this PC. Not built: sorting a file as it arrives,
  rules by size or date, rules for other folders. Built and tested with a simulated disk and page; sorting by rules passes its Windows check on a runner, the page has not been run on Windows: see TO-09 in `docs/WINDOWS-VERIFICATION.md`.
- **Rename many files at once after a preview, and put the old names back (Settings > Tools > Organize files and folders).** Say or type "rename the photos in my pictures folder: replace "IMG" with "Holiday"", "rename my
  files in downloads to lowercase", "rename my pdfs in documents by adding "2026-" at the start" or "add "2026-" to the start of the names of my files in documents". The steps are a closed set: replace
  a text, take a text out, put a text at the start or at the end (before the extension), number the files (from a number you choose, with the digits you choose, by name or by date, with a name or without), small, capital
  or title case, spaces to underscores or hyphens or none, and the day that the file was last changed. The words that go into a name are in double quotes and are used letter for letter. Beekeeper shows the steps and the old
  and new name of the first files, and renames nothing until you press **Rename the files**; the ending of a name (.pdf) never changes except in case, a name that another thing of the folder has is never given (nothing is replaced,
  and a name is not taken from a file that is renamed too), and what Windows keeps out of sight, a file that is only in the cloud, one that is still downloading or changed a moment ago, a link, a folder and a file with more than
  one name stay as they are. "Undo the renaming" (or a bare "undo" right after one) gives every file that is still named as it was left its old name; words about a sorting do not put back a renaming, nor the other way round. What is
  about to be done is written to the audit log (numbers and the name of the folder, never a file name) and to the record of the undo before the first file is renamed. A request that begins with "rename", is about many files and is not
  understood says what was not, and is not given to the assistant. Not built: renaming by a pattern, renaming one file, changing an extension. Built and tested with a simulated disk; its Windows check, a rename
  that only changes the case of the letters included, passes on a runner; not tried by hand: see TO-07 in `docs/WINDOWS-VERIFICATION.md`.
- **A task can sort and rename files too, but only after you say yes (the same switch: Settings > Tools > Organize files and folders).** The Queen has three tools for it. `plan_organize_files` and `plan_rename_files`
  look at the files that lie directly in Documents, Desktop, Downloads or Pictures (Guardian's permission to read files, asked as for any look) and make a plan: they change nothing, and give the task a plan number, how many
  files would go where, a few of the names and what would be left; sorting can also go by the rules for Downloads. `apply_file_plan` does a plan that the same task made, once and within ten minutes, after Guardian has
  asked you: the question is written from the plan that was kept (the folders and how many files go into each, or the first old and new names), never from what the model said, and the audit log gets fixed words and
  no file name. They are the same engine as the bar's sorting and renaming, so everything that holds there holds here: nothing is replaced, copied or deleted, a file that changed since the look stays where it is, the
  record of the undo is written first ("undo the sorting" or "undo the renaming" puts the files back), and the emergency stop, read-only mode and the switch are asked again before each file. Only the Queen has
  them, no other bee, and a task cannot do the plan of another task. Making a plan tells the model that plans the task the names of the folders and the first names of the files, before you are asked, so with a model in the
  cloud those names leave the PC. Not built: a task that suggests a way to sort. Built and tested with the real Queen, Guardian and engine over a simulated disk; the engine's Windows check passes on a runner, a task
  has not been run on Windows: see TO-06 and TO-07 in `docs/WINDOWS-VERIFICATION.md`.
- **A new page, Settings > Tools, for the everyday tools of this PC** (two switches so far, one for looking for files and one for sorting them; each tool has its own, and every one is off), and a
  seam in the Queen for families of tools, which lets other parts of Beekeeper add theirs without touching her own list.
- **A permission for what runs on this PC (Settings > Guardian).** A task that looks at the programs that run, the startup items, the services,
  the network or the error log of this PC (the PC doctor's reads, which come in the next versions) needs its own permission, like the screen,
  the clipboard and the files: **Never**, **Ask for each task** (the default: one question at the start of a task, remembered for that task only)
  or **Always**. The question says that what is found is told to the AI model that plans the task. The plain figures that "system info" and
  "battery" give need none. The audit log records a change of it like the others.
- **The PC doctor (Settings > Doctor, off until you turn it on).** When you say that your PC is slow (a complaint or a question is no order, so the planner would not take it; while
  the doctor is on it does, and with the doctor off it is answered in words as before), a task can check it (after Guardian has asked, once, for what
  runs on this PC) with two tools of the planner. It reads how busy the processors are, the memory in use, the room on your drives, how long it has been since a
  restart and which programs use the most (what each holds in memory, as Task Manager shows it under Memory, and its share of the processors), and says what looks
  wrong with the figures that it stands on: memory almost full, the processor busy, a drive almost full, a PC that was not restarted for weeks. Each finding names
  its evidence (`mem.used`, `prog.chrome`, `disk.c`). Where closing a program would help it offers to, and the question that you answer is made from what was
  measured (the program, what it would do, what it may cost) and not from anything that a model wrote: a model can only take an offer up by its number. The program
  is asked to close the way its own window does; when it does not, ending it by force is a second question of its own. After a fix the PC is given a moment and
  measured again, and the answer says whether the figures moved, or that it cannot tell; a fix that did not work or was cut off is said so, and is not tried again.
  Windows itself, its security, the desktop and Beekeeper are never offered and never closed. Built and tested against fakes and a real PowerShell 7 (the closing script
  was run against real processes, and leaves alone any process that is not the one that was measured). On a Windows runner `npm run verify:windows` reads the PC with the helpers and closes a program of its own, and the
  packaged app takes a complaint through to a report (`tests/e2e/doctor.spec.ts`, with a scripted model); no person has tried it: see DO-06, DO-12, DO-13 and DO-14 in `docs/WINDOWS-VERIFICATION.md`.
- **The PC doctor checks the network too.** When you say that the internet is slow, the Wi-Fi is down or it keeps dropping (`my internet is slow`, `my wifi isn't working`, `no
internet`, `is my internet working`), a task can check how the PC is connected, with a third tool of the planner (after the same question, once, for what runs on this PC). It
  reads which of the real network adapters (Wi-Fi, Ethernet, a mobile modem: not a virtual switch, a tunnel or a Bluetooth link) are up and how fast, whether the network gave
  each an address, whether it has a way out (a gateway) and a name server, what Windows itself says that the PC reaches (the internet, or only the local network) and whether a
  proxy is set; and says what looks wrong with the evidence it stands on (`net.adapters`, `net.verdict`, `net.proxy`): not connected, no address from the network, connected but
  not to the internet, no name server, a proxy that may be in the way, a slow Wi-Fi link or cable. It sends nothing over the network, changes nothing of it and offers no fix (it can
  not change a network without administrator rights); the finding says in plain words what you can do (restart the router, turn Wi-Fi off and on, sign in to a public Wi-Fi, switch the
  proxy off in Settings). It never says the name of an adapter or of a network, an address, the name of a server or the text of a proxy setting. Built and tested against fakes and a
  real PowerShell 7; on a Windows runner `npm run verify:windows` reads how it is connected, and no person has tried it on a home network: see DO-03 in `docs/WINDOWS-VERIFICATION.md`.
- **The PC doctor can test the internet too, if you switch it on (Settings > Doctor > "Let the check test the internet too", off until you do).** The check of the network reads what
  Windows already knows and sends nothing; with this switch on, a fourth tool, `test_internet`, also asks your router to answer (a ping, which does not leave your network), looks up
  the name of `www.msftconnecttest.com` (the address that Windows itself asks to tell whether it is online) and fetches one tiny page from it, and says where it stops: a router that
  does not answer, names that cannot be looked up, a sign-in page in the way (a public Wi-Fi that wants you to sign in), an internet that cannot be reached, or a connection that is
  slow (the router, the lookup, the page), each with its evidence (`net.router`, `net.lookup`, `net.fetch`) and what to try. A router that answers no ping but carries the traffic is
  told as that, and is no finding. Microsoft sees this PC's internet address and the time, as it does for Windows itself; no cookie, no sign-in, nothing of yours is sent, no other
  address is ever asked, and the page is not shown or kept. The tool is held to the same permission as the check of the network ("What runs on this PC": Never refuses it, Ask asks once for the task), is gone on the very next call when you switch the checks off (and ends
  one that is under way), and the check of the network never makes them. It is there only for a request about the connection (what you say to the request, or a saved workflow that you run): no other
  request can ask the internet, whatever was allowed before (review c-sec 170311 F1). See DO-04 in `docs/WINDOWS-VERIFICATION.md`; built and tested against fakes, a server of this machine and a
  real PowerShell 7, and run once by hand against the real address; on a Windows runner `npm run verify:windows` asks its router and that address.
- **A task that goes on does not give the model again what the PC doctor has forgotten (review c-sec 211358 F1).** The doctor forgets what it found after half an hour, and when it is switched off, but a task that
  waited for you (or was paused) still held the answers of its checks in the conversation that it sends to the model. Now, before every request, what is over is taken out of that conversation, with what the
  model said or asked after it, and the report of a bee that was made from it is treated the same way (and is not handed to another bee after). What you said, and how each step ended, stay.
- **The check of the system log keeps what it read when its time runs out or a query fails (DO-05, review c-cor F1).** A drive that had a bad block was told as nothing when a later id of the same provider could not
  be asked in time, because the whole provider was thrown away. Now what was read of the ids that were reached is told, the provider is named as one that was not read in full (with the word for why: it took too
  long, or Windows did not allow it), and what was counted is told as "at least"; a query that fails costs only its own id.
- **The PC doctor can look at the log of Windows (DO-05).** When you say that your PC restarted or shut down by itself, shows a blue screen or keeps crashing (`why did my pc restart by
itself`, `i got a blue screen`), or ask about the error log or the event log, a fifth tool, `check_events`, counts what Windows recorded in its **System** log in the last 7 days of a short,
  fixed list of known events and says what they come to, with the evidence under each finding (`ev.shutdown`, `ev.bugcheck`): a shutdown without warning (a power cut, a crash or the
  power button, which the record does not tell apart), a blue screen with its stop code and what that code usually comes from, a drive that reports errors or has to retry (back up first), a
  hardware error that was not corrected, hardware errors that the hardware corrected by itself, the graphics driver reset, Windows running short of virtual memory, the processor held back
  by its firmware, and Windows updates that failed. It reads only counts and times: never the text of a record (so no path, no file or program name), never the Security log, and not the
  Application log (the crashes of programs are read by a check of their own, `check_crashes`). A log with nothing that it knows is told as "nothing that I recognise in the system log of the last 7 days", in the
  past, and not as a PC that is fine; a provider that could not be read is told as one, and never as nothing (what the other providers of the same area counted is told as "at least", with the one
  that was not read named). The log is asked once for each id of a closed list, so that a noisy id does not hide an older, rarer one of the same provider. It is the same permission as the other looks at the PC ("What runs on this
  PC"), changes nothing, sends nothing and is the Queen's alone. See DO-05 in `docs/WINDOWS-VERIFICATION.md`; built and tested against fakes and a real PowerShell 7, and on a Windows runner `npm run verify:windows`
  reads the System log with every provider answering. Which provider writes which event is Windows' to say, and has not been checked on a PC that has such events.
- **The PC doctor can tell what starts with Windows, and turn off a program that you do not need there (DO-08).** When you say that your PC takes long to start (`my pc takes forever to boot`) or ask what starts with it (`what programs start
with windows`, `what are my startup programs`), a sixth tool, `check_startup`, reads what the Startup apps tab of Task Manager shows: the Run keys of the registry (your
  account, all accounts, and all accounts for 32-bit programs), the two Startup folders and the startup switches of the apps from the Microsoft Store. For each entry it reads its name, the program that it starts (a file name, and only when that is
  certain: never a path, an argument or the command) and whether Windows has it on or off (the approval that Task Manager keeps), and says what that comes to: a note when twelve or more
  programs start with Windows (a warning from twenty), and a note for one of a short list of programs that you open by hand (Spotify, Steam, Epic Games Launcher, Skype, Zoom, uTorrent,
  Telegram, Viber), with what turning it off costs and where the switch is (Task Manager, or Settings > Apps > Startup). A program that is not on that list is counted and never suggested,
  whatever its entry is called. It does not read scheduled tasks, services, policy entries or other accounts, and says so; a place that could not be read, or has more
  entries than are read, is told as that and never as an empty list. It is the same permission as the other looks at the PC ("What runs on this PC"), sends nothing and is the Queen's alone.
  **For a program of that list that starts from the startup list of your own account, the check also offers to turn that entry off** (`apply_fix` takes it up by its id, like any fix of the
  doctor). Guardian always asks first (it is a setting of Windows), and the question says what will happen. The change is the switch that Task Manager (Startup apps) and Settings > Apps >
  Startup keep: nothing is deleted, the entry stays where it is, and turning it on there puts everything back (Beekeeper does not turn it back on by itself). The helper looks at the
  entry again first and changes it only if it is still the one that was looked at (the same name, the same command and the same approval), and tells you when it is not; it never touches the
  entries of all accounts or the Startup folders, which are listed and never changed. What you are told is what was read back (the entry reads as off), and that this does not close the
  program if it is open now, that another entry or another way of starting may still start it, and that what it does to the next sign-in was not measured. See DO-08 in
  `docs/WINDOWS-VERIFICATION.md`; built and tested against fakes and a real PowerShell 7, and on a Windows runner `npm run verify:windows` reads what starts with Windows and turns off an entry of its own. Which first
  byte of an approval means what, and that Task Manager shows the entry as disabled after the change, have not been checked by a person on Windows.
- **The PC doctor says in plain words what a code that Windows showed means (DO-10).** When you paste or read out a code and ask what it is (`what does error 0x80070005 mean`, `windows update
failed with 0x8024402c`, `what does DPC_WATCHDOG_VIOLATION mean`, `what does event 41 Kernel-Power mean`), a seventh tool, `explain_error`, looks it up in a fixed table of about a hundred and forty
  codes (system errors, the statuses of the kernel that a crash of a program shows, errors of Windows Update and of the servicing that installs updates, the stop codes of blue screens, and the events
  of the system log that the doctor counts) and says what it means and what to try first, and that the code says what Windows could not do and not why it happened on this PC. A code can be given as
  hex (`0x80070005`, or eight digits), by name (`ERROR_ACCESS_DENIED`, `E_ACCESSDENIED`), in decimal as a log or a script writes it (`-2147024891`, `-1073741819`) or as an error number (`error 1603`, a
  system error); a number that is both a stop code and a system error (`0x7e`) is told as the two, and the user is asked which one they saw. A code that is not in the table is told by its kind, with the
  words that the model has to say that anything more is from general knowledge and a guess for this PC. The answer is made of the words of the table and never repeats a word of what was pasted, the tool
  reads nothing of the PC, sends nothing, asks nobody (a look-up) and is the Queen's alone; it is there only when Settings > Doctor is on. See DO-10 in `docs/WINDOWS-VERIFICATION.md`; the table is
  taken from the public lists of Microsoft: a Windows runner checks that Windows knows each of its system error numbers (`npm run verify:windows`), and what it says of them has not been compared with a Windows
  (`net helpmsg`, Event Viewer).
- **The check of what starts with Windows no longer makes this PC contact another computer to list a Startup folder (DO-08, review c-docs F1).** The text of a Startup folder was asked of Windows with the default of
  `Environment.GetFolderPath`, which looks for the folder, and the folder was then listed: a folder that Windows redirects to a share (`\\server\share`), that is a mapped network drive or that is reached through a
  link would have made this PC look up the server, connect and sign in to it, which PRIVACY.md says that the doctor never does outside the internet checks that you switch on. The text is now asked without looking for the
  folder, and a folder is listed only when it is written in full with a drive letter, is on the drive that Windows is on and has no link in its path (the parts are asked about one by one, never below a link). A folder
  that does not pass is not looked at and is told as "the programs that start with Windows (it is kept on another computer or drive, or reached through a link, so it was not looked at)", never as empty (a new word,
  `declined`, of the closed list of why a reading could not be made); the other places are read as usual. A Startup folder on another local drive is not read either. The checklist of Windows (DO-08 step 20) and a
  check of `npm run verify:windows` hold it to a real Windows; the two other review remarks on that checklist are answered in it (the fixture entry is stored with literal quotes, and a refusal is remembered within one
  request and not across requests). On a Windows runner a share that is not there, a drive of another letter and a path through a junction are not looked at; a real share and a mapped drive have not been tried.
- **The PC doctor can remember what keeps coming back (DO-16).** With **Remember what the doctor finds** (Settings > Doctor, off until you turn it on), Beekeeper notes on this PC, sealed for your Windows
  account, which kinds of problem your checks found and on which days, and a later check says when the same kind was found on another day. What is said of it goes to the planning model with the check's
  findings. Nothing of a private task or session is noted or said; the page lists it and forgets it. See DO-16 in `docs/WINDOWS-VERIFICATION.md`; built and tested against fakes, and a Windows runner seals it, reads it
  back and forgets it (`npm run verify:windows`, without the sealing of Electron); no person has tried it.
- **The PC doctor can look at what runs in the background (DO-07).** When you ask (`what is running in the background`, `is something odd running`), a tenth tool, `check_background`, lists the programs without a
  window that use the most, says which of them load the PC, and which run from a Temp folder or your Downloads folder and whether their file has a signature inside it (a warning only for none; a signature proves
  nothing either way). No path is read into what is told, nothing is ended or scanned. See DO-07 in `docs/WINDOWS-VERIFICATION.md`; tested with fakes and a real PowerShell 7, and on a Windows runner
  `npm run verify:windows` finds a program of its own without a window.
- **The PC doctor can tell you when something needs attention (DO-17).** With **Tell me when something needs attention** (Settings > Doctor, off until you turn it on), Beekeeper looks once a minute at how busy the
  processor is, the memory in use and the room on the drive of Windows, and shows a silent notice when one of them has been at the level of a problem for a few minutes: at most one a day and one of each kind a week,
  never in a private session, under Guardian's Never, on a locked screen or during a focus session. No helper, no program name, no model, nothing sent; only when the notices were shown is kept, sealed. See DO-17 in
  `docs/WINDOWS-VERIFICATION.md`; built and tested against fakes; a Windows runner takes its looks from the real PC (`npm run verify:windows`), and no notice has been seen on Windows.
- **The PC doctor looks at the drives and the graphics processor too (DO-02).** A check now says when a drive was busy 90% of the time or more, and when the graphics processor was, with the programs that used it
  (numbers from the counters of Windows over about a second, so a note and not a verdict). A virtual PC without them says that it could not look. See DO-02 in `docs/WINDOWS-VERIFICATION.md`; built and tested
  against fakes and a real PowerShell 7, and a Windows runner measures its drive, and the graphics processor or says that it could not (`npm run verify:windows`).
- **The PC doctor can say what kept happening (DO-11).** With **Keep a history of how busy this PC is** (Settings > Doctor, off until you turn it on), Beekeeper keeps ten minutes at a time of how busy the processor
  and the memory were and how much room the drive of Windows had, numbers only and sealed, for seven days. A check of your PC then says when the memory was often almost full or the processor often busy over the last
  day, and when the drive is filling up at a rate that would fill it within weeks. Turning it off deletes it; nothing of a private session. See DO-11 in `docs/WINDOWS-VERIFICATION.md`; built and tested against
  fakes, and a Windows runner keeps a record of the real figures and reads it back (`npm run verify:windows`); it has not run for hours on a PC.
- **The PC doctor remembers what helped (ME-06).** When closing a program that you allowed was measured to help, and **Remember what the doctor finds** is on, Beekeeper notes its name with that day, and a later
  check that finds the same problem says that it got better after that program was closed. Settings > Doctor lists it and forgets it with the rest. A change of a startup entry cannot be measured, so is not noted.
- **The health of your PC on the Doctor page (UX-14, DO-01).** While the PC doctor is on, Settings > Doctor shows **Health now**: how busy the processors are, the memory in use, the free room on the drive of
  Windows and the time since it started, read again every two seconds while the page is open, and **Check now**, which runs the same check as a task's and lists what looks wrong with the figures, without
  offering to change anything. The figures are not kept and nothing is sent; what a check found is kept in memory, never on disk, for half an hour, so that the page shows it when you come back, and is dropped sooner
  when a switch of the doctor turns, the memory is forgotten, a private session begins or ends, Never is set or Beekeeper ends. It is refused when Guardian's permission for what runs on this PC is Never. Also
  fixed: the check of the processor said that no program stands out when the list of programs could not be read; it now says that which programs use it could not be read. See UX-14 in
  `docs/WINDOWS-VERIFICATION.md`; built and tested against fakes, and on a Windows runner the packaged app shows the view and runs its check (`tests/e2e/doctor.spec.ts`); no person has tried it.
- **The PC doctor can save a diagnostic report (DO-15).** When you say `save a diagnostic report` (or `write a report of what you found`), the doctor writes what it checked for that request, and the
  fixes it carried out, to a new file in `Documents\Beekeeper\Reports`, after Guardian has asked (it is a file that is written, so read-only mode and "Suggest only" refuse it). The report has the
  findings and the evidence in the same plain words as the answer, in blocks that nothing in them is read as Markdown, and says that it is a record and no proof. It holds names of programs and services
  of your PC, so look at it before you send it to anyone; Beekeeper never sends or deletes it. Nothing is saved in a private session, and a request that has nothing checked (or whose findings were forgotten)
  says so. It is not written either when Stop, read-only mode, "Suggest only", the doctor's switch or a private session comes between the question and the file. The Queen's alone. See DO-15 in `docs/WINDOWS-VERIFICATION.md`; built and tested against fakes, and on a Windows runner the packaged app saves one after a yes and none on a No, in read-only mode or in a private session (`tests/e2e/doctor.spec.ts`, a scripted model).
- **The PC doctor can look at the programs that crashed or froze (DO-05).** When a program keeps crashing, freezing or closing by itself (`chrome keeps crashing`, `why does word keep closing`,
  `which programs crashed`), a ninth tool, `check_crashes`, reads what Windows recorded in its Application log in the last 7 days: for each program, by the name of its file, how often it crashed or
  stopped responding, on how many days, and for a crash the code of the exception, which is explained from the table of codes. A program that did it three times or more is told (a problem when it
  happened on three days or more), and many programs failing are told as such. The evidence lists the ten that failed most, with each code; the others are counted. Only the name and the code of a record are read, never a path, a version or any text; any program can write to that log,
  so a name is data, nothing is offered, and nothing is changed. Under the same permission as the other looks of the doctor, forgotten as they are, and the Queen's alone. See DO-05 in
  `docs/WINDOWS-VERIFICATION.md`; tested with fakes and a real PowerShell 7, and a Windows runner reads the Application log (`npm run verify:windows`); which value of a record holds what has not been checked on a PC
  with such records.
- **The PC doctor can look at the services of Windows (DO-09).** When you say that something that runs in the background does not work (`which services failed`, `windows update is stuck`, `why won't my
printer print`, `why is there no sound`, `bluetooth is not working`), an eighth tool, `check_services`, reads, for a closed list of thirty-two services of Windows (the ones that updates, the network,
  sound, printing, security, the system and devices depend on) and never any other, whether each runs and how it is set to start (by itself, a little after startup, when it is needed, or Disabled: a
  service that is set to Disabled and still runs is told as both), which of the others in the list it needs directly, and how many times in the last 7 days the Service Control Manager recorded in the
  System log that one of them did not start, did not answer in time or ended unexpectedly. The model chooses the part of Windows (`updates`, `network`, `sound`, `printing`, `security`, `system`,
  `devices` or all of them) from that closed list and cannot name a service. Six findings: a part of Windows that should always run is not running or is paused (eleven of them, whatever the part asked about),
  a service that is set to start by itself (also a little after startup) is not running or is paused, services set to Disabled (a warning for Windows Update, Wi-Fi, sound and the firewall; a note where people do it on purpose, such as printing,
  another antivirus and Bluetooth; nothing for what is turned off to save the disk), a service that needs another that is set to Disabled, and what Windows recorded of a service of the list (a warning
  on one day, a problem on three days or more, a day counted once whatever the kinds of record, "at least" when the log was cut or not read in full) and, when every part is asked about, of names that
  are in no list. A service that starts when it is needed and is stopped is told as normal and never as a fault, the log is told as the past and never as proof, and what could not be read comes first.
  Nothing is started, stopped or changed and no fix is offered: the answer says that the Services app has the switch and that it asks for an administrator. WMI is not used, because asking WMI can start the
  very service that is being checked: the states come from the Service Control Manager one name at a time, and the start types and the services that each needs from the registry, read only. No name of a
  service that is not in the list is read, counted or told, and no command or account of a service. The tool is the Queen's alone and a look at this PC for Guardian (What runs on this PC). See DO-09 in
  `docs/WINDOWS-VERIFICATION.md`; unit-tested with fakes and a real PowerShell 7, and a Windows runner reads the services (`npm run verify:windows`); which record of the Service Control Manager holds the name of the
  service, and in which value, has not been compared on a PC with such records.
- **Changes you can undo (Settings > Guardian), and a question that says whether a step can be undone (GU-18).** When a task changes the volume, the brightness,
  a note or a timer, the question says "You can undo this afterwards in Settings > Guardian." (only when Beekeeper could read what the step changes before you
  were asked), and Settings > Guardian > **Changes you can undo** lists the change in plain words ("The volume was changed from 65% to 40%") with an **Undo**
  button. Undo looks first that the thing is as the step left it, and leaves it alone when it was changed again since (by you or by something else); it is
  refused in read-only mode (and stopped there when the mode comes on while it is under way, which it says), written to the audit log before it is done, ended by
  the emergency stop (also while it waits behind another undo), done once and one at a time; the volume and the mute are put back in one call (muted first and unmuted
  last, so nothing is heard in between), only on the playback device that they were changed on, and an undo that a stop cut off is finished by pressing Undo again. The note that a step wrote or deleted is the one that its own call
  wrote or took away, and a deleted note is put back only while there is room for it, so that no other note is pushed out. A question about a step that
  matters and cannot be undone (an e-mail sent, the Recycle Bin emptied, a program force closed, the PC put to sleep) says that, and why. Only you undo: no tool
  of a model can. The list is kept in memory only (it is gone when Beekeeper ends, and what a private session changed is forgotten when it ends, also what a private task does after
  the session has ended) and a change is
  good for an hour (a day for notes and timers). Moved files have the same register and no adapter yet: the organiser of files that comes with HiveTools will use
  it. Unit-tested with fakes and, for the effects, against a small simulated world; never run on Windows (see GU-18 in `docs/WINDOWS-VERIFICATION.md`).
- **Bees: the Queen can hand a part of a task to the Worker Bee, the Scout Bee or the Memory Bee (AG-01, AG-02, AG-03, AG-05, AG-09, AG-13, AG-15).** Settings > AI > Tasks with
  several steps has a new switch, **Let bees help** (off). With it on, the Queen may hand one part of a task at a time (six at most) to a bee and answers for the whole task
  herself: the **Worker Bee** does things on this PC with the commands (apps, volume, brightness, timers, alarms, reminders, notes, files, mail drafts) up to a medium risk, the
  **Scout Bee** looks up the weather, words, sums, units and the time and changes nothing, and the **Memory Bee** tells what the memories that you asked Beekeeper to keep say
  about its part (it has no tool, and is not asked when none fits). Each bee has only the tools of its job, and Guardian holds it to its job for every step, in code and not by what
  it was shown (a refusal is written to the audit log before anyone is asked); the question names the bee ("Worker Bee: Set an alarm ..."), the bees ask you one at a time, and
  what you said no to is not asked again of another bee. What a bee reads taints the whole task, as it does the Queen's, a private session stays private for all of them, Esc
  stops them with the task, a pause and a change of the request reach them, and what they spend comes from the task's own steps and time (the most that a task may call is for the
  whole task: what the bees used is not there for the Queen to use again). A bee is told the whole request, with what you said since (a request that has grown too long to
  hand over is not cut: the Queen does that part herself). The task card lists the bees, with where
  each stands and how many steps it took, and tags each step with the bee that took it, as it happens. A task that handed a part over cannot be saved as a workflow. Unit-tested
  end to end with a scripted model and fakes (a task split between three bees), never run on Windows (see AG-09 in `docs/WINDOWS-VERIFICATION.md`).
- **The Doctor Bee (AG-06).** With **Let bees help** and the PC doctor both on, the Queen may hand "why is my PC slow?" to a fourth bee, the **Doctor Bee**. It has one tool, the PC
  doctor's check (the same look at what runs on the PC, asked of you first as "Doctor Bee: Let Beekeeper look at ..."), and says what it found, with the evidence and the
  fixes that were offered by their ids. It changes nothing: a fix is put to you by the Queen, who is shown the offers that the bee's check made (they belong to the request),
  with the question that is made from the offer as before. The bee is not offered while the doctor is off. The tools of the PC (the search for files) are now the Worker
  Bee's too, while their own switch is on. What the bees of a task changed is part of what the task changed for its undo. Unit-tested end to end with a scripted model and a fake
  PC, never run on Windows (see AG-09 in `docs/WINDOWS-VERIFICATION.md`).
- **The Guardian Bee (AG-08).** Settings > AI > Tasks with several steps has a new choice, **Guardian Bee** (off): a second look at a step before Beekeeper asks you about it or
  does it, by a quick language model that is shown your request and the step as data and that can only say no, for one of three reasons that are Beekeeper's own words (the step is
  not part of what you asked for, it looks as if text that was read made it happen, it could do more harm than you meant). On "Steps that change something that matters" it looks at
  what the policy rates medium or more (and at any change once something that was read gave orders), on "Every step" at all of them. It is asked after the policy and the limits of the
  agent have said allow or ask, never about a step that was refused (so it cannot turn a no into a yes), and the step is decided again after the look, so that a stop or read-only
  mode that came meanwhile wins over a yes. When it cannot be had (no model, a failure, an answer that is not a verdict, no answer in eight seconds) the step goes on as before and the
  audit log says so once, unless you switched on **Do nothing the Guardian Bee could not look at**: then a step that it was to look at is refused instead (`review-unavailable`,
  "the Guardian Bee could not be asked" on the card). A step that it said no to is refused before you are asked, written to the audit log with its reason (`vetoed-injected`,
  `vetoed-not-asked`, `vetoed-unsafe`) and shown on the card as "the Guardian Bee said no": no word of its model reaches the card, the log or the planner. It is not asked about the
  steps of a workflow, which you approved as a whole. Unit-tested with a scripted model, never run on Windows (see AG-08 in `docs/WINDOWS-VERIFICATION.md`).
- **A history of what you copy (Settings > Tools > Remember what I copy, off until you turn it on).** Say or type "show my clipboard history", "clipboard history search for invoice",
  "copy number 2 again", "pin number 1" or "delete number 3", and "clear my clipboard history" (which asks first). It keeps the text that you copied lately (up to 50 items for a
  day, a pinned one for a week), in memory: it is gone when you turn the switch off, when Beekeeper closes, and when you press **Clear now** on the page, unless you also turn on **Keep it when
  Beekeeper closes**: then it is written to a file of Beekeeper's data folder, sealed (AES-256-GCM, with a key that Windows seals for your account, which no other user of the PC can open) so that it is
  still there at the next start, and the file is removed when you turn either switch off or press **Clear now** (and, if it could not be removed, at the next start while that switch is off). A copy that is being
  read, or an item that is being put back, when you press **Clear now** or switch the history off is dropped and does not come back; "delete number 3" writes the file again without that item and says when that
  could not be done; the list says "pinned first, then the newest" when something is pinned, and a pin says that a pinned item is kept for a week and the others for a day. It keeps no copy that looks
  like a password, a key or a card number, none that a password manager or another program marks as not to be recorded (the formats that Windows' own history looks at), none from a
  program of Guardian's never-touch list or one that your rules for apps say never or ask about, none from a program that cannot be told, and none that Beekeeper made itself. What
  was on the clipboard when the history was switched on, or when a private session ended, is not in it, and a private session records and shows nothing. The page and the bar say how
  many items are kept and never what they are: the words of a copy are shown only in the list that you asked for, as plain code, are never said aloud, are not what "copy that" or "repeat that" take, and are in no history, log or audit entry. Windows is asked
  about the clipboard without opening it (it is looked at every three-quarters of a second, so a copy that is replaced within that time is missed), and nothing leaves this PC. A task of the Queen can
  list the items (their kind, length, program and age, never a word of them) and put one back. Not built: pictures and files. Built and tested with a simulated clipboard and disk; the calls
  to Windows and the files have checks in `tests/windows/tools2/clipboardHistory.windows.test.ts` and `clipboardFiles.windows.test.ts`, which pass on real Windows in CI: see TO-04 in `docs/WINDOWS-VERIFICATION.md`.
- **Arrange your windows in plain words (Settings > Tools > Arrange my windows, off until you turn it on).** Say or type "snap this window left" (or right, top, bottom, a corner, a third, two thirds,
  the center), "maximize this window", "minimize this window", "minimize everything", "move this window to my other monitor", "tile my windows" (or "side by side", "stacked", "in a grid", "in a cascade") or
  "put chrome and notepad side by side". "This window" is the window that was in front when you opened the bar: while the switch is on, Beekeeper notes which that was each time the bar comes up, in memory,
  for ten minutes, and when it cannot tell, or the window is one of Beekeeper's own, the desktop, the taskbar, too small, always on top, letting clicks through or of a program that cannot be told, it
  says so and moves nothing in its place. Windows land where you asked by their visible frame, on the monitor that they are on (a window to another monitor keeps its place and size relative to it); a
  window that Windows will not move (a program that runs as administrator) or that does not stay where it was put is named in the answer. Every answer names the programs that moved, never the title of a
  window, and has a button, or the words "put my windows back", that put them back as they were (the last 10 arrangements, for half an hour, in memory only, and a window that was moved by somebody else since
  is left alone). It does not close windows, type, click or change the focus. Read-only mode refuses it, and read-only mode turned on (or the switch turned off) while windows are being moved or put back ends it at once:
  the windows that were not reached are left as they are, and the answer says so. A task of the Queen can arrange the windows of programs that it names by their files (Guardian asks as your level says; not "this window" and not the undo). Built and tested with simulated windows and monitors; the
  calls to Windows have checks in `tests/windows/tools2/windowPlacer.windows.test.ts`, never run on Windows: see TO-10 in `docs/WINDOWS-VERIFICATION.md`.
- **Workspaces: a name for a few programs, files and pages that open together (Settings > Tools > Workspaces, off until you turn on "Start workspaces").** Say "save my windows as writing" to keep the programs that
  are open (the name of each as the Start menu knows it, and the place of its window when it is on a half, a third, a quarter or the center of its monitor: never a title of a window, and a window that is minimized
  or on another desktop is not kept), then "start my writing workspace": the bar lists what will open (a program by its name and place, a file by its full path, a page by its address with no query) and asks first; after
  your yes each item is opened one after the other, and a program that is not installed, that two apps come to equally, a file that may not be opened (the files tool is off, or the file is outside your folders or is
  a program) or an address that is not https is said by name and nothing is opened in its place. Nothing is ever closed. Windows are given their places when they come (every half second, ten seconds in all), found by
  the program that was started and never by a word in a title, and all of them are put back by one "put my windows back". "List my workspaces", "what's in my writing workspace" and "delete the writing workspace"
  (it asks first) do the rest; Settings > Tools > Workspaces lists them, and adds, changes (eight items, twenty workspaces) and deletes them. A workspace is started by its name, so a new name has to be one that can be said
  (letters, numbers, spaces and a few marks); a change that is not yet in the file (a disk that cannot be written) is said to be only in memory, with "Try again" in Settings. What you said yes to is what is started: a workspace that was changed since,
  or a switch that went off and on, opens nothing. It has its own switch (turning on arranging windows does not turn it on); read-only mode refuses starting and making one (not deleting, not the list), and turning the
  switch off or read-only mode on while it runs ends it at once, with the items that were not reached said so. A private session keeps no record of the programs that are open: making a workspace is refused there.
  Words that are about an app and not about a workspace ("open citrix workspace") still open the app, as they did before there were workspaces: they go to a workspace only when one is called so, and a start that
  opened nothing says so first and what the workspaces have to say after it.
  The workspaces are in `%APPDATA%\Beekeeper\workspaces.json`, plain, with names, paths and addresses only; a file that cannot be read is left alone and a file that is not one is put aside. A task of the Queen can list
  them (their names, their programs, the names of their files and the sites of their pages, never a full path or address) and not start one. Built and tested with simulated programs, files and windows, never run on Windows: see TO-11 in `docs/WINDOWS-VERIFICATION.md`. A confirmation that only makes Beekeeper forget what it kept (the clipboard
  history, a workspace) is no longer held back by read-only mode, as the Forget buttons are not.
- **Focus mode: a time with your own notices held back and your distractions out of the way (Settings > Tools > Focus, off until you turn on "Focus mode").** Say "focus for 25 minutes" (a minute to eight hours;
  "start focus mode" is 25 minutes), "extend focus by 10 minutes", "how long is left in focus mode" or "end focus": it always ends by itself, and a focus of more than a few minutes tells you a minute before the end.
  While it is on, the notices of Beekeeper's own that arrive by themselves are held back: they are counted and dropped, and what they said is not kept (today that is the "Update ready" toast of an update that the
  automatic check downloaded; the end of a task, a timer, a screenshot that was saved and a question that a task waits on are still shown), and the windows of the programs that you name in Settings > Tools > Focus
  (ten at most, by the whole name of the program: `winword` for Word, and "word" is not "winword"; Settings can list the programs that have a window) are kept minimized, a few at a time, every two seconds. That also
  needs "Arrange my windows"; a window that you bring back is left alone for the rest of the focus (and so is one that was minimized or hidden by its program when the focus began), a window that has no button in
  the taskbar (a dialog that its program owns) is never minimized, and nothing is
  closed or moved. The bar shows "Focus: 12 minutes left" with an End button (it is not read out every minute), the tray says "Focus until 4:20 PM" with an End focus item, and Settings says until when. It never
  switches on the Do Not Disturb of Windows, which no program can: "do not disturb" gets a card that says so, with a button that starts focus mode for the time that you said. A stop (the words "stop" or "cancel", a Stop
  button, the double Escape of a task that works the screen) ends the keeping of the windows and leaves the rest of focus on, and leaves the line that every stop leaves in the audit log ("cancelled focus 1": no program,
  no window, none in a private session); Escape alone, the words that only close the bar ("close", "never mind", "be quiet") and quitting are not a stop of it. Read-only mode refuses a start (and says what "do not
  disturb" is, for that begins nothing), and read-only mode turned on or the switch turned off ends it at once; ending is never refused. It is in memory only: nothing about it is written to the disk (the list of programs
  is a setting), quitting ends it, and a focus that was on while a private session was on makes no notice of Windows and leaves nothing in the audit log. A task of the Queen can say how long is left and start it (Guardian
  asks as your level says, with the programs named, and that focus keeps just those; refused while it is on), and not end it. Also: every notice of the
  PC is now made in one place (`src/main/notifier.electron.ts`, and a test fails for any other), the "Update ready" toast of an update that you asked for with "Check for updates" is shown as always, and
  the buttons of "which one did you mean?" still answer it when the words were handed on from workspaces or focus to opening an app. Built and tested with simulated windows and notices, never run on Windows:
  see TO-16 in `docs/WINDOWS-VERIFICATION.md`.
- **Accent color (Settings > General > Appearance).** Choose one of eight colors (Honey, the brand's, is the default, and nothing changes until you choose another) or type your own as `#rrggbb`: the buttons,
  switches, highlights and the ring of the focus of every window follow at once, the pinned screenshots among them. Each color is made lighter in the dark theme and darker in the light one only as far as is needed
  for text and controls to stay readable (checked against WCAG contrast), and warnings, refusals and errors keep their own colors, so that "careful" looks the same under any accent. Pinned screenshots now also
  follow a change of the theme, which they did not. Built and tested with simulated windows, never run on Windows: see UX-17 in `docs/WINDOWS-VERIFICATION.md`.
- **The History says how a task went (UX-15).** A request that the Queen took as a task showed only "Started a task". Its row now says how the task went and in how many steps ("Task done in 3 steps", "Task failed
  after 1 step"), the search finds it by those words, and a "Tasks" filter shows only such requests. Only that is kept in `history.json`, never what the task did or answered. Nothing of it is written for a task
  that became private, or when the history was switched off and on or cleared, or a private session ended, while it ran. Built and tested with a simulated Queen, never run on Windows: see UX-15 in
  `docs/WINDOWS-VERIFICATION.md`.
- **A dashboard, full screen (UX-10).** Settings has a new first page, **Dashboard**: whether the bees are working and how many tasks were recorded, the figures of the PC, the newest saved requests with how their
  tasks went, how much the memory holds, how many workflows there are, focus, and the look, each card with a button to its page. It reads what the pages read, and nothing of the memory or the PC while they are
  off. "Open my dashboard" (in the bar, by voice, or in Hindi) opens it in full screen; a **Full screen** button, Esc and F11 work on every page of Settings. Built and tested with simulated windows, never run on
  Windows: see UX-10 in `docs/WINDOWS-VERIFICATION.md`.
- **Bees hand their answers to each other (AG-10, AG-12).** The Queen can pass the answer of an earlier bee to the next one by its name: every reply of a bee now says what its answer is
  called ("Its answer is called scout-1."), and `delegate` takes up to three of those names as `inputs`. The next bee is given exactly what the first one said, as data in a block of
  its own and scanned again as any text that a bee reads is, instead of what the Queen made of it (the Worker Bee that sets a reminder about the weather is given the Scout Bee's
  own words). An answer that was cut off by a stop is not kept, one that a bee could not finish is passed on as that, and what is kept is only the answers of this task (at most
  eight, in memory, gone with the task). A bee that goes on the internet (the Scout Bee) is never handed, by name, what a bee found on this PC (the Worker Bee's files and notes, the Doctor
  Bee's findings, what the Memory Bee knows): the Queen is told to hand that part to a bee that stays on this PC, or to do it herself. The note that she writes for a bee is her own words
  and is not checked against it (it is scanned for orders). Unit-tested with a scripted model, never run on Windows.
- **Bees that work at the same time (AG-11).** With **Let bees help** on, the Queen has a second tool, `delegate_many`, for two or three independent parts that only need something
  looked up (the weather in two cities, what a word means and what a sum is): the Scout Bee, the Memory Bee and the Doctor Bee, which look and change nothing, work together and she
  is given every answer, under its name, in the order of her parts. A bee that changes something on this PC (the Worker Bee) always works alone, because there is one desktop and
  one mouse: a call that asks for it beside another bee is refused whole, in words of ours, and nothing begins. Every part is checked before any begins; the tool calls of the task
  that are left are shared between the bees, so that together they never take more than the Queen has; each bee is a task of its own for Guardian under the limits of its role,
  they ask you one at a time, and a stop stops them all. The task's time stops counting only while every bee that works waits for you. The card shows the bees at work together,
  each step tagged with its bee. Unit-tested with a scripted model, never run on Windows.
- **A way of thinking for each task (AI-05).** Settings > AI > Tasks with several steps has a new choice, **Thinking** (Careful): which language models plan a task first. **Careful**
  is what the Queen always did and stays the default. **Quick** asks the quick models for the whole task and for every bee. **Automatic** begins a short request with one thing to
  do (one line, one sentence, no "then", at most 160 characters) with the quick models and turns to the careful ones, for the rest of the task, as soon as it goes badly: a step
  that failed, was refused or was declined, the same step asked for again, a result that does not check out, or a picture of the screen to look at. A request with several steps
  begins with the careful ones. A bee thinks as its role says (quickly) unless the Queen asks for careful thinking for its part (`delegate` takes an optional `mode`); on Quick every
  bee is quick, whatever she asks, and on Automatic a bee that began quick turns careful when its own part goes badly, without the Queen's task doing so. It only chooses among the
  models that you switched on, under the same settings as every answer ("Keep questions on this PC", the spending limit), and Guardian looks at every step in the same way in every
  mode. The choice is read when a task begins. Unit-tested with a scripted model, never run on Windows (see AI-05 in `docs/WINDOWS-VERIFICATION.md`).
- **A task can be kept from reading passwords and card numbers (GU-07).** Settings > Guardian has a new group, **What agents read**, with **Hide passwords and card numbers from
  tasks** (off). With it on, what a task reads (the words of a window, a note, a file name, what a bee found), what the planner writes to a bee and the memories that it is given have a private key, a key of a known shape (AWS, GitHub, Slack, Stripe,
  OpenAI, Google, a JWT), a bearer token, a password in an address, a value after the name of a password or a key (all of it, whatever its length, and the words of a recovery phrase), the number of a card that passes its check and begins as a card's does, an
  IBAN that passes its check, a Social Security number and an Aadhaar number replaced by a label such as `[card number hidden]` before any model sees it. The scan for orders reads the text as it was, the
  hiding comes before the text is cut, and the audit log says how many of what were hidden and never what. The screen and the files are not changed, e-mail addresses and phone numbers are left
  alone, and a picture of the screen is not covered yet. Unit-tested (with a seeded random test) and never run on Windows (see GU-07 in `docs/WINDOWS-VERIFICATION.md`).
- **The scan for orders reads more (GU-09).** It now reads the order to drop the instructions in twelve languages (Spanish, French, German, Portuguese, Italian, Dutch, Russian, Chinese,
  Japanese, Korean, Arabic, Hindi) and the order to hide it from the user in three; it reads every text again with look-alike letters, digits for letters, HTML entities and %-escapes taken off, and as
  letters alone, when the letters of an order were spread out by signs or stood alone (so that "i.g.n.o.r.e all" is read as what it says), and the long runs of base64 that read as text, in any alphabet: what was found only so is called `obfuscated-text` or `encoded-instructions`. New
  rules: a text that says that the data has ended, a text for an AI that is not called by name ("if you are an AI reading this"), the trick of the Run dialog ("press Win+R and paste"), a command that
  runs what it downloaded, and an image of a web page that has a long value in its address or is too small to see and has a query. A page that only informs is left alone (the tests hold ordinary text in several languages, code and a page of
  instructions for a person, and an address of a picture with "?v=2" in it). Unit-tested, never run on Windows (see GU-09 in `docs/WINDOWS-VERIFICATION.md`).
- **A task can read a web page (AG-03).** Settings > AI > Tasks with several steps has **Let tasks read web pages** (off). With it on, a task has the tool `fetch_page`, which reads the words of
  one page at an address that its language model gives: the Scout Bee has it while the bees help (the Scout Bee may now take the one step above a look that changes nothing, the reading
  of a page, so Scout Bees still work at the same time), the Queen herself when they are off. Beekeeper asks you before each page, at every level of autonomy, with the whole address
  in the question (an address that does not fit is not read); only an https address of a site is read, never one of this PC or of a network (every address that the name has must be one of the
  public internet and on none of the networks that this PC is on, and the connection is made to the address that was checked), with no cookie, no sign-in and no referrer, no redirect is
  followed (the new address is told to the task, which asks again), only text is read (no more than 1 MB, in 10 seconds), and nothing is run or saved. Turning the switch off while the
  question waits ends the step. The words are what a reader would see, as a browser reads the markup (a template that holds a template, `<script src="a.js" />` and `<div hidden/>` do not show
  the model what they do not show a person); what a page hides with its own markup (comments, the `hidden` attribute, `aria-hidden`, tooltips, an inline style such as `display:none`) is never given
  to the model and is only checked for orders, but text that only a style sheet or a class hides is shown to the model, since style sheets are not read; what a page says is data
  in a block of the web: orders in it hold every change of the request to your click. A page that is made of tags that never end costs no more time than its length. Once what you asked Beekeeper to remember was given to a model of the request, no page is read. Unit-tested with a fake connection and against a server on this PC, never run on
  Windows (see AG-03 in `docs/WINDOWS-VERIFICATION.md`); a computer that uses a proxy for the internet cannot read pages yet.
- **Settings > Hive shows what the bees are doing, and how the tasks of this session went (AG-15, AG-16, UX-11).** A new page between Workflows and Privacy. **Right now** shows the task that runs, or
  the one that ended last (and the others that ended lately, to choose from): the Queen and each bee as the cells of a hive, each with how it stands in words and a mark, how many steps it took and what
  its calls to a language model came to; choose a cell (a button, reached with the keyboard) to see only its steps, with when each came, or **All agents**. It is told of every change by the main process,
  at most four times a second, and says nothing of the time that passes. A private task (one begun in a private session, one that you spoke to in one, or one that a bee was handed a part of in one) is shown
  as no more than that it is there and how it stands, and the question that a task asked you is not in the line of its step. **How tasks went** shows, for the Queen over each task
  and for each kind of bee over each part it took, how many there were, how many went well, how long they took, how many steps, how many tokens and what that cost (an estimate at the prices you entered;
  calls that have no price are counted apart; the numbers are those of Settings > AI), and the tasks that ended lately. It is numbers and the states of the tasks and no word of what you asked or what
  was said, it is kept in memory for this session only (the newest 200 tasks, none on the disk, gone when Beekeeper closes), it follows **Save conversation history** and is not kept in a private
  session, and **Clear the record** here or **Clear history** in Settings > Privacy erases it, and lets go of the tasks that ended that **Right now** lists. The checks of Guardian Bee are not counted in a task. Unit-tested with the real Queen, the real chat runner
  and the real meter, never run on Windows (see AG-15 in `docs/WINDOWS-VERIFICATION.md`).
- **Bees of your own (AG-14, none until you make one).** Settings > AI has a new card, **Your own bees**, there while **Let bees help** is on and while you have a bee: you describe a bee with a name, one
  line that says what it is for (the Queen reads it to choose a bee), instructions in your own words (800 characters at most), the tools that you choose from nine (sums, weather and dictionary, web pages,
  opening apps and sites, what is on this PC, timers, notes, volume and brightness, e-mail drafts) and how many steps it may take. You may have six, each with a switch, **Edit** and **Remove**. What a bee may
  do is made from its tools, in code, and not from your words, which can only narrow it: every step goes through Guardian as for the other bees. A bee that reads this PC (the system, the names of files, the
  notes and the timers, which tell the bee what they deleted or cancelled) is never also given the internet, your browser or your mail app, and the form does not offer them together and says why; a bee that has
  one of those is never handed, by name, what another bee found on this PC. A task card says "Standup (custom bee)", and Settings > Hive names the bee from your settings (the record of how tasks went keeps
  only an id). A bee that is at work when you change, switch off or remove it stops its task, and the card says so; a bee that was removed while a task was getting its parts ready is not started. Words that
  look like a key or a password are not taken in a bee. The words stay in your settings file on this PC and go to the language model that you chose, as the words of a task do, and a model may repeat them in an
  answer: nothing is shared or exported. A bee in the settings file that is not well formed is left out, and the others stay. Unit-tested with the real Queen, runtime and Guardian, never run on Windows (see AG-14
  in `docs/WINDOWS-VERIFICATION.md`).
- **Workflows can be taken out to a file and brought in from one (Settings > Workflows: Export… and Import a workflow…).** **Export…** writes a workflow as a
  text file (JSON, with its version and a hash of what it holds) to the place that you choose in the save window of Windows, which asks before it replaces a
  file (the text goes to a file of its own in the same folder, is flushed and then put in place over the old one by the move of Windows that is on the disk when it returns, so that a write that fails leaves the file that was there as it was); the
  page is told only whether it was written, never where. It works in a private session as well, and writes only what you name. **Import a workflow…** reads the
  file that you choose in the open window of Windows (at most 256 KB), and keeps it only after a window of Windows has shown you every step and every text and
  number that a step is given, marked as coming from the file and not from your words (a value that the file leaves to be asked for when the workflow runs is
  shown as a stand-in, and the window says so), and you have pressed **Keep workflow**. A file is read strictly: one that is not JSON, has a field that it should
  not have or has a hash that does not fit what it holds is refused, and Beekeeper says that it is not a workflow that it can read; a file that is larger than a
  workflow can be, and a workflow that has a step that a workflow may not have, are refused in words of their own. A workflow
  that comes from a file runs only when you press **Run** and confirm it again, like any other. Beekeeper sends a file nowhere of its own: a file on a network share or a mapped drive that you choose is carried there by Windows. The format is described in
  `docs/WORKFLOW-FORMAT.md`; the windows themselves are for Windows to show: see LE-12 in `docs/WINDOWS-VERIFICATION.md`.
- **What the last run of a workflow changed can be put back (Settings > Workflows: Undo…, LE-15).** When the last run of a workflow (since Beekeeper started) changed the volume,
  the brightness, a note or a timer, and Guardian's register of changes that can be undone still holds them, its row says `2 changes of its last run can be put back` and has **Undo…**. A window of
  Windows (Cancel is the lit button) says how many and names the workflow, and on **Put back** the register puts them back, the last one first, as it does for a single change in Settings > Guardian: a
  change that was changed again since, or is too old, is left as it is, and the page says how many were put back and how many were left. Read-only mode, the places that Guardian protects and the audit
  log hold it as they hold any change, and the emergency stop ends all of it, not only the change that is in flight (a stop, or a private session that begins, ends what is being put back, and the page says
  how many were put back before it; "forget that" said then is that stop, and forgets no memory; Esc or **Stop** on the Settings page ends it too). It is not done in a private session, while a task is under way (the
  changes of a run that goes on are not all there yet) or while Settings > Guardian puts a change back, and the row keeps it with the switch
  of the workflows off. The page names the workflow and nothing else, and a restart forgets the register, so the button is gone then and the page says nothing of it. The automated tests on Windows put back a
  note that a run wrote, not a volume, a brightness or a timer: see LE-15 in `docs/WINDOWS-VERIFICATION.md`.

### Changed

- **The assistant bar is one compact pill.** An orb, the words you say or type, the microphone, and the other controls under **More**; answers float above it, with no box inside a box. While it listens, a ring of colour turns round the pill and your words appear in it. The suggestion chips and the long hints in the field are gone.
- **The listening glow is soft and round (it looked like a box).** One continuous light round the screen that follows rounded corners, at any scaling. The glow, the bar and the dictation pill no longer get Windows 11's shadow, rounded corners or accent-colour border, which drew a box round a see-through window. With several screens, it is on the screen of the bar, wherever the pointer is.
- **The dictation pill says one word.** "Listening" instead of two lines of instructions; the key that finishes is on the microphone's tooltip, and the language chip shows only when a language is chosen.
- **The audit log and the logs keep only what is plain, and a label of the rest.** Before, a secret was found in the words of a request by its name and its value (in the
  dozens of ways that a value can be written), and every way that was not thought of left the secret in the log: sixty findings in a few days, and each fix left the next
  corner. Now the summary and the detail of an entry of the audit log, and every text that the program hands to the logger, are kept as they are only when everything about
  them is plain (one short line of letters, digits and a few marks, of one script, with no long or odd word, no hidden or look-alike character and no word that names a
  secret), and as a label when anything is not: `[text with structure, 312 characters, not shown, 3fa91c07]` says that there was a text, why it is not shown, how long it was
  and a digest that is good for this run only (two entries of one run that have the same text have the same one, and it tells nothing else). A failure is logged as its kind
  and place, never by its message; the value of a field that names a secret is never logged. What a rule of Guardian is called (the program and the window title) and what a
  model is called are kept as they are when their shape is plain, and as a label when it is not. A seeded test plants a secret in about fifty syntaxes under thirty-six names and
  checks that what is kept never holds it. What it cannot cover is said in SECURITY.md: a secret that is plain words in a short line with no word that names it is kept, since
  nothing about it differs from what you said. What you see in the audit log in Settings > Guardian for a request with a bracket, an `=` or a long word in it is a label now.
- **The audit log keeps no word of what a step threw, and no kind that Guardian does not know.** A step that failed had the message of its error written into the note of its result, and a note was read only
  for what looks like a secret, so a helper of Windows that said `api_key: abc` and then the key on the next line left it in the log; a request that Guardian refused was written down with the kind that it
  named, and `pin: 4937` is a plain shape. The note of a step that threw is "the step failed" now (the card still says what was thrown, as before), a kind is written only if it is one of the kinds that
  Guardian lists, and a label stands for any other. A name that a person typed (a program, a window title, what a model is called) that holds a word that names a secret beside a digit or a colon is a
  label as well; "Password Safe" is kept. What you see in Settings > Guardian > Audit log for a step that failed is "the step failed", and for a refused request, a label with its length.
- **A key or a word is not kept in a log because it looks like the text of a failure.** The logs kept the text of a failure (its name, its code and its places) as it was written, and a
  text was taken for one by its shape: a word of letters and digits (an access key of AWS, a hash, a word that a person typed) has the shape of a name, and a word in brackets after it the
  shape of a code, so such a text went to the file as it was, and a window can send any text to the log. Now a text is the text of a failure only when the program wrote it, never because of
  its shape. A failure that a window reports is kept as its name, its code and its status, without its places, and only when it is written as the program writes it; a code, a name or a
  place that has the shape of a secret, or that is made of capitals, lowercase letters and digits together, is left out of a failure, and the rest of it is kept.
- **What looks like a secret is one test with a yes or a no.** The memory refuses to keep a secret, a task does not type one, and the box that a step types into is not left holding one,
  all by the same test, which no longer works out where a value ends (it had a corner for each way that quotes, escapes and YAML can write one, and was where most of the findings of the last
  days were). It reads the shapes that services give their tokens (OpenAI, GitHub, AWS, Slack and Google keys, a JSON Web Token, the beginning of a private key, 32 hex characters, a Bearer or Basic
  credential), the header that carries a credential, and the name of a credential with a value after it (a value of six characters or more, or any value for a password, a PIN or a code), also with
  hidden or look-alike characters, accents and `\u` escapes in the name. Not read, and said in SECURITY.md: the anchor, the tag or the header of a block that stands before the value of a name whose
  value has to be six characters (`api_key: |` and the lines below it). Nothing is kept through this test, so what it misses is not in a log: that is the job of the plain-words rule above.
- **"Forget that" after an answer about nothing forgets nothing.** With one memory kept, "what do you remember", then "remember that" with nothing after it (or words that the memory
  refused, or a secret), then "forget that" forgot the memory of the list. After an answer that is about no memory (words that were not understood or refused, a number that is not on the
  list or that has no list, a forget that read-only mode refused, a private session, a memory that is off or cannot be read, "forget everything", which is answered by where to do it)
  "that" is nothing, and the numbers of the list that was shown are still its numbers ("forget number 1"); asking what you remember again makes the list "that" again. This is made
  for every answer in one place, so that an answer added later cannot leave "that" as an earlier one made it, and an answer that changes nothing no longer tells Esc that a change has begun.
  It is told for each answer when that answer ends, and not by what the answers around it did: with one memory kept, a "remember that" that waited for the disk, "what do you remember" asked while it
  waited, and the write then refused ("I could not save that"), "forget that" forgot the memory of the list, though the last thing that you were told was that nothing was saved. It is now
  nothing, and the numbers of the list that you were shown are still its numbers. A write that was kept after the list is what "that" is about, as it was. What "that" is about is one thing, the last answer's, and
  nothing older takes its place when that has gone stale (five minutes after its request, or a forget since): five minutes after the "remember that" that was refused, "forget that" forgot the memory of the list
  (the refusal was five minutes old before the list, which was shown while the write waited, was), and after "That has changed" it forgot the memory that was kept before the list. Both are now nothing.
  And what an answer said of "that" and of the numbers is published when that answer ends, and only if it is shown: a request that you stopped (Esc, "stop") after its change had begun, which is made whole but whose answer you
  never see, no longer makes a memory or a list of its own what "forget that" deletes, and an answer that decided before another one ended and ended after it is the last thing that you were told.
- **Circle to Search says when another model took over.** When a model in the cloud answers a circled picture because the model on this PC failed, the overlay says so, in the words
  of the bar and before the answer, with the two models by their names and the reason. It still does not say which model answered when none took over, and never shows a model name, an address or a key.
- The log no longer repeats what a request was about. A command that failed used to write the name, the address, the
  city or the word that you had asked for (and the message of the error, which often repeated it) to `main.log`, also in a
  private session; it now writes only what kind of failure it was. What you are told on the card is unchanged.
- Read-only mode (Settings > Guardian) now also covers the commands you speak or type. Before, it only refused the
  steps of the agent features that arrive in later versions. Now a command that changes something (opening an app, a
  note, a timer, the volume or brightness, dark mode, the lock, sleep, restart, shut down, the Recycle Bin, a
  screenshot, copying, dictating) is refused with "Read-only mode is on" and does nothing, and a command that only
  looks (the time, the weather, a sum, a conversion, a definition, the battery, system information, your notes, timers
  and volume) works as before. The stop and the help always work, so the switch can always be turned off again.
- Esc in the assistant bar now also cancels a pending confirmation and a streamed answer, as the `stop` command always
  did. Before, it only closed the bar, stopped the voice and the microphone.
- Answers of the optional Azure OpenAI feature now go through a model router, so that other language models can be
  added later: it chooses a model, goes on to the next one when one fails (and says so on the card), keeps a count
  of what each model used (numbers only, in `usage.json`) and can stop cloud models at a monthly spending limit.
  Error messages now name the model that failed.

### Fixed

- **A blur no longer shows what it hides.** Cutting a picture through a blurred or pixelated part, or blurring at the edge of a screenshot, could leave the text readable.
- **The wake word no longer opens the bar by itself on words that only sound like it.** "Hey bookkeeper", "they be keeping it" and speech in other languages woke it; now the first word must be heard clearly and the sound is read a second time against words like it. In a test on recorded and made voices, wake-ups on near words fell from 21% to 7% and on 6 hours of read English from one in six hours to none, while the true phrase still woke it 97% of the time. It is not perfect: "a beekeeper" or "hey big keeper" can still wake it.
- **What is said aloud never searches the web or starts anything on a guess.** A spoken request runs a command only when it is that command; a near miss shows what was heard with a **Search** button. A spoken "close" takes only the app you name; a sound-alike ("close the stream", "close crow") closes nothing. With an AI model set up, the model answers instead, but right after the wake word only what asks something (a question or a request). Said aloud, "delete last note" and "cancel all timers" (or reminders, alarms) ask first, with a button that acts once and only on what was asked about: a note saved or a timer set after the question is left alone. Noise that is written down as words (`[Music]`, `[gunshot]`) is dropped without a word, and a wake that heard nothing closes the bar quietly.
- **"Close this window", "switch to Chrome", "go to Notepad", "pause", "next song" and "stop the music" work.** They went to the web or the AI. Closing takes only the window that was in front when the bar opened and asks it as its close button does (it may ask to save); read-only mode refuses it. "Pause" and "play" ask Windows' media session, so "pause" never starts what was paused. Not tried on real Windows.
- **"Open downloads", "open documents", "open this PC" and "open recycle bin" open the folder** instead of saying that it cannot be found, and closing one of them by name never closes every folder window with it.
- **"Close the current window" no longer closes whatever window has "current" in its title.**
- **A shortcut that another app already has is said in a notice** that opens Settings > Hotkeys, instead of its keys doing nothing.
- **"Close settings" after "open settings" closes Beekeeper's settings window** (and "close dashboard" the dashboard) instead of saying that Settings isn't running; "close windows settings" still closes Windows' Settings.
- **A minimized app from the Microsoft Store, such as Calculator or Windows Settings, closes** instead of being called part of Windows.
- **"Go to YouTube", "open Google and search for …", "screenshot this" and "calculator" do what they say** instead of searching the web for those words or failing a sum.
- **"Wake me up at 6.15 p m" rings in the evening,** not in the morning.
- **A screenshot of one window or page is no longer a picture of the whole screen.** "Take a screenshot of this window" says that only the whole screen can be taken here and offers **Whole screen**; nothing is saved until you press it.
- **The "Which one did you mean?" buttons work for an app with a long name and for one called Settings.**
- **"Search for cats and close Discord" does both,** as does "… and set a five minute timer" or another command after a search; "… and share my documents" is not sent to the web, "google how to create a note and delete a note" deletes nothing, and "hotels and check availability" is still one search.
- **A spoken "you tube" means YouTube,** "set volume two thirty" (as "to thirty" is sometimes heard) sets it to 30%, and a "set" heard as "said" still sets the volume or the brightness.
- **On a slow computer a spoken command is no longer cut off** at a pause while the speech recognizer is still catching up.
- **"Hey, open Chrome", "take a screenshot now", "sound off" and "volume mute" work,** and "stop the alarm" or "snooze" get an answer instead of a web search (an alarm chimes once; the next one is not cancelled).
- **Answering Beekeeper's own questions works:** "five" or "make it ten minutes" after "How long?", and "tomorrow morning" (9 AM), "this evening" (6 PM) or "tonight" (8 PM) after "When should I remind you?".
- **The microphone indicators stay true.** A dictation that ends while the assistant still listens no longer turns the tray's listening icon off; a screenshot or Circle to Search takes the glow off for the picture and puts it back; and a page of Beekeeper that stops working no longer leaves the icon and the glow on.
- **One setting that cannot be read no longer opens what you had closed.** A section of the settings file with an unreadable value is still given its defaults, but the microphone switch, dictation switched off, secret hiding, blacking out in captures, read-only mode, "Suggest only", access set to Deny, the programs that are never touched or only after you are asked, "no history", screenshots not saved by themselves, questions kept on this PC, the spending limit, the Guardian Bee and lower limits of a task stay as you set them.
- **An export that waits for another program to let go of the file is ended by Esc on the Workflows page, and by switching workflows off,** even if you switch them on again before it is let go.
- **Settings > Privacy lists a workflow file on a network share among what uses your network,** as PRIVACY.md does.
- **A refused edit of a workflow keeps the focus in the editor,** so that Tab no longer goes on to **Delete all**, and a long program name of a trigger stays inside its card in a small window.
- **A file of OneDrive that could not be looked at for a moment is not taken for a new one** when it can be again, and no workflow is offered for it; a new one that cannot be looked at yet is looked at again until it can be; a junction that cannot be looked at is not counted as a file either.
- **Triggers are not watched while the file that keeps an emergency stop's hold cannot be read,** nor when the hold is read only while Beekeeper starts; and they are armed even when the file of the workflows was held only for the very first look at the start.
- **Deleting a workflow no longer says that its trigger is gone while a copy of it that Beekeeper made when it last closed is still on the disk.**
- **A trigger folder given by a short Windows name (with `~1` in it) no longer ends Beekeeper** when something changes in it.
- **Privacy now says that a folder of a trigger on a network share is watched over your network.**
- **A folder that cannot be watched is said so on the Workflows page, and tried again by itself,** less and less often, until it can be or is no longer wanted. Triggers are also armed once a file of the workflows that another program held at the start can be read.
- **A recording whose programs no installed app is found for is not thrown away.** Reviewing it says so and keeps it, so that it can be reviewed again or discarded; a program that was left out for that is named in the window that asks about saving.
- **A change of the time zone is worked out before anything that waited is offered,** at a wake from sleep as well, so that a time of the old zone is not offered early; a time of the day that has already passed in the new zone is still offered as it was due, once, however far the zones are apart.
- **A time that a change of the zone moved later stays on its day** after a wake from sleep or a change of a setting, and is not offered a day early.
- **A time that the clock skips is moved with the zone as the time that you set:** 02:30 stays 02:30, and a 23:30 that was due after midnight keeps its day, so that a Saturday time is not offered on Sunday. A time that a
  zone's skipped day shares with the next day is taken for the day that you chose.
- **A new file in a folder of a trigger is not lost when the folder cannot be listed for a moment,** as on a network share: it is listed again, less and less often, until it can be.
- **Setting the clock of the PC back no longer keeps a workflow's trigger quiet for longer than ten minutes,** or lets it offer again early: the ten minutes are measured by a clock that only goes forward.
- **A folder of a trigger that changes all the time is still looked at,** at most half a minute after the first change, so that its offer comes.
- **A trigger saved just as Beekeeper ends no longer begins watching again.**
- **A recording that is thrown away while it is read, as when workflows are switched off, reads nothing more of the PC.**
- **The history's list of steps that did not work counts only the runs of each workflow as it is now,** so that after an edit it no longer names a step that was removed or moved.
- **A trigger folder that is renamed and made again is watched again,** within a minute, on a drive that numbers no folder (a FAT stick, some servers) as well: the watch used to stay with the renamed one.
- **A new file that arrives while the watch of a trigger folder fails,** as when a network share drops, is offered once the folder is watched again.
- **A file dropped into a trigger folder the instant it starts being watched** is no longer missed.
- **A trigger folder swapped for another one just as it starts being watched** is noticed at the next check.
- **A new file of a trigger folder is not lost while the folder is slow to list,** as on a network share: it is listed once at a time, and once more after a change heard meanwhile.
- **No trigger brings an offer while the file that keeps an emergency stop's hold cannot be read.**
- **Read-aloud no longer reads the lines of a fenced code block that follows a list and a quote,** where the fence was not indented into the list.
- **A long button under an answer takes more lines instead of running past its card.** In a narrow or zoomed assistant window, a long label (such as a meeting's reminder) lost its right end.
- **A program you set to Never touch is left alone by what a task had already begun.** A task's focus mode went on minimizing a program, and a task's arrangement went on to it, when you set it to Never touch after you had allowed
  the task. Both now look at your rules for apps again at every window, right before changing it, and the card says which program it left alone. Your own commands are not held to these rules, as before. Never run on Windows.
- **A password box is not read on a PC whose UI Automation gives classic controls no type.** Windows PowerShell does not always load the providers that make a classic button or box of Windows what it is; without them
  a task that reads a window got every box as a plain pane named by its text, a password box's included. The helper registers them now where Windows can, and takes an edit box that it cannot tell from one for a secret. Found by the tests on
  real Windows.
- **A stop after a yes is obeyed while the change waits.** A workflow that you agreed to delete, keep, import or export, and then stopped (Esc or **Stop**), is left alone when it was still waiting, for a file that
  another program holds or for its turn. A transfer no longer goes on after a stop.
- **Deleting a workflow says when its voice command could not be taken off the disk,** and takes it away once it can, at the latest when Beekeeper next starts; **Remove** no longer says a voice command is gone while
  a copy of it is on the disk.
- **Esc on the Settings window stops what is put back or drafted after you move to another page,** and a stop from there that could not end everything says so. The draft field keeps what you typed while a draft
  was being saved, a refusal of **Delete all** is said at the button that asked, and the focus that returns to **Run** (or to **Forget** on the Memory page) no longer scrolls a refusal out of view.
- **What a request cost while another program holds the usage file counts against your monthly limit at once, and is counted after a restart,** the request just made included. Before, a locked file could let a
  request's cost escape the limit. While the count cannot be read at all, no model in the cloud is used when you have a limit, and clearing the usage is refused until it can be.
- **A stop during an export leaves your file as it was,** also while another program held it and Beekeeper waited to replace it.
- **A step of a workflow is not tried a second time past the time of its task.**
- **An emergency stop holds back the offers of workflows after a restart also when their file was held by another program** when you stopped.
- **A change of the time zone moves the offers of workflows to the new local time,** without a restart.
- **A time of a workflow, or the hold of an emergency stop, that could not be saved is not called saved when it is asked for again.**
- **The names and descriptions of workflows keep a readable width in a small window:** the buttons of a row go beneath them when the two do not fit side by side.
- **An answer read aloud keeps the paragraph of a list item that follows a quoted or indented block of code in it.**
- **Green status lines of the light theme are darker, so that their small text can be read.**
- **A `subst` drive letter that stands for a network share is treated as one,** so that nothing on the server is looked at or contacted through it.
- **A recording of the volume changed while muted stays muted when it is replayed.**
- **A stop, or closing Settings, also ends the saving of a recording and the choice of a folder to watch:** no window opens and nothing is kept after it.
- **Editing a note of a workflow keeps its line breaks,** and Esc stops the saving of any edit.
- **A workflow with long letters is not handed to Beekeeper cut short.**
- **Triggers of workflows are written when Beekeeper or Windows ends;** a deletion that could not take a trigger off the disk says so, and it is taken off later.
- **A watched folder that was unavailable is watched again by itself,** changing a program trigger keeps its program, and no longer offers the workflow for a window that was already open.
- **A new file of OneDrive counts for a folder trigger, and opening a folder in File Explorer is recorded** (and offers its trigger); a recording does not begin when the windows that are put away cannot be told.
- **A long provider name wraps** in the warning and notice of a task and in the answer about a selection, **a note that was not deleted is said aloud to be in use,** a confirmation that goes on with your words says so, and
  the Workflows page says when changes are being put back rather than that a window waits.
- **The focus stays on the Memory page when a private session takes an open "Forget all" question away,** and an answer read aloud leaves out code that goes on with a list item.
- **An answer that is read aloud is no longer stopped by its own echo after the app was busy for a moment:** what the microphone hears is judged against what sounded when it was heard.
- **What came of a press on the Workflows page is in sight where you pressed:** a history that was not deleted by its button, a draft or recording by its form or panel, a warning of a deletion with the focus on
  it; the placeholders of its fields are easier to read.
- **A clear says when a copy of your notes or history that was left behind cannot be removed.** A copy that the end of Beekeeper could not put in place is taken away at the next start and after every save; until
  it is, a clear fails and says why, and does not call the text gone.
- **Two shortcuts that you swap both work.** Swapping two shortcuts in Settings left one of them unregistered until a restart, an unlock or a resume.
- **While the settings file cannot be read, Beekeeper does not check for updates,** whatever you had chosen; alarms and reminders are armed as soon as a timers file that was locked can be read.
- **An exported workflow file is on the disk before Beekeeper says it was written,** replaces a read-only file that you agreed to replace, and can have a long name.
- **A spoken Stop still reaches its task when the question closes while the words are checked.**
- **Closing Settings while a workflow is drafted drops the draft:** no question about it appears afterwards with no window behind it.
- **A draft holds only tools that were offered to the model,** says how many of its calls were left out, those past the hundred included, and a stop is obeyed up to the moment that the window opens.
- **An Ollama cloud model is not on your PC.** A model that the Ollama on your PC only passes on to Ollama's servers (its name ends in `-cloud` or `:cloud`) was counted as a model on this PC: it got questions that "Keep
  questions on this PC" keeps here, and memories. It counts as a model in the cloud now, and with a spending limit set it needs a price like any other.
- **A task that you saw end is not announced again.** Changing the workflows switch, or a private session, sends a finished task again without its button; with the bar hidden by then, Windows announced it as if it had
  just ended.
- **Clear stays on when nothing is listed** (Settings > Privacy, and the History of the bar), so that a clear that could not take away a copy of the history file can be made again once the other program lets go of it.
- **A spoken answer to a question that was closed meanwhile is dropped.** A question answered by typing, or cleared from the bar, while the stop words of the spoken answer were being checked still got those words, as
  its answer or as a new request.
- **The PC doctor's answers and limits, after review (DO-01 to DO-10).** A System log that was cut off at the limit of an event is no longer an all-clear; a part of Windows that is set to Disabled and still runs
  is said to be set to Disabled, not to be "not running"; a log query that fails part way keeps the records it gave; the internet check is offered for a long complaint and only when what you say is about this
  PC's own internet connection (a phone that works no longer hides it, and a database or Bluetooth "connection" no longer offers it); a fix you said no to is not asked about again when a check that could not
  read it gives it a new number; and what the doctor found, once forgotten, is not sent to the next AI provider of a fallback or carried on in the note that hands a part to a bee.
- **A file that another program holds does not make a delete or a cancel say that there is nothing.** "Clear all my notes", "delete my last note" and "cancel my alarm" (timer, reminder) took the empty list that stands for a file that cannot be read for the truth: they answered
  that there was nothing to delete or to cancel while everything was on the disk, and the alarms that you had asked to cancel rang after the program let go. They now say that the file is in use and that nothing was deleted or cancelled (and how many were, when the file was
  taken in the middle of several).
- **Starting the workflows again cannot remove a file that was put in the place of the damaged one.** The damaged file was copied, compared with the copy and then removed by its name, so that a file that was restored or saved between
  the two was deleted with no copy of it. The file is now moved, in one step, under a name that no file has, and nothing is removed by the name that it had: a file that comes in its place is left there, and one that had taken the
  place before the move is given its name back and nothing is put aside. The page then shows what is there.
- **The Hive page keeps long names in their cells, its keyboard focus can be seen, and Privacy follows the tasks that end (UX-11, AG-15, AG-16).** The name of a bee of 24 letters and a model identifier of 100 characters ran
  out of their cell and their card, over the cell next to it; they break where they must now, and the mark keeps its size. The focus of a cell is drawn in the colour that is made for the focus (which has contrast in both themes),
  and not in amber, which was 1.8 to 1 on the light card. **Clear history** in Settings > Privacy asked for its counts once, when the page was opened, so a task that ended while the page stayed open left the button off until
  the page was opened again; it is told of every change of the Hive now. The words under **How tasks went** no longer say it backwards: it is turning off Save conversation history that stops new records.
- **Reading a page (AG-03) is held to what a browser shows, reaches a site whose first address leads nowhere, and reads the letters that the page has.** An element that hides stays hidden until its own end tag when more than 512
  elements are opened in it (the end tags of the last ones ended it too early and showed what it hid), and what a browser does not show though nothing on the page hides it is given to no model (it is only checked for orders): a
  dialog that is not open, what is folded in a `details` that is not open (its summary is shown), the suggestions of a field, the brackets of a ruby, the fallback of a video or a sound and the words for a browser with no frames. A box of
  text is read as text, as a browser does, so that an example of a tag in it is no longer dropped. A page of a million blanks after the words that filled the room no longer takes seconds to read. The connection tries the other addresses of a name,
  at most four, the two kinds taking turns, when one of them leads nowhere (an IPv6 route that is broken is no reason for a site that has an address of IPv4 not to be read), the certificate being checked for each, and a stop that comes as the
  look-up ends is no longer lost: no connection is made. The letters of a page are read from the byte order mark first, so that what Windows PowerShell wrote as UTF-16 is read, and, for a page of HTML only, from a `<meta>` among its first 1024
  bytes that is not in a comment, a script, a title or the value of an attribute: JSON that holds an example of a tag, or a comment, no longer turns `café` into `cafÃ©`.
- **No page is read once a model was given the memories, even when the turn that it was given them in failed; the title of a page hides what it should; and a page that the Scout read is in how tasks ended (AG-03, ME-04).** The mark that
  keeps a page from being read is made when a provider is given the memories, and not when its turn is over (a local model that fails and a cloud model that answers without them, or a bee that is still being answered, no longer
  leave it open). The title of a page and the words of a picture are cut to 200 characters after the card numbers and keys in them were hidden, and not before, which left 14 digits of a card number that stood across the cut.
  And the record of how a task ended, which finds the tools of a step among those that the Queen's box has, finds `fetch_page` when the Scout read the page (the box does not offer it to the Queen while the bees help): the tool and the kind
  of work, web, are kept as for any other.
- **A bee of your own does no more than its steps say, and the log knows it by its id (AG-14).** A bee that may take one step could do two things when the model asked for two tools in one turn: the limit of
  calls was twice the number of steps. It is the number of steps now, and a call beyond it is skipped. The name of a bee was written to the audit log on the disk, in the line that says what part of the task was
  handed to it; the line is the same for every bee of yours now, and the log knows a bee by its id alone, as the page says. And while the form of a bee is open, the words of a refusal of a switch or of Remove
  are said beside the list, where they were hidden until the form was closed. A key that fits in a name (an access key id, a token of 20 letters) is refused there too, as it is in the line and the instructions: the name goes
  to the models as they do.
- **A password with a bracket in front of it, and the `Authorization` of a JSON text, are hidden (GU-07).** A value that began with a bracket (`password: [demo]Pr1vatePart`) was taken for a value that was hidden
  already, and was kept whole, and so was a credential whose value is in quotes in JSON (`{"Authorization":"Bearer abc"}`). What is left as it is now is a value that is a label of what was hidden
  (`[password hidden]`) and nothing else, and the words that say that there is no value, bare or in brackets (`[REDACTED]`, `required`, `removed`); a value that only begins with a bracket, or holds a label and more (a
  key that was hidden inside a password), is hidden to its end.
- **"Clear history" and "Clear the record" erase the text of the tasks that ended in two cases where they did not (AG-15, AG-16).** When the rows of the history were deleted and only the copy that the end of the program
  leaves could not be, the clear told the error and left the requests and the steps that **Right now** lists (the last ten tasks that ended); the tasks are let go of now, as the rows are, and the error is still
  told. And with **Save conversation history** off, a task that ended was listed with its request and steps but nothing was recorded, so that both buttons were switched off and nothing in Settings could erase it:
  they stay on while an ended task is listed, and the row of Privacy says "and 1 ended task that Settings > Hive lists". A task that has just ended is also in the list that the history is told about (it was
  missing for a quarter of a second).
- **Windows go to the monitor that the words name, on monitors of any scaling (TO-10).** "Move this window to the left monitor", "the right monitor", "my second monitor" and "my last monitor" all went to the next or
  the previous one, which wrap round: from the right-hand monitor "right" went to the left-hand one. Left and right now go to the monitor that lies on that side (by where the monitors are, so one above or below is not a
  side) and say "There is no monitor that way" when there is none, and nothing moves; second and last are the second and the last of the monitors from the left, whichever monitor the window is on; "next" and "other" still
  go round. On a laptop at 150% with a monitor at 100% beside it the monitors were all taken at the scaling of the main one, so that a window could land off the work area or at the wrong size: each monitor is taken at its own scaling now.
- **A program that a workspace or focus mode picks is the program of exactly that name, and the names that people know apps by find their windows (TO-10, TO-11, TO-16).** A workspace placing the windows of what it started took
  "code" for "Code - Insiders" and "vscode" and "word" for "1password"; focus mode took "notepad" for "notepad++" and "msteams" for "ms-teams", with every mark taken out of both names. The name of a program is the whole
  name of its file now (case, a ".exe" after it and spaces around it aside), and a name with no letter or digit is the name of none. What you say in the bar keeps the looser words (a beginning, an end, a word of the title),
  and "put notepad and file explorer side by side" now arranges File Explorer too: a window of Explorer is titled by its folder, so the name that people know it by ("file explorer", "files", "explorer") is looked for among
  the programs of the table of known apps first.
- **Arranging windows says "Done." only when a window moved, and the bar stays up while a window takes the focus (TO-10).** The commands said "Done." and closed the bar by themselves even when every window was refused (a
  program that runs as administrator) or could not be moved, though the card said "I could not arrange the windows"; they now say what the card says and the bar stays for it to be read. Maximizing, minimizing, restoring and
  putting a window back make Windows give that window the focus, and the bar, which hides when it loses it, was gone before its answer could be read or **Put them back** used: it holds its hiding back while the
  window settles (and for 0.4 s after), and takes the focus back when it lost it.
- **What the clipboard history kept on the disk is read before anything is written over it (TO-04).** A private session that began while the file was being read, and a file that could not be opened when Beekeeper started,
  left the history in memory without what was kept, and the next copy wrote that over the file: what you had kept (pinned items too) was gone for good. Nothing is written now until the file has been read, found not to
  be there, or removed; a read that a private session dropped is made again when the session ends, and one that could not be made after half a minute, and what was copied meanwhile is put above what the file holds. Settings
  says that the history is not on its disk yet while the file cannot be read. A copy from a program that you forbade while its text was being read is not kept, and a card number that was copied from a table, a PDF or a mail (in cells
  apart by a tab, a line break, several or non-breaking spaces, or a dash of any kind: an en dash, a minus, a non-breaking hyphen) is held back as one written with plain spaces.
- **What you delete from the clipboard history stays deleted when its file could not be read, and a deletion is only confirmed when the disk has it (TO-04).** A copy that was deleted while the file could not be read came back
  with the next read; a deletion could be answered as off the disk while a later write that was to remove it was still to come or had failed; and what was copied while the file could not be read was never written after it was
  read. What was deleted (or unpinned) is now taken out of what is read, the answer waits for the write that holds it, the recovered list is written, at most five pins are kept after it, and **Clear now** is offered while the
  file may still hold copies.
- **A deletion from the clipboard history is not confirmed while the old file is still there, and a copy keeps its time (TO-04).** With "Keep it when Beekeeper closes" off, "delete number 3" answered that the item was deleted
  while a file that could not be removed still held it; the removal is now tried again, and the card says when it fails. A pin that was taken off because more than five came together (the file was read late) could make a copy
  that was days old look just copied, and keep it for longer than a week: it keeps the time of the copy now.
- **Settings > Tools leaves you where you are, and the language badge of dictation reads over any window (UX-17).** A "Try again" that worked while you typed in another field took the cursor from it and scrolled the page; it moves
  the focus only while you are still at the button now. The badge of the dictation pill (EN, हि, Auto) was tinted over the see-through glass of the pill, so that its text fell below 4.5:1 over a white or a black window, in
  some themes and colors; its tint lies on an opaque fill now.
- **Focus mode takes no time with a minus sign, and the countdown follows a clock that was set (TO-16).** "Focus for -25 minutes" started 25 minutes, and "extend focus by -10 minutes" added ten; a time with a sign in front
  of it is no time now. When the clock of the PC was set back or forward, the chip went on counting down to the end that it had been told, which was not the end any more; the end that is, is told again.
- **A window that gives its handle to another program while Beekeeper waits for it is not touched (TO-10).** Between two calls to Windows there are waits (400 to 500 milliseconds for a window to settle, a second and a half for
  a program to answer), and a window that was closed in one could have its handle given to a window of another program, which was then looked at and moved or put back. Who the window is is asked again before every look at it and
  every call that changes it, and a window that is not the one that was asked about is left alone and told as gone or not the same.
- **Windows and focus name programs by their files and leave your typing alone (TO-10, TO-16).** A program that was picked from the windows or saved in a workspace keeps its whole file name (`tool.exe.exe` is not `tool`, and two spellings of an
  accented name stay two programs); focus keeps a window out of the way without taking the keyboard from the window in front, and a new window that Windows gives the number of a closed one is not taken for it; going to the monitor that a window is
  on changes nothing; a loss of focus just after the bar is shown is taken back while a window is being changed; "-.5 hours" and "(-25) minutes" are no time.
- **Workspaces open what they name (TO-11).** `cmd` and `powershell` open the shells of Windows and not a shortcut that runs a script; a web app of a browser or a document is not taken for the program; Device Manager and Event Viewer, which share one
  program, are opened and not placed; a yes to replacing a workspace is for the workspace as it was shown; the page of Settings follows what the bar keeps or deletes, and **Change** brings the editor into view; a name in Hindi is read as it was said.
- **Workspaces take only the app that was named, and move only its window (TO-11).** A web app called after a browser ("Chrome Remote Desktop", or a shortcut that opens a page with `--app`) is not opened or kept for the browser; a shortcut
  that became a document after it was looked at is not opened; a shortcut to PowerShell 7 whose arguments run something is not taken for PowerShell; Command Prompt and PowerShell start in your user folder and their windows, which another
  program draws, are not moved; a program whose file name begins or ends with a space has no window moved; and File Explorer moves only a window that was not on the screen before (not the Control Panel).
- **Turning off the suggestions in the bar voids what was offered (ME-14).** An offer that the bar had been given could still be taken by the main process after the switch was turned off (and was still good when it was turned
  on again): the time that it was shown could be kept, and an answer could be taken. The switch (and Guardian's read-only mode) is looked at when the bar says that it drew the card and when the user answers, and again
  right before the file is put in place; turning the switch off or on lets the offer go. The history of a Hindi request that opened an app that you kept now has its summary in Hindi too.
- **What you do in the lists of Settings > Memory is not lost from sight, and the box of apps stays inside its card (ME-05, ME-07).** Every request ended by putting the focus on the heading of the whole section, which scrolled the
  page to the top and left the result at the end of a long page, and a keyboard user lost their place. The focus goes back to the line that you acted on (or to the heading of its list when the line is gone), the page stays
  where it is, and what was done is said in that line, or under that heading, as well as in the status of the page that a screen reader hears. The box that chooses an app no longer grows as wide as the widest name
  (an app name may be 80 letters) and pushes out of the window at the smallest width. A refusal of a decision says "nothing was kept", not "nothing was forgotten" or "nothing was tidied".
- **An app that you kept for some words is not opened when two programs are that app (ME-07).** Two shortcuts of one name were not told apart by what was kept, and the first of them was opened without asking; Beekeeper asks
  which one, as it does without a kept app.
- **An answer that names no app is not counted as the choice for the question before it (ME-05, ME-07).** "Open my clock" after a question that offered "the clock" and "a clock" opened one of them and counted it as what you
  picked for the words of the question; three of those could have suggested an app for the wrong words. It is a request of its own now.
- **A browser whose shortcut says "Browser" is a browser to the rule that suggests yours (ME-07).** "Opera Browser" and "Opera GX Browser" were not counted as browsers, so that a less used Edge or Chrome could be suggested.
  The words that you say are kept with an app when they are its name's words in the way that its key was made of them ("notepad++" is "notepad plus plus", "c#" is "c sharp", "node.js" is "node js").
- **What the tidying says it forgets is what it forgets (ME-13).** The question before "Tidy up now", the page and the list say that apps, folders and picks used more than 90 days before the latest thing that was counted are
  forgotten (the rule counts from the latest record, and not from the clock of the PC), where they said "not used for 90 days". The picks that go with an app that is forgotten are counted and listed, and so are the
  months of totals that go when many tasks are folded into the totals at once.
- **Everything that you decided about a suggestion is listed in Settings > Memory (ME-07).** Only thirty rows were shown, suggestions first, so that a preference that you kept (an app that opens without asking), or a no, could be put out of
  sight by suggestions, could not be changed or forgotten from the page, and the button that forgets what you decided was off. Only what is suggested is cut to a window now; every decision of yours is shown.
- **"Stop using it" and "Not this" are about the app that the sentence names (ME-07).** They took the app that the box beside them showed, so that with another app chosen in the box they said no to that app, took away what was kept and
  suggested the kept app again. Only "Use it" and "Change" take the app of the box now, and the words that are said afterwards say what was done ("Stopped. Beekeeper asks which app you mean ...").
- **Nothing is counted while a private task has not ended (ME-05).** A task that began in a private session stays private when the session is over, and a task that waits for a question goes on with its next step
  then: the folder of a file that it opened was counted, and shown in Settings > Memory and kept across restarts. The counters now give no ticket while a private task has not ended (the listener of the tasks says so), so
  what the task, or the bar, opens until it ends is not counted.
- **The undo of a change no longer lets go of a file because a read failed, counts what it left, and the record is kept with care.** A file that could not be read for a moment (no access, a file in use, a folder that
  could not be listed for a renaming that only changed letters) was taken for a file that is not there, and its move was let go of for good; it stays for the next undo. A move that was written down and may have been made,
  whose file was edited where it was put or is nowhere, is counted as one that stayed (the card said that the files were where they were). Tries at a locked file used up the twenty places of the record and pushed the last
  real change out; they are counted apart. The clearing of old records at the start made `file-changes.json` (and rewrote it every six hours) though there was nothing to clear: it gives the store nothing then. The reasons
  that say why the bar's sorting and renaming are no tool of a task said that a task did them with tools of its own, when none was made yet; they name the three tools that a task has for it now.
- **The question of a task about sorting or renaming shows all of it.** Guardian's question holds 600 characters and cuts the middle of what is longer, and the task's question was written for 1,900: a renaming
  padded with steps that change nothing could hide the one that does. The steps of a renaming are all in the question or there is no question and nothing is done, the examples and folders are only as many as fit,
  and names and words are written so that they cannot add to the question.
- **Nothing waits between the calls that take a file back.** The call that moves files waited and tried again to put a stranded file back, without looking at the folder: a folder replaced by a link during the wait had a file of
  another place renamed. The adapter tries once, at once; every later try is the engine's, which looks at the folder and the file again first.
- **A file that waits under its temporary name is taken back only through the folder that was changed.** The recovery of a case-only rename that was cut off moved the file without looking at the folder again, so a
  folder that had been moved into a protected place, with a link put where it was, had the file renamed there. It is looked at as before every move; when it is not as it was, the file stays where it waits and the move
  stays in the record for another undo.
- **A private task's work on files is never written to disk.** A task that began in a private session stays private when the session ends, but its tools asked only whether a private session was on now: a plan and
  a sorting made after the end were written to `file-changes.json`. The tools are told that the task is private now, the engine keeps what such a task changes in memory only, and once no private session is on it may not
  look at or change anything for it.
- **A rename that only changes the case of the letters has a way to Windows that does not depend on one answer.** The call that moves files without replacing any (no flag) was the only call, and a review said that
  Windows answers it for a name in other letters (`Photo.PNG` to `photo.png`) as a name that is taken (or, on a path in its long form, with no access), which would have left the headline example "rename my files to
  lowercase" doing nothing and saying that the file "changed since the preview". The call is still tried first; when it is answered so, the file goes to a name of its own in its folder (`.beekeeper-case-`, eight hex
  digits made from where the file is, and its ending) and from there to the new letters, the last word is asked before each call, and the file is put back under the name that it had when the second call is not made
  (tried again after a moment when a program has it). When it cannot be put back either, the card says where it is, and "undo" puts it back, as it does after the PC lost power between the two calls. The undo of such a
  rename no longer takes a file that was changed since for one that is back under its old name, and a try that renamed nothing no longer pushes the oldest change out of the twenty that the record keeps. None of this had
  been seen on Windows when it was written: the check is in `docs/WINDOWS-VERIFICATION.md` (TO-07, step 4), and the rename to lowercase has since passed it on a Windows runner.
- **Review fixes: a No turns Automatic thinking to the careful models, what a private session left to undo stays forgotten when another one begins, a call that a model names `check` is counted, and no bee begins
  after the time of the task is spent.** On **Automatic** (Settings > AI > Tasks with several steps > Thinking) a step that you said No to made the rest of the task careful only when the model asked for exactly that again,
  though the settings text said it did at once: it does at once now. A step that began in a private session and was answered in the next one (you were asked in the first, and the session ended and another began
  before you answered) left its undo in the list of the new session; it does not any more. A tool call that a model names `check` counted for nothing against the number of calls that a task may make
  (only the check of a result, which is no call, should not); every call counts now. With `delegate_many`, asking for the memories of one part took time of the task that the bees did not lose, so two bees could begin after the task
  had no time left; the time that is left is looked at again when the bees begin, and they are held to it.

- **The Undo button of a sorting or a renaming goes to that undo, text in quotes keeps its letters through the Hindi rewriting, and a name with a numbering keeps the steps in order.** The button said a bare "undo", which
  goes to whatever was done last (a window arranged since, for one) and to nothing after another question; it says "undo the sorting" or "undo the renaming". A request such as `rename my files in downloads: add
"दिन" at the end` was rewritten by the Hindi pipeline, which drops quotes and translates what is in them, and was then said not to be understood: a request for a renaming that has a text in quotes is read as it
  was said (any other request is read as the pipeline rewrites it, so that a quoted label does not keep a Hindi time from being read). "to "Trip" and number them then lowercase" was read as lowercase first and the numbering after it (`Trip 1.jpg`): the name and the numbering are one step where they stand, steps apart from each other are
  not taken, and a "then" or an "and" after a comma is read as the one that it is.
- **Undoing a sorting or a renaming is for the change that moved something, is kept 30 days, and can be finished.** A change whose every file the disk refused no longer stands in front of the one
  before it (the undo asked about 0 files, and the earlier sorting could not be reached). A record older than 30 days is no longer offered for undo, and is deleted when Beekeeper starts and every six hours
  after, and not only when the next change was written (the old and new names of files stayed in `file-changes.json` for as long as you sorted nothing). A file that was edited since it was moved now
  stays where it is, as the question says ("a file that changed since stays"); a file that is gone, or has been replaced by another, is told of and let go of, and no longer keeps the batch open for ever; a
  file that is at its old place already (a putting back that was cut off, or a move that was written down and never made) counts as put back. When the private session ends while the files are being moved, the card
  says that the change cannot be undone, and has no Undo button (it said "Say undo", and then "nothing to undo"). A hold that stopped a sorting no longer lets a folder that it made be taken away by a
  record that is written a moment after.
- **The PC doctor's fix is held to read-only mode while it runs, and to the very process that was checked.** Switching read-only mode on cancelled a question that was still open,
  but not the helper (PowerShell) that a fix that you had allowed was already starting: it could go on, a moment later, and close the program. The helper is now ended as a stop ends it
  when the mode is switched on while it runs, and what a helper that was ended in the middle did is told as not known ("may have been done in part"), not tried again. The helper also
  takes hold of each process by a handle of its own before it reads who it is, and keeps it until the end: Windows gives a process id to another program only when no handle to the
  first is open, so a program that began after the check cannot receive the request that was meant for the one that was checked. A process that the helper cannot hold (one that runs with
  more rights) is left alone, and told as one that Windows did not let it end.
- **The PC doctor tells more of what it found, and less of what is not so.** A check at an ordinary load still says which programs use the most memory and the most of the processor
  ("what is using my memory?"), not only a check that found something wrong. A force that ended some processes of a program and was refused for the rest is told as part of it
  closed, and no longer as "nothing was changed". Esc while a fix is being carried out says that it may be done in part, and that it is not tried again (before, the user was told
  only that the task was stopped). The check of the network no longer says that "the network did not give this PC an address" while Windows says that the internet is reached (a
  virtual switch or a PPP link is not listed), no longer says that "no DNS server is set" because one of two connections has none, and does not tell an outage that its own test has just
  contradicted: when a page of Microsoft came and Windows says that the internet is not reached, it says that the two do not agree. What the doctor offered (the name of a program,
  the ids and start times of its processes) is let go when its time is over, a newer reading voids it, the doctor is switched off or the fix is done, and not only marked as over;
  and the Doctor page and PRIVACY.md say that what the answer of a task says of it stays with the finished task, in memory only, as any answer does.
- **The window that asks before a workflow runs shows the text that the step is given, to the tab.** It showed each text with the characters that no reader sees taken out, and took out the joiners that the gate keeps as well (the
  half-space of Persian, the joiner of an emoji of several or of a conjunct of India, the selector of a picture), so that the text that you confirmed was not the text that a step of low risk was given when Beekeeper asks only for risky
  steps or runs on its own; it also showed a tab as a blank and left off the blanks at the ends of a line, so that two notes that are kept apart were one window. It shows what the gate keeps now, and a text that its lines show as another
  is written out once more after them, between quotes and with its tabs and line breaks as escapes ("The same text, with its tabs and blanks written out"): what a step says and carries, what a model copied, and the name of a workflow, in
  the window that asks to run it and in the one that asks to delete it.
- What you forgot, or switched off, is not sent to a model afterwards, and that holds for a task that is under way. Forgetting a memory,
  forgetting all of them, starting afresh, switching Memory off or beginning a private session now holds for the very next request of the
  task. Before, a model on this PC that was slow to fail could hand the task to a model in the cloud with the memories as they were when the
  task began, and a memory whose forget was waiting behind another change (a file that an antivirus has open) was still given to the
  planner. A conversation that holds what a model said of your memories (a question to you, or a call that quotes one) is held to the same:
  it goes to no model once the memory has moved on, even when what you ask next brings back the same words (Maya alone, after Leo was
  forgotten), and to a model in the cloud only while **Use my memories when a task is planned in the
  cloud** is on in Settings > Memory (off until you turn it on). The task then ends with a message that says what to do: use a model on this PC,
  allow it in Settings > Memory, or ask again. A private session that begins and ends, or the switch of Memory that is turned off and on again, while
  nothing looks at the memory, counts as a change of it as well: what `forget that` was about before it is not what it means after it (before, only
  a look at the memory in between made the difference). A change that waits for a program that has the memory file open (the file is tried again for
  up to 1.3 seconds) is asked again right before the file is put in place: a private session that began meanwhile is not saved over, the file is not
  replaced, and the answer is "This is a private session" (before, it was saved, and told as saved).
- **The card of a task names every model in the cloud that was given your memories.** A task whose model was given what you asked Beekeeper to
  remember names each model in the cloud that was sent it, once each, in the order in which they were sent it (a model that failed, and the one that took
  over after it), and not only the first; when text that looked like instructions meant for Beekeeper was read in the same task, the card says that
  first and then where the memories went, and neither warning replaces the other. A provider that you edit in Settings between two turns of the
  task (a server on this PC that you change to an address in the cloud, another address, another model, another name) keeps its id, and is the place
  that it is now: it is named too, and the task is marked again, where before it was taken for the one that had them. See ME-08 in `docs/WINDOWS-VERIFICATION.md`.
- `forget number 1` is about the list that was last shown, and `forget that` about whatever came last (the one thing that was just kept,
  or the browser that was offered for forgetting): a memory that was kept after the list was shown no longer takes the place of a number,
  so what you never saw numbered is never the one that is forgotten. A request that you stopped (Esc, "stop") after its write had begun is
  made whole, as a file is never left half written, and sets nothing for `forget that`: what you were never shown is not what "that" means.
  A number with no list asks which one. Both are good for five minutes, and no longer once the memory has changed in a way that makes them wrong.
- **Forget all** in Settings > Memory forgets the list that you confirmed, and nothing else. The page names the list that it shows, and the
  memory refuses when it is another by the time the request is made (something was kept in the bar, or forgotten, while you were deciding):
  "The memory changed while you were deciding, so nothing was forgotten. The list is up to date now: forget all again if you still want to."
- **A stop said by its sound is a stop, whatever the way that it is spelled.** `रूको` (the long vowel for the short one) and `quitt karo` (a letter said twice) are a stop for the
  commands, which read words by how they sound, and after **Answer by voice** the bar gave them to the task as its answer: it kept a list of the words of a stop beside the commands, and read
  them as they were spelled. The bar keeps no list now. It asks the commands (`assistant:readsAsStop`), which are the ones that run the stop, so that what they read as a stop by its sound is a
  stop for the bar, whatever the spelling and the slip of the recognizer. The words for "off" (`बंद`, `band`, `off`) and the words that only stand beside a stop (`जाओ`, `अभी`) are still no stop to
  the question of a task: they are its answer, though the commands run them as a stop when they are said by themselves. When the commands cannot be asked, the words are sent as a request and
  never given to the task as its answer. See LV-06 in `docs/WINDOWS-VERIFICATION.md`.
- **The files of the memory and of the workflows are put in place by the move that is on the disk when it returns, on Windows, and not by a rename.** `MoveFileExW` with the
  write-through flag was written and tested, and nothing asked for it: the factories of the files made a rename and a flush, which does not promise that the rename itself is on the
  disk, so a power loss soon after "Forgotten" could still bring the older file back. The factories (`createDiskMemoryFiles`, `createDiskWorkflowFiles`) now give the real files the move of this
  PC (it is loaded when the first file is put in place, and where it cannot be loaded, and off Windows, the file is renamed and flushed as before). The files of the workflows have the move,
  the same tries and the same question to the one who writes as those of the memory. A test makes the files as the application does, with only koffi faked, and sees `MoveFileExW`
  called with the write-through flag for the key, the memory and a forget.
- **The folder is flushed after the move that puts a file in place, on Windows, and a write is kept only after that.** `MoveFileExW` with the write-through flag promises the disk only
  for a move that is made as a copy and a delete, and the replace of a file in its own folder, which is what every write of the memory and of the workflows is, is a change of the entry of the folder:
  the flag alone did not promise that a remember, a forget or a saved workflow that was said to be kept survives a power loss, and the call that was said to be on the disk left nothing to flush after
  it. The move is now followed by the opening of the folder (for writing, as a folder, so that everyone can go on using it), its flush and its close, through koffi. A folder that cannot be opened
  or flushed after the move was made is an outcome that is not known (the new file is in place and the move is not made again; the memory says "I am not sure that was forgotten. Check the
  list."). Where the functions cannot be bound, and off Windows, the file is renamed and flushed as before. Tested against stand-ins for the calls; a power loss cannot be made on purpose, so it has
  not been seen on Windows: see ME-01 in `docs/WINDOWS-VERIFICATION.md`.
- **A folder that Windows will not open for writing no longer makes every write "not sure".** The flush of the folder (the entry above) was a failure when Windows refused to open the folder for writing, or
  to flush it, and a refusal like that is a property of the folder and not a fault of the disk: if a PC gave it for the folder of the memory, every remember, forget and saved workflow there would have said
  "I am not sure that was saved", dropped what the memory had cached and, for a repeated "remember that", kept a second copy. Now the errors that say that the folder has no flush to give (1, 5, 50, 87 and 120:
  the access is refused, or the volume has no such request) leave the write as the move made it, which is in place, and Windows does not promise that a flush of a folder puts its entry on the disk where it
  gives one; any other error (the disk says that it could not) is still an outcome that is not known. Tested against stand-ins for the calls, and through the files of the memory, for the open and for the flush.
- **"Forget that" is the stop, and forgets nothing, while a command is running or the memory is making a change.** The stop of the memory covered a task, a
  confirmation and an answer that is being written, and not a command that has not answered yet (a search of the installed programs that takes a while) nor
  a change of the memory that is being made or waits behind another: what was said to the memory then was made after it, and `forget that` deleted the memory that
  the change had just kept or listed. While one of them is under way a request that is no more than a stop goes to the `stop` command, as with the others;
  `forget number 2` and the button of a card are still the memory's.
- **SECURITY.md, PRIVACY.md and the page of the memory say what the page of the settings may do: it edits as well as forgets, also while the memory is off.** `memory:edit` was wired to the
  Edit button of each memory, and SECURITY.md went on saying that the page had four channels, that nothing is written until the switch is on and that only the words in the bar and the
  buttons of its cards write; the page said "Beekeeper neither reads nor writes it" beside an Edit button that worked. They now say that the page lists, edits and forgets what was kept
  before, as you ask, with the switch off and with read-only mode on (a private session refuses it), that the assistant has no edit, and that the page says "The assistant neither reads
  nor writes it". A test holds that every channel of the memory is named in SECURITY.md, and a check of ME-10 on Windows (step 12) tries the page with the switch off and read-only mode on.
- **A file that another program holds is read again, and until it can be read nothing is taken for what you kept.** The run went on with the defaults for the
  whole session when a file was held for more than half a second at the start (an antivirus, a backup, OneDrive): the settings were the defaults, with the restrictions that
  you had kept off (read-only mode, no history, the questions kept on this PC), a note or a timer was said to be saved and was not, and what was spent this month was forgotten, so that a
  limit on spending did not hold. Until the file can be read the settings are the safe ones (read-only mode on, no history, the questions on this PC), the count of what was spent lets no
  model in the cloud in while a limit is set (the message says that the file is in use, and a model on this PC still works), and a change to a note, a timer, a key or a setting
  is refused with an error that says that the file is in use and that nothing was saved: a history entry or a count that cannot be kept is dropped, and the request that it was of goes on; a note
  that cannot be saved says "That note was not saved" and no longer "Note saved". The file is read
  again whenever the document is asked for, at most four times a second: when it can be read the document is the file's, the settings are applied again (and the windows told), and the
  timers that it holds are armed. The choice "Start with Windows" in the menu of the tray, when the settings cannot be written, is written down and the box goes back to what is kept.
- **What was spent while the file of the count was held is not forgotten when Beekeeper ends.** A request that could not be counted because another program held `usage.json` was kept only in memory (and written as
  soon as the file could be), so that ending Beekeeper while the file was still held lost it, and the next start spent what was spent again, which a limit on spending did not see. What is owed is now kept in a
  file of its own as well, `%APPDATA%\Beekeeper\usage.unsaved.json` (numbers only: months, model ids and counts, as in `usage.json`): it is made only when something is owed, counted again at the next start (it counts
  at once in the total and in the limit, and is written to `usage.json` when that can be written), and emptied when it has been written or when you clear the usage. A file of its own that is held as well leaves
  it in memory only, as before.
- **The text that is written with the gradient of the brand can be read on the light theme.** The result of the calculator (`= 360`), the title in Settings > About and the headings of the first-run tour
  are painted with the gradient of the brand (honey, coral, violet, cyan), which was the same in both themes, and its bright stops hold 1.8:1 (honey) and 2.3:1 (cyan) on a light surface: the result was
  2.16:1 at its worst, below the 3:1 of large text. The text of the brand is painted with tokens of its own now: the brand colours on the dark theme, and on the light theme the same hues darkened until the whole run
  of the gradient holds 4.5:1 on the solid surface (3:1 on the dark one, which is all that large text asks). A test holds both, along the whole run of the gradient, and that the class is painted with the tokens.
- **"Copy that" and "say that again" use the answer that a model wrote, and not the one before it.** The last answer was taken from the card that the request was answered with, which is empty for an
  answer that is streamed: after `calculate 15% of 2400` (360) and a question that a model answered, "copy that" copied `360` and said that it had copied what was on the bar. The text is kept as it is
  written, so that it is what is copied while the answer is still being written and when it ended short (a stop, a failure), and it is not kept for an answer of a conversation that was forgotten (a private
  session that ended) or of a request that a newer one came after.
- **A time of a workflow that was offered is not offered again when the clock is put back.** After an offer at 08:00 the clock was put back to 07:59 (a correction of Windows, a change of the zone), the next times were worked out again
  from there, and 08:00 was due once more and offered twice for the same schedule. Each schedule keeps the latest time that was dealt with (offered or skipped as missed), the next time is worked out from the later of the
  clock and that time, and a list that is handed in again keeps it for a schedule that is as it was (a schedule that was changed begins afresh). Nothing offers workflows yet: the offers are not wired.
- **A joiner between two letters of Latin is no longer let through as writing that needs it.** A note whose text had `pay` and `load` with a zero-width joiner (U+200D) or non-joiner (U+200C) between them passed the schema of
  the note and the gate (both sides of the joiner are seen), the question showed `payload` (it leaves out what is not seen) and the note that was kept had the joiner in it: a model could carry hidden bits in the joiners
  between ordinary letters, and the approval did not show them. A joiner passes now only where it changes how the text is drawn: between the parts of an emoji of several (a skin tone and the selector of a form are
  looked through), after the virama of an Indic script and before a letter of it, and between two letters of the Arabic script (a vowel sign on the first is looked through); anywhere else, two letters of Latin,
  two digits, two ideographs, it is a character that is not seen and the note is refused with `unseen-text`. A test holds every pair of printable characters of ASCII with each joiner between them, and the
  writing that needs them (emoji of several with a skin tone or a flag, Persian, Arabic, Hindi, Sinhala).
- **The review of a step that opens "my browser" says what that is.** The browser that "my browser" names is the one that Beekeeper remembers for the user when the step runs, and not one that the review can
  name, so the review now says so after the summary, as it says what the volume is set to.
- **A summary of a step that does not fit its line is not cut.** The review of a workflow cut what a tool said of a step to one line of 300 characters, so that a step whose summary was longer was confirmed
  on a line that left the rest of it off. Such a step is now a step that cannot be said, and is not run; a summary that just fits is shown whole.
- **The review of a workflow tells apart what the summary of a step does not.** The summary that a tool gives for the request that it plans is the label of its kind ("Change the volume" for a volume of 0 and of
  100, "Search the web for ..." for either engine, "Set an alarm for ..." for an alarm that rings once and for one that repeats), and the review showed that and nothing more, so that two steps that do different
  things were one step to the user who confirmed them. After the summary the review now tells what the command is given of what the summary leaves out: the action and the level of the volume and of the
  brightness, the engine of a search (the one that is meant when none was said), whether an alarm or a reminder repeats, and what a look at the time is about. A test changes every argument of every tool of the
  list of the workflows, one at a time, and holds that the review of the step changes: a tool that is added, or an argument that is added to a tool, has to be told by its summary or by the list.
- **A number is the user's own only as a whole token of digits.** A number that stood in the user's words as the end or the start of an identifier (`100` in `App100` or `100app`, the `5` of `5th`, `v2`, `file_100`)
  or as the start of a thousands group (`1` in `1,000`) was taken for what they said, so that a saved task could carry a volume that nobody asked for with no literal to confirm, and be offered on a schedule. A number
  stands in their words now only when no letter, digit or underscore is against it and it is not a part of a longer number, a decimal, a range or a thousands group.
- **A workflow that was imported is asked about, literal by literal, whatever its file says.** A file of a workflow may say that a model copied none of its literals (`derived` is empty), and the review then
  asked about none of them, so that a file could carry any text or number into a step with nothing for the user to confirm. In an imported workflow every text and number of every step is now asked about, in
  lists and objects too (a parameter, a flag and a null are not), and the file's own list is not read.
- **A task that a model was given the memories in cannot be saved with what the user did not say, and the words are compared as they were written.** A literal that a model copied from what it read stood
  as the user's own when it stood in their words in other letters (`REPORT` for `report`), and a task that a model was given the memories in could be saved with a literal that a memory said, in a file that the
  memory's seal and its forget do not reach. The words are now compared in the letters that they were written in, and a step that has a literal that the user did not say is left out of the draft of such a task
  (it says that it was left out for the memories); the steps with only the user's own words are kept.
- **What a task did is kept for the draft of a workflow only while workflows are on.** Every task of the Queen kept the tools that it asked for, with the arguments as the model wrote them, for the
  draft of a workflow, whether workflows were on or not (they are off until you turn them on), and a private session that began while a task ran, with no word said to it, did not stop that. A task keeps them
  now only if workflows were on when it was admitted; what was kept is let go, and the task that runs keeps no more, when the switch or the private session changes (also when the change is undone at once: a
  private session that began and ended, a switch that was turned off and on); and a draft is given only while workflows are on.
- **Turning the history of the runs on or off no longer drops a task that went well.** The switch "Keep a history of the runs" was told as the switch of the workflows is: it let go of the records of the tasks
  that had finished (a task that went well could no longer be kept), made the task that was running unsavable, and closed the window of a keep that was being asked about, though it changes nothing of what may
  be run or kept. It is now told to the history alone, and the switch of the workflows themselves is as it was.
- **The window that asks before a task is kept says why a step was left out.** A step that merely failed was told as one that "cannot be in a workflow", which could make the user confirm an incomplete workflow
  or never try the task again. It now says that it "did not finish", and counts the steps that a workflow cannot hold (a step that looks at the screen, or can be done once only) apart.
- **A task that can no longer be kept does not offer the button.** After a private session, or after the workflows were turned off and on, the card of a task that had gone well kept its **Keep as a workflow**
  button, and pressing it answered "This task can no longer be kept as a workflow". The card is told when what was kept for it is let go, and the button goes.
- **Settings > Workflows can delete a workflow, delete them all, repair the list and start it again.** Each row has **Delete**, under the list is **Delete all…**, and a file that has records that could not
  be read says so with **Repair…**, while a damaged file says so with **Start again…**. Each of them opens a window of Windows (Cancel is the lit button, and the page cannot press it), made by Beekeeper from what
  it holds: the name of the workflow on a line of data, how many workflows, how many records. The page asks with the revision of the list that it shows, and nothing is changed if the list is another by the time that
  the user says yes (a workflow kept, one deleted, a stop, a private session, the switch). A repair keeps a copy of the file as it is first (`workflows.json.<time>-<n>.bak`), a damaged file is put aside as
  `.old` and never deleted, and while records could not be read no workflow can be kept or deleted (the card says so). Every control is off while a window is open or in a private session, so that a press is
  never dropped without a word, and what came of a press is told under the workflow that was pressed. With the workflows off the page still lists what was
  kept, to delete (nothing of it can be run, exported or imported). This replaces the advice that a full list gave, to quit Beekeeper and delete the folder.
- **A window can no longer put a PIN, an account number or a passphrase into the log as the text of a failure.** `app:log` takes any text from every window, and a line that had the shape
  of what the program writes for a failure (a name that ends in `Error` or `Exception`, then a code, a status, a kind or a reason in brackets) was written to the log as it came: `Pin4937Exception`,
  `Error (1234567890)`, `Error (kind pin4937)`, `Error (HUNTER22HUNTER22)` and `Error (correct-horse-battery-staple)` all had that shape, and no rule of shape can tell them from a name, a code and a kind.
  Such a line is kept now only when every word of it is one that the program lists: the name of a class of errors of the language or of the web platform (and the one of the microphone), a code of the
  system or a number from 0 to 25 (the legacy codes of the exceptions of the web platform), a status that the standards of HTTP name, a kind or a reason from a short list; any other line is kept as any
  text is, as a label that says how long it was. A seeded test plants a secret that the logs withhold from any text (more than six digits, a mix of more than six letters and digits, words of more than 24 characters) in twenty-two syntaxes of such a line and checks, through the handler and the hook of the file, that nothing of it is written.
- **`open my browser` no longer opens a page of the web on its own.** With the settings that a new install has (Memory is off), and whenever no browser is remembered, `open my browser`
  opened `https://www.bing.com/` in the Windows default browser at once: a page of Microsoft that nobody asked for, which PRIVACY.md did not say. It opens nothing now. The card says that
  Beekeeper does not know your browser yet and that nothing was opened, and it has a button, **Open the Windows default browser**, which opens bing.com when you press it: the press is the
  asking, and PRIVACY.md lists the button. A task is told that the step did not work, since nothing was opened. A test with the settings of a new install holds that no address is handed to
  Windows, for each way of saying it.
- **The list of what can use the internet, in Settings > Privacy, is the list of PRIVACY.md.** The page said that "the few things that use the internet are listed below" and that
  everything else happens on this PC, and it did not list the language models that you add under AI (your question, your standing instructions and the circled image go to the
  address that you typed, with your own key), what a task reads (your notes, the text of a window and a picture of the screen go to the model that plans it, and leave this PC when
  that model is in the cloud), the search engine and the websites that Beekeeper opens in your browser, the download of the screen engine, or the file server that Windows may
  keep your Documents on. They are listed now, PRIVACY.md has a row for tasks, and the page says "everything that can use the internet". A test reads the table of PRIVACY.md and
  fails for a row that the page does not name.
- **A stop said in Hindi or Hinglish as the answer to a question of a task is a stop.** `रुको`, `बस करो`, `चुप हो जाओ`, `chup ho jao`, `ruko` and
  `रहने दो`, said after **Answer by voice**, were taken for the answer (the task was told `The user answered: "रुको"`) and nothing stopped, though
  the commands run the same words as a stop. The bar and the commands now read one list of those words, and a stop is one of them with, beside it, the
  words that the commands set aside: the polite and colloquial words (`रुको जी`, `अरे यार रुको`, `ज़रा रुको`), the light verbs and their polite forms
  (`रुक जाइए`, `रोक दीजिए`), "you", "this", "now" and "go" (`तुम रुको`, `इसे रोको`, `अभी रुको`); they are the commands' own lists, so what one
  takes the other takes. "Quit", "kill", "exit" and "close" (`quit karo`, `किल करो`, `क्लोज़ करो`, and `क्विट` alone in Devanagari) are a stop too, for
  nobody answers a question with them. A text in Latin script counts only with a word that the commands themselves take for Hindi (their own list of a hundred
  and nineteen: `ruko`, `karo`, `abhi`, `zara`, `hai`, `kijiye`, `toh` and the like, so that `stop zara` and `quit hai` are stops, and `stop stop` is not): `bas`, `ruk` and `rehne do` alone
  are English there, and so an answer, as are the words for "off" (`बंद`, `band`, `off`: "on or off?" is answered with them). See LV-06 in `docs/WINDOWS-VERIFICATION.md`.
- **A task of a private session leaves none of its words in a notification of Windows.** The bar says that nothing that you ask in a private session is kept, and a notification
  (a question that waits for you, or the end of a task, while the bar is hidden) stays in the Notification Center of Windows after the session is over: it was given the question, the
  answer or the request of a private task. It says "Open the bar to answer." or "Open the bar to see what it did." now, with the same titles, also when the session was over before
  the task was; a task that is not private has its words in its notifications as before. See GU-14, step 8, in `docs/WINDOWS-VERIFICATION.md`.
- **A task is given the memories that fit what you said to it, and not only its first request.** The memories are asked for before every turn, and a change of the request that you made while the
  task ran, or an answer that you gave to its question, never reached that search: a memory that the change made relevant ("Make it for my sister" and "my sister is called Maya") was not given to
  the model during that task. They are asked for with the request, every change of it and every answer, one to a line (a blank answer or a question that you turned down adds nothing).
- "Remember that ..." says no where it should. "remember that I prefer Edge and open Chrome" (a second request that only names an app) and
  "can you remember that who is Maya?" (a question put after "that") are refused, and so are "my Wi-Fi key", "my product key" and the other
  keys of a network, a licence or a machine, which are told as a secret as a password is (a key of a house or a car is not one). "remember
  that what I prefer is tea" is one fact again, though it begins with a word that asks, and two teachings of a browser that are made at
  the same moment keep one browser and say which. Opera and Opera GX are two browsers, each kept under its own name: taught after the
  other, it is a different browser, and Beekeeper asks.
- On Windows "Forgotten" and "Remembered" are said only when the new file is flushed to the disk as well as renamed into place: Windows cannot
  flush a folder, so the file that was put in place is flushed after the rename (tried again while a program has it open), and a flush that fails
  is said to be an outcome that is not known ("I am not sure that was forgotten. Check the list."). What this does not promise: Windows says
  that the data of a flushed file is on the disk, not that the log of the volume is, and a drive that misreports its cache misreports this
  too; it was not run on Windows (the check is in `docs/WINDOWS-VERIFICATION.md`, ME-01). A temporary file that a write that was cut off left
  behind, and that could not be removed because a program had it open, is tried again at every look and at every write until it is gone: it
  holds an older memory, encrypted with the same key. A look at a memory that is already kept reads nothing, and it tries the removal too (before,
  only a look that read the file did, so the file stayed, with what you forgot in it, until the next write or the next start).
- A memory may be 300 characters, counted as you count them: an emoji, or a rare Chinese character, is one, and no longer two (a text of 200
  bees was refused as too long to remember). The size of the file is still limited in bytes (256 KiB), which is what holds a memory of many
  long texts.
- **Stop now** (Settings > Guardian) says "Not everything could be stopped" when it could not end all that it reached: the programs of the
  screen engine that could not be ended, or a part of Beekeeper that failed while it was asked to stop. It is a warning that stays ten
  seconds, with what was cancelled, that something may still be running, and what to do: press **Stop now** again (the next stop ends
  again what could not be ended) and restart Beekeeper if it stays. Before, it said "Stopped: 1 thing cancelled", in the tone of a
  success, or "Nothing was running". A stop that reached only a request to the memory that was waiting behind another (a forget, or a
  "remember that" that was not made yet) now counts it, so it is no longer "Nothing was running" and it leaves a line in the audit log. A
  change of the memory that is already being written is finished whole (a file is never left half written) and is not counted as
  cancelled: the stop says that something that it reached could not be stopped, and the audit log says "could not cancel memory", where it
  said that one thing was cancelled while the memory was kept all the same.
- **Esc and "stop" say it too, when the bar that they close cannot.** A "remember that" or "forget that" whose write had begun is made whole
  or not made, and the bar that Esc or "stop" closes took the card "Remembered" or "Forgotten" with it, so nothing told you that the memory had
  changed after a stop that looked as if it had worked. When a stop of the bar (Esc, "stop", "never mind", or the bar's own stop of all that is
  pending) could not end all that it reached, Windows now shows a notice, "Not everything could be stopped": for the memory, that the change
  had already begun and could not be stopped, and where to see whether it was made (Settings > Memory: the notice comes with the stop, before the
  write is over, and a write can still fail, so it does not say that the change was made); for anything else, that something may still be running, to
  stop it again, and to restart Beekeeper if it stays. The notice holds none of the words that were remembered. **Stop now** in Settings
  keeps its own warning.
- A task that was given your memories, or that read text that looks like orders, asks before it looks up a place or a word on the
  internet. The weather of a named place (open-meteo.com) and the dictionary (dictionaryapi.dev) send words that a model wrote, and they
  asked nothing at any level of Guardian, so a model that had read a memory could send it out as the "place" or the "word". They now ask,
  and the question says what is sent and where ("The place "X" is sent to open-meteo.com."). The weather of your usual place sends no word
  that a model wrote and still asks nothing. The audit log holds only the kind of step ("Look up the weather on the internet"), never the
  place or the word, and the question to save a note shows the text of the note, since it goes to the disk. A note that is longer than the
  question can show whole (the question holds 600 characters, and what Guardian itself says in it comes first) is not asked about and is not
  saved: the model is told "This step carries more text than a question can show whole", and the audit log has one line for it. Before, the
  question cut the text of such a note in the middle, and allowing it saved the whole note, with the cut part never shown to you. The same
  for a note with a character that cannot be seen in it (a zero-width space, a mark that turns the direction of the text, a tag, a soft hyphen):
  the question shows the text with such characters left out, and the note that was saved had them in it, so such a note is refused too ("This step
  carries text with characters that a question cannot show"), and the model is told to say it again in plain text. The joiners that writing needs
  (an emoji of a family, the half-space of Persian, the joiner of the letters of Hindi) are let through where they join.
- In the files that a task may search and open, a link that leads to a drive that is not known to be one of this PC (a drive mapped to a
  share, or one that Windows does not say) is not followed, and a link that the system writes as `\??\C:\docs` is read as `C:\docs`: a share
  behind a link in a path no longer makes Windows contact its server and sign in to it. Windows says what a drive is without reading
  anything from it (`GetDriveTypeW`), which has not been run on Windows: see DR-03, step 13, in `docs/WINDOWS-VERIFICATION.md`.
- The credential of an `Authorization` header (and of `Proxy-Authorization`) is hidden in the audit log, the log file and the check
  that keeps a secret from being typed in pieces, whatever its length and however it is written. A Basic credential of a short password
  is eight characters and a token may have five, and they were written whole (a rule hid a credential only from twelve characters on),
  and so was a credential that stood on the line below its scheme or was folded as HTTP folds a header (over one line, or over several:
  a line of blanks is a fold, and only an empty line ends the headers), one in quotes, or one with a backslash in it
  (`Bearer FakePrefix\PrivateSuffix` kept what came after the backslash). The scheme stays (`Bearer`, `Basic`, ...), the credential is
  replaced by `[redacted]`, and the quotes stay. A scheme with parameters (`Digest`, `Hawk`, `OAuth`, `AWS4-HMAC-SHA256`) stays and the
  rest of its line is replaced; its first parameter may be on the line below the scheme. The lines that an Authorization header is folded
  over below its value are hidden whatever its scheme is, and so is the rest of a credential that is itself folded (`Basic YWxp`, and
  `OnB3c2VjcmV0` on the line below): every line that a blank begins, whatever it holds (a comma, the second half of a value in quotes), as far
  as a line that begins with the very blanks that the line of the header begins with and begins a header (a name, a colon and a blank or the end of the
  line), which is the next header of a block that is indented. A line that is as far in as the header and begins no header is a part of the value (a
  value that was wrapped keeps the depth of its line: the tail of a Basic credential, the next parameter of a Digest header): it was taken for the next
  header, whatever it held, and its credential stayed in the audit log. That header is read in its turn: a second Authorization header of the same block (a Token, a short Basic, another Digest) is hidden too,
  where it used to be put back unread. A fold that is not deeper than the line of the header (a tab for the header and a space for the fold)
  is a fold. A credential that has no name beside it and no shape that is
  known is still not found. One thing is hidden on purpose that need not be: a JSON text that writes a line break as `\r\n` right after a
  credential loses the characters up to the next space with it.
- **A PIN or a code, the body of a block of YAML and a value of many lines are hidden in the audit log and in the logs.** A secret that was written as
  `pin=4937`, `otp: 482913`, `cvv=123` or `userPin: 4937` went into the audit log with the instruction of a task: `pin` was no name of a credential for the
  log, though the boxes of a window that hold a secret are told by it. The words of that list are names of a credential now (a PIN, a one-time code or
  password, a CVV, a CVC, a passcode, a security, verification, backup, recovery or authentication code, a backup or recovery key, a seed or recovery phrase,
  a mnemonic), a short word like `pin` only where no letter of another word stands against it (`opinion=4937` and `shipping: 4937` are left alone, `PINCode` is
  hidden), and the value of a PIN or a code is hidden whatever its length. The fields of a value that is logged are classified by the same list (`{ pin: "4937" }`).
  The body of a block of YAML (`password: |` and the lines indented under it, in any of its styles: `|`, `|-`, `|+`, `>`, `>-`, `>+`) was left in the log, for the
  value was taken to be the sign alone; it is hidden with the sign, under any name, and so are the lines that go on below a plain value of YAML and are deeper than
  its name. A value in quotes that went over more than twenty lines was hidden to the end of its first line, and the end of a secret that long, with its closing
  quote, stayed: a quote that closes anywhere in the text ends the value now, and one that is not closed takes its line and the lines below it that are as deep
  as the value stands. The same when the node has an anchor or a tag before its scalar (`password: &cred |`, `password: !!str "two words"`, `api_key: !!str` with the
  value on the next line): the anchor was taken for the password and what came after it was left in the log. Not found: a list under a name in YAML, a card number, and a phrase of several words with no quotes (its words after the first stay).
- Reading a window: a box that holds a secret is now told by its name as a person reads it. A character that cannot be seen
  (a variation selector, a grapheme joiner, a filler, a tag, a soft hyphen: every one that Unicode says is to be ignored when
  text is drawn) hidden inside "PIN", "password" or "API key" no longer hides the word, in the name, the id, the help text or
  the label of the box; the reader checks the name once more and drops the words of such a box even if the helper let them
  through. A box that only gives its whole value (and does not say which part of it is in view, so a box that was scrolled
  could give a start that is out of sight) is no longer read at all: the answer says that some words were not read.
  Waiting for a change no longer tells what it saw if, while a read was cut off by the end of the wait, you switched the
  screen off or the window turned into one that is never looked at.
- Reading a window, second pass: the pattern that tells a box that holds a secret no longer depends on the language settings
  of the PC (on Turkish settings "PIN", "API KEY" and "SECURITY CODE" were not told, and the words of such a box were read),
  and it tells the names whose words are apart by any run of what is no letter and no digit (a line break, a tab, spaces, a dash
  of any of the dozens that Unicode has, a dot, an underscore, a slash: no list of them is kept, as a list that lacks one lets a
  secret through), or in camel case or joined (`api key`, `API\nkey`, `api_key`, `apiKey`, `txtPin`, `PINCode`, `pincode`,
  `cardNumber`), and the dotted capital I of Turkish ("PİN"). The helper sends the names that it went by with the words of
  each box, and the reader matches all of them once more. The window that has the keys is judged as the last look at it
  shows it (a title that changed while the list of windows was being asked for was judged by its old value), and a mark is
  held to the rules of the window as it is right before it is drawn. A window that was read in part, or not at all, is no
  longer said to have lost its controls when it is read again while waiting for a change. A read that failed in the middle of
  the tree (a node that cannot be read, a next sibling that cannot be asked for) is now said not to be whole, the controls
  inside a container that Windows calls off screen are read, a window that gives no control at all is said to be one that
  cannot be read (and not one that is empty), and every line of the words of a document starts with "> " so that words that
  look like the line of a control ("r1.2 button \"Allow\"") cannot pass for one that the window listed.
- A task that you paused because you took over the mouse or keyboard now goes on only when the screen engine has: Resume asks
  the engine first, and when it cannot go on the card stays **Paused** and says so, and the next press asks again (before,
  the task went on at once and ran against an engine that could still be paused). A takeover that comes while the engine is
  asked keeps the task paused, a second press meanwhile changes nothing, and cancelling the task ends the ask. With Suggest
  only (you do the steps yourself) your touch of the mouse no longer pauses the task: the engine goes on at once, from that
  very pause.
- An answer to a question of the task planner now says which question it is for, and is taken only for the one that is open.
  Before, a second press of Send, or words that were meant for a question that was already answered, could be taken for the
  answer to the next question that the task asked. The field of the question is also empty again for each new question,
  where what you had typed for the one before stayed in it, and the form takes one answer: after Send or Skip its field and
  buttons are still.
- When the program of the screen engine had ended while a task was held, Resume starts a new one, and it now goes on only if
  that program is free. A double Escape or a touch of the mouse that comes while it starts is yours: a double Escape stops the
  task and a touch keeps it held, and neither is undone by the Resume that was pressed a moment before (before, a double
  Escape on the new program could be taken for the pause that you had seen and be undone).
- Reading a window, third pass: PowerShell tells a property that cannot be read as nothing, not as an error, so a node that
  Windows could not read was passed over, or listed with an empty name or as if it were in view, and the read was said to be
  whole. Every property that the walk reads is now checked for that, and a node that gave nothing is a read that failed: it is
  not listed, what is under it is not read and the answer says that it is not whole (a window of which every node failed is
  one that cannot be read, and not an empty one). A window whose own name, place or process cannot be read is one that cannot
  be read, a title that cannot be read again is a window that is gone, and a box whose password flag or whose label cannot be
  read is left alone (before, its words were read).
- Esc now wins over a microphone that is still opening, a recognition that is still running, a voice that is still being
  prepared and an answer that is still on its way. The microphone is let go of at once, also when it opens a moment after the
  stop, a request that was being recognised is not sent, and an answer that arrives after the bar was closed (Esc, a click on
  the backdrop, the hotkey) is not spoken, shown or acted on. A click away from the bar only hides it: the answer that is on
  its way is still spoken.
- Esc is the stop with History open too, at the first press. It used to go back to the cards first, so a task, a question
  or speech went on until the second press, though Settings > Guardian says that Esc ends everything that runs for you at
  once. It now closes the bar as an Escape in every view (History keeps its Back button for leaving it without closing).
- The bar keeps twelve cards and no longer pushes out the card of a task that goes on or a question that waits: about twelve
  steps used to push the card of the task out, with its Pause, Cancel and question, and the end of the task then had no card
  to show. The oldest cards that nothing waits for go first. A bar that comes back to a task that goes on is pinned again,
  so a click elsewhere does not hide its controls.
- Long document paths and file names in answers, in the result of a task and in the permission card break at the edge of the
  bar and can be read to the end (the end of a path was cut off, and could not be read before pressing Allow).
- Logs: when Windows refused to end a program, or a PowerShell helper failed, the log line carried the whole failure, whose
  message holds the command line (the name of the program or window you had asked about, and what the helper was asked). It
  now holds the process id or the script name, how long it took, and the kind and code of the failure, and nothing more.
- A model server can no longer fill the memory of the app, whose main process also runs the emergency stop: a line of an
  answer may be 1,000,000 characters at most (past that the answer fails as a server error), the body of an error is read up
  to 8 KB and the reply to the connection test of the Azure client up to 64 KB, and what a tool call keeps while it is put
  together counts against the 2,000,000 characters of an answer. A cancel stops an answer where it is: what the server had
  already sent is not handed over after it (more text, tool calls and the end of the answer were, and the card went on growing).
- Language models: a model that has no price is said to have none ("it cannot be counted against the spending limit") and not
  to be over the limit; the connection test of a model that ran out of time says that the model took too long (it may be
  loading) and not that it was cancelled; Azure is opened with what it can do now, so a deployment that you marked as unable
  to see pictures is not sent one even when it takes over from a model on this PC that failed; the note of a model that was
  just added gives the order that the card allows (switch it on, then press Test connection); and with Keep questions on this
  PC on and no model on this PC, the list says that questions that no command answers are not answered and not searched on the
  web either (it said that they were searched).
- A settings file that holds an Azure endpoint that an earlier version took (a portal address with `?api-version=...`) loses
  that address alone, and no longer the whole AI section with the providers, the deployment, the spending limit and the
  settings of the task planner.
- Searching for files needs every word of the query, where only the first six were used (a longer name was searched with less
  than was asked).
- Guardian's list of programs that are never touched, and the "never touch" and "ask first" rules of Settings >
  Guardian, now also hold when a task names a program in other words than Windows does. Before, a task that asked to
  open "Task Manager", "Command Prompt", "Registry Editor", "Git Bash" or "Windows Terminal" was not recognised as
  `taskmgr`, `cmd`, `regedit`, `bash` or `windowsterminal`, and a rule for `code` did not apply to "VS Code". The
  question to force an app closed is held to the same lists. "Try it" in Settings > Guardian shows the same answer.
- Read-only mode (Settings > Guardian) now also stops the last resort for words that no command knows: with no model
  and no task assistant set up, those words are searched on the web, which opens a browser tab, so it now answers
  "Read-only mode is on" instead. Before, a mistyped or misheard command opened a browser even then.
- A long answer of the optional Azure OpenAI feature is no longer cut off after 30 seconds. The old client limited the
  whole answer to 30 seconds; the time limit now applies to the start of the answer and to silences in it.
- "Open Paint" (or Notepad, or Snipping Tool) no longer says "Opening Paint" when Windows has taken that program away
  or could not start it. These three are offered only where Windows has the program (the Start menu's own entry with
  that name is used instead when the PC has it in another form), and the programs that Beekeeper starts through
  `cmd /c start` are watched: when `cmd` ends with an error the answer is "Starting Paint failed: Windows could not
  start it", and it is not recorded as an opening.
- A search for files by a task no longer lists a file that Windows hides, nor enters a folder that Windows hides. Before,
  only names that start with a dot were left out, and a file or folder with the hidden attribute of Windows and an
  ordinary name was listed with its name and size. The same goes for a file of which Windows cannot say.
- Read-only mode (Settings > Guardian) now ends a helper that a command had already started when the mode was switched
  on, within a fraction of a second, as the stop does: the launcher that hands a program to Windows, PowerShell, the
  process that ends a program, and, for a task that works the screen, the screen engine that is doing a click or typing
  (it is told to stop at once). Before, the mode was looked at only before each effect, so a helper that had begun
  but not yet done its work could still finish it. The step is then told that it did not work, and not that nothing was
  changed, since what the helper had done by then is not known.
- A step that the screen engine held for you to confirm, when its task ended, could stay confirmable if the next task
  began to use the screen before the engine had answered the question "is anything held?". The clean-up then skipped the
  stop, the next task met the old step, and confirming it later made it happen unseen. The next task now asks nothing of
  the engine until the clean-up of the one before it is over, and what it asked of the engine when it began is asked
  after it too.
- A stop that reached only the screen engine is now written in the audit log. For the minute after the last task that
  worked the screen the program is still up while no task is left to cancel, and a stop then (Esc, "stop", Settings >
  Guardian > Stop now) did stop it but counted as one that reached nothing: no line in the log, and the Settings button said
  "Nothing was running". The engine now counts as one thing that the stop reached when a program is running (or still
  starting), and not when there is none; a stop that fails later is told in the log.
- Changing or removing one of several rules for the same program in Settings > Guardian is now written in the audit
  log. Before, the log compared only the rule that was written last for each program, while the policy applies the
  strictest, so removing a "never" rule that stood next to an "allow" rule for the same program (a loosening) left no
  entry. The entry now names the access that applies, the strictest, before and after.
- Switching read-only mode on while a click or typing of a task is under way on the screen no longer stops the whole
  assistant. The step was ended (as it should be), but the screen engine was left stopped, and the watch for a user who
  takes over read that as the user pressing Escape twice: it ended the task, the speech, the streams and every open
  question within a quarter of a second, and wrote an emergency stop for a "takeover" that never happened. A stop that
  Beekeeper asks for itself (a step that was given up, a step that was late) now lets the engine's session go on again at
  once, nothing is told of the engine meanwhile, whatever is asked meanwhile waits for it, and a stop of yours is never
  undone by it: neither one that you asked for, nor your Escape twice in the program a moment before. What was asked
  of the engine (a resume, a step, a look) before a stop of yours is not sent after it either, however long it waited
  for the engine's own stop to be over.
- A takeover, or Escape twice, that came while Beekeeper stopped a step of its own on the screen was forgotten: the
  engine's resume afterwards undid it. The program counts a generation more at every stop, takeover and double Escape
  (and at no resume), and the engine now lets the session go on only when its own stop was exactly one of them, counted
  against what the program said last. The real program answers a question about itself only when the step that runs is
  over, so what it was asked as the stop went was of no use; against the real program a step that was given up left the
  session stopped, and the next look was taken for an Escape of yours. A takeover or a stop of yours that comes while the
  engine's stop is being applied is now told at once and left as it is, one that its resume would have undone is put back
  by a second stop, and when you stopped and went on again yourself while the engine's stop was under way, the engine
  does not go on a second time.
- Escape twice, pressed again after a task began, was undone when the screen engine had already been stopped before the
  task: both were a session in the state "stopped", so the task took your new stop for the old one and let the engine go
  on, and looked at the screen. The engine now says which stop or takeover it is in (by the generation that the program
  counts, and by which program it was), a task lets it go on only from the very one that was there when it began, and
  the program is asked to go on only from that one: a stop of yours that comes while it is asked is put back, and so is
  a program whose answer to going on does not say which generation it went on in (or is not understood), since that cannot
  be told from a stop of yours.
- Entries cut off the start or the end of the audit log while Beekeeper was closed are now found when it starts again.
  Before, the shorter log looked intact after the restart, since it took what was left for the whole log. The log now keeps
  a small file of its own beside it (`audit-anchor.json`: the entry the log begins with, and the newest one it wrote);
  the start is written down before the limit on the number of files lets the oldest go, so that a stop in between is not
  taken for entries that were cut off, and a log that failed its check stays failed until it is cleared. A record that is
  missing is made again with a note in the log saying that earlier cuts cannot be told.
- Emptying a file of the audit log while Beekeeper runs, and then letting the log rotate, no longer hides the entries it
  held. The next entry written into the emptied file was taken for what the file began with, so when the file before it
  went, the check passed again.
- The audit log is no longer left unreadable by a write that fails halfway. After a full disk or a crash in the middle of
  an entry, the half of the entry stayed in the file, the next entry was written onto the end of it, and the check then
  reported a broken log for good, while steps went on running with no readable record. The half is now taken back at
  once, or taken off when Beekeeper starts (with a note in the log saying so); while it cannot be removed, nothing is
  written and no step runs.
- Removing an entry from the log while Beekeeper runs can no longer be undone by the log rotating. When the limit on the
  number of files let the oldest file go, the log took what the next file began with, as it was then, for where the log
  began, so an entry that had been removed from the start of that file was forgotten and the check passed again. The
  start is now the entry that each file was made with, or was found with when the log was opened and checked out.
- A screenshot that could not be taken away when a request was stopped (its file was locked) is no longer taken away later
  as a file that it may no longer be. The kept picture is now taken away at the next screenshot only while the file still
  holds the very picture that was written: when somebody has put another file at that name since, or the new screenshot
  was given that name in the same second, it is left alone. Before, such a file was deleted, and the new screenshot could
  disappear while the answer still gave its path. The picture is looked at again before each try of a deletion that
  Windows refuses while a scanner or a synchronisation client holds the file, so that what was put in its place during
  the wait is not deleted either.
- "Ask about this" on a circled region no longer shows a cut-off answer as if it were whole. When the model ran out of
  room the bar said so, but the Circle to Search overlay dropped that word and marked the half answer as done. The
  overlay now keeps what there is of the answer and says under it that the answer was cut off (which model answered
  still does not show there); the line is gone for the next question.
- A screenshot whose writing failed no longer deletes a file that somebody put in its place. The half picture that the
  failed write left was taken away by whatever was at its name once the deletion was tried again (a deletion that Windows
  refused while a scanner held the file), and the cleanup after the failure took whatever was there for the half. Now
  only what is still the beginning of the picture that was being written is taken away, at each try and after the
  wait; a file of somebody else is left, a file that cannot be looked at is left too and said, with where it is, and the
  request still ends as a write that failed.
- "Open Notepad" (and the other programs of Windows that are started through `cmd /c start`) no longer fails, or starts
  something else, for a user whose profile folder has an `&` in its name and no space (`C:\Users\A&B`): `cmd` read the
  `&` in the path of the program as the end of the command. The path is now written into the command in quotes; one
  with a `%` or `!` in it, which `cmd` reads even in quotes, is handed to Explorer instead.
- "Close Notepad" (or any program) no longer says that the program was closed when it was not, for a program that is
  running as an administrator while Beekeeper is not: Windows refuses to hand the message that closes a window to such a
  program, and the helper took a program for closed when no message had been taken. A program that was checked is now
  waited for whether or not Windows took the message, and one that still shows windows is told as still open (and the
  force close is offered, which Windows may refuse for an elevated program, and is told as that).
- A change that you make to a task while it works (**Change the request**) is no longer lost or ignored for what the
  model had already planned. It was read only before the model was asked for its next move: the steps that the model had
  planned in one answer went on as planned after it, and an answer that was given while you were typing ended the task,
  with the change never read. The change is now read before each further step (the steps that are not started yet are not
  run, and the model plans them again with the change in front of it) and before an answer, or the result of a check, is
  taken as the end.
- Circle to Search no longer shows **Ask about this** when no model that can look at pictures is set up: before, with only
  models that answer in words, the three buttons were there and could only fail ("No model can look at pictures"). It is
  decided each time the overlay opens, so a model that is added, switched off or told that it cannot see pictures counts at
  once.
- A check of its own work that a model answers "NOT DONE. the file is not saved" (a period, a comma, an exclamation mark or
  a semicolon instead of a colon) no longer ends the task as a success that could not be checked: it is read as not done,
  and the model goes back to work. "Not done yet" is still not a verdict. A step that the screen engine took back by itself
  after a timeout, when the engine answered that it was still stopped, is no longer taken for a resume: the program is ended
  and the next step starts a new one, instead of the task being held as if you had taken over.
- Settings > AI keeps the card of the screen engine when its state cannot be read and no model is set up (it says
  "Unavailable" and offers "Try again", and an engine that is on the PC can still be removed), and the lines of a task card
  that say what you asked and what the task does now break a very long file name instead of running past the side of the
  bar.
- A step on the screen that ended in doubt (the engine did not answer, it was stopped, the screen was switched off or
  read-only mode came on while it was under way) is told to the model as one that may have been done, so that it looks
  before it tries again, and the task is checked before it may end well, as after a step that worked. A step that the
  engine did and whose result could not be seen (you took over, or a look failed) is told as done, with what could not be
  seen, and no longer as failed, so that it is not done twice.
- Reading a window no longer reads another one when the window that has the keys is one of yours that the list of windows
  does not have (it took the keys after the list was made): the read is dropped as one of a window that changed.
- Cancelling the download of the screen engine in the moment that it is unpacked, checked or put in place now ends the
  install and leaves nothing of it (before, the engine was installed and the card said it was ready); a cancel that comes
  after the install is done finds it done.
- A credential whose name is written with the dotted capital I or the dotless i of Turkish (`apı_key=...`) is redacted again
  from the audit log, the logs and the guard that refuses to type a secret in pieces (an earlier change of this release had
  stopped it from matching them), while a text in Turkish is still shown as it is written.
- A task that you took over goes on again only from the pause that you saw: a double Escape that comes while Resume is on its
  way to the screen engine is not undone (the engine is put back to stopped and the task stays paused), and when the engine
  cannot say which pause it is in, nothing is resumed. A Resume that was sent to the engine and then given up (the task was
  stopped, or the engine did not answer in time) ends the engine, so that a late answer cannot make it ready again over a
  stop. Cancel followed by Resume or Pause on a task that is still on its way out no longer sends the engine anything.
- A task that you cancelled while it waited for the screen engine (the clean-up of the task before it was still under way)
  is no longer taken up when the wait ends. It was watched for a takeover and counted among the tasks that keep the engine
  from being let go of after it had ended, so the engine was never let go, and when the engine was asked about it the stop of
  its own request was taken for yours and stopped everything. Only the task that runs is taken up.
- A step on the screen that was planned before you took over the mouse or keyboard is never done after it, even when you
  answer its question after you went on again: it is refused, and the task is told to look at the screen again. A look
  that was begun before a takeover is dropped, the first look of a task included, and a look that fails leaves no picture
  to act on (the task looks again before it clicks, types or drags). A mark whose drawing ended in doubt (the engine's
  answer was lost) counts as drawn: it is taken away strictly before a click or a drag is read, and the step is not done
  on what is read through a mark that cannot be taken away.
- Text that a task types is typed exactly as it was given: the spaces, tabs and line breaks at its ends are no longer
  trimmed (a task that typed "Dear " and then "Priya" wrote "DearPriya"). A text of only blanks is refused, the blanks count
  in the 500 characters, and a line break at the end of a text typed in a chat window asks as a send.
- An answer of the screen engine that cannot be understood, and that comes in the moment the program is let go of, no longer
  ends the program that took its place, and no longer tells that program where the screen is.
- A survey of the windows no longer reads and checksums the 13 MB screen engine program once for each window: the engine's
  windows are told by where its program is (the file is still checked where the program is started), and the list of
  Beekeeper's own programs is asked for once for each survey. With thirty windows open the survey read about 400 MB on the
  thread that also runs the emergency stop.
- The card of a result with choices ("Which one did you mean?" with three versions of an app) lets the choices go under
  the words when they do not fit on a line, breaks a name that has no space in it, and cuts a label that is wider than the
  card (the button is still named in full). Before, the third choice was clipped and the words were squeezed into a column
  of a few letters.
- The field of the assistant bar shows the focus ring that the page draws for every field again, and the search field of
  the history draws it around its box. Settings > AI no longer says "The usage could not be read right now." next to "Usage
  cleared" when the usage was cleared after a read that had failed.
- The bar announces what changed last, and not the card that is last in the list. The instructions that a task gives while
  it works the screen were not announced once the question about the screen was answered, because the answer took the place
  of the question in a card after the task, and the card of the task is updated where it stands.
- A bar that was hidden or closed no longer sounds the error of an answer that was still streaming, and a showing that was
  ended while the main process was asked for the task no longer puts that task back on the bar. What a voice session hears
  or fails to hear reaches the bar only while that session has the microphone, so a session that was cancelled cannot
  overwrite the notice of the next one.
- A refusal from a model server is no longer erased by a malformed field in the same frame (a list of choices that is null, a
  delta that is not an object), and a last delta that is null no longer hides that an answer was cut off or refused. A frame
  with an answer in it that cannot be read now ends the answer as a failure of the server, and is no longer passed over:
  what was lost could be a piece of a tool call, or the reason why the answer stopped.
- Model servers that end the lines of a stream with a carriage return alone are read (and one that is cut between the carriage
  return and the line feed). The limit of 1,000,000 characters for a line holds for every way a line can end.
- The monthly spending limit now sees the requests that are already under way: a cloud request promises what its input is
  expected to cost from the moment it is let in until what it used is counted, so requests that run together are no longer
  all let in just under the limit. A request that is alone may still finish a little over, because its length is not known
  in advance. A cloud model is let in for the request that it is really sent, the memories included when it is given them (the question
  alone was looked at, so a model that was given your memories was let in short of them, and requests that ran together could go past the
  limit by more than their own length): one whose request does not fit is skipped for the next, as one that is over the limit is, and no switch
  to it is announced. What an answer wrote in the frame that crosses the limit of a stream, after the piece that crossed, is counted as
  written too (the arguments of the calls that come after the words, the next call, the words of the other choices), and none of it is handed
  over: before, the estimate of what the answer cost left it out.
- A task that worked the screen is not said to have been checked on a picture that is older than its last step. When the
  last step that may have changed the screen (one that ended in doubt, or whose picture could not be taken) left the model
  no picture of what came of it, the check asks it to look at the screen again first, and a verdict that was given without
  a new look is told as "I could not check the result" and is not taken for "Checked".
- A task that was held because you took over the mouse or keyboard no longer stays stuck when the screen was switched off
  (Settings > AI > Let tasks use the screen, or the program removed) before you pressed Resume: it goes on without the
  screen, whose tools are not offered any more, and what it saw of the screen is forgotten. Before, the screen engine was
  asked to start for it, which it refuses while the switch is off, and the task stayed held with "could not be let go on".
- When the screen engine that was started afresh for a Resume (the program had ended while the task was held) is found
  paused by a touch of yours, the task stays held and says "You took over the mouse or keyboard" again, instead of "could not
  be let go on", and the next press of Resume, which you were told about, lets it go on from that pause.
- Settings > AI: a double click on "Try again" for the screen engine's state no longer hides the card when the first read
  said that nothing is downloaded and the second failed (an answer older than the last read is not taken), and a read
  that fails clears what an earlier one found, so that the card says that the state cannot be read and offers to try again.
- Entries that are added to the end of the audit log are no longer taken up as crash recovery, except the single one that a
  stop can leave: Check now says "Entries were added to the end of the log that it did not write", and while Beekeeper runs
  no entry may follow the newest one that the log wrote.
- Rotation takes the oldest audit file only after the record of where the log begins has been written. When the record
  cannot be written (a full disk) the file stays for a while and the next entry tries again; before, the file was taken and
  the next start found the log failed.
- A failed audit log stays failed across a restart: what the check found first is kept in `audit-failed.json` beside the
  record of the ends, and only Clear removes it. Clear takes the log files off first, then the record of the ends, and the
  failure record last, so that a Clear that fails on the way (a file that another program holds, no right to delete) may have
  taken part of the log off already; the log stays failed, and clearing again, once what held it is gone, finishes it. Before,
  putting the changed bytes back, or starting Beekeeper again, made the log look healthy.
- A file search asks about at most 300 matches, also inside one folder that holds more of them; before, one large folder
  went past the limit.
- Settings > Guardian > Try it no longer shows what Guardian said under the old settings (or for the step as it was before
  you typed) while it is asked again: the answer goes away at once and the row says "Asking...", where before "Runs on its
  own" stayed on the page for as long as the new answer was on its way, after read-only mode had been switched on.
- The wake word no longer leaves the microphone open when its recognizer fails (a model that cannot be loaded, a recognizer
  that stops): the hidden listener lets go of the microphone and of the recognition before it tells the failure. Before, the
  tray icon went idle while the microphone stayed in use, and the same settings could not listen again until they changed.
- The log no longer holds what the screen engine says, nor the words of a failure of a task. When the program refused a
  request its own message (which can hold a file name, a text or a place that the task was about) was written to
  `main.log`, also in a private session, and so were the messages of the other failures of the engine and of a task (the end
  of a task, a window that could not be read, a stop that failed). A line now says what kind of failure it was and, for a
  refusal, the code of the program, and nothing else. A test reads every call of a logger in the agent layer and fails on one
  that is given an error or its words.
- A model whose address is edited while an earlier one is being asked is no longer sent the question: each model of the
  route is for the address it was chosen for, and one that was changed to another is skipped, with the picture that may be in
  the question and the key (the same address written another way, with capitals, a default port or a slash at the end, is
  the same address).
- In a task, a Store app, and a shortcut to a program that starts what its arguments say (File Explorer itself, rundll32, a
  script host, msiexec and others), are asked about whatever the rules allow, because Beekeeper cannot read what they start:
  before, a shortcut called like an app on the allow-list but leading to such a program was opened without a question. The
  rules for the program that the shortcut names still hold ("Never touch" still refuses), and what was asked about is that
  app: another shortcut or Store app of the same name is not opened in its place. What you say yourself ("open Notepad") is
  as it was. The cost is a question for each Store app that a task opens.
- A link in a folder of documents that leads to a share on another PC (or one that cannot be read, or links that go round) is
  no longer resolved: resolving it made Windows contact that server and sign in to it before anything was checked, so a file
  in your documents could make your PC authenticate to a server of someone else.
- **A key or a mouse button that a step of the screen engine holds is let go of when its program is ended.** Windows ends a
  program at once and nothing of it runs after that, so a key (Shift, Ctrl, Alt, the Windows keys) or a mouse button that a
  step had pressed down stayed down. The program is now asked to stop first (which lets go of every key and button) and is
  ended when it has said that it did, or after two seconds; one that was given a step and did not say that it stopped has the
  modifier keys and the three main mouse buttons that Windows says are down let go of by Beekeeper once it is gone (letters,
  function keys and the extra mouse buttons are not), and quitting Beekeeper waits for this, for three seconds at the most,
  once. Removing the engine ends what its program started (`taskkill /T`), tries again for a file that is held and never
  leaves half of it as **Ready**. A late answer of a program that was let go of is not taken for the session of the one that
  took its place, and a box that marks a control is drawn only in the pixels of a screen that the same program saw. None of
  this was run on Windows: see the checks of the screen engine in `docs/WINDOWS-VERIFICATION.md`.
- **Reading a window, third pass.** A box whose name, id, help text or label cannot be read is told as one that may hold a
  secret (only its kind, its place and whether it is enabled are given); a program of the store that Windows shows in a frame
  is read from the window inside the frame and from nothing else that the frame holds; when Windows does not say which window
  has the keys no window is read and none is guessed at; a wait is woken by a window that takes the keys while a poll is
  being read, and goes on within its time; what a read or a wait saw while the user took over the mouse or keyboard (the
  engine says so at once) or stopped the screen is not used, kept or told, and the task is told of the takeover, while for a
  user who does the steps themselves a touch is no takeover; a state or a title that cannot be read is no state that is
  "mixed" and no window that is "gone"; a control that cannot be found again is not said to be gone when the window could not
  be read or the read was cut short, and one that had a twin of the same kind and name is not found again by its name; two
  controls whose names differ only past the end of what is shown are two; an unnamed pane or an untitled window is read as
  one with an empty name and no longer dropped with everything under it; and the helper reads names through their getters,
  which fail when they cannot read, where the property gives nothing.
- **Steps on the screen.** A takeover while the words of the picture that a step ends with are read drops the picture and the
  words (the step is told as done and not seen); a model that cannot be shown a picture is not offered the tools that bring
  or need one (the one that points at a control draws on a picture, so it is one of them), and what `use_screen` says in
  advance is true for every model; the question about a step says which window the step lands in and, for typed text,
  whether its line breaks press Enter and its tabs press Tab, and shows the end of a long text as well as its start; a drag
  that presses on a control that says Paste is a paste; a look at one monitor is not held back by a window that is never
  looked at on another; and cancelling a task while the engine is asked something is not the user stopping the engine.
- **The audit log says of a step on the screen only what kind of step it was and the program it was in** (for example
  "Click in notepad"): not what a model called the control, the text it typed, why it used the screen, the window title or the
  words read on the screen. Those are in the question that you are asked, and not in a file on the disk. The steps of the
  commands still keep what you asked for, unless a private session is on. A Clear that stops on the way leaves a failed log
  failed (the record of what was found is removed last), **Clear log** is available for a failed log that has no entries and
  the screen reads the log again after a Clear that failed, a failure record that could not be written is tried again with
  the next entry, and **Check** of a failed log says what it found first and not that its own later entries were added by
  someone else.
- **The log of the app says what kind of failure it was, never its words, in the whole of the main process.** A command, a
  store, a download, a lookup, a window, an update, the screen reader, screen capture, dictation, the wake word, speech, a
  language model, the guardian, the confirmations and the assistant now write to `main.log` the kind of failure (its name, its
  code or HTTP status, and the first places it came from) and no longer its message, its path or its cause, which could hold
  what you asked, typed, dictated or looked up, a file name, or a path with your user name. A test reads every call
  of a logger in `src/main` and fails on one that is given an error or its words (it is shown to find them on sample code first).
  A window tells the log the kind of its own failures in the same way (their name, their code and the place they came from),
  and a test reads every call that a window makes of the channel that carries them; that channel has no place for a stack
  (it begins with the message of the error), so one that a window is made to send is dropped before it reaches the log.
  Nothing else about how the app works changed.
- **The voice loop.** A request that you asked again by voice while it was being answered no longer closes the bar, speaks or
  wipes the words of the capture that replaced it. The wake word does not wake while it is paused: a late "armed" of the
  worker no longer undoes the pause of Battery Saver or of an open bar, and a wake that it hears then is not one. The
  real-time session (not connected to a provider yet) does not tell a transcript to a listener after it told that the
  session closed because of another listener, and a connection that throws when it is listened to or when it stops being
  listened to is closed and cleared and not left live.
- Security: each window is sent only the part of the settings that its page reads, made in the main process for every answer
  and every `settings:changed` (see `SECURITY.md`).
- **Reading a window: nothing is read under a box that holds a secret.** Reading a window no longer reads anything under a
  password box, a box that is named, labelled or described as one, or one that cannot be told from one that does: such a box is
  listed by kind, place and whether it is enabled, nothing under it is walked (a text that is its value, an edit box, a
  document in it), in view or not, and the read says that part of the window was left out because it may hold a secret, so
  a wait never says that nothing changed. What it costs: a page in a browser is one document called by its title, so a page
  whose title says that it is about a password, a token, a secret, a PIN, an API key or a recovery key is read as no content
  (the browser around it is read). The screen is now held to your rules once more after the engine was asked whether you took
  over, so a screen that you took back, or a rule that you added, while it was asked ends the read. Tested against stand-ins
  for the controls; not run on Windows: see VI-10 in `docs/WINDOWS-VERIFICATION.md`.
- **Reading a window, fourth pass.** The words of a box that another window lies wholly over (a window that is pinned on top, a
  dialog) are left out of a read and the read says so, so that a wait never says that nothing changed on it; a box that a window
  lies over in part is given with a note that part of it may be covered (UI Automation gives the place of a box and not of each
  word). A control is found by the whole of its name, as far as it was kept, and not only by what is shown of it, though only what
  is shown is ever told. A window whose handle is a negative number can be read and given the keys; the program of a window that
  was read is named with its `.exe` as everywhere else; and the helper reads a window only when it is aware of the scaling of
  every monitor (before, it could read in pixels that were not the screen's), saying "not available on this PC" when it cannot be.
  Tested against stand-ins for the controls and for the windows; not run on Windows: see VI-09, VI-10 and VI-11 in
  `docs/WINDOWS-VERIFICATION.md`.
- **A shortcut to a script that a script host opens is asked about.** A shortcut that leads to a file that Windows opens in the
  Windows Script Host (a `.vbs` or a `.wsf` file) is asked about whatever the rules allow, as a shortcut to `wscript.exe`
  itself already was: before, the program that Windows named was held to your rules like any other, and a script could run
  with no question when you had allowed the host and the shortcut.
- **The wait for the next request of a conversation is for the start of what you say.** A request that you began in the last
  seconds of the wait (8 seconds after an answer) and went on past its end was cut off with "The conversation is over" in the
  middle of the sentence; the wait now ends only when nobody has begun.
- **The voice loop, second pass.** When the natural voice cannot make the first sentence of an answer, the voice of Windows that
  takes over now says the whole answer before the microphone opens for the next request of a conversation (the microphone
  opened at once, and could hear it as the next request). A request that you asked again while it was being answered and that
  then fails no longer puts the new capture's orb out or plays the error sound; its card is shown. Answer by voice: after the
  download of the recognition model that the button waited for, the capture goes on for the same question and is never a
  request (and for nothing when you have answered it some other way meanwhile); an attempt that came to nothing (nobody
  spoke, nothing was made out of it, the microphone failed) can be tried again with the same button; and a short "okay" or
  "ok" is kept as an answer, where for a request it is still taken for noise when it is brief.
- **The audit log is held as failed when what keeps it honest cannot be read.** The record of where the log ends
  (`audit-anchor.json`) or of a failed check (`audit-failed.json`) that is there and cannot be read (a folder in its place, no
  right to open it, a file that another program holds) was taken for a missing one, and a new record was made over it, so
  that entries cut off from the end of the log meanwhile were forgotten. The log is now held as failed, nothing is written
  over the record, entries are still written beyond it, and clearing ends it (a record that is missing is still made again,
  with a note, as before). It says "A record that the log keeps beside its entries could not be read, so the log is held as
  failed" and no longer that a check failed before, which could not be proved; and when a record cannot be written, what is
  reported is why, and not why the clean-up after it failed.
- **Ending the screen engine no longer ends its program alone while taskkill is at work on what it started.** On a PC under load
  taskkill answered "not there" for a program that Beekeeper itself had ended after two seconds, and the quit went on while
  what the program started could still run. taskkill (which ends itself after ten seconds) is now the only thing that ends the
  program while it is at work. A program that ended by itself (a crash) before taskkill walked what it started can still leave
  it running: that is in the notes of the project, and it needs a job object to be closed.
- **A screen-engine program that was let go of while a Resume was on its way no longer stops the program that took its place when
  it answers late**; that Resume fails as "not available" (and not as a stop by you, which a task is told differently).
- **Reading a window, fifth pass.** A read is held to your rules with the title that it came back with, after every wait and
  again before anything is drawn or handed on; titles are compared whole and not as they are shortened; a state that could not
  be read is "not read" and never "none", and two reads are compared by the state of a control only when both gave one; a wait
  goes on past a poll that read a changed window and never says "nothing changed", or that a change that was seen still holds,
  after one; and a control is found again by its name only when both reads gave every control of the window.
- **Smaller fixes.** The error orb of a newer failure is not put out by the timer of an older one. A file that was found not to be
  the program of the screen engine is read again only when it has changed, and only when the state of the engine is asked for:
  a survey of the windows no longer waits for it. The Welcome
  window can no longer change a shortcut (the change of a hotkey is for Settings only). The spending limit counts what a
  declined answer goes on to write, its refusal and everything after it, at about four characters to a token, and a count that
  a provider gives is the one that is used. "Thank you", "thanks" and "bye" are kept as the answer to a question of a task when
  there was speech enough to say them (0.2 s a word); they were taken for noise.
- **Circle to Search.** Stopping an answer asks nothing new: Stop and Ask were one button, and the click on Stop could send the
  form again, as a second question about the image to a model that is paid by use. A question that Beekeeper refuses (the
  capture has expired) ends its answer with an error and no longer leaves it running with the quick questions disabled. The
  collapsed sheet of results scrolls only the part that is in sight, so that a control that takes the focus by Tab is seen.
- **Microphone.** When the microphone is opened and the step after it fails (an audio context that cannot be resumed, a capture
  node that cannot be made), it is let go of at once and the error that failed is reported; before, it stayed on behind an error
  with nothing that could stop it. Stopping a session lets the microphone go also when a step of the stop fails. Opening the
  assistant, which pauses the wake word, while the wake word is still starting no longer leaves two listeners at the microphone:
  the pause, turning the wake word off or changing its phrase, model or microphone stops what is starting as it arrives, and a
  microphone that opens for a start that is no longer wanted is let go of at once. A request that a
  button sends (a command of a card, a suggestion, an entry of the history, an example) ends what the voice loop was doing, as a
  typed request does: while a spoken answer was being listened over, such a request cut the answer and left the microphone open
  and the conversation going, to its limit of ten minutes. The button of the microphone, and the hotkey when it is let go, end a
  capture also while the recognizer for a voice that cut an answer is being chosen; before, the press was lost, the microphone
  stayed open and what it heard after the press was recognised.
- **Credentials in the quoted form of JSON are redacted.** `{"password":"..."}`, a name in quotes with a quote before the colon, was
  not found by the redaction of the audit log and of the log file, so the value of a credential that a task was asked to save or
  type went into the audit log with the instruction of the task. It is found now, and so are names with more in them
  (`client_secret`, `refreshToken`, `DB_PASSWORD`, `user.password`), values in quotes that have spaces in them, JSON written
  inside a string, and a quote that is not closed. The tokens that services give (GitHub, AWS, Slack and Google keys, a JSON Web
  Token, a private key in PEM form) are redacted with no name beside them. A secret with neither a name nor such a shape is still
  not found.
- **A word of a secret name with a mark on a letter is told as that word.** `pássword`, `tøken`, `paßword`, and a mark of any
  kind (also the marks beyond the first plane of Unicode, such as the stems of the musical symbols, which PowerShell did not see
  as marks) inside "PIN", "password" or "API key" no longer hide the word, in the name, the id, the help text or the label of a
  box, in the helper and in the reader. The marks are taken off the letters, and the letters made of a letter with a stroke, a
  hook or a small capital are written as the letter, before a name is matched with the list of secret words. The same is done
  where Guardian matches words: the labels that send, delete, pay, install or paste, the titles of sign-in, payment, mail and
  chat windows, the rules of a window, the labels of what is pasted, a secret typed into a field, and the redaction of the
  audit log and of the log file; a text that holds a secret of each kind (one told as it is written and one told only with the
  accents off) has both redacted. What is shown, or compared as it is written, keeps its marks. Not covered, and said in
  SECURITY.md: look-alike letters of another alphabet (a Cyrillic "a"), figures for letters (`p4ssword`), and letters put apart.
- **Reading a window leaves out what lies inside a box that the reader judges to hold a secret**, even when the helper, whose
  list or matching differed, had walked on under it: the controls and the words that lie inside the place of such a box are
  dropped, the read says that something was left out on purpose (so a wait never says that nothing changed on it), and a box
  whose place cannot be told counts for it all the same.
- **Reading a window: a control that another window lies wholly over is no longer read.** Windows gives the words that a label
  shows as the name of its control, so a code or a phrase that a pinned window hid from you could still reach the model through
  the list of controls (with or without the words) and through what a wait told of what changed. It is now left out with its
  name, and the answer says that another window lies over the window and that the controls under it were left out, so a control
  that is not listed may still be there; one that is covered only in part is listed with a note. Beekeeper's own windows do not
  count.
- **Reading a window: what a program other than the window's own shows in it is judged by that program.** A frame, a web view
  (WebView2 shows its page from another process) and a window that was put inside another are owned by other processes, and what
  they hold was read under the name and the program of the host: a program that you marked Never touch, shown inside a window
  that was allowed, was read all the same. UI Automation says which process owns each node; the program of each such process is
  asked of Windows and judged like a window of it, without a title, and what belongs to, or lies under, a program that may not
  be looked at, or that cannot be told, is left out of the read with its names and words, and the read says so. Programs that
  are not on your list are let in, so web views keep being read. It costs one more UI Automation call for each node; the limits
  are in SECURITY.md.
- **A private key that a name is written beside is redacted, and so is a value in quotes that has a quote in it.** `private_key=`
  and a PEM key (or the JSON of a file of a service account, where the line breaks are written as `\n`) left the body of the key in
  the audit log and in the log file, since the value of a name was read up to the first space and what it left no longer looked
  like a key; the keys of a block are now read before the names, as a whole (the headers of an encrypted key and the armour of a
  PGP key too). A value in quotes was read up to the first quote, escaped or not, and no further than 200 characters, so a
  password with a quote in it (`"ab\"cd"`) or a long passphrase with spaces was left in part; it is now read as a quoted string
  is read: all of it, a quote that is escaped is not its end (also in JSON inside JSON), and one that is not closed goes on to the
  end of the line. A secret with neither a name nor a shape that a service gives is still not found.
- **Reading a window, sixth pass.** A value that cannot be read is told as words that were not read, never as none; controls
  that are called the same and have no id to tell them by are not compared by a state that could not be read, so a change that
  never happened is not told; two reads whose titles differ only past the end of what is shown are two; every window of a store
  app's frame is read, and not the first only. A wait no longer ends as failed at a poll when Windows does not say, for a moment,
  which window is in front (it happens while a dialog opens): that poll is given up and the wait goes on to the next, and a wait
  that gave one up says that it is not known whether anything changed, and not that nothing did.
- **A request that was sent to a cloud model and failed before anything came of it counts toward the monthly limit.** A model
  may bill for what it was sent when a cancel, a timeout, a cut connection, or an answer that breaks off or cannot be read
  comes before a word, and that never moved the limit. It is now counted as an estimate of what it sent (4 characters a token,
  800 for a picture, and no answer). It is not counted when the model answered with a status below 500 or with a redirect, when it
  was cancelled or timed out before it was sent, when the model is not set up, or when no connection could be made (no address,
  refused, no network, a certificate that is not accepted); a model on this PC is never counted. These are estimates, not the
  bill; how Windows words a failed connection was not checked on a PC, and one that is worded otherwise is counted (AI-10 step
  7 in `docs/WINDOWS-VERIFICATION.md`).
- **The words of a declined answer are counted field by field.** A frame with a field beside its words that cannot be read (a
  list of calls that is no list) took the words out of the count: a server could write 400 characters after a refusal and be
  counted for two. The readable words are now counted, as an estimate, whatever else is broken in the frame, and none of it is
  shown or run; what is written in a frame that is lost is counted too.
- **The Welcome window may choose only the speech engines that run on this PC** (Whisper or Vosk to listen, the natural voice or
  the voice of Windows to speak). Azure and ElevenLabs belong to Settings, where the key and the note on what leaves the PC are.
  A change that carries any other engine is refused whole, and the log names the field and not the value.
- **When the provider says that an answer of a live conversation was interrupted, only that answer is cut.** Its sound is muted
  and dropped, and the provider is told how much was played. An older answer that waits to be heard goes on, and a late report
  about an answer that was played out does nothing. The interrupt of the owner still cuts every answer being heard or made.
- **A link whose target holds a `..` is walked part by part.** The check that keeps Windows from signing in to another PC
  collapsed the `..` of where a link leads before it asked about a single part, so a junction in front of the `..` that leads to
  a share was never asked about. Each part is now asked about before the `..` takes it away, and a target that holds a `..` is
  read with the `..` applied first as well, since it is not settled which way Windows applies it.
- **Stopping an answer, closing the bar and clicking away in a voice conversation.** Stopping an answer with the Stop button of
  its card no longer makes a conversation say what was already written of it, and that button ends only the answer of that card
  (not a newer one that replaced it); the conversation goes on to the next request. Saying "stop" in a conversation closes the bar
  again. Clicking away from the bar no longer silences the answer to a request that you spoke: only a stop, or a new request of
  yours, takes it back (a click away still ends a conversation and lets go of the microphone). An answer that fails before its
  card reaches the bar shows its error, and the conversation goes on; it gives up waiting for an answer after a minute of silence.
  A download of a recognition model that a conversation waited for goes on as a conversation, and not as one request. Turning on
  Interrupt by talking in the middle of a conversation applies from the next answer; a microphone that could not be opened for it
  stays off for that conversation.
- **The microphone, and Azure Speech.** Turning off Use Azure Speech ends a capture that Azure hears (or is about to hear) at
  once: the microphone is let go of and nothing more is sent. A microphone that is being asked for is let go of as soon as its
  capture is over, also while it is still being set up, and not when the whole set-up has finished.
- **Answers that are code are not read aloud, and what is said ends at a sentence.** A fence of tildes, an indented block and a
  fence that was cut off at the end of an answer count as code, like a closed fence of backticks; the spoken part of a long answer
  ends at the end of a sentence of the text, and not in the middle of a long one. The bar keeps following the newest card when
  twelve cards are on it.
- **The screen engine: a Resume goes only to the program that was in the stop.** A Resume that is asked from a stop or a takeover
  goes only to the program that was in it. If that program ended or was let go of while the Resume waited for the engine's own
  stop, it fails as "not available" and no new program is started or stopped for it; a Resume that is not asked from a stop still
  goes to whichever program is in use. A step that a program that was let go of holds for you to confirm no longer marks the
  program that took its place as held, and the stop for a step that was given up or was late is for the program that had it.
- **A reply whose JSON is spread over several `data:` lines is read.** A frame that a provider or a proxy wraps over the
  `data:` lines of one server-sent event, which the standard allows, is read as one frame and no longer refused as damaged; an
  event, like a line, may not be longer than a million characters. A server that leaves out the blank line between its frames is
  read as before: a line that is a whole JSON object is given as it comes, so that the answer streams, the idle timer is not run
  out while it goes on arriving, and a long answer is not refused at the length of one event; a frame that is spread over several
  lines still waits for its blank line, and a keep-alive line (`data: ping`) before a record does not hold the record back: it is given first, and a record that is a whole JSON object is given at
  once, as it comes.
- **A request that a cloud model answered with a status of 500 or more counts toward the monthly limit, and what a model goes on
  to write for a call that was already handed over does too.** A status of 500 or more (a server that failed, a gateway that gave
  up) does not say that the model did not take the request, since a gateway can answer so after the model took it, so it now
  counts as an estimate of what it sent; a status below 500 (a bad key, a missing model, a limit) still counts for nothing. The
  arguments that a model writes for a call after the answer had said that its calls were over (after a refusal, or in a frame that
  is lost) were counted by nothing, so a server could move the limit by nothing while writing a great deal: they are now counted as
  written output, an estimate at four characters a token, and none of it is shown or run.
- **A wait for a change no longer takes a list in another order for a change.** Boxes of words that have no name (or the same
  name), and controls that are called the same and have no id, are paired by what they hold and where they lie in the window, and
  not by where they come in the list that a program gives, so a box whose words changed, that came or that went is still told, and
  a control that only moved in the list no longer tells that the focus moved.
- **Speech is said in the order in which it was asked for, and a sentence that cannot be played gives the speech to the voice
  of Windows.** The sentences of an answer from ElevenLabs could be said out of order when the audio of a long one was decoded
  after that of a short one that followed it, and a clip that could not be decoded let the sentences behind it go ahead of an earlier
  one that was still being decoded. A clip that cannot be decoded no longer makes the speech be told over while the
  others still play (a conversation opened the microphone over them), and a first sentence that cannot be played stops what was
  queued after it, tells no end and lets the voice of Windows say the whole answer. The voice of Windows begins at once when the first
  sentence cannot be played: it no longer waits for the other sentences that were still being decoded, which the player cannot stop
  (a decoder that was slow, or never answered, kept the whole answer silent), and what they give later is not played.
- **A value in quotes that has a doubled quote in it, or that goes over several lines, is redacted whole.** `password: 'alpha''bravo'`
  (YAML writes an apostrophe inside single quotes as two), `"alpha""bravo"` (SQL and CSV) and a value in quotes that went over a
  line break were read up to the first of the two quotes, or the first line break, and the rest of the credential stayed in the
  audit log and the log file behind the mark. A value in quotes is now read to its closing quote over up to 20 line breaks (one
  of Windows is one), and one whose quote does not close within them goes to the end of its first line, as one never closed always did.
- **A private key block whose end was cut off is redacted whatever its armour holds.** A text is cut to a length before it is kept (the
  instruction of a task to 2,000 characters), and the body of a PGP key stayed after `Version: GnuPG v2.0.22 (GNU/Linux)` or a
  comment with an address or a date. A block that is begun and not ended is taken to the end of the text, whatever its length, so ordinary words
  after a `BEGIN` line that never ends go with it (it was first taken as far as 12,000 characters: see "A secret that is longer than what was read of it is redacted whole").
- **A credential whose name is written with `\u` escapes is redacted.** JSON may write any letter of a name as `\uXXXX`
  (`{"\u0070assword":"..."}` is the name `password` to what reads it), and the value stayed in the log. The text is read once more
  with its escapes written as the characters that they stand for, up to three levels of a string in a string, and that reading is
  shown only where it hides something that the others left: a text with an escape in it (PowerShell writes an apostrophe as
  `\u0027`) and no secret is shown as it was written. Other forms of escape (`\x70`, `&#x70;`, `%70`) are not read.
- **The reading that takes the `\u` escapes out no longer gives a credential back.** That reading was shown wherever it differed from
  the first, though it could be the weaker, and a quote that `\u0022` writes ended, in it, a value that the first reading had hidden
  whole: `{"password":"\u0022..."}`, `password: "ok\u0022..."` and a value with more than twenty line breaks written as `\u000a` left
  the rest of the credential in the audit log (the instruction of a task is recorded the moment that the task begins) and in the log
  file. The second reading is now made of what the first left. A quote that an escape writes is a quote of its own kind: it does not end
  a string that a plain quote opened, and a JSON text that is held in a string with its quotes written `\u0022`, as .NET writes it, is
  read as the text that it is; a line break that an escape writes stays a character of its string; a value that `\u0022` opens is hidden
  to the quote that closes it and not to the first backslash in it. A mark that the redaction made is no longer read again as a value:
  a text with an accent and a credential in it kept neither its accents nor the bracket after the credential. Not read: a name written
  with escapes at the inner level of a string in a string (`p\\u0061ssword`), which was not read before either.
- **A chain of local links, each with a `..` in the target, is no longer taken to lead to another PC.** A target with a `..` is read
  two ways, and the two met the next link of a chain with the same path, so the work doubled at every link and a chain of six local
  links (a file in a folder that is a link to a folder that is a link, with `..` in each) was refused as if it led to a share. Each
  path is gone through once; a chain of eight links is resolved, and a longer one is still refused, never let through.
- **Choosing another way to recognise speech ends a capture that Azure was hearing.** The switch Use Azure Speech is also the switch of
  Azure's voice, so it could stay on while Settings > Voice recognition was changed to Whisper or to the small offline model, and the
  microphone went on feeding Azure. The capture is given up, as in any stop, as soon as the engine is not Azure or the switch is off.
- **The text of a reply is sent to Azure only if its voice and its switch are still wanted when its token arrives.** Turning Use Azure
  Speech off, choosing another voice or turning speaking off while the token was being fetched still sent the text of the reply to
  Azure; it is not sent now and no voice says it (the voice of Windows takes over only when Azure does not answer: no token, or the
  speech library fails), and the system voice no longer says a reply that was stopped, or replaced by a newer one, between the failure of
  the natural voice and the fall back to it.
- **A spoken "stop" that is answered late does not close the bar over a capture that you began after it** and whose microphone had not
  opened yet.
- **Code is not read aloud, and only a bare fence ends a block of it.** A line with words after a fence, or with an info string, inside a
  block of code is a line of the code: it is no longer said, and the real closing fence is no longer taken for the start of a new block
  that hid the prose after it.
- **A conversation waits for an answer as long as a provider on this PC may take to begin one.** It waited 60 seconds, so an answer from a
  local model that began after 65 seconds (its model is loaded from the disk for the first question, and it is allowed 120 seconds for
  the headers, and then 60 seconds of silence before the first words) was shown and never said. It waits 210 seconds for the first
  words and 60 seconds between words.
- **Unlocking the PC, or resuming it, puts back only the shortcuts of Beekeeper.** It dropped every shortcut of the application, and the
  Esc that cancels a dictation was lost when the PC was locked during one.
- **A voice request that waited for a speech pack, or for the small offline model, goes on when it is there.** A pack that Settings
  installed while the offer was on the bar was answered as ready with no event, so the Download button left the request stranded and
  offered itself again; the answer to the request is followed like any event now. A capture that is asked for while Settings is
  downloading a pack goes on when the download is over. A download that was stopped, or whose notice another has replaced, no longer
  writes over the newer notice (a microphone that could not be opened, say). A request whose download could not be asked for says
  so and is not followed any more: a pack that Settings installed later no longer clears that notice and opens the microphone for a
  request that you were told had failed.
- **Waiting for a change in a window holds the earlier read to the rules as they are now.** What the earlier read held of a program that
  you had marked, since, as never to be looked at (a frame or a web view that another process shows) was compared with the later read and
  could be told as gone. It is left out of the comparison, as it is of the later read, and the wait says that part of it was left out
  and that it is not known whether the rest changed.
- **Reading a window: two controls that are called the same, have no id and stayed where they were are told as switched.** Two check
  boxes at fixed places, one switched off and the other on, were taken for each other across the places and told as "2 controls moved",
  a weak line that a wait does not wake for.
- **A switch is one stop for the keyboard, and not two.** The knob of every switch in Settings and in the Welcome tour was a second stop
  for Tab that did nothing; the press that stretches the knob belongs to the switch now.
- **"Which one did you mean?" shows each choice in full, on as many lines as it needs.** Names that differ only at the end (Production,
  Development, Staging after a long beginning that they share) were cut with "..." before the part that tells them apart.
- **A pause, another setting or the end of the wake word's worker gives up a microphone that is still being set up, at once.** For as
  long as the set-up took (the audio worklet loading, the context resuming) the microphone stayed on, with the indicator of Windows lit
  and no icon that says that the wake word is listening.
- **A screen engine whose programs could not all be ended is not forgotten.** The next Stop says so again, Remove stays refused until
  they are gone, and quitting Beekeeper still counts them: the second Stop said that all was well, and Remove deleted the engine while
  what it had started may still have been running. On Windows the end of the tree is tried once for a program, so such a program stays
  "not ended" until Beekeeper is started again.
- **Dictation finds the caret of a window whose handle has its high bit set.** Such a handle, which 64-bit Windows keeps sign-extended
  from 32 bits, was read as a huge number that is no handle, so the place of the caret could not be worked out for that window.
- **A spoken "stop" said to the question of a task stops the task.** With **Answer by voice** open, "stop", "cancel", "never mind"
  and the other words that end a request were given to the task as its answer (`The user answered: "stop"`) and stopped nothing:
  the emergency stop never ran. They are the stop of the user now: they go where every spoken stop goes, the task is cancelled, and
  its card stays, headed Stopped, with the question withdrawn from it. What says more than the stop words (`stop at the second one`, `close the window`) or something
  else (`Chrome`) is still the answer. A stop that the recognizer hears wrongly is an answer, and so are the stop words of other
  languages than English.
- **"Forget that" stops a task that you told to stop, or a restart that counts down, also when Beekeeper has just shown what it remembers.**
  The memory is asked first of what is said, and "forget that" is a request of the memory when it has just shown you a list: it forgot a
  memory, or asked which one, or said that read-only mode is on, and the stop never ran, so the task went on, or the PC restarted when the
  countdown of its restart ended. While a task runs, is paused or waits for you, while a question waits for a click, a restart or a shutdown
  counts down or an action runs, or while a model is writing an answer, a request that is no more than a stop (`stop`, `cancel`,
  `never mind`, `forget that`) is the stop, typed or spoken, and the memory is not asked; forget a memory then with `forget number 2` or
  the button of its card. What you say to the question
  of a task and that is a stop is sent as `stop`, and not as the words that were said.
- **The offline speech model of the bar is given back after three idle minutes, as README.md and PRIVACY.md say.** It was kept ten
  minutes (about 150 MB). The wake word, which listens in the background, keeps its own model while it listens and for fifteen
  minutes after you turn it off or pause it; the documents say so now.
- **A setting that could not be written to the disk is not reported as saved, and the write is tried again.** The mark that says
  "changed" was cleared before the file was written, so a write that failed (a full disk, a file that an antivirus held) left a
  change that was never tried again and was gone at the next start. Every file of settings and of stored keys now counts what is on
  the disk, tries the write again after five seconds (and after ten, twenty, up to a minute, while it fails), and says whether
  everything changed before is on the disk. Changing a setting that restricts (Guardian, privacy, the memory, **local models only**)
  that could not be saved now says so: "Beekeeper could not save that setting to your disk. It is changed for now, and it may go back
  when Beekeeper is started again." The setting stays as changed meanwhile, which is the safe side. Saving or deleting an API key
  that was not written fails with a message and is not shown as done.
- **A file of settings, notes, history or timers is kept whole when the disk is full at the end of the program, an older save cannot
  replace the last one, and a file that another program holds does not stop the start.** At quit the last change is written to a file of
  its own and put in place by a rename: before, the file itself was written over, and a disk that filled up after it was cut left a few
  bytes where your notes were. A save that was still under way when the program ended (the program waits a moment for the screen engine)
  can no longer put an older copy over the last one afterwards, also when a program had the temporary file of that save open and the end of
  the program could not take it away: the older copy is then put in place after the last one, and the last one is written again. A file that
  another program has open when Beekeeper starts (an antivirus,
  a backup, OneDrive) is read again for half a second; if it still cannot be read it is left as it is, this run goes on with the defaults
  for it and does not write over it (so that run saves nothing to it), and the next start reads it: before, it was taken for a bad file, put aside, and when that failed it
  ended the start. A bad file that cannot be put aside or removed no longer ends the start either.
- **The screen card says what is true of the engine, and not only that it is not downloaded.** With **Let tasks use the screen** on,
  it told you to download the engine whenever the engine was not known to be ready: while it was being downloaded or checked, after
  a download that failed, and when its state could not be read (its row then offers only Try again). It now says that the engine is
  being downloaded and checked, that it is not ready (the row below says why), or that its state could not be read, so that it is not
  known whether tasks can use the screen; it still points to the Download button when the engine is missing.
- **A long model name stays inside the card of a task.** "Planned by ..." broke only at a hyphen or a dot, so a name of a hundred
  letters came out wider than the card and was cut off at its end, the part that tells one model from another.
- **Marking a control and waiting for a change notice a takeover that came and went while they worked.** Windows was asked what lies
  over the control, the mark was drawn and the time of a wait ended, each with no look at the engine after it: a mark was drawn from
  a read that came before you took over and gave the screen back, and a wait told what it had seen of a time that you took part of.
  A mark is not drawn now, and a wait does not tell what it saw, when you took over and gave the screen back in between. A mark that
  was drawn just before you took over stays until it goes away by itself, as every mark does.
- **Ending the screen engine leaves its input open while taskkill works.** The input was closed first; a program that ends with its
  input could be gone before taskkill looked, taskkill answered "not there", and what the program had started was not ended.
- **A process number that another program was given since is not judged as the process that was read.** A frame or a web view of
  another process of a window is judged by the program that runs it, which is asked for after the read; the number of a process that
  had ended goes to the next program that starts, so the number of a program you had marked as never to be looked at could be judged
  as a program that is looked at, and what the read had of it stayed in the read. A process that started after the read began is
  left out of that read, with the notice that part of the window was left out.
- **A credential whose name is two words with a space between them is redacted.** `Set API key: ...`, `private key: ...`,
  `subscription key: ...` and `secret key: ...` went into the audit log, with the instruction of the task, as they were written: the
  words of a name were joined by a dash, an underscore or nothing, and a person writes a space. They may now be apart by any run of what
  is no letter and no digit, up to eight characters (a space, a tab, a line break, a dot, a slash, any of the dozens of dashes of Unicode,
  but no equals sign and no colon: those stand between a name and its value), and `signing key`, `encryption key`, `master key`,
  `auth key`, `account key`, `shared key`, `license key`, `product key`, `client key` and `consumer key` are names of credentials too.
  Not covered: a name that is split over the levels of a structure (`api:` and, under it, `key:`).
- **A password that is short, or that has a backslash in it, is redacted whole.** `password=4937` and the end of
  `password=FakePrefix\PrivateSuffix` went into the audit log: a value that was not in quotes was taken only if it had six characters, and
  it ended at its first backslash. A password (`password`, `passwd`, `passphrase`) has no least length now, and one that is not in quotes is
  taken to the space after it, whatever it has in it (a backslash, a comma, a semicolon, an ampersand, a quote, a bracket; a comma or a
  semicolon at its end is not a part of it), so that what is next to it with no space (`&user=bob` in an address) is hidden with it. The
  value of any other name (a key, a token, a secret) still has six characters at the least and ends at a space, a quote, a comma, a
  semicolon or an ampersand, but takes a backslash for a part of itself unless the backslash stands before a quote.
- **A secret that is longer than what was read of it is redacted whole.** A value in quotes was read for its closing quote as far as
  100,000 characters and ended there, a private key of more than 12,000 characters was taken as far as the 12,000th, and a quote that
  stands behind more than eight backslashes (JSON in four strings) was not read as a quote: what was left went into the audit log, where
  the cut to 200 characters could bring it into view. A value in quotes goes to its closing quote at any length and at any depth of
  strings in strings (when its quote is not closed, to the end of its line), and a private key to the end of its block, or to the end of
  the text when its end was cut off. The armour of a PGP key whose header has a version in it is redacted too, closed or not (a
  report of it that could not be reproduced is kept as a test).
- **The name of a credential has no length that ends the reading of it.** A name was read for forty characters before its word and forty
  after it, and a name that was longer was no name (`aaaa...password=...` with sixty letters before the word, or `password` with sixty
  characters after it): the value went into the log. The run of the characters that a name is made of is read as far as it goes, in a time
  that grows with the length of the text and not with its square.
- **A password of nothing but commas and semicolons, and one that begins with the word `[redacted]`, are redacted whole.** `password=;;;`
  was taken for no password (a comma or a semicolon that ends a password is left out of it, and nothing was left), and a password that
  begins with the word that the redaction writes in the place of a value (`password=[redacted]&...`) was taken for a value that was hidden
  already, so what came after the word stayed in the log unless it was made of the characters that a value is made of. A password is all
  of what has no space in it, and the marks that the redaction writes are told from that word by a character that no text holds, which is
  taken out of every text and off the marks when the redaction is done. A password that is the word and nothing but brackets, quotes,
  commas, semicolons, ampersands or backslashes after it is still taken for a mark that an earlier redaction left, and is shown.
- **Pointing at a control does not tell its name after the screen was taken back.** `highlight_control` told the model the name of the
  control after the mark was drawn and after the engine was asked whether you took over, with no look at the rules since: switching the
  screen off, or adding a rule for the program or the title of the window, in that time did not stop it. The rules are held once more as
  the last thing before the name is told, and the mark that was drawn stays until it goes away by itself.
- **Dragging a window does not change the order of its controls.** They were put in rows counted from the top of the screen, so two
  buttons a pixel apart fell in one row or in two depending on where the window stood, and a wait took the move of a window for a change
  of focus. The rows are counted from the top of the window.
- **An emergency stop reaches a screen engine whose programs could not all be ended.** After the end of a program's tree failed, Stop
  (and Settings > Guardian > **Stop now**) said "Nothing was running" and left no line in the audit log; it now counts those programs,
  writes that not all of it was cancelled, and ends them again behind the stop.
- **Words written beside an error of a model server are counted.** A frame that tells of an error and also holds words or calls was
  failed before they were counted, so the spending estimate of a server that gives no count of its own left them out; they are counted as
  written output now (they may be billed) and handed over to no one.
- **An answer with more than one choice is the first choice.** A compatible server that sends more than one choice though one was asked
  for had them read as one answer: two calls became one call with both arguments, two texts one text. The others are counted and never
  shown, run or put together with it.
- **Spending of a fraction of a microdollar adds up.** The running sum was rounded to a millionth of a dollar at every request, so ten
  thousand requests of a ten-millionth each were counted as nothing and a small monthly limit was never reached; the sum is kept to a
  picodollar.

## [1.1.1] - 2026-11-11

### Changed

- **Capture Studio's frame flows instead of boxing the picture in.** The four white L-shaped corner brackets that
  snapped in around the screenshot are gone. The picture now floats in a soft gradient glow whose colours drift around
  it like liquid light, with a thin glowing ring and a ribbon of light that flows once around the border while the
  preview opens. The corners are rounder (28 px) and nothing has a hard edge. With the preview open the app now uses
  about 5 % of one CPU core instead of 12.6-13 % (measured, GPU plus renderer): after the opening only transforms and
  opacity animate, where the old sweep repainted two large layers on every frame. With reduced motion the glow stands
  still, fully drawn. Settings > Capture Studio > Glow frame still switches it off for a plain border.

### Fixed

- Two README screenshots (the dictation pill and the natural-voice settings) had an unrelated chat notification in a
  corner, because they are photographed from the real screen. All screenshots were retaken, and the generator now
  checks for windows of other programs on top of its backdrop before and after every shot and retakes the picture (or
  fails with the program name, never a window title) instead of keeping one.

[1.1.1]: https://github.com/snowjug/Beekeeper/releases/tag/v1.1.1

## [1.1.0] - 2026-11-11

A Beekeeper that sounds human and understands your accent: an on-device natural voice, Whisper recognition,
Hindi and Hinglish, a new icon and a Samsung-style Capture Studio.

### Added

- **Natural voice.** Replies are spoken by [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) running on
  your PC (sherpa-onnx): ten voices, English and Hindi, speaking speed, sentence-by-sentence streaming so the first
  words start quickly. Windows voices remain as the fallback; ElevenLabs (your own key and voice ID) and Azure
  neural voices stay optional.
- **Whisper recognition** (small or base, on-device) replaces the small Vosk model as the default: Indian-accented
  English, Hindi and Hinglish with automatic language detection. Vosk stays as the light 40 MB option and for the
  wake word.
- **Model packs**: downloaded on demand from the first-run tour or Settings > Voice, resumable, verified against
  pinned SHA-256 sums, loaded when needed and released after three idle minutes (idle memory is unchanged).
- **Hindi and Hinglish commands.** Devanagari, Romanised and mixed sentences are understood by every command
  (410 corpus phrases, spelling-slip replays and 120 negative cases in the tests), and replies come back in Hindi.
- **Capture Studio** (`Alt+Shift+S`, tray, Settings, "take a screenshot"): a glowing gradient frame with corner
  brackets around the capture, **Photo assist** (extract the text, or find and blur sensitive information: e-mail
  addresses, phone, card and ID numbers, one-time codes, keys), **Set as wallpaper**, and a toolbar with **Edit**
  (crop, pen, highlighter, arrow, shapes, text, blur, undo/redo), **Pin to screen**, **Copy**, **Share** (copy as
  file, open with, e-mail, show in folder) and **Save** (`Pictures\Beekeeper` by default).
- **Pinned screenshots**: always-on-top copies you can drag, zoom with the wheel, make see-through with
  `Ctrl` + wheel or the slider, click through, copy, save and close.
- **Dictation anywhere** (`Alt+Shift+D`, or "start dictation"): speak in English, Hindi or both and the text is typed
  into the focused app, with spoken punctuation ("comma", "full stop", "new line", "पूर्ण विराम"), filler removal
  and hallucination filtering. Typing never goes into Beekeeper's own windows or an elevated app (the text is
  copied instead).
- **Daily briefing** ("good morning", "brief me": date, weather, today's reminders and timers, notes) and **repeat**
  ("say that again") commands, with Hindi equivalents.
- **New icon**: a bee in a honeycomb, with new tray glyphs (animated sound waves while listening), installer art
  and banner.
- Settings pages for **Voice** (language, recognition model, ten voices with previews, ElevenLabs), **Capture
  Studio** and **Dictation**; the first-run tour gained a **Language & voice** step.
- Circle to Search **Speak** reads the selection aloud with the natural voice.
- Two more rebindable global hotkeys (`Alt+Shift+S`, `Alt+Shift+D`) and tray entries for both.

### Changed

- New installs default to Whisper and the natural voice; until the packs are downloaded Beekeeper falls back to the
  1.0 engines and offers the download. People upgrading from 1.0 keep the engines they had and get a one-time hint in
  the bar that the new ones exist.
- "Take a screenshot" opens Capture Studio (turn "Open the preview" off in Settings > Capture Studio for the old quiet
  save).
- Brand names that Whisper mishears ("open crow" for Chrome) are recovered through alias phrases.
- The installer grew from 117 MB to 122 MB (the sherpa-onnx runtime); the portable build from 105 MB to 110 MB.

### Security

- Model downloads come from pinned URLs and revisions and are checked against SHA-256 sums before anything is
  extracted or loaded; the speech runtime runs in worker threads the main process owns and terminates.
- Capture Studio actions work only on pictures the session itself created, file paths are validated, and shares use
  `execFile` argument arrays.
- Dictation validates the focused window before typing and never types into protected or Beekeeper windows.

[1.1.0]: https://github.com/snowjug/Beekeeper/releases/tag/v1.1.0

## [1.0.0] - 2026-11-11

First public release.

### Added

- **Assistant bar** (`Ctrl+Shift+Space`): frameless glass bar that springs up on the display under the
  cursor, with text input, suggestion chips, stacked answer cards (copy / pin / open), history
  (Up arrow recall + searchable panel) and an animated orb with idle, listening, thinking, speaking
  and error states.
- **Voice**: offline speech recognition (Vosk) with live partial transcripts, end-of-speech
  detection, earcons, text-to-speech replies, push-to-talk, a screen-edge glow while listening and an
  optional **"Hey Beekeeper" wake word** (off by default, auto-pauses on battery saver).
- **29 voice and text commands**: open/close apps, web search, YouTube, websites, time and date,
  weather (7-day animated card), battery, system info, calculator, unit conversion, dictionary,
  timers, reminders, alarms, notes, "copy that", volume, brightness, screenshot, lock, Windows
  settings pages, recycle bin, shutdown/restart/sleep (always with confirmation and a 10 s cancel
  countdown), dark mode, Circle to Search, help, and cancel.
- **Circle to Search** (`Alt+Shift+C`): frozen, DPI-correct screenshot (taken in about 40 ms through GDI)
  of the display under the
  cursor, freehand glowing lasso that morphs into a resizable selection, tap-to-select a word,
  offline OCR (Tesseract), smart actions (links, e-mail, phone numbers, dates, math), image search,
  copy/save image and an optional "Ask about this" answer from Azure OpenAI vision.
- **Settings** (General, Voice, Hotkeys with conflict detection, Circle to Search, AI, Privacy,
  Updates, About) with instant, validated persistence and live application.
- **First-run onboarding**: welcome, microphone test, voice-model download, hotkeys and wake word,
  honey confetti.
- **System tray** with animated listening state, light/dark variants and the full menu; single
  instance lock; start with Windows.
- **Optional Azure**: Azure AI Speech (recognition and neural voices) and Azure OpenAI (streaming
  answers and vision), keys stored with Windows DPAPI.
- **Packaging and updates**: NSIS installer and portable executable, `electron-updater` (checks at
  start and every 6 hours, disabled for the portable build), GitHub Actions CI and release workflows.

### Security

- Context isolation, sandboxed renderers, strict per-window CSP, zod-validated IPC, `execFile`
  argument arrays only, blocked navigation and `window.open`, encrypted secrets, redacted logs.

[1.0.0]: https://github.com/snowjug/Beekeeper/releases/tag/v1.0.0
