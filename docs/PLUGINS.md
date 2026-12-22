# Plug-ins of agent tools

A plug-in adds tools that a task can use to ask a website for an answer: the weather, an exchange rate, a word in a dictionary. It is one file, `plugin.json`. No program of a plug-in runs: Beekeeper fills in the address, asks you, sends the request itself and reads the answer as data.

Plug-ins are off until you switch on **Settings > AI > Let tasks use plug-ins**. They are used by a task that Beekeeper plans (**Plan tasks**), and only by the Queen herself, not by the bees.

## Installing and approving one

1. In Settings > AI, press **Open folder**. The folder is `plugins` in Beekeeper's data folder.
2. Make a folder whose name is the plug-in's `id`, and put its `plugin.json` in it.
3. Press **Look again**, then **Approve…** beside it. A window of Windows shows the whole plug-in: what it says of itself, the sites that it asks, and each tool with the values that a task gives it and the address that they are put in. Press **Approve** on its last page if you want it.

What you approve is that exact manifest. If the file changes, the plug-in is not used until you approve it again, and **Remove approval** stops it at once, including a request that is under way. At most 8 plug-ins are approved at a time, and a plug-in that is too long for the window to show whole cannot be approved.

## The manifest

At most 16 KB of JSON:

```json
{
  "format": 1,
  "id": "weather",
  "name": "Weather",
  "description": "The weather of a town.",
  "hosts": ["api.example.org"],
  "tools": [
    {
      "name": "today",
      "description": "The weather in a town today.",
      "params": {
        "town": { "type": "string", "description": "The name of the town.", "maxLength": 40 },
        "units": { "type": "enum", "description": "The units.", "values": ["metric", "imperial"] }
      },
      "url": "https://api.example.org/v1/today?q={town}&units={units}"
    }
  ]
}
```

| Field                 | Rule                                                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                  | 2 to 24 of `a-z`, `0-9` and `-`, beginning with a letter. It is the name of the folder.                                                               |
| `name`, `description` | One line of plain text, at most 40 and 200 characters.                                                                                                |
| `hosts`               | 1 to 4 names of public sites, in lower case. No IP address, port or user name.                                                                        |
| `tools`               | 1 to 8. A tool name is 2 to 24 of `a-z`, `0-9` and `_`.                                                                                               |
| `params`              | At most 6 per tool: `string` (with `maxLength`, at most 100), `number`, `boolean`, or `enum` (with `values`, at most 20). Each needs a `description`. |
| `url`                 | `https://` and one of the hosts, then a path or query with a `{name}` for every parameter. No `#`. At most 300 characters filled in.                  |

Words that read like instructions to a model, hidden characters and unknown fields make a manifest invalid; Settings says why.

## What happens at a call

- The task's language model names a plug-in, a tool and the values. Each value is checked against its parameter and percent-encoded; a value that is only dots is refused.
- Guardian asks you, with the whole address, before every request, at every level. Read-only mode and **Suggest only** refuse it, and so does a task that was given your memories.
- Beekeeper sends one `GET` over `https` with the same checks as **Let tasks read web pages**: never an address of this PC or of a network, no redirect followed, no cookie or sign-in, text answers only, at most 1 MB and 10 seconds.
- The answer is data: it goes to the model in a block of the web, the task is treated as having read the web from then on, and with **Hide passwords and card numbers from tasks** on, those found in it are hidden. Only the first part of a long answer is read.

The address, with the values, goes to the site of the plug-in, and the answer goes to the language models that plan the task. Do not approve a plug-in whose site you do not trust with what a task might put in its values.
