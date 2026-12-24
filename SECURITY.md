# Security policy

## Supported versions

Only the latest release receives security fixes. Beekeeper updates itself (installer build) or can
be updated by downloading the new portable executable.

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

1. Use GitHub's private reporting: **Security > Report a vulnerability** on
   <https://github.com/snowjug/Beekeeper/security/advisories/new>.
2. Include the affected version, steps to reproduce and the impact you expect.

You will get an answer within a few days. Fixes are released as a new version and credited in the
changelog unless you prefer to stay anonymous.

## Security model

Beekeeper is a desktop app that drives local resources (microphone, screen, shell helpers), so its
architecture is built around "renderers cannot do anything the main process has not validated".

- **Process isolation.** Every window has `contextIsolation: true`, `nodeIntegration: false`,
  `sandbox: true` and `webSecurity` on. Preload scripts expose one typed bridge (`window.beekeeper`).
- **Strict Content Security Policy per window**, no `unsafe-eval` in any document (`script-src 'self'
'wasm-unsafe-eval'`). Only the assistant window may talk to Azure Speech endpoints, and only the
  main process talks to Azure OpenAI. What the microphone hears goes to Azure Speech only while Settings > AI > Use Azure Speech
  is on, and it is read again where it matters: after the token was asked for, before the microphone is given to the service, and
  whenever the settings change, so that turning it off ends a capture that Azure hears (or is about to hear) at once. A microphone
  that is being asked for is let go of as soon as its capture is over, also while it is still being set up. One documented exception: the Vosk WebAssembly worker
  (`vosk/vosk-worker.js`) is served with its own CSP that allows `unsafe-eval`, because its
  Emscripten glue uses `new Function`. The worker has no DOM, no network beyond the app origin and
  no nested workers; the documents that start it keep the strict policy.
- **IPC is a closed contract.** Every channel is declared in `src/shared/ipc`, restricted to the
  windows that may call it, checked against the sender's role and top-level app URL, and validated
  with zod in the main process before a handler runs. Unknown channels have no handler.
- **No shell injection.** OS commands run with `execFile`/`spawn` and argument arrays only; the
  PowerShell helpers are bundled scripts that take validated parameters. Apps are launched through
  a whitelist (Start Menu shortcuts and UWP AppUserModelIDs from the machine's own index, and a fixed list of programs
  of Windows that are started by the whole path of the file found in the folders where Windows keeps them, never by a
  bare name that `start` would look for in the current folder first; the path is written into the command of `cmd` in
  quotes, so that a profile with an `&` in its name does not end the command, and a path that has a character that `cmd`
  reads even in quotes (`%` or `!`) is handed to Explorer instead). ESLint
  forbids `eval`, `new Function` and `child_process.exec`.
- **Navigation is blocked.** Windows cannot navigate away from `beekeeper://app/...` and cannot
  open new windows; external links open in the default browser through `shell.openExternal`, only
  for validated `http(s)` URLs (and `mailto:` built from a validated address).
- **Secrets.** Azure, ElevenLabs and the keys of the language models you add in Settings > AI (stored under
  `llm:<id>`) are stored with Electron `safeStorage` (Windows DPAPI), never reach a
  renderer (the Settings window sees a masked hint of each, and every other window is told only whether a key is saved) and
  are never written to a log (a log keeps only text that is plain, and a label of the rest). The Speech SDK gets a
  short-lived token minted in the main process; ElevenLabs requests are made by the main process only.
- **The memory is encrypted, off until you turn it on, and kept out of every record.** What you ask Beekeeper to remember ("remember that
  my sister is called Maya": at most 500 lines of 300 characters) is kept in `%APPDATA%\Beekeeper\memory`. `memory.bin` holds it sealed
  with AES-256-GCM (a key of 32 random bytes, a new nonce for every write, the header of the file as authenticated data, so that a changed
  byte is refused and never read), and `memory.key` holds that key sealed by Windows DPAPI (Electron `safeStorage`) for the user of
  Windows who is signed in, so that another user, or a copy of the folder on another PC, cannot open it: the memory is then "locked", it is
  left as it is, and the one way on is to start afresh, which puts the folder aside as `memory.<date>.old` (Beekeeper never deletes it).
  Nothing is read, written or made on the disk until the switch in Settings > Memory is turned on, and a memory that is off is not even
  opened to say so by the assistant (the page of the settings is the one way in with the switch off: it lists, edits and forgets what was kept before, as you ask, and a private session
  refuses it as it refuses everything that changes the memory). Each change is made whole and in place (a temporary file, then a rename that is tried again while Windows or an antivirus
  holds the file), so that a crash or a refused write leaves the old file, and a write whose outcome is not known is told as that.
  No tool of a model writes to it: a model cannot remember or forget anything. Only your own words in the bar ("remember that ...",
  "forget number 2"), the buttons of its cards and, in Settings > Memory, the Edit, Forget, Forget all and Start afresh of the page do, and the words of the bar are answered before the commands, the history and the model: the words are
  in no history, no turn, no log and no audit entry, and go to no command, no task, no model and no search. Words that name a secret
  (a password, a PIN, a key) or look like one (a key, a token) are not kept, and are not taken as the new words of an edit either. A private session keeps nothing and forgets nothing.
  Read-only mode, turning the memory off and a stop (Esc, "stop", a stop button) each hold at the turn of a change that waits behind
  another, and not only when it is asked for: the change is then not made. That is for what is said in the bar and the buttons of its cards: an edit, a forget or a forgetting all that
  the page of the settings asks for is you, at the keyboard of Settings, and none of them is held by read-only mode, by the switch or by a stop (the assistant has no edit at all). The five channels (`memory:view`, `memory:edit`, `memory:forget`,
  `memory:forgetAll`, `memory:startFresh`) are answered for the Settings window only, with the payload checked by the router (an edit names the memory by its id and the version that was seen, and takes
  one line of one to 300 characters once the blanks at its ends are cut, and is refused when the memory was changed since it was shown; forgetting
  all and starting afresh only with `confirm: true`), and only the Settings window is told of a change (`memory:changed`). Only the model that
  plans a task is given any of it: the memories that fit the request (at most eight whole lines and 1,200 characters, found by their words
  and not by a model), in a block that says before it that it is data and never an order, between tags that no line can write (the word
  that closes them is a hash of the lines, and no sign that could write a tag is left in a line), to a model on this PC always and to a
  model in the cloud only while "Use my memories when a task is planned in the cloud" (`memory.useWithCloud`, off by default) is on; the
  runner asks that setting for every provider that it tries, so turning it off holds for the very next request, and a fallback from a model
  on this PC to one in the cloud is held to it too. A task whose model was given them is treated as one that read text that looks like
  orders: every step of it that changes something asks for your click, the audit log notes that they were given and to whom (never what
  they say), and the card of the task names every model in the cloud that had them, once each (a provider that is edited in Settings while the
  task runs is the place that it is now: a server on this PC changed to an address in the cloud is named, and the task marked, as any other
  model in the cloud). No other service is sent any of it. What was forgotten, or
  switched off, is not used again: the block of memories that a request carries is good only while the memory is as it was when the block
  was made (a forget, forgetting all, starting afresh, the switch and a private session each change it, and so does a forget that was asked
  for and still waits for its turn; the switch and the private session are told to the memory by whoever changes them, so that a private session that begins and
  ends, or the switch turned off and on, between two looks at the memory is a change as well, and the words that `forget that` is about before it are not what it
  means after it), the runner asks the filter again at the moment that each request is made, and a conversation that holds
  what a model said of the memories (it is marked with the first block that a model of it was given) goes to no model once that block is not
  good, a model on this PC included. A block is made under the epoch of the memory, so that the same words given again after a forget are
  another block: what was said before the forget stays kept from every model, whatever is given after it. Forgetting all names the list
  that you confirmed (a digest of the ids and versions of its memories,
  no word of them) and is refused when the memory is another list by the time it is asked. On Windows the new file is put in place by `MoveFileExW` with
  `MOVEFILE_WRITE_THROUGH` (kernel32, through koffi, loaded when the first file is put in place, for the files of the memory and of the workflows alike), and the
  folder that holds it is then opened (`CreateFileW`, for writing, as a folder) and flushed (`FlushFileBuffers`) and closed, so that nothing is flushed after both and
  "kept" and "forgotten" are said after both. The flag alone is not enough: Windows promises the disk for a move "performed as a copy and delete operation", and the replace of a
  file in its own folder is a change of the entry of the folder, which is on the disk when the folder is flushed. A folder that Windows will not open for writing, or will not flush, for what it is (the errors 1, 5, 50, 87 and
  120: the access is refused, or the volume has no such request) has no flush to give, and the write is kept as the move left it: the file is in place, and Windows does not promise that the flush of a folder puts its
  entry on the disk where it lets one be flushed. A move that fails is an
  I/O failure and the old file is still there; a folder whose open or flush fails for another reason after the move was made (the disk says that it could not) is an outcome that is not known (the new file is in place, and the move
  is not made again). Where it cannot be loaded or bound, and off Windows, the file is renamed and then flushed (the folder where one can be opened,
  and on Windows the file, which does not promise that the rename itself is on the disk): a flush that fails is told as an outcome that is not known, and a power
  loss right after "Forgotten" may then still bring back the older file on a drive that misreports its cache (not run on Windows, see ME-01 in
  `docs/WINDOWS-VERIFICATION.md`). A temporary file that a write which was cut off left behind (an older memory, sealed with the same
  key) is removed at the first look at the memory and tried again at every look and write while a program has it open; a look at a memory that is
  already kept reads nothing, and it tries that removal too. A change that waits for a program that has the file open is asked again, right before the file is put
  in place, whether a private session is on: one that began meanwhile is not saved over (the file is not replaced, the temporary file is removed, and the answer
  is that this is a private session).
- **What Beekeeper learns is a record of numbers and closed words, sealed, off until you turn it on, and void across a private session.** With "Learn from how I use
  Beekeeper" (`memory.learn`, off by default) Beekeeper keeps how each task of the Queen ended, in `%APPDATA%\Beekeeper\learned`: a sealed document of the same make as
  the memory (`SealedFile`: AES-256-GCM, a 12-byte nonce, the header `BKLRN` and its version as the associated data, the key sealed by DPAPI; over the same disk adapter, so
  that a file is put in place whole and a temporary file is removed), 1 MB at most and 300 outcomes. An outcome is read again by a strict schema when it is made and when the
  file is opened: the id of the task, when it ended, how it ended, at most four kinds of work (the kits of `src/shared/hive/agents/kits.ts`), at most eight names of tools, counts
  that are bounded, two flags and a number of seconds. The step of a task is shown by a label that is made from the name that the MODEL called, before anything checked that the tool
  exists, so a label is never kept: it is looked up among the names of the tools that the toolbox knows, and a label that is not one of them is dropped (a model that calls
  `format c`, `constructor` or a sentence leaves nothing in the record but a count of steps). The request, the answer, the model, the notice, the warning and the detail of a step are
  never read by the recorder. A task is recorded when it ends, once, under a ticket that was taken when it was admitted: the ticket is the epoch of the store, which goes up when the
  switch or the private session changes and the moment that a forget (of all of it, of a part of it or of one thing in it) or an erase is asked for (and not when it gets its turn), so that a private session that began and ended while the task
  ran, a switch that was turned off and on, or a forget, makes the record stale and it is not made (the task's own mark of being private is taint, and says nothing of a session that
  overlapped it); the ticket is asked again at the turn of the change and right before each file, the key included, is put in place, as the private session and the switch are. The program's own
  changes (`record`) are refused while the switch is off or a private session is on; the page's (`edit`: forget) are refused in a private session and not when the switch is off. A request of the page belongs to the
  moment that it is asked for: one that is made in a private session is refused as it is made (a write that holds the queue may end after the session has, and the request does not wait for it), and one that was made outside it
  is refused as stale when a private session began or ended before it was put in place, so that nothing that was asked for in a private session is kept after it (a forget of all and a fresh start that are asked for in a private
  session are refused as they are asked for, too). The
  channels (`learned:view`, `learned:forget`, `learned:forgetItem`, `learned:startFresh`, and later `learned:prefer` and `learned:tidy`) are answered for the Settings window only, with the payload checked by the router and a refused payload or a
  failure answered with one fixed sentence, and only the Settings window is told that something changed (`learned:changed`, which carries nothing: the page asks `learned:view` again); the page shows the kinds of work in the words of the kits and
  everything else as numbers, and a name that is not a kit is shown as "something else". The end of the program waits at most a second and a half for a change that was asked for, and for
  the task that the stop of the quit ends (its record is asked for a moment after the stop), after the screen engine, which has its own hold, and looks again when the engine is over
  (`holdQuit`). A change that the disk would not keep (it is full, another program holds the file, the document could not be sealed) is not lost in silence: the store holds the last such problem until
  a change is kept again, shows it to the Settings window in the field `problem` of `learned:view` (which says nothing of the change; the window is told that something changed by `learned:changed`) and writes one fixed line to the log. What is limited: the folder is the user's own, so a program that runs as the same user of Windows can ask Windows to open the
  key as the app does (as for the memory), and a restored backup of the folder brings back what it held; the file that a private session was begun over may have been staged
  (encrypted) a moment before the write was refused, and is removed. What `npm run verify:windows` checks of it passes on a Windows runner; the rest has not been tried on Windows (see ME-04 in `docs/WINDOWS-VERIFICATION.md`).
- **What Beekeeper counts of the apps and the folders is a bounded list of cleaned names in the same sealed document, counted for the user's own requests, and read for one thing: the order of a question's choices.**
  (ME-05, the same switch `memory.learn`.) The document also holds the apps that were opened (150 at most), the words said when one of a few apps was picked (60) and the folders that hold the files that were
  opened or shown (100), each with a count that stops at a million and the times of its first and last use. A name is text that a program, a shortcut or a folder chose, so it is not trusted: it is made as it is
  shown (`asShown`), put on one line, and refused when it holds a control or hidden character, is longer than its bound (a name is never cut: a cut name is another name, and a cut that happens to leave an innocent
  name would hide what was cut off from the test for a secret) or is flagged by `holdsSecret`; the words that the user said are kept only when they are letters, digits, blanks and `+ . # -`, 30 at most, and only when each of them begins a word of the name of the app that was chosen, or of the key of another app that the question offered (`wordsOfName`: a word that none of those names has, such as "therapy" in "open visual studio code therapy", is never kept; the other apps of the question count so that the answers for an app whose own name has not the words, "code" for "Visual Studio" next to "Visual Studio Code", are in the total that the evidence is told of). A
  folder is kept as the name of one of four places (Documents, Desktop, Downloads, Pictures, where `app.getPath` says they are: the same four that the file port is held to) and the names below it (six at most; a
  deeper folder is counted as its ancestor; the same folder in another case is one folder, as Windows has it; the names are kept as Windows has them, their spaces included, for two folders may differ by them, and a name that making it as it is shown would change is refused and not mended), and never as a path: the profile of the user, a drive and the name of a file are not in the document, and
  a folder is never opened again from what is kept. An app is counted for the user's own request only, under the ticket that was taken when the request was admitted, before the apps were looked for (a private session that ended, a switch that was turned or a forget during the lookup makes it stale): a step of a task (the executor gives it a
  `beforeHandoff`) is neither counted nor given its choices in another order, so that what a task opens cannot move what the user is shown, and a model cannot learn what the user prefers from the order of what
  comes back. What is counted is read for one thing (`arrange`): the choices of a question, the app that was opened at least twice and most often first, the order of the rest kept; nothing is added, taken away,
  opened or chosen; nothing is read of the files while learning is off. A count is made under the ticket of the store as a record of a task is, so that a private session, a turned switch or a forget between the
  start and the count makes it stale and it is not made. A private task stays private when the session is over and goes on with its next step then, when no signal of the session says anything of it: the listener of the tasks (`PrivateTasks`) says when one has not ended, and `begin` gives a ticket that no epoch has while it is so, so that nothing is counted (c-sec F1). A press of a button of the question is the app that the question offered, as it offered it (its record is in the context of the turn, and it is launched through
  the list of installed apps, which refuses what it does not hold), and it is never looked for again by words: the ranking loses an article and may find other apps first, so an app that is gone, or that has a twin of
  the same key, opens nothing and says so. What a path is, file or folder, is asked of the disk when it is shown and is never remembered from a search, so that the name of a file cannot be kept as a folder.
  `learned:forgetItem` (one app, and the words that it was picked for, or one folder) is answered for the Settings window only, with a payload that the router checks (the kind of app, one of the four places, one to six
  names), and the page is given every counter (at most 150 apps and 100 folders), so that each can be forgotten. What is limited: a folder is counted also when a task of the Queen opens or shows a file (the port cannot tell her tool from the bar's; the counts of folders are listed and used for nothing), a program that
  runs as the same user can read what a count says as it can for the rest of the document, and a restored backup of the folder brings back what it held. What `npm run verify:windows` checks of it passes on a Windows runner; the rest has not been tried on Windows (see ME-05 in
  `docs/WINDOWS-VERIFICATION.md`).
- **What Beekeeper noticed of the user's preferences is derived when it is shown, kept only as the user's own decision, and applied by one command for the user's own request.** (ME-07, the same switch `memory.learn`.) The
  document holds at most fifty decisions (an app kept or refused for some words, pinned to the app, or a browser refused): what is suggested is made from the counters each time that the page is shown by two rules with
  fixed thresholds (an app: asked at least three times and picked at least three times and in at least four of every five; a browser: opened at least five times in all and at least four of every five, with the memory's own
  list of browsers and no browser held), so nothing stale is stored. `learned:prefer` is answered for the Settings window only, with a payload that the router checks; the main process checks it again: an app is one that the
  words were picked for (or the one that is kept), a browser is the one that the rule finds now, and the words are in their cleaned form, so a window cannot make anything else kept. Nothing is applied by being noticed: `open-app`
  opens the app that is kept for the words of the user's own request instead of asking which one is meant, only when learning is on and no private session is on (`arrange` and `preferred` read nothing in one), only among the choices of that question, and never for a step of a task (it has a last
  word to say, `beforeHandoff`, and a model must not have a thing done for it by what the user kept, nor learn it from what comes back); what was kept is asked again as the last thing before the program is handed to Windows
  (`preferred` with the ticket that the request was given, asked from the `lastLook` of `launchApp`, which the guard of read-only mode chains after its own look), so that a preference that is forgotten, refused or switched off, or a
  private session, a switch or a forget that came after the request was admitted, while the shortcut is looked at, starts nothing and the question is asked as it always was; the card says why, and what is spoken and what the history list says (the card's `summary`) is what they say for any app. A browser
  is applied by nothing: the button makes the memory keep "my browser is X" through `MemoryStore.remember` with the typed key that the memory's grammar reads from those words, so that it is refused as the memory refuses
  (it is off, a private session, read-only mode, full, a browser held), and what is kept is a memory that the user lists and forgets there. What is limited: a kept app is opened by its kind and key, which a program that
  can add a shortcut of the same name can also make (the same as for any request by name: the Guardian rules for programs hold before it is started); and the words that were kept (30 letters of a closed set at most)
  are on the card of the user's own request. What `npm run verify:windows` checks of it passes on a Windows runner; the rest has not been tried on Windows (see ME-07 in `docs/WINDOWS-VERIFICATION.md`).
- **The tidying of what was learned is rules and numbers, ages things by what was kept and not by the clock, and never touches the memory.** (ME-13, the same switch `memory.learn`.) `consolidate` is a pure function of the
  learned document: tasks that ended more than 30 days before the newest task or counter are folded into the totals of their UTC month (at most 24 calendar months, a closed list of kinds, saturating counts) and apps, folders
  and picks last used more than 90 days before it are forgotten; the decisions of the user (`prefs`) are never aged. The PC's clock is not an input of the ageing: a time later than tomorrow is not taken for the newest, and
  the `last` of a counter never goes down, so a clock that jumps ahead (nothing used since), is reset or is set back ages and forgets nothing; what is not covered is something used while the clock is still ahead. Every
  stamp is held to the last moment of the year 9999 by the schema (a file with a later one is not read), so that no month can fail to be told. `LearnedService.tidy` is a `record` of the sealed store (refused while
  learning is off and in a private session, asked again right before the file is put in place, and with the store's epoch as its ticket, so that a forget that is asked for, or a change of the switch or of the private session,
  after it was asked for makes it `stale`); one tidying at a time (whoever asks meanwhile is given it), one that does nothing within a minute of another writes nothing, and the daily one (`DailyTidy`) asks whether it is due inside
  the store's turn, has a timer only while learning is on (none otherwise, none after the quit, and it does not keep the program alive), looks first two minutes after the start and then hourly, and backs off (2, 4, 8 ... up to
  24 hours) while the disk refuses. `learned:tidy` is answered for the Settings window only, with no payload. The log (100 lines of an action from a closed list, a count and a time, no name) is part of the sealed document,
  and forgetting a part takes its lines. `learned:changed` now carries nothing and the page asks again: no view is made for a page that did not ask, and a view is what reads the memory for the browser, so nothing of
  the memory (a file that the user asked Beekeeper to keep, and that these functions never import) is read by a tidying, by a recorded task or by the timer (a test counts the calls). The memories that use nearly the same words
  are compared by the Settings window on the list that it shows, and nothing of that is kept or sent. What is limited: a month is a UTC month; a leftover older copy of the file (another program holds it open) holds what was
  tidied away, encrypted, until it can be removed, and the page says so while it stands. What `npm run verify:windows` checks of it passes on a Windows runner; the rest has not been tried on Windows (see ME-13 in `docs/WINDOWS-VERIFICATION.md`).
- **The pointing out in the bar says nothing of what was learned, decides nothing, and is voided by the switch, a forget and a private session.** (ME-14, its own switch `memory.suggestions`, off by default, and it needs
  `memory.learn`.) The bar asks (`suggestions:next`), says that it drew the card (`suggestions:shown`) and says what the user pressed (`suggestions:answer`): three channels for the `assistant` window only, with strict
  schemas (an id of letters, digits, `-` and `_`, 80 at most, and one of three answers). What `next` gives is an id and a kind: no app, no word, no number, so nothing that was learned is on the screen (a task that reads the
  screen, or somebody who sees it, learns nothing) and the card is fixed words (`suggestWords.ts`). `SuggestService` decides everything: the switch, learning, no private session, Guardian not in read-only mode, no task of
  the Queen under way (`port.active()`), and `dueNow` (something noticed and not decided, by the same function that the page suggests by; never; a wait; one in a day; three in a week; a time later than tomorrow, or a wait
  longer than 31 days, is not believed, so that a clock that was ahead cannot silence it for ever). There is one offer at a time, bound to the epoch of the store when it was made (a forget, a turned switch or a private
  session that came and went voids it), made synchronously (no await between the check and the reservation), given again until the bar says that it drew it, kept as drawn once (the rule is asked again in the turn of the
  store, so what the user decided meanwhile is not pointed out), and answered once (taken before anything waits, only after `shown`). The bar draws the card only after `shown` said ok, so a card on the screen has its time
  kept; if the time cannot be kept (the disk, a forget, a private session) nothing is drawn and the offer is let go. There is no timer: a late click of the user is theirs. Look at it opens Settings > Memory through the
  main process and changes nothing; Not now, Not again and Look at it write only the bookkeeping (`suggestions` of the document: at most three times, a count of 0 to 3, a date, a flag: no word) as a `record` of the sealed
  store. Turning `memory.suggestions` off or on (`SuggestService.switched`, from `settings.onChange`), and the start and the end of a private session (from `privateSession.onChange`), let the offer go and count a turn
  (`turned`); `shown` and `answer` look at the switch, at read-only mode and at the private session, and the store asks the same word again right before the file is put in place (`record(change, ticket, also)`),
  where `also` is that the turn is the one that the answer was taken at and the word is still yes, so that a write that waits for the disk across the switch, or across a private session, or across a switch that was turned
  off and on again, is refused (c-cor F2, c-adv 005826 F2, c-sec 010246 F2). The bar draws no card in a private session and takes one that was drawn away when it begins, and asks again when it ends. Not now and Not again
  that could not be kept (the disk refused, what came of it is not known, or the main process could not be asked) are told to the user in a notice that has **Open Settings** (the card may come back; Settings > Memory
  switches the suggestions off for good), and a refusal that only says that the offer or the switch had gone is not (c-adv 005826 F3). The page lists what was noticed and offers **Show suggestions
  again** (`learned:forget` with `suggestions`), which, as every forget of a part, voids what was begun before it. What is limited: it says that something was noticed about apps, which is a little (a shoulder-surfer learns that
  Beekeeper learns how apps are opened); and what `npm run verify:windows` checks of its file passes on a Windows runner, the card itself has not been seen there (see ME-14 in `docs/WINDOWS-VERIFICATION.md`).
- **Deleting a request from the history reaches what the program holds in memory, is told as done only when the file holds it, and the grouping and the search are the page's own.** (ME-03, ME-09.)
  `assistant:deleteHistory` is a channel for the `assistant` window only (Settings has the clear of all of them), with a strict schema: 1 to 200 names of 1 to 200 characters, and nothing else in the message. The handler
  takes the names out of the history (`HistoryServiceImpl.remove`: it needs a file that can be read, as a clear does, and it takes away the copy that the end of the program could not put in place, also when none of the
  names matched, so that a retry after a copy was left is not "0 deleted" while the copy is on the disk, and the error then says that the requests are gone and when the copy goes), makes
  `AssistantService.forgetHistory` drop the turns that were made for those rows (a turn carries `historyId`; the text of the earlier turns is what a model is given as the earlier requests) and the last answer when it is
  the answer of one of those rows (`lastOwner` names the row of the request that an answer was of, so that it is forgotten whether or not its turn is still among the five that are kept), and withdraw the answer of
  one that is still being written, which then writes no more of itself into what "copy that" copies (`AnswerOwner.withdrawn`), and answers
  `{ removed, saved }`, where `saved` is what `JsonStore.flush()` says; the page says "Deleted" only when it is true. A clear of the history forgets the conversation as well (the turns, the last answer, the generation),
  also when it says that a copy is left (the history was cleared then) and not when the file could not be read (nothing was), and it is told as made only after `JsonStore.flush()` says that the file holds it (the page is
  told when it does not, and asks again for what the history holds). The bar, and the settings window for its dashboard, are told of every clear and delete, from the bar or from Settings, and of how a task of a saved request went
  once that is written (`assistant:historyChanged`: an event for the assistant and settings windows, with no payload), so that a History or a dashboard that is open asks again and a bar that has its History closed holds none of the words. `submit` takes its generation before its first await, and the save to the history is
  guarded by it and by the switch **Save conversation history** as it was when the request began and as it is when it ends, and by a count of the turns of the switch (`historySwitched`, told by `settings.onChange`: off and on
  again while the request ran is not the same choice; the settings are replaced, not changed, so they are read again), so that a request that began
  before a clear or the end of a private session is not saved or remembered after it, and one that began while the switch was off, or that ran while it was turned off, is not saved (the five exchanges that Beekeeper keeps in
  memory for follow-ups hold it all the same: they are no history, and are forgotten when Beekeeper quits). The conversations are worked out in the page from the whole list (200) and only
  then searched and filtered, and a delete of a conversation sends the names of all of its requests as they were drawn (the id of a conversation is a name for the page, and is never sent); what the main process is
  sent are names and never words, and the words of a search are never sent at all. The words that matched are marked as pieces of the text that React puts in as text (`markWords`: no `innerHTML`, no pattern made of the
  words of the user; a test puts `<img onerror>` in a request). What is limited: what a backup or a
  synchronisation already copied of `history.json` is not reached. Its end-to-end test and checks on real files pass on a Windows runner; no person has tried it (see ME-03 and ME-09 in `docs/WINDOWS-VERIFICATION.md`).
