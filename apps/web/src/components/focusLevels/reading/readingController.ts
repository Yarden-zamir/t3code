import { isElementOfAnyWindow, isHTMLElementOfAnyWindow } from "../../../lib/ownerWindow";
import { registerMenuAction } from "../../../shortcuts/dispatcher";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../../chat/composerFocusRedirect";
import { LEAVE_PAGE_EVENT, setCursorSelection } from "./cursorSelection";
import {
  extendSelection,
  findMark,
  headSpan,
  isWholeSelection,
  markPoint,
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
  type ReadingSelection,
  type ReadingSize,
  type ReadingStep,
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
import { type DomMessage, offsetAt, pointAt, readMessage, spanRange } from "./readMessage";
import { CONTEXT_PX, makeScroller, scrollInside, visibleArea } from "./readingView";

export interface ReadingRow {
  readonly id: string;
  readonly kind?: string;
  readonly message?: { readonly id: string; readonly text?: string };
}

export interface ReadingHost {
  readonly viewport: HTMLElement;
  /** Covers the viewport and does not scroll. The ring and the numbers go in it. */
  readonly layer: HTMLElement;
  readonly scroller: () => HTMLElement | null;
  readonly rows: () => ReadonlyArray<ReadingRow>;
  /** Scrolls the virtual list so that it mounts a row. */
  readonly mountRow: (index: number) => void;
  /** Stops the automatic scroll to the newest text. */
  readonly stopFollowing: () => void;
  /** How to get out of an inline page, while the focus is in it. */
  readonly pageHint: () => string;
}

/** Rows that belong to the message above them: its buttons, and the sign that a turn runs. */
const ATTACHED_KINDS = new Set(["assistant-meta", "working"]);
/** What Escape from the composer counts as a message. Tool calls and dividers are not. */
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
const MOUNT_FRAMES = 30;
const QUEUED_KEYS = 8;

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

/** Each mounted chat leaves its own page. The newest handler of a menu action is the only one to run. */
const pageLeavers = new Set<() => void>();
// The desktop app sees the key before the page does, so this works when the page hangs.
registerMenuAction("leave-inline-page", () => {
  for (const leave of pageLeavers) leave();
});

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
  /** Where a cite came from, and the last message at that time. */
  let citedFrom: { readonly place: Place; readonly lastId: string | undefined } | null = null;
  /** The digits act while the numbers show. */
  let numbered: ReadonlyArray<ReadingThingRef> | null = null;
  /** The browser selection as this module set it. */
  let applied: Pick<Selection, "anchorNode" | "anchorOffset" | "focusNode" | "focusOffset"> | null =
    null;
  let pointed = false;
  let usedFromText: HTMLElement | null = null;
  /** The focus moves by this module, which draws afterwards itself. */
  let focusing = false;
  let mounting = false;
  let disposed = false;
  let queue: Array<() => void> = [];

  // ── Reading the chat ─────────────────────────────────────────────────────

  let idsOf: {
    readonly rows: ReadonlyArray<ReadingRow>;
    readonly ids: ReadonlyArray<string>;
  } | null = null;
  const messageIds = () => {
    const rows = host.rows();
    if (idsOf?.rows !== rows) {
      const own = rows.filter((row) => !row.kind || !ATTACHED_KINDS.has(row.kind));
      idsOf = { rows, ids: own.map((row) => row.id) };
    }
    return idsOf.ids;
  };
  const rowElement = (id: string) =>
    viewport.querySelector<HTMLElement>(`[data-timeline-row-id="${CSS.escape(id)}"]`);
  /** Reads each message at most once. Make a new one for each key: the DOM changes in between. */
  const readChat = (): Chat => {
    const known = new Map<string, DomMessage>();
    const ids = messageIds();
    return {
      ids,
      read: (id) => {
        const cached = known.get(id);
        if (cached) return cached;
        const row = rowElement(id);
        if (!row) return null;
        const rows = host.rows();
        const next = rows[rows.findIndex((candidate) => candidate.id === id) + 1];
        const attached = next?.kind === "assistant-meta" ? rowElement(next.id) : null;
        const message = readMessage(attached ? [row, attached] : [row]);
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
  /** Only the rows at both ends, and only while the cursor shows. */
  const observe = (chat: Chat, selection: ReadingSelection) => {
    observer.disconnect();
    for (const id of new Set([selection.anchor.id, selection.head.id])) {
      const row = rowElement(id);
      if (row) observer.observe(row, { childList: true, characterData: true, subtree: true });
    }
  };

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
    applied = {
      anchorNode: live.anchorNode,
      anchorOffset: live.anchorOffset,
      focusNode: live.focusNode,
      focusOffset: live.focusOffset,
    };
    pointed = false;
    setCursorSelection(document);
    host.scroller()?.toggleAttribute("data-reading-cursor", true);
  };

  /** An inline page, also as a whole message when there is nothing beside it. */
  const isPage = (chat: Chat, { anchor, head }: ReadingSelection) => {
    const message = chat.read(head.id);
    const index = message?.blocks.findIndex(
      (block) =>
        block.start <= Math.min(anchor.offset, head.offset) &&
        block.end >= Math.max(anchor.offset, head.offset),
    );
    return anchor.id === head.id && message?.solids[index ?? -1]?.localName === "iframe";
  };

  /** Marks what the selection cannot show: a whole message, a page, an image, a closed section. */
  const drawMarks = (chat: Chat, selection: ReadingSelection) => {
    const control = focusedControl();
    const { head, size } = selection;
    const message = chat.read(head.id);
    let ring: Element | null = control;
    if (!ring && size === "message" && selection.anchor.id === head.id) {
      const row = rowElement(head.id);
      ring = row?.querySelector(`${SOURCE_SELECTOR}, [data-user-message-bubble]`) ?? row;
    }
    if (!ring && message) {
      const span = headSpan(chat, selection);
      const index = message.blocks.findIndex(
        (block) => span && block.start <= span.piece.start && block.end >= span.piece.end,
      );
      ring = message.solids[index] ?? null;
    }
    if (numbered) numbered = thingsIn(chat, selection).slice(0, 9);
    const targets = (numbered ?? []).flatMap(
      ({ id, index }) => chat.read(id)?.elements[index] ?? [],
    );
    const hint = control?.localName === "iframe" ? host.pageHint() : null;
    marks.show(ring || targets.length > 0 ? { ring, numbered: targets, hint } : null);
    const numberedRows = new Set(targets.map((target) => target.closest(ROW_SELECTOR)));
    for (const row of viewport.querySelectorAll("[data-reading-numbers]")) {
      if (!numberedRows.has(row)) row.removeAttribute("data-reading-numbers");
    }
    for (const row of numberedRows) row?.toggleAttribute("data-reading-numbers", true);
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

  const show = (chat: Chat, selection: ReadingSelection, how: Reveal) => {
    const [anchorMessage, headMessage] = [
      chat.read(selection.anchor.id),
      chat.read(selection.head.id),
    ];
    if (!anchorMessage || !headMessage) return;
    place = {
      selection,
      anchor: markPoint(anchorMessage, selection.anchor),
      head: markPoint(headMessage, selection.head),
      ids: chat.ids,
      whole: isWholeSelection(chat, selection),
    };
    wholeChat = false;
    selectInBrowser(chat, selection);
    observe(chat, selection);
    drawMarks(chat, selection);
    if (how !== "none") host.stopFollowing();
    reveal(chat, selection, how);
  };

  /** After a render replaced the text, the browser lost its selection. The place is still known. */
  function repaint() {
    if (!place || wholeChat || disposed) return;
    const chat = readChat();
    const found = resolve(chat, place);
    if (found && "at" in found) show(chat, found.at, "none");
  }

  const hide = () => {
    observer.disconnect();
    marks.show(null);
    for (const row of viewport.querySelectorAll("[data-reading-numbers]")) {
      row.removeAttribute("data-reading-numbers");
    }
    applied = null;
    setCursorSelection(null);
    host.scroller()?.removeAttribute("data-reading-cursor");
  };

  const focusText = () => {
    const scroller = host.scroller();
    if (scroller && document.activeElement !== scroller) scroller.focus({ preventScroll: true });
  };

  const showWholeChat = () => {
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
    if (
      applied &&
      live.anchorNode === applied.anchorNode &&
      live.anchorOffset === applied.anchorOffset &&
      live.focusNode === applied.focusNode &&
      live.focusOffset === applied.focusOffset
    )
      return null;
    if (live.isCollapsed && !pointed) return null;
    const range = live.getRangeAt(0);
    if (!range.intersectsNode(viewport)) return null;
    const forward =
      live.anchorNode === range.startContainer && live.anchorOffset === range.startOffset;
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
    const end = live.isCollapsed ? start : read(range.endContainer, range.endOffset, "end");
    if (!start || !end) return null;
    if (live.isCollapsed) return { size: "block", anchor: start, head: start };
    return selectionFrom(chat, forward ? start : end, forward ? end : start);
  };

  /** The selection that a key acts on. `fresh` is a click that has not selected anything. */
  const current = (
    chat: Chat,
  ): ReadingStep<{ readonly selection: ReadingSelection; readonly fresh: boolean }> => {
    const foreign = foreignSelection(chat);
    if (foreign) {
      const { anchor, head } = foreign;
      return {
        at: { selection: foreign, fresh: anchor.id === head.id && anchor.offset === head.offset },
      };
    }
    if (!place || wholeChat) return null;
    const found = resolve(chat, place);
    return found && "at" in found ? { at: { selection: found.at, fresh: false } } : found;
  };

  /** The message that takes the most of the visible area. */
  const visibleMessage = (chat: Chat): string | null => {
    const scroller = host.scroller();
    if (!scroller) return null;
    const area = visibleArea(scroller);
    let best: string | null = null;
    let most = 0;
    for (const row of viewport.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
      const id = row.dataset.timelineRowId;
      if (!id || !chat.ids.includes(id)) continue;
      const rect = row.getBoundingClientRect();
      const shown = Math.min(rect.bottom, area.bottom) - Math.max(rect.top, area.top);
      if (shown > most) [best, most] = [id, shown];
    }
    return best;
  };

  /** From the whole chat into a message: the one the cursor left if it is still on screen. */
  const enterMessage = (chat: Chat): ReadingSelection | null => {
    const visible = visibleMessage(chat);
    const left = place && resolve(chat, place);
    if (left && "at" in left) {
      const row = rowElement(left.at.head.id)?.getBoundingClientRect();
      const scroller = host.scroller();
      const area = scroller && visibleArea(scroller);
      if (row && area && row.bottom > area.top && row.top < area.bottom) {
        const message = chat.read(left.at.head.id);
        const piece = message && pieceAt(message, "message", 0);
        if (piece) {
          return {
            ...selectPiece(left.at.head.id, "message", piece),
            ...(left.at.within ? { within: left.at.within } : {}),
          };
        }
      }
    }
    const message = visible === null ? null : chat.read(visible);
    const piece = message && pieceAt(message, "message", 0);
    if (!piece) return null;
    // The next narrower key goes to what the reader sees, not to the start of a long message.
    const scroller = host.scroller();
    const top = scroller ? visibleArea(scroller).top : 0;
    const seen = message.blocks.find((block) => {
      const range = spanRange(message, block);
      return range !== null && range.getBoundingClientRect().top >= top;
    });
    return {
      ...selectPiece(visible!, "message", piece),
      within: { id: visible!, offset: (seen ?? message.blocks.at(-1)!).start },
    };
  };

  // ── Running keys ─────────────────────────────────────────────────────────

  /** Runs a step, and mounts the message it needs first. Keys pressed meanwhile wait. */
  const run = (step: () => string | null) => {
    if (mounting) {
      if (queue.length < QUEUED_KEYS) queue.push(() => run(step));
      return;
    }
    const missing = step();
    if (missing === null) return;
    const index = host.rows().findIndex((row) => row.id === missing);
    if (index < 0) return;
    mounting = true;
    host.stopFollowing();
    host.mountRow(index);
    let frames = MOUNT_FRAMES;
    const wait = () => {
      if (disposed) return;
      const row = rowElement(missing);
      frames -= 1;
      if ((!row || row.getBoundingClientRect().height === 0) && frames > 0) {
        view.requestAnimationFrame(wait);
        return;
      }
      mounting = false;
      if (row) run(step);
      const waiting = queue;
      queue = [];
      for (const key of waiting) key();
    };
    view.requestAnimationFrame(wait);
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
      const next = compute(chat, from.at.selection);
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
  const isFresh = (selection: ReadingSelection) =>
    selection.anchor.id === selection.head.id && selection.anchor.offset === selection.head.offset;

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
    if (selection && thingsIn(chat, selection).some((thing) => sameThing(thing, ref))) return;
    const around = selectAround(chat, selection?.size ?? "block", ref);
    if (around) show(chat, around, "none");
  };
  const sameThing = (a: ReadingThingRef, b: ReadingThingRef) =>
    a.id === b.id && a.index === b.index;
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
    const from = current(chat);
    const scroller = host.scroller();
    if (!scroller || !from || !("at" in from) || from.at.fresh) return false;
    const { selection } = from.at;
    if (selection.size === "word") return false;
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

  const move = (direction: ReadingDirection, repeat: boolean): boolean => {
    if (!isActive() || usesArrows()) return false;
    scrolling.settle();
    adoptControl();
    const chat = readChat();
    // In the whole chat the arrows scroll, as in any page.
    if (wholeChat && !foreignSelection(chat)) return false;
    if (!mounting && page(direction, repeat)) return true;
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

  const extend = (direction: ReadingDirection, unit?: ReadingSize): boolean => {
    if (!isActive() || usesArrows()) return false;
    adoptControl();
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

  /** The section, page, link or button that the selection is made of. */
  const onlyElement = (chat: Chat, selection: ReadingSelection) => {
    const ref = onlyThing(chat, selection);
    const message = ref && chat.read(ref.id);
    const element = ref && message?.elements[ref.index];
    return element ? { element, kind: message!.things[ref.index]!.kind } : null;
  };
  const isOpen = (section: Element) =>
    section.localName === "summary"
      ? section.parentElement?.hasAttribute("open") === true
      : section.getAttribute("aria-expanded") === "true";

  const use = (element: HTMLElement) => {
    if (element.localName === "iframe") {
      element.focus({ preventScroll: true });
      (element as HTMLIFrameElement).contentWindow?.focus();
    } else if (element.matches("input:not([type='checkbox'], [type='radio']), select, textarea")) {
      element.focus({ preventScroll: true });
    } else element.click();
  };

  /**
   * Uses what the selection is made of. The thing has the focus while it runs, so that a dialog it
   * opens gives the focus back to it, and from there it goes to the text again.
   */
  const useFromText = (element: HTMLElement) => {
    if (element.localName === "iframe") return use(element);
    const thing = focusThing(element);
    usedFromText = thing;
    use(thing);
    view.requestAnimationFrame(() =>
      view.requestAnimationFrame(() => {
        if (document.activeElement === thing) backToText();
      }),
    );
  };
  /** Some headers swap their element for a real one as they get the focus. */
  const focusThing = (element: HTMLElement): HTMLElement => {
    focusing = true;
    element.focus({ preventScroll: true });
    focusing = false;
    return element.isConnected ? element : (focusedControl() ?? element);
  };
  const backToText = () => {
    focusText();
    repaint();
  };

  const selected = (chat: Chat) => {
    const from = current(chat);
    return from && "at" in from && !from.at.fresh ? from.at.selection : null;
  };

  const controller = {
    isActive,
    /** The message to copy the link of, also while the command palette has the focus. */
    messageRow: (): ReadingRow | undefined => {
      const clicked = inText() ? foreignSelection(readChat()) : null;
      const selection = clicked ?? (wholeChat ? null : place?.selection);
      return host.rows().find((row) => row.id === selection?.head.id);
    },
    previous: (event: KeyboardEvent) => move(-1, event.repeat),
    next: (event: KeyboardEvent) => move(1, event.repeat),
    extendUp: () => extend(-1),
    extendDown: () => extend(1),
    extendLeft: () => extend(-1, "word"),
    extendRight: () => extend(1, "word"),
    message: (direction: ReadingDirection): boolean => {
      if (!isActive() || usesArrows()) return false;
      adoptControl();
      withMessage(() =>
        change((chat, selection) => moveMessage(chat, selection, direction), "piece-start"),
      );
      return true;
    },
    narrower: (): boolean => {
      if (!isActive() || usesArrows()) return false;
      adoptControl();
      const chat = readChat();
      const selection = selected(chat);
      const only = selection && onlyElement(chat, selection);
      if (only?.kind === "page") {
        use(only.element);
        return true;
      }
      if (only?.kind === "section" && !isOpen(only.element)) {
        useFromText(only.element);
        return true;
      }
      withMessage(() =>
        change((now, from) => {
          if (isFresh(from)) return at(settle(now, from, "sentence"));
          if (from.size === "word") return moveSelection(now, from, 1);
          const narrow = narrowSelection(now, from);
          return narrow ? at(narrow) : moveSelection(now, from, 1);
        }, "piece-start"),
      );
      return true;
    },
    wider: (): boolean => {
      if (!isActive() || usesArrows()) return false;
      adoptControl();
      const chat = readChat();
      const selection = selected(chat);
      const only = selection && onlyElement(chat, selection);
      if (only?.kind === "section" && isOpen(only.element)) {
        useFromText(only.element);
        return true;
      }
      if (selection?.size === "word") {
        change((now, from) => moveSelection(now, from, -1), "piece-start");
        return true;
      }
      return controller.leave();
    },
    /** One size wider, for Escape. False when the chat itself is the place. */
    leave: (): boolean => {
      if (!isActive()) return false;
      if (focusedControl()) {
        adoptControl();
        numbered = null;
        focusText();
        repaint();
        return true;
      }
      if (numbered) {
        numbered = null;
        repaint();
        return true;
      }
      const chat = readChat();
      const from = current(chat);
      if (!from) return false;
      if ("missing" in from) {
        showWholeChat();
        return true;
      }
      const { selection, fresh } = from.at;
      const wide = fresh ? settle(chat, selection, "block") : widenSelection(chat, selection);
      if (!wide) {
        showWholeChat();
        return true;
      }
      focusText();
      show(chat, wide, "none");
      return true;
    },
    /** From the composer: the quote that was just cited, else the end of the chat. */
    enter: (): boolean => {
      const chat = readChat();
      const last = host.rows().findLast((row) => !row.kind || MESSAGE_KINDS.has(row.kind))?.id;
      if (last === undefined) return false;
      const back = citedFrom?.lastId === last ? citedFrom.place : null;
      citedFrom = null;
      focusText();
      run(() => {
        const now = readChat();
        const found = back && resolve(now, back);
        if (found) {
          if ("missing" in found) return found.missing;
          show(now, found.at, "head");
          return null;
        }
        const message = now.read(last);
        if (!message) return last;
        const block = message.blocks.at(-1);
        if (block) show(now, selectPiece(last, "block", block), "piece-end");
        return null;
      });
      return chat.ids.length > 0;
    },
    thing: (direction: ReadingDirection): boolean => {
      if (!isActive()) return false;
      adoptControl();
      const chat = readChat();
      const control = focusedControl();
      const from = control && findThing(chat, control);
      if (control && !from) return false;
      const selection = selected(chat);
      if (!selection) return false;
      // The prompt of a mouse selection takes Tab itself.
      if (!control && document.querySelector(PROMPT_SELECTOR) && foreignSelection(chat))
        return false;
      const next = nextThing(chat, selection, from, direction);
      if (!next) return false;
      run(() => {
        const now = readChat();
        const step = nextThing(now, selection, from, direction);
        if (!step) return null;
        if ("missing" in step) return step.missing;
        const inside = thingsIn(now, selection).some((ref) => sameThing(ref, step.at));
        const around = inside ? selection : selectAround(now, selection.size, step.at);
        const element = now.read(step.at.id)?.elements[step.at.index];
        if (!around || !element) return null;
        numbered = [];
        const thing = focusThing(element);
        show(now, around, inside ? "none" : "head");
        revealThing(thing);
        return null;
      });
      return true;
    },
    /** A digit uses the thing with that number at once. */
    digit: (number: number): boolean => {
      const ref = numbered?.[number - 1];
      if (!ref || !isActive()) return false;
      const element = readChat().read(ref.id)?.elements[ref.index];
      if (!element) return false;
      use(focusThing(element));
      return true;
    },
    hasNumbers: () => (numbered?.length ?? 0) > 0,
    /** Enter on a piece that is one thing. False: there is text to cite. */
    useSelection: (): boolean => {
      const chat = readChat();
      const selection = selected(chat);
      const only = selection && onlyElement(chat, selection);
      if (!only) return false;
      useFromText(only.element);
      return true;
    },
    onControl: () => focusedControl() !== null,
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
      show(chat, selection, "none");
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      return range;
    },
    cited: (keepsFocus: boolean) => {
      if (place) {
        const last = host.rows().findLast((row) => !row.kind || MESSAGE_KINDS.has(row.kind));
        citedFrom = { place, lastId: last?.id };
      }
      if (keepsFocus) {
        view.requestAnimationFrame(() =>
          view.requestAnimationFrame(() => {
            focusText();
            repaint();
          }),
        );
      } else {
        hide();
        document.getSelection()?.removeAllRanges();
      }
    },
    leaveChat: () => {
      if (inText() || focusedControl()) showWholeChat();
      else wholeChat = true;
    },
    dispose: () => {
      disposed = true;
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
        if (document.activeElement === thing) backToText();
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
  viewport.addEventListener(LEAVE_PAGE_EVENT, onLeavePage);
  const leaveFocusedPage = () => {
    if (focusedControl()?.localName === "iframe") onLeavePage();
  };
  pageLeavers.add(leaveFocusedPage);
  view.addEventListener("resize", onScroll);
  const stopListening = () => {
    pageLeavers.delete(leaveFocusedPage);
    viewport.removeEventListener("pointerdown", onPointerDown, true);
    viewport.removeEventListener("wheel", onWheel);
    viewport.removeEventListener("scroll", onScroll, true);
    viewport.removeEventListener("focusin", onFocusIn);
    viewport.removeEventListener("focusout", onFocusOut);
    viewport.removeEventListener(LEAVE_PAGE_EVENT, onLeavePage);
    view.removeEventListener("resize", onScroll);
  };
  return controller;
}
