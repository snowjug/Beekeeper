# The workflow file format

Beekeeper can take a workflow out to a file (**Settings > Workflows > Export**) and bring one in from a file (**Import a workflow**). This page says what is in that file, what Beekeeper checks when it reads one, and what it does and does
not do with it. The format has a version (`1`) and a hash of what the workflow holds (`digest`); the code that reads and writes it is `src/shared/hive/workflow.ts`, and the tools that a step may use are listed in
`src/shared/hive/workflowReview.ts`.

A file is plain text (JSON, UTF-8), at most 256 KB. It holds the steps of a workflow, the values of its parameters' defaults and the words that you wrote. It holds nothing else: no path, no name of a user, no history of runs, no
setting, no key. Read it before you give it to somebody.

## An example

This is a workflow that someone wrote by hand. It opens Notepad, sets the volume to a value that is asked for when it runs, and adds a note.

```json
{
  "format": "beekeeper-workflow",
  "version": 1,
  "name": "Start my day",
  "description": "Notepad, a volume that I choose, and a note.",
  "params": [
    { "type": "number", "name": "volume", "label": "Volume", "min": 0, "max": 100, "default": 30 }
  ],
  "steps": [
    { "id": "open", "tool": "open_app", "args": { "name": "notepad" }, "maxRisk": "low" },
    {
      "id": "volume",
      "tool": "set_volume",
      "args": { "action": "set", "percent": { "param": "volume" } },
      "maxRisk": "low"
    },
    {
      "id": "note",
      "tool": "add_note",
      "args": { "text": "Called Maya about the report." },
      "intent": "Write down the call.",
      "maxRisk": "low"
    }
  ]
}
```

A file that Beekeeper writes has the same fields and one more, `"digest"`, all in alphabetical order (so `"digest"` is the second, between `"description"` and `"format"`), with no spaces and on one line.

## The fields

| Field         | Required | What it is                                                                                                                                                                |
| ------------- | :------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`      |   yes    | The text `beekeeper-workflow`.                                                                                                                                            |
| `version`     |   yes    | The number `1`. A file of another version is not read: Beekeeper does not guess what a version that it does not know means.                                               |
| `name`        |   yes    | One line, 1 to 80 characters, with nothing at either end. It is what the list calls the workflow.                                                                         |
| `description` |    no    | Up to 500 characters, any number of lines.                                                                                                                                |
| `params`      |    no    | Up to 12 parameters (below): the values that are asked for each time it runs.                                                                                             |
| `steps`       |   yes    | 1 to 50 steps (below), done in this order.                                                                                                                                |
| `digest`      |    no    | 64 lower-case hexadecimal digits: the SHA-256 of what the workflow holds (below). A file that was written by hand may leave it out.                                       |
| `source`      |  never   | A file that has this field is refused. Where a workflow came from is what Beekeeper knows (a workflow that comes from a file is always `imported`), not what a file says. |

No other field is allowed, in the file or in a parameter or a step: a field that Beekeeper does not know makes the file one that it does not read.

### Parameters

A parameter has a `name` (a letter, then letters, digits or `_`; at most 30 of them, lower case), a `label` (what the page asks: one line, up to 80 characters), a `type` and, for some types, more:

| `type`    | Other fields                                                     | A value is                                                   |
| --------- | ---------------------------------------------------------------- | ------------------------------------------------------------ |
| `text`    | `default`, `maxChars` (up to 2000)                               | a text with no hidden character, at most `maxChars` long     |
| `number`  | `default`, `min`, `max`                                          | a finite number between `min` and `max`, when they are given |
| `boolean` | `default`                                                        | yes or no                                                    |
| `choice`  | `options` (2 to 12 different one-line texts, 80 each), `default` | one of the `options`                                         |

A parameter that has no `default` must be given a value each time the workflow runs.

### Steps

| Field     | Required | What it is                                                                                                                                                                                                                                                                                                       |
| --------- | :------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`      |   yes    | A name for the step, unique in the workflow: a lower-case letter, then lower-case letters, digits, `_` or `-` (up to 40).                                                                                                                                                                                        |
| `tool`    |   yes    | What the step does. Only the tools of the list below may be used.                                                                                                                                                                                                                                                |
| `args`    |   yes    | The arguments of the tool: an object whose values are texts, numbers, yes or no, `null`, lists or objects (at most 4 levels deep, 100 values in all, 20 keys in an object, 50 in a list).                                                                                                                        |
| `maxRisk` |   yes    | `observe` or `low`: the riskiest request that the step may make, and no more than its tool allows (see the tools below). A step whose request is riskier than this does not run, and a step that names more than its tool allows (`medium`, `high` and `critical` included) makes the file one that is not kept. |
| `intent`  |    no    | Up to 200 characters on what the author meant. It is for people who read the file: Beekeeper shows it nowhere and nothing reads it as an instruction.                                                                                                                                                            |
| `derived` |    no    | The places in `args` (`/text`, `/items/0`) whose text a model copied from something that it read, and that you did not say. It makes the review list them as data, and keeps the workflow from being offered on a schedule.                                                                                      |

