# Agent Threads

Every agent's chats in one Hermes Desktop list, grouped by what needs you.

![Agent Threads walkthrough](assets/agent-threads.gif)

[Watch the video](assets/agent-threads.mp4) (84 seconds, made-up chats and a scripted model)

## What it does

Threads is a tab beside Chats. It puts every agent's chats in five groups:

| Group | What is in it |
| --- | --- |
| Needs you | The agent asked something and is waiting |
| Working | A turn is running, listed under its agent |
| Finished | Everything else, newest first |
| Snoozed | Hidden until the time you picked |
| Settled | Done with, folded away |

- **Start a thread** with any agent from the **+** button. It opens in its own tab.
- **Settle** a thread when you are done with it: the check button, or `E` on a focused row. A new message brings it back.
- **Snooze** a thread for an hour, until tomorrow, or until Monday.
- **Tidy up** settles the threads you have read, or only those older than 7 days. It follows the agent filter and search you have on.
- **Filter** by agent, or search by title or agent name.
- The **...** button and right-click open the same menu: open in a tab or window, settle, snooze, branch, copy ID.

Settle, snooze and tidy up can be undone for 8 seconds, and any thread can be moved back later.

## Install

Needs Hermes 1.1.1 or later.

```bash
hermes plugins install aryswisnu/hermes-agent-threads
```

Then switch it on in Hermes Desktop under **Capabilities > Plugins > Installed**. Threads opens once by itself. After that, press `Cmd+Shift+Y` (`Ctrl+Shift+Y` on Windows and Linux) or run **Show Threads** from the command palette. Hermes hides the tabs in that column while Chats is in front, so the shortcut is the quickest way back.

## What it reads and writes

- **Reads**, through the Desktop plugin SDK: your list of agents, each agent's chat list (titles, short message previews, working folder, times) and which chats are running. It does not load full conversations.
- **Writes to Hermes** only when you choose New thread or Branch.
- **Keeps in its own plugin storage**: settled and snoozed marks, and the agent filter. Settling does not archive or change a chat.
- No network calls of its own, no shell commands, no credentials, no telemetry, no background process. It stops reading while the window is hidden.

## Limits

- Hermes gives a plugin the 500 most recently created chats per agent, and scheduled runs count towards that. When an agent goes over that, Agent Threads also looks through its 1,000 most recently active chats and runs, and adds up to 200 that are open in Hermes. Chats older than that are not listed.
- Chats found that way do not say whether you read them, so Tidy up leaves them alone until you open them.
- Leaves out chats nobody typed into, such as scheduled jobs and subagents.
- Settled and snoozed marks stay on the device where you made them.
- A snoozed thread returns to Finished without a notification.

## Development

```bash
node --test test/*.test.mjs
hermes plugins validate .
```

`test/sandbox/` fills an empty Hermes home with made-up agents and chats, and runs a scripted model, for trying the plugin without real data.

## Licence

MIT
