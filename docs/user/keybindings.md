# Keybindings

Customize keyboard shortcuts in **Settings → Keybindings** on web and desktop. That page lists every available command ID and default binding.

Search on that page matches action names, command IDs, conditions and shortcuts, such as
`mod+k` or `⌘K`. To see all bindings of one action, choose **Show bindings for this action**
in the menu of its row.

A button, menu item or command palette row that a shortcut can also run shows its shortcut, in
its tooltip or next to it. A menu item without a shortcut shows a faint dash. Right-click such a
control, or press Shift+F10 or the context menu key on it, and choose **Keybindings…**. A menu
stays open behind it. This also works on an item that is disabled now, and on rows of the
keyboard cheat sheet. The page opens with that action filtered and a new binding for it ready to
record. If you bind plain `Enter` to a send action, it still picks an item in an open menu and adds a line in a code block. When **Send shortcut** requires `mod+Enter`, that action runs on `mod+Enter`.

To free a default shortcut, choose **Unassign** from its row menu (**Reset to default** restores it).

> Note: `mod` means `Cmd` on macOS and `Ctrl` on Windows and Linux.

## Keyboard focus

On web and desktop, `F6` and `Shift+F6` cycle workspace or Settings areas. Add `mod` if your browser takes F6. Use arrows to browse, `Enter` to open, `Tab` for actions, `F2` to rename and `Shift+F10` for the menu.

`mod+Alt+Shift+Enter` sends and [opens the next unread thread](./composer.md#send-and-go-to-the-next-unread-thread).

`mod+f` searches the focused thread, diff, PDF or desktop browser page. Only loaded diff files are searched. `mod+shift+c` copies the open PR URL or thread link. `mod+shift+k` copies the PR number.

In the command palette on web and desktop, `mod+c` copies the highlighted thread link and closes the palette. If you select any search text, `mod+c` copies just that text and leaves the palette open.

Set **Settings → Chat → Send shortcut** for Enter. Shift+Enter inserts a newline. See [queueing and steering](./composer.md#send-while-the-agent-is-working).

## Focus levels

Turn on **Settings → Keybindings → Keyboard focus levels** to move focus between the composer,
the timeline, the right panel and the sidebar with the keyboard. It is off by default.

- Escape moves one level up: from the composer into the chat, then to the sidebar.
  An open menu, dialog, find bar or sidebar selection takes Escape first. On the Pull Requests
  page, Escape still goes back.
- In the desktop app, `mod+alt+left` and `mod+alt+right` move between the sidebar, the chat and
  the right panel.
- Outside a text field, typing a letter in the chat goes to the composer. In the sidebar, digits
  switch tabs, and other letters do nothing.
- A key that moves focus outlines the area it moves to. Turn this off in
  **Settings → Keybindings → Focus highlight**.

In the sidebar, Up and Down move between threads, and Enter opens one and focuses its timeline.
Up from the first thread reaches the sidebar tabs. Left and Right, or `1` to `9`, switch tabs.
`mod+f` focuses sidebar search, and `mod+alt+f` does so from anywhere. `mod+shift+f` opens the
sidebar Filter menu. `mod+alt+1` to `mod+alt+4` focus the sidebar, the timeline, the composer and
the right panel. In the timeline, `p` pins the message at the cursor and `l` copies its link.

In the timeline, the keyboard [reads, selects, cites and opens links](./keyboard-reading.md).

These keys work with the setting off too:

- `mod+.` stops the running turn, outside terminals.
- Thread keys act on the selected sidebar thread, or on the open thread elsewhere.
  `mod+backspace` archives (sidebar and timeline only), `mod+alt+s` snoozes or wakes,
  `mod+alt+r` renames, and `mod+shift+u` marks unread.
- While an approval waits and no text field or terminal has focus, `mod+y` approves,
  `mod+shift+y` always allows for the session, and `mod+alt+y` declines.
- In the desktop app, `ctrl+tab` and `ctrl+shift+tab` switch right panel tabs.
- In a browser, `mod+,` opens settings. `mod+/` lists every shortcut, with the keys for the area
  you are in first. It also works with the setting off.

## Hardware keyboards on iPad and Android

Mobile lets you change Return behavior. The web and desktop shortcut editor and F6 navigation are unavailable here.

- **iPad**: `Cmd+1`–`Cmd+9` open the first nine visible threads. Hold `Cmd` to see each thread's number; the numbers stay put until you let go, even if new activity reorders the list. `Cmd+K` opens the command palette (prefix with `>` for actions only or `@` for threads only); `Cmd+Shift+H` cycles host on a new thread. `Cmd+Option+O` opens **Arrange threads**. `Return` sends (`Shift+Return` for newline; `Cmd+Return` for opposite follow-up). Change Return behavior in **Settings → Keyboard**.
- **Android**: `Ctrl+1`–`Ctrl+9` open threads the same way, and holding `Ctrl` shows their numbers. `Ctrl+Alt+O` opens **Arrange threads**. Same composer Return behavior using `Ctrl` instead of `Cmd`. The on-screen keyboard's Return always inserts a newline.

## Edit the configuration file

Keybindings are stored on the environment's machine at `~/.t3/userdata/keybindings.json` as a JSON array:

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "terminal.new", "when": "terminalFocus" }
]
```

New default bindings are added on startup without overwriting customized commands. Invalid rules are ignored and listed at the top of **Settings → Keybindings**, where you can see what is wrong and remove them. An unparseable file falls back to defaults.

### Rule shape and key syntax

Each rule requires `key` and `command`, plus an optional `when` condition. Project scripts use `script.{id}.run` (e.g. `script.test.run`).

Join modifiers and keys with `+` (`mod`, `cmd`/`meta`, `ctrl`/`control`, `alt`/`option`, `shift`).

### When conditions

Available context keys: `terminalFocus`, `terminalOpen`, `previewFocus`, `previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `composerFocus`, `draftThreadRoute`, `turnRunning`, `composerEmpty`, `editableFocus`, `timelineFocus`, `sidebarFocus`, `rightPanelFocus`, `approvalPending`, `compactBeforeSendShown`, `isMac`, `isWeb`, `isDesktop`. Unknown keys evaluate to `false`. `compactBeforeSendShown` is true while the composer shows the **Compact** or **Keep** toggle.

