import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { LegendListRef } from "@legendapp/list/react";
import { msg, useMessages } from "gt-react";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { captureReplyRanges } from "~/lib/forkReplySelection";
import { isElementOfAnyWindow, isHTMLElementOfAnyWindow } from "~/lib/ownerWindow";
import { useForkCopyMessageLink } from "../chat/ForkCopyMessageLink";
import { useForkToggleMessagePin } from "../chat/ForkMessagePins";
import { toastManager } from "../ui/toast";
import { focusLevelOf, isTimelineOfComposer } from "./focusLevels";
import {
  makeReadingController,
  type ReadingController,
  type ReadingRow,
} from "./reading/readingController";
import {
  attachFocusLevelKeys,
  type FocusLevelCommandHandler,
  registerFocusLevelCommands,
} from "./useFocusLevelShortcuts";

const PAGE_HINT = msg("Esc: back to the chat. Shift+Esc: always.");
const NOT_CITABLE = msg("Only assistant text can be cited");
const TOO_LONG = msg("Selection is too long to cite");

/**
 * Fork: the keyboard cursor of a chat. It selects text in sizes, scrolls along, cites, and uses
 * links, buttons and pages. `reading/readingCursor.ts` holds the rules, `readingController.ts`
 * applies them to the DOM.
 */
export function TimelineCursor(props: {
  readonly viewport: HTMLElement | null;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly rows: ReadonlyArray<ReadingRow>;
  readonly threadRef: ScopedThreadRef | null;
  readonly onCite:
    | ((citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor | null) => boolean)
    | undefined;
  readonly onNavigate?: () => void;
  readonly onIsAtEndChange?: (isAtEnd: boolean) => void;
}) {
  const m = useMessages();
  const copyMessageLink = useForkCopyMessageLink(props.threadRef);
  const toggleMessagePin = useForkToggleMessagePin(props.threadRef);
  const latest = useRef({ ...props, copyMessageLink, toggleMessagePin, m });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- key handlers live outside React and read the props of the last render
  useLayoutEffect(() => {
    latest.current = { ...props, copyMessageLink, toggleMessagePin, m };
  });
  const layerRef = useRef<HTMLDivElement>(null);

  const { viewport, listRef } = props;
  const environmentId = props.threadRef?.environmentId;
  const threadId = props.threadRef?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the cursor's keys and DOM listeners for the mounted timeline
  useEffect(() => {
    const layer = layerRef.current;
    if (!viewport || !layer) return;
    const scroller = () => {
      const node: unknown = listRef.current?.getScrollableNode() ?? null;
      return isHTMLElementOfAnyWindow(node as EventTarget | null) ? (node as HTMLElement) : null;
    };
    const node = scroller();
    if (node) {
      node.dataset.timelineScroller = "";
      if (!node.hasAttribute("tabindex")) node.tabIndex = -1;
    }
    const cursor = makeReadingController({
      viewport,
      layer,
      scroller,
      rows: () => latest.current.rows,
      mountRow: (index) =>
        void listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false }),
      stopFollowing: () => latest.current.onNavigate?.(),
      pageHint: () => latest.current.m(PAGE_HINT),
    });
    const isThisThread = () =>
      latest.current.threadRef?.threadId === threadId &&
      latest.current.threadRef?.environmentId === environmentId;
    const unregister = registerFocusLevelCommands({
      "timeline.previous": cursor.previous,
      "timeline.next": cursor.next,
      "timeline.extendUp": cursor.extendUp,
      "timeline.extendDown": cursor.extendDown,
      "timeline.extendLeft": cursor.extendLeft,
      "timeline.extendRight": cursor.extendRight,
      "timeline.previousMessage": () => cursor.message(-1),
      "timeline.nextMessage": () => cursor.message(1),
      "timeline.deeper": cursor.narrower,
      "timeline.shallower": cursor.wider,
      "timeline.nextThing": () => cursor.thing(1),
      "timeline.previousThing": () => cursor.thing(-1),
      "timeline.cite": citeWith(cursor, viewport, latest, false),
      "timeline.citeWithNote": citeWith(cursor, viewport, latest, true),
      "focus.up": (event) => {
        // An Escape that closed a dialog arrives here late, when the chat has the focus again.
        if (isElementOfAnyWindow(event.target) && viewport.contains(event.target)) {
          return cursor.leave();
        }
        return (
          focusLevelOf(event.target) === "composer" &&
          isTimelineOfComposer(viewport, event.target) &&
          cursor.enter()
        );
      },
      "timeline.copyMessageLink": (event) =>
        !event.repeat &&
        isThisThread() &&
        latest.current.copyMessageLink(cursor.messageRow()?.message?.id),
      "timeline.pinMessage": (event) =>
        !event.repeat &&
        isThisThread() &&
        latest.current.toggleMessagePin(cursor.messageRow()?.message),
      "timeline.jumpToLatest": () => {
        if (!cursor.isActive()) return false;
        cursor.leaveChat();
        // The chat follows new text again once it arrives at its end, so it has to leave it first.
        latest.current.onIsAtEndChange?.(false);
        latest.current.onIsAtEndChange?.(true);
        void listRef.current?.scrollToEnd({ animated: true });
        return true;
      },
    });
    const view = viewport.ownerDocument.defaultView ?? window;
    const detachKeys = attachFocusLevelKeys(view, {
      takesEscape: cursor.isActive,
      takesDigit: (digit) => cursor.hasNumbers() && cursor.digit(digit),
    });
    return () => {
      detachKeys();
      unregister();
      cursor.dispose();
      if (node) delete node.dataset.timelineScroller;
    };
  }, [viewport, listRef, environmentId, threadId]);

  return (
    <div
      ref={layerRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-10 overflow-clip"
    />
  );
}

/** One quote for each reply in the selection. The note goes to the last one. */
function citeWith(
  cursor: ReadingController,
  viewport: HTMLElement,
  latest: RefObject<{
    readonly threadRef: ScopedThreadRef | null;
    readonly onCite: Parameters<typeof TimelineCursor>[0]["onCite"];
    readonly m: ReturnType<typeof useMessages>;
  }>,
  withNote: boolean,
): FocusLevelCommandHandler {
  return (event) => {
    // The focused link or button gets its own Enter.
    if (!cursor.isActive() || cursor.onControl()) return false;
    if (event.repeat) return true;
    if (withNote && cursor.useSelection()) return true;
    const range = cursor.range();
    if (!range) return false;
    const { threadRef, onCite, m } = latest.current;
    if (!threadRef || !onCite) return true;
    const quotes = captureReplyRanges(viewport, range);
    if (quotes.length === 0) {
      toastManager.add({ type: "warning", title: m(NOT_CITABLE) });
      return true;
    }
    if (quotes.some(({ selector }) => selector.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH)) {
      toastManager.add({ type: "warning", title: m(TOO_LONG) });
      return true;
    }
    for (const [index, { source, selector, range: quoted }] of quotes.entries()) {
      const citation: AssistantCitation = {
        version: 1,
        ...threadRef,
        messageId: MessageId.make(source.dataset.assistantCitationSource!),
        ...selector,
      };
      const noted = withNote && index === quotes.length - 1;
      if (!onCite(citation, noted ? { source, range: quoted, viewport } : null)) return true;
    }
    cursor.cited(!withNote);
    return true;
  };
}
