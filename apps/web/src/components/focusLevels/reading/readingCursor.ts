/**
 * Fork: the keyboard cursor in a chat, without a DOM. The cursor is a text selection with a size.
 * A caller reads each message into plain text with blocks and things to use, applies the result as
 * the browser selection, and scrolls by the numbers from here.
 */

/** Stands for one thing without text of its own: an image, a page or a formula. */
export const OBJECT = "\uFFFC";

export type ReadingSize = "message" | "block" | "sentence" | "word";

const SIZES: ReadonlyArray<ReadingSize> = ["word", "sentence", "block", "message"];

export interface ReadingSpan {
  readonly start: number;
  readonly end: number;
}

export interface ReadingBlock extends ReadingSpan {
  /**
   * What is smaller than the block: sentences, code lines, table cells (split by tabs), or nothing
   * for a block that is one thing, such as an image, a page or a closed section.
   */
  readonly kind: "text" | "lines" | "cells" | "whole";
}

/** Something to open, press or fill in. An action of the whole message sits at the end of the text. */
export interface ReadingThing extends ReadingSpan {
  readonly kind: "link" | "button" | "image" | "section" | "page" | "field";
}

export interface ReadingMessage {
  readonly text: string;
  /** In reading order, without overlap. Text between two blocks belongs to none. */
  readonly blocks: ReadonlyArray<ReadingBlock>;
  readonly things: ReadonlyArray<ReadingThing>;
}

export interface ReadingChat {
  /** Every message of the chat that a reader stops at, also those that are not on screen. */
  readonly ids: ReadonlyArray<string>;
  /** Null while the message is not mounted. */
  readonly read: (id: string) => ReadingMessage | null;
}

export interface ReadingPoint {
  readonly id: string;
  readonly offset: number;
}

/** `head` is the end that moves. It can be before `anchor`. */
export interface ReadingSelection {
  readonly size: ReadingSize;
  readonly anchor: ReadingPoint;
  readonly head: ReadingPoint;
  /** Where a wider selection came from, so that a narrower one goes back there. */
  readonly within?: ReadingPoint;
}

/** `missing` names a message to mount first; the same step then works. Null: nothing there. */
export type ReadingStep<T> = { readonly at: T } | { readonly missing: string } | null;

export type ReadingDirection = 1 | -1;

// ── Pieces ─────────────────────────────────────────────────────────────────

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
const words = new Intl.Segmenter(undefined, { granularity: "word" });

/** The span without the blanks around it. Null when it is blank. */
function trimmed(text: string, start: number, end: number): ReadingSpan | null {
  const part = text.slice(start, end);
  const body = part.trim();
  if (body === "") return null;
  const from = start + part.length - part.trimStart().length;
  return { start: from, end: from + body.length };
}

function splitAt(text: string, block: ReadingSpan, separator: string): ReadingSpan[] {
  const spans: ReadingSpan[] = [];
  let start = block.start;
  while (start <= block.end) {
    const found = text.indexOf(separator, start);
    const end = found < 0 || found > block.end ? block.end : found;
    const span = trimmed(text, start, end);
    if (span) spans.push(span);
    start = end + separator.length;
  }
  return spans;
}

/** "Fix: the key" is two sentences. A colon in a URL or a time has no space after it. */
function sentenceSpans(text: string, block: ReadingSpan): ReadingSpan[] {
  return [...sentences.segment(text.slice(block.start, block.end))].flatMap(
    ({ index, segment }) => {
      const spans: ReadingSpan[] = [];
      const end = block.start + index + segment.length;
      let start = block.start + index;
      while (start < end) {
        const colon = text.indexOf(": ", start);
        const stop = colon < 0 || colon + 1 >= end ? end : colon + 1;
        const span = trimmed(text, start, stop);
        if (span) spans.push(span);
        start = stop;
      }
      return spans;
    },
  );
}

function wordSpans(text: string, block: ReadingSpan): ReadingSpan[] {
  const spans: ReadingSpan[] = [];
  for (const { index, segment, isWordLike } of words.segment(text.slice(block.start, block.end))) {
    if (!isWordLike && segment !== OBJECT) continue;
    spans.push({ start: block.start + index, end: block.start + index + segment.length });
  }
  return spans;
}

