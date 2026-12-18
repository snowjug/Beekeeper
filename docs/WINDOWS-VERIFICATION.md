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
