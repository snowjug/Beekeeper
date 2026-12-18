<a id="roadmap-top"></a>

<div align="center">

<img src="assets/logo.png" alt="Beekeeper logo" width="72">

# The Hive roadmap

**Every feature we want, what already exists, and the order we build it in.**<br>
This file is the source of truth for the status counts shown in the [README](../README.md#the-hive).

[Legend](#legend) · [Snapshot](#snapshot) · [Pillars](#pillars) · [Build order](#build-order) · [Design decisions](#design-decisions) · [Risks](#risks-and-open-questions) · [Rules](#rules-for-changing-a-status) · [Sources](#sources)

<sub>Reviewed against Beekeeper 1.1.1 on 2026-12-18</sub>

</div>

<img src="assets/divider.svg" alt="" width="100%">

## Legend

| Mark | Status         | Meaning                                                                                                  |
| :--: | -------------- | -------------------------------------------------------------------------------------------------------- |
|  ✅  | **Shipped**    | Works in the released app today (1.1.1). Caveats are written in the notes.                               |
|  🧪  | **Built**      | Implemented and unit-tested in the repository, but not yet verified in the packaged app on Windows.      |
|  🟡  | **Foundation** | A working building block exists in the code base and the feature grows from it, but it is not there yet. |
|  🔜  | **Planned**    | Not started. Design only.                                                                                |

The IDs (`DR-01`, `VI-04` ...) are stable: use them in issues, commits and pull requests.

## Snapshot

<!-- snapshot:start -->

**179 requirements** in 11 pillars: **41** shipped, **3** built, **46** with a foundation, **89** planned.

| Pillar                       | ✅ Shipped | 🧪 Built | 🟡 Foundation | 🔜 Planned |   Total |
| :--------------------------- | ---------: | -------: | ------------: | ---------: | ------: |
| HiveDrive                    |          0 |        0 |             7 |          8 |      15 |
| HiveVision                   |          4 |        0 |             6 |          3 |      13 |
| HiveLive                     |          9 |        0 |             4 |          1 |      14 |
| HiveMemory                   |          0 |        0 |             4 |         10 |      14 |
| HiveLearn                    |          0 |        0 |             1 |         15 |      16 |
| HiveDoctor                   |          0 |        0 |             4 |         13 |      17 |
| HiveTools                    |          4 |        0 |             2 |         13 |      19 |
| The Hive                     |          0 |        0 |             5 |         12 |      17 |
| HiveGuardian                 |          6 |        3 |             7 |          2 |      18 |
| AI model flexibility         |          3 |        0 |             4 |          4 |      11 |
| Desktop experience and UI/UX |         15 |        0 |             2 |          8 |      25 |
| **All pillars**              |     **41** |    **3** |        **46** |     **89** | **179** |

<!-- snapshot:end -->

## Pillars

The wording of every requirement is the product brief's own. "Today" says what 1.1.1 does about it.

### 1. HiveDrive: Skydive-like computer control

Real-time AI-powered desktop control, built on the open-source [DeskDive](https://github.com/lymvista/DeskDive) engine. Control the whole Windows desktop by voice or text, watch it work, and take over at any moment.

| ID    | Requirement                                                                     | Status | Today (1.1.1) and what is new                                                                                                            |
| ----- | ------------------------------------------------------------------------------- | :----: | ---------------------------------------------------------------------------------------------------------------------------------------- |
| DR-01 | Control the entire Windows desktop through voice or text                        |   🟡   | 31 voice and text commands over an injected Windows layer (apps, volume, brightness, power, settings pages). General GUI control is new. |
| DR-02 | Click, type, scroll, drag and navigate applications                             |   🟡   | Unicode typing through `SendInput` ships (dictation). Click, scroll and drag are new.                                                    |
| DR-03 | Execute complex, multi-step tasks across applications                           |   🔜   | Needs a planner. Today's engine runs one command per turn with a short follow-up context.                                                |
| DR-04 | Understand live screen changes during execution                                 |   🟡   | 27-49 ms GDI capture and offline OCR exist; a continuous observe-and-act loop does not.                                                  |
| DR-05 | Dedicated AI cursor showing where Beekeeper is interacting                      |   🔜   | Click-through overlay windows exist (edge glow, Circle to Search); the cursor is new.                                                    |
| DR-06 | Live visual highlighting of buttons, fields and menus                           |   🟡   | Same overlay layer; it needs UI Automation or visual grounding to know what to highlight.                                                |
| DR-07 | Change instructions while a task is running                                     |   🟡   | A new request already aborts the previous run (`AbortController`); tasks do not exist yet.                                               |
| DR-08 | Pause, resume and cancel ongoing tasks                                          |   🟡   | "Stop" and Esc cancel confirmations, AI streams and speech today. Pause and resume are new.                                              |
| DR-09 | Instant manual takeover through mouse or keyboard                               |   🔜   | Needs a low-level input hook that tells injected from physical input. Dictation already refuses to type when the focus moved.            |
| DR-10 | Automatically detect failed actions and attempt recovery                        |   🔜   | Commands report failures with friendly cards; automatic retry is new.                                                                    |
| DR-11 | Verify that requested tasks have actually been completed                        |   🔜   | Post-condition checks per task (UI state, file exists, window title).                                                                    |
| DR-12 | Intelligent selection between direct system actions and visual computer control |   🔜   | The command engine is the direct path; the router that prefers it and falls back to visual control is new.                               |
| DR-13 | Multi-monitor support                                                           |   🟡   | Per-display capture, DPI mapping and placement ship for the bar, Circle and Capture Studio; agent control does not use them yet.         |
| DR-14 | Real-time execution progress                                                    |   🔜   | Streaming answers exist; a step timeline for tasks is new.                                                                               |
| DR-15 | Guide-only mode without taking control of the computer                          |   🔜   | Overlay hints without input injection; needs the AI cursor and annotations.                                                              |

### 2. HiveVision: screen intelligence

| ID    | Requirement                                                 | Status | Today (1.1.1) and what is new                                                                                                                            |
| ----- | ----------------------------------------------------------- | :----: | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VI-01 | Enhanced Circle to Search functionality                     |   🟡   | Circle to Search ships (lasso, tap, double-tap a line, Shift-drag, keyboard selection, offline OCR, smart actions). The rows below are the enhancements. |
| VI-02 | Circle, highlight or select anything on the screen          |   ✅   | A glowing lasso that morphs into a selection box, tap a word, double-tap a line, Shift-drag a rectangle, keyboard selection.                             |
| VI-03 | Search selected images, objects and products                |   🟡   | "Search image" puts the crop on the clipboard and opens Bing Visual Search (paste it there). In-app object and product identification is new.            |
| VI-04 | Ask questions about selected screen regions                 |   ✅   | "Ask about this image" streams an Azure OpenAI vision answer. Opt-in; unit-tested with fakes, never run against a live service.                          |
| VI-05 | Extract and copy text from images                           |   ✅   | Offline Tesseract OCR with copy, search and read aloud. Capture Studio's "Extract text" does the same for screenshots.                                   |
| VI-06 | Translate on-screen content                                 |   ✅   | "Translate" opens Bing Translator with the recognised text. In-place translation over the screen is new.                                                 |
| VI-07 | Explain error messages and code                             |   🟡   | "Ask about this image" and the AI fallback can explain circled or pasted text; there is no dedicated mode.                                               |
| VI-08 | Understand graphs, documents and diagrams                   |   🟡   | The same vision path with a vision-capable model; no dedicated chart or document parsing.                                                                |
| VI-09 | Summarize active windows and webpages                       |   🔜   | Needs window and page text (UI Automation, browser integration) or a screenshot plus a vision model.                                                     |
| VI-10 | Identify relevant application controls                      |   🔜   | Needs Windows UI Automation or a GUI-grounding model.                                                                                                    |
| VI-11 | Draw live arrows, annotations and highlights on the desktop |   🟡   | Capture Studio's editor draws arrows, shapes and text on screenshots; the live desktop overlay is new.                                                   |
| VI-12 | Automatically understand the active application's context   |   🟡   | The foreground window (handle, process) is already read for dictation; understanding what it shows is new.                                               |
| VI-13 | Provide interactive, step-by-step visual guidance           |   🔜   | Builds on the AI cursor, annotations and guide-only mode.                                                                                                |

### 3. HiveLive: voice intelligence

| ID    | Requirement                                        | Status | Today (1.1.1) and what is new                                                                                                                        |
| ----- | -------------------------------------------------- | :----: | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| LV-01 | Custom "Hey Beekeeper" wake word                   |   🟡   | The fixed phrase "Hey Beekeeper" ships (opt-in, offline Vosk). A custom phrase and a Hindi-trained model are new.                                    |
| LV-02 | Natural, real-time voice conversations             |   🟡   | Whisper recognition and the natural voice ship; the loop is turn-based, not full-duplex streaming.                                                   |
| LV-03 | Continuous listening mode with explicit activation |   🟡   | The wake word is an explicit opt-in with a tray indicator; an open-ended conversation mode is new.                                                   |
| LV-04 | Push-to-talk mode                                  |   ✅   | Hold the hotkey to talk (Settings > Voice).                                                                                                          |
| LV-05 | Interruptible voice responses                      |   ✅   | Esc, "stop", a new request or the hotkey cut the voice at once. Interrupting by talking over it comes with LV-02.                                    |
| LV-06 | Simultaneous conversation and task execution       |   🔜   | Needs tasks that run in the background while the voice loop stays open.                                                                              |
| LV-07 | Multilingual voice interaction                     |   ✅   | English, Hindi and Hinglish with automatic language detection. More languages are on the roadmap.                                                    |
| LV-08 | Natural and customizable voices                    |   ✅   | Ten on-device voices with previews and a speed slider; ElevenLabs and Azure voices are optional.                                                     |
| LV-09 | Background noise suppression                       |   ✅   | Chromium noise suppression, echo cancellation and auto-gain on every microphone session, plus an adaptive noise floor in the end-of-speech detector. |
| LV-10 | Automatic microphone selection and testing         |   ✅   | Uses the Windows default device; Settings > Voice has a device picker and a live level test, and the first-run tour has a microphone step.           |
| LV-11 | Voice dictation into any supported application     |   ✅   | `Alt+Shift+D`: English, Hindi or both, spoken punctuation; the text is typed (or pasted) into the focused app.                                       |
| LV-12 | Context-aware follow-up commands                   |   ✅   | "What about tomorrow?" after the weather, "5 minutes" after "set a timer": the last five turns are kept.                                             |
| LV-13 | Switch seamlessly between voice and text           |   ✅   | The bar takes both and they share one pipeline.                                                                                                      |
| LV-14 | Maintain conversation context across tasks         |   🟡   | The last five turns live in memory and the last 200 requests are saved, but the context itself does not survive a restart.                           |

### 4. HiveMemory: personal intelligence

| ID    | Requirement                                                 | Status | Today (1.1.1) and what is new                                                                                   |
| ----- | ----------------------------------------------------------- | :----: | --------------------------------------------------------------------------------------------------------------- |
| ME-01 | Persistent long-term memory                                 |   🔜   | Needs a local, encrypted memory store with a schema, retrieval and limits.                                      |
| ME-02 | Remember user preferences and habits                        |   🔜   | Settings are explicit preferences; learned ones are new.                                                        |
| ME-03 | Remember previous conversations                             |   🟡   | The last 200 requests and a one-line summary of each answer are saved and searchable (and can be switched off). |
| ME-04 | Remember successful and failed tasks                        |   🔜   | Depends on tasks (HiveDrive).                                                                                   |
| ME-05 | Remember project locations and frequently used applications |   🔜   | App matching is by name only; there is no usage ranking.                                                        |
| ME-06 | Recall previously successful troubleshooting solutions      |   🔜   | Depends on HiveDoctor.                                                                                          |
| ME-07 | Learn preferred ways of completing tasks                    |   🔜   | Depends on ME-01 and ME-04.                                                                                     |
| ME-08 | Contextual memory retrieval during execution                |   🔜   | The planner asks memory before it plans.                                                                        |
| ME-09 | Searchable personal memory timeline                         |   🟡   | The History panel searches the saved requests.                                                                  |
| ME-10 | User-editable memories                                      |   🔜   | Needs the memory dashboard.                                                                                     |
| ME-11 | Delete or forget specific information                       |   🟡   | Settings > Privacy clears history and notes and "delete last note" exists. Forgetting one memory is new.        |
| ME-12 | Temporary conversations without memory retention            |   🟡   | A global switch turns history off; a per-session private mode is new.                                           |
| ME-13 | Automatic memory consolidation                              |   🔜   | Merge, summarize and expire memories in the background.                                                         |
| ME-14 | Personalized recommendations based on previous interactions |   🔜   | Depends on ME-01 to ME-08.                                                                                      |

### 5. HiveLearn: self-learning automation

| ID    | Requirement                                                               | Status | Today (1.1.1) and what is new                                                                               |
| ----- | ------------------------------------------------------------------------- | :----: | ----------------------------------------------------------------------------------------------------------- |
| LE-01 | Learn workflows by watching user demonstrations                           |   🔜   | Needs recording (LE-02) and a way to generalise it.                                                         |
| LE-02 | Record desktop actions with user permission                               |   🔜   | Opt-in recorder with Guardian prompts and visible indicators.                                               |
| LE-03 | Convert demonstrations into reusable automations                          |   🔜   | A workflow format that stores intent, not just coordinates.                                                 |
| LE-04 | Understand the purpose of a workflow rather than blindly replaying clicks |   🔜   | The planner replays goals and re-grounds each step.                                                         |
| LE-05 | Create workflows using natural language                                   |   🔜   | Depends on the planner (Phase 1).                                                                           |
| LE-06 | Save custom voice commands                                                |   🔜   | Needs the plug-in command and recipe format from the 1.x roadmap.                                           |
| LE-07 | Schedule approved recurring tasks                                         |   🟡   | Timers, alarms and reminders persist across restarts, but only one-shot: "daily" is refused with a message. |
| LE-08 | Event-triggered automations                                               |   🔜   | Triggers such as a file appearing, a time, a window opening.                                                |
| LE-09 | Adapt workflows when application interfaces change                        |   🔜   | Re-grounding steps against the live UI.                                                                     |
| LE-10 | Automatically recover from workflow failures                              |   🔜   | Shares the recovery logic of DR-10.                                                                         |
| LE-11 | Editable visual workflow builder                                          |   🔜   | A window in the full-screen dashboard.                                                                      |
| LE-12 | Import and export workflows                                               |   🔜   | A documented file format with a version and a signature or hash.                                            |
| LE-13 | Reusable workflow templates                                               |   🔜   | Parameterised workflows.                                                                                    |
| LE-14 | Maintain workflow execution history                                       |   🔜   | Per run: steps, outcome, duration.                                                                          |
| LE-15 | Undo supported actions                                                    |   🔜   | An undo registry per action type; not every action can be undone and the UI will say so.                    |
| LE-16 | Improve workflows using previous execution outcomes                       |   🔜   | Feed LE-14 back into the planner.                                                                           |

### 6. HiveDoctor: intelligent PC troubleshooting

| ID    | Requirement                               | Status | Today (1.1.1) and what is new                                                                                          |
| ----- | ----------------------------------------- | :----: | ---------------------------------------------------------------------------------------------------------------------- |
| DO-01 | Real-time system health monitoring        |   🟡   | "System info" and "battery" read CPU, memory, disk, uptime and battery on request; there is no continuous monitor.     |
| DO-02 | CPU, memory, GPU and disk analysis        |   🟡   | CPU, memory and disk figures ship; GPU and per-process analysis are new.                                               |
| DO-03 | Network connectivity troubleshooting      |   🔜   | Adapter, gateway, route and proxy checks.                                                                              |
| DO-04 | DNS and internet diagnostics              |   🔜   | Resolver, latency and captive-portal checks.                                                                           |
| DO-05 | Windows Event Log analysis                |   🔜   | Read-only queries first.                                                                                               |
| DO-06 | Identify resource-intensive applications  |   🔜   | The process list has names and titles only, no CPU or memory yet.                                                      |
| DO-07 | Identify problematic background processes |   🔜   | Depends on DO-06 and signature and path checks.                                                                        |
| DO-08 | Startup application analysis              |   🔜   | Startup folders, run keys, scheduled tasks.                                                                            |
| DO-09 | Windows service diagnostics               |   🔜   | State, dependencies, recent failures.                                                                                  |
| DO-10 | Explain system errors in simple language  |   🟡   | With Azure OpenAI configured, the AI fallback explains pasted or circled error text.                                   |
| DO-11 | Detect potential performance problems     |   🔜   | Rules over DO-01 to DO-09, then trends.                                                                                |
| DO-12 | Recommend evidence-based solutions        |   🔜   | Every recommendation cites the measurement that led to it.                                                             |
| DO-13 | Execute approved troubleshooting actions  |   🟡   | The confirmation service (card, optional countdown, one run per confirm) ships for power, Recycle Bin and force close. |
| DO-14 | Verify whether a fix worked               |   🔜   | Re-measure after the action.                                                                                           |
| DO-15 | Generate detailed diagnostic reports      |   🔜   | A saved report with the evidence and the actions taken.                                                                |
| DO-16 | Remember recurring computer problems      |   🔜   | Depends on HiveMemory.                                                                                                 |
| DO-17 | Proactive system health recommendations   |   🔜   | Opt-in, rate-limited notifications.                                                                                    |

### 7. HiveTools: everyday productivity

| ID    | Requirement                                        | Status | Today (1.1.1) and what is new                                                                                                                      |
| ----- | -------------------------------------------------- | :----: | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| TO-01 | Universal command palette                          |   🟡   | The assistant bar (`Ctrl+Shift+Space`) with suggestions and a command gallery covers Beekeeper's commands; files, settings and app search are new. |
| TO-02 | Natural-language file and folder search            |   🔜   | An index of chosen folders; nothing leaves the PC.                                                                                                 |
| TO-03 | Application launcher                               |   ✅   | "Open Notepad", "launch VS Code": Start menu and packaged apps are indexed, matching is typo-tolerant, and it asks "which one?" when unsure.       |
| TO-04 | Smart clipboard history                            |   🔜   | Opt-in, in memory by default, with sensitive-text exclusion.                                                                                       |
| TO-05 | Rewrite, summarize and translate clipboard content |   🔜   | Needs a language model (local or cloud).                                                                                                           |
| TO-06 | Intelligent file organization                      |   🔜   | Always a preview first.                                                                                                                            |
| TO-07 | Bulk file renaming                                 |   🔜   | Preview and undo.                                                                                                                                  |
| TO-08 | Duplicate file detection                           |   🔜   | Hash-based, never deletes without a confirmation.                                                                                                  |
| TO-09 | Download folder organization                       |   🔜   | Rules plus a preview.                                                                                                                              |
| TO-10 | Window management and arrangement                  |   🔜   | "Close <app>" exists (graceful, asks before forcing); snapping and layouts do not.                                                                 |
| TO-11 | Custom workspace presets                           |   🔜   | Apps, windows and files that open together.                                                                                                        |
| TO-12 | Screenshot capture and editing                     |   ✅   | Capture Studio: crop, pen, highlighter, arrow, shapes, text, blur, pin, copy, share, save, wallpaper, Photo assist.                                |
| TO-13 | Document summarization                             |   🔜   | Needs a language model.                                                                                                                            |
| TO-14 | Quick calculations and unit conversions            |   ✅   | A safe expression parser and unit, temperature and data converters.                                                                                |
| TO-15 | Reminders, alarms and timers                       |   ✅   | Several at once; they survive a restart and fire if they are still due.                                                                            |
| TO-16 | Focus mode                                         |   🔜   | Do-not-disturb, app blocking, a timer.                                                                                                             |
| TO-17 | Meeting and daily routine assistance               |   🟡   | The daily briefing ships (date, weather, reminders and timers, notes); meeting support is new.                                                     |
| TO-18 | Cross-application content transfer                 |   🔜   | Move data between apps through the agent.                                                                                                          |
| TO-19 | Universal search across connected applications     |   🔜   | Depends on connectors.                                                                                                                             |

### 8. The Hive: specialized AI agents

| ID    | Requirement                                                              | Status | Today (1.1.1) and what is new                                                                                    |
| ----- | ------------------------------------------------------------------------ | :----: | ---------------------------------------------------------------------------------------------------------------- |
| AG-01 | **Queen Bee**: understands instructions and coordinates the other agents |   🟡   | The command engine already scores intents and routes one request; planning and delegation are new.               |
| AG-02 | **Worker Bee**: performs desktop operations and executes tasks           |   🟡   | The injected system layer runs the Windows actions today.                                                        |
| AG-03 | **Scout Bee**: researches information and discovers relevant resources   |   🟡   | Weather, dictionary, web search and AI answers exist as separate commands.                                       |
| AG-04 | **Vision Bee**: understands the screen and visual content                |   🟡   | OCR, smart actions and optional vision questions (Circle to Search).                                             |
| AG-05 | **Memory Bee**: remembers context, preferences and past experiences      |   🔜   | Depends on HiveMemory.                                                                                           |
| AG-06 | **Doctor Bee**: diagnoses and troubleshoots computer problems            |   🔜   | Depends on HiveDoctor.                                                                                           |
| AG-07 | **Developer Bee**: assists with coding, debugging and development        |   🔜   | Terminal, editor and Git helpers behind Guardian rules.                                                          |
| AG-08 | **Guardian Bee**: enforces permissions, privacy and execution safety     |   🟡   | Role-checked IPC, confirmations, path guards and encrypted keys ship; a policy engine over agent actions is new. |
| AG-09 | Intelligent task delegation                                              |   🔜   | The Queen picks the agent and the engine for each step.                                                          |
| AG-10 | Collaboration between specialized agents                                 |   🔜   | Agents hand results to each other through a shared task context.                                                 |
| AG-11 | Parallel execution of independent tasks                                  |   🔜   | Limited by one desktop and one mouse: parallel work is for non-GUI steps.                                        |
| AG-12 | Shared task context                                                      |   🔜   | One typed task object every agent reads and writes.                                                              |
| AG-13 | Agent-specific permissions                                               |   🔜   | Each agent gets only the tools its role needs.                                                                   |
| AG-14 | Custom user-created agents                                               |   🔜   | A role, a prompt, a tool list, a permission set.                                                                 |
| AG-15 | Live agent activity monitoring                                           |   🔜   | A live view of who is doing what.                                                                                |
| AG-16 | Agent performance and execution history                                  |   🔜   | Success rate, time and cost per agent.                                                                           |
| AG-17 | Extensible plugin ecosystem                                              |   🔜   | Plug-in commands are on the 1.x roadmap; they become agent tools.                                                |

### 9. HiveGuardian: privacy and security

| ID    | Requirement                                                               | Status | Today (1.1.1) and what is new                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----- | ------------------------------------------------------------------------- | :----: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GU-01 | Explicit microphone and screen capture permissions                        |   🟡   | The microphone is allowed for Beekeeper's own pages only, and screenshots happen only on a hotkey, tray or voice request. Settings > Guardian now holds the permissions for what agents may look at (screen, clipboard, files); a microphone permissions screen is new.                                                                                                                                                                                                                                     |
| GU-02 | Visible microphone and screen activity indicators                         |   🟡   | The tray icon animates while listening and an edge glow shows the microphone is live; there is no screen-capture indicator.                                                                                                                                                                                                                                                                                                                                                                                 |
| GU-03 | Human confirmation before sensitive or destructive actions                |   ✅   | Shut down, restart, sleep, empty Recycle Bin and force close always ask; power actions add a 10 second cancel countdown.                                                                                                                                                                                                                                                                                                                                                                                    |
| GU-04 | Emergency stop independent of AI reasoning                                |   🧪   | Esc and "stop" now cancel pending confirmations, streamed answers and speech through one registry (`src/main/guardian/stop.ts`) that agent tasks will join, without asking a model; every stop that reached something is written to a hash-chained audit log. Unit-tested with fakes, never run on Windows ([check](WINDOWS-VERIFICATION.md#gu-04-emergency-stop-independent-of-ai-reasoning)).                                                                                                             |
| GU-05 | Application-specific access permissions                                   |   🧪   | Settings > Guardian > Apps: never touch, ask first or allowed per program (optionally only for windows whose title contains some text), plus a built-in list of programs that are never touched or captured (password managers, security prompts, shells). The gate enforces it for agent steps, which arrive with the planner (Phase 1); "Try it" shows the decision today. Unit-tested with fakes, never run on Windows ([check](WINDOWS-VERIFICATION.md#gu-05-application-specific-access-permissions)). |
| GU-06 | Exclude sensitive applications from screen capture                        |   🔜   | A block list that blanks those windows in every frame sent anywhere.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| GU-07 | Password and sensitive information protection                             |   🟡   | Logs redact secrets, keys are encrypted, and Photo assist finds and blurs e-mail, phone, card and ID numbers in screenshots. Agents need more.                                                                                                                                                                                                                                                                                                                                                              |
| GU-08 | Secure credential storage                                                 |   ✅   | Windows DPAPI through `safeStorage`; the UI only ever sees a masked hint.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| GU-09 | Protection against malicious instructions found on websites and documents |   🔜   | Matters once an agent reads untrusted content: screen and web text is treated as data, never as instructions.                                                                                                                                                                                                                                                                                                                                                                                               |
| GU-10 | Read-only assistant mode                                                  |   🟡   | The switch is in Settings > Guardian and the gate refuses every agent step that would change something. The commands you speak or type are not blocked yet: that comes when each command becomes a classified tool (Phase 1).                                                                                                                                                                                                                                                                               |
| GU-11 | Configurable autonomy levels                                              |   🧪   | Settings > Guardian: suggest only, ask every time (the default), ask for risky steps, autonomous inside an allow-list of apps. Steps that send, delete, pay or power off always ask. The gate enforces it for agent steps (Phase 1); "Try it" shows the decision today. Unit-tested over every kind of step, never run on Windows ([check](WINDOWS-VERIFICATION.md#gu-11-configurable-autonomy-levels)).                                                                                                    |
| GU-12 | Complete action audit history                                             |   🟡   | Request history and rotating, redacted logs exist; a tamper-evident audit of agent actions is new.                                                                                                                                                                                                                                                                                                                                                                                                          |
| GU-13 | Local-only processing mode for supported tasks                            |   ✅   | Recognition, voice, OCR and commands run on the PC by default; nothing else is sent unless you switch a cloud feature on.                                                                                                                                                                                                                                                                                                                                                                                   |
| GU-14 | Private sessions                                                          |   🟡   | History can be switched off globally; a per-session private mode is new.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| GU-15 | Memory and data deletion controls                                         |   ✅   | Settings > Privacy: turn history off, clear history, clear notes, open the logs folder; downloaded models can be removed.                                                                                                                                                                                                                                                                                                                                                                                   |
| GU-16 | No unauthorized background recording                                      |   ✅   | The microphone is open only while listening or dictating (or with the opt-in wake word); audio is never written to disk; screenshots stay in memory until saved.                                                                                                                                                                                                                                                                                                                                            |
| GU-17 | No automatic privilege escalation                                         |   ✅   | Runs as the user; typing into an elevated window is refused and the text is copied instead.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GU-18 | Action previews and supported rollback mechanisms                         |   🟡   | Confirm cards preview risky actions; rollback is new.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

### 10. AI model flexibility

| ID    | Requirement                                           | Status | Today (1.1.1) and what is new                                                                                                                                |
| ----- | ----------------------------------------------------- | :----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AI-01 | Support multiple AI providers                         |   🟡   | Azure AI Speech, Azure OpenAI and ElevenLabs sit next to the on-device models; more language-model providers are new.                                        |
| AI-02 | Bring-your-own API key functionality                  |   ✅   | Keys typed in Settings are encrypted with DPAPI, never shown again and never logged. Azure and ElevenLabs were never run against live services.              |
| AI-03 | Local and cloud AI models                             |   ✅   | On-device Whisper, Supertonic 3, Vosk and Tesseract; optional cloud speech and chat. A local language model is on the roadmap.                               |
| AI-04 | Automatic model selection based on task requirements  |   🟡   | Speech engines are resolved automatically with fallbacks (Whisper to Vosk, natural voice to the Windows voice); there is no per-task language-model routing. |
| AI-05 | Fast and advanced reasoning modes                     |   🔜   | A per-task choice between a quick and a deliberate model.                                                                                                    |
| AI-06 | Separate capabilities for voice, vision and reasoning |   🟡   | Recognition, voice and chat or vision are separate settings today.                                                                                           |
| AI-07 | Automatic provider fallback                           |   🟡   | Speech falls back from Azure or ElevenLabs to the on-device engines; chat has a single provider.                                                             |
| AI-08 | Offline operation for supported tasks                 |   ✅   | Everything except weather, definitions, web search and the optional cloud features works offline.                                                            |
| AI-09 | Model usage and cost monitoring                       |   🔜   | Tokens, requests and an estimate per provider.                                                                                                               |
| AI-10 | Configurable spending limits                          |   🔜   | A hard stop with a clear message.                                                                                                                            |
| AI-11 | Custom AI instructions and personalities              |   🔜   | The system prompt is fixed today.                                                                                                                            |

### 11. Desktop experience and UI/UX

| ID    | Requirement                                | Status | Today (1.1.1) and what is new                                                                                                                                                               |
| ----- | ------------------------------------------ | :----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UX-01 | Premium native-feeling Windows interface   |   ✅   | Mica on Windows 11 22H2 and newer, a glass fallback before that, springs, a 28 px rounded bar.                                                                                              |
| UX-02 | Floating assistant orb or command pill     |   ✅   | The glass assistant bar with the animated orb.                                                                                                                                              |
| UX-03 | Interactive voice waveform                 |   ✅   | A live waveform in the bar and in the dictation pill.                                                                                                                                       |
| UX-04 | Global keyboard shortcut                   |   ✅   | Four global hotkeys, all rebindable, with conflict detection.                                                                                                                               |
| UX-05 | Dedicated AI cursor                        |   🔜   | Same work as DR-05.                                                                                                                                                                         |
| UX-06 | Animated screen selection overlay          |   ✅   | The glowing lasso morphs into a selection box.                                                                                                                                              |
| UX-07 | Real-time execution timeline               |   🔜   | Same data as DR-14.                                                                                                                                                                         |
| UX-08 | Expandable task progress panel             |   🔜   | A compact view in the bar that expands into the timeline.                                                                                                                                   |
| UX-09 | Minimal, distraction-free assistant mode   |   ✅   | The bar appears on the hotkey and leaves on Esc or when it loses focus; a reduced-motion mode is built in.                                                                                  |
| UX-10 | Full-screen dashboard when required        |   🔜   | Settings is a window today; the dashboard hosts the pages below.                                                                                                                            |
| UX-11 | Interactive Hive agent visualization       |   🔜   | See AG-15.                                                                                                                                                                                  |
| UX-12 | Memory management dashboard                |   🔜   | See ME-10.                                                                                                                                                                                  |
| UX-13 | Workflow creation and management interface |   🔜   | See LE-11.                                                                                                                                                                                  |
| UX-14 | System health dashboard                    |   🔜   | See DO-01.                                                                                                                                                                                  |
| UX-15 | Unified conversation and task history      |   🟡   | A searchable history of requests; tasks join it with HiveDrive.                                                                                                                             |
| UX-16 | Light and dark themes                      |   ✅   | System, light or dark.                                                                                                                                                                      |
| UX-17 | Customizable appearance and accent colors  |   🟡   | The theme choice exists; accent colors do not.                                                                                                                                              |
| UX-18 | Smooth and meaningful microinteractions    |   ✅   | Spring physics and transform-only 60 fps animation.                                                                                                                                         |
| UX-19 | System tray integration                    |   ✅   | Animated states, light and dark icons, the full menu.                                                                                                                                       |
| UX-20 | Native notifications                       |   ✅   | Timers, updates and screenshots use Windows notifications.                                                                                                                                  |
| UX-21 | Multi-monitor support                      |   ✅   | The bar, Circle to Search and Capture Studio open on the display under the cursor with DPI-correct capture. Verified live on one display; mixed-DPI layouts are covered by unit tests only. |
| UX-22 | Accessible keyboard navigation             |   ✅   | Full keyboard navigation, screen-reader announcements and reduced motion; ESLint runs the `jsx-a11y` rules.                                                                                 |
| UX-23 | Seamless onboarding experience             |   ✅   | A five-step first-run tour.                                                                                                                                                                 |
| UX-24 | Automatic updates                          |   ✅   | `electron-updater` from GitHub Releases (the installer build; the portable build does not update itself).                                                                                   |
| UX-25 | Reliable Windows installer                 |   ✅   | An NSIS installer and a portable exe. They are unsigned, so SmartScreen warns on first run.                                                                                                 |

## Build order

The pillars are not built in order: they are built in dependency order. Each phase ends with something a person can use, and each has a "done when" that can be checked.

| Phase | Name                          | Delivers                                                                                                                                                            | Needs | Done when                                                                                                                              |
| :---: | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---: | -------------------------------------------------------------------------------------------------------------------------------------- |
|   0   | **Guardian and model router** | A policy engine (allow, ask, deny per action), an audit log, an emergency stop, and a provider layer (local and cloud, your own keys, fallback, spending limits).   |   -   | Every agent action passes one gate that is unit-tested like the IPC contract, and a provider can be swapped without touching commands. |
|   1   | **Queen: a planner**          | A tool-calling model over the 31 commands (each command becomes a tool), multi-step plans, task state (run, pause, cancel, change), confirmations through Guardian. |   0   | "Open the report, then e-mail it to Priya" completes with the right confirmations, using only direct actions.                          |
|   2   | **HiveDrive MVP**             | The DeskDive engine as a sidecar, the AI cursor, takeover and double-Esc stop, the verification loop, guide-only mode.                                              | 0, 1  | Ten scripted desktop tasks complete unattended on a clean Windows 11 machine and the stop time is measured and published.              |
|   3   | **HiveVision 2**              | Live annotations, summarise the active window, control identification through UI Automation, step-by-step guidance.                                                 |   2   | Guide-only mode walks through a task in an app it has never seen, with the right control highlighted each step.                        |
|   4   | **HiveLive 2**                | A real-time speech-to-speech provider, voice barge-in, talking while a task runs, a custom wake phrase.                                                             | 0, 1  | You can interrupt the answer by speaking and ask a follow-up while a task is still running.                                            |
|   5   | **HiveMemory**                | A local, encrypted memory store, consolidation, retrieval during planning, the memory dashboard, edit and forget.                                                   |   1   | A preference taught once is used in a later session, and "forget that" removes it everywhere.                                          |
|   6   | **HiveLearn**                 | Demonstrations to workflows, schedules, triggers, the builder, import and export, undo.                                                                             | 2, 5  | A recorded workflow runs again after the app's layout changed.                                                                         |
|   7   | **HiveDoctor and HiveTools**  | Diagnostics and reports, file tools, clipboard history, window layouts, focus mode.                                                                                 | 1, 2  | A slow-PC complaint ends in evidence, an approved fix and a verified result.                                                           |
|   8   | **The Hive**                  | Specialised agents, parallel execution, custom agents, the plug-in SDK, the dashboards.                                                                             |  1-7  | A task is split between at least three agents and the live monitor shows each step.                                                    |

## Design decisions

1. **The engine for HiveDrive is DeskDive, run as a sidecar process.** [DeskDive](https://github.com/lymvista/DeskDive) is a native Rust binary (about 17 MB, `MIT OR Apache-2.0`) with an MCP stdio server, physical takeover, a double-Esc stop and a local confirm gate for destructive clicks, so it already solves the hardest 60 % of "control the desktop safely". Beekeeper spawns it with `execFile` and an argument array (never a shell string), pins its version and SHA-256 the way the speech model packs are pinned, and talks to it over JSON-RPC on stdin and stdout. The control layer Beekeeper already has (`SendInput` typing and GDI capture through `koffi`) stays as the fallback, so the engine accelerates the work and is not a hard dependency.
2. **Direct before visual.** A command such as "set the volume to 40" is a Windows call, instant and free. Pixels, vision models and clicks are the fallback for what no direct path can do. The router in `DR-12` enforces that order.
3. **Guardian is code, not a prompt.** Policy lives in the main process, in front of every action, with the same discipline as the IPC contract: closed, typed, validated and unit-tested. A model can ask; only Guardian can allow.
4. **The human always wins.** A physical mouse move, a key press or Esc twice stops the agent without asking any model, and the stop time is measured.
5. **Local first, cloud by choice.** On-device models are the default and cloud providers are opt-in per capability, with your own keys, visible indicators and spending limits.
6. **Screen and web text is data.** Text read from a page, a document or a window never changes the plan. Windows' own agent documentation names cross-prompt injection as the main new risk, so Guardian treats it as one.
7. **Evidence before a checkmark.** See [the rules](#rules-for-changing-a-status).

## Risks and open questions

| Risk or question                        | Why it matters                                                                                                                                                                                                                              | What we do about it                                                                                                                            |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| DeskDive on Windows                     | Its README says the primary tested platform is Linux X11; Windows builds are prebuilt but unproven for our needs: DPI scaling, multiple monitors, elevated windows, the UAC secure desktop.                                                 | Phase 2 starts with a Windows spike and a written compatibility list before any feature is promised.                                           |
| Speed expectations                      | OpenAI's Skydive runs on a custom streaming stack that feeds live video and audio to one model. Public APIs (a screenshot loop with the computer-use tool, realtime audio with images, Gemini Live at about 1 frame per second) are slower. | Direct actions stay instant; pixel steps are measured and reported in seconds, not promised in milliseconds. Every claim cites a recorded run. |
| Cost                                    | Cloud computer use is billed per token, and screens are large inputs. Skydive itself is capped to hours per week on a paid plan.                                                                                                            | Spending limits and usage monitoring ship in Phase 0, before agents. Local models (for example through Ollama) stay supported.                 |
| Prompt injection                        | Anything on the screen can contain instructions. Microsoft's own agent documentation lists cross-prompt injection as a leading risk.                                                                                                        | Screen and web text is data (Guardian); sensitive actions need a human click that no model output can produce.                                 |
| Privacy posture                         | Streaming the screen to a cloud model is a different promise from "nothing leaves your PC".                                                                                                                                                 | Explicit consent per provider, visible indicators, a block list of apps that are never captured, and a local-only mode.                        |
| Azure real-time image input             | Whether Azure's realtime audio models accept images is documented inconsistently; OpenAI's own Realtime API does.                                                                                                                           | Verify against the live service before Phase 4 chooses a provider.                                                                             |
| Elevated windows and the secure desktop | Windows blocks synthetic input into elevated windows, UAC prompts and the lock screen.                                                                                                                                                      | Say so out loud and hand over to the user, as dictation does today. No silent privilege escalation, ever.                                      |
| Unsigned builds                         | An unsigned app that injects input and records the screen looks like malware to SmartScreen and to antivirus.                                                                                                                               | Code signing moves ahead of Phase 2 in the release plan.                                                                                       |
| Idle resource budget                    | Beekeeper idles at about 200 MB today because models load on demand and are released.                                                                                                                                                       | Agents, overlays and the sidecar load on demand too; a new budget is set and measured before Phase 2 ships.                                    |
| DRM and protected content               | Protected video is black in any capture, so a vision loop cannot see it.                                                                                                                                                                    | Documented limit; the agent reports "I can't see that window" instead of guessing.                                                             |

## Rules for changing a status

A row moves to ✅ only when all of these are true:

1. The behaviour works in the **packaged** app, not only in a development build.
2. There is an **automated test or a recorded run** that would fail without it.
3. The **README, PRIVACY.md and SECURITY.md** say the same thing, and any new network call is listed in PRIVACY.md.
4. The **notes column** states every caveat (what was never run live, which setups were not tested).

A row is 🧪 when the code and its unit tests exist in the repository (Windows APIs are replaced by faithful fakes in the tests) and the notes name what was never run live. Work done on a machine that is not Windows can reach 🧪 and no further: only a run of the packaged app on Windows moves a row to ✅.

A row is 🟡 only if the code it builds on exists in the repository today. Anything else is 🔜. Counts in the [snapshot](#snapshot) and in the README are updated in the same pull request as the status change.

## Sources

- OpenAI, [Meet Skydive](https://openai.com/index/meet-skydive/) and the [Skydive help page](https://learn.chatgpt.com/docs/features/skydive): the idea of live, steerable computer control.
- [DeskDive](https://github.com/lymvista/DeskDive): the open-source engine HiveDrive builds on.
- OpenAI, [Computer use](https://developers.openai.com/api/docs/guides/tools-computer-use), the [Realtime API](https://developers.openai.com/api/docs/guides/realtime) and [Realtime with tools](https://developers.openai.com/api/docs/guides/realtime-mcp).
- Microsoft Learn, [Computer use tool for agents](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/tools/computer-use), [GPT Realtime](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/realtime-audio) and [Foundry Local](https://learn.microsoft.com/en-us/windows/ai/foundry-local/get-started).
- Microsoft Support, [Experimental agentic features](https://support.microsoft.com/en-us/windows/ai/ai-features/experimental-agentic-features): agent workspaces, agent connectors and the security principles for agents on Windows.
- Microsoft Research, [UFO2: The Desktop AgentOS](https://www.microsoft.com/en-us/research/publication/ufo2-the-desktop-agentos/): hybrid UI Automation and vision control on Windows.
- [Windows-MCP](https://github.com/CursorTouch/Windows-MCP): an open-source MCP server for Windows UI automation.