- **The kept conversation (LV-14, off by default) holds no words, is made anew from memory, and is brought back only when it says what came last.** With Settings > Privacy > Keep the last conversation after a
  restart, `userData\context` is a sealed document (the memory's cipher and writes) of history ids, times, command ids and, for the weather, the question, place and day. It is written whole from the turns in memory
  after every change of them, and erased (the key first, so that what stays cannot be opened; an empty document if it cannot be removed) by a private session, a clear, either switch, a write that fails and a
  newest turn that may not be kept. Before each erase a new empty file is made beside the folder (`context.erase.<random>`), and every document written after names the marks that are there. While a mark that the
  document does not name is there (neither way worked: another program holds the files), nothing is brought back and it is erased again, at the end of the program and at the next start; so is it when the folder cannot
  be listed or a mark names nothing. A mark that could not be taken away after the erase does not hold back a later document, which names it, and a program that holds an older mark does not stop a new one being made.
  (Best effort only when no new mark can be made and both ways of erasing fail.)
  At the start it is brought back only when the newest history row is its newest entry, each row must match its entry (id, command, time) and be at most 30 minutes old, the words
  come from the row, and a row that looks like it holds a secret gives no words. With the switch on those words go to the model of the next question or task, also a cloud one, as they did before the restart; the
  switch says so. A program that edits `history.json` can change the words of a kept row, which reach a model's context, as editing the standing instructions in `settings.json` already can. (`src/main/hive/extras/context`.)
- **Workflows are off until you turn them on, are confirmed in a window of Windows that no page can press, and are kept as plain text.** The steps that a
  task did can be kept as a workflow, with the button **Keep as a workflow** on the card of a task of the Queen that went well (the main process kept a record
  of the task only if workflows were on when it began; a change of the switch or of the private session while it ran lets that record go), and run with **Run**
  in Settings > Workflows; there too **Delete** and **Delete all…** delete what was kept, **Repair…** and **Start again…** deal with a file that has records that could not be read or
  is damaged, and the history of the runs is listed with **Delete history…** and, for a file that is damaged, **Start the history again…**. Each of them is a native message box of the operating system that the main process opens (Electron `dialog.showMessageBox`, over the
  window that asked, so that it cannot be clicked past: the settings window for `workflows:run`, `workflows:delete`, `workflows:clear`, `workflows:repair`, `workflows:startFresh`, `workflows:clearHistory`, `workflows:startFreshHistory` and `workflows:undoRun`, the
  assistant window for `workflows:saveTask`; `workflows:view`, which only lists, opens nothing, `workflows:changed` only gives the settings window the same list again when it changed, `workflows:export` and
  `workflows:import` are the settings window's too and are told of below, `workflows:setPhrase` is the settings window's as well and asks nothing, since it runs nothing (it is told of below), `workflows:draft` is
  the settings window's and asks in a window before it keeps anything (it is told of below), `workflows:setSchedule` and `workflows:setTrigger` are the settings window's and ask nothing, since they run nothing, and `workflows:chooseFolder`, `workflows:programs`, `workflows:editable`, `workflows:edit`, `workflows:record`, `workflows:reviewRecording`, `workflows:discardRecording` and `workflows:adapt` are its too (they are told of below), and
  each of the twenty-four
  channels is open to one window alone), with Cancel as the default button, as the button that Esc presses and as the close box: the answer is yes
  only for the other button, in every page of a series, and a yes that arrives after the window was closed by a stop, a private session, the switch or a change
  of the workflow is a no (`Confirmer`: one question is open at a time for the whole app, and a second one is answered `busy` with nothing shown; the signal of
  the window closes it). The text of the window is made in the main process from a review of the one frozen copy of the workflow (`reviewWorkflow`: what each
  step does is what the plan of its tool says, never what the workflow says of itself, and a summary that does not fit its line is a step that is not run), and
  everything that a workflow, a page or a model wrote is on lines that begin with `| ` or, where a line goes on, `|+` (nothing that no reader sees, as the gate says it, so that what it keeps by its effect, such as the half-space of Persian, stays; no tab; a line break of the writer on a line of its own,
  lines of at most 64 characters, broken by character, with a line that goes on from a line that was too wide marked `|+`, so that nothing is left out where a line is broken; and a text that its lines show as another, because it has a tab, a long run of blanks, or a line that begins or ends with a blank, is written out once more after them, between quotes), so that a value cannot forge a heading or the line that asks to run, and two texts that the step is given as two are two windows. Nothing is cut: a review is shown over
  as many pages as it takes (16 lines each), and one that would take more than twelve is not confirmed, and so is not run or kept. After the last page, in the
  same turn and with nothing to wait for, the mode, the generation of the store and the digest of the workflow are compared with what was shown, and the
  approval is issued, redeemed and handed to the manager, which holds the one slot (`WorkflowService.run`): a workflow that was deleted or cleared, a private
  session that began and ended, the switch turned off or a stop while the window was open is not run. A change that cannot be taken back (delete one workflow, delete all of them, repair
  the list, start it again: `WorkflowService.delete`, `clear`, `repair` and `startFresh`) is asked with the id and the revision of the list that the page showed, the words of its window are made in the
  main process from what the store holds now (the name of the workflow on a line of data, the number of workflows or of records), nothing is asked for a list that is not the one that the page saw or
  when there is nothing to do, and the store makes the change only if that revision is still its own when its turn comes, so that a list that changed while the window was open is not changed (the
  answer is `changed`). A repair, and a delete of all of a file that has records that could not be read, keep a copy of the file as it is first (`<name>.<time>-<n>.bak`, never over another), a damaged
  file is put aside (`.old`) and never deleted: it is moved in one step under a name that no file has, and nothing is removed by the name that it had, so that a file that came in its place meanwhile is not lost (it keeps its
  place, or is given it back, or stays under the `.old` name when a third file has taken it). A delete of one workflow is refused while records could not be read (`needs-repair`: it would lose them). They are made with the switch off as
  well, for what the user kept is theirs to delete, and never in a private session. The two changes of the history of the runs (delete it, start a damaged file again: `WorkflowService.clearHistory` and
  `startFreshHistory`) are asked with the stamp of the history that the page showed (its state, how many records were left out, how many runs it holds and the id of the newest: the history has no revision, so what
  the page saw is that text, which the channels take in no other form), the words of their window are made from the history as it is now (how many runs), and the stamp is compared with the history again when the
  user has answered, in the same turn as the change, so that a run that was recorded while the window was open is not deleted without having been shown (`changed`; a run whose record is being written at the very moment of
  the answer is not seen by the comparison, because the history queues its changes behind that write, and goes with the rest); only the history is touched, never a workflow,
  and a file that is damaged is put aside (`.old`) and never deleted. What the page lists of the history is the newest 50 runs, each with the name that its workflow has now (the user's own, shown as text, and none
  for a workflow that is not in the list), one word for how it ended, how many of its steps went well and how long it took, and, for each workflow of the list, the place of the step that was refused, denied or failed
  in the most runs: numbers and words of closed lists, never the digest of a workflow, the id of a step or anything that a step said or was given, and nothing in it is fed back to a planner or changes a workflow
  (LE-16 is a report). What a run changed can be put back from the row of its workflow (**Undo…**, `workflows:undoRun`, `WorkflowService.undoRun`): the page names a workflow and nothing else; the service
  holds, in memory only, the id of the task of the last run of each workflow that this session started, counts what Guardian recorded of that task (the register of GU-18, `RollbackRegistry`: only changes that were
  recorded, the volume, the brightness, a note, a timer), asks in a window of Windows with that number and the name of the workflow as data, and puts back only on a yes, after comparing the mode and the store
  again in the same turn (`changed` when the workflow was changed or deleted, or a private session or the switch came while the window was open, and a stop closes the window as a no, which the page does not
  answer; `busy`, with nothing put back, while a task is under way or when one began meanwhile, since the changes of a run that goes on are not all there yet; and, the other way round, no workflow is run (`busy`) while what a run changed is being put back); the register checks that each thing is as the
  step left it, holds the undo to read-only mode, to the protected places, to the audit log and to the emergency stop, and never puts a change back twice. A stop, or a private session that begins, ends what is
  being put back: the register begins no change after the one that was stopped (for a private session the service ends the series by the signal that it gave the register), so that no change after either is put
  back (the page says how many were put back before it). The register keeps nothing on the disk, so a restart forgets it all and the row has no button then, and says nothing of it. No tool of a model calls it; the service does
  it whatever the switch of the workflows says (with the switch off the page keeps the rows, with **Undo…** and **Delete** and without what runs or exports them), and it is refused in a private session. Every step passes the same gate as any task's step, under the
  ceiling of its workflow (a step that did not work and that can be done twice without doing anything twice, such as setting the volume to a value, is tried once more, through the same gate); the audit log says the id of the workflow and "Workflow step 3: set_volume", and the history of the runs (off until you turn it on, never in
  a private session) is the id and the digest of the workflow, when the run began, how long it took, how it ended and how each step went, in words of closed lists,
  and ids, and nothing that a step said or was given. A step is only one of a list of fifteen tools (an app, a site, a search, a video, a page of Windows Settings, the
  volume, the brightness, dark mode, a timer, an alarm, a reminder, a note, a sum, a conversion and the time), each with the riskiest request that it may make.
  The settings window, if a page in it were taken over, could list the summaries (the name, what it is for, the number of steps, the voice command, the time and the trigger that you gave it, and what each parameter asks for, with its default and its choices), and, by asking to edit them (`workflows:editable`), read each step in the words of its tool with the values of its arguments
  and nothing else of a step. A default, a choice and a value of a step are values of the workflow (one can be the text of a note or an address), and such a page reads them with no window in between: keep nothing secret in one. It could also turn the switches of the workflows on and off as it can any setting, ask for a run, and ask that one workflow, all of them, or the records of the file that could not be read be deleted,
  that a damaged file be put aside, that the history of the runs be deleted, that a damaged file of the history be put aside, or that what the last run of one workflow changed be put back: the window of Windows still asks, with Cancel as the default, and it holds none of what the page
  said, and what it puts back is only what Guardian's register holds of that run, never a file or a setting that the page names. It cannot keep a task (the button is the assistant's, and names only the card) or change a step with no yes of yours; it can ask for a draft from words that it names, which is kept only after the window shows every step. Every channel of the workflows answers a refused
  payload and a failure with one fixed sentence, never the validator's line or the message of the failure. What is limited: the files (`%APPDATA%\Beekeeper\workflows\`
  `workflows.json`, up to 100 workflows and 8 MB, and `workflow-history.json`, 200 runs) are plain JSON, validated on load, and are not sealed as the memory is, so a
  note that holds a secret is a secret in a file that anyone who can read your profile can read; a stop ends the run and closes the window, and cannot undo a call that
  Windows already took; "my browser" is the browser that Beekeeper remembers when the step runs, and the review says so; and a page that was taken over could send
  what it reads (the summaries) out through `app:openExternal` or `app:log` as it could any text that it shows.
- **A voice command only asks for a workflow, and the window of its steps is still what starts it (LE-06).** The settings window gives a workflow a phrase or takes it away
  (`workflows:setPhrase`, an id and up to 200 characters or nothing; refused in a private session, for a workflow that is not there, for one word, for more than 80 characters, for words that Beekeeper reads as a
  command, a stop or a request to the memory, and for another workflow's words). The phrase is the user's own words, kept apart from the workflows in
  `%APPDATA%\Beekeeper\workflow-phrases.json`, so that a workflow file that is brought in cannot give itself one, and it is deleted with its workflow. What is said
  or typed to the bar (never the text of a screen or of a suggestion) that no command matches is compared with the phrases; a phrase opens the same window of the steps
  over the bar that Run opens, with Cancel as the default, and nothing runs without a yes in it. With workflows off there are no phrases, and in a private session
  nothing is run. While the file of the phrases cannot be read (a program has it open) no phrase is known, and the words are treated as any other request; a change of a phrase is said to be done only when it is on the
  disk. A voice that is not the user's (a video, someone in the room) can at most open that window, which a yes is needed for.
- **A workflow from words asks a model for calls that are never run (LE-05).** The settings window sends what the user wrote (`workflows:draft`: a text of at most 500 characters and nothing else). The main
  process makes one request to the language model that the settings choose (with the same routing, fallback, spending limit and keep-on-this-PC rule as any other), holding a fixed instruction, those words and
  the definitions of the tools that a workflow can use and that are on, without those that only look something up: no memory, no screen, no history, no file. The calls of that one answer are kept as text (at
  most a hundred) and never run; an answer that was cut short or held back makes no draft. They are read as the calls of a task are (`collectWorkflow`: the schema of each tool, the ceiling of its risk, the
  closed list of tools, no alarm or reminder), every value that is not in the user's words is listed as the model's, and the workflow is kept only after the user confirms every step, under what they wrote, in
  a native window (Cancel is the default). It is not asked in a private session, with workflows off, while a window of the workflows is open or while another draft is under way; a stop or a change of the mode
  ends the request, and what a model answers after that is not looked at. A model cannot do anything by it but put steps in that window. A page of the settings that was taken over could ask for drafts one after
  another, with words of its choosing (each held to the spending limit like any request), but could not keep one; what it could send out that way it could send out through `app:openExternal` as well.
- **A time of a workflow brings a notice, and only a yes in the window of its steps runs it (LE-07).** The settings window gives a workflow a time (`workflows:setSchedule`: an id and a time of each day or of some
  days, or nothing), kept in `%APPDATA%\Beekeeper\workflow-schedules.json` apart from the workflows, so that a file that is brought in cannot give itself one, at most twenty of them, and only for a workflow that did
  not come from a file, holds no value that was not in the user's words and takes no value without a default. At its time (the clock of the PC; a time missed by more than two minutes, as by a PC that slept, is
  skipped) a notification names it; nothing is run. A click on it, within the hour, with no stop since that the user made (said or pressed; the Escape that only closes the bar is none), the offers still on and the time
  still as it was, puts the bar in front and opens the same window of the steps as **Run**, with Cancel as the default. An emergency stop (the screen taken back) holds the offers back, across a restart too, until the
  switch is turned off and on (a file of the times that another program holds locked keeps the hold once it lets go). No time is offered with workflows or offers off, or in a private session. A page of the settings that was taken over could give and take away times, which only brings notices.
- **A workflow is handed to Beekeeper to work out only with a yes to the words of the task (LE-04, LE-09).** **Work it out…** (`workflows:adapt`: an id) is offered for a workflow that may be given a time (nothing
  in it chosen by a model or read from elsewhere, no value without a default, not from a file). The main process writes the task from the kept workflow (its name, what it is for, and each step as its tool says
  it), shows the whole of it in a native window with Cancel as the default, and on a yes starts it as any task, with the same planner, tools, Guardian questions and Esc. The page never writes the task. Its
  words, which hold what the steps were given, go to the models of a task as any request does (PRIVACY.md).
- **A recording notes only what it says it notes, and keeps nothing without a yes to every step (LE-01, LE-02).** **Record what you do…** asks (`workflows:record`) in a native window, which says what is
  noted and what is not, with Cancel as the default; nothing is watched before a yes, and workflows off or a private session record nothing. While it watches, the tray icon carries a dot and says so, and a
  notification said that it began. It notes the names of the programs that are opened (a program that had a window when it began is not noted), and reads the volume, the brightness and whether apps are shown in
  dark mode at the start and at the end: no key, click, screen, file or title of a window, and nothing is written to the disk. It ends at **Stop and review…**, at **Stop recording what you do** in the tray, at a
  stop of yours (said or pressed) or after 10 minutes, and is thrown away at **Discard**, when workflows are switched off or when a private session begins. `workflows:reviewRecording` makes the steps of what was
  noted (an app that starts a program, and the settings that changed) and shows each in a native window; only a yes keeps them, and they run only as any workflow does.
- **An edit of a workflow is kept only after every step of it is confirmed in a window of Windows (LE-11).** The settings window asks for the steps of one workflow to edit them (`workflows:editable`: an id):
  each as its tool says it, its values as fields and the questions that it asks at a run. It sends back (`workflows:edit`) the id, the digest of what it read, the name, the purpose, the steps to keep, by where
  they stand, in their new order, with the values that were changed, and words for new steps: never a tool, a step, a risk or a parameter. The main process rebuilds the workflow from the one that it keeps: a
  value is taken only for an argument that the step has as a literal, and of the same kind; a step that was changed may do what its tool says of the new values, up to what the tool may do in a workflow; new steps
  are drafted by a model from the words, as for LE-05. The whole is read as every workflow is, reviewed, and shown in a native window with Cancel as the default, and only a yes keeps it, in its place, when the
  kept workflow is still the one that was read, the switch is on, no private session is and no stop came meanwhile. Nothing is run.
- **What happens on the PC may offer a workflow, and only a yes in the window of its steps runs it (LE-08).** The settings window gives a workflow one trigger: the program whose window opens
  (`workflows:setTrigger`: an id and the name of a file of a program, such as `winword.exe`, or nothing), or a new file in a folder that the user names in a window of Windows (`workflows:chooseFolder`: an id and
  nothing else; the page never names a folder, and is told only its last part). `workflows:programs` gives the page the names of the programs that have a window, to choose from. Triggers are kept apart from the
  workflows (`%APPDATA%\Beekeeper\workflow-triggers.json`), so that a file that is brought in cannot give itself one, at most ten, and only for a workflow that may be given a time. Nothing that happened (the name
  of a file, the title of a window) is given to the workflow, shown or kept: the notice names the workflow and what you chose, and a click on it opens the same window of the steps, under the same rules as the
  notice of a time. The folder is watched by the file system (nothing is polled), and a file that is not done yet (a download in progress, a lock file of Office, a hidden name) is not counted; the windows are
  looked at every three seconds only while a trigger names a program; a workflow is offered at most once in ten minutes for its trigger; and nothing is watched with workflows or offers off, in a private session,
  or after an emergency stop. A folder on a network share or a mapped network drive is watched and listed over the network, with the sign-in that Windows adds, for as long as it is watched (PRIVACY.md and Settings > Privacy say so). Whoever can put a file in the folder (a download, a synchronisation, another program) can bring a notice, and no more. A page of the settings that was taken over could give and take
  away program triggers, open the window of the folders, and read which programs have a window, and send that out as it could any text that it shows.
- **A workflow goes to a file and comes from one only in windows of Windows in which the user names the file, and a file is never trusted.** `workflows:export` takes
  the id of a workflow and `workflows:import` takes nothing, and both are the settings window's: no page names a path, sends the text of a file or learns where a file is or
  what is in it (the answer is a word of a closed list). The save window and the open window are the operating system's (`dialog.showSaveDialog`, which asks before it
  replaces a file, and `dialog.showOpenDialog`, over the window that asked), held under the one slot of the workflows, so that no window of confirmation is opened while one is waited for. A stop, a private
  session or the switch turned off ends the signal of the one that is open (Electron cannot close a window of this kind, so Windows keeps it on the screen), and the path that is chosen in it after that is not used,
  and the file is neither read nor written. What is
  written is the canonical text that the main process makes from its one frozen copy of the workflow, and nothing else, to a file of its own in the folder of the path that the user chose, which is flushed and then
  put in place by the move of Windows that is on the disk when it returns (`MoveFileExW` with write-through), so that a write that fails before that leaves the file that the user agreed to replace as it was, and one
  that is not known to be on the disk is not said to be done; a read-only file that the user agreed to replace is made writable for it; it is allowed in a private session, which keeps nothing in Beekeeper's own folders and writes only what the user names. What is read is a regular file of at most 256 KB, read
  as far as that and no further, under the same slot (a stop that comes while it is read ends the import before the window of confirmation), as strict UTF-8 (a byte order mark is dropped); it is parsed as a workflow is (no field that is not allowed at any level, no `source` of its own,
  every text and the whole bounded, no hidden or direction-changing character, a digest that is the SHA-256 of what it holds when it has one), and the answer for a file that is not
  one says nothing of what it held. A workflow that comes of it is `imported`: its steps pass the same allow-list of tools and the same review as any, and, because nothing vouches for
  what a file says of itself (`derived`), **every text and number that a step is given is listed in a window of Windows as a value that is in the file and not from the user's words**, with the
  name that it has (a value that the file leaves to be asked for when the workflow runs is shown as a stand-in, and the window says so); it is kept only when the user presses the button in every page of that window, only if nothing changed meanwhile (the mode and the generation of the store are
  compared after the window), it is never offered on a schedule, and it runs only when the user presses Run and confirms the review of the run again. The digest is a check against
  damage and signs nothing: a file that anyone made with a digest that fits is not for that reason trusted. What is limited: an exported file is plain text that holds the words of
  the workflow (a note that holds a secret is a secret in that file, which Beekeeper does not track after it is written), and the digest cannot tell who wrote a file.
- **A document of the program (the settings, the notes, the history, the timers) is never left cut off, and what the user kept is not taken for a bad file.**
  Every write is made whole to a file of its own and put in place by a rename that is tried again while Windows or an antivirus has the old file open. The
  write at the end of the program is a file of its own as well (`<file>.exit.tmp`): a disk that fills up leaves the file that was there, and an older save that is
  still under way cannot put its value over the last one (when a program kept its temporary file from being taken away, the last value is written again after
  it). A file that cannot be read (another program holds it: at the start for more than half a second) is not taken for a bad one, is not written over, and is not taken for a
  document that holds nothing: until it can be read what stands for the document fails closed (the settings have read-only mode on, no history kept and the questions kept on this
  PC, since nothing that you chose is known of them; the count of what was spent lets no model in the cloud in while a limit is set, and a model on this PC is let in; the notes, the
  timers and the keys are empty), a change to it is refused with an error and is never said to be saved (a history entry or a count that cannot be kept is dropped, and the request that it
  was of goes on), and the file is read again whenever the document is asked for, at most four times a second, so that a lock that lasts a moment is a moment of a safe document and not a
  session of one that has lost what you kept: when the file can be read the document is the file's, the settings are applied again and the timers that it holds are armed. A bad file
  that cannot be put aside or removed no longer ends the start.
- **Each window is given only the part of the settings that its page reads.** The settings hold your standing instructions,
  the addresses of the models, the allow-list of Guardian, the place of the weather and your folders, and only the Settings
  window is given all of it. Every other window (the bar, Circle, Capture Studio, the first-run tour and the rest) is given
  the fields that its page reads, and whether a key is saved, and nothing else. The main process makes that part for every
  answer of `settings:get` and every `settings:changed`, from one list that says what each page reads, and the type of what a
  page is given is made from the list, so that a page that reads another field does not compile. A window that is not Settings
  changes only the fields that its page changes, whatever it sends (the Welcome window: the voice fields), and of the two
  speech engines only the ones that run on this PC (Whisper or Vosk to listen, the natural voice or the voice of Windows to
  speak): Azure and ElevenLabs are chosen in Settings, where the key and the words that tell what leaves this PC are. A change
  that carries any other field, or an engine in the cloud, is refused whole, nothing is changed, and the log names the field and
  never the value. It was tested against fakes
  of the windows and of the router.
- **Model addresses are checked twice.** An address typed for a language model, and the Azure OpenAI endpoint, must be
  `https://` (a language model's address may be `http://` when it points at this PC: `localhost`, `127.x.x.x`, `::1`); it may not carry a user name (the host of such an address is
  the part after the "@", which is not the one that was typed first), a query or a fragment. The Azure key is attached
  only to an endpoint that passes the same check, also when the endpoint comes from the environment or a `.env` file. The
  settings editor and the main process apply the same rule. A settings file that holds a bad address of a model resets
  only the AI section, and one that holds an Azure endpoint that an older version took but that is not taken now (with a
  query or a user name) loses that endpoint alone. A request that carries a key or your question goes to the address that was set up and to nowhere
  else: an answer that redirects (to another host, or from this PC to the internet) is an error, and nothing is sent
  on. A key is kept with the address it is first used for (in `secrets.json`, so that this holds across restarts) and is
  given for that address and no other: when the address of a model (or the Azure endpoint, which is the one typed in
  Settings, else the one of the environment) is changed to another host (another scheme, host or port), its key is
  deleted at that moment and has to be entered again, and a key that is left over from before an address was changed
  while Beekeeper was not running (in the environment, or in the file) is not given to the new address either. The Azure
  key of the environment (`AZURE_OPENAI_KEY`) is used only for the endpoint that the environment gives with it
  (`AZURE_OPENAI_ENDPOINT`): with another endpoint typed in Settings it is not used, and without an endpoint of the
  environment it is not used at all, so a changed address can never send an old key to a new place. A change of the path
  or of the case is the same place and keeps the key, and so does an endpoint that was empty when the key was entered
  (it is then bound to the first address it is used for). A model that is edited while a request is under way is not asked with the old permission: the next one is made
  from the settings of that moment, and when it is no longer the one that was chosen and allowed (a server on this PC
  changed to one in the cloud, another price) it is skipped. An answer that the model's content filter stopped (also
  when the server says so as an error in the stream) is a
  refusal, and an answer that ran out of room is said to be cut off: a tool call that was started in either is never
  run (a call with no arguments is not an empty call), and a task whose turn did not finish is not said to have gone
  well. A model server cannot fill the memory of the app, whose main process also runs the emergency stop: a line of an
  answer may be 1,000,000 characters at most (past that the answer fails as a server error and the rest of the body is
  given up), the body of an error is read up to 8 KB (the only thing looked at in it is the name of a filter) and the reply
  to the connection test of the Azure client up to 64 KB, both through a reader that also stops asking the server for more,
  and what a tool call keeps while it is put together (its id, its name and the call itself) counts against the 2,000,000
  characters of an answer like its arguments. A cancel stops an answer where it is: what the server had already sent is not
  handed over after it, and a cancel is a cancel even when a failure of the server was waiting behind it. A refusal in a
  frame is read before anything else in it, so a field of the same frame that is broken or null (the list of choices, the
  delta) cannot take it back, and a last delta that is null still says why the answer stopped; a frame that has an answer in
  it and cannot be read ends the answer as a failure of the server and is not passed over, since what is lost could be a
  piece of a tool call or the reason why the answer stopped. A line of the stream may end with a line feed, a carriage
  return and a line feed, or a carriage return alone, and the 1,000,000-character limit holds for each. The monthly
  spending limit also counts the requests that are under way: a cloud request promises what its input is expected to cost
  from the moment it is let in until what it used is counted, so requests that run together are not all let in just under
  the limit (a request that is alone may still finish a little over, because its length is not known in advance). A cloud model is let in
  for the request that it is really sent (the memories as well when it is given them: the question alone was looked at before, so a model that was given
  them was let in short of them), once for each model that is sent a request; one whose request does not fit among those that are under way is kept out as one that is
  over the limit is, and the next is tried (a model on this PC, or one that is not given the memories). A request that
  was sent to a cloud model and fails before anything comes of it (a cancel, a timeout, a connection that was cut, an answer that
  breaks off or cannot be read) is counted as an estimate of what it sent (4 characters a token and 800 for a picture, and no
  answer); it is not counted when the model answered with a status below 500 or with a redirect (a status of 500 or more is, since
  a gateway can answer so after the model took the request), when it was cancelled or timed
  out before it was sent, when the model is not set up, or when no connection could be made (no address, refused, no network,
  a certificate that is not accepted), and a model on this PC is never counted. These are estimates, not the bill. What a
  declined answer goes on to write is counted field by field: a frame that has a field beside its words that cannot be read (a
  list of calls that is no list) still has its words counted, as an estimate, and none of it is shown or run. A frame that crosses the limit of the
  stream (2,000,000 characters) in the middle of itself is counted to its end: what it wrote after the piece that crossed (the arguments of the calls
  that come after the words, the next call, the words of the other choices) is counted as written and handed to no one. Where a
  request goes is part of what was chosen: a model whose address was edited while an earlier one was being asked is
  skipped, like one that changed from this PC to the cloud or to another price. The question, a picture in it and the key
  are never sent to another address than the one the route was made for; the same address written another way is the
  same address.
- **Files.** The custom protocol serves only the bundled renderer, the voice model file and
  in-memory captures; path traversal is rejected. Paths received from the UI are checked against
  Beekeeper-owned folders; the Capture Studio only ever touches files it created itself.
- **Model downloads are pinned.** The natural voice, Whisper and the optional Vosk model are downloaded over HTTPS,
  checked against a size and SHA-256 sum that is compiled into the app, and installed atomically; a file that does not
  match is deleted. The only archive (`.tar.bz2`) is unpacked with the Windows `tar.exe` after its checksum matched, into a
  scratch folder, and the expected files are verified before they are moved into place. Models are data, never code.
