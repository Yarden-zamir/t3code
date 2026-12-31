import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import { mathWrapperOf } from "@t3tools/shared/markdownClipboard";

import { hidesCitePrompt } from "../components/focusLevels/reading/cursorSelection";
import { captureAssistantTextRange, EXCLUDED_SELECTOR } from "./assistantTextSelection";
import { isSelectionRectVisible, selectionClipRects } from "./selectionActions";

/** The part of `range` in a reply, without a control or label at its ends. */
function partInReply(source: HTMLElement, range: Range): Range | null {
  const part = range.cloneRange();
  if (!source.contains(part.startContainer)) part.setStart(source, 0);
  if (!source.contains(part.endContainer)) part.setEnd(source, source.childNodes.length);
  const startOf = (text: Text) => (text === part.startContainer ? part.startOffset : 0);
  const endOf = (text: Text) => (text === part.endContainer ? part.endOffset : text.length);
  const isQuotable = (text: Text) => {
    const element = mathWrapperOf(text.parentElement) ?? text.parentElement;
    return (
      element !== null &&
      element.closest(EXCLUDED_SELECTOR) === null &&
      element.ownerDocument.defaultView?.getComputedStyle(element).userSelect !== "none"
    );
  };
  const texts: Text[] = [];
  const walker = source.ownerDocument.createTreeWalker(source, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!part.intersectsNode(node)) continue;
    const selected = node.data.slice(startOf(node), endOf(node));
    // Blank text counts only where the user put the end of the selection.
    const isEnd = node === part.startContainer || node === part.endContainer;
    if (isEnd ? selected !== "" : selected.trim() !== "") texts.push(node);
  }
  const first = texts.find(isQuotable);
  const last = texts.findLast(isQuotable);
  if (!first || !last) return null;
  const [start, end] = [startOf(first), endOf(last)];
  part.setStart(first, start);
  part.setEnd(last, end);
  return part;
}

/**
 * Fork: a drag easily leaves the reply, for example over the time below it, the panel beside it or
 * the composer. Then the reply on screen with the most selected text is quoted, up to its own edges.
 */
function captureReplyRange(viewport: HTMLElement, range: Range) {
  const exact = captureAssistantTextRange(viewport, range);
  if (exact) return exact;
  const clip = [viewport.getBoundingClientRect()];
  let best: ReturnType<typeof captureAssistantTextRange> = null;
  let bestScore = -Infinity;
  for (const source of viewport.querySelectorAll<HTMLElement>("[data-assistant-citation-source]")) {
    const part = range.intersectsNode(source) ? partInReply(source, range) : null;
    const captured = part && captureAssistantTextRange(viewport, part);
    if (!captured) continue;
    const isVisible = isSelectionRectVisible(captured.range.getBoundingClientRect(), clip);
    const score = captured.selector.text.length * (isVisible ? 1 : -1);
    if (score > bestScore) [best, bestScore] = [captured, score];
  }
  return best;
}

/** Every reply that the range takes text of, in reading order, each up to its own edges. */
export function captureReplyRanges(viewport: HTMLElement, range: Range) {
  const exact = captureAssistantTextRange(viewport, range);
  if (exact) return [exact];
  return [...viewport.querySelectorAll<HTMLElement>("[data-assistant-citation-source]")].flatMap(
    (source) => {
      const part = range.intersectsNode(source) ? partInReply(source, range) : null;
      return (part && captureAssistantTextRange(viewport, part)) ?? [];
    },
  );
}

/** Whether a line of the selected text is on screen, past the edges of the chat and of its blocks. */
function isOnScreen(viewport: HTMLElement, range: Range): boolean {
  const view = viewport.getBoundingClientRect();
  const document = viewport.ownerDocument;
  const root = range.commonAncestorContainer;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null = root.nodeType === 3 ? root : walker.nextNode();
  for (; node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const parent = node.parentElement;
    if (parent && document.defaultView?.getComputedStyle(parent).userSelect === "none") continue;
    const part = document.createRange();
    part.selectNodeContents(node);
    if (node === range.startContainer) part.setStart(node, range.startOffset);
    if (node === range.endContainer) part.setEnd(node, range.endOffset);
    if (part.toString().trim() === "") continue;
    const lines = [...part.getClientRects()].filter((line) => isSelectionRectVisible(line, [view]));
    if (lines.length === 0) continue;
    const clips = selectionClipRects(parent, viewport);
    if (lines.some((line) => isSelectionRectVisible(line, [view, ...clips]))) return true;
  }
  return false;
}

/**
 * What the Cite prompt quotes of the selection now. Null when nothing of it is in a reply on
 * screen, or when the keyboard cursor made it.
 */
export function captureReplySelection(viewport: HTMLElement, selection: Selection | null) {
  return hidesCitePrompt(viewport.ownerDocument) ? null : captureVisibleReply(viewport, selection);
}

function captureVisibleReply(viewport: HTMLElement, selection: Selection | null) {
  if (selection === null || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const captured = captureReplyRange(viewport, selection.getRangeAt(0));
  return captured && isOnScreen(viewport, captured.range) ? captured : null;
}

/** Whether the document has a selection now that a reply on it can cite, in any of its chats. */
export function hasCitableSelection(document: Document): boolean {
  const selection = document.getSelection();
  if (selection === null || selection.isCollapsed) return false;
  const chats = document.querySelectorAll<HTMLElement>("[data-assistant-citation-viewport]");
  return [...chats].some((chat) => {
    const captured = captureVisibleReply(chat, selection);
    return captured != null && captured.selector.text.length <= ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  });
}
