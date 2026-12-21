---
description: Connect this session to a Jira task on ide.hub; from now on the conversation is shared with your team
argument-hint: "<Jira task link> [title]  e.g. https://az-naic.atlassian.net/browse/ECIS-2038"
---

<ide-hub-connect>$ARGUMENTS</ide-hub-connect>

The developer connected this session to a Jira task on ide.hub (the team platform). The ide.hub note in your
context says which task, and whether the team already worked on it.

- If you have a way to read Jira (an Atlassian connector), open the issue link and read it. If you cannot open it,
  say so plainly and ask the developer to paste what the task is about; do not guess.

- If the note says the task has history, call the `get_task_history` tool of the `ide-hub` MCP server and tell
  the developer in a few lines what was already done and where it stopped.
- Otherwise confirm in one line that the session is connected and recorded, and ask what to do on the task.

Do not start working on the task until the developer says what to do.