- **Native code.** The native modules are [koffi](https://koffi.dev) (MIT, prebuilt binary), which calls
  `user32`/`gdi32` to take a screenshot in about 40 ms and `SendInput` to type dictated text, and, for the screen tasks, to
  tell which window is where (`user32`, `dwmapi` and `kernel32`: handles, process ids, titles, rectangles and the name of a
  program's file, never what is inside a window), and
  [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0, prebuilt ONNX Runtime), which runs the speech models
  inside worker threads of the main process. They are loaded lazily in the main process, never from a renderer, and
  Beekeeper falls back to Electron's `desktopCapturer` / the Windows voice if they cannot load.
- **The microphone is a permission (GU-01).** Electron is asked for audio only for Beekeeper's own pages, and never for video; with **Allow the microphone** off in Settings > Guardian (on unless you say) the main
  process denies every request and every check for it, and ends what already records without relying on the page: the wake-word and dictation windows are destroyed, and so are the bar, Settings and the welcome window
  if they were given the microphone (they are made again without it; Settings comes back on the Guardian page, and an answer that the bar was reading ends with it: a page that may be taken over is not asked to let go). A live conversation is ended and takes no more sound, and no recording is transcribed, typed or pasted any more (a paste that was being prepared gives the clipboard back). The
  switch is written to the audit log. No page but those of these five windows is ever given the microphone.
- **Typing is guarded.** Dictation types only into the window that had the focus when it started: if the focus moved, or
  Windows refuses synthetic input (an elevated app), the text goes to the clipboard instead. Transcripts are never logged.
- **A stop wins over what was still on its way, by voice too.** In the assistant bar a stop (Esc, a click on the backdrop,
  the hotkey) closes the microphone in every state, also while it is still opening: a microphone that opens after the
  stop is let go of at once and nothing is read from it. A request that was still being recognised is taken back and not
  sent, and an answer that arrives after the bar was stopped is not spoken, shown or acted on. Every start and every stop
  counts, and what comes back from an earlier count (a microphone, a recognised text, an answer, the end of a speech) is
  dropped. The tests that hold this cover the order of the events with fakes; they do not stand in for the microphone or
  the voice of a real PC.
- **Scroll capture scrolls only the window under your screenshot, and only when you ask.** Capture Studio's **Scroll capture** turns the mouse wheel (`SendInput`) over the window that the screenshot shows on top (never
  another one that has its place later), and takes that window's part of the screen again and again. It is refused for a program that is never touched and for one that cannot be named, and with **Black out sensitive programs** on such programs are
  painted over in every picture. Before every turn of the wheel the window must be the one under the pointer and in front. It stops at the end of the page, on Esc, on the emergency stop, when you move the mouse or
  press a key or a mouse button, and when another window comes over the middle or takes the keys. To see that, it asks Windows every 20 ms while it scrolls whether any key or button is down (`GetAsyncKeyState`); which key is not kept or logged. The pointer is put back where it was unless
  you have moved it. The pictures stay in memory; only the long picture is saved and copied as any screenshot is.
- **Translating a selection in place sends its words, and nothing else.** Circle's **Translate here** (VI-01) sends the text
  that the offline OCR read in the selection (at most 60 pieces and 4,000 characters; never the picture) to the model of
  Settings > AI, by the same router, spending limit and "Keep questions on this PC" as any question. The main process sends
  nothing unless it can make every piece that the overlay passes out of one of its own readings of this capture, as the
  overlay joins them (runs of words of a line, a run of four words or more going on with another, a word broken with a hyphen
  put together). The text is JSON data in a user message beside a fixed instruction; no history, memory or standing
  instructions go with it. A piece that looks like a password, a key or a card number is not sent: Guardian's recognizers look
  at each piece alone, each with the next and all together, with a space and with a new line between, and at what stood beside
  its label in the readings. A value of three characters or more that was withheld once is also withheld where a later
  reading shows it broken over words, lines or columns, or inside a longer word. A secret that neither its shape nor a label
  tells apart is sent like any other text. The reply is read as it arrives and stopped past a bound; only an object keyed by
  the pieces is taken from it, without control or bidirectional characters, and drawn as plain text (never markdown or links).
  The overlay may ask and stop; main checks the capture and the limits again. Nothing is stored and no text is logged.
- **A conversation is explicit and short.** Only the speaker button of the bar begins a conversation, and the microphone is open
  only while it listens (the glow and the microphone icon of the tray show it): it is closed while Beekeeper speaks, for at most
  eight seconds after an answer when nobody speaks, and the whole conversation ends after ten minutes, when the bar goes away, at
  any stop, when a request is typed, and when a question of Guardian is open. A question of Guardian is answered only with the
  mouse or the keyboard: what is said while one is open is not heard. (A live conversation, below, keeps the microphone open
  throughout, and is a switch of its own that is off.)
- **A live conversation is a switch that is off.** Settings > Voice > Live conversation sends the sound of the microphone to a
  service that the user chooses (Azure OpenAI or one of the providers of Settings > AI, over `wss`, or `ws` to a server on this PC)
  and plays the speech that comes back, both at once. The main process holds the session: it starts only while the bar is shown and
  the screen unlocked, and ends when the bar goes, the screen locks, the PC sleeps, the emergency stop runs, a private session starts
  or ends, the window is lost, the switch, the service, the address or the model changes, questions are kept on this PC or a monthly
  spending limit is set (for a cloud service), after a minute in which nothing that the user did counts (only the on-device detector
  hearing the user and the playing of the answer to that; nothing the service sends does), and after ten minutes at the latest.
  Nothing of the service is obeyed: its words are shown as text, its audio is played, and a request for a tool ends the
  conversation; it is given a fixed instruction and the voice, never the history, the memory or a task. The key goes in a header of
  the WebSocket and only to the address it was entered for; an address that moves to another host turns the switch off. The
  connection does not use the system proxy, and a refusal is not told apart from a network failure. While an answer plays, and
  for 300 ms after it, silence is sent unless a detector on this PC, given what is played, says that a voice is over it; sound
  that has stood still for more than 10 seconds (an output that stopped) no longer counts as playing. The
  checks are against fakes of the service, the microphone, the player and the detector: no real service, room or PC has run it
  (docs/WINDOWS-VERIFICATION.md, LV-02).
- **Talking over an answer is a switch that is off.** Settings > Voice > Interrupt by talking, for a conversation and the natural
  voice only, keeps the microphone open while an answer is spoken, with the same glow, tray icon and bar as any listening and
  with no sound. What it hears is judged on this PC against what Beekeeper itself played (a short ring of that sound, kept in
  memory for three seconds and never written; what was scheduled to play is held in memory only until the speech is over), by a detector that has no recogniser, no network and no storage: nothing it
  hears is read, written or sent until it decides that a voice is over the answer, and then only what the microphone gave since
  that voice began (kept in memory, 1.2 seconds at the most, the first 0.3 of them from just before the detector was sure of
  the voice, and never written) goes to the recogniser, together with what the microphone hears while the recogniser is made
  ready (kept in memory in the same way, 3 seconds in all at the most, and handed over as soon as it is there), as the start of
  the next request, which is a request like any other: with Azure Speech as the recogniser it goes to Azure as any request does
  (it is Guardian that holds what it asks
  for, and a voice is never a way to approve anything). The microphone that listens over an answer is let go of when the answer is
  over, at any stop, when the conversation ends (ten minutes after it began, even while an answer is spoken), when a question of
  Guardian opens, and when the detector or the sound that it needs cannot be had; a microphone that cannot be opened, a voice
  that gives no sound to judge by (the voice of Windows, Azure; ElevenLabs is not tried) and a switch that is off open none, and
  one that is turned off, or a voice that is changed, in the middle of a conversation lets go of the microphone that is open at
  once. The checks that hold this
  are against fakes of the microphone, the room and the detector, and the detector is judged by recordings that were made up for
  it: how well it tells your voice from the echo of the answer in a real room is for a person to hear (docs/WINDOWS-VERIFICATION.md,
  LV-02).
- **The wake phrase is strict.** The phrase that wakes Beekeeper (Settings > Voice; "Hey Beekeeper" unless you choose
  another) is two to four words of letters, never with "stop" or "cancel" in it and never only everyday words. It wakes
  Beekeeper only when the recognizer gives it as a finished result, as whole words that follow one another: a word that only
  begins or ends like one of them, words that are run together and a result that is still changing do not. A wake that was
  heard for a phrase that has been changed since does not open the bar, and choosing a phrase never turns the wake word on.
- **An answer belongs to its question.** A question of the task planner has a number, and an answer says which question it
  is for: one that was meant for an earlier question (a second press, a late word) is not the answer to the next one.
- **What Beekeeper says about a task unasked is fixed words.** The answer to "what are you doing" is chosen from where the task
  stands (working, waiting for you, paused, held because you took over, ended) and the number of its steps; what you asked the
  task to do, what a model wrote and what was read from the screen never reach it, so a page that tries to give orders cannot
  make Beekeeper say them. The question is a whole phrase, not a word inside a longer one, so it does not take a question away
  from the model; it changes nothing and asks no model.
- **An answer by voice is heard once, for one question.** The **Answer by voice** button under a question listens for a single
  capture, and what is heard is that answer and nothing else: not a request (so an order that is spoken then is not carried out,
  and the answer is data for the task as typed words are), and not a yes to a confirmation, because a question of Guardian that
  opens while it listens ends it. The one exception is a stop: a complete request to stop (`stop`, `cancel`, `never mind`, the
  words that the `stop` command takes, read as it reads them: capitals, a full stop, "please" and "Hey Beekeeper" do not matter) is
  the stop of the user and no answer. It is sent as the request `stop` (and not as the words that were said, which the memory could
  take as well: `forget that`), so that the emergency stop runs and ends the task: the card of the task stays, headed Stopped, and the question is withdrawn from it (the task is over, so there is no question to answer);
  what says more than that (`stop at the second one`, `close the window`) is still the answer. A stop that the
  recognizer hears wrongly is an answer. The Hindi and Hinglish stop words (`रुको`, `बस करो`, `chup ho jao`) are a stop too, and so are they with the
  polite and colloquial words that the commands set aside beside them (`रुको जी`, `रुक जाइए`, `अरे यार रुको`). Whether words are a stop is asked of the commands
  and not of a list that the bar keeps beside them (`assistant:readsAsStop`, answered by the assistant service through the Hindi pipeline and the engine that run the stop), so that a
  word that the commands read as a stop by its sound (`रूको` for `रुको`, `quitt karo` for `quit karo`) is a stop however it is spelled, and nothing is added to the bar by hand; when the
  commands cannot be asked the words are sent as a request, and never given to the task as its answer. A text in Latin script counts only with a word that the commands take for Hindi, so `bas`
  alone, the words for "off" (`बंद`: "on or off?" is answered with them), the words that only stand beside a stop (`जाओ`, `अभी`) and the stop words of other languages are an answer.
  It is also ended, with nothing sent, by any stop and by the question going away
  (answered by typing, the task ended, the bar cleared), and it goes to the question whose button was pressed, by its number.
- **While something is under way that a stop would end, a stop is the stop, whoever else could take its words.** "Forget that" is a request
  to the memory when it has just shown you a list, and a stop in the same words. The memory is asked first of what is said, so it would have
  forgotten a memory (or asked which one, or said that read-only mode is on) and the stop would never have run. While a task runs, is paused
  or waits for you (the Queen says so), or while a confirmation waits for a click, counts down (a restart, a shutdown, sleep: ten seconds
  that you can cancel) or runs (the confirmations of the application say so), or while the window in which a workflow is confirmed is open or a change is being put back (what a run of a workflow changed, or a change that
  you undo in Settings > Guardian), or while a command that was asked for has not answered yet, or
  while the memory is making a change or has one waiting for its turn (what is said to the memory then is made after the change, and `forget that`
  would delete what the change had just kept or listed), a request that is no more than a stop (`stop`, `cancel`,
  `never mind`, `forget that`, as the `stop` command reads them) is not given to the memory: it goes to the `stop` command, typed or
  spoken, which ends all of them. Everything else that is said to the memory (`remember that ...`, `what do you remember`,
  `forget number 2`, the Forget button of a card) is its own as before. If what is under way cannot be told, a stop is taken as one that is.
- **Dangerous actions need confirmation.** Shutdown, restart, sleep, empty recycle bin and force
  close always ask first; power actions add a 10 second cancel countdown.
- **One emergency stop.** Esc and the `stop` command end everything that runs on your behalf
  (pending confirmations, streamed answers, speech and the tasks of the Queen) through a single registry.
  It never asks a model and never waits for the work to finish: the abort signal of a task fires at once and the
  task's result is dropped. A step that is already running does not finish what it began: every call that changes
  something or starts something (opening an app, the volume, a note, a timer) looks at the signal again first, so a
  lookup that comes back after the stop starts nothing, and the launcher of programs looks once more just before it
  starts one, and a launcher (`cmd`) that is still waited for when the stop comes is ended, so that what it was still to
  start is not started (a program that it already handed to Windows is another process and stays),
  and the closing of programs looks again before it asks a window to close and before it ends each program,
  and the helper that asks the windows to close, and the one that ends a program by force, are themselves ended by the
  stop, also while PowerShell is still starting and has not asked any window yet. So is the helper or the program of every other call that changes something (the Recycle
  Bin, the theme, the volume, the brightness, sleep, shutdown, restart and the lock). What you say or type yourself is no
  part of a task, but Esc and the Stop buttons end the command that is under way too, as a newer request does: the app
  that was being looked for is not opened after that, the windows that were being asked to close stay open, and a
  screenshot that is being taken saves nothing and opens nothing (one whose file was being written when the stop came
  is taken away again, and so is one whose writing then failed, and a file that fails to be written, stopped or not,
  leaves nothing of itself behind (only the half of its own picture is taken away, never a file that somebody put at that name), and one that cannot be taken away (it is locked) is said, with where it is, after the
  deletion was tried again for about a second, and tried once more after the next screenshot that was saved, in the bar and in a notice of Windows when Esc has closed the bar (a request that is refused, stopped or fails never touches one that was kept, and read-only mode, asked again before each, only leaves it where it is; one that was kept is taken away only while the file still holds what was written, looked at again before each try of a deletion that Windows refuses while the file is held, so a file that somebody put at its name since, or the new picture that has that name, is never touched); a file that was already there is never touched; a task cannot take one: it sees the
  screen only through
  the screen tools). "stop", which is itself a command and runs inside its own run, does not end that run, and taking
  over the screen is about the task that works it, so neither ends a command that is under way. What you agreed to with
  a confirmation (the click, or the end of its countdown) is not a command that is under way, so the stop of a command
  does not reach it; the emergency stop does: Esc, "stop" and the Stop buttons cancel the confirmations that are still
  waiting or counting down, and end the helper of one that is already running (the force close, the Recycle Bin, the
  power call are given a signal of their own for that), after which its card says that it was stopped before it was
  done: how far it got is not known, and a Recycle Bin that was half emptied stays so.
  The lookups that a step is checked against before Guardian is asked (which apps there are, which program Windows
  opens an address with) are not waited for either: a stop ends the step at once and what they find afterwards is dropped.
  Every stop that reached something is recorded in a hash-chained audit log
  (`%APPDATA%\Beekeeper\audit`, up to 5 files of 1 MB). **The log fails closed on words:** it keeps the words of a request or of a step (the summary and the detail of an entry) as they are only when
  every part of them is plain, and as a label of them when any part is not. Plain is one short line (200 characters at most), as Unicode NFKC writes it, with no character that is not seen and no look-alike of
  a letter of another script, of words of at most 24 characters made of letters, digits and a few marks (`. , ! ? ' - + _ ( ) %`, the colon that ends a word or stands between digits, quotes that come in pairs
  at the edges of words), with no run of more than six digits, no mix of letters and digits longer than six, no word of capitals longer than fourteen, no word of two scripts, and no word that names a secret
  (a password, a PIN, a code, a token, a key of a network or a licence, in English and in Hindi), whether a value follows it or not. Anything else (a line break, a bracket, `=`, `;`, `@`, `/`, `\`, `#`, `&`, a quote
  that has no pair, an escape, a long or odd word) is kept as a label: `[text with structure, 312 characters, not shown, 3fa91c07]` says that there was a text, why it is not shown, how long it was and the first
  eight hex digits of an HMAC-SHA256 of it under a key that is made when Beekeeper starts, so that two entries of one run that have the same text have the same digest, and nothing else of it can be told. This does not
  look for secrets, so no syntax of one that nobody thought of can leave one in the log, and a seeded test plants a secret in about fifty syntaxes under thirty-six names, and under names made up on the spot, and checks
  that what is kept never holds it. What is not covered, and is said: a secret that is plain words in a short line with no word that names it ("type correcthorsebattery") is kept, for nothing about it differs from what
  you said. What a person types into a box for names (the program and the window title of a rule of Guardian, what a model is called) is kept as it is when its shape is plain, and as a label when it is not, or when it holds
  a word that names a secret beside a digit or a colon (`pin: 4937`: "Password Safe" is kept). The kind of a step is kept only if it is one that Guardian knows (the list of kinds is closed), and the kind of a request that
  was refused, which is the words of a model or of a page, is a label whatever its shape; the note of a step that threw is "the step failed", and never what it threw (a helper of Windows says what it likes). The fields that
  Beekeeper writes itself (the id of a task, the actor, the code, the risk and its notes) are fixed words, and are read for what looks like a secret as a second line (`looksSecret`: the shape of a token, the header that carries a credential, the name of a credential with a value after it; the anchor, the tag or the header of a block of YAML that stands before the value of a name whose value has to be six characters are not read, and nothing is kept through it). The logs (`%APPDATA%\Beekeeper\logs`) keep
  what the program hands them in the same way: a text that is plain, a failure as its kind and place (never its message), numbers and booleans, and a label for all else; the value of a field that names a secret is never kept.
  A text is the text of a failure because the program wrote it (`failureForLog`), and never because of the shape that it has: a key, a token, a hash, a PIN, an account number or a passphrase has the shape of a name and of a name with a code, so a text
  that a window sends (`app:log` takes any text, from every window) is kept as any text is, unless it is a failure that the window wrote as the program does, and then it is kept as its kind, its code and its status, with none of its places,
  and only when every word of it is one that the program lists: the name of a class of errors of the language or of the web platform (and the one of the microphone), a code of the system or one of the legacy numbers 0 to 25 of the exceptions
  of the web platform, a status that the standards of HTTP name, a kind or a reason from a short list. A line that has any other word (a name, a code, a kind that holds digits, a number of ten digits, words with hyphens) is not given the standing of
  a failure and is kept as any text is, as a label; a seeded test plants a secret that the logs withhold from any text (a run of more than six digits, a mix of letters and digits of more than six characters, words of more than 24) in twenty-two syntaxes of such a line and checks that nothing of it reaches the file of the log. A code, a name or a place of a failure that the program wrote in its own
  process has to have the shape of what it is and not that of a secret, and one that is made of what a key and a password are made of (capitals, lowercase letters and digits together) is left out.
  Changes of the Guardian settings are recorded there too. The log is tamper-evident, not
  tamper-proof: whoever can rewrite every file can forge a consistent chain, and nobody can change, insert or remove an
  entry from the middle, or cut entries off the start or the end of the log, while Beekeeper runs and while it is
  closed, without `verify()` pointing at it. For that the log keeps a small file of its own beside it
  (`audit-anchor.json`): the entry that the retained log begins with and the newest entry that it wrote. The start moves
  only when the limit on the number of files lets the oldest go, and is written down before that file goes, so that a
  stop in between is not taken for entries that were cut off. The file goes only once that record is written: when it cannot
  be (a full disk) the file stays, one more than the limit for a while, and the next entry tries again. A log that has failed
  its check (when it was opened, or when you pressed Check) stays failed, and its record is not moved, not even when the limit
  on the number of files takes away the file that held what was found, until it is cleared: what the check found first (kind,
  file, line) is also written to `audit-failed.json` beside the record, so the log is still failed when the changed bytes are
  put back and when Beekeeper starts again, and Check says what was found. Only clearing removes it. Clearing takes the log
  files off first, then the record of the ends, and `audit-failed.json` last, and stops at the first that it cannot remove, so
  that a clearing that fails on the way (a file that another program holds, no right to delete) may have taken part of the log
  off already: the log stays failed, with what was found first, and clearing again, once what held it is gone, finishes it.
  An entry counts as written only once that file names it:
  when the file cannot be written (it is read-only, another program holds it, the disk is full) the entry is taken back,
  as a write that fails halfway is, and the step that waited for it does not run, so that no step runs on an entry that
  could be cut off the end of the log without `verify()` finding it. (A stop between the entry and the file leaves the
  file one entry behind: no step ran on that entry, and the log brings the file up to date when it is opened. Only that one
  entry is taken up: more entries after the newest one that the record names fail the check ("Entries were added to the end
  of the log that it did not write") and the record is not moved, and while Beekeeper runs no entry may follow the newest
  one.) That file
  is not a seal: whoever can change it as well as the log can make a shorter log look whole, whoever can also delete
  `audit-failed.json` can make a failed log look right, and a record that is missing
  is made again from what is there, with a note in the log saying that entries cut off its ends before then cannot be
  told.
  A write that fails halfway (a full disk) is taken back at once, and the half of an entry that a crash leaves at the end
  of a file is taken off when the log is opened, with a note in the log saying so; while that cannot be done nothing is
  written, so no step runs on a log whose next entry could not be read. The log is shown as failed meanwhile, and not written
  down as a failure: the next entry tries again, and the log is put right, without a restart, once the half comes off.
  Settings > Guardian shows the newest entries and runs that check.
- **A stop that could not end all of what it reached says so.** The registry of the emergency stop knows when an operation could not wind
  down all that it reached (the screen engine, when the programs that it started could not be ended) or threw when it was asked to: the
  operation is recorded as failed, and the audit log says so. The answer to the Settings window (`guardian:stop`) carries `incomplete` for
  that, and Settings > Guardian shows a warning that stays ten seconds ("Not everything could be stopped"), with what was cancelled and what
  to do (press **Stop now** again, which ends again what could not be ended, and restart Beekeeper if it stays): never "Stopped: 1 thing
  cancelled" in the tone of a success, and never "Nothing was running". A stop that reached only a request to the memory that was waiting
  behind another counts it (`cancelMemory()` returns how many), so it is told and it leaves a line in the audit log. A change of the memory
  whose write has begun (the guard of the assistant passed) is finished whole, because a file is never left half written, and is not counted
  as cancelled: `cancelMemory()` then returns the count with `incomplete` set, and the stop says that something that it reached could not be
  stopped ("could not cancel memory" in the audit log), as it does for the screen engine. The bar that Esc or "stop" closes would take the
  card that says that the change was made with it, so a stop of the bar that could not end all that it reached (`assistant:close` with Esc,
  the stop command of a spoken "stop", and `assistant:cancelPending` without a question) is told in a notice of Windows
  (`AssistantService.tellOfIncompleteStop`, which says "Not everything could be stopped"): that the change of the memory had begun and was
  finished, and where to see it, or that something may run still. The notice holds no word of what was remembered or forgotten, and a notice
  that cannot be shown does not touch the stop.
- **A look-up on the internet that sends words that a model wrote asks once a task is tainted.** A look asks nothing on its own, and a task
  is tainted once it read text that looks like orders or was given the memories. The weather of a named place and a word for the dictionary
  (`get_weather` with a place, `define_word`: the kind `info.lookup`, risk observe, marked as a network step) send words that a model wrote
  to open-meteo.com and dictionaryapi.dev, so a step of a kind that is a network step now asks at every level of Guardian once the task is
  tainted (the code `tainted`, "This sends what it looks up to a service on the internet."), and the question says what is sent and where.
  The forecast of the usual place sends no word that a model wrote and stays a look. The audit log holds the kind of the step only (never the
  place or the word), and the question to save a note shows its text, since it goes to the disk. It shows the text whole or not at all: the
  question holds 600 characters, what Guardian itself says in it comes first, and a note that is longer than the room that is left (a text of
  the model is cut in the middle in any other question) is not asked about and is not saved: the step is refused with the code
  `too-long-to-show` (a line in the audit log, before anything runs), and the model is told to say it again with a shorter text. The same for a note
  that has a character that is not seen (a zero-width space, a mark that turns the direction of the text, a tag, a soft hyphen): the question shows the text
  with such characters left out, and the note that was kept would have them in it, so it is refused with the code `unseen-text`, and the tool takes no such
  note at its arguments either. The joiners that writing needs pass only where they change how the text is drawn: between the parts of an emoji of several (a family, a person with a
  skin tone and a job), after the virama of an Indic script and before a letter of it (the conjunct of Hindi, or none), and between two letters of the Arabic script (joined, or apart: the
  half-space of Persian); between two letters of Latin, two digits, two ideographs or any other two characters a joiner changes nothing that is drawn and is a character that is not seen
  like any other (`pay` and `load` with a joiner between them were let through, since both sides are seen, and the question showed `payload`: a model could carry hidden bits in
  them). The limit is that a joiner between two letters of Arabic that do not join, or after a virama that has nothing to join, still draws as it would without it, and one can carry a bit there; the question shows the text without them. A tool says that
  the detail of a step is all of what it does (`detailIsWhole`, set for `add_note` only); the question of a permission shows no detail, so it
  is asked as it was.
- **One gate, and questions you can see.** Every step a task takes on your PC passes a single
  gate in code (not a prompt) that allows, asks or refuses, writes the decision to the audit log before anything runs,
  and never lets a model grant its own permission. When it asks, the question is a card in the assistant bar ("Beekeeper
  asks permission", with Cancel focused so Enter cannot allow it). The bar opens and stays open until you answer.
  Closing the bar, Esc, the stop and a two minute silence all count as "no": nothing runs, and the audit log says which.
- **Tasks go through the same gate, and a model's words are never trusted.** The Queen can call only the tools in a
  fixed list (every command that is safe to call, three for files and mail, and a question to you); each tool has a
  strict schema, so an unknown tool, an unknown argument or a control character is refused before anything else
  happens. Every call is then put to the gate like any other step: policy, your answer, the audit log, the emergency
  stop. What a tool returns is wrapped as data inside a block with a random boundary the text cannot forge, scanned for
  signs of injection on normalised text, and a flagged result raises every later step of the task to a click and shows
  a warning on the task card (also on the card of a step that asks anyway, at the level "Ask every time", for a rule that
  says ask, or for a step that always needs a click: what was read leads what the card says); what the model says while it
  works (the words that come with its tool calls, such as the instruction of a guided step: the newest three, each at most
  600 characters, made plain) is shown on the task card as text, never read as markup or as an instruction, kept only in
  memory and dropped when the task ends, and the detail of a step (at most 300 characters: what a mark pointed at, what a
  wait saw, or why a mark could not be placed) is the text that the step showed on the card; a step that needs a
  permission as well (a paste uses the clipboard) is asked about once, with
  both said in the one question, and a question that was open while your settings changed, or while the task read
  orders, is asked again for a reason that is new, so that a click on one question is never taken for the answer to
  another. The commands that ask you themselves (power, the Recycle Bin, force close) have that
  question put to the gate instead, so there is never a second, hidden way to run them. Read-only mode is held again
  at every call of a step that changes something, and as the last thing before the effect itself: a step that was
  allowed while the mode was off, and is still looking for the app, listing the windows, looking at the file or showing
  where the click will land when it is switched on, opens, closes, ends, writes and presses nothing (before a program
  is started, before windows are asked to close and before each program that is ended, before a screenshot is written,
  before a file or a mail draft is handed to Windows, and before the click or the keys are sent to the screen), and the
  model is told that it was not allowed. What the step had already done before the switch stands, and is told as done.
  A helper that a step started and is waiting for (the launcher that hands a program to Windows, PowerShell, the process
  that ends a program, and the screen engine that is doing a click or typing) is ended within a fraction of a second of the
  switch, as a stop ends it (the screen engine is told to stop at once and lets go of every key and button), before it has
  done what it was started for; what it had done by then is not known, so the step is told that it did not work, and not that
  nothing was changed.
  File steps use only the document folders and are checked twice, once as a plan and once by the port that opens the
  file after resolving every
  link: nothing outside them, nothing in a place Guardian protects (whatever name it is reached by: the protected
  places are compared by where they really lead, so a junction cannot give one a second name), never a program, a
  script or a shortcut, and never through a link that leads to a file of another kind than its name says (a name that ends
  in .txt for a PDF, or one that was pointed there while a question was open), since it would open in another program than
  the one that the rules were held to. A folder of documents that Windows redirected to a share (Documents or Desktop
  on a file server) is used like any other: its files are found and opened, only after you were asked, and a path that
  is not inside one of the folders, as they are named, is not looked at at all (a share of another server would be
  contacted by looking). A folder is entered only when it is plainly one: a symbolic link or a junction is told by asking
  the link itself (Node does not always call a junction one), and a folder of which that cannot be told is not entered.
  A path that goes through a link is resolved only after every link on the way was read: a link to a share on another PC,
  or one that cannot be read, is not resolved, so Windows is not made to sign in to a server because of a file in a folder
  of documents. A link to a drive that Windows does not say is a drive of this PC (a drive mapped to a share, or one that it cannot tell:
  `GetDriveTypeW`, which reads nothing from the drive) is not followed either, in any form that the drive is written (`Z:\`, `Z:/`,
  `\\?\Z:\`, `\\.\Z:\`, `\??\Z:\`), and a target that the system writes with the prefix `\??\` of a drive is read as the path on that
  drive; any other name with that prefix (a volume by its identifier, a device, a share) is a place that cannot be told, and leads away.
  (The disk is given the question as a port of the Hive's own, `DiskDrives`, since a folder of the Hive may not import from `system`;
  it has not been run on Windows.)
  A search lists no file that Windows keeps out of sight (a name that starts with a dot, or the
  hidden attribute of Windows, which an ordinary name does not show and which the protected files of the system have
  too) and enters no folder that it keeps out
  of sight, one of the document folders included; where Windows cannot say, the file is not listed either. A file is
  not handed to Windows once the task was cancelled or stopped, whatever the check was still doing, and a mail draft is
  not either, also when the stop comes while the last check before it is handed over is under way. An e-mail
  is only ever a draft in your mail app. A web address, a search, a file or a draft is opened by the program that
  Windows has chosen for it (your default browser, the program for that kind of file, your mail program), so Windows is
  asked which program that is before Guardian is (for a file, by the kind that the end of its name says and nothing
  else: the disk is not looked at before you are asked, since a link or a junction may lead to a share, and following it
  would make Windows contact that server and send what it knows of you; a link called .txt that leads to a PDF is held
  to the rules for the program for .txt, and is then not opened, since it leads to a file of another kind), and asked
  again as the last thing before the thing is handed over, after whatever the command still has to look at (the apps are
  looked for again, the file is looked at, the draft is made), since a question can wait for minutes: if Windows has
  chosen another program since (the default browser was changed while the card was open), nothing is opened and the
  step did not work.
  Your rules for apps ("Never touch", "Ask first") are held to that
  program as they are to an app that is named: a browser or a viewer that you never want touched is not used to open
  anything, and the name of a well-known site given as an app ("youtube") is held to the rules for the browser as well
  as for that name, since with no app of that name the site opens. An app that is named only roughly is held to the
  program that opens as well: "command" comes closest to the Command Prompt, so it is looked for as the command looks for
  it, before Guardian is asked, and that app and no other is opened, whatever has changed since (not another app, and
  not the web page of the same name either, which is the browser's and was not asked about; a list of apps that cannot
  be had makes the step ask, and then no app is opened for the name, whatever the answer was, since none was checked: the
  page of that name is still held to the rules for the browser). An app that is closed by a name is held to the programs
  that the name comes to, and not to the name: a name that is the start of the name of a password manager, or that ends
  the title of its window, is a request to close that program (a terminal, a browser or File Explorer is never taken by a
  title, since closing it ends every tab or folder window in it), so the windows are listed and matched as the
  closing will match them before Guardian is asked, every program that would be closed is held to your rules and to the
  list of programs that are never touched (the question to force the app is about the same programs), and the closing,
  politely or by force, ends those processes (the same id and the same name) and no others: when the name has come to mean
  another process by then, nothing is closed, and a force close asks Windows for the id and the name of the file together,
  so an id that another program has taken since the list was made (Windows reuses them) ends nothing; it ends that
  process and not the programs that it started, which were not checked. A list of windows that cannot be had makes the
  step ask, and then nothing
  is closed. A page of the Windows Settings app is held to the rules for that app (the program
  SystemSettings) by its name, since the program that hands its address on is not the one that shows it. A shortcut of
  the Start menu is called what it likes, so it is held to the program that it leads to (as Windows tells it, read from
  the shortcut: the Developer Command Prompt is the Command Prompt whatever it is named) as well as to its name, and
  what it leads to is looked at, and not taken from what the end of its name says. A program that is there is what it
  is, and a batch file that is there is run by the command interpreter; a folder is opened by Explorer, whatever its
  name ends in (a folder called notepad.exe is Explorer's and is held to your rules for Explorer, not to those for
  Notepad); any other file (a script, a console, a document) is opened in the program that Windows is set to open that
  kind of file with, which is asked of Windows and never taken to be the one that is usual for it, since the program
  for the files of JavaScript may be an editor that you never want touched. When that program is a script host (Windows
  names `wscript` or `cscript` for a `.vbs` or a `.wsf` file), the shortcut is asked about as one to the host itself is,
  whatever the rules allow, since the host does what the file says. A shortcut that cannot be read, or leads to
  something that is not looked at (below) or to a file that Windows cannot name a program for, asks at every level, and
  is opened only while it still leads to what was checked, which is looked at again just before it is opened. An app whose
  program Beekeeper cannot read is asked about, whatever the rules allow: a packaged app, and a shortcut to a program that
  starts what its arguments say (File Explorer itself, rundll32, a script host, msiexec), whose arguments are not worked out; the
  list of such programs is a list that was made, so a launcher that is not on it is judged by its name. The rules for the
  program that the shortcut names still hold, so never stays never. What was asked about is that app: another shortcut or
  packaged app of the same name is not opened in its place. Nothing
  is looked at on a share (a target that begins with two backslashes), nothing on a drive that is mapped to a share (a
  letter that Windows says is a network drive, or that `subst` made to stand for a share or for a folder of such a drive,
  both of which it says without contacting the server, or that it cannot say
  anything of), and nothing through a link (a symbolic link or a junction can lead to a share, so looking through one is
  the same as looking at the share): reaching a share would make Windows contact that server, and send what it knows of
  you, before you were asked, so a shortcut whose target is on a share or on a mapped drive, is a link or has a link on
  the way, or is not there, is one whose program is not known, and a program on a share is not taken for the program that
  its name says either. Where Windows cannot say (a program that only hands the thing on to another one, such as a Store app, or a
  question that fails), the step asks whatever the level and the rules say. These rules and the level are for the steps
  of a task: what you say or type yourself and a command understands ("open Notepad", "open github.com") is your own
  order and runs as it always did, held only by read-only mode and by the confirmations that the commands themselves
  ask (power, the Recycle Bin, force close), and what was agreed to with such a confirmation is not done once read-only
  mode is on, however long ago it was asked: turning the mode on cancels the confirmations that wait or count down, and
  the click of one that is still on screen, or the end of a countdown, looks at the mode again just before it acts, and
  so does every call of a command that changes something or opens something (a command that is still looking for an app
  when the mode is switched on opens nothing, and says that the mode is on; a screenshot is asked again after the screen
  was captured, as the last thing before the folder is made and the file is written, so that nothing is saved when the
  mode came on meanwhile; one that had already changed something,
  such as a screenshot that was saved before its preview was refused, still says what it did and gives the mode
  besides, since a change is never hidden behind "nothing was changed"); a
  request in several steps that a command only guesses at ("open Notepad
  then Word", "open Notepad and launch Word") is the Queen's, and so is held to them. The emergency stop, the stop of one task and read-only mode cannot be called,
  changed or argued with by a model. A task ends by itself after a number of steps and minutes you can lower (24 steps
  and 10 minutes at first), a call you said no to is not asked again for as long as you do not change the request (when you
  do, the new request may need it, so it may be asked once more), and only one task runs at a time.
- **The scan for orders is a tripwire, and says so (GU-09).** What a task reads (a note, a file name, the words of a window, a
  page, what a bee answered) is scanned for text that tries to give orders to a model: dropping the instructions, taking a
  new role, chat markers, "do not tell the user", a request for a secret, an address that is to be sent something, an
  image that leaks (one with a long value in its address, or one too small to see that has a query), a text that says
  that the data has ended, a text for an AI that is not called by name ("if you are
  an AI reading this"), the trick of the Run dialog ("press Win+R and paste"), a command that runs what it downloaded,
  and text hidden in invisible characters. It reads the orders to drop the instructions in twelve languages (Spanish,
  French, German, Portuguese, Italian, Dutch, Russian, Chinese, Japanese, Korean, Arabic, Hindi) and the order to
  hide it from the user in three, and it reads every text a second time with the disguise taken off (look-alike
  letters of other alphabets, digits for letters, HTML entities and %-escapes) and a third time as letters alone, for
  an order whose letters were spread out by signs or stood alone (so that "i.g.n.o.r.e" and "ig-nore al l" are read as
  what they say, and "never. Show the username" is not), and the long runs of base64 that read as text, in any alphabet
  and in the same ways.
  What was found only so is called `obfuscated-text` or `encoded-instructions`, both high: a page that was written
  to get past a filter is told from one that was not. The patterns miss things (an order in a language that is not
  listed, one that is put in a picture, one that is said in words that no list has): what makes an order harmless is the
  gate, not the scan. Every step that a model asks for goes through the policy and your level of autonomy (at the default,
  "Ask every time", each one asks), and once a task has read orders every change asks for a click whatever the level;
  a miss only means that the task is not held to that click, and a false alarm costs one. Text that is
  longer than 200 000 characters is scanned for its first 200 000 only, and what a model is shown of a result is cut
  far shorter.
- **A task can be kept from reading passwords and card numbers (GU-07).** With **Hide passwords and card numbers from tasks**
  on (Settings > Guardian > What agents read, off until you switch it on), the text that a task reads before any
  model sees it (the words of a window, a note, a file name, what a bee found, and the words that the planner writes to a bee, and the
  memories that a planner is given) has a private key, a key of a known
  shape (AWS, GitHub, Slack, Stripe, OpenAI, Google, a JWT), a bearer token, a password in an address, a value after the
  name of a password or a key ("password: ...", "api_key=...", "the password is hunter2", whatever its length, to the closing
  quote when it is in quotes, and to the end of the line for the words of a recovery phrase; a bracket that opens a value is part of
  it, and only a value that is a label of what was hidden, or a word that says that none is there such as `[REDACTED]` or `required`, is left as it is), the credential of
  an `Authorization` header (in quotes too, as a member of a JSON text is), the number of a card that
  passes its check and begins as a card's does, an IBAN that passes its check, a Social Security number and an Aadhaar
  number replaced by a label such as `[card number hidden]`. The scan for orders reads the text as it was, so a value that
  is part of an order is still found; the hiding comes before the text is cut, so a number that stands across the cut is
  not half shown; the audit log says how many of what were hidden and never what they were (and nothing at all of it in a
  private session). The text on the screen and in the files is not changed, a request that you typed is yours and is not
  touched, e-mail addresses and phone numbers are left as they are (a task needs them). On the pictures of the screen that a task takes, every word of a line in which such a value was read (by OCR on this PC)
  is painted over, opaque, before the picture is sent; a picture whose words cannot be read, or that cannot be painted, goes to no model and nothing is clicked on it; and the Guardian Bee is told no such value
  from the step that it looks at. A picture that you circle and ask about goes as you chose it, and a switch that is turned on while a task runs covers what comes after, not what the task has seen. It finds only what has a shape that it knows, and OCR can miss or misread a word, so
  it is a help and not a promise: a password that has no name beside it is not found.
- **A task can read the files of one project folder, which may be hostile (AG-07).** With **Let tasks read a project folder** on (Settings > AI, off until you switch it on) and a folder chosen, the tools `project_list`,
  `project_read` and `project_search` list, read and search it: the Developer Bee has them while the bees help, the Queen herself when they are off. Nothing is changed unless the second switch below is on, and nothing is run unless you gave a test command (below). A project that was cloned or downloaded can
  hold any name, any link and any text, so both are held to rules. The folder is named by the folder window of the main process, never by a page (a page can only take it away): a folder of this PC (not a share, not a
  drive that is not known to be local), never a drive, the profile or a folder above it, one that holds, is or lies in a place that agents are kept out of (`protectedPaths`), or one in a folder of keys or of a version control, and
  reached through no link and leading where it says (a junction put on the way after it was looked at, and a drive that stands for another folder, are refused; a protected place is also held to
  where the links on the way to it lead and, on a substituted drive, to the folder that it stands for, and while that cannot be told, no folder is taken). A step is bound to the folder that was chosen when it was planned, and ends with nothing read when the switch is turned off, the folder is changed or looking at files is switched off in Guardian,
  also while it reads. Every name on the way is
  looked at without following it: a symbolic link or a junction is refused where it stands, as are files that have a second name (a hard link), that Windows hides or keeps only in the cloud, and names that Windows would
  read as something else (devices, streams, short names, a dot or a blank at the end). A file is opened and then checked again (the same file on the same drive, under a name that is still inside the folder), and read through what was
  opened. Files that hold secrets by their name, and folders of installed, built and version-control files and of keys, are never listed, searched or read, also when a search is aimed at one. A search reads at most 1,500 files and 4 MB in 5 seconds, a
  read at most 400 lines of a file of 512 KB or less, a stop ends either, and a disk that does not answer is not waited for past the time. What is not seen (zero-width and direction characters) is taken out of a file
  before it is searched or read, and with **Hide passwords and card numbers from tasks** on, the whole file is then masked before it is cut into lines or searched. **The text of a file is
  data:** it is given to the model in a block of a file, scanned for orders like all that is read, and the request is tainted from the first read (`project-files`), so that every step that changes something asks, a look-up
  on the internet asks and says that it sends what it looks up, and what the Developer Bee found is not handed, by name, to a bee that goes on the internet (the planner's own note for a bee is not checked
  for where its words came from). The audit log says "Read a file of the project", never its name or
  what was searched for. **Changing files is a second switch** (**Let tasks change files of that folder**, off): the Queen may then replace whole lines of a file, or make a new one (`project_edit`,
  `project_create`; the Developer Bee only says what to change). Each change is a `file.write` step, refused in read-only and suggest-only mode, asked in the one native window of the app with every line that is
  taken out or put in (a page cannot press it), and refused when a line has a character that is not seen, holds a label of a hidden value or is too long to show. Only a file that a read would give, without the
  read-only attribute, is changed, only when those lines are there exactly once and the file did not change meanwhile. The new content goes to a file of its own beside it, checked to be inside the folder, and
  is put in place with one call of Windows: over the file with `ReplaceFileW` (which keeps its permissions, attributes and other streams), a new file only where nothing is; the task's stop, read-only mode and
  the switches are looked at again right before that call, and a change that cannot be made leaves the file as it was (should Windows leave it under another name and it cannot be moved back, the answer says so
  and what that name is like). After the call, the file that was there is compared with the one the user was shown, and the new one with the text they were shown: where another program saved the file, or
  changed the new text, in the instant before the call, the change is undone and what that program wrote is kept beside it (never removed; a new file that cannot be read back and cannot be moved aside stays, and
  the answer says so). The file of before is removed only through a handle that no program can write through meanwhile: where another program has it open to write, it stays, and the answer names it. A file
  that Beekeeper keeps for this (`.bk-write-…`,
  `.bk-old-…`) is never listed, searched or read. The question says when the file can run as
  a program. What it does not do: the list of secret names is a list (a secret in a file with an ordinary name is read, and hidden only when it has a shape that the masking knows); and the look at a file and
  the reading of it are not one act, so a program on this PC that keeps changing the folder in step with a read could slip another file in between the checks (such a program runs as you and can read that file itself).
- **The test command of the project runs your code (AG-07c).** A **Test command** (Settings > AI, under the project folder; empty, so off, until you type one) is the only thing that a task can have run:
  `project_test` takes no arguments, so no word of a model reaches the command line, and it is the Queen's alone. Each run is a `code.run` step, high risk: asked at every level, in the one native window, with the
  folder, the command as written and the files that the task changed; refused in read-only and suggest-only mode, and not run if the command, the folder or a switch changed while you were asked, or if the folder
  has become a link since. It is run as
  you would type it (`cmd /d /s /c`, in UTF-8), held before it starts in a Windows job object that ends everything it started when it ends, is stopped (Stop, Esc in Beekeeper, the tray, read-only mode switched on, the project, its folder, its command or file access taken away) or passes 5 minutes; if it
  cannot be held, it is not run. Windows is told not to look for a program in the folder (`NoDefaultCurrentDirectoryInExePath`, so that a planted `npm.cmd` is not run), the variables whose names say that they
  hold keys, tokens or passwords, and those whose values carry a password (an address with one, a connection string), are not given to it, and the end of what it writes is data from the project (taint, hidden secrets, orders flagged), never an order. **It is not a sandbox**: the command and
  the code it runs have your rights, files that it loads may have been changed by others, and a program that asks Windows to start it outside the job (a service, a scheduled task) is not ended.
- **A plug-in is a list of addresses, approved in a window of Windows (AG-17).** With **Let tasks use plug-ins** on (Settings > AI, off until you switch it on) a task may call the tools of the plug-ins that you
  approved: no code of a plug-in runs. A `plugin.json` names at most four public https hosts and, for each tool, one address with places for checked, percent-encoded values; anything else, text that reads like
  instructions to a model or hidden characters make it unusable. It is approved in the one native window of the app, which shows all of it, and what is approved is its digest: a file that changes is not used until
  it is approved again, the pins are a file that only the main process writes, and a page names a plug-in by its folder and nothing else. Every request is a `plugin.call` step: Guardian asks with the whole address
  at every level and refuses it in read-only and suggest-only mode and for a task that was given your memories; the request is made with the checks of a web page that is read (below), and the answer is untrusted
  data of the web. Removing the approval, or switching plug-ins off, stops what is under way. What it does not do: it cannot vouch for a site: a value of a request goes to it. See [docs/PLUGINS.md](docs/PLUGINS.md).
- **A task can read a web page, at an address that is shown whole and checked twice (AG-03).** With **Let tasks read web pages** on
  (Settings > AI, off until you switch it on), the tool `fetch_page` reads the words of one page: the Scout Bee has it while the
  bees help, the Queen herself when they are off (so the planner, which has the notes and the memories, does not read from the
  internet while a bee that knows nothing of you can). The step is `net.fetch`: medium, about no app, so it asks at every level of
  autonomy and is dropped in read-only mode and in suggest-only mode, and the question carries the WHOLE address (no more than
  300 characters, with no space or character that a question cannot show: an address that does not fit is neither asked about nor
  read); the audit log says only "Read a web page". The address must be https, the name of a site (no number, no `localhost`, no
  name of a network, no user name) and the usual port, and it is checked again where the connection is made: the name is looked up
  once, EVERY address that it has must be one of the public internet (the blocks of IPv4 that are not, and of IPv6 only 2000::/3
  less the blocks for documentation, protocols and tests, an IPv4 address inside a mapped, NAT64 or 6to4 one being held to the
  rules of IPv4) and lie on none of the networks that the adapters of this PC are on (the printer of a home network has a number
  of the same /64 as the PC, though it looks public), and the connection goes to an address that was checked, with the name
  kept for the certificate and the Host line, so that a name that changes its answer in between (DNS rebinding) leads nowhere.
  The addresses of a name are tried one after another when one of them leads nowhere (a route of IPv6 that is broken is no reason for a
  site that has an address of IPv4 not to be read): the two kinds take turns, at most four are tried, each of them is one of those that were
  checked, every connection verifies the certificate for the name of the site, an address that is not the last one has 3 seconds to
  answer, all of it is inside the 10 seconds, and once an answer has begun the page is read from it or not at all. A stop that comes as the
  look-up ends is not lost: no connection is made for it.
  What Beekeeper cannot know is how Windows routes a number that looks public and is on none of those networks (a service of a
  company that is reached over a VPN, on numbers of the public internet, with a certificate for its name): it is read when the
  user approved the address, which the question shows whole, and that approval is the last line (c-sec review of AG-03, alert 1). It sends no cookie, no sign-in, no
  Referer, asks for no compression, uses no proxy and follows no redirect (the answer is told, with an address that may be read,
  and the task has to ask for it, and the user is asked again); it reads text only, no more than 1 MB after unpacking and for no
  more than 10 seconds, and a stop ends it. The switch is held again when the step runs, so that a switch that is turned off while the
  question waits ends it; read-only mode and suggest-only mode are held again after the answer (by the gate), and not in the few
  seconds of the look-up and the connection that follow, as for every step that is under way (a stop ends them). Once what the user
  asked Beekeeper to remember was given to a model of the request, no step that sends an address is done (`memory-given`): the
  address could carry it. The mark is made at the moment that a model is given the memories (the `memory` event of the run, `TaskTree.markMemoryGiven`),
  and not when its turn is over: a model that failed after it, a fallback that answers without them and a bee that is still being answered
  while another asks for a step were all given them. A bee that runs beside the
  Memory Bee has no way to get what it says (a part is given the answers of earlier bees only), and every step that begins after it
  is dropped. The words are what a reader would see (`htmlToText`: scripts, styles, frames, drawings, objects, canvases and
  templates are dropped, with the templates, drawings, objects and canvases that are in one inside it as a browser has them, and a
  slash before the `>` means nothing but in a drawing or a formula, so that `<script src="a.js" />` has the rest of the page in it
  and `<div hidden/>` hides what follows; comments, hidden elements and tooltips are not given to the model and are only checked for
  orders, and so is what a browser does not show though nothing hides it: a dialog that is not open, the body of a details that is not
  open (its summary is shown), the suggestions of a field, the brackets of a ruby, the fallback of a video or a sound and the words for a
  browser with no frames; an element stays hidden until its own end tag, whatever is opened in it, though only 512 open elements are kept: the end tags of those that were not
  kept are counted by name and end them first; a box of text is read to its own end tag as text, with its character references and none of its tags; the markup is read once, forwards,
  and the markup that ends inside a tag is not words, so that no page costs more than its
  length), the title and the words of a picture are cut to 200 characters after what they hold was hidden (the switch of Guardian, `guardian.hideSecrets`, is asked as the page is read), so that a number that stands across the
  cut is not left as a piece that no longer looks like one, they come in a block of the web, and a finding taints the request. The letters of a page are read from a byte
  order mark first (a PowerShell that writes UTF-16 puts one), then from the header, then, for a page of HTML only, from a `<meta>` among its first 1024 bytes that is not in a comment, a script, a style, a title,
  a box of text or the value of an attribute; a page of JSON or of text is never read for a tag, and UTF-8 is the last. A style sheet is not read: what it hides is shown. A page is
  never run, saved or shown as it is. This does not keep a page from telling the model what to do: the gate does, as for any text
  that is read.
- **What runs on this PC has a permission of its own.** The look of a task at the programs that run, the startup items, the
  services, the network and the error log (the PC doctor, which comes in the next versions) is the step kind `system.inspect`, which
  needs the permission **What runs on this PC** (Settings > Guardian: never, ask for each task, always; it asks by default; the question says that
  what is found is told to the AI model that plans the task) and is
  asked of the gate like any other look. The plain figures of "system info" and "battery" (`system.info`) need none. A change of the
  permission is written to the audit log with the others.
- **The PC doctor reads numbers, and closes only what it measured.** Its helper scripts (`resources/scripts/doctor-*.ps1`) are ASCII, read the processors, the processes, the drives and the engines of the graphics
  processor from WMI classes (which are called the same in every language of Windows), and print numbers and, for what they could not read, one word of a closed
  list (denied, unavailable, timeout, ...), never the text of an error, which can hold a path or a name. Each reply is held to a strict shape before anything is made
  of it (a field that is not named is refused), and the name of a program is used only when it is a plain name (letters, digits, blanks and a few marks, on one
  line, at most 60 characters, nothing that cannot be seen or that turns the text round). The doctor may do one thing to a program: ask it to close, or, as a second
  question, end it by force. Each is a step of Guardian of its own kind (`app.close`, `app.forceClose`), always asked, with the program named in the target so that the
  rules for apps hold; the question is made from the offer that was made when the PC was measured, and a model can only name an offer by its number (`^f\d{1,4}$`):
  it can not name a program, a process or a way. An offer belongs to one task, can be taken up once, stays good for half an hour, is void when a newer check is
  made or the doctor is switched off, and only one fix runs at a time in the whole program. The closing script holds each process to what was measured: its id, its
  name (sent as hexadecimal, so that no name can be read as a part of the command line) and the moment that it began; a process that is not that (Windows uses
  an id again) is left alone, and the script never closes itself. It takes hold of each process by a handle of its own before it reads any of that and keeps it to the
  end (Windows gives an id to another program only when no handle to the first is open), so that what was checked is what is closed or ended; a process that it cannot
  hold (one that runs with more rights) is left alone. The helper is also held to read-only mode while it runs: switched on after the last question, it ends the helper as a stop
  does, and what a helper that was ended in the middle did is told as not known. The programs that the commands never close (Windows, its security, Beekeeper) are never offered, and
  are refused again before the script is started, whoever asks; the desktop shell (File Explorer) is among them, though a command may be told to close it: a program that
  the doctor picked by a figure is not a program that you named. The audit log says what kind of step
  it was in fixed words and never names the program. What was found is kept in memory for the task and forgotten when it ends, when the doctor is switched off and
  when Beekeeper ends. **A task that goes on does not give it to a model again** (c-sec 211358 F1): what a check or a fix told the planner is not kept for longer than its offers (half an hour, and until the
  doctor is switched off), and before every request to a model the conversation is cleared of what is over, with what the model said or asked after it and the arguments of the calls it made after it (the words
  of the user, and how each step ended, stay, so that a "no" is still a "no" and nothing is done twice). A bee's report that was made from it carries the same limit: it is cleared where it was given, and is
  not passed to another bee after it. What this does not reach: what the model of a cloud provider was already sent is with that provider, and the answer and the cards of the task stay with the finished task as above.
- **The check of the network says words and numbers, and sends nothing.** `resources/scripts/doctor-network.ps1` reads what Windows already knows (the network interfaces of
  .NET, the answer of the network list manager that Windows keeps for its own icon, and the proxy values of the user in the registry) and, told `-Probe 0` (what it is told, unless the
  user switched the internet checks on), sends no packet and no request. It takes no argument but that one (a number that is 0 or 1; anything else is refused), and what it prints is a
  word of a closed list for each thing (the kind of adapter, whether it has an address that a network gave, a way out, whose name servers it uses, what Windows says that it reaches, the
  kind of proxy) and a speed: the name of an adapter, the name of a network, an address, the name of a server and the text of a proxy setting are read to be told apart and are never
  printed, and the schema that holds the reply has no field that could carry them (a field that is not named makes the reply no reading). It is the same step kind (`system.inspect`) and
  the same permission as the rest of the doctor's looks, takes no argument from a model and cannot be pointed at a host.
- **The internet checks ask one address, and only when the user switched them on.** The setting `doctor.internetChecks` is off by default and is a switch of its own on the Doctor page.
  Only with it on does the tool `test_internet` exist (it is asked of the planner's toolbox at every look-up, so the switch takes effect on the very next call, and it ends the checks that
  are under way); the check of the network never makes them, whatever the switch says, and the service judges a reading by none of what it says of the internet when it was not asked for
  it (a reply that has the findings of the checks when `-Probe 0` was given is no reading). `test_internet` is a look at this PC for Guardian (`system.inspect`, the same kind and the same
  permission as the check of the network, whose findings it includes: "Never" refuses it and "Ask" asks, once for the task; c-adv F1, which found it under `info.lookup`, a gate with no permission to look at the PC), has no argument, and is the Queen's
  alone: the Doctor Bee, which may not use the internet, is not given it. **And only for a request about the connection** (c-sec 170311 F1): the tool is there only while what the user said to the request (the request, a change of it or an answer, never a note that a model wrote) is about the internet, the Wi-Fi or the network, or while the user runs a saved workflow, which they approved as a whole; a model that is asked about anything else cannot call it, whatever it read, and whether the permission was given before does not matter. Nothing of the task goes to the internet (the words that are asked are fixed, and are said in the question when one is asked: a task that was allowed to look at the PC already, or Guardian set to Always, is not asked again), so the internet itself is the user's switch and not a second question. The helper asks the router of this PC (a ping, four times: it never leaves the network of the user), the name of
  `www.msftconnecttest.com` through the resolver of the PC, and, only when the name was found, `GET http://www.msftconnecttest.com/connecttest.txt`: the address is written in the
  script and is no parameter (the functions that make the checks take it as a parameter of their own so that the tests can ask a server of the machine, and only the script calls them,
  with its constants, which a test holds to the one address). The request follows no redirect, sends no credentials, no cookie and no referrer, announces itself as "Beekeeper PC doctor
  (connection check)", is held to five seconds for the whole page, reads at most 256 bytes and prints none of them: only whether they were the words that the page holds ("ok"), something else or a redirect
  ("portal", which is what the sign-in page of a public network does), an error ("failed") or too slow ("timeout"). What the helper prints is counts, times and those words: no address that
  answered, no page. It goes through the proxy that Windows is set to use, as a program of the user does, with no credentials of its own. The router that is pinged is that of the way that Windows' routing table
  names for the address that the name was found at (none when it cannot be told, or goes through a VPN). Without a proxy, a page that does not come by its name is asked for once more at the IPv4 address that
  the name was found at, by the same name, so that a broken IPv6 route does not read as no internet.
- **The check of the system log counts a short list of events, and says that a log is evidence and no proof.** `resources/scripts/doctor-events.ps1` reads the System log of Windows
  (never the Application log, which any program can write, and never the Security log) with one `Get-WinEvent` query for each id of each provider of a closed table (`src/shared/hive/doctor/events.ts`,
  held to the table that the script has by a test): the records of those ids, at the levels critical, error and warning, in the last 7 days, the newest 1000 of each id (an id that
  wrote more is told as "at least"; a provider that cannot be read, or is not reached in the time that the check has, is named as one and is never taken for nothing, what it read of the ids that it
  did reach stands (a query that fails costs only its own id, and the time spent costs the ids after it), and what the other providers
  of its area counted is told as "at least" with its name). It never reads the message of a record, never renders or prints one, and of the
  values of a record reads only the first of the blue screen (the hex code at its very beginning, which the schema holds to `0x` and up to eight digits); what it prints is, for each id,
  level and code, how many records there are, on how many days, when the newest was written and whether the query was cut, and the schema that holds the reply has no field that could carry
  a message, a path or a name (a field that is not named makes the reply no reading, as does a stop code with a pair that has none, a group twice, or a window that was not asked for). What
  the user is told of an event is written in the table of the doctor, never what a record said, and the names of providers that are not in the table are never told. A record can be written by
  whoever may write to the System log, so what it says is evidence of what Windows recorded and never proof of what is wrong now, and the words say so. It takes only the days and the number
  of records (two numbers, in a range), cannot be pointed at another log, and is the same step kind (`system.inspect`) and permission as the other looks of the doctor, the Queen's alone
  (`check_events` is in `QUEEN_ONLY_TOOLS`), with nothing sent and nothing changed.
- **The check of what starts with Windows reads five fixed places and tells no command; the one change that it can make is the switch of one entry of the user's own list.**
  `resources/scripts/doctor-startup.ps1` reads the Run keys of the registry (of the
  account, of all accounts, and of all accounts for 32-bit programs: the 64-bit view of the machine's keys is asked for by name) and lists the names of the files of the two Startup folders,
  and the key of approvals (`Explorer\StartupApproved\...`) that Task Manager keeps for each, to tell whether an entry is on (the first byte of its value: 2 and 6 on, 3 and 7 off, anything
  else, or a value that is not bytes, not known, never taken for on or off). The places are a table in `_doctor.ps1`, held to the closed list of the doctor (`STARTUP_SOURCES`) and to the exact keys by tests; the script
  takes one number (how many entries of a source to tell, 1 to 40) and nothing that names a key, a folder or a program, and it opens each key for reading only (a test holds the code
  free of every call that writes, deletes or starts something). It never prints a command, a path or an argument, and no text of an error: of an entry it prints its name (when it is
  at most 64 characters, and the doctor tells it only when it is a plain name of at most 60), the program that its command starts, only when that is certain (a path in quotes, or with no blank, that ends in
  `.exe`: the file name, with no `%variable%` expanded; a command with blanks and no quotes, a script, a launcher such as `cmd`, `rundll32` or `Update.exe`, a browser, a command of more than 1024
  characters or one with a quote that is never closed gives no program), and whether it is on. The schema that holds the reply has no field that could carry a command, and a reply that no
  script that is right could write (a program for the file of a folder, a name twice in a source, more entries than a source is read for, a source unread or cut that no gap says so) is no
  reading. A source that could not be read is named and never taken for one that is empty, and one with more entries than are read is named as cut (and told "only part of it could be
  read"). The doctor suggests turning off only a program of a small table of consumer programs that the user opens by hand (`src/shared/hive/doctor/startup.ts`: Spotify, Steam, Epic Games
  Launcher, Skype, Zoom, uTorrent, Telegram, Viber), by the program that the entry starts and never by what the entry is called, so a name that an entry gives itself decides nothing; a program
  that is not in the table is counted and never suggested. It does not read the scheduled tasks, the services, the entries that a policy sets or the entries of other accounts, and says so at
  the end of what it tells. Of the apps from the Microsoft Store it reads only the family name of each package and the state of its startup tasks (`HKCU\...\AppModel\SystemAppData`), read only:
  nothing is changed or offered for them, and only the exact family name of a publisher's own package is taken for one of the programs of the table, since any key of the account can be named. **It never makes this PC contact another computer to list a Startup folder:** the text of the folder is asked of Windows without verifying it (`Environment.GetFolderPath` with
  `DoNotVerify`: by default it looks for the folder, which for one that is redirected to a share is a call to the server), and the folder is listed only when it is written in full with a drive letter, is on the drive that
  Windows is on (a drive of another letter may be a share, and asking a drive what it is can ask the server) and has no link in its path (a symbolic link may lead to a share). The parts of the path are asked about one by
  one from the drive down and never below a link; a folder that does not pass is not listed and is told as `declined` ("it is kept on another computer or drive, or reached through a link, so it was not looked at"),
  never as empty, and the other sources are read as usual. A test holds the script to one place that asks a folder what it holds and one that asks what a part of a path is. **What this does not promise:** the check and
  the listing are two steps, so a link that is made between them (by software that runs as the same user) is not caught, and a Startup folder on another local drive is not read either. It is the same step kind (`system.inspect`) and permission as the other looks of the doctor, takes no argument from a model, and is the Queen's alone
  (`check_startup` is in `QUEEN_ONLY_TOOLS`), with nothing sent.
- **Turning a startup entry off is one write of one value, held to the entry that was looked at, and what it promises is narrowed.** The offer exists only for an entry of the user's own list
  (the Run key of the account) that is on and starts a program of the table, and for no other: the entries of all accounts and the Startup folders are listed and never changed (they would need
  more rights than the user has, and a shortcut cannot be read for what it starts). The reading gives the entry a private identity (the name of its value in hex, the kind of the value, the
  SHA-256 of its command as it is written, which has no hash for a command that is not UTF-8, and how the entry was approved), which is kept in the offer, frozen, and is never shown, said, put in
  evidence or sent to a model: a model, the page or an entry can only choose among the offers that code made, by their ids. Guardian is asked as for a setting of Windows (`system.setting`:
  high risk, always asked, the rules of the user for the program hold, read-only mode refuses it, Esc ends it), with fixed words for the audit log. `resources/scripts/doctor-startup-off.ps1`
  takes one text, the identity, matched against a strict shape before anything is read (a bad shape reads and writes nothing); it reads the value again and refuses (`changed`) when it is not there,
  when its name is not the name that was looked at letter for letter, when it is of another kind, when its command has another hash or none, or when its approval is not as it was (another state,
  another length, or another kind of value, which is never written over); an entry that is off already is left as it is. It then makes **one write**: the twelve bytes that Task Manager writes
  (03, the flags as they were, the moment) as the value of that name in `HKCU\...\Explorer\StartupApproved\Run`, the one key that it opens for writing (and makes when an account has none).
  It never writes under `HKLM`, never deletes a value or a key, never touches the Run value and starts nothing (tests hold the code free of every such call and of every way to name a key).
  It reads the key back and says `turned-off` only when it reads as off; a refusal by Windows to write is `denied` (nothing was written); any other failure after the write began, and a read-back
  that fails, is `unknown`, which the words tell as "I do not know whether the entry was turned off" and never as "nothing was changed". **What this does not promise:** the registry has no lock
  and no transaction, so the entry is looked at again and then written, which are two steps of one script, and an entry that is replaced between them (by software that runs as the same user, which
  could do anything to the Run key) would be turned off though it is not the one that was looked at; the switch is reversible in Task Manager and in Settings > Apps > Startup, and the words of
  the result say where. It does not promise that the program will not start (another entry, a scheduled task or a shortcut may start it, and the words say so), nor that the next sign-in will be
  faster (nothing is measured). It is not in the register of what can be undone (GU-18): Windows turns the entry on again in the two places that the words name, and a second place that remembers
  would be a second thing that can be wrong.
- **Explaining an error code reads nothing, sends nothing and says only the words of its table.** The tool `explain_error` (`src/main/hive/doctor/tools.ts`) takes one text of 1 to 160 characters (a strict schema, nothing
  else) and finds a code in it with fixed patterns (a value in hex, a name that the table has, a 32-bit number in decimal, an error number, or an event with a provider of the table and its id); the table
  (`src/shared/hive/doctor/errors.ts`, about a hundred and forty codes, the stop codes of `stopcodes.ts` and the events of `events.ts`) is code, and the words of an answer are in it. **The answer never repeats a word
  of the text that it was given** (not a name that the table lacks, not a provider that it lacks, not the words around the code), so an instruction that is pasted with a code reaches nobody, and for a code that is not
  in the table it says only what kind of code it is and that anything more is from general knowledge and a guess for this PC. It opens no file, key, process, log or connection, runs no helper and starts nothing; it is a step of
  the plan of kind `info.query` (risk observe, no capability, so nothing is asked) with fixed words for the audit log ("Explain a Windows error code") that say nothing of the code, and it is the Queen's alone
  (`explain_error` is in `QUEEN_ONLY_TOOLS`, so no bee has it). What it says to try first is advice in words: nothing is run for it, and a check or a fix that it names is a step of its own, which is asked as any step is.
- **The check of the services asks a closed table of services by name and no other, never uses WMI, and tells no service that is not in the table.** `resources/scripts/doctor-services.ps1` asks about the
  thirty-two services of Windows that are in `src/shared/hive/doctor/services.ts` (held equal to the table that the script has by a test), each by its short name with `Get-Service -Name`, which asks the Service
  Control Manager about that one service: nothing is enumerated, so a service of another maker is not read, counted or named, and a name that is not in the table is told as no service. **WMI is not used**, because
  asking WMI starts the WMI service when it is stopped and enabled, and a diagnosis must not change what it looks at; a test holds the helper free of every WMI and CIM call, of everything that starts, stops or changes a
  service, and of every write. How a service is set to start (automatic, delayed, manual or Disabled) and which services it needs directly (`DependOnService`; a group of services is not judged) are read from the key of
  the service in the registry (`HKLM\SYSTEM\CurrentControlSet\Services\<name>`, opened for reading only; a value that is not as expected is `unknown` and never one of the others). It never reads the command of a
  service (`ImagePath`), the account that it runs as (`ObjectName`) or its description, and prints no name that Windows gave: what it prints is a name of the table, a word of a closed list for each state and start,
  numbers, and days as numbers. The schema that holds the reply has no field that could carry anything else, and a reply that no script that is right could write (a name that is not in the table, a service twice, a state
  or an id that is not in the closed lists, a day that is not a day, more days than records, records of an id that are more than the log gave, or a reply that does not account for every service of the table and every id
  of the log without saying that it was not read in full) is no reading. For the log it makes one `Get-WinEvent` query for each of eight ids that the Service Control Manager writes (7000, 7001, 7009, 7011, 7023, 7024, 7031,
  7034), at the levels critical, error and warning, for the last 7 days, the newest 1000 of each id, with the deadline and the partial results of the check of the system log (an id that is not reached is named as one, never
  taken for nothing, and what was read of the others stands). **A record names its service by a value that is only matched**, to the short names and the display names of the table (read from this PC, never printed); a
  record that matches none of them, or a name that two of them have, is counted as a record of no service and never as the service of another maker, and what the user is told is "Windows recorded N reports ...": the
  log is evidence of what was recorded and never proof of what is failing now. The tool `check_services` takes one optional word of a closed list (all, updates, network, sound, printing, security, system, devices), so
  nothing that a model writes names a service, a key or a log. It is the same step kind (`system.inspect`) and permission as the other looks of the doctor, with fixed words for the audit log, and the Queen's alone
  (`check_services` is in `QUEEN_ONLY_TOOLS`); nothing is offered, because the doctor starts, stops and changes no service, and nothing is sent. **What this does not promise:** the deadline cannot interrupt a
  `Get-WinEvent` that blocks (the time limit of the runner is the last wall); a record that anyone who may write to the System log wrote under the name of a service of the table would be told as a record of that service;
  which value of each record holds the name has been taken from the public descriptions of the records and has not been checked on Windows; and a service is told as it was at the look.
- **The check of the crashed programs reads two records of the Application log, and of each only a name and a code.** `resources/scripts/doctor-crashes.ps1` asks the Application log once for each of two records
  (`Application Error` 1000 and `Application Hang` 1002), at the levels critical, error and warning, for the last 7 days, the newest 1000 of each, and keeps of a record the first value (the name of the file of the
  program, only when it is a plain name: a path or anything else is told as no name) and, of a crash, the seventh (the code of the exception, only when it is eight hex digits). The other values (paths, versions,
  modules) are in the record that the script holds while it reads it and are never printed, and no rendered text is read. **Any program can write to the Application log**, and it holds the crashes of every program and
  account of the PC, so a name from it is data: it is inside the reply that the model is told as data, nothing is offered from it, and the words say that it is what Windows recorded in the past. The tool `check_crashes`
  takes no argument, is the same step kind (`system.inspect`) and permission as the other looks of the doctor, the Queen's alone, and what it told is forgotten as theirs is. **What this does not promise:** which value
  of each record holds what has been taken from the public descriptions of the records and has not been checked on Windows.
- **A saved diagnostic report is a new file that Guardian asked about, written from what the checks found and nothing else (DO-15).** The tool `save_report` takes no argument: the text of the file is made by
  `src/main/hive/doctor/report.ts` from the checks and fixes of the request that the doctor keeps in memory (as long as what it finds is kept), each in a fenced block longer than any run of backticks in it, so that a
  program name cannot become Markdown, and never a word of a model. The name is fixed (`Beekeeper report <date> <time>.md`), the folder is `Documents\Beekeeper\Reports`, the file is opened so that it never replaces
  one, and nothing is written when `Beekeeper` or `Reports` there is a link. It is a `file.write` for Guardian (asked, refused in read-only and "Suggest only" mode), is refused in a private session and when the
  doctor is off, is the Queen's alone, and the model is told the folder as Windows shows it and not its full path (which holds the account name). Whether it may still be written is asked again right before the
  file is made and once it is written (the stop of the step, read-only and "Suggest only", the switch of the doctor, the privacy of the request and a private session that is on now, and whether what the text was
  made of still stands: nothing of it over its time, the doctor not switched off meanwhile, no memory in it forgotten since): a no, or a stop while it is written, leaves no file, and only a file that this save made
  is ever removed; a file that Windows holds is removed again for about a second, and one that still cannot be is named to the user as left behind (by a notice of the PC too, as a stop can drop the answer). A
  Documents folder on a network drive (a mapped letter too), one that a link (at it or above it) leads to a share or somewhere that cannot be told, or one
  in OneDrive (or that a link leads into it) is said in the question, and so is a folder whose drive Windows cannot tell. Each check asks Windows where Documents is (Electron keeps the first answer), and the report is written into the very folder that the question named. **What this does not promise:** the check for a link and the write are two steps, so software running as the same user that swaps the folder between them is not caught.
- **The health view of Settings > Doctor is a read for the user, not a step of an agent (UX-14, DO-01).** Its IPC channels (`doctor:live`, `doctor:check`, and `doctor:checkUnderWay` and `doctor:pendingCheck` for a check that
  goes on while its page or window is closed, or that is shown again) are for the settings window only (the dashboard of Settings reads `doctor:live` too, only while the doctor is on). The figures that are
  read every two seconds come from the runtime of Beekeeper (no helper is started); the check runs the same two helpers and rules as a task's, makes no offer, and one check runs at a time. Both are refused while
  the doctor is off or Guardian's permission for what runs on this PC is Never, asked again when a check is back; with Ask the user's click is the yes. Nothing is written to disk, audited or sent. The emergency stop ends a
  check as it ends a task's (Esc in the bar, or Settings > Guardian > Stop now). The last check is kept in memory for half an hour, so that a page opened again shows it, and let go when a switch of the doctor turns, the memory is forgotten, a private session begins or ends, or Never is set.
- **What the doctor remembers is a sealed list of its own rule names, days and, for a fix that helped, a program's name (DO-16, ME-06).** `doctor.remember` (off) writes `%APPDATA%\Beekeeper\doctor-history` with the sealed store that the memory uses (AES-256-GCM, the key
  sealed for the Windows user): for each kind of problem that a task's check found with a warning or worse, the rule's name (a closed list, held by the schema) and the day; no figure, path or word of a model can
  be in it. The one name that can be is that of a program whose closing, approved by the user, was measured to help (the memory or processor figure fell by about what was expected): it is held to the same filter as a
  name that is read, kept with the day, and said by a later check that finds the same problem as "it got better after" (never "because"). It is written only when the task ends (dated by when it was seen), under the store's
  epoch of the task's first note, and not at all for a private task or session or once it was forgotten or switched off meanwhile; entries older than 90 days are taken out of the file at the start, every few hours,
  when the page is read and when a check uses it. A private session that begins while the doctor is working for a request keeps that request private for the doctor after the session has ended too: nothing of it is
  remembered, said from memory or saved in a report. A check that said something out of it is forgotten, and a report loses it, once it is forgotten or switched off. A later check says "an earlier check on another day
  found this too", which goes to the model with the check's findings (cloud models included: the switch says so). **What this does not promise:** software
  running as the same user can read or delete the file as it can the memory's.
- **The notices of the doctor look only at figures, seldom speak, and keep only when they last did (DO-17).** With "Tell me when something needs attention" on (off by default) the main process reads, once a minute,
  how busy the processors are, the memory in use and the room on the drive of Windows from its own runtime: no helper, no program, no file, no model, nothing sent. Nothing is read in a private session, while Guardian's
  permission for what runs on this PC is Never or while the session is locked, and a look that was under way when a switch or the session changed is thrown away. A notice has fixed words, is silent and of the kind that
  focus mode holds back; it needs a level of a problem in three looks in a row and comes at most once a day and once a week of one kind. Its time is written, sealed (`doctor-notices`, emptied by turning the switch off),
  before it is shown, and a notice whose time cannot be written is not shown; one that was not shown after all (a lock or focus mode meanwhile) is taken back; a damaged file is removed (no copy is kept) and counts as a
  notice just made.
- **The history of how busy the PC is holds numbers only, and is read only for a task that may be told (DO-11).** With "Keep a history of how busy this PC is" on (off by default), the same look once a minute is added to
  a ten-minute bucket of means and counts (`doctor-trends`, the sealed store of the memory; no program, file or name; 7 days unless the settings file says otherwise). It is made and read only while the switch is on, no
  private session is and the look was begun under them (an epoch), and turning the switch or the doctor off empties the history and removes the folder. While a removal is under way or has failed (a mark beside the
  folder keeps that across a restart; a mark that cannot be taken away counts as a failure) nothing of the history is read or added to; the Doctor page says so and offers to try again, as does every hour and every
  start. What is older than it is kept is taken out of the file at the start and every
  hour, in a private session too (taking out is all that is done then), also while no look is made; a file that cannot be opened is removed when the history begins again, never put aside (the same for the other
  folders of the doctor). A check asks for the privacy of the
  task before the file is read, and the findings it makes are fixed words around those numbers.
- **The check of the background looks and does nothing (DO-07).** `check_background` (the Queen's alone, the same `system.inspect` question as the other looks) reads the programs as `check_pc` does and, with
  `doctor-background.ps1`, for the processes without a window: whether the file is under a Temp folder or the Downloads folder (named from the variables of Windows and the registry, nothing asked of the folder) and
  whether it has a signature inside it, asked only for a plain path on the drive of Windows (no share, no link); no chain or revocation is checked, so nothing is sent. No path leaves the helper, nothing is
  ended, scanned or changed, and no program is called harmful: a warning is only "no signature inside, from Temp or Downloads".
- **The screen engine is a program from outside, so it is pinned, checked and kept on a short leash.** Working the
  screen is done by DeskDive (open source, MIT or Apache-2.0), which you download once from its own GitHub release. The
  version and two SHA-256 sums (of the archive and of the program inside it) are part of Beekeeper: a download that
  does not match is thrown away, the archive may hold that one file and nothing else, and the program is checked against
  its sum again every time it is started, so a file changed afterwards is never run. It is started with no shell, the
  arguments as a list and an environment without any key or token of Beekeeper's, only by the Queen's screen tools after
  Guardian said yes, never by a model's words. Those tools make a task look before it acts, check right before a step
  that the window in front is the one you were asked about (your answer is a click in a window of Beekeeper's own, which
  takes the keys: the window you were asked about is given them again first, when it is still there as it was and a
  window of Beekeeper's has them, and so is, before a look, the window that lies under the bar, which is the one that had
  the keys before the bar did: a window that the task switched to since its last look is the one that is looked at, and
  not the one that it looked at then (never one that is always on top, that lets clicks through, that is
  Beekeeper's own, whose program Windows cannot name or that is never looked at); one that you went to meanwhile
  is left alone, and so is every window once the task was stopped, whatever was still on its way to Windows; the step is
  not done), press only keys on a short list (never the Windows key; Alt+F4
  and Delete always ask, and so do the keys that send a message: Ctrl+Enter wherever it is pressed, Enter in a chat
  program or a chat page (one list of services, told by the program and by what the page is called: Slack, Teams,
  WhatsApp, Mattermost, ChatGPT, Copilot and the like), Alt+S and F9 in a mail program or page, and a line break typed in a chat; a paste, Ctrl+V or a control that says Paste, needs the clipboard permission as reading the
  clipboard does, and is refused while it is off, which is how Beekeeper starts), refuse to type text that looks like a
  password or a key (also when it is typed in pieces over several steps, by text or by keys: what a task typed is
  followed as the text of a field with its cursor, through typing, Left, Right, Ctrl+Home, Ctrl+End,
  Backspace and Delete, and each step is held against the field it would make, with invisible characters left out as a
  reader leaves them out. What a step typed or moved is taken into the field only when the engine says it did it: a
  step that is declined, denied or refused is not counted, and one that the engine only holds for you, or that ended in
  doubt (no answer, a crash), may or may not have been done, so the cursor is not followed after it. A click, Home, End, a
  shortcut or any key that cannot be followed loses the cursor, after which the pieces that are typed one step after
  another are tried as one piece at every place of what was typed, also with what stands between the pieces deleted, and
  a deletion is tried for each character of what was typed (a colon, or a letter in front of a key, is all that can keep
  it from being one); Enter and Tab put the line break or the tab in at the cursor and take the cursor away, as a key
  that may as well send a form or leave the field. When you take over the mouse or the keyboard while the task waits,
  what it typed is followed no more: you may have put the cursor anywhere in the field, or changed the text, so every
  typing and deletion after that asks, whatever the level and the rules say (also where the task had typed nothing yet:
  what you put in the field is not followed either), and a fresh look does not bring the old
  cursor back. Where the text can no
  longer be followed (typing or deleting again after something was typed or
  deleted since the cursor was lost, or after a key moved it), the step asks, whatever the level and the rules say, as
  it cannot be held against what the field really holds; so it does where something may be selected (Shift with an
  arrow, Home or End, Ctrl+A, a drag, a double click), since typing then replaces all of what is selected and a deletion
  takes all of it, and for a cut, a paste, a symbol typed with Shift (a character that is not told), a chord that
  deletes a word, any other chord with Control or Alt that a program may answer as it likes (undo, redo, a line
  deleted, a command of a menu), and every function key (Notepad puts the time and the date in with F5, Word types
  again what was typed with F4, a cell is edited with F2: none is known to leave the text as it is, and the text that was
  put in may end in what makes a key of what is typed next). When text that cannot be told was
  typed over, cut, deleted by a chord for a word or pasted, put in (a symbol, a chord that a program answers as it
  likes), or a character was deleted that was not known (where the
  cursor was lost, or when the engine did not say that it was done), or a second run of pieces began after the cursor
  was lost (where it stands in relation to the first is not known), what the field holds is no longer what is followed (the colon
  that kept a key from being one may be gone, or the start of one came with the clipboard), so every typing and deletion
  after it asks as well, for the rest of that task, however the first question was answered; a task does not type more than 3,000 characters by itself. The
  limit: a secret put together after the cursor was lost by edits that you then allow one by one is as safe as your
  answers are, so this is a guard against a model that splits a key to get it past, and not a promise that no key can
  ever be put together on the screen), and treat everything the program
  answers as data: parsed against a schema, window titles cut to one clean line, its own words never shown to a model.
  A click, a scroll, a pointer move or a drag goes to the window under the pointer, not to the one in front, so Windows
  is asked which window that is (both ends of a drag, which must be in one window) and Guardian is asked about that
  program and that window, and again right before the step: it is done only if the very same window (the same handle,
  program and title) is still there. Where Windows cannot say, or says a program it cannot name, nothing is done, and
  a step in a window of Beekeeper's own (the bar, a question, the settings) is never allowed, by the pointer or by the keys.
  A click or a drag is also held to what is written at its place right before it is done: the words are read again from
  a picture of the screen as it is (not the one that was looked at, which may be seconds old, and taken after the mark
  that shows where the step will land has gone: a mark that was drawn and cannot be taken away stops the step, since it
  would be read with the place, and the program saying that it could not clear the marks, in a result that is marked as
  an error, is as much a mark that could not be taken away as a call that failed), and a place that now says
  something that sends, deletes, pays, installs or pastes, other than what the user was asked about, or where nothing
  can be read any more, is not pressed: the task is told that the place changed and looks again, and the click it then
  plans is judged, and asked about, by what is there now. Every such word counts and not only the first, and each end of
  a drag is held to what it said by itself, so a place that read Delete cannot hide that it now reads Delete Send, and
  the words of one end cannot cover a change at the other. What can still change is what changes while the picture is
  read, which is a matter of a second or two.
  What is typed, pressed or pasted in File Explorer (its address bar starts programs, as does Enter on a file) or in the
  Start menu and search, and every click or drag in File Explorer, the Start menu and search, always asks, whatever the
  rules and the level say: a double-click on a file in File Explorer runs it, and the same program is the desktop and the
  taskbar, so allowing File Explorer does not let a task click there on its own.
  A label or a window title is read as a person reads it (hidden characters are dropped, full-width letters become
  ordinary ones) before it is matched against the words that make a step ask, such as Send, Delete or Sign in; letters
  of another alphabet that only look like Latin ones are not recognised. A title is kept to 300 characters: a window
  whose caption is longer is marked as one whose title is not known whole, and a rule that names a word of a title is
  held to it as if the word were in the part that was left off (never and ask apply, an allow does not), so it is not
  looked at when the rule is never, and a click or a key in it always asks.
  What a model calls a control ("Continue") is only its word for it, and it can make a step more careful but never
  less: the words at the place of every click and drag are read on this PC as well (from the same picture the model was
  shown, with where each word is, also for a click that the model calls Paste), and a button that reads Send or Delete
  asks whatever the model calls it (a control of two words that is risky only together, "Don't Save", "Run anyway" or
  "Sign out", is read whole when either of its words is at the place, if the other is right beside it on the same
  line), a place that
  reads Paste is a paste (the clipboard permission applies to it), and a place where no word can be read (an icon, an
  empty field, a picture whose words could not be read, a picture with more words than one reading holds, which is not
  known whole) always asks, at every level that would otherwise let it run. The
  limit: this is Beekeeper's reading of the picture and not the name that the control gives itself (that needs Windows'
  own description of controls, which the screen tools do not have), so a page that draws one word over another control
  can still mislead it, and an icon that does something sensitive is only stopped by the question that it asks.
  A task has no command that takes a picture of the whole screen (that one would not look at which windows are in it): it
  sees the screen only through those tools, which show no picture while a window that is never touched is on the screen
  (in front, beside the one in front, partly covered by others, or an overlay of it that lets clicks through, which is
  drawn all the same) or while Windows cannot say which windows are there (a window that is drawn and that Windows
  will not measure, or whose process it will not name, is one that the list would leave out: no list is told then):
  the windows are asked about before the picture is taken and again after it, a window on a monitor that the picture
  does not show does not count, and the picture that comes back after a step is dropped on the same grounds.
  The pictures that you take yourself (screenshots, Capture Studio, Circle to Search) are not dropped: with **Black out sensitive programs** on (off until you say), every such window, and every window whose
  program cannot be named, is painted over on this PC, whole, and where Windows cannot say which windows are there no picture is taken. A part that another window covers is painted too, since that window may be
  see-through; a window that opens and closes between the two listings would not be seen.
  The words on every picture that reaches the model (that of a look, and the one that comes back after a step) are
  read on this PC first, all of them, and scanned for instructions like any other text; a picture whose words cannot
  be read, or are more than can be checked, is handed over as unchecked and the task then asks before every change.
  Esc stops the program within
  milliseconds (measured at about 1.3 ms against the real program on Linux; not yet measured on Windows) and a stop that
  it does not confirm in so many words ends it, as does a stop while it is still starting, a call that was waiting to
  be sent when the stop came (a resume, a step, a look) is never sent after it, a task that is cancelled while a step is under way, or a step that is late or that read-only mode ends, stops that step in the
  program and then lets the session go on (a stop that Beekeeper asked for itself is never taken for yours: Escape twice
  is the emergency stop, and a stop that you asked for is never undone by it: the program counts a generation more at every
  stop, takeover and double Escape, and Beekeeper lets the session go on only when its own stop was exactly one of them,
  counted against what the program last said, since the program answers a question about itself only when the step that
  runs is over; so a takeover or a double Escape that comes while the stop is being applied leaves the session stopped, and
  one that comes between the stop and the resume is put back by a second stop, and both are told to the watch for a
  takeover at once, as a stop, which stops everything), a step that the program holds for your confirmation is dropped when the task is over (also when the program
  does not say what it holds, and before the next task asks anything of the program: it waits for that, so that it never meets the step and never leaves it confirmable), a program that
  keeps crashing is left alone, switching the screen engine off in Settings ends the program at once and nothing starts
  it again, not even a look that was under way, removing it waits until the program is gone before its file is deleted
  (and deletes nothing when the program does not go in time, nor starts a download beside the deletion),
  marks over the screen never take a picture of their own to be placed (a box needs a look first),
  every picture that a step takes of its own (before it, while it settles, of its result, and again after a failed one)
  is checked against what you allow at that moment, so taking "Your screen" back in Settings > Guardian, or switching
  the screen engine off, in the middle of a task stops the next picture, drops the one that is being taken or whose
  words are being read, does not do a step whose mark is on the screen, and takes the screen tools away from the
  model,
  what the program says in its error messages, and what a step of a task fails with, are never written to the log, which
  stays on the disk also for a private session (a line says that the program refused a request and with which code, or
  what kind of failure it was, and no word of what it was about; a test reads every call of a logger in the main process
  (`src/main`, but for the one file that is named in the test with its reason: the channel that a window reports its own
  failure by, which carries the kind of the failure and no stack, and of which a second test reads every call of every window)
  and fails on one that is given an error or its words),
  and DeskDive keeps its own safety: your physical mouse or keyboard pauses it, a double
  Escape stops it, and a step it finds destructive waits for a Confirm on its own overlay that nothing in Beekeeper can
  press. While a task works the screen Beekeeper asks the program a few times a second (it never starts it to ask)
  whether that happened: a takeover holds the task with a line that says why and makes it look at the screen again
  before it acts, resuming the task lets the program go on (and a second takeover straight after is told as well),
  a task is watched from its first ask of the program, whatever comes of that ask, and a stop or a takeover in the middle
  of a task is never undone by a later look: only the user's Resume lets the program go on (an engine that was stopped
  or taken over before a task began goes on for it once, from that very stop or takeover, which the user's new request
  is the word for: a second stop of theirs after the task began is another one, though the state is the same, and is not
  undone, and neither is one that comes while the program is asked to go on, which is put back. What the engine was in
  is asked as the task begins, without starting it). A Resume that has to start the program afresh (it ended while the task
  was held) goes on only when the new program is free: one that is found stopped is your stop, which is carried out and not
  undone, and one that is found paused or held keeps the task held; what the first look of the new program answers is never
  taken for the pause that you saw. A task that is cancelled while it waits for the program (the clean-up of the task before
  it is under way) is not watched, and does not count among the tasks that keep the program from being let go of, when the
  wait ends. A step that was planned before you took over the mouse or keyboard is never done after it, even when you answer
  its question after you went on again (it is refused, and the task is told to look at the screen again), and a look that was
  begun before a takeover is dropped, the first look of a task included. A look that fails leaves no picture to act on: the
  picture from before it is dropped. A mark whose drawing ended in doubt (the program's answer was lost) counts as drawn, so
  it is taken away strictly before a click or a drag is read, and the step is not done on what is read through a mark that
  cannot be taken away. Text that a task types is typed exactly as it was given, the blanks and line breaks at its ends
  included; a text of only blanks is refused, and a line break at the end of a text typed in a chat window asks as a send.
  An answer of the program that cannot be understood ends that program and no other: the one that took its place after a
  release is not ended for it, and does not take its word for where the screen is. A task that worked the screen is not said
  to have been checked on a picture that is older than its last step that may have changed the screen: the model is asked
  to look again first, and a verdict that was given without a new look is told as not checked. A task that was held for a
  takeover and is let go on after the screen was switched off goes on without the screen, and no program is started for it.
  When the program that is started afresh for a Resume is found paused by you, the task stays held and says so, and the
  next press of Resume lets it go on from that pause. A double Escape becomes
  Beekeeper's own emergency stop,
  for everything. A real person's hands were not tried on a virtual display, so the pause itself is the program's own
  word until it is checked on Windows. Honest limits: the Windows build of DeskDive is not code signed, it runs with
  your own rights (it is not sandboxed), and it cannot tell which control is a password field, so what keeps a password
  out of a task is the refusal to type anything that looks like one and the rule that password managers are never
  touched.
- **The program in front.** (VI-12, `ai.agentActiveContext`, off until the user switches it on; `src/main/hive/extras/vision/activeContext.ts`.) Right before the bar is shown, the window that has the keys is read
  at once (before the bar takes them); unless it is one of Beekeeper's own or off limits (`isOffLimits`: password managers, command lines and the other built-in programs, and the user's "never" rules), its handle,
  process and program file are noted in memory (no title), used for at most two minutes and replaced at every show. Nothing is noted or told unless the switch, the screen engine, Guardian's `screenAccess` "Always" and no
  private session hold; a change of the switch, of the screen switch or of Guardian's word, and a private session that begins or ends, drop the note. When a task of the Queen begins (never for a bee or a run of a
  workflow), the window must still be on the screen with the same handle, process and program, not Beekeeper's own, not off limits as its title is then and, for File Explorer, a folder window (the desktop and the
  taskbar are the same process). What is told is only the name that a closed list in Beekeeper gives to the program's file (`programName`): no text of the PC reaches the model, so a window or a file cannot put an
  instruction in it. The name of a file is no proof of a program (one that calls itself `notepad.exe` is told as "Notepad"): it is a hint, and no tool, question or rule depends on it. The hint is added at the end of
  each turn's request only, after asking again whether it may (with the title that was read when the task began, which the task holds in memory until it ends), never kept in the conversation, and the card of the task
  says which name was told. The list of visible windows that the check reads holds their titles in memory for that moment. Never run on Windows.
- **Reading a window.** A task that was allowed to use the screen can read the window in front through Windows UI
  Automation (`read_window`), point at one of its controls (`highlight_control`) and wait for something in it to change
  (`wait_for_change`). What is read is the controls of the window (their names, kinds, places and whether they are on, off,
  disabled or have the keyboard focus) and, when the task asks, the words in view in its documents and edit boxes. It is
  handed to the model as data: every name and title in quotes, one control to a line, scanned for instructions like any
  other text from the screen (what a name or a text was before the characters that cannot be seen were taken out is scanned
  too, and shown to nobody). The window is the one that has the keys when it is one of the user's (it may be always on top, as
  a pinned calculator is), and otherwise the first of the user's that is not one of Beekeeper's own, a bar that lies over the
  others or a mark (never "the next one"; while a window of Beekeeper's own has the keys, which the question about using the
  screen takes, what the user was working in is not known, and it is the first that does not lie over the others): the
  helper is told it by its handle and its process, both are checked in the reply, together with where the window is, and a
  reply whose title is another when the reading was over is not used. Nothing is read of a window of a password manager or
  of a program that is never touched, and not even its name is told (nor of a window of a program that Windows will not
  name); that is held before the window is read, after it with the window as it is by then and with the title that the read
  came back with, and at every poll of a wait, so a tab that is switched to one of those, or a screen that the user takes back,
  while it is read means that nothing of what was read is used; the rules are held once more right after the engine was
  asked whether you took over, which is the last thing that comes before a read is kept, so a screen that you took back, or a
  rule that was added, while it was asked ends the read too; a wait whose time ended while a read was under way is held to
  these rules again, as they are then, before it tells what it saw, with the signal of the task. Password boxes and boxes
  that are named, labelled or described as one that holds a secret are not read: the whole name is matched as a person reads
  it (every character that Unicode says is to be ignored when text is drawn, and the format and control characters, taken
  out, the marks that sit on a letter (an accent, a cedilla, a mark of any part of Unicode, also the ones beyond the first
  plane that PowerShell does not count as marks without being told) taken off it, the letters that are a plain letter with a
  stroke, a hook or a small capital written as the plain letter, look-alike forms made plain, the dotted capital I and the
  dotless i of Turkish written as I and i; the words of a
  name of two words may be apart by any run of what is no letter and no digit (a line, a tab, spaces, a dash of any of the
  dozens of Unicode, a dot, an underscore, a slash: no list of them is kept, as a list that lacked one let a secret through),
  or not apart at all, and a
  name in camel case is read with its words apart, so that `apiKey`, `txtPin` and `PINCode` are told; the pattern is made
  without regard to the language settings of the PC, since on Turkish settings the capital of i is not I; a box that cannot
  be asked about is left alone), and the helper sends the names that it went by with the words of each box, and the reader
  matches every one of them once more with the same words, so that a name that hid a word from the helper, or a mistake of
  its matching, does not hand the words of a secret to a model. Nothing is read under such a box either: an edit box or a
  document that is a password box, is named, labelled or described as one, or of which that cannot be told, is listed by kind,
  place and whether it is enabled, and nothing under it is walked, in view or not (a text that is its value, an edit box in
  it, a document in it), and the read says that part of the window was left out, so a wait never says that nothing changed on
  a read like that. What the helper walked on to read under such a box all the same (its list of names lags behind the reader's,
  or its matching differs) is left out by where it lies: a control, or a box of words, that lies wholly inside the place of a box
  that the reader judges to hold a secret is dropped, with the same word that part of the window was left out; a box of that kind
  whose place cannot be told is one too, though nothing can then be dropped by it. What another window covers is not read: the words of a box, and the controls (a label's name is the words that it shows), that a window above the one that is read (a window that is pinned on top, a dialog; Beekeeper's own
  windows are not counted) covers all over are left out with their names, and the read says so, so that a wait never says that nothing changed on it; a read that left controls out is treated as one that failed in part (no control is told as new or gone, and none is found again by its name alone); a box or a control that a
  window lies over in part is given with a note that part of it may be covered, since UI Automation gives the place of a
  control and not of each word of it. Which windows lie over is taken from the list of windows at the start and at the end of the read, with their places, and not from what is drawn: a transparent window that lets clicks through counts, a window of Beekeeper's own does not, and a window that lay over for less than a read may be missed. What a program other than the window's own shows in it (a frame, a web view, a window that was put inside another) belongs to another process: the helper says which process owns each node, and the program of each of those processes is asked of Windows and held to your rules as a window of it would be, with no title (a rule that names a title of the program applies); what belongs to, or lies under, a program that may not be looked at, or that cannot be told, is left out with its names and words, and the read says so (as one that failed in part), so a program that you marked Never touch is not read for being shown inside a window that was allowed. Programs that are not on your list are let in, so that web views keep being read. Limits: the number of a process is asked of Windows after the walk, and one that ended meanwhile and whose number another program took is judged as that program, for that one read (what the walk had already read stays in it); a program of the store whose window is not an immediate child of its frame is not read (it is told as one that belongs to another program now); and the extra question that each node costs is part of the seven seconds that a walk has. A box that only gives its whole value is not read at all,
  since it does not say which part of the value is in view
  (a box that was scrolled shows the end of it): the answer says that some words were not read. A control
  is named by the read that it was in and its place in it ("r3.12"; the last three reads of a task are kept in memory until
  the task ends and are never saved), never by where it is. Before a mark is drawn, the control is looked for again in a fresh
  read, by its id when it is still called what it was, or else as the only control of that kind with that name; the window
  that is on top where the control is must be the window that was read (a pop-up over it stops the mark), and the task must
  have looked at the screen, as for any box. The engine is asked whether you took over at every await that lies between the last look at that and what is done with what was read: right after the window that lies on top of the control was asked for, after the mark was drawn, and as the time of a wait ends; a mark is not drawn, and a wait does not tell what it saw, when you took over and gave the screen back during one of those (a mark that was drawn just before you took over stays until it goes away by itself, as every mark does). The reading goes through PowerShell with a limit of 12 seconds and the signal of
  the task, so a stop ends it, it presses, types, fills in and moves nothing, a wait is a wake-up and no proof (a change is
  told in full when two reads in a row show the same change, and a change that only one read showed, the last one before the
  end of the wait, is told as "seen once, at the end of the wait"; a wait that ended before one read could be compared says
  that it is not known whether anything changed, and never that nothing did), and a task may ask for at most 60 reads of a
  window with read_window and for 30 waits (the look that comes before a mark is drawn and the reads that a wait makes, one
  every 0.7 seconds for 20 seconds at most, are not counted among the 60: the 30 waits and their time are what bound them).
  Limits: UI Automation does not see into every program (one that runs with more rights, a game, a program that draws its
  own controls, a page that a browser has not opened to it): the reply says so, and a picture is the way then; the list of
  secret words is English, and look-alike letters of other alphabets (a Cyrillic "a" in "password"), figures put for letters
  (`p4ssword`) and letters that are put apart (`p a s s w o r d`) are not made plain by it; a
  page in a browser is one document called by the title of the page, so a page whose title says that it is about a password,
  a token, a secret, a PIN, an API key or a recovery key is read as no content at all (the browser around it is read, and the
  reply says what was left out), since a narrower rule would read a page called "Recovery key" that shows the key in a text of
  its own; only edit boxes and documents are told from a box that holds a secret, so a secret that a program shows as a text in
  any other container is not; a document that spans the whole window with a dialog over a part of it keeps all its words (those
  under the dialog too), with the note, and a transparent overlay that is not Beekeeper's and lets clicks through (some graphics
  overlays) is counted as a window that covers what it lies over, so that it can make every word of a window be left out; a
  title that changes and changes back within the time of one read is not noticed; the Windows side was not run (there is no
  PowerShell 5.1 or Windows where this was built: the helper is checked as text, its functions that decide what is read are
  run by PowerShell 7 against stand-ins for the controls where that is installed, and the reader is checked against fakes, see
  docs/WINDOWS-VERIFICATION.md); and
  the tools are there only while the screen engine is switched on, though reading a window takes no picture. A box whose name, id, help text or label cannot be read (the helper reads them through their getters, which fail when
  they cannot read, where reading the property gives nothing) is not known to hold no secret, and only its kind, its place and
  whether it is enabled are given of it. A program of the store that Windows shows in a frame is read from the window inside
  the frame and from nothing else that the frame holds, and when Windows does not say which window has the keys no window is
  read and none is guessed at. What a read or a wait saw while you took over the mouse or the keyboard, or stopped the screen,
  is not used, kept or told (the engine says so at once, whatever the watch of the task has heard; a touch of the user who
  does the steps themselves is no takeover, a stop is one), and a state or a title that cannot be read is neither a state
  that is "mixed" nor a window that is gone.