function blockPieces(
  message: ReadingMessage,
  block: ReadingBlock,
  size: "block" | "sentence" | "word",
): ReadonlyArray<ReadingSpan> {
  if (size === "block" || block.kind === "whole") return [block];
  const spans =
    size === "word"
      ? wordSpans(message.text, block)
      : block.kind === "lines"
        ? splitAt(message.text, block, "\n")
        : block.kind === "cells"
          ? splitAt(message.text, block, "\t")
          : sentenceSpans(message.text, block);
  return spans.length > 0 ? spans : [block];
}

function messageSpan(message: ReadingMessage): ReadingSpan | null {
  const first = message.blocks[0];
  const last = message.blocks.at(-1);
  return first && last ? { start: first.start, end: last.end } : null;
}

/**
 * The first piece in reading order (the last one for -1) that `accept` takes. `accept` must be
 * false up to some piece and true from there on, so only the blocks near it are split.
 */
function findPiece(
  message: ReadingMessage,
  size: ReadingSize,
  direction: ReadingDirection,
  accept: (piece: ReadingSpan) => boolean,
): ReadingSpan | null {
  if (size === "message") {
    const whole = messageSpan(message);
    return whole && accept(whole) ? whole : null;
  }
  const blocks = direction === 1 ? message.blocks : message.blocks.toReversed();
  for (const block of blocks) {
    // The far edge of the block decides whether any of its pieces can be accepted.
    const edge = direction === 1 ? block.end : block.start;
    if (!accept({ start: edge, end: edge })) continue;
    const pieces = blockPieces(message, block, size);
    const piece = direction === 1 ? pieces.find(accept) : pieces.findLast(accept);
    if (piece) return piece;
  }
  return null;
}

/** The piece around an offset. Between two pieces it is the next one, at the end the last one. */
export function pieceAt(
  message: ReadingMessage,
  size: ReadingSize,
  offset: number,
): ReadingSpan | null {
  return (
    findPiece(message, size, 1, (piece) => piece.end > offset) ??
    findPiece(message, size, -1, () => true)
  );
}

/** The piece that ends at or holds the head of a selection. */
function headPiece(chat: ReadingChat, selection: ReadingSelection, size = selection.size) {
  const { head } = selection;
  const message = chat.read(head.id);
  if (!message) return null;
  return isForward(chat, selection)
    ? (findPiece(message, size, -1, (piece) => piece.start < head.offset) ??
        pieceAt(message, size, head.offset))
    : pieceAt(message, size, head.offset);
}

// ── Points and selections ──────────────────────────────────────────────────

function comparePoints(chat: ReadingChat, a: ReadingPoint, b: ReadingPoint): number {
  return a.id === b.id ? a.offset - b.offset : chat.ids.indexOf(a.id) - chat.ids.indexOf(b.id);
}

function isForward(chat: ReadingChat, selection: ReadingSelection): boolean {
  return comparePoints(chat, selection.anchor, selection.head) <= 0;
}

/** The two ends in reading order. */
export function selectionEnds(
  chat: ReadingChat,
  selection: ReadingSelection,
): readonly [ReadingPoint, ReadingPoint] {
  return isForward(chat, selection)
    ? [selection.anchor, selection.head]
    : [selection.head, selection.anchor];
}

export function selectPiece(id: string, size: ReadingSize, piece: ReadingSpan): ReadingSelection {
  return { size, anchor: { id, offset: piece.start }, head: { id, offset: piece.end } };
}

/** The part of the head's message to keep in view, and the end of it that moved. */
export function headSpan(
  chat: ReadingChat,
  selection: ReadingSelection,
): { readonly id: string; readonly piece: ReadingSpan; readonly edge: "start" | "end" } | null {
  const piece = headPiece(chat, selection);
  if (!piece) return null;
  const { id, offset } = selection.head;
  const forward = isForward(chat, selection);
  return {
    id,
    // An end that moved by words can be in the middle of the piece.
    piece: forward
      ? { start: Math.min(piece.start, offset), end: offset }
      : { ...piece, start: offset },
    edge: forward ? "end" : "start",
  };
}

