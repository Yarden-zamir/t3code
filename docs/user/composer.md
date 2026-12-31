# Messages and context

## Attach files

Drag, paste or pick up to 100 files. Mobile also accepts shares from other apps. Uploads start immediately on the thread's machine. Wait for them to finish before sending or reloading.

- Images allow 10 MiB each and 80 MiB total. Other files allow 50 MiB each, up to 2 GiB on web and desktop for local or direct LAN/Tailscale connections. Provider limits still apply. Most agents get a video path. [Antigravity](./providers-antigravity.md#skills-and-attachments) can send video to Gemini.
- On local desktop, **Folder…** gives the agent a path without uploading.
- When answering an agent's **question**, choose **Attach files**, paste an image or tap the mobile attachment button. Only custom answers support files. The 100-file limit covers the entire set of answers. The agent gets saved paths.
- Messages allow 120,000 characters. Pastes of 32 KiB or more become files. `Cmd/Ctrl+Shift+V` pastes inline and **skips [secret detection](./secrets.md)**.

Open a file chip to preview. **Unlock** uses the password on your device. Save a copy before the host file moves or disappears. Right-click media or long-press on mobile for save options. Pause a video for **Copy video frame**.

## Reference work

- Select reply or plan text and choose **Cite**. Select the quote to add a comment. Change live formatting in **Settings → Chat → Rich text composer**.
- Type `@` for a thread, project path or model. A mention leaves the workspace and model unchanged. Agents read referenced threads on demand. Dragging a thread from an unlinked environment attaches a transcript instead.
- On web and desktop, type `#` and a PR number or search term.

## Send and go to the next unread thread

On web and desktop, **Send and go to next unread thread** sends the message, then opens the next unread thread in the visible sidebar rows. Press `mod+Alt+Shift+Enter`, click it in the send button's tooltip, or hold the modifiers of its shortcut and click the send button. The send button changes while you hold the modifiers of any send shortcut, and it follows your own keybindings. It is not available on the new thread screen. With an empty composer it sends nothing and only opens the thread. To jump from anywhere, bind `thread.nextUnread` in **Settings → Keybindings**.

## Send while the agent is working

Choose **Settings → Chat → Follow-up behavior → Queue** for the next turn or **Steer** to change the current one where supported. For the opposite action, press `Cmd/Ctrl+Enter` (add Shift if that's your send shortcut) or long-press Send on mobile.

Find queued messages below the conversation or above the mobile composer. **Edit** preserves your draft. **Remove** cancels. **Send now** steers immediately, except for slash commands that must wait. On web and desktop, `Option/Alt+Up` at the start of the draft edits the newest queued message.

After a stop or restart, choose **Resume** in an empty composer to release paused messages. Mobile queues offline and resumes uploads on reconnect.

## Prompt stash

On web and desktop, `Cmd/Ctrl+S` stashes a draft after uploads finish. Press it in an empty composer to restore. Uploaded files require the original environment and expire after 24 hours. Choose **Attach again** if needed. Use Up and Down in an empty composer to recall sent prompts.

## Edit an earlier prompt

Choose **Edit from here** on web or desktop. **Revert and keep changes** rewinds the conversation and preserves files. **Revert files too** restores the checkpoint, **discarding your own later edits**. It requires an unshared worktree. Rewind needs provider support and can't undo external actions.

## Android assistant

On Android 10 or later, T3 Code can be your digital assistant. Press the assistant
button in any app to start a thread about what is on the screen.

1. Open **Settings → Assistant** in the app and tap **Choose the digital assistant**.
2. Pick T3 Code. To share the screen, turn on **Use text from screen** and
   **Use screenshot** on the same page.
3. Press the assistant button, or hold the home button.

The panel opens over the current app. Type or tap the microphone, then tap the
send button. To add the message to an existing thread or to pick another
project, tap the title of the panel and search or pick from the list. With more
than one machine, tap the machine icon to pick the machine first. To continue in
the app instead, tap the arrow on top of the panel or drag it up. It opens the
thread, or the new thread screen, with what you typed and attached.

To ask about something in another app, you can also share it: pick **Ask T3 Code**
in the Android share sheet.

Context pills above the text show what goes along: what you shared, the screenshot,
the screen text, text you selected on screen, the page link, and the clipboard. In
**Settings → Assistant → Context pills** you can also turn on your newest photo and your
location. Tap a pill to attach it or leave it out. Hold a pill to read and edit its
text, or to crop or draw on an image. The clipboard, the photo and the location are
left out until you tap them, and password fields are never included. The **+** pill
lists every pill with a check mark to attach or leave it out, and adds photos, a new
photo from the camera, files, your newest photo, or your location.
The screen text pill names what is on screen, such as "Video · YouTube · 6:52",
"Chat · WhatsApp", or "Page · theverge.com". On a Chrome page it holds the whole
page; turn this off with **Settings → Assistant → Whole page in Chrome**. On a video, the
link opens where you were watching. On the home
screen, the screenshot and the screen text are left out until you tap them.

If you close the panel without sending, your text comes back when you open it
again within a minute.

**Settings → Assistant** sets what the panel does: send to a new thread or to the
thread you opened last, open with the keyboard or with the speech dialog, and start
the thread right after you speak. **After sending** closes the panel, opens the
thread, or shows the reply in the panel so you can answer from there. The panel can
also read the first reply aloud. **Edge glow** sets how long the glow around the
screen stays. **Settings → Assistant** also sets the project of new threads.
T3 Code replaces your current assistant while it is selected. To go back, pick the
other assistant on the same Android page.

## Read replies aloud on mobile

Turn on **Read aloud** in **Settings → Voice** to show the speaker next to replies and choose the voice and speed. Tap the speaker next to a reply to hear it, or tap it again to stop. Hold the speaker to hear every new reply in that thread; hold it again to stop. A tinted speaker shows a thread that reads new replies. **Settings → Assistant** stops all threads that read new replies.

Replies are read only while the app or the assistant panel is on screen.

## Commands and skills

Type `/` for commands or `$` for [skills](./tools.md). Use `:skill-name` to insert editable local instructions. Start provider commands at the beginning of a message.

- `/compact` reduces context where supported. `/clear` starts a new session with earlier messages still visible.
- `/fork` starts another thread through the last completed reply. Use [side chats](./thread-sidebar.md#side-chats) for a quick question.
- If a tool change hasn't applied, run **Restart agent session** from the command palette.
- `chat.compactContext` (`mod+alt+shift+c`) runs **Compact context** from the keyboard. While a thread compacts, **Send now** reads **Skip compaction and send**: it stops the compaction and sends the message.

## Goals

With Codex, Claude, and OpenCode 2.2.5+, send `/goal <criteria>` (for example, `/goal all tests in packages/api pass`) so the agent keeps working across turns until the goal is met.

- `/goal` shows the current goal; `/goal clear` removes it.
- Codex and OpenCode support `/goal pause` and `/goal resume` (stopping pauses the goal).
- On Claude, stopping ends the current turn but keeps the goal active for your next message.
- Sending a new goal or `/goal resume` while working interrupts the current turn unless queued; `/goal clear` and `/goal pause` interrupt only when the agent is actively working on the goal.

## Custom models and defaults

Choose a default in **Settings → Threads** on web or desktop. A project's available default takes priority over the environment's. Without either, T3 Code tries your last selection. Add unlisted models in the provider’s **Models** section under **Settings → Providers** except for Antigravity.

Use Tab or Right Arrow to accept a suggested prompt (space on mobile) or Escape to dismiss. Suggestions use your plan. Disable **Settings → Threads → Suggest next prompt** to stop requests.

## Switch providers

When switching providers or resuming a fork without native history, repeat essential constraints and reattach files. The new session gets selected history, prioritizing the original request and recent turns. It can retrieve older messages. Attachments and reasoning traces don't transfer. Set `T3CODE_CONTEXT_HANDOFF_TOKEN_CAP` on the server to change the initial allowance (default 16,000 tokens, range 1,024–64,000).

## Activity log

Expand a step to inspect commands and output or **Open diff**. Under **Settings → Chat → Tool calls in chat** (**Appearance** on mobile), hide successful calls or select **Zen** to hide intermediate messages too. Approvals, questions and errors remain visible.

On web and desktop, **Settings → Chat → Screen reader announcements** reads progress. **Screen reader window title** exposes thread and project names on shared screens.

## Read replies aloud

In **Settings → Voice → Read aloud**, choose a device voice, download a model on the environment or select a paid provider. Cloud voices send reply text through your environment to that provider. Check local model licenses before commercial use. Choose **Read aloud** beside a reply to start or stop, or select text → **Read from here**. For dictation see [Voice input](./voice-input.md).