- **The screen engine is let go of in the right order, and what a step left pressed is let go of too.** Windows ends a program
  at once and nothing of it runs after that, and a key or a mouse button that an injected event pressed down is not tied to
  the program that pressed it: ending the program would leave it down. The program is asked to stop first (which lets go of
  every key and button) and is ended when it has said that it did or after two seconds; one that was given a step and did
  not say that it stopped has the modifier keys (Shift, Ctrl, Alt, the Windows keys) and the three main mouse buttons that
  Windows says are down let go of by Beekeeper once it is gone, never before (letters, function keys and the extra mouse
  buttons are not let go of, and a program that is still running could press them again). Quitting Beekeeper waits for that
  for three seconds at the most, once, and goes on in the end whatever came of it. A late answer of a program that was let go
  of is not taken for the session of the one that took its place. Removing the engine ends the tree of its program, tries
  again for a file that is held and shows an error and not **Ready** when it cannot. It was tested against a fake program and
  not against real hands: see the checks of the screen engine in `docs/WINDOWS-VERIFICATION.md`.
- **The audit log keeps the kind of a step on the screen, not its words.** The question that a step on the screen asks you
  holds what the model called the control, the text that it would type, why it used the screen and what the window is called,
  so that you can decide; the audit log, which is a file on the disk, gets only what kind of step it was and the program it
  was in ("Click in notepad"), and it gets that before you are asked, also for a step that you decline. The steps of the
  commands keep what you asked for, which is yours, unless a private session is on. A task that read the screen can still copy
  words that it saw there into the argument of a command (a reminder, a search): that is a known gap.
