# Up next

Up next turns the sidebar into one list of the threads that want you, from all your machines. Turn it on in **Settings → General → Sidebar → Up next**. It works on web, desktop and in T3 Nitro on the phone.

The threads that want you are on top. A thread stays there until you decide: reply to it, settle it, snooze it or archive it. Reading it changes nothing.

Pinned threads come first, with a colored line at their left edge and a filled pin. They stay on top until you reply, snooze, settle or archive them. After them come the threads that need an answer, then the ones that woke up, failed or finished. The longest wait is at the top. Everything else is in the groups at the bottom. **Working** and **Waiting** have the threads that are busy, the pinned ones first. **Not in the list** has the threads that your rules leave out, or whose machine is offline.

A thread with a message that you started and did not send is in the list too, until you send or discard it. The key passes it without sending.

## Go through the list

Press the key for **Send and go to the next thread** (`mod+Enter`, or the one you set). It opens the thread with the dashed border. That is the one below the thread you are in, and after the last one the first.

- **A thread asks you something:** answer it, or press the key to leave it. It keeps its place and you meet it again on the next way down.
- **You typed a message or picked an answer:** the key sends it and goes on at once, also from a new thread. It stays in the thread if something there still needs you. If the message cannot be sent, a notice names the thread, and your text waits there.
- **Later** goes on too. The arrow next to it has your snooze times. An approval has no arrow, because it cannot be snoozed.
- **At the end of the list** the key stays. Press it again to start a new thread.

Click any thread to go on from there. Drag threads to put them in another order. Pinned threads stay on top. The order lasts until you reload.

## On the phone

Turn on **Settings → General → Up next** in T3 Nitro. If your machines share settings through kitshn, the phone takes the values from there.

Chats then shows the same list. In a thread, the line above the composer has what you need:

- **The button on the right** goes to the next thread. If you typed a message or picked an answer, it sends that first. You can also swipe the line to the left.
- **Done** settles the thread and goes on.
- **Later** asks when the thread should come back, and goes on.

**Undo** shows for a few seconds after Done and Later. After the last thread you are back in the list. Tap **Caught up** twice to start a new thread.

The normal send button sends and stays in the thread.

## Pick the next thread from a notification

Choose **Make this next** on an in-app notification to finish what you’re doing first. The notification closes and the thread appears below the composer as your next stop. If it’s already in Up next, it moves there without adding a second copy. **Open thread** takes you there right away.

Your pick takes priority over the automatic rules and the current tab. **One tab at a time** still asks before it leaves the tab, whatever you did in it. The choice lasts in this window until you open the thread or reload.

## Tabs

With sidebar tabs on, the names of your tabs are at the top, each with the number of threads that want you. Swipe sideways with two fingers, or click a name. One swipe moves one tab. Keep pushing to go further.

The key stays in the open tab while something waits there. **Tabs in Up next** can also treat all tabs as one list, or ask before it leaves a tab.

Right-click a name to edit, move or delete the tab. Drag a thread onto a name to move it there, or onto the **+** for a new tab.

To work on one tab in peace, right-click its name, choose **Edit tab…** and turn on **Mute other tabs**. While that tab is open, notifications from other tabs wait without a sound. They show when you go to another tab, and hide again when you come back.

## Change many threads at once

Right-click a group, such as **Snoozed** or **Settled**. You can snooze, wake, settle or archive them, or send a skill to all of them. The name of a tab has similar actions for its threads that are not snoozed or settled. Archiving and sending a skill ask first.

Settle and archive leave a thread alone that works, asks something, or goes on by itself after a usage limit. The same goes for one with a message in its queue, also one that Stop held back, or with a program in its terminal. A terminal with a custom shell counts as one, because T3 Code cannot see whether something runs in it. So does one whose shell started a command and never said that it ended: close or restart that terminal to include the thread. The machine of the thread looks again right before the change, so work that started on another device goes on. A machine that is offline, or that has an older T3 Code, cannot look, so its threads stay too.

At the end T3 Code names the threads that it left and says why. T3 Code waits up to 60 seconds for an answer. A machine that gives none is not asked again, and T3 Code names the threads that may still change, also after an Undo.

**Undo** is there from the start. It takes back the whole action and stops the rest. It leaves a thread alone that changed again since, for example on another machine. A thread that you change on its own meanwhile has its own Undo.

You can close the sidebar meanwhile. A search in it stops the rest of the action, because T3 Code then no longer knows which threads are in the group.

## Rules

To change which threads want you, choose **Rules of Up next** in the menu of a tab, or open the settings. Turn off **Pinned threads first** in the settings to sort pinned threads like all others.

If you prefer that opening a thread takes it off the list, turn off **Threads wait until you decide** in the settings. Read and unread then work as before.