/** The first or last piece of the next message that has any. */
function pieceOfNextMessage(
  chat: ReadingChat,
  id: string,
  size: ReadingSize,
  direction: ReadingDirection,
): ReadingStep<{ readonly id: string; readonly piece: ReadingSpan }> {
  for (let index = chat.ids.indexOf(id) + direction; ; index += direction) {
    const next = chat.ids[index];
    if (next === undefined) return null;
    const message = chat.read(next);
    if (!message) return { missing: next };
    const piece = findPiece(message, size, direction, () => true);
    if (piece) return { at: { id: next, piece } };
  }
}

/** The piece whose `edge` is the first one past `point`, also in the messages after it. */
function pieceBeyond(
  chat: ReadingChat,
  point: ReadingPoint,
  size: ReadingSize,
  direction: ReadingDirection,
  edge: "start" | "end",
): ReadingStep<{ readonly id: string; readonly piece: ReadingSpan }> {
  const message = chat.read(point.id);
  if (!message) return { missing: point.id };
  const piece = findPiece(message, size, direction, (candidate) =>
    direction === 1 ? candidate[edge] > point.offset : candidate[edge] < point.offset,
  );
  return piece
    ? { at: { id: point.id, piece } }
    : pieceOfNextMessage(chat, point.id, size, direction);
}

/** The previous or next piece of the same size, counted from the end that moves. */
export function moveSelection(
  chat: ReadingChat,
  selection: ReadingSelection,
  direction: ReadingDirection,
): ReadingStep<ReadingSelection> {
  const { id } = selection.head;
  if (!chat.read(id)) return { missing: id };
  const from = headPiece(chat, selection);
  if (!from) return null;
  const next = pieceBeyond(chat, { id, offset: from.start }, selection.size, direction, "start");
  return next && "at" in next
    ? { at: selectPiece(next.at.id, selection.size, next.at.piece) }
    : next;
}

/** The previous or next row that is a message, at the same size: its first piece. */
export function moveMessage(
  chat: ReadingChat,
  selection: ReadingSelection,
  direction: ReadingDirection,
  isMessage: (id: string) => boolean,
): ReadingStep<ReadingSelection> {
  for (let index = chat.ids.indexOf(selection.head.id) + direction; ; index += direction) {
    const id = chat.ids[index];
    if (id === undefined) return null;
    if (!isMessage(id)) continue;
    const message = chat.read(id);
    if (!message) return { missing: id };
    const piece = findPiece(message, selection.size, 1, () => true);
    if (piece) return { at: selectPiece(id, selection.size, piece) };
  }
}

/**
 * Moves the head by one piece of `unit` and keeps the anchor. The piece at the anchor stays
 * selected when the head crosses it.
 */
export function extendSelection(
  chat: ReadingChat,
  selection: ReadingSelection,
  direction: ReadingDirection,
  unit: ReadingSize = selection.size,
): ReadingStep<ReadingSelection> {
  const { size, anchor } = selection;
  let { head } = selection;
  const forward = isForward(chat, selection);
  const edge = forward ? "end" : "start";
  if (forward !== (direction === 1)) {
    // Taking back "word." takes the word, not only the full stop after it.
    const last = headPiece(chat, selection, unit);
    if (last && (last[edge] - head.offset) * direction > 0) {
      head = { id: head.id, offset: last[edge] };
    }
    const message = chat.read(anchor.id);
    if (!message) return { missing: anchor.id };
    const pivot = forward
      ? pieceAt(message, unit, anchor.offset)
      : (findPiece(message, unit, -1, (piece) => piece.start < anchor.offset) ??
        pieceAt(message, unit, anchor.offset));
    if (!pivot) return null;
    const start = { id: anchor.id, offset: pivot.start };
    const end = { id: anchor.id, offset: pivot.end };
    const near = forward ? end : start;
    // Nothing is left to take back, so the head crosses to the other side of the pivot.
    if (comparePoints(chat, head, near) * direction >= 0) {
      const far = forward ? "start" : "end";
      const beyond = pieceBeyond(chat, forward ? start : end, unit, direction, far);
      if (!beyond || "missing" in beyond) return beyond;
      const crossed = { id: beyond.at.id, offset: beyond.at.piece[far] };
      return { at: { size, anchor: near, head: crossed } };
    }
  }
  const next = pieceBeyond(chat, head, unit, direction, edge);
  if (!next || "missing" in next) return next;
  const moved = { id: next.at.id, offset: next.at.piece[edge] };
  // Back at the piece of the anchor from above: it alone is selected, as after a move.
  if (!forward && direction === 1) {
    const { id, piece } = next.at;
    if (id === anchor.id && piece.end >= anchor.offset) return { at: selectPiece(id, size, piece) };
  }
  return { at: { size, anchor, head: moved } };
}