- **Your instructions are only words.** The personality and the standing instructions of Settings > AI are added to
  the system message of a question as plain text, labelled as yours, after the rules Beekeeper sets itself; the
  question stays a separate message. They can change how an answer sounds. They cannot grant a permission, because what
  Beekeeper may do is decided by the gate in code and by the Guardian settings, never by a prompt. They are limited to
  1,500 characters, and control characters are removed before they are sent.
- **What a taken-over assistant window could do, and what it could not.** The assistant window is where you type and
  click, so it holds that much authority over the IPC: it can send a request and answer a question that the main
  process asked, as you can, and a confirmation card is a click in that window and not a dialog of Windows (the one exception is a workflow, which is run or kept
  only on a yes in a message box of Windows that a page cannot press: see the paragraph about workflows, above). Beekeeper
  does not claim that such a window cannot be taken over; it makes that hard and limits what it would bring. No text
  of a model, a page, a file or a screen reaches a window as code (markdown is shown without raw HTML, nothing is put in
  as HTML, and the policy allows scripts of the app only), every message is validated in the main process, a question
  can be answered once and only when the main process asked it, and everything that holds a step back (the list of
  programs that are never touched, the places that are protected, read-only mode, the level, the stop) is decided in the
  main process and not in the window, so a window cannot lift any of them: it can only say yes to what was asked. A
  system dialog for every irreversible step would put even that yes out of the reach of a window, at the cost of a
  dialog for each of them; Beekeeper does that for workflows and for nothing else yet, and says so here.
