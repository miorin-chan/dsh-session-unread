# dsh-session-unread

[简体中文](README.zh.md)

Persist unread session reminders across restarts and configure when opening a session clears them.

Requires DeepSeek Harness 0.3.0-rc.4 or newer (Web / Desktop profile with `ui-session-status` and `storageDomain`).

## Installation

Run `pnpm install` in this directory to build the plugin.
In DeepSeek Harness, open **Plugins** > **Add plugin**, choose this directory, or call `install_bundle` with its path.
The bundle appears as **Persistent unread**.
Disable it in **Plugins** to unload it and return to native behavior.

## What it does

- **Persist unread reminders across restarts**: Saves unread main-session reminders
  in DSH durable storage (`storageDomain`) and restores them when the Host restarts.
  Deleted sessions are pruned automatically; subagent sessions are excluded.
- **Configurable auto-read rules**: Open the plugin's detail page in **Plugins** to configure
  when an open session actually becomes read:
  - **At bottom & stay** *(default)*: requires reaching the bottom of the chat transcript
    and staying continuously in the focused conversation window for the configured duration (default `5 s`).
  - **At bottom or stay**: marks read once you scroll to the bottom, or after staying continuously focused
    for the configured duration.
  - **Scrolled to bottom**: marks read only when the conversation scroll reaches the bottom.
  - **Stay in session**: marks read after staying continuously focused for the configured duration,
    even without scrolling to the bottom.
  - **Manual only**: never clears unread automatically on open; clear via the session menu, shortcut,
    or sending a reply.
  - **Open immediately (native)**: keeps native clear-on-open behavior while still persisting unread state
    across restarts.
- **Continuous dwell resets**: Switching sessions, blurring or hiding the window, switching away from the Chat tab,
  or opening another panel resets the dwell timer.
- **Mark read when replying**: Optionally clears a session's previous unread reminder
  as soon as you send a new user message in it (enabled by default).

## Limits

- Because DSH's public `sessionStatus.mark` API restores unread reminders without per-turn failure metadata,
  a session whose turn failed before a Host restart restores as a standard green unread dot after restart
  (within the same Host run, the red error dot is preserved).
- Settings are stored as volatile Host plugin configuration and take effect immediately without restarting.

[Project documentation](docs/README.md)
