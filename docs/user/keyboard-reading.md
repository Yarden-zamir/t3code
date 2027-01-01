# Read, select and cite with the keyboard

Turn on **Settings → Keybindings → Keyboard focus levels** first. Then Escape in the composer moves
into the chat.

The cursor in the chat is a text selection with a size: message, block, sentence or word. A block
is a paragraph, a list item, a table row or a code block. A sentence also splits after a colon that
a space follows; in code it is a line, in a table a cell.

| Key                         | Does                                                                             |
| --------------------------- | -------------------------------------------------------------------------------- |
| Escape                      | One size wider: word, sentence, block, message, the whole chat, then the sidebar |
| Right, Left                 | One size narrower or wider. At word size they move by word                       |
| Up, Down                    | The previous or next piece of the same size, through the whole chat              |
| `shift+up`, `shift+down`    | Move the end of the selection by one piece, across lists and messages            |
| `shift+left`, `shift+right` | Move the end by one word, at any size                                            |
| `alt+up`, `alt+down`        | The previous or next message, past tool calls, at the same size                  |
| Enter, `alt+enter`          | Cite with a note, or at once                                                     |
| Tab, `shift+tab`            | The next or previous link, button or field                                       |
| `mod+down`                  | The latest message. The chat follows new text again                              |
| `mod+up`, `mod+shift+up`    | The start of the last message from the agent, or of your last message            |
| `u`                         | The first message from the agent that came since you last read the chat          |

- Escape in the composer selects the last block of the last message. The next Escape selects that
  message, and the next one the whole chat, where Up and Down scroll. While your draft has a quote,
  Escape goes back to the text that you cited last, unless you went to the latest message since.
- At word size, Up and Down go to the next sentence.
- It is a real selection, so `mod+c` copies it. A selection that you make with the mouse, or a click,
  is where the next key goes on.
- The view follows the end that moves and stays above the composer. A piece that is taller than the
  view turns by pages before the cursor leaves it.
- After a jump to a message, the next key goes on from its first block. The pill at the top of the chat
  makes the same jumps.
- While the find bar is open, Escape closes it first.
- Only replies can be cited. A selection over several replies becomes one quote for each.

Tab shows small numbers on the links and buttons of the selection. Press a number to use one at once,
or Enter for the one with the ring. A number stays with its link or button. If that is gone, the
number does nothing. Escape goes back to the text. A piece that is only one link,
image, section or page needs no Tab: Enter uses it. Right opens a closed section, and Left closes it. A key that you hold down
reads on and opens nothing.

Enter or Tab goes into an HTML page in the chat. There, all keys belong to the page. Escape comes
back out. A page that you clicked into keeps Escape too: click outside it. If the page uses Escape itself, press `shift+escape` or `f6`. In a browser on Windows or
Linux, use `f6`, because the browser keeps `shift+escape`.

A page that opened before you turned the setting on needs the mouse. Open the chat again to enter it
with the keyboard.

In a thread pop-out, the keys for archive and mark unread act on the thread of that window. Snooze and
rename work in the main window only, because their menu and field are there.

Change the keys in **Settings → Keybindings**. The commands start with `timeline.`.
