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