const sameSpan = (a: ReadingSpan, b: ReadingSpan) => a.start === b.start && a.end === b.end;

/** One size wider, around the head. Null at a message: the chat is next. */
export function widenSelection(
  chat: ReadingChat,
  selection: ReadingSelection,
): ReadingSelection | null {
  const { id } = selection.head;
  const message = chat.read(id);
  const from = headPiece(chat, selection);
  if (!message || !from) return null;
  const single =
    selection.anchor.id === id &&
    sameSpan(from, {
      start: Math.min(selection.anchor.offset, selection.head.offset),
      end: Math.max(selection.anchor.offset, selection.head.offset),
    });
  for (const size of SIZES.slice(SIZES.indexOf(selection.size) + 1)) {
    const piece = pieceAt(message, size, from.start);
    // A block of one sentence looks the same at both sizes, so the key would seem dead. A message
    // of one block stays its own step: the way out of the chat has a fixed number of keys.
    if (!piece || (single && size !== "message" && sameSpan(piece, from))) continue;
    return {
      ...selectPiece(id, size, piece),
      within: selection.within ?? { id, offset: from.start },
    };
  }
  return null;
}

/** One size narrower: where a wider selection came from, else the first piece inside. */
export function narrowSelection(
  chat: ReadingChat,
  selection: ReadingSelection,
): ReadingSelection | null {
  const { head, within } = selection;
  const message = chat.read(head.id);
  const from = headPiece(chat, selection);
  if (!message || !from) return null;
  const inside = within?.id === head.id && within.offset >= from.start && within.offset < from.end;
  const offset = inside ? within.offset : from.start;
  for (const size of SIZES.slice(0, SIZES.indexOf(selection.size)).toReversed()) {
    const piece = pieceAt(message, size, offset);
    if (!piece || (size !== "block" && sameSpan(piece, from))) continue;
    return { ...selectPiece(head.id, size, piece), ...(inside ? { within } : {}) };
  }
  return null;
}

/** A selection that the mouse made, with the smallest size whose piece holds all of it. */
export function selectionFrom(
  chat: ReadingChat,
  anchor: ReadingPoint,
  head: ReadingPoint,
): ReadingSelection | null {
  const [first, last] = selectionEnds(chat, { size: "block", anchor, head });
  const message = chat.read(first.id);
  if (!message) return null;
  const within = (size: ReadingSize) => {
    const piece = first.id === last.id ? pieceAt(message, size, first.offset) : null;
    return piece !== null && piece.start <= first.offset && piece.end >= last.offset;
  };
  const whole = message.blocks.length > 1 ? messageSpan(message) : null;
  const takesAll = whole !== null && first.offset <= whole.start && last.offset >= whole.end;
  const size = within("word")
    ? "word"
    : within("sentence")
      ? "sentence"
      : first.id === last.id && takesAll
        ? "message"
        : "block";
  return { size, anchor, head };
}

/** Whether both ends are at the edges of pieces, as after a move. */
export function isWholeSelection(chat: ReadingChat, selection: ReadingSelection): boolean {
  const snapped = snapSelection(chat, selection);
  return (
    snapped !== null &&
    comparePoints(chat, snapped.anchor, selection.anchor) === 0 &&
    comparePoints(chat, snapped.head, selection.head) === 0
  );
}

/** Grows both ends to the edges of their pieces, for a piece whose text grew. */
export function snapSelection(
  chat: ReadingChat,
  selection: ReadingSelection,
): ReadingSelection | null {
  const { size } = selection;
  const [first, last] = selectionEnds(chat, selection);
  const from = chat.read(first.id);
  const to = chat.read(last.id);
  const start = from && pieceAt(from, size, first.offset);
  const end =
    to &&
    (findPiece(to, size, -1, (piece) => piece.start < last.offset) ??
      pieceAt(to, size, last.offset));
  if (!start || !end) return null;
  const a = { id: first.id, offset: start.start };
  const b = { id: last.id, offset: end.end };
  return isForward(chat, selection)
    ? { ...selection, anchor: a, head: b }
    : { ...selection, anchor: b, head: a };
}

