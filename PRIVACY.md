# Privacy

Beekeeper is **offline by default** and has **no telemetry**. Nothing about you, your voice, your
screen or your usage is collected, and Beekeeper never sends anything to the author.

## What stays on your PC

| Data                                | Where                                                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings                            | `%APPDATA%\Beekeeper\settings.json`                       | Plain JSON, validated on load.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| API keys (optional)                 | `%APPDATA%\Beekeeper\secrets.json`                        | Encrypted with Windows DPAPI (Electron `safeStorage`); never logged, never sent to a UI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Conversation history (last 200)     | `%APPDATA%\Beekeeper\history.json`                        | Can be switched off and cleared in Settings > Privacy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Notes, timers and reminders         | `notes.json`, `timers.json` (same place)                  | Notes can be cleared in Settings > Privacy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Speech models                       | `%APPDATA%\Beekeeper\models\speech`                       | Natural voice (~129 MB) and Whisper (~160-375 MB), plus the optional ~40 MB Vosk model. Downloaded once, used offline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Logs (5 files x 5 MB)               | `%APPDATA%\Beekeeper\logs`                                | A log keeps only what is plain: a text of letters, digits and a few marks on one short line, or a label of it (that there was a text, how long, and a digest that is good for this run only) when anything about it is not plain (a bracket, an `=`, a long or odd word, a word that names a secret), so a secret in a syntax that nobody thought of is never in it. Recognised text and dictation are never logged, and neither is what a request was about: a failure in the main process (a command, a store, a download, a lookup, a window, an update, the screen reader, dictation, the wake word, speech, a language model) is logged as the kind it was (its name, code, status and place), never with the name, address, city, word, file name or path it was about, in a private session or out of one. A window tells the log the kind of its own failures in the same way, and never a message or a stack. "Open logs folder" in Settings > Privacy. |
| Guardian audit log (5 files x 1 MB) | `%APPDATA%\Beekeeper\audit`                               | A tamper-evident record of emergency stops, changes of the Guardian settings (program names and window titles in your rules included, as they are when they are plain and as a label of them when they are not), when a private session started and ended (never what was asked) and, once agent features are on, of every step they asked for and how it ended. The words of a request or a step are kept as they are when everything about them is plain, and as a label of them (that there was a text, how long, a digest that is good for this run only) when anything is not, so a secret in a syntax that nobody thought of is never in it; a secret that is plain words with no word that names it is kept, since nothing about it differs from what you said. Never sent anywhere. "Clear log" in Settings > Guardian, or deleting the folder, removes it.                                                                                              |
| Screenshots for Circle to Search    | Memory only                                               | Kept in memory for as long as the overlay is open (it closes when you press Esc, click elsewhere or finish) and freed when it closes or Beekeeper exits; a left-open overlay holds it until then. Saved only if you choose "Save image" (`Pictures\Beekeeper`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Language-model usage                | `%APPDATA%\Beekeeper\usage.json`                          | Counts per model and month, for every language model you use, on this PC or in the cloud (requests, tokens and, for a model with a price, an estimated cost): the last 13 calendar months are kept (older ones go at start-up and daily). Never what was asked or answered. Never sent anywhere. "Clear usage" in Settings > AI, or deleting the file, resets the counts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Capture Studio screenshots          | Memory, then `Pictures\Beekeeper`                         | Saved automatically unless you turn "Save automatically" off in Settings > Capture Studio (the folder can be changed). A capture is kept in memory for as long as its window is open (it can close itself after a time you set there; it does not by default) and a pinned screenshot for as long as its pin is open. Each is freed when it closes or Beekeeper exits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Wallpaper pictures                  | `%APPDATA%\Beekeeper\wallpaper`                           | "Set as wallpaper" keeps the picture here because Windows keeps reading the file; the last three are kept, older ones are deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Memory (optional)                   | `%APPDATA%\Beekeeper\memory` (`memory.key`, `memory.bin`) | Only what you ask Beekeeper to remember ("remember that my sister is called Maya"): one line each, 500 at most. Encrypted with AES-256-GCM; the key is sealed with Windows DPAPI (Electron `safeStorage`), so only your Windows account can open it. Off until you turn it on in Settings > Memory; nothing is created until it has something to keep. Change one thing, forget one thing or forget all of it in Settings > Memory (also while it is off). A memory that cannot be opened is put aside in `memory.<date>.old` next to it, still encrypted, and is never deleted by Beekeeper. See below.                                                                                                                                                                                                                                                                                                                                                         |
| What the PC doctor read (optional)  | Memory only                                               | The figures of a check (how busy the processors are, the memory in use, the room on your drives, how long since a restart), the names, memory and processor use of the programs that use the most, and the ids that a fix is taken up by. Kept for the task that asked, for half an hour at most, and none on the disk: they are gone when the task ends, when you switch the doctor off in Settings > Doctor and when Beekeeper ends. The audit log says that a check was made and that a program was closed, in fixed words, never the name of the program.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Changes you can undo (GU-18)        | Memory only                                               | What a task changed that Settings > Guardian can put back: the volume, the brightness, a note or a timer, as a line of fixed words ("The volume was changed from 65% to 40%") and the numbers and ids that it takes to put it back, never a word that you or a model wrote. At most 50, none on the disk: the list is gone when Beekeeper ends, and what a private session changed is forgotten when it ends.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

The memory is yours, and it is off until you turn it on in Settings > Memory. It keeps only what you ask it to keep, in your own
words: Beekeeper never adds to it by itself, and no language model can write to it. The words that you say to the memory itself ("remember
that ...", "what do you remember", "forget number 2") are never sent to a model. What a task is given is another thing: when you ask for a
task that needs a plan, Beekeeper gives the memories that fit your request (at most eight, whole, as labelled data and not as orders) to the
language model that plans it, to a model on this PC always and to a model in the cloud only when you turn on "Use my memories when a task is
planned in the cloud" in Settings > Memory, which is off until you do; they then go with that request to the provider that you chose under AI,
and to no other service. The card of such a task says that they were given and to which model, and every step of that task that changes
something asks for your click. Words that name a secret (a password, a PIN, a key) or look like one (a key, a token) are not kept. What you say to the
memory ("remember that ...", "what do you remember", "forget number 2") is answered by the memory alone: it is not saved in the
history, not written to the logs or the audit log, not used to find a command, to start a task or to search the web, and not spoken
back (Beekeeper says "Remembered", and the bar shows the words on its card). A private session keeps nothing and forgets nothing, and
read-only mode keeps Beekeeper from changing the memory by words (Settings can still edit and forget: the page is you, also while the memory is off). The channels to the memory (list, edit one
thing, forget one thing, forget all of it, start afresh) are open to the Settings window only; every other window has only the words that you say to
Beekeeper, and "forget everything" is not done from the bar. Forgetting replaces the file at once; as for any file on a disk,
Windows or a backup may keep older copies of the bytes, which are encrypted. What you forget, or switch off, is not given to a model
afterwards: not to the next request of a task that is under way, and not to a model in the cloud that takes over from one on this PC.
On Windows Beekeeper puts a new file in place with a move that does not return until it is on the disk (and, where that is not to be had, flushes the new file
itself), and says that something was kept or forgotten only after that, and that is the
most that a program can do: a drive that misreports its cache can still bring back the older file after a power loss. A temporary
file that a write which was cut off left behind holds an older version of the memory, encrypted with the same key: it is removed
when Beekeeper next looks at the memory, and tried again at every write while a program has it open.

The PC doctor is off until you turn it on in Settings > Doctor, and a task that wants to look at your PC asks you first (Settings > Guardian >
What runs on this PC: never, ask for each task, always). It reads how busy the processors are, the memory in use, the room on your drives, how long it has
been since a restart and which programs use the most, with small helper scripts that run on this PC and print numbers; it reads no file, no window, no web
page and nothing that you type, and it does not use the network. What it finds goes to the language model that plans the task, like what any other step of a
task reads: to a model on this PC it stays here, and to a model in the cloud it goes with the task to the provider that you chose under AI and to no other
service (the question says so before you answer it). The name of a program reaches the model only when it is a plain name, and a model can take up a fix
only by the number that the check gave it: it cannot name a program or a process, so nothing that a model writes decides what is closed. Closing a program
always asks for your click. What was found is kept for the task, and forgotten when it ends.

Your voice is processed **on this PC** by the on-device Whisper recognizer (or the small Vosk model if you chose it), and
replies are spoken by the on-device voice. Audio is not recorded to disk, and neither recognised text from dictation nor
the transcripts of your requests are logged. The microphone is only open while you are talking to Beekeeper or dictating,
or - if you turn on the optional wake word ("Hey Beekeeper", or the phrase you choose in Settings > Voice, which is kept in
your settings on this PC and goes nowhere) - while the tray shows the "armed" icon, or - only if you turn on Interrupt by
talking (Settings > Voice, off by default, natural voice only) - while Beekeeper speaks an answer in a conversation: it then
listens on this PC to whether a voice is over the answer, with the same indicators (the glow, the tray icon and the bar), and
reads, saves and sends nothing of what it hears unless it decides that you are speaking; what you say then is a request like any
other. To tell your voice from the echo of the answer it keeps the last three seconds of what Beekeeper itself played, and at
most 1.2 seconds of what the microphone heard while it is judged, in memory only: neither is ever saved, and while it is judged
neither is sent anywhere; they are forgotten when the answer ends with no voice over it. When a voice does cut the answer, that
voice (the 1.2 seconds at the most, the first 0.3 of them from before it was told) and what the microphone hears until the
recognizer you chose is ready (3 seconds in all at the most) are given to that recognizer as the start of your request, like what
you say after it: they go to a service only if that recognizer is in the cloud (Azure Speech), and they are never saved. The wake word listens
locally and forwards audio to the recognizer only while someone is speaking, and acts only on a finished result. The speech models are loaded into memory
only while you use them and are released after three idle minutes (the wake word's own model stays loaded while it listens, and for fifteen minutes after you
turn it off or pause it).

## What can use the network

| Feature                             | Service                                                                                                  | What is sent                                                                                                                                                                       | When                                                        |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Weather                             | [Open-Meteo](https://open-meteo.com) (forecast + geocoding)                                              | The city (or your approximate coordinates), no account, no key                                                                                                                     | When you ask for the weather                                |
| Automatic location                  | ipwho.is / geojs.io / ipapi.co (first one that answers)                                                  | Your IP address, to estimate a city                                                                                                                                                | Weather without a city, if "Auto"                           |
| Dictionary                          | [dictionaryapi.dev](https://dictionaryapi.dev)                                                           | The word                                                                                                                                                                           | "define ..."                                                |
| Natural voice                       | GitHub Releases (`k2-fsa/sherpa-onnx`, a Supertonic 3 package)                                           | A plain file download, verified with a pinned SHA-256                                                                                                                              | Once, when you choose to download                           |
| Whisper recognition                 | Hugging Face (`csukuangfj/sherpa-onnx-whisper-small` / `-base`)                                          | A plain file download, verified with a pinned SHA-256                                                                                                                              | Once, when you choose to download                           |
| Light voice model                   | GitHub Pages / raw.githubusercontent.com (alphacephei Vosk model mirror)                                 | A plain file download                                                                                                                                                              | Once, when you choose to download                           |
| Screen engine                       | GitHub Releases (`lymvista/DeskDive`, version 0.3.0)                                                     | A plain file download (about 5.5 MB), verified with two pinned SHA-256 sums                                                                                                        | Once, when you choose to download                           |
| Web search / translate              | Your default browser, on bing.com                                                                        | What you chose to search for (words nothing else understood, unless "Keep questions on this PC" is on)                                                                             | Search, Translate, Visual Search                            |
| Search on Google or YouTube         | Your default browser, on google.com or youtube.com (only the site that you name)                         | What you chose to search for, as you said it                                                                                                                                       | "google ...", "... on youtube"                              |
| Opening a website                   | Your default browser, on the address you say or on a well-known site you name                            | Nothing from Beekeeper: only the address, which the browser then asks for                                                                                                          | "open github.com", "open gmail"                             |
| Opening the Windows default browser | Your default browser, on bing.com, and only when you press the button that the card offers               | Nothing from Beekeeper: only the address, which the browser then asks for                                                                                                          | "open my browser" when none is remembered, then the button  |
| Updates                             | GitHub Releases (`electron-updater`)                                                                     | A version check                                                                                                                                                                    | At start and every 6 hours                                  |
| Azure Speech (optional)             | Azure AI Speech in the region you configure                                                              | Your voice (recognition) or the reply text (speech), over TLS                                                                                                                      | Only if you enable and configure                            |
| Azure OpenAI (optional)             | The endpoint you configure                                                                               | Your question (and the circled image for "Ask about this")                                                                                                                         | Only if you enable and configure                            |
| ElevenLabs (optional)               | `api.elevenlabs.io`                                                                                      | The text of the replies Beekeeper speaks, with your own key                                                                                                                        | Only if you choose that voice                               |
| Your own language models (optional) | The address you type for each model in Settings > AI (a model on this PC, or a cloud service you choose) | Your question (and the circled image for "Ask about this" if the model reads images), with your own key                                                                            | Only for a model you add and turn on                        |
| Tasks with several steps (optional) | The model that you chose to plan them (on this PC, or a cloud service you choose)                        | What a task reads: file names, notes, text of a window, a screen picture if allowed, and, with the PC doctor on, how busy the PC is and which programs use the most (your own key) | Only if you turn tasks on                                   |
| Documents on a file server          | The server that Windows keeps your Documents or Desktop folder on (a `\\server\share` path), if any      | File-system requests (the names in the folder, the file you allowed), with the sign-in Windows adds                                                                                | A task that looks for files, after you allowed files for it |

Everything else - commands, calculator, unit conversion, timers, notes, OCR, Capture Studio, dictation, speech recognition
and the natural voice, the wake word - runs locally. You can turn updates off in Settings > Updates and never enable the
Azure, ElevenLabs or language-model options.

The one traffic that Beekeeper does not choose is the one to a file server. If Windows keeps your Documents or Desktop
folder on one (a redirected folder, as in many offices), a task that you allowed to look at your files makes Windows ask
that server for the names in the folder, and for the file when the task opens one, and Windows sends the sign-in that it
uses for any share. It is the file system that does this, and not a language model: "Keep questions on this PC" does not
keep it away from the server, and nothing of it goes to a model beyond the names that the task is shown. A folder on this
PC never leaves it, and a path that is not inside one of your document folders, as they are named, is not looked at at all
(so a share of another server is never contacted by looking). Settings > Guardian > Your files turns the looking off.

The everyday tools (Settings > Tools) are each off until you turn them on. Looking for files and folders reads the names, sizes and
dates of what is in your Documents, Desktop, Downloads and Pictures folders when you ask for it, on this PC, and keeps nothing: it makes
no index and saves no list. What it found is in the cards on the screen and, so that "open 2" can mean the second one, in memory with
the last five exchanges of the conversation: it is forgotten when Beekeeper quits and when a private session ends. The history (when you keep
it) holds what you asked and the first line of the answer ("Found 3 matches. PDF files named "taxes", in Downloads."), never the name of
a file. When a task of the Queen uses it, the names and paths that it found go to the model
that plans the task, as the result of any other step does (to a model on this PC, or to the one in the cloud that you chose under AI,
which "Keep questions on this PC" rules out). Opening a file or showing it in File Explorer is done by Windows.

A model you add in Settings > AI starts turned off. Beekeeper only sends a question to an address you typed yourself, over
https; plain http is accepted only for an address on this PC (for example a local Ollama or LM Studio). Keys for these models
are encrypted with Windows DPAPI in `secrets.json`, like the other keys, and are never written to the settings file. A key
is kept only for the address it is first used for: if you change a model's address (or the Azure endpoint) to another host,
its key is deleted and you enter it again. The Azure key that you put in `AZURE_OPENAI_KEY` is used only with the endpoint
in `AZURE_OPENAI_ENDPOINT`; to use another endpoint, type it in Settings and enter the key there too.

The standing instructions you may write in Settings > AI (up to 1,500 characters) are part of every question: they are
sent, like the question itself, to whichever model answers, in the cloud or on this PC. They are kept in the settings
file, so keep passwords and other secrets out of them.

Tasks (Settings > AI > Tasks with several steps, off until you switch it on) send more to the model that plans them:
your request and the last few things you asked, the names of the tools, and what each step returns, for example the
names and folders of the files it found, your notes if it listed them, the weather, or what the volume is. It is the
same model, on this PC or in the cloud, that you set up under Language models, and "Keep questions on this PC" keeps all
of it on this PC. File contents are never read, only names. An e-mail draft opens in your own mail app and Beekeeper never
sends it. The audit log keeps what you asked for, as it does for every step, unless a private session is on. For a step on the
screen it keeps only what kind of step it was and the program it was in (for example "Click in notepad"), never what a model
called the control, the text it typed, why it used the screen, the window title or the words read on the screen. Asking what
a task is doing ("what are you doing") works in a private session too and is not added to the history; the answer is made
from where the task stands, never from what it is about.

Bees (Settings > AI > Tasks with several steps > Let bees help, off until you switch it on) let the Queen hand one part of a task at a time to the Worker Bee, the Scout
Bee, the Memory Bee or the Doctor Bee. Each bee is asked of a language model as the Queen is, the same ones that you set up under Language models, and "Keep questions on this PC" keeps
all of it on this PC: the model of a bee is told your request as you said it (and what you changed in it), a note of at most 600 characters that the planning model wrote
for it, and what its own steps return; it is not told the rest of what the Queen has seen. What a bee answers goes back to the Queen as data, cut to 1,500 characters. The
Memory Bee is the only bee that is given your memories, on the same terms as the Queen (always to a model on this PC, to one in the cloud only when you turned on "Use my
memories when a task is planned in the cloud"), and it is not asked at all when none of them fits your request. Once a model of a task was given them, every model of the
task, those of the other bees too, is treated as holding what they said, so that what was made from them goes only to a model that may have them, and every step of every
bee that changes something asks you. The audit log has, for a bee, that a task of the bee began and ended and each step as it writes every step, under the name of its job
(`scout`, `worker`, `memory`, `doctor`): never the note, what the bee asked or what it found, and nothing at all of the words in a private session. The card says which bee took each step
and how many steps each took, in fixed words, and no word of what a bee was asked or said; the card of a finished task is kept in memory only, as that of any task.

The Doctor Bee, which the Queen may hand a slow PC to while the PC doctor is on too, reads what the PC doctor reads (the programs that run and how much of the PC they use,
the startup items, the services, the error log), under the same question (Settings > Guardian > What runs on this PC), which names the bee. What it reads goes to the model
of the bee and, in what the bee answers, to the Queen's, under the rules above for the bees and under those of the PC doctor in this file. It changes nothing: a fix that it
found is put to you by the Queen, as when she checks the PC herself.

The Guardian Bee (Settings > AI > Tasks with several steps > Guardian Bee, off until you switch it on) gives a step a second look before you are asked about it, with a quick
language model, one of those that you set up under Language models ("Keep questions on this PC" keeps it on this PC, and a spending limit applies). It is told who asks (the Queen
or the name of a bee), what kind of step it is and how risky, the words of the step as the question to you would put them (a file name, the text of a note, the address of an
e-mail draft), whether something that was read has tried to give orders, and your request as you said it with what you said since (the beginning and the end of it, a thousand
characters at most). It is not told what a step returned, nor your memories (when a model of the task was given them, what it is asked is treated as holding them, so that it
goes only to a model that may have them). It is asked about the steps that change something that matters, or about every step, as you choose, and never about the steps of a
workflow. What it answers is not kept: the audit log has, for a step that it said no to, the code of the refusal (`vetoed-not-asked`, `vetoed-injected` or `vetoed-unsafe`) and
what it holds of every step, and nothing at all of the words in a private session.

Using the screen (Settings > AI > Using the screen, off until you switch it on, and it needs the screen engine, a program
you download once) adds pictures to that. When a task looks at your screen, it asks you first, then takes one picture of
the whole screen (all monitors side by side, or one monitor when the task asks to see that one larger), shrinks it to fit
within 1280 by 800 pixels and sends it to the model that plans the task, together with
the words that OCR reads on this PC from the same picture (which Guardian scans for instructions meant for the assistant
and which are never treated as instructions; the picture that comes back after a step gets the same reading, and a
picture whose words cannot be read is handed over as unchecked, after which every change asks). The picture is never saved by Beekeeper: it lives in memory until the task
ends (whichever way it ends: done, failed or cancelled), together with the words that were read from it, and the model is shown only the newest two. Before a task that worked the screen may say that it is done, the same
model is asked once more, with those two pictures, to check the result. With a model in the cloud the pictures leave this
PC, and anything visible on the screen at that moment goes with them, so close what is private before you allow a look;
"Keep questions on this PC" keeps them on this PC. The same reading also says where each word is, and Beekeeper uses it
on this PC to judge a click for itself: the question shows up to 80 characters of what was read at the place, and
nothing of it is saved or sent. When a window of a password manager, or of an app you listed as never
to be touched, is on the screen that the picture shows (the one in front, one beside it, one that other windows
partly cover, or an overlay of it that lets clicks through, which is drawn all the same), the picture is dropped on this PC: it is not shown to the model, its words are not read, and nothing says
which window it was; the task is only told to ask you to close it or move it out of the way. Windows are asked which
ones are on the screen before the picture is taken and again after it, so one that is there for only a moment of the two
counts; when Windows does not say, or a window belongs to a program that cannot be named, no picture is shown either.
A window whose caption is longer than the 300 characters that Beekeeper keeps of it counts as one that a rule for a
title may be about: where you wrote such a rule as "never", it is treated as the window you meant, and it is not looked at.
A window on a monitor that the picture does not show does not count. The same holds for the picture that comes back
after a step. The screen engine itself (DeskDive) runs on this PC only while a task needs it, and ends
a minute after the last one, is given no key or token of Beekeeper's, and is never connected to a model or to the network
by Beekeeper: it only takes the pictures and moves the pointer and the keyboard when it is told to. Text that looks like
a password or a key is never typed by a task when it can be told, also when it is split over several steps; where what was
typed in a field can no longer be followed (after a click and several edits, or where something may be selected), every further piece asks you first instead
(see SECURITY.md), and a step in a window of a password manager, or of an app you listed as
never to be touched, is refused.

A task that you allowed to use the screen can also read the window in front by name and not by picture: Windows tells which
controls it has (their names, kinds, places, and whether they are on, off, disabled or have the keyboard focus) and, when
the task asks for it, the words that are in view in its documents and edit boxes (not the whole of a document: what is
scrolled out of view is not read, and a box that only gives its whole value, and does not say which part of it is in view, is
not read at all: the answer says that some words were not read). That
text goes to the model that plans the task, so with a model in the cloud it leaves this PC like a picture does, and
"Keep questions on this PC" keeps it here. Password boxes, and boxes that are named, labelled or described as one that holds a
secret (a password, a passcode, a PIN, a card number, a security code, an API key, a token), are not read at all. The
same rules as for a picture hold: nothing is read of a window of a password manager or of an app you listed as never to be
touched, and nothing says which window it was; if a window turns into one of those while it is being read, or you take the
screen back, nothing of what was read is used. What another window covers all over (the words of a box and the controls, whose
names are the words that a label shows) is not read either, and the answer says so. The last three reads of a window are kept in memory until the task ends, and
never saved; the text is scanned for instructions meant for the assistant like any other text from the screen, and is
never treated as one.

## Your control

- Settings > Privacy: turn history off, clear history, clear notes, open the logs folder.
- Settings > AI: "Keep questions on this PC" asks only models on this PC, so nothing you ask goes to a cloud model, even
  when the others fail, and even when you switch it on while a question is already being answered (the next model in
  line is checked against the setting as it is then). "Spending and usage" shows what each model used this month
  (counts only, never what was asked or answered) and clears it; with no model left it stays while anything is counted.
- Private session (the lock button in the assistant bar, or Settings > Guardian): until you end it or quit Beekeeper,
  nothing you ask is added to the history, and when it ends the conversation so far is forgotten, a request that is
  still being worked on at that moment included. It lives in memory
  only, so it is off at every start. The audit log records that a session started and ended, never what was asked (a
  task that began in the session keeps its words out of the log until it is over, also after the session has ended, and
  so does a task that began before it and was then changed, or answered, in the session: it is not kept in the list of
  finished tasks either). A notification of Windows (a question that waits, or the end of a task, while the bar is hidden) stays in its Notification Center after the session is
  over, so a task of a private session has none of its words in one: it says "Beekeeper has a question" or "Task finished" and "Open the bar to answer." or "Open the bar to see what it
  did.", also after the session has ended. It
  does not change what is sent to a cloud service you switched on yourself (see above).
- Delete `%APPDATA%\Beekeeper` to remove what Beekeeper keeps in your user profile: the settings, history, notes, logs,
  audit log, usage counts, speech models and wallpaper copies. It does not remove the pictures you saved: Capture Studio
  screenshots (saved automatically unless you turned that off) and "Save image" pictures are in `Pictures\Beekeeper`,
  or in the folder you chose in Settings > Capture Studio. Delete those yourself.
- Uninstalling does not touch your data (the installer asks nothing and deletes nothing in `%APPDATA%`).

## Contact

Questions or concerns: open an issue at <https://github.com/snowjug/Beekeeper/issues>.