A value of `args` may be `{ "param": "volume" }`. That stands for the whole of the value, never for a piece of a text: there is no `{{volume}}` inside a text, so the value that you give can never turn into something else than
what it is. A parameter that no step uses, and a name that no parameter has, make the file one that is not read.

### The tools of version 1

The most that `maxRisk` may say is `low` for `open_app`, `open_website`, `search_web`, `play_youtube`, `open_windows_settings`, `set_volume`, `set_brightness`, `set_dark_mode`, `start_timer`, `set_alarm`, `set_reminder` and `add_note`, and `observe` for `calculate`, `convert_units` and `get_time`, which only look something up.

What a workflow cannot do is left out on purpose: nothing that works the screen, hands over a file, closes or removes something, locks or powers off the PC, or sends a word that a model wrote to a service. A file that names another tool is
refused: Beekeeper says that it has a step that is not allowed, and keeps nothing.

### The limits

| What                                   | Most              |
| -------------------------------------- | ----------------- |
| The file                               | 256 KB (UTF-8)    |
| Steps                                  | 50                |
| Parameters                             | 12                |
| A text, or a default, or a value       | 2000 characters   |
| The name, a label, a choice            | 80 characters     |
| The description                        | 500 characters    |
| The intent of a step                   | 200 characters    |
| Choices of a parameter                 | 12                |
| Levels, values, keys and items of args | 4, 100, 20 and 50 |

A text may hold no hidden or direction-changing character and no carriage return (they hide words and change what a review shows).

## The digest

The digest is the SHA-256 of one text: the **canonical JSON** of `format`, `version`, `name`, `description`, `params` and `steps`, as they are once the fields that may be left out are given their value (`description` is `""`, `params` is
`[]`, `intent` is `""`, `derived` is `[]`). Canonical means: the keys of every object in alphabetical order (by code unit), nothing between tokens, and a key that has no value is not there. It does not include `source`, so a workflow
that is exported and imported again has the same digest.

It is a check that the text was not damaged on the way: change a character of a name, and the digest no longer fits, and the file is refused. **It signs nothing.** Anybody can write a file and compute the digest of it, so a file whose
digest fits is not for that reason from whom it says, and Beekeeper does not treat it as more trustworthy. If you edit a file by hand, leave the `digest` out or put in the new one.

## What Beekeeper does with a file

**Taking a workflow out.** The text is made from the workflow as it is kept, and Windows shows its own save window, with the name of the workflow proposed (`Start my day.workflow.json`). You choose where; Windows asks before it
replaces a file. Only that text is written, and only there: to a file of its own beside the one that you chose, which is then put in place by a rename, so that a write that fails leaves the file that you agreed to replace as it was. The page learns whether it was written, never where.

**Bringing a file in.**

1. Windows shows its own open window: **you** choose the file. A page of Beekeeper cannot name one.
2. Beekeeper reads at most 256 KB of it as UTF-8 (a byte order mark, which Notepad writes, is dropped), and nothing is run by reading it.
3. It is read strictly (above). A file that is not JSON, has a field that it should not, has a digest that does not fit, or has no steps is refused, and Beekeeper says that it is not a workflow that it can read; a file that is too
   large says so, and so does a workflow with a step that is not allowed in a workflow. It does not repeat what the file said.
4. What comes of it is an `imported` workflow, which Beekeeper does not trust as it trusts one that you kept from your own task: **every text and every number that a step is given is listed in a window of Windows, as one that is in
   the file and not from your words**, with the name that it has. A parameter that has no default is shown as a stand-in, and the window says so (a text as `<its label>`, a number as its smallest value or 0, a switch as No, a choice as
   its first). A tool checks what it is given, so a text parameter that has no default and that stands for something that a tool checks (an address, say) cannot be shown by its label: give it a default, or the file is refused as a
   workflow that has a step that is not allowed. A workflow that is too long to confirm (more than twelve pages) is not kept.
5. It is kept only if you go through every page of that window with **Next** and press **Keep workflow** on the last one. Cancel, Esc, the close box, a stop, a private session, the switch turned off and a change of your workflows in the meantime all keep nothing.
6. It is never offered on a schedule, and it runs only when you press **Run** and confirm it again, as every workflow does. Guardian asks about each step when it runs, as it does for any task.

Beekeeper sends a file nowhere of its own: it writes only to the place that you choose, and reads only the file that you choose. **If that place is on a network share or a mapped network drive, Windows carries the file, as plain text, over your network to or from that server**, as it does for any program (an export is allowed in a private session, and goes there then as well), and a folder that OneDrive or another service synchronises is uploaded by that service. A workflow that you bring in is kept in `%APPDATA%\Beekeeper\workflows\workflows.json`, which is plain text and is not encrypted (see SECURITY.md).