// ── Finding the place again ────────────────────────────────────────────────

const CONTEXT_LENGTHS = [48, 16, 6] as const;

/** An offset with the text around it, to find it again after the text changed. */
export interface ReadingMark extends ReadingPoint {
  readonly before: string;
  readonly after: string;
}

export function markPoint(message: ReadingMessage, point: ReadingPoint): ReadingMark {
  const [reach] = CONTEXT_LENGTHS;
  return {
    ...point,
    before: message.text.slice(Math.max(0, point.offset - reach), point.offset),
    after: message.text.slice(point.offset, point.offset + reach),
  };
}

function nearestMatch(text: string, quote: string, at: number, shift: number): number | null {
  if (quote === "") return null;
  let best: number | null = null;
  for (let found = text.indexOf(quote); found >= 0; found = text.indexOf(quote, found + 1)) {
    const offset = found + shift;
    if (best !== null && Math.abs(offset - at) >= Math.abs(best - at)) break;
    best = offset;
  }
  return best;
}

export function findMark(message: ReadingMessage, mark: ReadingMark): number {
  const { text } = message;
  const { before, after, offset } = mark;
  for (const length of CONTEXT_LENGTHS) {
    const left = before.slice(-length);
    const right = after.slice(0, length);
    if (
      text.startsWith(left, Math.max(0, offset - left.length)) &&
      text.startsWith(right, offset) &&
      offset <= text.length
    )
      return offset;
    // Text that streams in changes what is after the mark, so what is before it counts first.
    const found =
      nearestMatch(text, left + right, offset, left.length) ??
      nearestMatch(text, left, offset, left.length) ??
      nearestMatch(text, right, offset, 0);
    if (found !== null) return found;
  }
  return Math.min(offset, text.length);
}

/** The message that took the place of one that is gone, as when a finished turn folds. */
export function nearestMessage(
  before: ReadonlyArray<string>,
  now: ReadonlyArray<string>,
  id: string,
): string | null {
  const present = new Set(now);
  if (present.has(id)) return id;
  const index = before.indexOf(id);
  if (index < 0) return null;
  return (
    before.slice(index).find((candidate) => present.has(candidate)) ??
    before.slice(0, index).findLast((candidate) => present.has(candidate)) ??
    null
  );
}

// ── Things to use ──────────────────────────────────────────────────────────

export interface ReadingThingRef {
  readonly id: string;
  readonly index: number;
}

/** Whether any of the thing is in the span. An action of the message is where the text ends. */
const thingIn = (thing: ReadingThing, span: ReadingSpan) =>
  thing.start === thing.end
    ? thing.start >= span.start && thing.start <= span.end
    : thing.start < span.end && thing.end > span.start;

/** Every thing in the selection, in reading order. */
export function thingsIn(chat: ReadingChat, selection: ReadingSelection): ReadingThingRef[] {
  const [first, last] = selectionEnds(chat, selection);
  const from = chat.ids.indexOf(first.id);
  const to = chat.ids.indexOf(last.id);
  return chat.ids.slice(from, to + 1).flatMap((id) => {
    const message = chat.read(id);
    if (!message) return [];
    const span = {
      start: id === first.id ? first.offset : 0,
      end: id === last.id ? last.offset : message.text.length,
    };
    return message.things.flatMap((thing, index) => (thingIn(thing, span) ? [{ id, index }] : []));
  });
}

