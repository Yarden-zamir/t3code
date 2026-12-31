import { MARKDOWN_CHROME_SELECTOR } from "@t3tools/shared/markdownClipboard";

import { isElementOfAnyWindow } from "../../../lib/ownerWindow";
import { canEnterPage } from "./enteredPage";
import {
  OBJECT,
  type ReadingBlock,
  type ReadingMessage,
  type ReadingSpan,
  type ReadingThing,
} from "./readingCursor";

/** Fork: reads the DOM of a message into the text model of `readingCursor.ts`, and back. */

/** Shows or hides content in place. A trigger of a popup is a button. */
const SECTION_SELECTOR = "[aria-expanded]:not([aria-haspopup]), summary";
const CONTROL_SELECTOR = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "summary",
  "audio[controls]",
  "video[controls]",
  "[role='button']:not([tabindex='-1'], [aria-disabled='true'])",
].join(",");
const FIELD_SELECTOR = "input, select, textarea, audio, video";
const SKIPPED_SELECTOR =
  "svg, script, style, template, noscript, [hidden], [inert], [aria-hidden='true'], .sr-only";
const BLOCK_SELECTOR =
  "address, article, aside, blockquote, dd, details, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, section, table, tbody, thead, ul";
/** The time and the buttons of a message, and the header of a code block. */
const CHROME_SELECTOR = `[data-object-menu-actions], [data-user-message-footer], [data-thread-find-ignore], ${MARKDOWN_CHROME_SELECTOR}`;
/** A button after the content of one of these belongs to it, not to the text that follows. */
const OWNER_SELECTOR = "p, li, .chat-markdown-table-container, .chat-markdown-codeblock";
/** Long text that is cut off: a message, a plan, a script. The button that shows it all follows. */
const CUT_SELECTOR = "[data-thread-find-fold]";
const CUTTABLE_SELECTOR = "[data-thread-find-text]";
/** What a person or an agent wrote. The time and other text around it is chrome. */
const WRITTEN_SELECTOR = "[data-assistant-citation-source], [data-user-message-bubble]";
/** Rows whose text is the label of their section, beside a time. */
const SECTION_ROW_KINDS = new Set([
  "turn-fold",
  "attempt-fold",
  "work-toggle",
  "work-live",
  "thinking",
]);
interface Chunk extends ReadingSpan {
  /** An element stands for itself, as `OBJECT`. */
  readonly node: Text | Element;
}

export interface DomMessage extends ReadingMessage {
  readonly chunks: ReadonlyArray<Chunk>;
  /** The element of each of `things`. */
  readonly elements: ReadonlyArray<HTMLElement>;
  /** For each of `blocks` that has nothing smaller, the element to outline. */
  readonly solids: ReadonlyArray<HTMLElement | null>;
}

