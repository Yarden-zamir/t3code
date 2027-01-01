import { isElementOfAnyWindow, isHTMLElementOfAnyWindow } from "../../../lib/ownerWindow";
import { isEditableFocused } from "../../../lib/editableFocus";
import { captureReplySelection } from "../../../lib/forkReplySelection";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../../chat/composerFocusRedirect";
import { postMessageFrom } from "../../files/BrowserDocumentFrame";
import { focusLevelOf, isTimelineOfComposer } from "../focusLevels";
import { setCursorSelection } from "./cursorSelection";
import { canEnterPage, enterPage, forgetPage, isEnteredPage } from "./enteredPage";
import {
  extendSelection,
  findMark,
  headSpan,
  isWholeSelection,
  markPoint,
  OBJECT,
  moveMessage,
  moveSelection,
  narrowSelection,
  nearestMessage,
  nextThing,
  onlyThing,
  pieceAt,
  type ReadingChat,
  type ReadingDirection,
  type ReadingMark,
  type ReadingPoint,
  type ReadingSelection,
  type ReadingSize,
  type ReadingStep,
  type ReadingThing,
  type ReadingThingRef,
  scrollThrough,
  scrollToShow,
  selectAround,
  selectionFrom,
  selectionEnds,
  selectPiece,
  snapSelection,
  thingsIn,
  widenSelection,
} from "./readingCursor";
import { makeReadingMarks } from "./readingMarks";
import {
  type DomMessage,
  isUsable,
  offsetAt,
  pointAt,
  readMessage,
  spanRange,
} from "./readMessage";
import { CONTEXT_PX, makeScroller, scrollInside, visibleArea } from "./readingView";

export interface ReadingRow {
  readonly id: string;
  readonly kind?: string;
  readonly message?: { readonly id: string; readonly text?: string };
}

export interface ReadingHost {
  readonly viewport: HTMLElement;
  /** The chat, also when it is opened again. */
  readonly threadKey: string;
  /** Covers the viewport and does not scroll. The ring and the numbers go in it. */
  readonly layer: HTMLElement;
  readonly scroller: () => HTMLElement | null;
  readonly rows: () => ReadonlyArray<ReadingRow>;
  /** Scrolls the virtual list so that it mounts a row. */
  readonly mountRow: (index: number) => void;
  /** Stops the automatic scroll to the newest text. */
  readonly stopFollowing: () => void;
  /** How to get out of an inline page while the focus is in it, or why no key goes in. */
  readonly pageHint: (entered: boolean) => string;
  /** Tells a screen reader what the cursor is on. */
  readonly announce: (text: string) => void;
}

/** Rows that belong to the message above them: its buttons, and the sign that a turn runs. */
const ATTACHED_KINDS = new Set(["assistant-meta", "working"]);
/** What counts as a message, as opposed to tool calls and dividers. */
const MESSAGE_KINDS = new Set([
  "message",
  "sent-message",
  "proposed-plan",
  "html-render",
  "mcp-app",
]);
const SOURCE_SELECTOR = "[data-assistant-citation-source]";
const ROW_SELECTOR = "[data-timeline-row-id]";
const CONTROL_SELECTOR =
  "a, button, input, select, textarea, summary, iframe, audio, video, [role], [contenteditable]";
/** Controls that use the arrow keys themselves. */
const ARROW_USERS =
  "input, select, textarea, audio, video, iframe, [contenteditable], [role='slider'], [role='radio'], [role='tab'], [role='menuitem'], [role='option'], [role='textbox'], [role='toolbar'] [aria-haspopup]";
const PROMPT_SELECTOR = "[data-assistant-selection-menu]";
const CITE_SELECTOR = "[data-assistant-cite-action]";
/** For everything that one key has to mount. */
const MOUNT_FRAMES = 90;
const QUEUED_KEYS = 8;
const ANNOUNCED_LENGTH = 400;
/** Longer than the pause between two repeats of a held key. */
const ANNOUNCE_AFTER_MS = 150;
/** What makes a link or button appear, or stop working, without a new element. */
const USABLE_ATTRIBUTES = ["disabled", "aria-disabled", "hidden", "inert"];

interface Place {
  readonly selection: ReadingSelection;
  /** Both ends with the text around them, and the order of the messages then. */
  readonly anchor: ReadingMark;
  readonly head: ReadingMark;
  readonly ids: ReadonlyArray<string>;
  /** Grows with its text while a reply streams, because it is made of whole pieces. */
  readonly whole: boolean;
}

interface Chat extends ReadingChat {
  readonly read: (id: string) => DomMessage | null;
}

type Reveal = "piece-start" | "piece-end" | "head" | "none";

/** Where the last quote of each chat came from. It outlives the controller: the draft does too. */
const quotedPlaces = new Map<string, Place>();

export type ReadingController = ReturnType<typeof makeReadingController>;

