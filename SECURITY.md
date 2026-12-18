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
  main process talks to Azure OpenAI. One documented exception: the Vosk WebAssembly worker
  (`vosk/vosk-worker.js`) is served with its own CSP that allows `unsafe-eval`, because its
  Emscripten glue uses `new Function`. The worker has no DOM, no network beyond the app origin and
  no nested workers; the documents that start it keep the strict policy.
- **IPC is a closed contract.** Every channel is declared in `src/shared/ipc`, restricted to the
  windows that may call it, checked against the sender's role and top-level app URL, and validated
  with zod in the main process before a handler runs. Unknown channels have no handler.
- **No shell injection.** OS commands run with `execFile`/`spawn` and argument arrays only; the
  PowerShell helpers are bundled scripts that take validated parameters. Apps are launched through
  a whitelist (Start Menu shortcuts and UWP AppUserModelIDs from the machine's own index). ESLint
  forbids `eval`, `new Function` and `child_process.exec`.
- **Navigation is blocked.** Windows cannot navigate away from `beekeeper://app/...` and cannot
  open new windows; external links open in the default browser through `shell.openExternal`, only
  for validated `http(s)` URLs (and `mailto:` built from a validated address).
- **Secrets.** Azure, ElevenLabs and the keys of the language models you add in Settings > AI (stored under
  `llm:<id>`) are stored with Electron `safeStorage` (Windows DPAPI), never reach a
  renderer (the UI only sees a masked hint) and are redacted from logs. The Speech SDK gets a
  short-lived token minted in the main process; ElevenLabs requests are made by the main process only.
- **Model addresses are checked twice.** An address typed for a language model must be `https://`, or `http://` only
  when it points at this PC (`localhost`, `127.x.x.x`, `::1`); it may not carry a user name, a query or a fragment. The
  settings editor and the main process apply the same rule, and a settings file that holds a bad address resets only
  the AI section.
- **Files.** The custom protocol serves only the bundled renderer, the voice model file and
  in-memory captures; path traversal is rejected. Paths received from the UI are checked against
  Beekeeper-owned folders; the Capture Studio only ever touches files it created itself.
- **Model downloads are pinned.** The natural voice, Whisper and the optional Vosk model are downloaded over HTTPS,
  checked against a size and SHA-256 sum that is compiled into the app, and installed atomically; a file that does not
  match is deleted. The only archive (`.tar.bz2`) is unpacked with the Windows `tar.exe` after its checksum matched, into a
  scratch folder, and the expected files are verified before they are moved into place. Models are data, never code.
- **Native code.** The native modules are [koffi](https://koffi.dev) (MIT, prebuilt binary), which calls
  `user32`/`gdi32` to take a screenshot in about 40 ms and `SendInput` to type dictated text, and
  [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0, prebuilt ONNX Runtime), which runs the speech models
  inside worker threads of the main process. They are loaded lazily in the main process, never from a renderer, and
  Beekeeper falls back to Electron's `desktopCapturer` / the Windows voice if they cannot load.
- **Typing is guarded.** Dictation types only into the window that had the focus when it started: if the focus moved, or
  Windows refuses synthetic input (an elevated app), the text goes to the clipboard instead. Transcripts are never logged.
- **Dangerous actions need confirmation.** Shutdown, restart, sleep, empty recycle bin and force
  close always ask first; power actions add a 10 second cancel countdown.
- **One emergency stop.** Esc and the `stop` command end everything that runs on your behalf
  (pending confirmations, streamed answers, speech and, in later versions, agent tasks) through a single registry.
  It never asks a model and never waits for the work to finish: the abort signal of a task fires at once and the
  task's result is dropped. Every stop that reached something is recorded in a hash-chained audit log
  (`%APPDATA%\Beekeeper\audit`, up to 5 files of 1 MB, secrets redacted). Changes of the Guardian settings are recorded
  there too. The log is tamper-evident, not
  tamper-proof: whoever can rewrite every file can forge a consistent chain, but nobody can change, remove or insert
  one entry without `verify()` pointing at it. Settings > Guardian shows the newest entries and runs that check.
- **One gate, and questions you can see.** In later versions every step an agent takes on your PC passes a single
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
  a warning on the task card. The commands that ask you themselves (power, the Recycle Bin, force close) have that
  question put to the gate instead, so there is never a second, hidden way to run them. File steps use only the
  document folders and are checked twice, once as a plan and once by the port that opens the file after resolving every
  link: nothing outside them, nothing in a place Guardian protects, never a program, a script or a shortcut. An e-mail
  is only ever a draft in your mail app. The emergency stop, the stop of one task and read-only mode cannot be called,
  changed or argued with by a model. A task ends by itself after a number of steps and minutes you can lower (24 steps
  and 10 minutes at first), a call you said no to is never asked again, and only one task runs at a time.
- **Your instructions are only words.** The personality and the standing instructions of Settings > AI are added to
  the system message of a question as plain text, labelled as yours, after the rules Beekeeper sets itself; the
  question stays a separate message. They can change how an answer sounds. They cannot grant a permission, because what
  Beekeeper may do is decided by the gate in code and by the Guardian settings, never by a prompt. They are limited to
  1,500 characters, and control characters are removed before they are sent.
- **Updates** come from GitHub Releases over HTTPS through `electron-updater` (and are disabled for the
  portable build). Releases are **not code signed**, so Windows SmartScreen shows a warning on first
  run ("More info" > "Run anyway"). Verify downloads against the release page.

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