/** Whether a click on it does something now. */
export const isUsable = (element: Element) =>
  element.checkVisibility() && !element.matches(":disabled, [aria-disabled='true']");

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/** Reads the rows that make up one message: its own, and the row of its buttons if it has one. */
export function readMessage(rows: ReadonlyArray<HTMLElement>): DomMessage {
  let text = "";
  const chunks: Chunk[] = [];
  const blocks: ReadingBlock[] = [];
  const solids: Array<HTMLElement | null> = [];
  const things: Array<Writable<ReadingThing>> = [];
  const elements: HTMLElement[] = [];
  /** Things without text that wait for the text they stand before. */
  let waiting: Array<Writable<ReadingThing>> = [];
  let blockStart: number | null = null;
  let separator = "";
  /** Inside a block that does not split, such as a table row. */
  let flat = 0;
  /** The label of a section is chrome for a mouse selection, but it is all a closed one shows. */
  let inSection = false;
  const isChrome = (element: Element) => !inSection && element.matches(CHROME_SELECTOR);

  const append = (node: Chunk["node"], value: string) => {
    if (value.trim() === "" && (blockStart === null || separator !== "")) return;
    if (text !== "") text += separator;
    separator = "";
    blockStart ??= text.length;
    for (const thing of waiting) thing.start = thing.end = text.length;
    waiting = [];
    chunks.push({ node, start: text.length, end: text.length + value.length });
    text += value;
  };
  const endBlock = (kind: ReadingBlock["kind"] = "text", solid: HTMLElement | null = null) => {
    if (flat > 0) {
      if (blockStart !== null && separator === "") separator = "\n";
      return;
    }
    if (blockStart !== null) {
      const raw = text.slice(blockStart);
      const start = blockStart + raw.length - raw.trimStart().length;
      const end = blockStart + raw.trimEnd().length;
      if (start < end) {
        blocks.push({ kind, start, end });
        solids.push(solid);
      }
    }
    blockStart = null;
    separator = "\n";
  };
  /** A block that only opens as a whole, or that splits in its own way. */
  const wholeBlock = (kind: ReadingBlock["kind"], element: HTMLElement, read: () => void) => {
    endBlock();
    flat += 1;
    read();
    flat -= 1;
    endBlock(kind, kind === "whole" ? element : null);
  };
  const settleWaiting = () => {
    const end = blockStart === null ? (blocks.at(-1)?.end ?? 0) : text.trimEnd().length;
    for (const thing of waiting) thing.start = thing.end = end;
    waiting = [];
  };
  const addThing = (kind: ReadingThing["kind"], element: HTMLElement, read: () => void) => {
    const thing: Writable<ReadingThing> = { kind, start: 0, end: 0 };
    things.push(thing);
    elements.push(element);
    const before = chunks.length;
    read();
    const first = chunks[before];
    if (first) {
      thing.start = first.start;
      thing.end = chunks.at(-1)!.end;
      if (thing.kind === "button" && text.slice(thing.start, thing.end) === OBJECT) {
        thing.kind = "image";
      }
    } else waiting.push(thing);
  };

  const visitChildren = (node: Node, quiet: boolean, inThing: boolean) => {
    for (const child of node.childNodes) visit(child, quiet, inThing);
  };
  const visit = (node: Node, quiet: boolean, inThing: boolean): void => {
    if (node.nodeType === 3) {
      if (!quiet) append(node as Text, (node as Text).data);
      return;
    }
    if (!isElementOfAnyWindow(node)) return;
    const element = node as HTMLElement;
    if (element.matches(SKIPPED_SELECTOR)) return;
    if (quiet && element.matches(WRITTEN_SELECTOR)) quiet = false;
    const { localName } = element;
    if (localName === "iframe") {
      const read = () => append(element, OBJECT);
      wholeBlock("whole", element, () =>
        canEnterPage(element) ? addThing("page", element, read) : read(),
      );
      return;
    }
    if (localName === "img") {
      if (quiet) return;
      const read = () => append(element, OBJECT);
      if (!inThing && element.matches(CONTROL_SELECTOR)) addThing("image", element, read);
      else read();
      return;
    }
    if (element.matches(CUT_SELECTOR)) {
      const toggle = element.nextElementSibling?.querySelector<HTMLElement>("button");
      wholeBlock("whole", element, () => {
        if (toggle) addThing("section", toggle, () => visitChildren(element, false, true));
        else visitChildren(element, false, true);
      });
      return;
    }
    if (!inThing && element.matches(CONTROL_SELECTOR)) {
      if (elements.includes(element) || !isUsable(element)) return;
      const section = element.matches(SECTION_SELECTOR);
      const label = element.textContent?.trim() ?? "";
      if (
        section &&
        label !== "" &&
        !element.parentElement?.previousElementSibling?.matches(CUTTABLE_SELECTOR)
      ) {
        wholeBlock("whole", element, () =>
          addThing("section", element, () => {
            inSection = true;
            visitChildren(element, false, true);
            inSection = false;
          }),
        );
        return;
      }
      const kind = section
        ? "section"
        : element.matches(FIELD_SELECTOR)
          ? "field"
          : localName === "a"
            ? "link"
            : "button";
      if (element.closest("[data-markdown-mermaid]")) {
        wholeBlock("whole", element, () =>
          addThing("image", element, () => append(element, OBJECT)),
        );
        return;
      }
      const hush = quiet || kind === "field" || isChrome(element);
      addThing(kind, element, () => visitChildren(element, hush, true));
      return;
    }
    if (element.matches("[data-markdown-math]")) {
      if (!quiet) append(element, OBJECT);
      return;
    }
    const hush = quiet || isChrome(element);
    if (localName === "pre" && !hush) {
      endBlock();
      visitChildren(element, false, inThing);
      endBlock("lines");
      return;
    }
    if (localName === "tr") {
      wholeBlock("cells", element, () => {
        for (const cell of element.children) {
          if (blockStart !== null) separator = "\t";
          visitChildren(cell, hush, inThing);
        }
      });
      return;
    }
    if (localName === "br") {
      if (!quiet && blockStart !== null && separator === "") separator = "\n";
      return;
    }
    const block = element.matches(BLOCK_SELECTOR);
    if (block) endBlock();
    visitChildren(element, hush, inThing);
    if (element.matches(OWNER_SELECTOR)) settleWaiting();
    if (block) endBlock();
  };

  for (const [index, row] of rows.entries()) {
    visit(row, index > 0 || row.querySelector(WRITTEN_SELECTOR) !== null, false);
    endBlock();
    settleWaiting();
  }
  const kind = rows[0]?.dataset.timelineRowKind;
  if (kind !== undefined && SECTION_ROW_KINDS.has(kind) && solids.some(Boolean)) {
    const kept = blocks.filter((_, index) => solids[index] !== null);
    return { text, blocks: kept, things, chunks, elements, solids: solids.filter(Boolean) };
  }
  return { text, blocks, things, chunks, elements, solids };
}