Combine with `!`, `&&`, `||`, and parentheses:

```json
{ "key": "mod+j", "command": "terminal.toggle", "when": "terminalOpen && !terminalFocus" }
```

> Tip: `mod+1`–`mod+9` default to `isDesktop` so they don't hijack browser tabs. Remove that condition in Settings if you want thread jumps on web.

## Precedence

The last matching rule in `keybindings.json` wins, even across different commands. Place more specific rules after general ones.

## Commands with special behavior

- `thread.stop` (`Escape`, or `mod+.` outside terminals): Interrupts the running turn. `Escape` works only when no dialog, menu, Find bar, or text input (except an empty composer) has focus. While the usage limits panel is open, `Escape` closes it first, even with text in the composer.
- `thread.nextUnread`: Opens the next unread thread below the current one in the visible sidebar rows, then wraps to the top (unbound by default). It skips collapsed folders and other sidebar tabs.
- `sideChat.openAsThread` (`mod+alt+o`, outside terminals): Opens the focused side chat, or the side chat tab in the right panel, as a full thread. See [Side chats](./thread-sidebar.md#side-chats).
- `chat.compactContext` (`mod+alt+shift+c`): Runs **Compact context** on the open thread. `composer.toggleCompactBeforeSend` (`mod+alt+shift+k`) flips the composer's **Compact** or **Keep** toggle while it shows.
- `settings.find` (`mod+f` on a Settings page): Hides the Settings rows that do not match. It works only while **Settings → Keybindings → Find in settings** is on; otherwise `mod+f` searches all settings.
- `commandPalette.actions` / `commandPalette.threads` (unbound by default, web and desktop): Opens the command palette with `>` (actions only) or `@` (threads only) already typed. Press the same shortcut again to close it.
- `notification.open` (`mod+alt+up`) / `notification.makeNext` (`mod+alt+down`): Click **Open thread** or **Make this next** on the newest in-app notification, which shows the keys on its buttons. They work everywhere in the window, also in a terminal. Without a notification the keys do nothing. On a Linux desktop that uses `ctrl+alt+up` and `ctrl+alt+down` to switch workspaces, choose other keys.
- `chat.newTerminal` (`mod+alt+t`) / `chat.newTerminalLocal` (`mod+alt+shift+n`): The same two commands for a [terminal thread](../fork/terminal-threads.md). The first may ask for a project; the second starts in the focused project. They do nothing until a server turns on Terminal threads.

## Reserved and platform shortcuts

- `mod+w` (desktop) closes the focused terminal, the selected range of right-panel tabs, or the active tab if there is no range. On web, browsers intercept `mod+w`. Rebind `rightPanel.close` and `terminal.close` to a shortcut such as `alt+w`.
- `mod+shift+t`: Reopens the last closed panel tab (files, diffs, PRs, browsers, devices) in order. Browser tabs reopen as fresh sessions. Rebind on web if your browser intercepts it.
- Keep `!terminalFocus` when remapping shortcuts that shouldn't intercept terminal input. `sidebar.toggle` ignores `Ctrl+B` inside terminals so `tmux` keeps its prefix (`Cmd+B` still works on macOS).

## Desktop quit shortcut

`Cmd+Q` (macOS) or `Ctrl+Q` (Windows/Linux) defaults to **Hold** mode: hold for 1.2 seconds or press twice within 500 ms. Change this in **Settings → General → Confirmations → Quit shortcut** to **Direct** or **Double press**. Quitting from the application menu always exits immediately.