- **Everyday tools (HiveTools): the search for files and folders.** It is off until you turn it on (Settings > Tools); the
  switch is read again by the one service that the bar and the Queen both end in (the bar's "find ..." and the tool
  `search_files`), so no way in can forget to ask, and so is Settings > Guardian > Your files: "never" is never, for the bar as
  well as for a task. A request in plain words is read by rules, with no model (`parseFileQuery`: name words, kinds, a time, a
  size, one of the folders), and is told back in words that the code writes from it; for a task, the question that Guardian
  asks says that and not the words that a model sent, and the audit log gets "Look for files and folders" and not what was
  looked for. The search is the walk of the file port that every file step uses (only your document folders, never a place
  that Guardian protects, never a link, never what Windows keeps out of sight, at most five folders deep, 20,000 entries and
  300 matches), with the same stop at every await; it reads names, sizes and dates and opens no file. Folders are listed as
  well as files, and a folder is shown in File Explorer and never opened. "Show in Explorer" is checked by the port as "open"
  is (the folder, the links, the places that Guardian protects, the hidden attribute, again, whatever it was told), and not
  done once the task was stopped. What was found is shown as text and never as markup: every name and path is in a code span
  (a name that reads as a link, a picture, a heading or `www.example.com` shows as the name, which a test holds to the library that
  draws the cards), with what cannot be seen taken out of it. "open 2" and "show 3 in explorer" mean the numbers of the answer
  right before them, for ten minutes, and the paths are taken from the list that the bar itself kept in memory, never from a
  window: the bar does not hand a path to the main process. They are not claimed when the words are those of a task of the screen
  ("show me where the File menu is"), nor of a search of the web ("search for pictures of cats"). The history keeps what was
  asked and the first line of the answer ("Found 3 matches. PDF files named "taxes", in Downloads."), never a name of a file.
  Read-only mode lets the search through (it changes nothing) and refuses "open N" and "show N in explorer". The switch, the permission to read files and read-only mode are asked again as the
  last thing before a file is handed to Windows (to open it or to show it), after everything that was awaited on the disk, so that turning one of them while the file is being looked at still
  holds it back: the port asks the last word of the service as it asks the one of the Queen's `open_file`. Nothing here has been run on Windows.