/** The thing after `from`, or the first one from the selection on when nothing has focus yet. */
export function nextThing(
  chat: ReadingChat,
  selection: ReadingSelection,
  from: ReadingThingRef | null,
  direction: ReadingDirection,
): ReadingStep<ReadingThingRef> {
  let id: string;
  let index: number | undefined;
  if (from) {
    ({ id } = from);
    index = from.index + direction;
  } else {
    const inside = thingsIn(chat, selection);
    const found = direction === 1 ? inside[0] : inside.at(-1);
    if (found) return { at: found };
    const [first, last] = selectionEnds(chat, selection);
    const point = direction === 1 ? last : first;
    ({ id } = point);
    const things = chat.read(id)?.things;
    index =
      direction === 1
        ? things?.findIndex((thing) => thing.start >= point.offset)
        : things?.findLastIndex((thing) => thing.start < point.offset);
  }
  for (;;) {
    const message = chat.read(id);
    if (!message) return { missing: id };
    const at = index ?? (direction === 1 ? 0 : message.things.length - 1);
    if (message.things[at]) return { at: { id, index: at } };
    const next = chat.ids[chat.ids.indexOf(id) + direction];
    if (next === undefined) return null;
    id = next;
    index = undefined;
  }
}

/** The piece that holds a thing, at the size of the selection. */
export function selectAround(
  chat: ReadingChat,
  size: ReadingSize,
  ref: ReadingThingRef,
): ReadingSelection | null {
  const message = chat.read(ref.id);
  const thing = message?.things[ref.index];
  const piece =
    message &&
    thing &&
    (thing.start === thing.end
      ? (findPiece(message, size, 1, (candidate) => candidate.end >= thing.start) ??
        findPiece(message, size, -1, () => true))
      : pieceAt(message, size, thing.start));
  return piece ? selectPiece(ref.id, size, piece) : null;
}

/** The one thing that the selection is made of: only a link, an image, a page or a section. */
export function onlyThing(chat: ReadingChat, selection: ReadingSelection): ReadingThingRef | null {
  const { anchor, head } = selection;
  if (anchor.id !== head.id || selection.size === "message") return null;
  const message = chat.read(head.id);
  if (!message) return null;
  const start = Math.min(anchor.offset, head.offset);
  const end = Math.max(anchor.offset, head.offset);
  const [only, ...others] = thingsIn(chat, selection).filter(({ index }) => {
    const thing = message.things[index];
    return thing !== undefined && thing.start < thing.end;
  });
  const thing = only && message.things[only.index];
  if (!thing || others.length > 0 || thing.start < start || thing.end > end) return null;
  const rest = message.text.slice(start, thing.start) + message.text.slice(thing.end, end);
  return /[\p{L}\p{N}\uFFFC]/u.test(rest) ? null : only;
}

// ── Scrolling ──────────────────────────────────────────────────────────────

/** Vertical edges on screen, in pixels. */
export interface ReadingArea {
  readonly top: number;
  readonly bottom: number;
}

/** Lines of context keep at most a quarter of a small area. */
const contextOf = (area: ReadingArea, context: number) =>
  Math.min(context, Math.max(0, (area.bottom - area.top) / 4));

/**
 * How far to scroll down (up when negative) so that a piece is in the area with some context. Of a
 * piece that does not fit, `edge` is the part to show: with `fill` as much of it as fits, else
 * only so far that the edge itself is in the area, for an end that moves in small steps.
 */
export function scrollToShow(
  area: ReadingArea,
  piece: ReadingArea,
  edge: "start" | "end",
  context: number,
  fill: boolean,
): number {
  const margin = contextOf(area, context);
  const top = area.top + margin;
  const bottom = area.bottom - margin;
  const above = piece.top - top;
  const below = piece.bottom - bottom;
  if (piece.bottom - piece.top > bottom - top) {
    const at = edge === "start" ? piece.top : piece.bottom;
    if (!fill) return at < top ? at - top : at > bottom ? at - bottom : 0;
    return edge === "start" ? above : below;
  }
  return above < 0 ? above : below > 0 ? below : 0;
}

/**
 * How far to scroll to read on in a piece that is taller than the area. Null when the piece has
 * nothing more in that direction, so the cursor can move on.
 */
export function scrollThrough(
  area: ReadingArea,
  piece: ReadingArea,
  direction: ReadingDirection,
  context: number,
): number | null {
  const margin = contextOf(area, context);
  const height = area.bottom - area.top - 2 * margin;
  if (piece.bottom - piece.top <= height) return null;
  // Out of view: the user scrolled away, so the key moves on from the piece.
  if (piece.bottom <= area.top || piece.top >= area.bottom) return null;
  const left =
    direction === 1 ? piece.bottom - (area.bottom - margin) : area.top + margin - piece.top;
  return left <= 1 ? null : direction * Math.min(left, height);
}