// ── Offsets and DOM positions ──────────────────────────────────────────────

export interface DomPoint {
  readonly node: Node;
  readonly offset: number;
}

/** The DOM position of an offset. `edge` picks the side when it is between two nodes. */
export function pointAt(
  message: DomMessage,
  offset: number,
  edge: "start" | "end",
): DomPoint | null {
  const { chunks } = message;
  const chunk =
    edge === "start"
      ? (chunks.find((candidate) => candidate.end > offset) ?? chunks.at(-1))
      : (chunks.findLast((candidate) => candidate.start < offset) ?? chunks[0]);
  if (!chunk) return null;
  if (chunk.node.nodeType === 3) {
    const length = (chunk.node as Text).length;
    return { node: chunk.node, offset: Math.max(0, Math.min(length, offset - chunk.start)) };
  }
  const parent = chunk.node.parentNode;
  if (!parent) return null;
  const index = Array.prototype.indexOf.call(parent.childNodes, chunk.node);
  return { node: parent, offset: edge === "start" ? index : index + 1 };
}

/** The offset of a DOM position. One outside the text goes to the text on the side of `edge`. */
export function offsetAt(message: DomMessage, point: DomPoint, edge: "start" | "end"): number {
  const own = message.chunks.find((chunk) => chunk.node === point.node);
  if (own) return Math.min(own.end, own.start + point.offset);
  const range = point.node.ownerDocument!.createRange();
  range.setStart(point.node, point.offset);
  const isAfter = (chunk: Chunk) => range.comparePoint(chunk.node, 0) >= 0;
  if (edge === "start") {
    return message.chunks.find(isAfter)?.start ?? message.text.length;
  }
  return message.chunks.findLast((chunk) => !isAfter(chunk))?.end ?? 0;
}

export function spanRange(message: DomMessage, span: ReadingSpan): Range | null {
  const start = pointAt(message, span.start, "start");
  const end = pointAt(message, span.end, "end");
  if (!start || !end) return null;
  const range = start.node.ownerDocument!.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}
