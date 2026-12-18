# Windows verification checklist

Everything in the **🧪 Built** rows of [the roadmap](ROADMAP.md) was written and unit-tested on a Linux machine with
faithful fakes in place of Windows. Nothing below has been run on Windows yet: this file is the list of checks that
turn "built" into "shipped".

Each check is one short, concrete manual test for a Windows 11 PC with the **packaged** app (`npm run dist`, or the
portable exe). When it behaves as written, the row can move from 🧪 to ✅, together with the other conditions under
[Rules for changing a status](ROADMAP.md#rules-for-changing-a-status). When it does not, open an issue with the row
ID (for example `GU-04`) and what you saw instead.

Where a check reads a file under `%APPDATA%\Beekeeper`, open it in Notepad (Win+R, paste the path). The audit log is
plain text, one JSON object per line.

## HiveGuardian

### GU-04: Emergency stop independent of AI reasoning

Esc and the `stop` command both end up in one registry of everything that runs for you.

1. Start Beekeeper and press `Ctrl+Shift+Space`. Type `empty the recycle bin` and press Enter. A card asks you to confirm.
2. Press `Esc`. The bar closes.
3. Open `%APPDATA%\Beekeeper\audit\audit-000001.jsonl`. The last line must contain `"type":"stop"`, `"actor":"esc"` and
   `"note":"cancelled confirmations 1"`.
4. Repeat step 1, but this time type `stop` and press Enter instead of using Esc. The new last line must contain
   `"actor":"voice"` and `"cancelled confirmations 1"`.
5. Press Esc with nothing running (open the bar, press Esc). The file must **not** get a new line: only stops that
   reached something are recorded.
6. Optional, with Azure OpenAI configured: ask a long question, press Esc while the answer streams. The answer stops
   writing and the log line says `ai-streams 1`.
7. Open Settings > Guardian from the tray icon. In the "Emergency stop" group press
   **Stop now** with nothing running. A toast says "Nothing was running" and the audit file does not change.
8. Repeat step 1 (a confirmation card is waiting), then press **Stop now** in Settings. The toast says "Stopped: 1 thing
   cancelled in N ms", the card in the bar is gone when you open it again, and the new last line of the audit file
   contains `"actor":"ui"`.

### GU-05: Application-specific access permissions

1. Open Settings > Guardian. Under **Apps** type `notepad` in "Program", choose "Never touch" and press **Add rule**.
2. Under **Try it** choose "Click (medium)" and type `notepad` in "Program it touches". The answer must read
   **Refused**: "This app is on the never-touch list."
3. Change the rule to "Ask first". The answer must read **Asks you first**: "You asked Beekeeper to check with you
   before it touches this app."
4. Change the rule to "Allowed" and pick "Autonomous inside my allow-list" at the top. Click on `notepad` now reads
   **Runs on its own**. Type `Send` in "Button or control text": it must read **Asks you first**, "This kind of
   step always needs your click."
5. Type `KeePass` as the program in "Try it": **Refused**, whatever the rules say. Try to add a rule for `keepass`:
   "That program is always off limits, so it needs no rule."
6. Add `chrome` with "Window title contains" `bank` and "Never touch". In "Try it" a click on `chrome` with the
   window title `My bank` is **Refused**; with the title `Docs` it is not.
7. Close Settings and open it again. The rules are still there.

### GU-10: Read-only assistant mode

1. Open Settings > Guardian and switch **Read-only mode** on.
2. In the bar ask "what time is it", "calculate 15% of 2400", "show my notes", "what's the volume" and "battery
   level": each answers as it always did.
3. Ask "open notepad", "take a note buy milk", "set volume to 40%", "turn on dark mode", "set a 5 minute timer",
   "lock my pc" and "empty the recycle bin": each shows **Read-only mode is on** ("I can look things up, but I won't
   change anything on this PC") and nothing happens: Notepad does not open, no note is saved, the volume, the theme
   and the lock screen stay as they were, no timer is set and no confirmation card asks about the Recycle Bin. With
   spoken answers on you hear "Read-only mode is on, so I can't do that."
4. Say or type "stop": it works as always. Ask "what can you do": the list of commands appears.
5. Switch **Read-only mode** off: "open notepad" opens Notepad again. In the Audit log of Settings > Guardian the two
   newest entries read "Guardian settings changed" (`read-only on`, `read-only off`).
6. If you turned the Queen on (see AG-01), switch read-only mode on again and ask "open the report and email it to
   Priya": the task's steps show "Not allowed" in its timeline, and nothing opens.

### GU-11: Configurable autonomy levels

1. Open Settings > Guardian. "Ask every time" is selected and marked "Default".
2. Under **Try it** choose "Change the volume (low)". Go through the four levels at the top and read the answer
   for each: Suggest only: **Refused** ("Suggest-only mode ..."); Ask every time: **Asks you first**; Ask for risky
   steps: **Runs on its own**; Autonomous inside my allow-list: **Runs on its own**.
3. Choose "Shut down the PC (critical)": every level asks you first except Suggest only, which refuses.
4. Choose "Delete a file (high)" and type `C:\Users\you\Documents\a.txt` in "File or folder": **Asks you first**
   ("This kind of step always needs your click.") at every level except Suggest only. With the path
   `%APPDATA%\Beekeeper\settings.json` written out in full it is **Refused** ("belongs to Beekeeper or Windows").
5. Close and reopen Settings: the level you chose is still selected.

### GU-12: Complete action audit history

1. Open Settings > Guardian and scroll to **Audit log**. After the checks of GU-04 it lists the stops, newest first
   ("Emergency stop (esc)" and so on).
2. Switch **Read-only mode** on and off again, then press **Refresh**. The top two entries read "Guardian settings
   changed" with `read-only off` and `read-only on`.
3. Press **Check**. A green notice says "The chain is intact: N entries, numbered 1 to N."
4. Quit Beekeeper from the tray. In Notepad open `%APPDATA%\Beekeeper\audit\audit-000001.jsonl`, change one letter in
   the middle of a line (for example `esc` to `esx`) and save. Start Beekeeper and open the Audit log again: the pill
   reads **Failed its check** and the red notice names the file and line ("An entry was changed after it was written.
   (audit-000001.jsonl, line N)"). **Check** says the same.
5. Press **Clear log** and then **Yes, clear it**. The list shows one entry, "The audit log was cleared by the
   user.", and **Check** reports an intact chain of 1 entry.
6. Switch **Read-only mode** on and off twice (four new entries). Quit Beekeeper, delete one whole line from the middle
   of the file and start it again: the red notice reads "Entries are missing: the numbering jumps." Press **Clear
   log** once more to leave a clean log.

### GU-14: Private sessions

1. Open the assistant bar (Ctrl+Shift+Space). The lock button next to the microphone reads "Start a private session"
   and is not pressed. Ask "what time is it", open History (clock button): the question is listed.
2. Press the lock button. It stays pressed ("End the private session") and the field now says "Private session:
   nothing you ask is saved". Open Settings > Guardian > **Private session**: the switch is on too.
3. In the bar ask "calculate 15% of 2400" and "what time is it". Open History: neither question was added, the list
   still ends with the question of step 1.
4. In Settings switch **Don't save what I ask** off. The lock button in the bar (leave it open) is no longer pressed.
   Ask "tell me the time" and check that History lists it again. In the Audit log of Settings > Guardian (press
   Refresh) the two newest entries read "Private session ended" and "Private session started"; neither says what you
   asked.
5. Switch the session on in the bar, ask "calculate 2 + 2", end it and say "repeat that": the card reads "Nothing to
   repeat yet" (the conversation was forgotten when the session ended).
6. Switch it on, quit Beekeeper from the tray and start it again: the session is off (it lives in memory only).

## AI model flexibility

### AI-01: Support multiple AI providers

You need [Ollama for Windows](https://ollama.com/download) running with a small model (`ollama pull llama3.2` once). A
cloud model is optional (step 7): it needs a key of any OpenAI-compatible service.

1. Open Settings > AI and scroll to **Language models**. It reads "No models added yet".
2. Under **Add a model** choose "Ollama (on this PC)" and press **Add model**. A card "Ollama" appears with the pill
   "On this PC", the address `http://localhost:11434/v1`, the model `llama3.2`, and a note "It is switched off. Check
   the address and the model name, test it, then switch it on." Close and reopen Settings: the card is still there.
3. Switch **Use this model** on and press **Test connection**: it reads "Connected" with a time in milliseconds.
4. Quit Ollama from its tray icon and press **Test connection** again: it reads "Connection failed" with a sentence
   that names Ollama and no key or server text. Start Ollama again.
5. Open the assistant bar (Ctrl+Shift+Space) and ask "why is the sky blue". The answer streams in a card titled
   "Answer - llama3.2". Ask something long ("write a long story") and press Esc while it streams: it stops.
6. On the Ollama card write `http://example.com/v1` in **Address**: the field refuses it and says to use https, or http
   for a server on this PC, and the saved address does not change. Write `http://127.0.0.1:11434/v1`: it is accepted, the
   pill stays "On this PC" and **Test connection** reads "Connected" again.
7. Optional, with a key: add "OpenAI" (or "Another server" with the address of your service). The card says "In the
   cloud" and "It is in the cloud, so it needs your key before it can be used.", and **Test connection** is greyed out.
   Paste the key into **API key**: the field then shows only bullets and the last four characters. Switch the model on
   and press **Test connection**: "Connected".
8. Press **Remove model** on each card, then **Yes, remove the model**. The cards disappear, "No models added yet"
   is back, and the key of the cloud model is gone (add the model again: **API key** is empty).
9. Close Settings, open `%APPDATA%\Beekeeper\settings.json` in Notepad: it holds no key, only the addresses and model
   names of the models that are left. `%APPDATA%\Beekeeper\secrets.json` is unreadable text.

### AI-04: Automatic model selection based on task requirements

You need Ollama with two models of different sizes: `ollama pull llama3.2:1b` and `ollama pull llama3.2:3b`. A model that
sees pictures (`ollama pull llava`) is only needed for AI-06.

1. In Settings > AI add two Ollama models ("Ollama (on this PC)", **Add model**). Name the first "Quick", set **Model** to
   `llama3.2:1b` and **Best for** to "Quick answers". Name the second "Careful", set **Model** to `llama3.2:3b` and **Best
   for** to "Careful thinking". Switch both on. Two groups appear below Language models: **Choosing a model** and
   **Spending and usage** (they are not there while no model is added).
2. In **Choosing a model**, **Answers** reads "Quick answers". Ask in the bar "why is the sky blue": the card is
   titled "Answer - llama3.2:1b".
3. Choose "Careful thinking" for **Answers** and ask again: "Answer - llama3.2:3b". Choose "Quick answers" again.
4. Set **Favourite for quick answers** to "Careful" and ask: "Answer - llama3.2:3b". Set it back to "Choose for me" and
   ask: "Answer - llama3.2:1b".
5. Switch **Keep questions on this PC** on: answers keep coming (both models are on this PC). Switch both models off:
   an amber note under the switch says that no model on this PC is switched on. Switch the models on and the switch off.
6. Switch **Use Azure OpenAI** on without an endpoint: the favourites list "Azure OpenAI" too, but it is never asked
   until it is set up (the next question is still answered by "Quick"). Switch it off again.

(AI-05: the **Answers** switch in step 3 is the quick or careful choice. It applies to every question until the planner
of a later version asks for a mode per task, so the row stays "Foundation".)

### AI-06: Separate capabilities for voice, vision and reasoning

Continue with the two models of AI-04 (neither is marked "Can see pictures").

1. Press Alt+Shift+C, circle something and press **Ask about this**: the overlay says "No model can look at pictures.
   Add one in Settings > AI." and nothing was sent to any model.
2. Add an Ollama model named "Eyes" with **Model** `llava`, tick **Can see pictures** and switch it on. Circle something
   again and press **Ask about this**: an answer about the picture streams in. Ask a text question in the bar: it is
   still answered by "Quick" (the card reads "Answer - llama3.2:1b"), not by "Eyes".

Voice (Settings > Voice), vision (**Can see pictures** of each model) and reasoning (**Best for** and **Answers**) are
three separate settings: changing one never changes another.

### AI-07: Automatic provider fallback

Continue with "Quick" and "Careful" from AI-04, both switched on and **Answers** on "Quick answers".

1. Change the **Address** of "Quick" to `http://localhost:11999/v1` (nothing listens there).
2. Ask "why is the sky blue": the card is titled "Answer - llama3.2:3b" and a small line on it reads "Switched from Quick
   to Careful: it could not be reached." The answer is complete.
3. Press **Test connection** on "Quick": "Connection failed" and a sentence naming Quick (the test never falls back).
4. Switch "Careful" off and ask again: the card reads "I could not reach Quick. Make sure it is running on this PC, and
   check the address in Settings > AI." Switch "Careful" on and put the address of "Quick" back.

### AI-09: Model usage and cost monitoring

Continue with the questions asked in AI-04 and AI-07.

1. In **Spending and usage** press **Refresh**. It reads "This month: " and the month, a total ("N requests, N tokens in,
   N tokens out; about $0.00") and one line for each of "Quick" and "Careful", each ending "free, on this PC."
2. Ask one more question, press **Refresh**: the line of the model that answered has one more request and more tokens.
3. Optional, with the cloud model of AI-01 step 7 and **Price** `0.15 / 0.60`: make it the favourite, ask, press
   **Refresh**: its line ends with "about $0.00" followed by some digits (amounts below one cent show four decimals).
4. Open `%APPDATA%\Beekeeper\usage.json` in Notepad: it holds only month names, model ids and numbers, never a
   question, an answer or a key.
5. Press **Clear usage** and then **Yes, clear it**: the lines are gone, the group reads "Nothing has been used yet."
   and a toast says "Usage cleared". Ask a question, quit Beekeeper from the tray, start it and press **Refresh**: the
   request is still counted.

### AI-10: Configurable spending limits

You need the cloud model of AI-01 step 7 (any OpenAI-compatible key) next to "Quick" and "Careful".

1. In **Spending and usage** write `0` in **Monthly limit (US dollars)** and press Tab. A note reads "The limit is
   reached, so cloud models are not asked until next month or until you raise it. Models on this PC still answer."
2. Set **Favourite for quick answers** to the cloud model and ask: the answer comes from a model on this PC and the
   card says "Switched from OpenAI to Quick: the monthly spending limit is reached." Nothing was sent to the cloud.
3. Switch "Quick" and "Careful" off and ask again: the card reads "The monthly spending limit is reached, so no cloud
   model is used. Raise the limit in Settings > AI, or use a model on this PC." Switch them on again.
4. Write `5` as the limit and empty the **Price** of the cloud model: a warning names it ("OpenAI has no price, so it
   cannot be counted against the limit and is not asked while it is set. Add the price, or empty the limit."). Put the
   price `0.15 / 0.60` back: the warning goes and the note reads "$5.00 left of $5.00 this month."
5. Ask a question that the cloud model answers and press **Refresh**: the note reads an amount just under $5.00 left.
   Empty the limit field and press Tab: the note is gone.

### AI-11: Custom AI instructions and personalities

You need one working model, for example "Quick" from AI-04 (the group below appears once a model is added).

1. In Settings > AI find **Personality and instructions**. **Personality** reads "Balanced" with a sentence about it,
   and **Your instructions** is empty ("0 / 1500").
2. Ask "why is the sky blue" and note the answer. Choose **Personality** "Brief" and ask again: the answer is one or
   two sentences. Choose "Teacher": the answer explains step by step and is longer. Choose "Balanced" again.
3. Click in **Your instructions**, write `Always answer in French.` and click elsewhere: "Saved" shows for a moment and
   the count reads "24 / 1500". Ask "why is the sky blue": the answer is in French. Close and reopen Settings: the text
   and the personality are still there.
4. Empty the box and click elsewhere: the next answer is in English again.
5. Circle something (Alt+Shift+C), write `Answer in French.` in the instructions and ask **Ask about this**: the answer
   is in French (this needs a model that sees pictures, see AI-06).
6. Ask "what is 15 percent of 2400": the calculator answers as always, in no particular personality (commands do not
   use the instructions).
7. Open `%APPDATA%\Beekeeper\settings.json` in Notepad: `"personality"` and `"instructions"` are in the `ai` section
   and no key is.