- **Everyday tools (HiveTools): sorting the files of a folder.** It is off until you turn on its own switch (Settings > Tools > Organize files and folders; the switch of the search
  does not turn it on). One engine (`src/main/hive/tools/files/changes/engine.ts`) makes the plan, applies it and undoes it, and everything that moves a file goes through it
  (the bar's "organize my downloads", and the tools of a task, below), so that no way in can leave a rule out. Only the folders that you keep your documents in, never a place that
  Guardian protects (looked at by its name and by where it really is, so that a link cannot give it a second name) and never a drive that is not of this PC. Only the files that are
  directly in the folder (what is in a folder was put there on purpose); never a link, a file that Windows keeps out of sight (the hidden or system attribute, a dot or `~$` at the
  start), a file that is only in the cloud (reading it would download it), one with more than one name, one that is still being downloaded or changed in the last minute, or one
  whose name Windows would refuse. A folder that files go to is looked at as it is, before it is made and again before each file goes into it (a link, or a file of that name, takes nothing, and neither does a folder that is
  hidden or only in the cloud; a folder that is not
  where it should be at the moment of the move is left alone, and so is one that is in a place that Guardian protects, in which no folder is made either), and its name is a kind of file (from a table), a month (from a date), or the name of one of the rules that you wrote yourself (Settings > Tools > Rules for Downloads): one name,
  checked when it is typed, when it is stored and again when the path is made (no separator, no `..`, no drive, no name of a device, no dot at the start, nothing that Windows would refuse; when it is typed and stored also nothing that the preview would not show, such as a hidden character or two spaces in a row, so that the folder that is shown is the one that is made), and never a word of a model or the name of a file. **Nothing is replaced, copied
  or deleted**: a file is moved with Windows' `MoveFileExW` with no flag (Node's `rename` replaces, and is not used), a name that is taken gets " (2)", and a move that would have to
  copy (another volume) is not made. A file is looked at again right before it is moved, and moved only if it is the same file (the volume and the index that the file system gives
  it, and not only its name), with the same size and date; whatever turned up after the plan was made is left alone. The plan is a value that is kept for ten minutes (five at most),
  for the one who asked, and used once; only one change runs at a time. Before the first move, what will be done is written to the audit log ("no audit, no action") and to the record
  that lets it be undone (every move as `planned`, saved as it goes and at the end, so that a change that was cut off by a power failure can still be undone from what the disk says; the record is on the disk before it counts as written: its bytes are flushed, and it is put in place with `MoveFileExW` write-through and a flush of its folder, or, where that cannot be had, a rename and a flush, with the same limits as for the memory);
  when either cannot be written nothing is moved. The emergency stop, and every reason to hold (the switch turned off, Guardian's permission to use files, read-only mode), end the
  run between two files, and a hold that goes away does not use up a plan: they are asked once more right before each call that changes the disk (each folder made, each file moved, each folder taken
  away), after everything that was awaited, and for a move or a folder taken away inside the call of the disk itself, after what it looked at was awaited (for a move, once the native module is
  loaded), so that one that comes while the last look at a file or at a folder is made still holds that call back. Once one has come nothing on the disk is changed any more: a folder that the
  change made and that was left empty stays, and the record names it: the undo of the files that the change moved takes it away (a change that moved none has no undo, and the empty folder stays). An undo that a stop, a reason to hold or a disk that fails cuts off before it has taken away the folders is not done with the change: "undo" asks again, with its own yes, about the folders that are left. A folder that a sorting made and that nothing was put in is taken away again, but only when it is
  still what it was (the very folder that was made, by its identity): the whole way from the sorted folder each folder is a folder and no link, and none is in a place that Guardian protects (one that is behind a link that took the place of a folder
  above it is left, and no folder is made inside one that was made a link a moment before, nor in the sorted folder itself once that was made a link to another place while the record was written: the folder that a
  new one is made in is looked at right before it is made, the sorted folder against where it really was when the plan was made). Undo is only for you (there is no tool of a model for it), is held to the same rules, is written to the
  audit log first, and puts a file back only if it is the file that was moved and left (by its identity, its size and its date of change: one that was edited since stays where it is, as the question says), its old place is empty, and the folder that it is in is still a plain folder of the folder that was
  sorted (each folder from the sorted one inwards is a folder and no link, and where it really is lies inside the sorted folder and in no place that Guardian protects: a junction that took the
  place of a folder, after the sorting, leads nowhere; this is looked at before each file and before each folder is taken away, and what was found for the file before is not kept, since a folder can be
  moved and replaced between two files); what the record names outside the sorted folder is not touched; what it cannot put back stays where it is (a file that is not there any more, that is not the file that was
  moved, or that was changed since is let go of: it is told of and the record does not wait for it, so that it does not stand in front of the change before it, and so is a move that was written down and may have been made;
  what cannot be read for a moment (no access, a file in use, a folder that cannot be listed) is not a file that is not there: its move stays for another try; one whose old place is taken stays in the record
  for another try; one that is found at its old place already, as a putting back that was cut off or a move that was written down and never made leaves it, is taken as put back, and looked for only in the sorted folder, as it is now, under a name that Windows takes for a file; the card tells the files that stay for another try apart from those that are let go of, and says that "undo" again will try them), and the folders
  that the change made are taken away only when empty, only when they are still plain folders of the sorted one, and only when they are the very folders that it made (the record keeps the identity of each; an empty folder that took the place of one, under its name, is left, and so is one whose identity the record has none of). The record is on the disk (`file-changes.json`: paths, sizes, dates and identities, and for a renaming the digest of what was asked, never contents) for 30
  days: what is older is not offered for undo, and is deleted when the program begins and every six hours after, whether or not a file is changed (it was only when the next change was written; the clearing writes nothing, and makes no file, when there is nothing to clear). The last twenty changes with something to take back are kept, and, apart from them, the last twenty that have nothing left (they moved nothing, or were put back), besides one that is under way, so that tries at a locked file do not push the last real change out. In a private session the record is in memory only; a sorting that was asked for in a private session that ends before its record is begun is not begun (nothing is moved, and no record of it is written or kept), one whose session ends while its files are moved is told as a change that cannot be undone, with no Undo button (it keeps no record), and neither is a plan that
  is being made when the session ends (it is dropped and not shown: it would be applied, and its names written to the disk, as the plan of the next session). The audit log
  gets the number of files and the name of the folder, never the name of a file (and no words in a private session: the notes of a change that was asked for in a private session are written without a word even when the session
  is over by the time they are, and the log still says, as it does for every private session, that a change was asked for, by whom, and how it ended); what the
  bar says is written from the plan and the answers of the engine, a name of a file is in a code span and never markup, and what the disk said (an error message) is never shown. What it
  does not do: it does not watch a folder (nothing moves without a preview and a yes), it does not move files between drives, it does not sort the folders that are inside the folder,
  and it does not read the contents of a file; nor can it make the look at a folder and the move into it one act (a folder that is replaced in the few milliseconds between the two is not caught: the
  move is by its path). **Asking how to sort** ("how should I organize my downloads") looks once at the folder with the same rules as a plan, and changes, keeps and sends nothing: it is let through in read-only mode, refused when the switch or the permission to use files is off, and refused for a folder that a plan would be refused for; the answer is counts and the names that the code gives folders (and those of your rules), never a name of a file, and its first card is what the history keeps. Its buttons say the words of a sorting, so that what they start is the same preview and yes. No tool of the Queen does it. **The rules for Downloads** are at most twenty, each a folder and the extensions or the words that send a file to it; they are settings that only the page
  of settings writes (a patch is checked by the same schema as the page, and the IPC contract has no new channel), a model has no tool to read or change them, they are used only for the Downloads folder and
  only for "organize my downloads" and the task tool's strategy "rules" (by the rules, or, for the bar, when you say nothing about how and have written some; a plan by rules for another folder, or with no rule, is refused), and a stored rule that is not valid resets the Tools section and no other. Nothing here has been run on Windows.
- **Everyday tools (HiveTools): a task that sorts or renames files.** The Queen has three tools over the engine of sorting and renaming (`src/main/hive/tools/files/changeTools.ts`): `plan_organize_files` (a folder of the four and one of the
  four ways of sorting), `plan_rename_files` (a folder, which files, and the closed set of steps) and `apply_file_plan` (a plan id and nothing else). They are not a second way to change files: each is a hidden command module that calls
  the one service that the bar ends in, so the switch, Guardian's permission, read-only mode, the stop, the plan that is kept ten minutes and used once, the record and the audit line are the same ones, and
  their arguments are strict schemas (an unknown key is refused; the folder is one of four words, never a path; the steps are the ones of `RenameRequestSchema`, which the engine checks again). The two that plan change nothing: Guardian is asked
  for `file.list` (the permission to read files), with a question and an audit line that are fixed words (the audit log has "Plan the sorting of a folder", never a name), and what a model is given of the plan is the number of files, the
  folders, the first names in code spans, what is left, and the plan id, at most 3,000 characters (so with a model in the cloud those names leave the PC when the plan is made, before anything is asked: PRIVACY.md says so). **`apply_file_plan` is the step that asks the user** (`file.move`, a step of high risk, which Guardian asks about at every level
  and for every rule of a program, and refuses in read-only mode and at the level "suggest only"): its question is written from the plan that was kept (`taskQuestionWords`: the folder and how many files into how many folders, or how many files are renamed and **every step, whole**, then the folders (eight at most) or the first old and new
  names as examples, as many as fit in the room that Guardian's question has, every name whole, with what cannot be seen, a run of spaces and a quotation mark shown as codes so that a name or a word of a step cannot add to the question), and from nothing that the model said, so the model cannot ask for one
  thing and have another done. **The question is asked whole or not at all** (`detailIsWhole`; Guardian shows at most 600 characters and cuts the middle of what is longer, where padding steps could hide the real one): a renaming whose steps do not fit is refused when it is planned and again when it is to be done. A plan belongs to the task that made it (the id and the task together; another task, or a plan that was used or is older than ten minutes, is "no such plan" and is not told apart),
  and it is claimed once: the plan is looked at when the question is made (`peek`, which takes nothing out) and used when the answer comes, so that a no leaves it, to be answered again or to lapse. Only the Queen has them: they are in no kit of
  a bee (`QUEEN_ONLY_TOOLS` in `src/shared/hive/agents/kits.ts`, which the kit tests hold), and the family's `visible()` is asked at every look-up of a tool, so that the switch turned off takes them from a task that is running at its next call
  (and the service asks the switch again when the plan is made and right before each file). **What it does not do:** it has no tool for the undo (it is only for the user: "undo the sorting"), no way to choose a path, an extension or a program, no way to change a plan, and
  nothing that sorts as it goes; and what the plan says in words is trusted to the same degree as the bar's own preview: a task is told the names of the files of a folder that it was allowed to look at, as for the search. **A private task stays private**: the tools are told whether their task began in a private session or was told something in one (asked when the step runs), the engine keeps what such a task changes in memory only, whatever the private switch is by then, and once no private session is on it refuses to look at or change anything for it ("The private session ended"). Nothing here has been run on Windows.
- **Everyday tools (HiveTools): renaming many files.** It is the same engine and the same switch as sorting (Settings > Tools > Organize files and folders), so everything that holds for the files of a sorting holds
  here: the folder is one of the user's four, never a place that Guardian protects, on a drive of this PC, looked at again (where it really is, and that it is not protected) right before each file is renamed; a file is
  renamed only if it is still the file that was looked at; the record that lets it be undone and the line of the audit log (numbers and the name of the folder, never a file name) are written before the first rename and
  nothing is renamed when either cannot be; the emergency stop, read-only mode, the switch and Guardian's permission are asked once more right before each rename; one change at a time; a plan once and by whoever made it.
  What renaming adds: **the steps are a closed set** (replace a text, take a text out, a text at the start or the end, a numbering, the case of letters, the spaces, the day of the file), read from the words of the bar by rules and
  checked again by a schema in the engine (`RenameRequestSchema`, which every caller, the bar or a task, is held to): no pattern, no program and no path, the text of a step is at most 60 characters with nothing that cannot be seen
  and nothing that a disk would not take in a name, there are at most eight steps and one numbering. The words that go into a name are read from what was typed, letter for letter (the bar's own reading of a request makes
  it lower case), and are put into a name and nowhere else; the text that is looked for is a literal (a replacement is made without a pattern, so nothing in it is a template). **A name that is made is checked**: Windows would not
  refuse it (no `con`, no `:`, no name ending in a dot or a space, at most 255 characters and a path of at most 259), it does not begin with a space or a dot (a file would be hidden from the engine's own later looks), it holds no
  character that cannot be seen (the preview would show a name that the file does not have), and it has the extension that the old name had: the ending of a name is never changed, apart from its case, so no step can make a
  program or a script of a document. **A renaming of more files than one change takes (500) goes on when it is asked again**: with each renaming the record keeps a digest of which files and steps were asked (none of their words), the number that a numbering got to, and whether some of it was left to do; while it was (more files, a stop, a file that a program had, a part of it taken back), the next plan for the same request leaves the files that those parts renamed (known by the name that each was given, or by identity) and goes on numbering after them, and once one did all of it, asking again changes the names again. The 5,000 looks of a plan are spent on the files that the selection takes, and a part of a folder with nothing to rename is said to be only a part. **Nothing is replaced and nothing is taken**: a name that another thing of the folder has, in any case, is not given, even when that thing is renamed as well (which of them came first would
  matter, so there are no swaps and no chains and no temporary names, but for one case below), and of two files that come to one name the first in the order of the names keeps it; the call that moves is the one that never replaces. A file that is
  only given the letters of its name in another case is its own new place (found under both names, which the engine knows by its identity), and the undo of it asks the folder how the name is spelled before it renames it back,
  or takes a file that was changed since for one that is back already, since finding the file cannot say whether it was renamed. That is the one case where a file goes by a name that is not its own: when Windows answers the call that never replaces (no flag at all) as a name that is
  taken (183, 80) or with no access (5), which is how a rename onto the same name in other letters is said to be answered on a path in its long form, the file goes to a name of its own in its folder (`.beekeeper-case-`,
  eight hex digits made from where the file is, and its ending: a dot, so that nothing of this engine takes it up) and from there to the new letters, each call with no flag, so that nothing is replaced or copied; the last word
  (read-only mode, the stop) is asked before each call that takes the file on, and when the second call is not made, for whatever reason, the file is put back under the name that it had, which no last word holds back, at once, with
  nothing awaited since the calls before it, and again after a moment (a program that scans it holds it) by the engine, which looks at the folder and the file again before each try. When the way back cannot be made either, the file is left under the name of the wait and the engine says so: the move stays in the record as one that may have been made, the card says
  where the file is, and "undo" puts it back. Because the name comes from the file's place and not from chance, the undo finds it there after a failure of the PC between the two calls as well, and takes only the very file (by its
  identity), only to a place that is free, and only through a folder that is still the one that was changed (looked at right before the call, as before every move: a folder that was moved away, made a link or found to be protected
  keeps the file where it waits and the move in the record, and so does the one more try that the engine makes when the other files are done). The undo of a renaming does not follow a record that says something else than the engine wrote: both names must be names of the changed folder, a name that
  Windows would refuse is not followed, and no folder is taken away for it. What the bar shows is the steps (the user's words in code spans), and the old and the new name of the first twelve files, whole and in code
  spans, with what cannot be seen written as its code; the first card has no name of a file, which is what the history keeps. A request that begins with "rename", is about many files and cannot be read is answered by the
  bar itself with what was not understood, so that its words are not given to a model. **What it does not do** is what sorting does not (no watching, no other drive, no contents), and it makes no check that a program is
  not writing to a file beyond the name and the date of change that sorting uses; and the call that makes the rename is by path, so a folder that is replaced in the few milliseconds between the look and the call is not
  caught. Nothing here has been run on Windows; that a rename that only changes the case of the letters is made by the one call that never replaces, or else by the way through a name of its own, is believed and is a manual check.
- **Everyday tools (HiveTools): finding and removing duplicate files.** It is off until you turn on its own switch (Settings > Tools > Find duplicate files), since it takes files away. It looks through one of the four folders
  (`src/main/hive/tools/files/duplicates/`): a file is a copy only when another of the same size has the same SHA-256, and a search reads at most 4 GiB and ends after 90 seconds, in the middle of a folder or of a file. It leaves links and junctions (never followed),
  protected places, hidden, system and cloud-only files and folders (never read or listed, but for the folder that you ask to have searched: it is listed even when it is marked hidden, since you named it, and what is hidden in it is left; it is not listed when it, or the folder that a moved one leads to, is only in the cloud, and that is looked at again before each folder below it is listed), files with a second name, shortcuts, partial downloads, a name that the shell would read as another (a dot or a space at its end) with all below it, and the folders
  whose files are used where they lie (a program, also one that is a lone `.exe` beside other files, a project, saved games, saved web pages, PowerShell modules; in "Installers" and a month, the folders that sorting makes, a lone library or program is a download, a project or a program beside its libraries is still left). The searched folder itself may be a link (a moved folder): the folder that it was checked to lead to is listed, never through the link. By default it offers only copies that are named as copies or lie next to the file that stays; every removal is listed, at
  most 100 at once, and nothing happens without a click (read-only mode, the switch and the permission to use files refuse it). A search that loses the switch or the permission while it goes on ends at once, in the middle of a file too,
  and keeps nothing of what it found, also when they are turned back. A removal that is confirmed in a private session leaves no word of it in the log, whenever the session ends. A folder is listed, and a file in it looked at, only while it is still a plain folder of the searched
  one; a file is read only while that holds and it is still the file that was found, in the search and again before it goes, so that a folder replaced by a link is not read through. Before each file goes, both it and the one that stays are read again and must hold the bytes of the search,
  and must still be the files that were found, in folders that are still plain folders of the folder that was searched; the last word (the stop, read-only mode) is asked right before the call. It runs one at a time with every other
  change of files, so that two removals of opposite choices can never both take one of a pair. Only a fixed drive is looked at, and the file is handed to Electron's `shell.trashItem`, which stops an item that the shell would delete
  for good (a bin that is off, a file that does not fit) instead of deleting it: nothing here deletes a file in any other way. No tool of a model can find or remove a file, and no name, content or hash leaves the PC. **What it does
  not cover:** a file may be swapped for another in the few milliseconds between the last look and the call (it then goes to the bin, from which it can be restored); that Windows never deletes for good what `trashItem` is given has
  not been seen on Windows and is a manual check.
- **Everyday tools (HiveTools): summarizing a document.** It is off until you turn on its own switch (Settings > Tools > Summarize documents), since it reads what a file says. It is for the one document that the words of the bar name
  (`src/main/hive/tools/files/summaries/`): a plain file with one name, in one of the four folders and on a drive of this PC, with no link below the folder (a folder of yours that was moved by a link is followed only to a
  place of this PC that Guardian does not protect, and a link that leads to a share is never followed), not hidden, not cloud-only and not a file of secrets by its name; it is opened,
  held against what was found, and read through what was opened, at most 400 KB of a text file (its first part) and 20 MB of a Word, PowerPoint or OpenDocument file. The packages are read by a reader of ZIP files of its own that
  follows nothing, runs nothing and stops a part that inflates past 8 MB (a ZIP bomb). The words and the file's name are masked (passwords, card numbers, keys and ID numbers that can be told), the words before they are cut to
  what is sent, wrapped as untrusted data with no tool and no memory of yours, and asked of one model with no other taking over; turning the switch or the permission off ends the reading and the asking at once (as do the end of the private session that it was asked in and, for a model in the cloud, its switch, "Keep questions on this PC" or read-only mode), and nothing of an answer that was begun is shown, though the setting is turned back. **A model in the cloud** needs the second switch ("Let a cloud model read what you ask about") and "Keep questions on this PC" off, and a
  confirmation card that names the model, the document and the amount; everything is looked at again when it is pressed (the switches, read-only mode, the model, its address, the private session), and a document that looks like a
  list of passwords goes to a model on this PC or nowhere. The audit log gets the model and the number of characters before anything is sent (nothing is sent when it cannot be written) and no word at all in a private session. The
  summary is shown with links that cannot be opened (a document may tell a model to write one that carries its words out), is never what "copy that" or "repeat that" take, and is not kept. **What it does not cover:** the masking finds
  what has a known shape and no more; a model may still write what a document tells it to, so the summary of a file that holds orders to an AI says so and is to be checked. A model that answers at an address of this PC but runs in the
  cloud (an Ollama model with a `-cloud` name) is treated as a cloud model. Never run on Windows.
- **Everyday tools (HiveTools): searching everything.** Each place that it looks in has its own switch (Settings > Tools > Search everything, all off), and the places of a feature that has a switch (files, workspaces,
  the clipboard history) need that too; the policy is in one service (`src/main/hive/tools/search/`), so nothing that asks it can look further. It reads what is there at the moment and keeps nothing. The clipboard history is
  never read by it (only offered as a button), a store that cannot be read is named and not reported as empty, and the history gives no request that was about notes or reminders while those places are off. Every name,
  note and request is shown as text that cannot be opened by a click, a button is made only when the command of its words would take it as meant, and the card is never what "copy that" takes. No tool of a task reaches it.
  Words that name this PC ("search my pc for ...", "... everywhere", "search for ... on my pc") are never taken by a command that sends words to the internet (the web and video searches, the dictionary,
  the weather, websites) nor by the answer that opens the browser, whatever else they hold, and such a search is not handed to a task, whose tools could search the web for them. A request about what is in your own places
  ("... in my documents", "compare my notes on ...", "what did I write in my notes ...", "mere documents mein"), or that opens, reads or quotes the path of a file of yours (not one inside a pasted error message that you only ask about, or in the Windows and program folders), goes to no web command and no chat model, unless all it
  asks is how to manage files or about a folder in trouble (every word of such a
  question is one of a fixed list, so nothing of a file can be in it), or it asks to search the web and names your places only in the words of that search (anything asked after a part that names them, other than help with
  files, holds the whole request back). The model's later prompts leave it out
  (`src/main/commands/lib/thisPc.ts`). One that looks through them or asks what was kept there goes to no task by itself: one that goes on to do something with what is found asks first ("Start a task about your own files?",
  the words shown), and the planner is given them only on the yes, so that no reading of the words, however wrong, sends them; a task that would take a question about what is in them ("check my files for ...") asks first too.
  A request that only says what to do with files as such (move, rename, sort, delete … "the PDFs in my downloads to documents", every word from a fixed list) is a task like any other.
- **Everyday tools (HiveTools): the palette of the bar.** Off by default (Settings > Tools > Suggest matches as you type; file names need their own switch and the one of looking for files). The bar asks over two closed
  channels (`palette:query`, `palette:open`: the bar only, strict inputs, failures told in one sentence). A file is named to the bar by a random ref and its path stays in the main process: it is opened, or shown in File
  Explorer, only through the file tools, which look at the switch, Guardian's permission and read-only mode again, and the refs are forgotten when the bar goes away, the settings change or a private session ends. A row of
  an app or a workspace is offered only when the rules that run a request would read its words as that app or workspace; a row of a command only puts its example in the field. The bar runs a row only while it is of the
  words in the field, and the mouse never moves the pick of the keys. Names of files and apps are shown as text.
- **Everyday tools (HiveTools): the history of the clipboard.** It is off until you turn it on (Settings > Tools > Remember what I copy), and it is the most sensitive thing that Beekeeper keeps, so a copy
  is kept only when every question about it is answered, and a question that cannot be answered says no (`decideCapture`, `src/shared/hive/tools/clipboard/capture.ts`). Where a copy came from is asked
  **before** its text is read, so the text of a copy that is not to be recorded is never read: a format of the clipboard that says "do not record" (`ExcludeClipboardContentFromMonitorProcessing`,
  `CanIncludeInClipboardHistory`, `CanUploadToCloudClipboard`, which password managers set; they count by being there, whatever they hold) wins before anything else; an owner of the copy, or a program
  in front, that Windows will not name means a copy of unknown origin and is not kept; a copy of Beekeeper's own process is not kept; a program of Guardian's never-touch list (password managers, the
  shells, the registry editor, Task Manager) and a program that your rules for apps say **never** or **ask** about (by name, also as Windows shows it: "Google Chrome" is chrome.exe, and by a word of its caption, which is the owner's own only when the owner
  is the window in front) is not kept. Then the text: not text (a picture, files), blank, longer than 20,000 characters, anything that `looksSecret` knows (tokens, keys, `password=`) and a number of a
  payment card (13 to 19 digits that pass the card check, written solid or in groups apart by blanks of any kind (a space, a tab, a line break, a non-breaking space) or by a dash of any kind) are not kept. The questions to Windows are the number that counts the changes of the clipboard, its owner and whether a
  format is there: none opens the clipboard, so a program that has it open is not disturbed. What is on the clipboard when the history is switched on, or when a private session ends, is never recorded
  (the first look only notes where the clipboard stands); a read that was begun before the switch or the private session changed, or during which the clipboard changed again, is dropped; a private session
  records nothing and shows nothing, and the list and "copy it again" refuse in it. What is kept is in memory, 50 items for a day (five pinned items for a week), and is gone when the switch is turned
  off, when "Clear now" is pressed and when Beekeeper closes. Only if the user also turns on "Keep it when Beekeeper closes" is it written to the disk (`src/main/hive/tools/clipboard/sealed.ts`): `clipboard.bin` in
  a folder of the user data is `BKCLP`, a byte for the version, a nonce of 12 bytes, the ciphertext and the 16-byte tag of AES-256-GCM, the header being the associated data, so that a changed byte, another key or a
  file that is not ours is never read as a history (it is removed); the key is 32 random bytes in `clipboard.key`, sealed by `safeStorage` (DPAPI) for this user of Windows, made before anything is sealed with it and
  made again after every erase, so that a copy of an old file stays shut. What the file holds is read before anything is written over it (`loaded` in `src/main/hive/tools/clipboard/history.ts`): until it has been read, found not to be there or removed, nothing is written, because a write of what is in memory would put it in place of a file that was never read and what was kept would be gone for good. A read that a private session dropped is made again when the session ends, and one that could not be made (nothing can be opened, or sealed, here) after half a minute. What was copied meanwhile is put above what the file holds (`mergeKept`: a text once, with the pin of either, what has expired left out, at most five pins: the file's first, then the newest of memory; a pin over the limit goes and its copy keeps the time it was made, so one that is more than a day old goes with it), what was deleted or unpinned meanwhile is taken out of it first (remembered as digests of the texts, not the texts), and the result is written; the page says so while the file cannot be read. Nothing is ever written in the clear: where the machine cannot seal, nothing is written and the page says so. Writes and erases are done one at
  a time in the order in which they were asked for, only the last of the writes that wait is made, a write that was asked for before an erase is never made after it, and a `flush` answers for the last write or erase that was asked for; a file is put in place through a temporary file
  that is flushed (a reader sees the old file or the new one), a removal or a replacement that a program is holding up (an antivirus, a backup) is tried again for about a second and then reported, and what a write
  that was cut off left behind is removed with the rest. The files are removed when either switch is turned off, when "Clear now" is pressed, and at the start of a program that finds the history off or
  that finds it on with "Keep it when Beekeeper closes" off (a run that was stopped before it could remove them); what could not be removed is said on the page and tried again. Everything that is under way when "Clear now" is pressed
  (a look that is reading the clipboard, what is being read from the disk, an item that is being put back) is dropped by the generation that every clear, switch and private session counts, and the clipboard as it stands then is where the history begins again; what an item that is
  being put back finds when its write is done (a cleared, switched-off or private history, a deleted item) is not put back, and nothing is written for a history that is switched off. Deleting one item
  writes the file again and waits for it (`flush` of the storage); when that could not be done, or while the file has not been read (nothing is written over it), the card says that the item may be there again at the next start. While nothing is to be kept on the disk ("Keep it when Beekeeper closes" is off), a deletion removes the files again and waits for that: a file that could not be removed before is not said to be gone, and the card says that it still holds the item. A quit that comes while a write is under way may lose the last copies (the file is never half written), and a quit while an erase is under way leaves it to the next start. The clipboard is looked at every three-quarters of a second, so a copy that is replaced within that time is
  missed. The page of the settings (`clipboard:status`, `clipboard:clear`, for the settings window only, the second one with `confirm: true`) gets a count and flags, never a word of what was copied. The
  words of a copy are shown only in the list that you ask for in the bar, as plain code (a copy that reads as a link, a picture or a heading shows as it is, and no card of it can be clicked); the card
  before the list says in words that the code wrote how many items there are, and it is the only part of the answer that the history of the bar keeps (it also keeps what you typed, as it does for every
  request, so the words of a search are in it); no word of a copy is given to the voice (it says the
  count), to a screen reader as anything but a count, to "copy that" or "repeat that" (the list is a card that is marked sensitive: it is never the last answer, and the answer that was before it is let
  go), to the log, to the audit log or to a model or a task (what the tools of the Queen are told of the items is below, and never a word of them). "Copy number 2 again" puts the text on the clipboard through Electron, which Beekeeper's own process then does not record again; read-only mode refuses it and refuses
  pinning, and does not refuse deleting what Beekeeper kept. What it does not do: it keeps nothing of Windows' own clipboard history (Win+V), it does not encrypt what is in memory (another program of the
  same user can read the memory of any program of the same user, and the clipboard itself), and it does not know what a program meant by a copy that names no format. What `npm run verify:windows` checks of it passes on a Windows runner; the rest has not been tried on Windows.
- **Everyday tools (HiveTools): rewriting and translating what was copied (TO-05).** It is off until you turn it on (Settings > Tools > Rewrite and translate what I copied). It is a command of the bar (a task has
  a tool of its own, below), and the words have to name the clipboard or an item of the history's list. The copy is read once, when you ask, and only after every question about it is
  answered (`checkCopySource`, `src/shared/hive/tools/clipboard/writing.ts`): a format that says "do not record", an owner that Windows cannot name (a program that was closed since) and a password manager
  (by the name of its program) are refused before anything is read. Beekeeper's own copies and those of a terminal are read, since you asked: the rules for apps and the never-touch list are for what
  Beekeeper does by itself and for tasks, not for this explicit command. A text that looks like a password, a key or a card number, or one word that mixes letters, digits and signs, is given to no model. The
  number that counts the changes of the clipboard is compared before and after the read, so a copy that changed while it was read is not used. The text goes to one model, as a value of JSON with no tool to
  use, and no other takes over. **A model in the cloud** needs "Let a cloud model read what you ask about" on and "Keep questions on this PC" off, and a confirmation card that names the model and the
  amount and shows how the text begins; the switches, read-only mode (a model on this PC answers instead, if there is one), the model and its address, the private session and, for an item of the history,
  that it is still there are looked at again when it is pressed. The audit log gets the model and the number of characters before anything is sent (nothing is sent when it cannot be written). The answer is
  shown as plain text (nothing in it can be clicked), says when it holds a web or email address that your text did not, and reaches the clipboard only by Copy or "copy that"; a cut answer cannot be copied,
  and the history of the bar keeps only that it was done. **What it does not cover:** a model may write what the copied text tells it to, so read an answer before you use it; a secret without a known shape
  is sent like any text; and a copy that a dictation paste restored is one of Beekeeper's own, so the mark of a password manager on the copy before it is gone. What `npm run verify:windows` checks of it passes on a Windows runner; the rest has not been tried on Windows.
- **Everyday tools (HiveTools): pasting what was copied into another app (TO-18).** It is off until you turn it on (Settings > Tools > Paste into other apps). It is a command of the bar (a task has a tool of its
  own, below), and the words have to name the clipboard or an item of the history's list, and an app. The app is found by the name of its program (or a known name of it, "word" for winword.exe), never by the title of a window,
  and the frontmost of its windows is taken; a minimized or missing one is said so. Nothing is pasted into a terminal (by its program or by its window class, whatever runs in it), a remote desktop or a virtual
  machine, File Explorer, the Start menu or a launcher, a password manager or another program that Guardian never touches, a window of Beekeeper, a window whose program or class cannot be told, or, while Beekeeper
  does not run as administrator, a program that does (or one that will not say): Windows would drop the keys, and a Beekeeper that you run as administrator can paste into such a window. An editor with a terminal
  inside takes one line at most. Guardian's rules for apps, read-only mode and its sign-in and payment warnings are asked as for a
  step of a task (`pasteRules`), but not the clipboard permission of the tasks: you asked for this one. The copy is read through the same gate as rewriting it (TO-05). **Nothing happens before the yes** to a
  card that shows the window, how much and how it begins; at the yes the window (its process, program and title), the rules, the switch, read-only mode and the copy (the clipboard's change number, or the item)
  are looked at again, and the keys are sent only while that window is in front and the clipboard holds what was shown. Your clipboard is not written again (Ctrl+V pastes what is there); an item of the history is
  put on the clipboard and left there. The audit log gets the program and the number of characters before anything is done (nothing is pasted when it cannot be written), never the text. **Taking a selection** ("copy
  the selected text from Chrome into Notepad", or "the selected text into …" for the window that was in front when the bar was opened, noted only while the switch is on) is one more step before the question: the
  source window is brought to the front and Ctrl+C is pressed there, only while it is still in front with the title that the rules were asked about, and the copy is taken only when it is that program's and the
  same gate lets it be read. No Ctrl+C is pressed in a terminal or an editor with a terminal inside (it stops what runs), a remote desktop, a password manager or another program left alone. The copy stays on
  your clipboard, and the log says which program it was copied from. **What it does not cover:**
  Beekeeper cannot see where the cursor is, so a paste can go to a browser's address bar (its suggestions get the text) or a chat box, and it cannot tell that a paste landed ("I pressed Ctrl+V"). What `npm run verify:windows`
  checks of it passes on a Windows runner; the rest has not been tried on Windows.
- **Everyday tools (HiveTools): the tools of the Queen for what was copied (TO-04, TO-05, TO-18).** `list_clipboard_history`, `copy_clipboard_item`, `paste_clipboard` and `rewrite_clipboard`
  (`src/main/hive/tools/clipboard/queenTools.ts`), each offered only while its switch is on. **No word of the clipboard reaches the model that plans or the one that looks a step over:** a list and the questions
  say the kind, length, program and age of an item; what is pasted or rewritten is read and written by the program. Each needs Guardian's clipboard permission (`clipboard.read`, `clipboard.put`,
  `clipboard.transfer`), read-only mode refuses all but the list, and a paste is rated high, so it asks at every autonomy level and with every rule. An item is named by its number in the list that the task was
  given and bound to its id at the question; "what is on your clipboard" is bound to Windows' change number, and nothing copied since is pasted or written over (with no number from Windows nothing is written over either). A paste that the bar would warn about (a sign-in or
  payment window, a title too long to read) is left to the bar; a browser's warning is in the question. A rewrite uses only a model on this PC, and puts no cut answer and no answer with an address of its own on
  the clipboard. The permission and read-only mode are asked again while a tool runs, before each read, model and write and right before the keys. A task that has pasted (or whose keys Windows took only in part) asks before what it does next, since it can read a window back. A task asked in a private session that has ended does none of this. **What it does not cover:** another program that copies in the very instant that a rewrite is written can be written over; and the question of a paste does not show the text, so look at what is on your
  clipboard before you say yes.
- **Everyday tools (HiveTools): arranging windows.** It is off until you turn it on (Settings > Tools > Arrange my windows), and the switch is read again by the one service that the bar ends in
  (`src/main/hive/tools/windows/service.ts`), which is also what a task's tool will end in. "This window" is the window that was in front when the bar was opened: it is asked of Windows
  (`GetForegroundWindow`) in the same turn in which the bar is told to show, before it takes its place, at every opening of the bar, whether the switch is on or not (as "close this window", below, needs no switch), and kept in memory for ten minutes; a window that cannot be told,
  Beekeeper's own windows and its own process, the desktop (the shell's "Program Manager"), a window with no title, one that is smaller than 100 by 50 pixels, one that is always on top or lets every click
  through, and one of a program that cannot be named are never arranged, and a request about "this window" that cannot be answered is refused and moves no other window in its place. What is read of a window is
  its handle, its process, the name of its program, its title (to match a name that was said, and never kept, shown or logged), its frame and its state. Placement uses the asynchronous calls of Windows
  (`SetWindowPos` with `SWP_ASYNCWINDOWPOS`, `ShowWindowAsync`), and putting a window back, which has no such call, uses `SetWindowPlacement` through the asynchronous call of koffi, on a worker thread that is
  waited for a second and a half at most (and for no more than three such calls at once, which is what Node's own threads leave to it), so that a window that hangs can never keep the main process, which runs the
  emergency stop, from answering; the result is read again (a window that did not land is asked once more, with its borders measured again, as a monitor with another scaling has others) and a
  window that did not end up where it was put is said so, not claimed; a handle that belongs to another process than the one that was looked at is left alone (asked again before every look at the window and every call that changes it, as the waits between the calls may have let the window close and Windows give its handle to a window of another program: such a window is not looked at, moved or put back, and the answer is that it is not the same one), a window that Beekeeper remembers (the one noted in front, one to put back, or one that focus keeps out of the way) also carries a property of its own (`BeekeeperWindowMark`, a counter of no meaning, taken off when the window is forgotten), so that a new window of the same program that is given the handle of a closed one is told from it (a window that takes no property is told by its handle and process), asking a window to go to the monitor that it is on changes nothing, and a program that runs as administrator
  refuses and is told as refused. The switch of Settings > Tools, read-only mode and the emergency stop are looked at again right before each window is changed, as any of them may have come since the request began, and a request
  that is under way (arranging or putting back) is ended at once when the switch is turned off or read-only mode is turned on: what it had done stands, and the windows that it had not reached are left as they are and said
  to be (the ones that a putting back had not reached stay on the list, and are put back when read-only mode is off). What was moved is written down with how every window stood before and after (the raw
  placement that Windows gave, opaque to everything but the adapter), in memory only, for the last 10 arrangements and half an hour, and is forgotten when the switch is turned off, when a private session ends and
  when Beekeeper closes, and what a request that was still under way when that happened would have written down is not written down after it; "put my windows back" puts a window back only if it is still where Beekeeper left it (its state and its place, to four pixels), so a window that was moved by somebody else since is not
  moved again. Read-only mode refuses the arrangement and the undo. The words of the answers name programs, never titles. The direct commands of the bar do not apply Guardian's never-touch list or the rules for
  apps (as no direct command does: they are the words of the user); a task arranges windows with the tool `arrange_windows` (`src/main/hive/tools/pcTools.ts`), which names the programs by their files, so that Guardian's never-touch list and the
  rules for apps are held to them at the question, and again at each window right before it is changed (by the title that it has right then, read again, as a tab of a browser may have changed since the windows were listed; a title that cannot be read is not known, and a rule for a title holds; there a Never touch rule also holds when it calls the app as Windows shows it, "Google Chrome", which the question's own check does not), and by the adapter before each call to Windows that changes it, after whatever it waited for (a restore, an earlier try), so that a program set to Never touch after the question is left alone from then on (c-adv 105900 F1, c-wire 115906 F1, c-sec 122618 F1), and asks Guardian for its own step (`window.arrange`, low, asked like any step that changes something); it has no "this window" and no undo, and the moves of one task are put back by one "put my windows
  back". What arranging does not do: it does not close, focus, type into or click a window ("close this window" and "switch to" are the commands below), it does not see a window of another desktop or a minimized one (it lists the windows that can be
  seen), and it does not move a window that Windows keeps from being moved. What `npm run verify:windows` checks of it passes on a Windows runner; the rest has not been tried on Windows.
- **The bar's commands "close this window", "switch to …" and the media controls.** They are direct commands of the bar: no task and no model is offered them, they need no switch, read-only mode refuses them, and, like every direct command, they do not apply Guardian's never-touch list or the rules for apps.
  "Close this window" posts `WM_CLOSE` (`PostMessageW`), as the window's close button does (a program with unsaved work asks; nothing is forced or ended), to the window that had the keys when the bar was opened, always on top or not, and to no other: it is refused when that window is gone or was replaced by a new one with its handle (the mark tells), takes no mark (a program that runs as administrator), is Beekeeper's own, or is the desktop or the taskbar. "Switch to <name>" gives the keys (`SetForegroundWindow`) to a window of the program
  that was named (the names of programs before the titles of windows), restoring a minimized one as it was; a window that is hidden in the tray or on another desktop is left where it is, and the picked window is checked again right before it is given the keys (by its mark, or by its title when it takes none). "Play" and "pause" run `resources/scripts/media-session.ps1` (by `-File`, with one of those two actions), which asks the media session of Windows; "stop the music", "next song" and "previous song" press the media key (`SendInput`). Unit-tested against fakes; not tried by hand.
- **Everyday tools (HiveTools): workspaces.** A workspace is a name for at most 8 items that open together: a program (by name, with an optional place for its window), a file (by a full path of a drive) and a web page
  (https only, no name and password in it). It has its own switch (Settings > Tools > Start workspaces, off), not the one of arranging windows, and is ended by one service
  (`src/main/hive/tools/workspaces/service.ts`) that the bar and the page of Settings end in, which looks at the switch and at read-only mode again right before each item is opened, gives every call the signal of a
  supervisor that is ended the moment either turns (as the windows service does: c-sec 202915 F1), and tells what it did not reach. A start is asked about first, and the yes carries what the question showed: the
  workspace as it was and a counter that moves whenever the switch or the mode forbade workspaces and whenever a private session began or ended, so that a workspace that was edited since, or a question from before the
  switch went off and on, opens nothing (`changed`). What a program is opened by is its name: the app is found right before it is started, first among the installed apps that start a program of that name (told by what each
  starts, never by what it is called: a shortcut by where it leads (only one that opens the program itself and tells what it runs: not a batch file, a shell with arguments of its own, a document, a folder or a web app of a
  browser (its `--app` or `--app-id` argument), and, for a program that Beekeeper knows by name, one whose name is exactly that app's, with no more than a version or a build after it ("Chrome Remote Desktop" is not Chrome);
  what a shortcut opens is checked again when it is started), a built-in app by the program that shows its windows, a packaged app by the programs that its name stands for,
  and told apart by the name that fits best; the only app that starts it is opened only when its name says so), else by the rules of "open <app>" (the one app that the name clearly is, never such a web app, document or other shortcut
  that only starts the program of the name); two that it comes to equally, or none,
  open nothing. It is never a path or a command line, and the services of a command put the guard of read-only mode's last look over
  the call of `launchApp` (replacing the caller's own), so the service asks its own look right before the call as well and hands the supervised signal on. This is not frozen at the question: an app that was
  installed between the question and the yes can change which app a name comes to, within those rules. A file is opened by the files tool (inside the user's folders, kinds that are not programs, the switch of "Look for files",
  Guardian's permission, read-only mode, and a last word asked as the last thing before it is handed over: that tool checks its own gate first and then awaits the caller's word, so a word that took real time could see the
  switch revoked meanwhile (a known gap of that tool, which is not reachable here: the service's word resolves in the same tick)), and a page by the browser of the user after the address is checked again. Nothing is ever closed. The windows are found by the program that was started (a title is never
  looked in), the top window of each program only, and are put back by one undo; a program that already had a window may be given its top window, not necessarily a new one (a launch returns no process), except that File Explorer, whose program draws the Control Panel too, is given only a window that was not on the screen before it was opened; the consoles of Windows (Device Manager, Event Viewer), which all run in one program, the shells (whose windows another program draws) and a program whose file name has a space at an end are opened and not placed. Built-in programs start in the user's folder, not Beekeeper's. A yes to replacing a workspace is bound to the workspace as the question showed it, checked again right before the write. Making a workspace
  of the open windows reads only the program and the frame of each (never a title), needs both switches, and is refused in a private session and when one begins or ends while it looks. The list is `workspaces.json`
  (versioned, checked by a strict schema on every read, written atomically by the store of documents; a file that cannot be read locks the list and is never written over, one that is not valid is put aside); the page of
  Settings is the only window that may list, keep or delete (`workspaces:*`, settings role; it is told of a change by an event that carries nothing), each call is validated again by the service, an id is made and never taken from a call, and names are one line of plain text with no
  character that cannot be seen (a new name must also be one that the words of the bar read back, or it is refused). A change is reported as written only once the file has it; while it is only in memory, both the card of the bar and the page of Settings say so. Deleting from the bar asks first, deleting from Settings does not, and both work in read-only mode and while the switch is off (what a person asks to forget can be forgotten). What it does not
  do: it does not close or focus a window, type or click, run a command line or a script, or open a file outside the user's folders; Beekeeper's guard for apps and its never-touch list are for tasks, not for the words of the
  user in the bar. A task can list the workspaces (`list_workspaces`: names, programs, the names of files and the sites of pages, never a full path or a whole address) and does not start one: the apps that a workspace opens
  are found after the question, so Guardian's rules for apps would see none of them (it opens the items one by one with their own tools, each asked of Guardian). The words "open … workspace" are taken by
  this command whatever the switch says, so that they are not taken from opening an app: when the switch is off, or no workspace is called so, they are handed to the other commands exactly as the engine would
  have chosen without this one (so "open citrix workspace" opens the app), after the check of read-only mode that was made for the words as a start; this adds no authority, since what runs then is the command
  that would have run. A compromised assistant window can submit a request and
  press a confirm button as it can for every question of the bar. What `npm run verify:windows` checks of it passes on a Windows runner; the rest has not been tried on Windows.
- **Everyday tools (HiveTools): focus mode and the one notifier.** Focus mode (Settings > Tools > Focus, off) is one service
  (`src/main/hive/tools/focus/service.ts`) that the bar, the tray, the chip of the bar, Settings and the emergency stop all end in. It begins only with its switch on and read-only mode off (the effect kind of
  its start and extend is `window.arrange`, so read-only mode refuses them before the command begins), it always ends by itself (25 minutes when none is said, 8 hours at most), and ending is never refused. It looks
  at the time, the switch and read-only mode every two seconds against two clocks (the clock of the PC, which goes on while it sleeps and may be set back, and one that only goes forward; the time is up when either
  says so), and what asks Windows to keep windows out of the way is begun and not waited for, so that a call that sticks cannot keep focus from ending. The keeping is done by the windows service (`keeper`): it
  minimizes only windows of the programs that were named, by the whole name of the program's file (without ".exe", and otherwise as it is: no Unicode form, no trimming) and never by a title, without taking the keyboard from the window in front (a window that has it itself hands it on, as any minimize does), that are on the list of windows that can be arranged (not Beekeeper's own, not the shell, titled,
  large enough, not letting clicks through, not always on top) and that have a button in the taskbar (`recoverable`, from `GetWindow` and the extended style: a dialog or a tool window that its program owns is left
  as it is, since nobody could bring it back and its owner is blocked behind it), at most five windows per look and three tries per window, looks at the switch and read-only mode again right before each window,
  never touches again a window that was brought back, keeps no record to put back, and never closes, moves or types into a window. Windows of those programs that are minimized or hidden are looked at too (the same
  facts of each: program and frame, and only for the programs that were named, by `notShown` of the probe) at the first look that can tell, so that one that was put away before focus began, or by the person, is left
  alone when it comes back; one that a program makes hidden and shows later is a new window, and is minimized. A stop (the Stop buttons, the words "stop" and "cancel", and the double Escape that stops a task that works the screen) ends the
  keeping and leaves the rest of focus on; Esc, which closes the bar, the words that only close the bar or quiet it ("close", "never mind", "be quiet": `dismissal`) and the app quitting are not a stop of it
  (`src/main/hive/tools/focus/stop.ts`). A stop that ended the keeping leaves the line that every stop leaves in the audit log ("cancelled focus 1": no program and no window), and none in a private session.
  The notices that arrive by themselves are held by `src/main/notifier.ts`, the one place that decides: every notice of the PC is made in `src/main/notifier.electron.ts` and sent with a kind
  (`informational`, `own` or `essential`), a test fails for any other file of `src/main` that makes one or imports `Notification` from Electron, only `informational` notices are held, a held notice is counted
  and dropped (its title, its words and what a click does are not kept), and a kind that is not known is shown. The end of a task, a question that a task waits on, a timer and the answer to what a person just asked
  (the toast of an update that the person asked for with "Check for updates" among them) are never held. The IPC of focus: `focus:status`, `focus:end` and the event `focus:changed` carry when focus ends and what it does
  of the windows, never a name of a program or a notice; `focus:programs` carries the names of the programs that have a window (the name of the file, never a title) and answers the settings window alone. Focus does
  not switch on the Do Not Disturb of Windows (there is no supported way to), and the words say so ("do not disturb" begins nothing, so read-only mode lets it be answered). A focus that was on while a private
  session was on makes no notice of Windows and no entry of the audit log. A task can look at focus (`focus_status`: whether it is on and how long is left) and start it (`focus_start`: `window.arrange`, asked with the programs named, which
  Guardian's rules for apps are held to; that focus keeps those programs and no others (none when arranging windows was off, whatever is switched on later), and its keeper asks the rules again at each window before it minimizes it, for as long as it lasts, so a program set to Never touch since is left alone ("Ask first", set since, does not stop what a step that was asked or allowed has begun); refused while focus is on, and refused when the list changed after the question); no task ends focus or cuts it short. What `npm run verify:windows` checks of it passes on a Windows runner; the rest has not been tried on Windows.
- **The accent color (UX-17).** Two settings, `general.accent` (one of nine names) and `general.accentCustom` (six lower-case hex digits after a `#`, checked by the schema; a value of another kind that a file
  holds is dropped or repaired when it is read, and a change that a window asks for is refused). The main process sends the windows only a `#rrggbb` that it checked (`src/main/appearance.ts`), a window makes
  the colors itself (`src/shared/appearance/accent.ts`) and sets only those, as the values of five named custom properties of its own page (`src/renderer/lib/appearance.ts`): no text of a setting or of a
  message reaches a style, and there is no new channel (`theme:changed` and `app:info` carry the look).
- **Updates** come from GitHub Releases over HTTPS through `electron-updater` (and are disabled for the
  portable build). Releases are **not code signed**, so Windows SmartScreen shows a warning on first
  run ("More info" > "Run anyway"). Verify downloads against the release page.
- **What Beekeeper can put back is a closed register, and only you ask for the undo (GU-18).** `src/shared/guardian/rollback.ts` lists, as the catalogue of the
  kinds of step is listed, what can be undone and how: a kind that is not there cannot be recorded, so no tool promises an undo that nothing carries out. What it
  takes to put each thing back is a strict schema of numbers, ids and paths (never a word of a person), checked when it is recorded and again when it is read.
  The register (`src/main/guardian/rollback.ts`) keeps at most 50 changes in memory, none of them on the disk (and none of a private session: what it changed is dropped when it ends,
  and a step of a private task that finishes after the session has ended leaves nothing, though another private session is on by then: the register counts the sessions that have ended and holds a step to the count at which it began), and answers the Settings window only: the channels
  `guardian:rollbacks` and `guardian:undo` are for no other window and take nothing but the id of one change; there is no tool of a model for it, so injected text
  can never put anything back, nor make Beekeeper do it. An undo is a change like any other: refused in read-only mode (looked at when it is asked for, again when its
  turn comes, again after the thing was looked at, and at each call that it makes, so that a mode that comes on while the volume is being put back ends it there and says
  that only part of it may be back; a volume that was put back only part of the way, the level and not yet the mute, counts as still to be finished, and the second try sets the mute and not the level again), held to the places that Guardian protects
  (both ends of a moved file), written to the audit log before anything is done ("no audit, no action"; nothing is written of what it was about in a private
  session), run under the emergency stop from the moment that it is asked for (a stop reaches an undo that waits behind another, and the changes of a task that were
  not begun yet), one at a time, and once. Before it changes anything it asks the thing whether it is as the step left it (the volume and
  the mute, the brightness, that the note is still the newest, that the timer still runs, and for a moved file that the file at its new place is the same size and
  has the same time of change, and that the old place is empty) and leaves it alone when it is not. A note that was deleted is written again only while the notes are
  not full (a new note would push the oldest one out), and the receipt of a note that a step wrote or deleted is the note that the call of the step returned, and not what
  is found afterwards (notes that came in while the question waited are not mistaken for it). What it says of a failure is fixed words, never the words of the
  error. The sentence "You can undo this afterwards" is the word of the tool for that one step, made only after it read the state before the step, and never
  because of the kind of step (a timer is set and cancelled by one kind); the sentence "This cannot be undone" comes from a table that has a reason for every kind
  that is never undone (a test fails for a kind that has none). What it does not do: it keeps nothing across a restart; it cannot undo what a program did after a
  click or a key; it does not put back the theme (Beekeeper cannot read it), a deleted file or a sent message.
- **A request that several agents carry out is one request to Guardian (AG-13).** The tasks of one request share a `TaskTree` (`src/main/guardian/tree.ts`) that the
  gate holds them to together, so that nothing is true of one agent and not of the others: text that gave orders, a picture whose words could not be read, or memories
  that were given to a model taint the request and not the agent that read it, so every change of every agent of it asks for a click from then on (also the agents that
  began before, that run beside it and that begin later); what you say in a private session to any part of the request keeps the words of all of it out of the audit
  log for good, and so does a request that began in a private session (a bee that is handed a part after the session has ended is private too); two agents never put a question to you at the same time (each waits for its turn, in the order in which they came, leaves the line when it is stopped,
  and is decided again when its turn comes, so that a stop, a change of the settings or a no that another agent was told meanwhile is held against it, and a stop is
  written to the audit log as a question that was cancelled); and a step that you said no to is not asked again of another agent of the request, which is told so and
  is not asked either, until you say something new or say yes to it (an agent that was told no may ask again, as a task always could). What an agent may ask for is held
  by the gate for every step that it asks, and not by the tools that it was shown (`AgentLimits`, `src/shared/guardian/agent.ts`): the kinds of step on its list, the
  permissions that it may use (a paste needs the clipboard as a look at it does), a network only when it has one and a ceiling for the risk. A step beyond them is
  refused and written to the audit log before anyone is asked and before anything runs (`not-for-this-agent`, `above-the-agent-ceiling`); a refusal that the policy gives
  keeps its own reason; and what the limits let through is decided by the policy exactly as for the Queen. The limits are made by the main process and copied and frozen
  when the task of the agent begins (a model or a window cannot widen them), they combine only by narrowing (the lower ceiling, the kinds that both allow, the
  permissions that both have), and the permissions that you gave to a task are copied to the tasks that it hands steps to and never shared. A question of an agent says
  which one asks, in words of Beekeeper's own (the name of its role), and not in words that a model wrote; the question about a permission is put whole, with the name in front.
- **The Queen hands a part of a task to a bee through a tool that she answers herself, and a bee is made in one place (AG-09).** `src/main/hive/agents/runtime.ts` is the only
  place where a bee is made, so that what must hold for every bee is held in code and not asked of a model: the switch (Settings > AI > Let bees help, off) is asked again at
  every call, so a bee cannot be asked for once it was switched off; only the Queen hands parts over (a bee has no `delegate` and no `ask_user`, so there is no depth and no crowd:
  six parts at most in a task, one at a time); a bee is a task of the same request for Guardian (the tree, the limits of its role, a copy of what you allowed, an id of its role
  in the audit log and fixed words for what it was handed); its toolbox and its runner are its own (the tools of the kits of its role: the executor holds the toolbox that it was
  made with, so a bee that was only shown fewer tools could still call the others), and the gate would refuse the rest. What the model of a bee is told is the request as you said
  it, with everything that you changed in it or answered since, all of it (a request that has grown beyond 16,000 characters is not cut: the part is not handed over, and the Queen
  does it herself), and then a note of the planning model, of at most 600 characters and framed as a note that does not widen the request; the Guardian Bee that looks at the steps
  of a bee is given the same request, whole, so that what you said last is held against the step; the note is looked at for
  orders before it is handed on, as everything that a model writes may be, and a finding taints the whole request. What a bee answers comes back inside an untrusted block that
  is scanned (a finding taints the whole request, which the Queen's next step and every bee's ask about), cut to 1,500 characters, with how it went in fixed words. A bee ends
  cleanly: its signal is aborted before its task ends, a stop of the Queen's task is a stop of the bee and the emergency stop reaches it by itself, a pause holds it where it
  holds her, the changes that you make to the request reach it, what it spends is spent from the Queen's budget (its tool calls from the same pool, counted with her own against the
  most that a task may call, so that what the bees used is not there for her to use again; its time never past what is
  left of hers) and the time that it waits for you is not the task's. A task that handed a part over keeps nothing for the draft of a workflow, which would leave the part out.
  What a bee was asked and said is never on the card (it shows the name of the bee, where it stands and a count of steps) nor in the audit log. What it does not do: no bee
  works the screen (the Vision Bee looks at it, see below, and has no tool that moves the pointer or types), only the bees that look and change nothing run beside each other (AG-11: a ceiling of "look only" and no screen, look or window kit), and a bee's answer is data for the Queen to weigh and not proof
  that the thing was done.
- **The Vision Bee looks at the screen, and nothing that it does reaches the pointer (AG-04).** It has the tools of the `window` and `look` kits, under the screen's rules
  for its own task: the way in first, then what it opens; no picture for a model that cannot be shown one (and the bee is not offered while there is none); nothing while the
  screen is switched off. One set of drive tools serves the Queen and her bees: each task of a request keeps what it saw in a slot of its own, a look by a bee makes the
  Queen's earlier one out of date (the engine places every step against the last picture it took), a takeover of the mouse or keyboard reaches every slot and holds the
  whole task, and the end of the task lets every slot go. It asks for the screen in its own name, and Guardian holds it to looking (a ceiling of "look only", and no kind of
  step that clicks or types).
- **The tools of the families reach a bee only through its kits, and the one fix of the PC doctor is the Queen's (AG-06).** The PC doctor and the tools of this PC are families of
  tools that other parts of the app hand to the Queen. A tool is in a bee's hands only when a kit names it (`src/shared/hive/agents/kits.ts`: deny by default, and a test fails
  for a tool that is in no kit, not the planner's own and not listed as the Queen's alone), and the switch of its family is asked at every look-up, in the bee's toolbox as in
  the Queen's, so a bee cannot call what was switched off. The **Doctor Bee** has one tool, the doctor's check, which asks for the one permission that it needs ("What runs on
  this PC", asked in the bee's name) and is held to the kind of step "look at what runs on this PC", at the lowest risk and with no internet; the fix, which closes programs
  (a high risk, a critical one when forced), is the Queen's alone (`QUEEN_ONLY_TOOLS`), and the gate would refuse it to the bee even if the tool were in its hands (tested). The
  offers of the doctor belong to the request (`taskScope` takes the first task of it), so that what the bee found is what the Queen may put to you, in a question made from the
  offer as before and not from any word of a model; each reading replaces the offers of the earlier one, and they are let go when the request ends. What the bees of a task
  changed is part of what the task changed for the register of what can be put back (`undoTask` and `forgetTask` take a task and the tasks of its bees, and not another task
  whose id only begins alike).
- **The Guardian Bee can only say no, in words that are ours, and the gate does not trust what it says (AG-08).** `src/main/guardian/review.ts` is the contract and
  `src/main/hive/agents/reviewer.ts` the model. The gate asks it only about a step that the policy (and the limits of the agent) let through or ask about: a refusal is never put to
  it, so it cannot turn a no into a yes, and a yes from it changes nothing. What it may say is a closed list (`REVIEW_REASONS`: not asked for, injected, unsafe), taken from one
  strict JSON object of at most 400 characters; anything else (words, a second object, an unknown reason, extra fields) is no answer, and the gate checks the shape again whatever the
  reviewer returned. No word of the model is kept or shown: the refusal is a decision code of ours with a fixed sentence, which is what the card, the audit log and the planner hold.
  The request and the step go in as data, each in a block named by a random string that nothing in them can close (the lookalikes are defused and hidden characters are taken
  out), and what is in them is cut to its gist (the end of a long request is kept, where the user's changes are); at worst a step that carries an injection makes the Guardian Bee
  refuse a step, which is the safe way to fail. The gate holds it to a time (eight seconds, and a stop) whatever it is, tells it to stop at both, and when it cannot be had goes on as
  without it and writes that to the audit log once for the task (only for a step that does go on: one that is refused has the record of its refusal), unless the user switched on "Do nothing the Guardian Bee could not look at" (`guardianReviewRequired`): then the step
  that it was to look at is refused (`review-unavailable`) and nobody is asked. The step is decided again after the look, so that a stop, read-only mode or a rule that came meanwhile wins over a
  yes. It asks the models that the user set up, held to the same settings as the planner ("Keep questions on this PC", the spending limit, and the memories: when a model of the
  task was given them, what it is asked carries them (`memoryDerived`), so that it goes only to a model that may have them). It is asked only when there are the user's words to hold
  the step against: a task of a workflow, which the user approved as a whole, has none.
- **What a bee found is passed on by name, as data, and never to a bee that goes on the internet if it was found on this PC (AG-10, AG-12).** `src/main/hive/agents/context.ts` keeps
  the answers of the bees of one run of the Queen (`TaskContext`, made by `forRun`): at most eight, as plain words cut to 1,500 characters and cleaned of what a person cannot see,
  in memory, gone with the task and never written down. `delegate` takes up to three names (`inputs`, each of the shape `scout-1`, checked against a pattern and looked up, and
  used for nothing else), and a bee is given the answer that a name stands for in a block that its own task made (a random boundary, the same scan for orders as for any text that
  a bee reads, a finding taints the whole request) under words that say that it is data; what a bee that was stopped had not finished saying is not kept. The rule that keeps what
  is learned outside apart from what is known on this PC (no bee has both kits) holds here too, in code: a bee whose role has the internet is given only what a bee that has it found
  (`mayRead`), so the Scout Bee cannot be handed the Worker Bee's file names or the Memory Bee's memories by name whatever the Queen asks, and the refusal is in words of ours (it does not tell the Queen to carry the answer across in her own words) and says nothing
  of what was found. Nothing is passed unless the Queen names it, and nothing outside the task can be named. What the wall does not do: the note of the planning model is its own words, and
  the same model holds the answers and has the same tools on the internet itself, so a note is not checked against what the bees found (it is scanned for orders, like any text that a model
  writes, and the tool tells the Queen not to put what was found on this PC in the note of a bee that uses the internet).
- **Bees work at the same time only when they look and change nothing, and a call is checked whole before any of them begins (AG-11).** `delegate_many` hands two or three parts over (the
  schema takes no fewer and no more, and the same part schema as `delegate`). `mayRunBeside` (a ceiling of "look only" and no screen, look or window kit) is the rule, held in the runtime and not only in
  what the tool offers: one desktop and one mouse, so a bee that changes things on the PC or looks at or works the screen is refused beside another, whatever the Queen's model sends. Every part is
  planned first, with everything that `delegate` checks (the switch, the bee, the permissions, the answers named for it, the parts left, the time, the tool calls), and the parts
  before it in the call counted as spent; one that cannot be handed over refuses the call, and nothing has begun, none of the notes has been looked at and nothing is counted. The tool calls that
  are left are shared between the parts (each gets an equal part of what is left, less what the earlier ones were given), so that together they never take more than the task has, and one
  call is made at a time, whichever of the two tools: nobody is handed a part while others work on theirs. Each bee is a task of its own for Guardian (its own id, its own limits, a copy
  of the permissions, the tree of the request: one question to the user at a time, taint and privacy for all), a stop reaches each, a bee that fails does not take down the others, and the
  step of the Queen tells how each went in words of ours. The time of the task stops counting only while every bee that works waits for the user, and starts again as soon as one goes on.
- **What the page of the Hive is shown is projected by hand in one place, and what is kept of a task is numbers (AG-15, AG-16, UX-11).** `liveOf` (`src/shared/hive/activity.ts`) makes what
  Settings > Hive is told of each task, copied field by field and never spread from a view. A task that is private is no more than `{ private: true, id: 'private', state }` (not its id, its words, its
  steps, its bees, its times or what it used); a task is private when it began in a private session, when the user spoke to it in one (`hearInPrivate`) and when a part of it was handed to a bee in one,
  which Guardian makes of the whole request in the tree that the task shares with its bees (`TaskManager.privateRun` asks the tree whenever the task is shown, kept or told of, so that it stays so after the
  session ends). A task that is not private is what its card in the bar shows: the request cut to 300 characters, the newest 100 steps with the line that each wrote (which can hold words of the
  request or of what a tool touched, such as a file name or a search), the bees and what they used; not what a model said with its tool calls, the question that the task asked (a step that asked one is told
  as "Asked you a question", for its line holds the question), the answer or the detail of a step. The projection is explicit because the schemas of the router (`out<T>()`) only type what is returned and do not
  check it. `hive:activity`, `hive:clearActivity`, `hive:kept` (two numbers, how many tasks are in the record and how many ended tasks the page lists, for the words and the button of "Clear history" in Settings > Privacy, which is not sent the tasks) and the event `hive:activityChanged` are for the
  Settings window alone (the bar, which steers a task, is not given them, and Settings is not given `hive:control`, `hive:amend`, `hive:answer` or `hive:tasks`). The monitor
  (`src/main/hive/monitor/monitor.ts`) sends only while the Settings window is loaded, at most four times a second and always the newest snapshot, each with a number that grows so that the page drops one
  that comes late; the preload does not keep what comes before the page of the Hive listens (`keepsBacklog`), since the page asks for the picture when it opens and an older one may hold what has been made
  private or cleared since. The history (`src/main/hive/monitor/activity.ts`) is in memory and nowhere else: the newest 200 tasks that are over, each made by `recordOf` and checked through a strict schema
  (`src/shared/hive/monitor.ts`) that has a place for numbers and the closed words of the states and for none of the request, the answer, a step, the name of a tool or of a file, so that the history is never
  a second copy of what a task held. A task is recorded only if it was admitted while "Save conversation history" was on and no private session was, and only if nothing has happened since that makes the
  record one of what was not to be kept: a private session that began or ended, the switch turned and a clear each void every task that was admitted before them (a ticket bound to counters of each, as
  `WorkflowHistory` does for its runs; a change that was told and cannot be said to be either is counted as one). The manager does not offer a private task for a record, and a run of a workflow is never
  recorded. Turning the switch off stops new records and does not erase those that are kept. "Clear the record" and "Clear history" (Settings > Privacy and the history of the bar) erase them, let go of the
  tasks that ended that the bar and the page list (`TaskManager.forgetFinished`, with what was kept of them for the draft of a workflow), and are never refused (the conversation history is cleared first, and
  when it cannot be, nothing of the Hive is, but for one case: when the rows were deleted and only the copy that the end of the program leaves could not be, the tasks are let go of too, as the rows are, and the
  error is told). Both buttons stay on as long as a task that ended is listed, even when nothing was recorded (the switch was off), as that is the text of a request that a button must be able to erase. What the counts are: the meter's own count of each attempt, by the Queen's planner and by each bee, added to a picodollar as the meter adds (so they equal what
  Settings > AI says); the checks of Guardian Bee are not attributed to a task, and a cost is an estimate at the prices that the user entered. What it does not do: the times are how long a task or a part took and
  not how long it was busy, a page that is left open shows what it was told last, and the Settings window holds the live view in memory for as long as its page is open.
- **A bee that the user makes is a record, and what it may do is made from its tools in code, never from its words (AG-14).** `src/shared/hive/agents/custom.ts` holds the whole of it. A bee is one entry of
  `ai.customBees` in the settings (at most six, off until the user makes one, and asked for only while "Plan tasks" and "Let bees help" are on): an id, a name (letters, digits, single blanks and hyphens of
  the alphabet of the machine, 2 to 24 of them: a letter that only looks like another is refused), one line that says what it is for, instructions of at most 800 characters (plain text: no hidden or
  control character), kits from a closed list of nine (`CUSTOM_KITS`: not the kits that close, erase or switch the PC off, not the screen, the memory, the doctor or the developer) and at most eight steps.
  There is no field for a ceiling, a permission, a network, a mode or a budget, and the schema is strict, so there is none to forge: `compileCustomBee` makes the role from the record alone, the ceiling is the
  highest risk of the kinds of step that its kits may ask, its permissions are the ones that those kinds need, it goes on the internet when a kit can carry words out, its mode is the quick one and its budget is
  made from its steps (one tool call and 45 seconds for each, three minutes at most: a model may ask for several tools in one turn, so the calls are what is counted). The words of the user can therefore only narrow what the bee does: the rules that every bee has come first in its prompt (`agentPrompt`),
  its toolbox is the tools of its kits and nothing else, and the gate holds it to the limits of its kits for every step whatever those words say (`AgentLimits`, as for the built-in bees). **The wall of
  the built-in bees holds on the kits:** a bee that reads what is on this PC (`READER_KITS`: `local-info`, which reads the system, the battery and the names of files, and the notes and the timers, whose
  tools tell the bee the note that it deleted and the label of the timer that it cancelled) never has a kit that can carry words out of it (`EGRESS_KITS`): the weather and the dictionary, a page of the web,
  the launcher (the opening of a site and a search hand their words to the browser) and the mail kit (a draft is handed to whatever opens `mailto:`, which may be a web site). The schema refuses the two together
  (a test runs the real tools of the notes and the timers, so that a kit that gives back what is kept on this PC is not taken for one that only writes), the page of Settings does not offer them together and says
  why, and a bee that has a kit that carries counts as one that goes on the internet, so that `mayRead` does not hand it, by name, anything that a bee found on this PC. (The built-in Worker Bee keeps
  the launcher and `local-info` together, as before.) The id is a `b` and five characters made at random when the bee is made, is never used for another and holds no word, so that no bee can be taken for
  a built-in one, and the name that a question, the card and the report of a task show is "name (custom bee)"; the Memory Bee is set apart by its id and by nothing else, so no name gives a bee its way to
  the memories. The list is read bee by bee when the settings are read (`recoverBees`, before the sections are checked): a record that is not well formed, or that breaks the rule of the list (a name used
  twice, more than six), is left out, with one line in the log that has no word of it, and the rest of the settings and the other bees stay; a change that arrives from a window is not repaired but
  refused whole. A change of the bees is one of what restricts (`restricts` in the handlers): it is written to the disk before the page is told, and refused in fixed words when it cannot be; the page keeps the
  words of the refusal and, while they are there, sends the same change again when it is asked for it (`SettingsController.save` with `again`, for the window already shows what the main process holds in memory),
  and closes the form only when the main process confirms the write. The roles are
  made again each time that one is needed, from the settings as they are then, so a bee that was removed or switched off cannot be asked for (the tool does not offer it, its schema does not take its id,
  and the runtime asks again), and a bee that is at work when it is changed, switched off or removed stops its task (`TaskManager.revokeBees`, called from the change of the settings, and the card says why),
  since what it was given was taken when it began. A call that hands several parts over at once (`delegate_many`) is looked at again after the memories of its parts were asked for, which takes time in
  which the settings may change (`unchanged` in the runtime, and the switch of the bees): a bee that was changed, taken away or switched off in the meantime is not begun with what it had, and the call is
  refused whole. Only the Settings window is given the bees (no list of another window has the field). What this does not do: the name, the line and the instructions
  go with the task to the language model that plans it and to the one that runs the bee, as the words of any task do (the routing, "Keep questions on this PC" and the spending limit apply as ever), a model
  may repeat them in an answer that the bar shows (as it may the standing instructions), so words that have the shape of a key or a password are refused (`looksSecret`) and the page says not to write one, and
  they are kept in the settings file of this PC as the user wrote them; nothing of them is shared or exported by Beekeeper. That file is the root of trust, as for the standing instructions and the level of
  Guardian that are in it: a program that can write it can write a bee, and the line of a bee is read by the Queen as part of what she is told of the bees. The wall holds what a bee finds and what is passed
  on by name; what the Queen writes in a note to a bee, or does with her own tools (she has the same ones that carry words out), is her own, as for the built-in bees (AG-10 above), and taking
  that away is a matter of tracking what the planner has read, which is not part of this. Two reads that the kits make are left as they are, since the built-in Worker Bee has them too and neither carries the words of the user: the
  launcher tells the model which installed app matched the name that the model sent, and the daily briefing of `local-info` asks the weather service for the place that the user set. A bee of the user does not
  widen what the user allowed: every step of it is
  put to Guardian, a step that it may not take is refused before anyone is asked, and "ask before each step" still asks.

## The Rust app (`native/`)

A second build of Beekeeper, in Tauri with a Rust core, is in `native/`. The installer does not ship it yet
(`native/PARITY.md`). Its boundary:

- The page calls one command, which checks the channel against the window's role with the same table as the Electron app
  and refuses channels that are not ported. It does not run the zod schemas: each handler reads only the fields that it
  uses, and `app:log` keeps the schema's bounds and writes only a failure's listed words.
- Of Tauri itself the page may only listen to events.
- The bar and the glow go only to the app's own pages and open no window; their CSP allows only the app's own scripts
  and connections, and no form.
- The listening glow is a second window, over the whole screen and above the others, shown only while the bar listens
  (a debug build can show it with the bar, `BEEKEEPER_GLOW_DEMO`). Clicks pass through it, it never takes the keyboard,
  and only its light is drawn: everywhere else it is transparent. It may only hear its state.
- It reads the Electron app's settings file and the speech model it downloaded, checked against the pinned checksum,
  and writes nothing there. It reads the settings again within a second of a change; while another program holds the
  file, what was read before stands, and at start the locked settings (microphone off) stand for it.
- It opens the microphone only while the wake word is on and the microphone is allowed, and lets it go within a second
  or two of either being turned off; the sound stays in memory, is heard on this PC, and is not kept.
- Speech runs on this PC: sherpa-onnx (2.0.1, loaded from beside the program or `BEEKEEPER_SHERPA_LIB`) with the packs
  that the Electron app downloaded and checked. A page's recording is taken only while the microphone is allowed, at
  most a minute of it, and is not kept or written anywhere.
- The bar's page records only while the microphone is allowed; it is given no camera and no screen. Switching the
  microphone off hides the bar and loads its page anew, which ends a recording.
- Dictation types only into the window that had the keyboard when it started, never into Beekeeper or an elevated
  window, stops when that changes or the microphone is switched off, and waits for the shortcut's keys to be let go; what
  it may not type is left on the clipboard (nothing once the microphone is off). On X11, an elevated window is one of a
  program of root's or another user's, one whose user cannot be read, or a polkit, pkexec, gksu or kdesu prompt; a
  shell that `sudo` started inside your own terminal is not told apart. Esc and the pill's button end it.
- It opens only an app of its own list (the Start menu and Store apps, Mac applications or desktop entries), a website
  of its list of known sites by name, or the http(s) address that a request names ("open example.com").
- It closes an app only when a request names it, by asking its windows to close as their close button does, and never a
  program of the system. One that stays open is ended only after a yes within two minutes, and never in read-only mode.
  "Close this window" asks only the window that was in front when the bar was opened (kept for ten minutes), never the
  desktop or the taskbar, to close as its close button does; "switch to" only brings a window forward.
- "Pause", "next song" and the like press the system's media keys or ask the player that runs (Windows' media session,
  `playerctl`, Spotify or Music on macOS).
- It shuts down, restarts or puts the PC to sleep only after a yes within two minutes, and then ten seconds later, so
  that the card's Cancel, Esc or "stop" can still end it. The Recycle Bin is emptied only after such a yes. Neither is
  done in read-only mode.
- A screenshot is taken only when a request or the Studio's "New capture" asks for one, of the screen under the pointer,
  with Beekeeper's own windows left out, and saved as a new file in Pictures/Beekeeper (never over another); nothing is
  sent anywhere. "New capture" keeps the picture in memory alone when "Save automatically" is off, unless "Open
  Capture Studio" and "Copy automatically" are both off, as then it would be lost. The card's buttons
  open or show only files of that folder, and read-only mode, Esc or "stop" (for "New capture", closing the Studio too)
  keep a picture from being written. None is taken while "Black out sensitive programs" is on, which this version cannot
  do yet.
- Capture Studio gets the picture in memory and may only act on it: copy it, save it or its edit into
  Pictures/Beekeeper (an edit never over the picture as taken), and move those files to the bin.
- "Scroll capture" turns the mouse wheel only over the window of the picture, brought to the front, and takes only that
  window's part of the screen. It never scrolls a program of the built-in list (password managers, shells, the registry
  editor) or one that a rule says "never" (its title words matched as the Electron app matches them, and held to be
  there when a title cannot be read in full), is refused while "Black out sensitive programs" or read-only mode is on,
  and Esc, "stop", a key, a mouse button or moving the mouse ends it. Read-only mode that comes on while it scrolls ends
  it too: what was scrolled is only shown, neither saved nor copied. A rule or the blackout switched on meanwhile stops
  it as well: nothing is turned or taken after that.
- Esc or "stop" ends everything under way, and a newer request ends the request before it: nothing more is opened,
  closed or changed for it, and a helper that runs for it is ended. What you said yes to (a force close, a shutdown's
  countdown) goes on until Esc, "stop" or its Cancel; a newer request does not end it.
- Words that name a file or ask about your own things are never sent to a search engine: the app's rules (`keepsSaid`,
  held to the same cases by a test), and a request to read a file anywhere on a drive or at the root. With "Keep
  questions on this PC" on, a request that no command reads is not sent to a search engine either.

## Dependencies

Dependencies are pinned through `package-lock.json`. `npm audit` is run before every release; the
result for the current release is recorded in `BUILD_LOG.md`. For 1.1.0 the production tree
(`npm audit --omit=dev`) has no findings at all. The full-tree audit was rate limited by the build
machine's registry proxy (HTTP 429), so for the development tooling the 1.0.0 result stands (no high or
critical findings): the moderate ones are `minimatch` (reached only through the ESLint toolchain,
dev-only) and `uuid` inside `vosk-browser`, whose advisory concerns the `v3`/`v5`/`v6` functions with a
caller-supplied buffer - the recogniser only generates random `v4` message ids.
1.1.0 adds one runtime dependency, `sherpa-onnx-node` (Apache-2.0, prebuilt N-API binaries from the
k2-fsa project), which only ever opens the pinned, hash-verified model packs.
