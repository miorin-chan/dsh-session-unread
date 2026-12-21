# dsh-session-unread

[简体中文](README.zh.md)

Persist unread session reminders across restarts and toggle each read condition independently.

Requires DeepSeek Harness 0.3.0-rc.4 or newer (Web / Desktop profile with `ui-session-status` and `storageDomain`).

## Installation

Run `pnpm install` in this directory to build the plugin.
In DeepSeek Harness, open **Plugins** > **Add plugin**, choose this directory, or call `install_bundle` with its path.
The bundle appears as **Persistent unread**.
Disable it in **Plugins** to unload it and return to native clear-on-open behavior.

## What it does

- **Persist unread reminders across restarts**: Saves unread main-session reminders
  in DSH durable storage (`storageDomain`) and restores them when the Host restarts.
  Deleted sessions are pruned automatically; subagent sessions are excluded.
- **Independently toggleable read conditions**: Open the plugin's detail page in **Plugins**
  and configure each switch under **Read conditions**:
  - **Stay continuously in session** *(on by default, default `2 s`, range `1–300 s`)*:
    requires staying continuously in the focused conversation window for the configured duration.
    Switching sessions, blurring or hiding the window, switching away from the Chat tab,
    or opening another panel resets the dwell timer.
  - **Scroll to bottom after all other conditions are met** *(on by default)*:
    once any other enabled viewing conditions above hold, marks the session read
    when the conversation reaches the bottom (short single-screen chats already at the bottom count too;
    early bottom contact is not latched).
  - **Mark read when replying** *(on by default)*: immediately clears the previous unread reminder as soon
    as you send a new user message in that session.
- When both viewing conditions (**Stay continuously** and **Scroll to bottom**) are off,
  opening a session never clears unread automatically; clear it by replying (if enabled)
  or via the session menu and shortcuts.

## Limits

- Because DSH's public `sessionStatus.mark` API restores unread reminders without per-turn failure metadata,
  a session whose turn failed before a Host restart restores as a standard green unread dot after restart
  (within the same Host run, the red error dot is preserved).
- Settings are stored as volatile Host plugin configuration and take effect immediately without restarting.

[Project documentation](docs/README.md)
