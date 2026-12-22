<a id="readme-top"></a>

<div align="center">

<img src="docs/assets/banner.svg" alt="Beekeeper: don't just use your computer, talk to it. A Windows-first, model-agnostic, self-learning AI desktop operator that sees, understands, acts, remembers and learns." width="100%">

<br>

### Talk to it &nbsp;·&nbsp; circle anything &nbsp;·&nbsp; dictate anywhere &nbsp;→&nbsp; next: let it act, remember and learn

**Don't just use your computer. Talk to it.**<br>
A voice-first desktop assistant for Windows that understands Indian English and Hindi, answers in a human-sounding voice on your own PC and keeps everything local by default. **The Hive**, its next chapter, grows it into a model-agnostic, self-learning AI desktop operator.

<br>

<a href="https://github.com/snowjug/Beekeeper/releases/latest"><img alt="Download for Windows" src="https://img.shields.io/badge/DOWNLOAD-FOR_WINDOWS-FFB300?style=for-the-badge&labelColor=242424"></a>
<img alt="Status: 1.1.1 shipped" src="https://img.shields.io/badge/STATUS-1.1.1_SHIPPED-10B981?style=for-the-badge&labelColor=242424">
<a href="#the-hive"><img alt="Next: The Hive" src="https://img.shields.io/badge/NEXT-THE_HIVE-7C4DFF?style=for-the-badge&labelColor=242424"></a>
<img alt="Works offline" src="https://img.shields.io/badge/WORKS-OFFLINE-00BCD4?style=for-the-badge&labelColor=242424">
<img alt="Voice: English and Hindi" src="https://img.shields.io/badge/VOICE-ENGLISH_%2B_HINDI-FF5A5F?style=for-the-badge&labelColor=242424">

<br><br>

<a href="https://github.com/snowjug/Beekeeper/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/snowjug/Beekeeper/ci.yml?branch=main&style=flat-square&label=CI"></a>
<a href="https://github.com/snowjug/Beekeeper/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/snowjug/Beekeeper?style=flat-square&color=FFB300&label=release"></a>
<a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2563EB?style=flat-square"></a>
<img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10_%7C_11-0078D4?style=flat-square">
<img alt="Electron 45" src="https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white">
<img alt="React" src="https://img.shields.io/badge/React-UI-20232A?style=flat-square&logo=react&logoColor=61DAFB">
<img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white">
<img alt="Vitest: about 7,500 unit tests" src="https://img.shields.io/badge/Vitest-~7%2C500_tests-6E9F18?style=flat-square&logo=vitest&logoColor=white">
<img alt="Playwright end-to-end" src="https://img.shields.io/badge/Playwright-end--to--end-2EAD33?style=flat-square">
<img alt="Whisper" src="https://img.shields.io/badge/Whisper-speech_recognition-412991?style=flat-square">
<img alt="Supertonic 3" src="https://img.shields.io/badge/Supertonic_3-natural_voice-0F766E?style=flat-square">
<img alt="sherpa-onnx" src="https://img.shields.io/badge/sherpa--onnx-on--device_speech-F59E0B?style=flat-square">
<img alt="Tesseract" src="https://img.shields.io/badge/Tesseract-offline_OCR-475569?style=flat-square">
<img alt="Vosk" src="https://img.shields.io/badge/Vosk-wake_word-7C3AED?style=flat-square">
<img alt="Azure, optional" src="https://img.shields.io/badge/Azure_OpenAI_%26_Speech-optional-0078D4?style=flat-square&logo=microsoftazure&logoColor=white">
<img alt="ElevenLabs, optional" src="https://img.shields.io/badge/ElevenLabs-optional_voice-111827?style=flat-square">
<a href="https://github.com/lymvista/DeskDive"><img alt="DeskDive, planned engine for HiveDrive" src="https://img.shields.io/badge/DeskDive-HiveDrive_engine_(planned)-DE4C2C?style=flat-square"></a>
<img alt="Built with GitHub Copilot" src="https://img.shields.io/badge/GitHub_Copilot-dev_assistant-000000?style=flat-square&logo=githubcopilot&logoColor=white">

<br><br>

