---
description: Save what the problem was and how it was solved to ide.hub, for the Jira task of this session
argument-hint: "[JIRA-KEY] [extra notes]"
---

The developer has finished work on a Jira task. Save a summary of it to the team platform.

1. Work out the Jira key: from the arguments ($ARGUMENTS) if they contain one, else the task this session was
   connected to with /connect (the ide.hub note in your context names it). If the session was never connected,
   tell the developer to run /connect <Jira task link> first, and stop.
2. Gather the facts from this conversation and the repository:
   - run `git status --short` and `git log --oneline -10` to see changed files and commits made for this task;
   - do not invent anything you did not see.
3. Call the `save_solution` tool of the `ide-hub` MCP server with:
   - `problem`: what was wrong or what was asked, 1-3 sentences;
   - `root_cause`: why it happened (for bugs; leave empty for new features);
   - `solution`: what was changed and why, concrete enough that a teammate meeting the same problem could repeat it;
   - `files`: the changed files, comma separated;
   - `commits`: commit hashes or MR links, if any.
   Write in the language the developer used in this conversation.
4. Reply with the link the tool returns and the summary in a few lines.