export function makeReadingController(host: ReadingHost) {
  const { viewport } = host;
  const { ownerDocument: document } = viewport;
  const view = document.defaultView ?? window;
  const marks = makeReadingMarks(host.layer);
  const scrolling = makeScroller(view);

  /** Null: the cursor was not used in this chat yet. */
  let place: Place | null = null;
  /** The whole chat: nothing is selected, and the arrows scroll. */
  let wholeChat = true;
  /**
   * The digits act while the numbers show. A number stays with its element: when that is gone the
   * number does nothing, and an element that comes later gets the next one.
   */
  let numbered: ReadonlyArray<HTMLElement | null> | null = null;
  /** The browser selection as this module set it. */
  let applied: Pick<Selection, "anchorNode" | "anchorOffset" | "focusNode" | "focusOffset"> | null =
    null;
  let pointed = false;
  let usedFromText: HTMLElement | null = null;
  /** The focus moves by this module, which draws afterwards itself. */
  let focusing = false;
  let announcing: number | undefined;
  let disposed = false;
  /** The key that waits for a message to mount. The keys after it wait too. */
  let running: { frames: number } | null = null;
  let queue: Array<() => void> = [];
  /** The browser selection only keeps rows mounted. */
  let pinned = false;

  // ── Reading the chat ─────────────────────────────────────────────────────

  let idsOf: {
    readonly rows: ReadonlyArray<ReadingRow>;
    readonly ids: ReadonlyArray<string>;
    readonly messages: ReadonlySet<string>;
    readonly lastMessage: string | undefined;
  } | null = null;
  const readIds = () => {
    const rows = host.rows();
    if (idsOf?.rows !== rows) {
      const own = rows.filter((row) => !row.kind || !ATTACHED_KINDS.has(row.kind));
      const messages = own.filter((row) => !row.kind || MESSAGE_KINDS.has(row.kind));
      idsOf = {
        rows,
        ids: own.map((row) => row.id),
        messages: new Set(messages.map((row) => row.id)),
        lastMessage: messages.at(-1)?.id,
      };
    }
    return idsOf;
  };
  const rowElement = (id: string) =>
    viewport.querySelector<HTMLElement>(`[data-timeline-row-id="${CSS.escape(id)}"]`);
  /** The rows of a message: its own, and the one with its buttons. Empty while it is not mounted. */
  const rowsOf = (id: string): ReadonlyArray<HTMLElement> => {
    const row = rowElement(id);
    if (!row) return [];
    const rows = host.rows();
    const next = rows[rows.findIndex((candidate) => candidate.id === id) + 1];
    const attached = next?.kind === "assistant-meta" ? rowElement(next.id) : null;
    return attached ? [row, attached] : [row];
  };
  /** Reads each message at most once. Make a new one for each key: the DOM changes in between. */
  const readChat = (): Chat => {
    const known = new Map<string, DomMessage>();
    const { ids } = readIds();
    return {
      ids,
      read: (id) => {
        const cached = known.get(id);
        if (cached) return cached;
        const rows = rowsOf(id);
        if (rows.length === 0) return null;
        const message = readMessage(rows);
        known.set(id, message);
        return message;
      },
    };
  };

  /** The place as the chat is now. A message that is not mounted comes back as `missing`. */
  const resolve = (chat: Chat, from: Place): ReadingStep<ReadingSelection> => {
    const { selection } = from;
    const headId = nearestMessage(from.ids, chat.ids, selection.head.id);
    if (headId === null) return null;
    const message = chat.read(headId);
    if (!message) return { missing: headId };
    if (headId !== selection.head.id) {
      const piece = pieceAt(message, selection.size, 0);
      return piece && { at: selectPiece(headId, selection.size, piece) };
    }
    const head = { id: headId, offset: findMark(message, from.head) };
    let { anchor } = selection;
    if (chat.ids.includes(anchor.id)) {
      const other = chat.read(anchor.id);
      if (!other) return { missing: anchor.id };
      anchor = { id: anchor.id, offset: findMark(other, from.anchor) };
    } else {
      anchor = head;
    }
    const { within } = selection;
    const found: ReadingSelection = {
      size: selection.size,
      anchor,
      head,
      ...(within ? { within } : {}),
    };
    const lost = anchor.id === head.id && anchor.offset === head.offset;
    return { at: ((from.whole || lost) && snapSelection(chat, found)) || found };
  };

  // ── Showing the selection ────────────────────────────────────────────────

  const isRowPart = (element: Element | null) =>
    element !== null && viewport.contains(element) && element.closest(ROW_SELECTOR) !== null;
  /** The link, button or field in the chat that has the focus. */
  const focusedControl = (): HTMLElement | null => {
    const { activeElement: element } = document;
    return isHTMLElementOfAnyWindow(element) &&
      isRowPart(element) &&
      !element.matches(SOURCE_SELECTOR) &&
      element.matches(CONTROL_SELECTOR)
      ? element
      : null;
  };
  /** The focus is on the text of this chat, not on a control in it. */
  const inText = () => {
    const { activeElement: element } = document;
    return (
      element !== null &&
      (element === host.scroller() || (isRowPart(element) && focusedControl() === null))
    );
  };
  const isActive = () =>
    (inText() || focusedControl() !== null) &&
    document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) === null;

  const observer = new MutationObserver(() => repaint());
  /** Also tells of a style that hides a numbered thing, and does nothing while all of them show. */
  const hiding = new view.IntersectionObserver(() => {
    if (numbered?.some((element) => element && !isUsable(element))) repaint();
  });
  /** Only the messages at both ends, or all of them with numbers, and only while the cursor shows. */
  const observe = (chat: Chat, selection: ReadingSelection) => {
    observer.disconnect();
    hiding.disconnect();
    for (const element of numbered ?? []) if (element) hiding.observe(element);
    const [first, last] = selectionEnds(chat, selection);
    const ids = numbered
      ? chat.ids.slice(chat.ids.indexOf(first.id), chat.ids.indexOf(last.id) + 1)
      : new Set([first.id, last.id]);
    for (const id of ids) {
      for (const row of rowsOf(id)) {
        observer.observe(row, {
          childList: true,
          characterData: true,
          subtree: true,
          attributeFilter: USABLE_ATTRIBUTES,
        });
      }
    }
  };

  const elementsIn = (chat: Chat, selection: ReadingSelection) =>
    thingsIn(chat, selection).flatMap(({ id, index }) => chat.read(id)?.elements[index] ?? []);
  const renumber = (chat: Chat, selection: ReadingSelection) => {
    if (!numbered) return;
    const things = elementsIn(chat, selection);
    const kept = numbered.map((element) => (element && things.includes(element) ? element : null));
    numbered = [...kept, ...things.filter((element) => !kept.includes(element))].slice(0, 9);
  };

  const snapshot = ({ anchorNode, anchorOffset, focusNode, focusOffset }: Selection) => ({
    anchorNode,
    anchorOffset,
    focusNode,
    focusOffset,
  });
  const isApplied = (live: Selection) =>
    applied !== null &&
    live.anchorNode === applied.anchorNode &&
    live.anchorOffset === applied.anchorOffset &&
    live.focusNode === applied.focusNode &&
    live.focusOffset === applied.focusOffset;

  const selectInBrowser = (chat: Chat, selection: ReadingSelection) => {
    const [first] = selectionEnds(chat, selection);
    const forward = first === selection.anchor;
    const anchorMessage = chat.read(selection.anchor.id);
    const headMessage = chat.read(selection.head.id);
    const anchor =
      anchorMessage && pointAt(anchorMessage, selection.anchor.offset, forward ? "start" : "end");
    const head =
      headMessage && pointAt(headMessage, selection.head.offset, forward ? "end" : "start");
    const live = document.getSelection();
    if (!live || !anchor || !head) return;
    // The browser paints a selected page grey, and there is no text of it to copy.
    if (isPage(chat, selection)) live.removeAllRanges();
    else if (
      live.anchorNode !== anchor.node ||
      live.anchorOffset !== anchor.offset ||
      live.focusNode !== head.node ||
      live.focusOffset !== head.offset
    ) {
      live.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
    }
    applied = snapshot(live);
    pointed = false;
    setCursorSelection(document);
    host.scroller()?.toggleAttribute("data-reading-cursor", true);
  };

  /** The image, page or closed section at the head: a block that has nothing smaller. */
  const solidOf = (chat: Chat, selection: ReadingSelection) => {
    const span = headSpan(chat, selection);
    const message = span && chat.read(span.id);
    const index = message?.blocks.findIndex(
      ({ start, end }) => start <= span!.piece.start && end >= span!.piece.end,
    );
    const element = message?.solids[index ?? -1];
    return element ? { element, block: message!.blocks[index!]! } : null;
  };
  /** An inline page, also as a whole message when there is nothing beside it. */
  const isPage = (chat: Chat, selection: ReadingSelection) => {
    const { anchor, head } = selection;
    const solid = anchor.id === head.id ? solidOf(chat, selection) : null;
    return (
      solid?.element.localName === "iframe" &&
      anchor.offset >= solid.block.start &&
      anchor.offset <= solid.block.end
    );
  };

  /** Shows the buttons of these rows, which otherwise show under the pointer only. */
  const showButtonsOf = (elements: ReadonlyArray<Element | null>) => {
    const rows = new Set(elements.map((element) => element?.closest(ROW_SELECTOR) ?? null));
    for (const row of viewport.querySelectorAll("[data-reading-numbers]")) {
      if (!rows.has(row)) row.removeAttribute("data-reading-numbers");
    }
    for (const row of rows) row?.toggleAttribute("data-reading-numbers", true);
  };
  /** Marks what the selection cannot show: a whole message, a page, an image, a closed section. */
  const drawMarks = (chat: Chat, selection: ReadingSelection) => {
    const control = focusedControl();
    const { head, size } = selection;
    let ring: Element | null = control;
    if (!ring && size === "message" && selection.anchor.id === head.id) {
      const row = rowElement(head.id);
      ring = row?.querySelector(`${SOURCE_SELECTOR}, [data-user-message-bubble]`) ?? row;
    }
    ring ??= solidOf(chat, selection)?.element ?? null;
    renumber(chat, selection);
    const entered = control !== null && isEnteredPage(control);
    const closed = !control && ring?.localName === "iframe" && !canEnterPage(ring);
    const hint = entered || closed ? host.pageHint(entered) : null;
    marks.show({ ring, numbered: numbered ?? [], hint });
    showButtonsOf(numbered ?? []);
  };

  const pieceRect = (chat: Chat, selection: ReadingSelection) => {
    const span = headSpan(chat, selection);
    const message = span && chat.read(span.id);
    const range = message && spanRange(message, span.piece);
    if (!span || !range) return null;
    const { commonAncestorContainer: common } = range;
    const element = isElementOfAnyWindow(common) ? common : common.parentElement;
    return { range, edge: span.edge, rect: range.getBoundingClientRect(), element };
  };

  const reveal = (chat: Chat, selection: ReadingSelection, how: Reveal) => {
    const scroller = host.scroller();
    if (how === "none" || !scroller) return;
    const first = pieceRect(chat, selection);
    if (!first) return;
    const edge = how === "piece-start" ? "start" : how === "piece-end" ? "end" : first.edge;
    scrollInside(first.range, edge, scroller);
    scrolling.follow(scroller, () => {
      if (disposed || !first.range.startContainer.isConnected) return 0;
      const area = visibleArea(scroller, first.element);
      return scrollToShow(
        area,
        first.range.getBoundingClientRect(),
        edge,
        CONTEXT_PX,
        how !== "head",
      );
    });
  };

  /** Of a held key, only the last stop is said. */
  const say = (text: string) => {
    view.clearTimeout(announcing);
    announcing = view.setTimeout(() => host.announce(text), ANNOUNCE_AFTER_MS);
  };
  /** The piece at the end that moved. A focused control announces itself. */
  const announce = (chat: Chat, selection: ReadingSelection) => {
    const span = focusedControl() ? null : headSpan(chat, selection);
    const message = span && chat.read(span.id);
    if (!message) return say("");
    const { start, end } = span.piece;
    const solid = solidOf(chat, selection)?.element;
    const label = solid?.getAttribute("aria-label") ?? solid?.getAttribute("title") ?? "";
    const text = message.text.slice(start, Math.min(end, start + ANNOUNCED_LENGTH));
    say(text.replaceAll(OBJECT, label).trim());
  };

  /** Null while a message at one of its ends is not mounted. */
  const placeOf = (chat: Chat, selection: ReadingSelection): Place | null => {
    const anchorMessage = chat.read(selection.anchor.id);
    const headMessage = chat.read(selection.head.id);
    return (
      anchorMessage &&
      headMessage && {
        selection,
        anchor: markPoint(anchorMessage, selection.anchor),
        head: markPoint(headMessage, selection.head),
        ids: chat.ids,
        whole: isWholeSelection(chat, selection),
      }
    );
  };
  /** `moved`: by the user. Otherwise the chat changed around the same selection. */
  const show = (chat: Chat, selection: ReadingSelection, how: Reveal, moved = true) => {
    const next = placeOf(chat, selection);
    if (!next) return;
    place = next;
    wholeChat = false;
    selectInBrowser(chat, selection);
    drawMarks(chat, selection);
    observe(chat, selection);
    if (moved) announce(chat, selection);
    if (how !== "none") host.stopFollowing();
    reveal(chat, selection, how);
  };

  /** After a render replaced the text, the browser lost its selection. The place is still known. */
  function repaint() {
    if (!place || wholeChat || disposed) return;
    const chat = readChat();
    const found = resolve(chat, place);
    if (found && "at" in found) show(chat, found.at, "none", false);
  }

  const hide = () => {
    observer.disconnect();
    hiding.disconnect();
    marks.show(null);
    showButtonsOf([]);
    applied = null;
    setCursorSelection(null);
    host.scroller()?.removeAttribute("data-reading-cursor");
  };

  const focusText = () => {
    const scroller = host.scroller();
    if (scroller && document.activeElement !== scroller) scroller.focus({ preventScroll: true });
  };

  const showWholeChat = () => {
    cancel();
    say("");
    wholeChat = true;
    numbered = null;
    hide();
    document.getSelection()?.removeAllRanges();
  };

  // ── Where a key starts from ──────────────────────────────────────────────

  /** A selection that the mouse or another tool made since the cursor last moved. */
  const foreignSelection = (chat: Chat): ReadingSelection | null => {
    const live = document.getSelection();
    if (!live || live.rangeCount !== 1 || !live.anchorNode || !live.focusNode) return null;
    if (isApplied(live)) return null;
    if (live.isCollapsed && !pointed) return null;
    const range = live.getRangeAt(0);
    if (!range.intersectsNode(viewport)) return null;
    const forward =
      live.anchorNode === range.startContainer && live.anchorOffset === range.startOffset;
    return selectionOf(chat, range, forward);
  };
  const selectionOf = (chat: Chat, range: Range, forward: boolean): ReadingSelection | null => {
    const read = (node: Node, offset: number, edge: "start" | "end") => {
      const element = isElementOfAnyWindow(node) ? node : node.parentElement;
      const row =
        element && viewport.contains(element) ? element.closest<HTMLElement>(ROW_SELECTOR) : null;
      const id = row?.dataset.timelineRowId;
      const message = id !== undefined && chat.ids.includes(id) ? chat.read(id) : null;
      if (id && message) return { id, offset: offsetAt(message, { node, offset }, edge) };
      // A drag easily ends beside the text, or outside the chat: it takes what it passed.
      const passed = [...viewport.querySelectorAll<HTMLElement>(ROW_SELECTOR)].filter(
        (candidate) =>
          range.intersectsNode(candidate) && chat.ids.includes(candidate.dataset.timelineRowId!),
      );
      const last = (edge === "start" ? passed[0] : passed.at(-1))?.dataset.timelineRowId;
      const text = last === undefined ? undefined : chat.read(last)?.text;
      if (last === undefined || text === undefined) return null;
      return { id: last, offset: edge === "start" ? 0 : text.length };
    };
    const start = read(range.startContainer, range.startOffset, "start");
    const end = range.collapsed ? start : read(range.endContainer, range.endOffset, "end");
    if (!start || !end) return null;
    if (range.collapsed) return { size: "block", anchor: start, head: start };
    return selectionFrom(chat, forward ? start : end, forward ? end : start);
  };

  /** The selection that a key acts on. */
  const current = (chat: Chat): ReadingStep<ReadingSelection> => {
    const foreign = foreignSelection(chat);
    if (foreign) return { at: foreign };
    return place && !wholeChat ? resolve(chat, place) : null;
  };
  /** A click that has not selected anything. */
  const isFresh = ({ anchor, head }: ReadingSelection) =>
    anchor.id === head.id && anchor.offset === head.offset;
  const selected = (chat: Chat): ReadingSelection | null => {
    const from = current(chat);
    return from && "at" in from && !isFresh(from.at) ? from.at : null;
  };

  /**
   * From the whole chat into a message: the one the cursor left if it is still on screen, else the
   * one that takes the most of it.
   */
  const enterMessage = (chat: Chat): ReadingSelection | null => {
    const scroller = host.scroller();
    if (!scroller) return null;
    const area = visibleArea(scroller);
    const shown = (id: string) => {
      const rect = rowElement(id)?.getBoundingClientRect();
      return rect ? Math.min(rect.bottom, area.bottom) - Math.max(rect.top, area.top) : 0;
    };
    const left = place && resolve(chat, place);
    const back = left && "at" in left && shown(left.at.head.id) > 0 ? left.at : null;
    let id = back?.head.id;
    if (id === undefined) {
      let most = 0;
      for (const row of viewport.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
        const other = row.dataset.timelineRowId!;
        if (!chat.ids.includes(other) || shown(other) <= most) continue;
        id = other;
        most = shown(other);
      }
    }
    const message = id === undefined ? null : chat.read(id);
    const piece = message && pieceAt(message, "message", 0);
    if (id === undefined || !piece) return null;
    // The next narrower key goes to what the reader sees, not to the start of a long message.
    const seen = message.blocks.find((block) => {
      const range = spanRange(message, block);
      return range !== null && range.getBoundingClientRect().top >= area.top;
    });
    const { start } = seen ?? message.blocks.at(-1)!;
    return { ...selectPiece(id, "message", piece), within: back?.within ?? { id, offset: start } };
  };

  // ── Running keys ─────────────────────────────────────────────────────────

  /** Ends what waits for a message to mount. */
  const cancel = () => {
    running = null;
    queue = [];
    const live = document.getSelection();
    if (pinned && live && isApplied(live)) live.removeAllRanges();
    pinned = false;
  };
  /**
   * The list keeps the rows of a selection mounted, but a place to come back to has no selection
   * yet. So the end that is there gets one, before the list scrolls to the other end.
   */
  const pin = (missing: string) => {
    const { head, anchor } = place?.selection ?? {};
    const other = missing === anchor?.id ? head : missing === head?.id ? anchor : undefined;
    const row = other && other.id !== missing ? rowElement(other.id) : null;
    const live = document.getSelection();
    if (!row || !live?.isCollapsed) return;
    live.selectAllChildren(row);
    applied = snapshot(live);
    pinned = true;
  };
  /** Runs a step, and mounts the messages that it needs first, all within one budget of frames. */
  const run = (step: () => string | null, operation = { frames: MOUNT_FRAMES }) => {
    const missing = step();
    const index = missing === null ? -1 : host.rows().findIndex((row) => row.id === missing);
    if (missing === null || index < 0) return;
    running = operation;
    host.stopFollowing();
    focusText();
    pin(missing);
    let asked = false;
    const wait = () => {
      if (running !== operation) return;
      operation.frames -= 1;
      // The user went elsewhere, or the list does not get there.
      if (operation.frames <= 0 || !isActive()) return cancel();
      // A frame later, so that the list knows what is selected.
      if (!asked) host.mountRow(index);
      asked = true;
      if (!rowElement(missing)?.getBoundingClientRect().height) {
        view.requestAnimationFrame(wait);
        return;
      }
      running = null;
      run(step, operation);
      if (running !== null) return;
      pinned = false;
      const waiting = queue;
      queue = [];
      for (const key of waiting) key();
    };
    if (pinned) view.requestAnimationFrame(wait);
    else wait();
  };
  /** Runs a key of this chat, or lets it wait behind the one that mounts a message. */
  const command = (key: () => boolean, movesText = false): boolean => {
    if (!isActive() || (movesText && usesArrows())) return false;
    if (running) {
      if (queue.length < QUEUED_KEYS) queue.push(() => void command(key, movesText));
      return true;
    }
    adoptControl();
    return key();
  };

  const change = (
    compute: (chat: Chat, selection: ReadingSelection) => ReadingStep<ReadingSelection>,
    how: Reveal,
  ) => {
    run(() => {
      const chat = readChat();
      const from = current(chat);
      if (!from) return null;
      if ("missing" in from) return from.missing;
      const next = compute(chat, from.at);
      if (!next) return null;
      if ("missing" in next) return next.missing;
      numbered = null;
      focusText();
      show(chat, next.at, how);
      return null;
    });
  };

  const at = (selection: ReadingSelection | null): ReadingStep<ReadingSelection> =>
    selection && { at: selection };
  /** Selects the piece at a click, before a key moves from it. */
  const settle = (chat: Chat, selection: ReadingSelection, size: ReadingSize) => {
    const message = chat.read(selection.head.id);
    const piece = message && pieceAt(message, size, selection.head.offset);
    return piece ? selectPiece(selection.head.id, size, piece) : null;
  };
  /** The focus goes to a control in the chat, or a key there acts from the control. */
  const adoptControl = () => {
    usedFromText = null;
    const control = focusedControl();
    if (!control) return;
    const chat = readChat();
    const ref = findThing(chat, control);
    if (!ref) return;
    const known = place && !wholeChat ? resolve(chat, place) : null;
    const selection = known && "at" in known ? known.at : null;
    if (selection && elementsIn(chat, selection).includes(control)) return;
    const around = selectAround(chat, selection?.size ?? "block", ref);
    if (around) show(chat, around, "none");
  };
  const findThing = (chat: Chat, element: Element): ReadingThingRef | null => {
    const row = element.closest<HTMLElement>(ROW_SELECTOR);
    const rows = host.rows();
    let position = rows.findIndex((candidate) => candidate.id === row?.dataset.timelineRowId);
    while (position > 0 && rows[position]?.kind === "assistant-meta") position -= 1;
    const id = rows[position]?.id;
    const index =
      id === undefined
        ? -1
        : (chat.read(id)?.elements ?? []).findIndex((candidate) => candidate === element);
    return id !== undefined && index >= 0 ? { id, index } : null;
  };

  const usesArrows = () => focusedControl()?.matches(ARROW_USERS) === true;

  const page = (direction: ReadingDirection, atOnce: boolean): boolean => {
    const chat = readChat();
    const selection = selected(chat);
    const scroller = host.scroller();
    if (!scroller || !selection || selection.size === "word") return false;
    const piece = pieceRect(chat, selection);
    if (!piece) return false;
    const area = visibleArea(scroller, piece.element);
    const distance = scrollThrough(area, piece.rect, direction, CONTEXT_PX);
    if (distance === null) return false;
    focusText();
    host.stopFollowing();
    scrolling.glide(scroller, distance, atOnce);
    return true;
  };

  /** Left and Right go by words already, so at that size Up and Down go by sentences. */
  const moveVertically = (
    chat: Chat,
    selection: ReadingSelection,
    direction: ReadingDirection,
  ): ReadingStep<ReadingSelection> => {
    if (selection.size !== "word") return moveSelection(chat, selection, direction);
    const next = moveSelection(chat, { ...selection, size: "sentence" }, direction);
    if (!next || "missing" in next) return next;
    const { id, offset } = next.at.anchor;
    const word = pieceAt(chat.read(id)!, "word", offset);
    return word && { at: selectPiece(id, "word", word) };
  };

  const move = (direction: ReadingDirection, repeat: boolean) => () => {
    scrolling.settle();
    const chat = readChat();
    // In the whole chat the arrows scroll, as in any page.
    if (wholeChat && !foreignSelection(chat)) return false;
    if (page(direction, repeat)) return true;
    change(
      (now, selection) =>
        isFresh(selection)
          ? at(settle(now, selection, "block"))
          : (moveVertically(now, selection, direction) ?? toEdge(direction)),
      direction === 1 ? "piece-start" : "piece-end",
    );
    return true;
  };

  /** Past the last piece, the rest of the chat comes into view: the buttons, the newest status. */
  const toEdge = (direction: ReadingDirection) => {
    const scroller = host.scroller();
    if (scroller) scroller.scrollTop = direction === 1 ? scroller.scrollHeight : 0;
    return null;
  };

  /** Enters a message first when the whole chat is the place. */
  const withMessage = (then: () => void) => {
    const chat = readChat();
    if (!wholeChat || foreignSelection(chat)) return then();
    const message = enterMessage(chat);
    if (!message) return;
    focusText();
    show(chat, message, "none");
  };

  const extend = (direction: ReadingDirection, unit?: ReadingSize) => () => {
    withMessage(() =>
      change(
        (chat, selection) =>
          extendSelection(
            chat,
            selection,
            direction,
            unit ?? (selection.size === "word" ? "sentence" : selection.size),
          ),
        "head",
      ),
    );
    return true;
  };

  const isOpen = (section: Element) =>
    section.localName === "summary"
      ? section.parentElement?.hasAttribute("open") === true
      : section.getAttribute("aria-expanded") === "true";

  const enterFrame = (frame: HTMLIFrameElement) => {
    const post = (message: unknown) =>
      frame.contentWindow && postMessageFrom(view, frame.contentWindow, message);
    enterPage(frame, post, onLeavePage);
    frame.focus({ preventScroll: true });
    frame.contentWindow?.focus();
  };
  const use = (element: HTMLElement) => {
    if (element.localName === "iframe") enterFrame(element as HTMLIFrameElement);
    else if (element.matches("input:not([type='checkbox'], [type='radio']), select, textarea")) {
      element.focus({ preventScroll: true });
    } else element.click();
  };

  /**
   * Uses what the selection is made of. The thing has the focus while it runs, so that a dialog it
   * opens gives the focus back to it, and from there it goes to the text again.
   */
  const openFromText = (element: HTMLElement) => {
    if (element.localName === "iframe") return use(element);
    const thing = focusThing(element);
    usedFromText = thing;
    use(thing);
    view.requestAnimationFrame(() =>
      view.requestAnimationFrame(() => {
        if (!disposed && document.activeElement === thing) backToText();
      }),
    );
  };
  /** Some headers swap their element for a real one as they get the focus. */
  const focusThing = (element: HTMLElement): HTMLElement => {
    focusing = true;
    if (element.localName === "iframe") enterFrame(element as HTMLIFrameElement);
    else element.focus({ preventScroll: true });
    focusing = false;
    return element.isConnected ? element : (focusedControl() ?? element);
  };
  const backToText = () => {
    focusText();
    repaint();
  };

  /** One size wider. False when the chat itself is the place. */
  const widen = (): boolean => {
    if (focusedControl() || numbered) {
      numbered = null;
      focusText();
      repaint();
      return true;
    }
    const chat = readChat();
    const from = current(chat);
    if (!from) return false;
    const wide =
      "missing" in from
        ? null
        : isFresh(from.at)
          ? settle(chat, from.at, "block")
          : widenSelection(chat, from.at);
    if (wide) {
      focusText();
      show(chat, wide, "none");
    } else showWholeChat();
    return true;
  };
  /** Uses the one section, page, link or button that the selection is made of. */
  const openSelected = (
    when: (kind: ReadingThing["kind"], element: HTMLElement) => boolean = () => true,
  ): boolean => {
    const chat = readChat();
    const selection = selected(chat);
    const only = selection && onlyThing(chat, selection);
    const message = only && chat.read(only.id);
    const element = message?.elements[only!.index];
    if (!element || !when(message!.things[only!.index]!.kind, element)) return false;
    openFromText(element);
    return true;
  };

  /** A digit uses the thing with that number at once, as long as it still is what the user saw. */
  const pressNumber = (number: number): boolean => {
    if (!numbered || number > numbered.length) return false;
    const element = numbered[number - 1];
    const chat = readChat();
    const selection = running ? null : selected(chat);
    if (!element || !selection || !isUsable(element)) return true;
    if (!elementsIn(chat, selection).includes(element)) return true;
    const thing = focusThing(element);
    // The ring goes along with the focus.
    repaint();
    use(thing);
    return true;
  };

  const controller = {
    isActive,
    command,
    /** A key that acts before any command. Text goes to the field that has the focus. */
    takesKey: (event: KeyboardEvent): boolean => {
      if (!isActive() || isEditableFocused(event.target)) return false;
      // A held key would press a button again and again.
      if (event.repeat && (event.key === "Enter" || event.key === " ") && focusedControl())
        return true;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
      if (!/^[1-9]$/.test(event.key)) return false;
      return event.repeat ? numbered !== null : pressNumber(Number(event.key));
    },
    /** The message to copy the link of, also while the command palette has the focus. */
    messageRow: (): ReadingRow | undefined => {
      const clicked = inText() ? foreignSelection(readChat()) : null;
      const selection = clicked ?? (wholeChat ? null : place?.selection);
      return host.rows().find((row) => row.id === selection?.head.id);
    },
    /** Up and Down. */
    move: (direction: ReadingDirection, repeat: boolean) => command(move(direction, repeat), true),
    /** With `unit`, the end moves by that and not by the size of the selection. */
    extend: (direction: ReadingDirection, unit?: ReadingSize) =>
      command(extend(direction, unit), true),
    message: (direction: ReadingDirection) =>
      command(() => {
        const isMessage = (id: string) => readIds().messages.has(id);
        withMessage(() =>
          change(
            (chat, selection) => moveMessage(chat, selection, direction, isMessage),
            "piece-start",
          ),
        );
        return true;
      }, true),
    /** A held key reads on: it opens nothing. */
    narrower: (repeat: boolean) =>
      command(() => {
        const opened =
          !repeat &&
          openSelected((kind, element) =>
            kind === "section" ? !isOpen(element) : kind === "page",
          );
        if (opened) return true;
        withMessage(() =>
          change((now, from) => {
            if (isFresh(from)) return at(settle(now, from, "sentence"));
            const narrow = from.size === "word" ? null : narrowSelection(now, from);
            return narrow ? at(narrow) : moveSelection(now, from, 1);
          }, "piece-start"),
        );
        return true;
      }, true),
    wider: (repeat: boolean) =>
      command(() => {
        if (!repeat && openSelected((kind, element) => kind === "section" && isOpen(element)))
          return true;
        if (selected(readChat())?.size !== "word") return widen();
        change((now, from) => moveSelection(now, from, -1), "piece-start");
        return true;
      }, true),
    leave: () => command(widen),
    /** A jump put this message at the top. Its first block is selected if the chat has the focus. */
    startAt: (id: string) => {
      cancel();
      scrolling.settle();
      const active = isActive();
      const chat = readChat();
      const block = active ? chat.read(id)?.blocks[0] : undefined;
      if (block) {
        numbered = null;
        focusText();
        show(chat, selectPiece(id, "block", block), "none");
      } else if (active) showWholeChat();
      else {
        wholeChat = true;
        numbered = null;
        hide();
      }
    },
    /** From the composer: the last quote while the draft has one, else the end of the chat. */
    enter: (hasQuote: boolean): boolean => {
      const { lastMessage } = readIds();
      if (lastMessage === undefined) return false;
      if (!hasQuote) quotedPlaces.delete(host.threadKey);
      const quoted = quotedPlaces.get(host.threadKey);
      // In a folded turn the message is gone from the list, and its neighbor was not cited.
      const isThere = ({ id }: ReadingPoint) => readIds().ids.includes(id);
      const back =
        quoted && isThere(quoted.selection.anchor) && isThere(quoted.selection.head)
          ? quoted
          : null;
      cancel();
      focusText();
      run(() => {
        const now = readChat();
        const found = back && resolve(now, back);
        if (found) {
          if ("missing" in found) return found.missing;
          show(now, found.at, "head");
          return null;
        }
        const message = now.read(lastMessage);
        if (!message) return lastMessage;
        const block = message.blocks.at(-1);
        if (block) show(now, selectPiece(lastMessage, "block", block), "piece-end");
        return null;
      });
      return true;
    },
    /** A held key stops before a page, which would get the next repeats. */
    thing: (direction: ReadingDirection, repeat: boolean) =>
      command(() => {
        const chat = readChat();
        const control = focusedControl();
        const from = control && findThing(chat, control);
        const selection = selected(chat);
        if (!selection || (control && !from)) return false;
        // The prompt of a mouse selection takes Tab itself.
        if (!control && document.querySelector(PROMPT_SELECTOR) && foreignSelection(chat))
          return false;
        if (!nextThing(chat, selection, from, direction)) return false;
        run(() => {
          const now = readChat();
          const step = nextThing(now, selection, from, direction);
          if (!step) return null;
          if ("missing" in step) return step.missing;
          const element = now.read(step.at.id)?.elements[step.at.index];
          const inside = element && elementsIn(now, selection).includes(element);
          const around = inside ? selection : selectAround(now, selection.size, step.at);
          if (!around || !element) return null;
          if (repeat && element.localName === "iframe") return null;
          numbered = [];
          const thing = focusThing(element);
          show(now, around, inside ? "none" : "head");
          revealThing(thing);
          return null;
        });
        return true;
      }),
    openSelected,
    onControl: () => focusedControl() !== null,
    onClosedPage: () => {
      const chat = readChat();
      const selection = selected(chat);
      const page = selection && isPage(chat, selection) && solidOf(chat, selection)?.element;
      return page ? !canEnterPage(page) : false;
    },
    /** The selected text, for a cite. */
    range: (): Range | null => {
      const chat = readChat();
      const selection = selected(chat);
      if (!selection) return null;
      const [first, last] = selectionEnds(chat, selection);
      const [from, to] = [chat.read(first.id), chat.read(last.id)];
      const start = from && pointAt(from, first.offset, "start");
      const end = to && pointAt(to, last.offset, "end");
      if (!start || !end) return null;
      show(chat, selection, "none", false);
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      return range;
    },
    cited: (keepsFocus: boolean) => {
      if (place) quotedPlaces.set(host.threadKey, place);
      if (!keepsFocus) {
        hide();
        document.getSelection()?.removeAllRanges();
        return;
      }
      // The composer takes the focus in the next frame. It comes back from there only, and not
      // when the user did something meanwhile.
      const input = new view.AbortController();
      const options = { capture: true, signal: input.signal };
      view.addEventListener("keydown", () => input.abort(), options);
      view.addEventListener("pointerdown", () => input.abort(), options);
      view.requestAnimationFrame(() =>
        view.requestAnimationFrame(() => {
          if (disposed || input.signal.aborted) return;
          input.abort();
          const { activeElement } = document;
          const inComposer =
            focusLevelOf(activeElement) === "composer" &&
            isTimelineOfComposer(viewport, activeElement);
          if (inComposer || inText()) backToText();
        }),
      );
    },
    leaveChat: () => {
      quotedPlaces.delete(host.threadKey);
      if (inText() || focusedControl()) showWholeChat();
      else wholeChat = true;
    },
    dispose: () => {
      disposed = true;
      view.clearTimeout(announcing);
      cancel();
      forgetPage(viewport);
      // The next thread in this list would take what is left for a selection of the user.
      if (applied !== null) document.getSelection()?.removeAllRanges();
      scrolling.stop();
      hide();
      marks.dispose();
      stopListening();
    },
  };

  const revealThing = (element: HTMLElement) => {
    const scroller = host.scroller();
    if (!scroller) return;
    scrolling.follow(scroller, () =>
      element.isConnected
        ? scrollToShow(
            visibleArea(scroller, element),
            element.getBoundingClientRect(),
            "start",
            CONTEXT_PX,
            false,
          )
        : 0,
    );
  };

  // ── Listening ────────────────────────────────────────────────────────────

  const onPointerDown = () => {
    pointed = true;
    numbered = null;
    cancel();
    scrolling.stop();
    hide();
  };
  const onWheel = () => scrolling.stop();
  const onScroll = () => marks.place();
  const onFocusIn = (event: FocusEvent) => {
    if (focusing || pointed || !place || wholeChat) return;
    if (event.target === host.scroller()) {
      if (applied === null) repaint();
    } else if (usedFromText !== null && event.target === usedFromText && applied === null) {
      // The dialog that it opened is closed, and focuses it twice.
      const thing = usedFromText;
      view.requestAnimationFrame(() => {
        if (!disposed && document.activeElement === thing) backToText();
      });
    } else if (focusedControl() === event.target) {
      adoptControl();
      repaint();
    }
  };
  const onFocusOut = (event: FocusEvent) => {
    if (isElementOfAnyWindow(event.relatedTarget) && viewport.contains(event.relatedTarget)) return;
    hide();
  };
  /** Before the button cites and clears what the mouse selected. Its key clicks it too. */
  const onClick = ({ target }: MouseEvent) => {
    if (!isElementOfAnyWindow(target) || !target.closest(CITE_SELECTOR)) return;
    // The part of a longer drag that the button cites. Null when none of it is in this chat.
    const range = captureReplySelection(viewport, document.getSelection())?.range;
    const chat = readChat();
    const selection = range && selectionOf(chat, range, true);
    const quoted = selection && placeOf(chat, selection);
    if (quoted) quotedPlaces.set(host.threadKey, quoted);
  };
  const onLeavePage = () => {
    focusText();
    numbered = null;
    repaint();
  };
  viewport.addEventListener("pointerdown", onPointerDown, true);
  viewport.addEventListener("wheel", onWheel, { passive: true });
  viewport.addEventListener("scroll", onScroll, { passive: true, capture: true });
  viewport.addEventListener("focusin", onFocusIn);
  viewport.addEventListener("focusout", onFocusOut);
  document.addEventListener("click", onClick, true);
  view.addEventListener("resize", onScroll);
  const stopListening = () => {
    viewport.removeEventListener("pointerdown", onPointerDown, true);
    viewport.removeEventListener("wheel", onWheel);
    viewport.removeEventListener("scroll", onScroll, true);
    viewport.removeEventListener("focusin", onFocusIn);
    viewport.removeEventListener("focusout", onFocusOut);
    document.removeEventListener("click", onClick, true);
    view.removeEventListener("resize", onScroll);
  };
  return controller;
}