[Overview](#overview) &nbsp;·&nbsp; [Quick start](#quick-start) &nbsp;·&nbsp; [Highlights](#highlights) &nbsp;·&nbsp; [Voice](#voice) &nbsp;·&nbsp; [Capture Studio](#capture-studio) &nbsp;·&nbsp; [Dictation](#dictation) &nbsp;·&nbsp; [Circle to Search](#circle-to-search) &nbsp;·&nbsp; [Hotkeys](#hotkeys) &nbsp;·&nbsp; [What you can say](#what-you-can-say) &nbsp;·&nbsp; [The Hive](#the-hive) &nbsp;·&nbsp; [Install](#install) &nbsp;·&nbsp; [Privacy](#privacy) &nbsp;·&nbsp; [Architecture](#architecture) &nbsp;·&nbsp; [Development](#development) &nbsp;·&nbsp; [Performance](#performance) &nbsp;·&nbsp; [Help](#troubleshooting) &nbsp;·&nbsp; [Roadmap](#roadmap)

</div>

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="overview"></a>

## ✨ Overview

**Beekeeper** is a voice-first desktop assistant for Windows. Press a hotkey and talk, dictate into any app, circle anything on your screen or capture it in a Samsung-style studio. A human-sounding voice answers from your own PC, recognition copes with Indian English, Hindi and Hinglish, and nothing leaves the computer unless you ask for something that needs the internet.

It is also the foundation of something bigger. **The Hive** is the plan to grow Beekeeper into a _Windows-first, model-agnostic, self-learning AI desktop operator_: one that **sees** your screen, **understands** what you say, **acts** on your desktop, **remembers** what matters and **learns** how you work, with a Guardian that keeps you in charge of every step. [Jump to The Hive](#the-hive).

> _Don't just use your computer. Talk to it._

<div align="center">

|         🗣️ **2 languages**         |             ⌨️ **4 hotkeys**             |            🧩 **31 commands**             |        🔊 **10 voices**         |        🛰️ **0 telemetry**         |
| :--------------------------------: | :--------------------------------------: | :---------------------------------------: | :-----------------------------: | :-------------------------------: |
| English and Hindi,<br>Hinglish too | assistant · Circle<br>Studio · dictation | apps, web, info,<br>productivity, Windows | on-device,<br>English and Hindi | no account,<br>offline by default |

</div>

### Beekeeper vs. a typical cloud assistant

|                    | A typical cloud assistant             | **Beekeeper**                                                                                                      |
| ------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Your voice**     | Streamed to a server to be understood | Recognised and spoken on your PC; the models load when you talk and are released when idle                         |
| **Hindi**          | Added later, often English first      | Hindi, Hinglish and mixed sentences work in every command, and replies come back in Hindi                          |
| **Your screen**    | Uploaded to be read                   | Circle to Search and Capture Studio read it with offline OCR; screenshots stay in memory until you save them       |
| **Privacy**        | An account and telemetry              | No account, no telemetry; every network call is listed in [PRIVACY.md](PRIVACY.md)                                 |
| **Models**         | One vendor                            | On-device Whisper, Supertonic, Vosk and Tesseract; optional Azure and ElevenLabs with your own keys                |
| **Acting for you** | Stays inside a chat window            | 31 commands act on Windows directly today; [The Hive](#the-hive) adds live computer control, with a Guardian first |

> [!NOTE]
> **Status: Beekeeper 1.1.1 is released and everything above [The Hive](#the-hive) ships in the download.** The Hive is a published plan, not a product yet: 179 requirements with stable IDs in [docs/ROADMAP.md](docs/ROADMAP.md), built in dependency order with the safety layer first. A row only gets a checkmark after it works in the packaged app on Windows and a test or a recorded run proves it.

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="quick-start"></a>

## 🚀 Quick start

| Step  | What to do                                                                                                                                                                                |
| :---: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | Download **`Beekeeper-Setup-1.1.1.exe`** from the [latest release](https://github.com/snowjug/Beekeeper/releases/latest) and run it (unsigned: SmartScreen → _More info_ → _Run anyway_). |
| **2** | Follow the five-step first-run tour: language, voice models (optional), microphone, hotkeys.                                                                                              |
| **3** | Press `Ctrl` `Shift` `Space` and say _"What's the weather in Mumbai tomorrow?"_ or type _"open notepad"_.                                                                                 |
| **4** | Press `Alt` `Shift` `C` to circle something, `Alt` `Shift` `S` to capture, `Alt` `Shift` `D` to dictate into the app you are in.                                                          |

<p align="center">
  <img src="docs/screenshots/assistant-bar.png" alt="The Beekeeper assistant bar" width="720">
</p>

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="highlights"></a>

## 🎯 Highlights

- **A voice that sounds human.** Replies are spoken by an on-device neural voice ([Supertonic 3](https://huggingface.co/Supertone/supertonic-3),
  ten voices, English and Hindi) instead of the robotic Windows voice. No cloud, no account; an optional
  [ElevenLabs](https://elevenlabs.io) voice is available if you bring your own key.
- **It understands your accent and Hindi.** Speech recognition runs on-device with [Whisper](https://github.com/openai/whisper)
  (small or base), detects English or Hindi on its own and copes with Hinglish ("volume badha do",
  "कल सुबह सात बजे का अलार्म लगाओ"). Hindi commands are answered in Hindi.
- **One hotkey, one bar.** `Ctrl+Shift+Space` springs a glass assistant bar up on the display you are working on, in
  about 40 ms. Type, or just talk; push-to-talk and an optional **"Hey Beekeeper"** wake word are built in.
- **Dictation anywhere.** `Alt+Shift+D`, speak in English, Hindi or both, and Beekeeper types the text into whatever app has
  the cursor - with spoken punctuation ("comma", "new line", "पूर्ण विराम").
- **Capture Studio.** `Alt+Shift+S` takes a screenshot and opens a glowing, Samsung-style preview: crop, draw, blur,
  **pin to screen**, copy, share, save, set as wallpaper, extract the text or hide sensitive information automatically.
- **Circle to Search for your whole desktop.** `Alt+Shift+C` freezes the screen, you draw a glowing lasso around anything,
  and Beekeeper reads it (offline OCR) and offers copy, search, translate, **read aloud** and more.
- **Daily briefing.** "Good morning" gives you the date, the weather, today's reminders and timers and how many notes you saved,
  spoken aloud.
- **31 commands** for apps, the web, information, productivity and Windows itself - with typo-tolerant, synonym-aware
  phrasing and follow-ups ("what about tomorrow?").
- **Premium, calm UI.** Spring physics, Mica, 60 fps transform-only animation, full keyboard navigation, screen-reader
  announcements and a reduced-motion mode.
- **Private by default.** No account, no telemetry, nothing leaves your PC unless you ask for something that needs the
  internet (weather, a definition, a one-time model download) or switch on the optional cloud features. See
  [PRIVACY.md](PRIVACY.md).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/weather-card.png" alt="Weather card with a seven day forecast"><br><sub><b>Weather</b> - live card with a 7-day forecast and animated icons.</sub></td>
    <td width="50%"><img src="docs/screenshots/command-gallery.png" alt="The command gallery"><br><sub><b>"What can you do?"</b> - every command with an example you can click.</sub></td>
  </tr>
</table>

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="voice"></a>

## 🎙️ Voice: natural, Hindi, and your accent

Beekeeper runs two small neural models **on your PC** (no cloud): a text-to-speech voice and Whisper for recognition. They are
downloaded once from the first-run tour (or Settings > Voice) and verified against pinned SHA-256 checksums:

| Model                                | Size    | What it gives you                                                                       |
| ------------------------------------ | ------- | --------------------------------------------------------------------------------------- |
| Natural voice (Supertonic 3)         | ~129 MB | Ten human-sounding voices, English **and Hindi**, speed control, sentence-by-sentence   |
| Accurate recognition (Whisper small) | ~375 MB | Indian-accented English, Hindi and Hinglish, automatic language detection (recommended) |
| Fast recognition (Whisper base)      | ~160 MB | Quicker, fine for clear English; Hindi is rougher                                       |
| Light offline model (Vosk)           | ~40 MB  | The small 1.0 recogniser (English), still available; it is also used for the wake word  |

The models are loaded when you start talking and **released after three idle minutes**, so an idle Beekeeper stays small (the
wake word, when you turn it on, keeps its own small model loaded while it listens, and for fifteen minutes after you turn it off
or pause it).
Prefer the cloud? In Settings > Voice you can choose Azure or **ElevenLabs** (your own API key and voice ID).

Say things the way you speak: _"What's the weather in Mumbai tomorrow?"_ · _"मुंबई में कल मौसम कैसा रहेगा?"_ ·
_"5 मिनट का टाइमर लगाओ"_ · _"chrome kholo"_ · _"आवाज़ बढ़ाओ"_. Hindi replies are spoken in Hindi.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/settings-voice.png" alt="Voice settings: microphone, language and speech recognition"><br><sub><b>Language and recognition</b> - Auto (English + Hindi), English (India) or Hindi; Whisper accurate or fast, each with its download state.</sub></td>
    <td width="50%"><img src="docs/screenshots/settings-voice-natural.png" alt="Voice settings: ten natural voices with preview buttons and a speed slider"><br><sub><b>Ten natural voices</b> - press play to hear each one, then set the speaking speed.</sub></td>
  </tr>
</table>

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="capture-studio"></a>

## 📸 Capture Studio

<p align="center">
  <img src="docs/screenshots/capture-studio.png" alt="Capture Studio: the screenshot in a softly flowing gradient glow, with Photo assist and Set as wallpaper pills above it and an edit, pin, copy, share and save toolbar below" width="900">
</p>

`Alt+Shift+S` (or "take a screenshot") captures the display under the mouse and opens a glowing preview: the picture floats
in a soft gradient glow whose colours drift around it like liquid light (a ribbon of light circles the border as it opens;
there are no hard edges or corner marks, and the glow can be turned off or left still with reduced motion), with **Photo
assist** (extract the text, or **hide sensitive information** such as
e-mail addresses, phone numbers and card numbers with one click), **Set as wallpaper**, and a toolbar with **Edit** (crop,
pen, highlighter, arrow, shapes, text, blur), **Pin to screen** (an always-on-top copy you can drag, zoom with the wheel and
make see-through with `Ctrl` + wheel), **Copy**, **Share** (copy as file, open with, e-mail, show in folder) and **Save**
(`Pictures\Beekeeper`, or the folder you choose; automatic saving can be turned off).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/capture-redact.png" alt="Photo assist found four sensitive areas in an order page and asks which to blur"><br><sub><b>Hide sensitive info</b> - e-mail addresses, phone numbers, card numbers, ID numbers, one-time codes and keys are found on your PC; you review the boxes and press <i>Blur</i>.</sub></td>
    <td width="50%"><img src="docs/screenshots/capture-redacted.png" alt="The same page with the e-mail address, phone number, card number and code pixelated"><br><sub><b>One click later</b> - the blurred picture is what you copy, pin, share or save. The original capture is never overwritten.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/capture-text.png" alt="Photo assist shows the text of an article screenshot with Copy, Search web and Read aloud"><br><sub><b>Extract text</b> - the words in the picture (offline OCR), ready to copy, search or read aloud.</sub></td>
    <td width="50%"><img src="docs/screenshots/pinned-screenshot.png" alt="A pinned screenshot floating over the desktop with its hover toolbar"><br><sub><b>Pin to screen</b> - keep a picture in view while you work; hover for copy, save, opacity, click-through and close.</sub></td>
  </tr>
</table>

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="dictation"></a>

## ⌨️ Dictation anywhere

Put the cursor in any app (Notepad, Word, Chrome, Teams ...), press `Alt+Shift+D`, and talk. A small pill shows that it is
listening; when you pause, the text is typed for you - English, Hindi or a mix. Say "comma", "full stop", "question mark",
"new line" (or the Hindi equivalents) to punctuate. If you switch windows meanwhile, or the target app runs as administrator,
the text is copied to the clipboard instead of being typed into the wrong place.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/dictation-listening.png" alt="The dictation pill listening above a notes window"><br><sub>The pill never takes the keyboard focus from the app you are typing into.</sub></td>
    <td width="50%"><img src="docs/screenshots/dictation-typed.png" alt="The sentence typed into the notes window, English and Hindi mixed, with a comma and a Hindi full stop"><br><sub>"call Priya about the honey order comma फिर शाम को दूध लाना full stop" becomes punctuated text.</sub></td>
  </tr>
</table>

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="circle-to-search"></a>

## ⭕ Circle to Search

<p align="center">
  <img src="docs/screenshots/circle-to-search.png" alt="Circle to Search: a lasso around a headline, its text read by OCR and smart actions" width="900">
</p>

Draw a lasso (it glows and morphs into a selection box), **tap** a word, **double-tap** a line, hold **Shift** to drag a
rectangle, or use the keyboard (`Enter` starts a selection, arrow keys move it, `Shift` + arrows resize it). The text is recognised on your PC; links, e-mail addresses, phone
numbers, dates and maths get their own actions, and the picture can be searched, copied or saved. **Speak** reads the
selection aloud with the natural voice. With Azure OpenAI
configured you can also **ask about the selected image**. `Esc` cleans everything up.

### Settings and first run

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/settings.png" alt="The settings window"><br><sub>Settings apply instantly - there is no Save button.</sub></td>
    <td width="50%"><img src="docs/screenshots/onboarding.png" alt="The first-run welcome screen"><br><sub>A five-step first-run tour: welcome, language and voice, microphone, hotkeys, done.</sub></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/screenshots/onboarding-language.png" alt="The first-run language and voice step: English, Hindi or both, and the Best or Light download" width="60%"><br><sub>Pick English, Hindi or both, then download the natural voice and accurate recognition (Best) or the small English model (Light).</sub></td>
  </tr>
</table>

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="hotkeys"></a>

## 🔑 Hotkeys

| Hotkey                        | What it does                                                                                              |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| `Ctrl` `Shift` `Space`        | Open the assistant bar and start listening (press again to close). With push-to-talk on, hold it to talk. |
| `Alt` `Shift` `C`             | Circle to Search on the display under the mouse.                                                          |
| `Alt` `Shift` `S`             | Capture Studio: screenshot of the display under the mouse with the glowing preview.                       |
| `Alt` `Shift` `D`             | Dictation anywhere: speak and the text is typed into the focused app (press again to finish).             |
| `Enter` · `Up` / `Down`       | Send the text · recall earlier requests.                                                                  |
| `Esc`                         | Stop speaking / listening, close the bar, leave Circle to Search, Capture Studio or dictation.            |
| Wake word **"Hey Beekeeper"** | Off by default. Turn it on in Settings > Voice (needs the light offline model).                           |

All four global hotkeys can be changed in **Settings > Hotkeys**. If another program already owns a combination, Beekeeper says
so and suggests a free alternative.

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="what-you-can-say"></a>

## 💬 What you can say

Type or speak. Anything that is not a command goes to your AI (if you configured Azure OpenAI) or opens a web search.

| #   | Command                     | Try saying                                                                    |
| --- | --------------------------- | ----------------------------------------------------------------------------- |
| 1   | Open an app                 | "Open Notepad" · "Launch VS Code" · "Start Spotify" · "Open task manager"     |
| 2   | Close an app                | "Close Notepad" · "Quit Chrome" (graceful; asks before forcing)               |
| 3   | Search the web              | "Search for cats" · "Google best pizza" · "Bing weather in Paris"             |
| 4   | Play on YouTube             | "Play despacito on YouTube" · "YouTube lofi beats"                            |
| 5   | Open a website              | "Open github.com" · "Go to example.org"                                       |
| 6   | Time & date                 | "What time is it?" · "What's the date?" · "What time is it in Tokyo?"         |
| 7   | Weather                     | "Weather in Paris" · "Will it rain tomorrow?" (7-day animated card)           |
| 8   | Battery                     | "Battery status" · "Is my laptop charging?"                                   |
| 9   | System info                 | "System info" · "How much RAM do I have?" · "How long has my PC been on?"     |
| 10  | Calculator                  | "Calculate 15% of 2400" · "Square root of 144" · "2^8" (safe parser)          |
| 11  | Unit converter              | "Convert 5 km to miles" · "100°F to celsius" · "10 pounds in kg"              |
| 12  | Dictionary                  | "Define serendipity" · "What does ephemeral mean?"                            |
| 13  | Timers                      | "Set a timer for 5 minutes" · "Cancel my timer" (several at once)             |
| 14  | Reminders                   | "Remind me in 10 minutes to call mom" · "Remind me at 3:30 pm to ..."         |
| 15  | Alarms                      | "Set an alarm for 7 am" · "Wake me up at 6:30"                                |
| 16  | Notes                       | "Take a note buy milk" · "Show my notes" · "Delete last note"                 |
| 17  | Copy that                   | "Copy that" (copies the last answer)                                          |
| 18  | Volume                      | "Volume up" · "Mute" · "Set volume to 40%"                                    |
| 19  | Brightness                  | "Brightness down" · "Set brightness to 70%"                                   |
| 20  | Screenshot                  | "Take a screenshot" (opens Capture Studio; saved to `Pictures\Beekeeper`)     |
| 21  | Lock                        | "Lock my PC"                                                                  |
| 22  | Windows settings            | "Open Wi-Fi settings" · "Bluetooth settings" · "Sound settings"               |
| 23  | Empty the Recycle Bin       | "Empty the recycle bin" (asks first)                                          |
| 24  | Shut down / restart / sleep | "Restart" · "Shut down" · "Sleep" (always asks, with a 10 s cancel countdown) |
| 25  | Dark mode                   | "Toggle dark mode" · "Switch to dark mode"                                    |
| 26  | Circle to Search            | "Circle to Search" · "Search my screen"                                       |
| 27  | Settings & help             | "Open settings" · "Open my dashboard" · "What can you do?"                    |
| 28  | Stop                        | "Stop" · "Never mind" · "Cancel"                                              |
| 29  | Dictation                   | "Start dictation" · "Type what I say" (then talk; same as `Alt+Shift+D`)      |
| 30  | Daily briefing              | "Good morning" · "Brief me" · "What does my day look like?"                   |
| 31  | Repeat                      | "Repeat that" · "Say that again" · "What did you say?"                        |
| 32  | Anything else               | Streaming answer from **Azure OpenAI** if configured, otherwise a web search  |

Reminders and timers survive a restart and fire if they are still due.

### In Hindi and Hinglish

The same commands work in Hindi (Devanagari), Hinglish (Hindi in Roman letters) and mixed sentences; replies come back in Hindi
and are spoken with the Hindi voice. These phrases were checked against the real command engine:

| You say                                            | Beekeeper does                 | It answers (in Hindi)                     |
| -------------------------------------------------- | ------------------------------ | ----------------------------------------- |
| "मौसम कैसा है" · "mausam kaisa hai"                | Weather                        | the temperature and sky, in Hindi         |
| "5 मिनट का टाइमर लगाओ" · "5 minute ka timer lagao" | Starts a 5-minute timer        | "ठीक है, 5 मिनट का टाइमर शुरू कर दिया।"   |
| "कल सुबह सात बजे का अलार्म लगाओ"                   | Alarm for 7 am tomorrow        | "अलार्म कल सुबह 7 बजे के लिए सेट हो गया।" |
| "यूट्यूब खोलो" · "chrome kholo" · "ओपन क्रोम"      | Opens YouTube / Chrome         | "Google Chrome खोल रहा हूँ।"              |
| "आवाज़ बढ़ाओ" · "volume badha do"                  | Volume up                      | the new volume level                      |
| "5 गुणा 6 कितना होता है"                           | Calculator                     | "5 गुणा 6 बराबर 30 है।"                   |
| "10 किलोमीटर कितने मील हैं"                        | Unit converter                 | "10 किलोमीटर 6.2137 मील के बराबर है।"     |
| "सुप्रभात" · "आज का दिन कैसा है"                   | Daily briefing                 | greeting, date, weather, reminders        |
| "फिर से बोलो" · "डिक्टेशन शुरू करो"                | Repeat that · starts dictation |                                           |

Speech recognition of Hindi is good, not perfect (Whisper small); Beekeeper matches loosely so small spelling slips still
work. Not understood in Hindi yet: currency conversion, and alarms or reminders on a weekday ("सोमवार") or "परसों" (they go
to the AI or a web search). City and app names stay in Latin letters.

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="the-hive"></a>

## 🐝 The Hive

<p align="center">
  <img src="docs/assets/brand-card.png" alt="Beekeeper. Don't just use your computer. Talk to it. See. Understand. Act. Remember. Learn. A Windows-first, model-agnostic, self-learning AI desktop operator." width="760">
</p>

Today Beekeeper can hear you, speak, read your screen and run 31 commands. **The Hive** is how it learns to _do_ things: control the whole desktop by voice or text and let you watch, steer and stop it; understand any screen; hold a real conversation while a task runs; remember what worked; learn your workflows from a demonstration; fix your PC with evidence; and coordinate a team of specialised agents, all behind a **Guardian** that you, not a model, control.

> [!IMPORTANT]
> **The Hive is a plan, not a release.** Only the rows marked ✅ below exist in the 1.1.1 download. Every requirement has a stable ID (`DR-01`, `GU-04` ...) in [docs/ROADMAP.md](docs/ROADMAP.md), with its status and what already exists in the code. Statuses are checked against the code and moved only by [the rules](docs/ROADMAP.md#rules-for-changing-a-status).

### The eleven pillars

<table>
  <tr>
    <td width="33%" valign="top"><b>🖱️ HiveDrive</b><br><sub>Skydive-like computer control</sub><br><br>Run the whole desktop by voice or text: click, type, scroll, drag, multi-step tasks, a visible AI cursor, takeover with the mouse, Esc twice to stop.<br><br><a href="docs/ROADMAP.md#1-hivedrive-skydive-like-computer-control">Requirements →</a></td>
    <td width="33%" valign="top"><b>👁️ HiveVision</b><br><sub>Screen intelligence</sub><br><br>Circle, ask, translate, explain errors and code, read graphs and documents, draw live arrows and guide you step by step.<br><br><a href="docs/ROADMAP.md#2-hivevision-screen-intelligence">Requirements →</a></td>
    <td width="33%" valign="top"><b>🎙️ HiveLive</b><br><sub>Voice intelligence</sub><br><br>"Hey Beekeeper", a real-time conversation you can interrupt, talking while a task runs, dictation anywhere, many languages.<br><br><a href="docs/ROADMAP.md#3-hivelive-voice-intelligence">Requirements →</a></td>
  </tr>
  <tr>
    <td width="33%" valign="top"><b>🧠 HiveMemory</b><br><sub>Personal intelligence</sub><br><br>Remembers preferences, projects, fixes that worked and what failed. Searchable, editable, forgettable, and off in a private session.<br><br><a href="docs/ROADMAP.md#4-hivememory-personal-intelligence">Requirements →</a></td>
    <td width="33%" valign="top"><b>🎓 HiveLearn</b><br><sub>Self-learning automation</sub><br><br>Learns workflows from your demonstrations, keeps the purpose instead of replaying clicks, adapts when an app changes, schedules and undoes.<br><br><a href="docs/ROADMAP.md#5-hivelearn-self-learning-automation">Requirements →</a></td>
    <td width="33%" valign="top"><b>🩺 HiveDoctor</b><br><sub>PC troubleshooting</sub><br><br>Health, CPU, memory, GPU, disk, network and event logs. Finds the cause, proposes a fix you approve, then checks that it worked.<br><br><a href="docs/ROADMAP.md#6-hivedoctor-intelligent-pc-troubleshooting">Requirements →</a></td>
  </tr>
  <tr>
    <td width="33%" valign="top"><b>🧰 HiveTools</b><br><sub>Everyday productivity</sub><br><br>A command palette, file search in plain language, clipboard history, a file organiser, window layouts, focus mode and reminders.<br><br><a href="docs/ROADMAP.md#7-hivetools-everyday-productivity">Requirements →</a></td>
    <td width="33%" valign="top"><b>🐝 The Hive</b><br><sub>Specialised AI agents</sub><br><br>Queen, Worker, Scout, Vision, Memory, Doctor, Developer and Guardian bees that delegate, collaborate and work in parallel.<br><br><a href="docs/ROADMAP.md#8-the-hive-specialized-ai-agents">Requirements →</a></td>
    <td width="33%" valign="top"><b>🛡️ HiveGuardian</b><br><sub>Privacy and security</sub><br><br>Explicit permissions, visible indicators, confirmation before risky actions, an emergency stop no model controls, an audit trail and a local-only mode.<br><br><a href="docs/ROADMAP.md#9-hiveguardian-privacy-and-security">Requirements →</a></td>
  </tr>
  <tr>
    <td width="33%" valign="top"><b>🔀 AI model flexibility</b><br><sub>Your models, your keys</sub><br><br>Many providers, local and cloud, automatic fallback, fast and deliberate modes, spending limits and custom personalities.<br><br><a href="docs/ROADMAP.md#10-ai-model-flexibility">Requirements →</a></td>
    <td width="33%" valign="top"><b>🪟 Desktop experience</b><br><sub>Native, calm, accessible</sub><br><br>A floating orb or command pill, the AI cursor, a live execution timeline, dashboards, themes, tray, notifications, updates and an installer.<br><br><a href="docs/ROADMAP.md#11-desktop-experience-and-uiux">Requirements →</a></td>
    <td width="33%" valign="top"><b>📋 The whole plan</b><br><sub>179 requirements</sub><br><br>Every requirement with its status and the code it builds on, the build order, the design decisions, the risks and the sources.<br><br><a href="docs/ROADMAP.md">Open the roadmap →</a></td>
  </tr>
</table>

### Where we are

| Mark | Status         | Meaning                                                                           |
| :--: | -------------- | --------------------------------------------------------------------------------- |
|  ✅  | **Shipped**    | Works in the released app today.                                                  |
|  🧪  | **Built**      | Implemented and unit-tested, but not yet verified in the packaged app on Windows. |
|  🟡  | **Foundation** | A working building block exists in the code base; the feature grows from it.      |
|  🔜  | **Planned**    | Not started. Design only.                                                         |

<!-- snapshot:start -->

**179 requirements** in 11 pillars: **41** shipped, **123** built, **8** with a foundation, **7** planned.
**179 requirements** in 11 pillars: **41** shipped, **128** built, **3** with a foundation, **7** planned.

| Pillar                       | ✅ Shipped | 🧪 Built | 🟡 Foundation | 🔜 Planned |   Total |
| :--------------------------- | ---------: | -------: | ------------: | ---------: | ------: |
| HiveDrive                    |          0 |       15 |             0 |          0 |      15 |
| HiveVision                   |          4 |        9 |             0 |          0 |      13 |
| HiveLive                     |          9 |        5 |             0 |          0 |      14 |
| HiveMemory                   |          0 |       14 |             0 |          0 |      14 |
| HiveLearn                    |          0 |        8 |             1 |          7 |      16 |
| HiveDoctor                   |          0 |       16 |             1 |          0 |      17 |
| HiveTools                    |          4 |       12 |             3 |          0 |      19 |
| The Hive                     |          0 |       15 |             2 |          0 |      17 |
| HiveGuardian                 |          6 |       12 |             0 |          0 |      18 |
| AI model flexibility         |          3 |        8 |             0 |          0 |      11 |
| Desktop experience and UI/UX |         15 |       10 |             0 |          0 |      25 |
| **All pillars**              |     **41** |  **123** |         **8** |      **7** | **179** |
| HiveLearn                    |          0 |        9 |             1 |          6 |      16 |
| HiveDoctor                   |          0 |       17 |             0 |          0 |      17 |
| HiveTools                    |          4 |       13 |             1 |          1 |      19 |
| The Hive                     |          0 |       16 |             1 |          0 |      17 |
| HiveGuardian                 |          6 |       12 |             0 |          0 |      18 |
| AI model flexibility         |          3 |        8 |             0 |          0 |      11 |
| Desktop experience and UI/UX |         15 |       10 |             0 |          0 |      25 |
| **All pillars**              |     **41** |  **128** |         **3** |      **7** | **179** |

<!-- snapshot:end -->

<sub>The snapshot is counted from [docs/ROADMAP.md](docs/ROADMAP.md) and kept in sync with it.</sub>

### HiveDrive: Skydive-like control, on Windows, built on DeskDive

OpenAI's [Skydive](https://openai.com/index/meet-skydive/) showed what live computer control should feel like: you speak or type, watch it click and type, change direction as you go, take over by moving the mouse, and stop it by pressing Escape twice. It launched on macOS, and OpenAI says it is working on bringing it to Windows "soon". **HiveDrive** is Beekeeper's take for Windows, built on the open-source [DeskDive](https://github.com/lymvista/DeskDive) engine: a small native Rust binary with an MCP server, physical takeover, a double-Esc stop and a confirmation gate for destructive clicks. Beekeeper will run it as a sidecar process, pinned by version and SHA-256 exactly like its speech models, and keep its own typing and capture layer as the fallback.

Two rules shape everything:

- **Direct before visual.** "Set the volume to 40" stays a Windows call: instant and free. Pixels, vision models and clicks are the fallback for what no direct path can do.
- **The human always wins.** A physical mouse move, a key press or Esc twice stops the agent without asking any model, and the stop time is measured and published.

> [!WARNING]
> **Expect it to be slower than Skydive.** OpenAI rebuilt its inference stack to stream live video and audio into one model. HiveDrive starts from what public APIs offer (screenshot loops, realtime audio with images, local models) and will report measured seconds per step, never promised milliseconds. See the [risks](docs/ROADMAP.md#risks-and-open-questions).

### How a task will flow

_Design sketch: none of this exists yet._

```mermaid
flowchart TB
  U(["You<br/>voice or text"]) --> Q["Queen Bee<br/>understands the goal,<br/>plans the steps"]
  MB[("Memory Bee<br/>preferences,<br/>past fixes")] -. context .-> Q
  SB["Scout Bee<br/>researches"] -. facts .-> Q
  Q --> G{{"Guardian Bee<br/>allow, ask or deny"}}
  G -- ask --> H(["You confirm<br/>or refuse"])
  H --> G
  G -- allowed --> R{"A direct action<br/>exists?"}
  R -- "yes: instant" --> D["Command engine<br/>31 commands today"]
  R -- no --> V["HiveDrive<br/>DeskDive engine:<br/>see, click, type"]
  D --> C{"Verified?"}
  V --> C
  C -- "no: recover<br/>or re-plan" --> Q
  C -- yes --> L[("Memory and HiveLearn<br/>keep what worked")]
  X(["Mouse move, Esc twice,<br/>stop button"]) == "emergency stop<br/>no AI involved" ==> G

  classDef bee fill:#242424,stroke:#E4AE43,color:#F4F4F5,stroke-width:2px
  classDef guard fill:#3B2F0B,stroke:#FFB300,color:#FFE9A8,stroke-width:2px
  classDef human fill:#1E1B4B,stroke:#A78BFA,color:#EDE9FE,stroke-width:2px
  classDef stop fill:#4C1D1D,stroke:#FF5A5F,color:#FFE4E6,stroke-width:2px
  class Q,SB,MB,D,V,C,L,R bee
  class G guard
  class U,H human
  class X stop
```

_One step of "Open the report and e-mail it to Priya", with the Guardian in the loop:_

```mermaid
sequenceDiagram
  autonumber
  actor You
  participant Q as Queen Bee
  participant G as Guardian
  participant W as Worker Bee
  participant E as DeskDive engine
  participant A as Audit log
  You->>Q: "Open the report and e-mail it to Priya"
  Q->>G: step 1: open the report (direct action)
  G->>A: record the request
  G-->>Q: allowed
  Q->>W: open the report
  W-->>Q: done, the window title matches
  Q->>G: step 2: send the e-mail (sensitive)
  G->>You: preview and ask
  You-->>G: confirm
  G->>E: click Send in the mail app
  E-->>Q: the screen shows "Message sent"
  Q-->>You: "Sent to Priya"
  Note over You,E: Moving the mouse or pressing Esc twice stops everything, without asking any model
```

### The agents

| Agent                | Job                                                       | What it builds on today                                                     |
| -------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------- |
| 👑 **Queen Bee**     | Understands instructions and coordinates the other agents | The command engine: intent scoring, follow-ups, AI fallback                 |
| ⚙️ **Worker Bee**    | Performs desktop operations and executes tasks            | The injected Windows layer: apps, volume, power, `SendInput` typing         |
| 🔭 **Scout Bee**     | Researches information and finds relevant resources       | Weather, dictionary, web search and AI answers                              |
| 👁️ **Vision Bee**    | Understands the screen and visual content                 | Offline OCR, smart actions and "ask about the selected image"               |
| 🧠 **Memory Bee**    | Remembers context, preferences and past experiences       | Request history, notes and reminders (the memory store is new)              |
| 🩺 **Doctor Bee**    | Diagnoses and troubleshoots computer problems             | System info and battery commands (diagnostics are new)                      |
| 💻 **Developer Bee** | Assists with coding, debugging and development            | Little yet: "ask about the selected image" can explain code on screen       |
| 🛡️ **Guardian Bee**  | Enforces permissions, privacy and execution safety        | Role-checked IPC, confirmations, path guards, encrypted keys, plain logging |

Beyond the eight: intelligent delegation, collaboration through a shared task context, parallel execution of independent tasks, per-agent permissions, custom user-created agents, live activity monitoring, execution history and a plug-in ecosystem ([`AG-09` to `AG-17`](docs/ROADMAP.md#8-the-hive-specialized-ai-agents)).

### Guardian first

The Hive gets the power to act, so the safety layer is built **before** the agents, and it is code, not a prompt.

- **Policy in the main process, in front of every action:** allow, ask or deny per action and per app, with the same discipline as the IPC contract: closed, typed, validated and unit-tested. A model can ask; only Guardian can allow.
- **Confirm before anything sensitive or destructive**, with a preview and, where possible, a rollback. Autonomy is a setting: suggest only, ask every time, ask for risky steps, or autonomous inside an allow-list. The default is _ask every time_.
- **Screen and web text is data, never instructions.** A page or a document cannot change the plan, which is the main new risk of agents that read what is on your screen.
- **Local first, cloud by choice.** On-device models are the default; each cloud capability is opt-in with your own key, a visible indicator and a spending limit.
- **An audit trail and a kill switch.** Every agent action is logged (the words of it as they are when they are plain, and as a label of them when they are not; a password or passphrase of plain words with no word that names it is plain too, and is kept, so read a log before you share it); the emergency stop never depends on a model; sensitive apps can be excluded from capture; private sessions keep nothing.

### Build order

| Phase | Name                          | What you get                                                                                    |
| :---: | ----------------------------- | ----------------------------------------------------------------------------------------------- |
|   0   | **Guardian and model router** | A policy engine, an audit log, an emergency stop, and a provider layer with fallback and limits |
|   1   | **Queen: a planner**          | Multi-step tasks over today's 31 commands, with pause, resume, cancel and change of mind        |
|   2   | **HiveDrive MVP**             | The DeskDive sidecar, the AI cursor, takeover, verification and a guide-only mode               |
|   3   | **HiveVision 2**              | Live annotations, summaries of the active window, step-by-step visual guidance                  |
|   4   | **HiveLive 2**                | Real-time speech, barge-in, talking while a task runs, a custom wake phrase                     |
|   5   | **HiveMemory**                | A local, encrypted memory with a dashboard, consolidation, edit and forget                      |
|   6   | **HiveLearn**                 | Workflows from demonstrations, schedules, triggers, a builder and undo                          |
|   7   | **HiveDoctor and HiveTools**  | Diagnostics and reports, file tools, clipboard history, window layouts, focus mode              |
|   8   | **The Hive**                  | Specialised agents, parallel execution, custom agents and a plug-in SDK                         |

Each phase has a "done when" you can check, in the [roadmap](docs/ROADMAP.md#build-order).

<div align="center">

<a href="docs/ROADMAP.md"><img alt="Read the full Hive roadmap" src="https://img.shields.io/badge/READ-THE_FULL_HIVE_ROADMAP-7C4DFF?style=for-the-badge&labelColor=242424"></a>

</div>

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="install"></a>

## 📦 Install

1. Open the [latest release](https://github.com/snowjug/Beekeeper/releases/latest).
2. Download **`Beekeeper-Setup-1.1.1.exe`** (installer: Start menu and desktop shortcuts, updates itself) or
   **`Beekeeper-Portable-1.1.1.exe`** (runs from any folder, never updates itself; it unpacks itself on every start, so
   allow 10-25 seconds - the installed app reaches the tray in about half a second).
3. Run it. The builds are **not code signed**, so Windows SmartScreen may say "Windows protected your PC":
   click **More info → Run anyway**. You can compare the file with the release page first.
4. Beekeeper lives in the tray (the bee in the honeycomb). The first-run tour helps you pick your language, allow the
   microphone and download the voice models: **Best** is the natural voice plus accurate recognition (about 500 MB), **Light**
   is the 40 MB offline model. Typing, Capture Studio and Circle to Search work without any of them, and the downloads can
   continue in the background.

Requires 64-bit Windows 10 (1809) or Windows 11. Mica backgrounds need Windows 11 22H2 or newer; older builds get a
frosted-glass fallback. The speech models run on the CPU (no GPU needed); 8 GB of RAM is recommended while they are loaded
(about 1.2 GB for the models themselves).

### Optional: Azure and ElevenLabs

Everything works offline. If you want cloud voices or open-ended AI answers, add your own accounts:

1. **Azure AI Speech** - create a _Speech_ resource in the Azure portal, then copy **Key 1** and the **Region** (for example
   `eastus`) from _Keys and Endpoint_.
2. **Azure OpenAI** - create an Azure OpenAI resource, deploy a chat model (a vision-capable one such as `gpt-4o` also enables
   "Ask about this image"), and note the **endpoint** (`https://<name>.openai.azure.com`), the **deployment name** and a key.
3. **ElevenLabs** (voice only) - create an API key, pick a voice in your Voice Library and copy its **voice ID**. In
   **Settings > Voice** choose _ElevenLabs_ as the assistant voice, paste the key and the voice ID and press **Test voice**.
   The text of replies is sent to ElevenLabs to be spoken; the multilingual models speak Hindi too.
4. In Beekeeper open **Settings > AI**. Under _Azure Speech_ switch it on, enter the region and key and press
   **Test connection**. Do the same under _Azure OpenAI_ (endpoint, deployment name, key).
5. In **Settings > Voice** choose _Azure_ as the recognition engine and/or the voice engine.

Keys are stored **encrypted with Windows DPAPI** (Electron `safeStorage`), never shown again (only a masked hint), never
logged and never sent to a window. Any failure falls back to the on-device engines. Developers can also pre-fill the values
from `%APPDATA%\Beekeeper\.env` (see [`.env.example`](.env.example)); keys typed into Settings take precedence.

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="privacy"></a>

## 🔒 Privacy

Offline by default, **no telemetry**, no account. Voice is recognised and spoken on your PC and never written to disk;
Circle to Search screenshots live in memory until you save them, and Capture Studio saves its screenshots to
`Pictures\Beekeeper` unless you turn that off. The only network calls are the ones you trigger - weather (Open-Meteo),
definitions (dictionaryapi.dev), the one-time model downloads (GitHub releases for the voice, Hugging Face for Whisper,
checked against pinned SHA-256 sums), update checks (GitHub) and, if you enable them, your own Azure or ElevenLabs accounts.
The full table is in [PRIVACY.md](PRIVACY.md); security design and reporting in [SECURITY.md](SECURITY.md).

The Hive keeps this promise: nothing in it is on by default, every new network call has to be listed in PRIVACY.md before
it ships, and [Guardian](#the-hive) comes first.

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="architecture"></a>

## 🏗️ Architecture

```mermaid
flowchart LR
  subgraph R["Renderer processes - sandboxed, one strict CSP per window"]
    A["assistant bar<br/>(React, orb, cards)"]
    C["circle overlay<br/>(lasso, selection, results)"]
    ST["capture studio + pins<br/>(preview, editor, pinned shots)"]
    D["dictation pill<br/>(never takes focus)"]
    G["edge glow<br/>(click-through)"]
    S["settings / onboarding"]
    W["wake-word worker<br/>(hidden)"]
  end
  subgraph P["Preload"]
    B["one typed contextBridge<br/>per window role"]
  end
  subgraph M["Main process"]
    I["IPC router<br/>role allow-list + zod validation"]
    WM["window manager, tray,<br/>global hotkeys, single instance"]
    CE["command engine + Hindi normaliser<br/>31 modules + AI/web fallback"]
    SV["services: settings, encrypted keys,<br/>timers, notes, history, weather, packs"]
    SY["system layer<br/>volume, apps, power, screenshots, SendInput<br/>(execFile + bundled PowerShell + koffi)"]
    CP["capture + OCR<br/>GDI grab, Tesseract worker"]
    SP["speech engine<br/>pack downloader, idle release"]
    AI["Azure OpenAI client<br/>speech token broker"]
    WK["wake-word controller"]
  end
  subgraph T["Worker threads (sherpa-onnx)"]
    TT["natural voice<br/>Supertonic 3"]
    TW["recognition<br/>Whisper small/base"]
  end
  SH[("src/shared<br/>IPC contract, schemas,<br/>geometry, hotkeys, speech text")]
  A & C & ST & D & G & S & W --> B --> I
  I --> WM & CE & SV & CP & AI & WK & SP
  CE --> SY
  CE --> SV
  CP --> AI
  SP --> TT & TW
  WK -. start / stop .-> W
  SH -. imported by .-> I
  SH -. imported by .-> B

  classDef ui fill:#242424,stroke:#22D3EE,color:#F4F4F5,stroke-width:1.5px
  classDef core fill:#242424,stroke:#E4AE43,color:#F4F4F5,stroke-width:1.5px
  classDef model fill:#242424,stroke:#A78BFA,color:#F4F4F5,stroke-width:1.5px
  class A,C,ST,D,G,S,W ui
  class B,I,WM,CE,SV,SY,CP,SP,AI,WK,SH core
  class TT,TW model
```

- Windows are **created hidden at start-up** (the Capture Studio, pins and dictation pill are created on demand) and only
  shown when needed, which is why the bar appears in tens of milliseconds.
- Every IPC channel is declared once in `src/shared/ipc`, limited to the windows that need it, and validated in the main
  process; renderers never get Node, the file system or your keys.
- A command is a small module (`defineCommand`) with a scoring matcher and a `run` that returns UI cards; all services are
  injected, so the commands are unit-tested without Electron. Hindi and Hinglish are normalised into those English
  forms first, and replies are localised afterwards.
- The speech models live in **worker threads** that the main process starts when you talk and terminates after idle, which
  returns all of their memory (about 1 GB) to Windows.

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="development"></a>

## 🛠️ Development

```powershell
git clone https://github.com/snowjug/Beekeeper.git
cd Beekeeper
npm ci
npm run dev        # electron-vite with hot reload
```

| Script                       | Purpose                                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `npm run typecheck`          | `tsc` for the main, renderer and end-to-end projects (strict, no `any` leaks)                  |
| `npm run lint`               | ESLint (type-aware, bans `eval` / `new Function` / `exec`) and Prettier                        |
| `npm test`                   | Vitest, with coverage thresholds (≥ 80 % for `src/main/commands` and `src/shared`)             |
| `npm run build` · `test:e2e` | Production build · Playwright drives the real built app                                        |
| `npm run dist`               | Installer + portable exe into `release/` (set `BEEKEEPER_BUILD_OUT` to build outside OneDrive) |
| `npm run icons`              | Regenerates all icons, tray frames and installer art from code                                 |

The unit suite has ~7,500 tests (more than 400 Hindi and Hinglish phrases and 230 English ones route through the real
command engine) and the end-to-end suite covers the tray, single instance, answers, timers, Circle to Search with a
simulated lasso and OCR, Capture Studio and pinned screenshots, dictation with real key input, settings persistence,
first-run onboarding, offline voice and the wake word with a fake microphone. An opt-in spec
(`BEEKEEPER_E2E_SPEECH=1`) downloads the real speech models and round-trips English and Hindi. See
[CONTRIBUTING.md](CONTRIBUTING.md).

**Releasing:** bump `version` in `package.json`, update [CHANGELOG.md](CHANGELOG.md), then tag and push
(`git tag v1.1.1; git push origin v1.1.1`). The [release workflow](.github/workflows/release.yml) lints, tests, builds and
publishes both executables plus `latest.yml` (which the in-app updater reads).

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="performance"></a>

## ⚡ Performance

Measured on the packaged 1.1 build (Windows 11, 1920×1080 at 150 % scaling, Intel Core i7-1185G7, Electron 45):

| Budget                             | Target   | Measured                                                                  |
| ---------------------------------- | -------- | ------------------------------------------------------------------------- |
| Cold start to tray ready           | < 2.5 s  | 0.4-0.6 s (3-5 s the very first time Windows scans a fresh exe)           |
| Hotkey to assistant bar painted    | < 150 ms | ~31 ms (median)                                                           |
| Circle to Search hotkey to overlay | < 400 ms | ~100 ms (median), ~250 ms after a long idle; the screenshot 27-49 ms      |
| Idle memory, all windows hidden    | < 250 MB | 198-212 MB (Task Manager "Memory", 4 processes), models released          |
| Idle CPU, wake word off            | ~0 %     | 0.07-0.13 %                                                               |
| Idle CPU, wake word on (opt-in)    | < 3 %    | 1.6-3.2 % (measured on 1.0.0; about 380 MB, the voice model stays loaded) |

The speech models are the heavy part, which is why they are loaded on demand and released after three idle minutes
(`BEEKEEPER_SPEECH_IDLE_MS` changes that; the wake word's own model is kept while it listens, and for fifteen minutes after it is
turned off or paused):

| Speech model               | When it is loaded                         | Extra memory | Time                                                                                      |
| -------------------------- | ----------------------------------------- | ------------ | ----------------------------------------------------------------------------------------- |
| Natural voice (Supertonic) | when the bar opens with spoken replies on | ~270 MB      | first reply after a pause ~4 s (load + speak), then ~0.8 s for a short Hindi line         |
| Whisper small              | as soon as you start listening            | ~950 MB      | ~9 s to load, so the first request after a pause is slower; then ~2 s for a short request |

After the idle release the process tree is back to ~215 MB. The figures come from a laptop CPU without a GPU; a faster
machine is quicker, and Whisper base (Settings > Voice) is smaller and faster but less accurate, especially for Hindi.

The full measurement log is in [BUILD_LOG.md](BUILD_LOG.md). Agents, overlays and the HiveDrive sidecar will load on demand
too, and a new idle budget is set and measured before they ship.

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="troubleshooting"></a>

## 🩹 Troubleshooting

- **"Microphone blocked" or no sound level** - Windows Settings > Privacy & security > Microphone: allow _Let desktop apps
  access your microphone_. Settings > Voice > _Test microphone_ shows a live level; pick the right device there.
- **A hotkey does nothing** - another program owns that combination. Settings > Hotkeys shows which one failed and offers a
  free alternative.
- **SmartScreen blocks the installer** - the build is unsigned: _More info > Run anyway_.
- **Voice model download fails** - it resumes where it stopped; press _Resume_ or _Retry_ in the tour or Settings > Voice. Typing,
  Capture Studio and Circle to Search never need it. Downloads are checked against pinned SHA-256 sums; if Windows reports
  that it cannot unpack the voice, make sure `C:\Windows\System32\tar.exe` exists (Windows 10 1803 and later ship it).
- **Beekeeper does not understand me** - open Settings > Voice and pick _Accurate recognition (Whisper small)_ and the language
  you speak (or _Auto_). The first request after a pause takes a couple of seconds while the models load. Brand names can still
  be misheard ("open crow" for Chrome): speak slowly or type them.
- **The voice sounds like the old Windows voice** - the natural voice is not downloaded yet (or failed to start), so Beekeeper
  fell back to Windows. Settings > Voice shows its status and a _Download_ button.
- **Dictation types nothing** - Windows blocks typing into apps that run as administrator; the text is copied instead, press
  `Ctrl+V`. Start dictation with the cursor already in the target field.
- **Circle to Search shows a black area** - protected video (DRM) is not capturable by any screenshot tool.
- **Building inside OneDrive fails with EPERM/EBUSY** - OneDrive locks files; run `$env:BEEKEEPER_BUILD_OUT =
"$env:LOCALAPPDATA\beekeeper-build"` before `npm run dist` and copy the exes back.
- **Logs** - `%APPDATA%\Beekeeper\logs` (Settings > Privacy > _Open logs folder_). A log keeps only text that is plain, and a label of the rest; the keys that you save in Settings are never logged. A password or passphrase of plain words with no word that names it is kept like any other text, so read a log before you share it.

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="roadmap"></a>

## 🧭 Roadmap

**Near term (1.x)**

- Code-signed releases (no SmartScreen warning) and winget / Microsoft Store packages
- A Hindi-trained wake word and more recognition and OCR languages (Tamil, Bengali, Marathi ...)
- Plug-in commands and a small automation recipe format
- Optional on-device language model for open-ended questions
- Custom wake phrase (built, and waiting for a check on a real Windows PC: LV-01 in [docs/ROADMAP.md](docs/ROADMAP.md)) and per-app command packs

**Next chapter: [The Hive](#the-hive).** Guardian and a model router first, then a planner, then HiveDrive; the whole plan, with an ID,
a status and a "done when" for every step, is in [docs/ROADMAP.md](docs/ROADMAP.md).

<img src="docs/assets/divider.svg" alt="" width="100%">

<a id="contributing"></a>

## 🤝 Contributing and license

Bug reports and ideas are welcome: use the [issue templates](https://github.com/snowjug/Beekeeper/issues/new/choose) and
read [CONTRIBUTING.md](CONTRIBUTING.md) first. To report a security problem, follow [SECURITY.md](SECURITY.md).

[MIT](LICENSE) © 2026 Atharv Shukla. Third-party components keep their own licenses and are listed in the app under
Settings > About: Electron, React, Vosk, Tesseract, Open-Meteo data, [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)
(Apache-2.0), OpenAI Whisper (MIT) and the Supertonic 3 voice model (OpenRAIL-M, Supertone Inc.). The planned HiveDrive
engine, [DeskDive](https://github.com/lymvista/DeskDive) (`MIT OR Apache-2.0`), is not part of 1.1.1.

<img src="docs/assets/divider.svg" alt="" width="100%">

<div align="center">

<img src="docs/assets/logo.png" alt="Beekeeper logo" width="72">

**Don't just use your computer. Talk to it.**

<sub>See · Understand · Act · Remember · Learn &nbsp;·&nbsp; Windows-first · model-agnostic · self-learning</sub>

<br>

<a href="#readme-top">⬆&nbsp;Back to top</a>

</div>
