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
import { eventDocument, isElementOfAnyWindow, isHTMLElementOfAnyWindow } from "~/lib/ownerWindow";
import { useForkCopyMessageLink } from "../chat/ForkCopyMessageLink";
import { useForkToggleMessagePin } from "../chat/ForkMessagePins";
import { threadFindStoreOf } from "../chat/threadFindStore";
import { toastManager } from "../ui/toast";
import { focusLevelOf, isTimelineOfComposer } from "./focusLevels";
import { setCursorOfChat } from "./reading/cursorOfChat";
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
const CLOSED_PAGE_HINT = msg(
  "Use the mouse here: this page opened before keyboard focus levels were on.",
);
const NOT_CITABLE = msg("Only assistant text can be cited");
const TOO_LONG = msg("Selection is too long to cite");

/** The one that the command palette acts on. */
let lastUsedTimeline: HTMLElement | null = null;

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
  const announcerRef = useRef<HTMLDivElement>(null);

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
      pageHint: (entered) => latest.current.m(entered ? PAGE_HINT : CLOSED_PAGE_HINT),
      announce: (text) => {
        if (announcerRef.current) announcerRef.current.textContent = text;
      },
    });
    setCursorOfChat(viewport, cursor);
    const isThisThread = () =>
      latest.current.threadRef?.threadId === threadId &&
      latest.current.threadRef?.environmentId === environmentId;
    const onFocusIn = () => {
      lastUsedTimeline = viewport;
    };
    viewport.addEventListener("focusin", onFocusIn);
    if (viewport.contains(viewport.ownerDocument.activeElement)) onFocusIn();
    /** Every timeline of every window hears each command, and one of them answers. */
    const isOwn = ({ target }: Event) =>
      target === null
        ? lastUsedTimeline === viewport
        : isElementOfAnyWindow(target) && viewport.contains(target);
    const own =
      (handler: FocusLevelCommandHandler): FocusLevelCommandHandler =>
      (event) =>
        isOwn(event) && handler(event);
    /** Also from the composer below it, for a key that the user bound to more places. */
    const isNear = (event: Event) =>
      isOwn(event) ||
      (focusLevelOf(event.target) === "composer"
        ? isTimelineOfComposer(viewport, event.target)
        : lastUsedTimeline === viewport && eventDocument(event) === viewport.ownerDocument);
    const unregister = registerFocusLevelCommands({
      "timeline.previous": own((event) => cursor.move(-1, event.repeat)),
      "timeline.next": own((event) => cursor.move(1, event.repeat)),
      "timeline.extendUp": own(() => cursor.extend(-1)),
      "timeline.extendDown": own(() => cursor.extend(1)),
      "timeline.extendLeft": own(() => cursor.extend(-1, "word")),
      "timeline.extendRight": own(() => cursor.extend(1, "word")),
      "timeline.previousMessage": own(() => cursor.message(-1)),
      "timeline.nextMessage": own(() => cursor.message(1)),
      "timeline.deeper": own((event) => cursor.narrower(event.repeat)),
      "timeline.shallower": own((event) => cursor.wider(event.repeat)),
      "timeline.nextThing": own((event) => cursor.thing(1, event.repeat)),
      "timeline.previousThing": own((event) => cursor.thing(-1, event.repeat)),
      "timeline.cite": own(citeWith(cursor, viewport, latest, false)),
      "timeline.citeWithNote": own(citeWith(cursor, viewport, latest, true)),
      "focus.up": (event) => {
        // An Escape that closed a dialog arrives here late, when the chat has the focus again.
        if (event.target !== null && isOwn(event)) return cursor.leave();
        return (
          focusLevelOf(event.target) === "composer" &&
          isTimelineOfComposer(viewport, event.target) &&
          cursor.enter()
        );
      },
      "timeline.copyMessageLink": (event) =>
        !event.repeat &&
        isThisThread() &&
        isNear(event) &&
        latest.current.copyMessageLink(cursor.messageRow()?.message?.id),
      "timeline.pinMessage": (event) =>
        !event.repeat &&
        isThisThread() &&
        isNear(event) &&
        latest.current.toggleMessagePin(cursor.messageRow()?.message),
      "timeline.jumpToLatest": own(() => {
        if (!cursor.isActive()) return false;
        cursor.leaveChat();
        // The chat follows new text again once it arrives at its end, so it has to leave it first.
        latest.current.onIsAtEndChange?.(false);
        latest.current.onIsAtEndChange?.(true);
        void listRef.current?.scrollToEnd({ animated: true });
        return true;
      }),
    });
    const view = viewport.ownerDocument.defaultView ?? window;
    const detachKeys = attachFocusLevelKeys(view, {
      // The find bar closes first.
      takesEscape: (event) =>
        isOwn(event) &&
        cursor.isActive() &&
        threadFindStoreOf(view).getState().threadKey !== viewport.dataset.threadFindKey,
      takesKey: (event) => isOwn(event) && cursor.takesKey(event),
    });
    return () => {
      detachKeys();
      unregister();
      setCursorOfChat(viewport, null);
      cursor.dispose();
      viewport.removeEventListener("focusin", onFocusIn);
      if (lastUsedTimeline === viewport) lastUsedTimeline = null;
      if (node) delete node.dataset.timelineScroller;
    };
  }, [viewport, listRef, environmentId, threadId]);

  return (
    <>
      <div
        ref={layerRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-10 overflow-clip"
      />
      <div ref={announcerRef} aria-live="polite" className="sr-only select-none" />
    </>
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
    return cursor.command(cite);
  };
  function cite(): boolean {
    // Enter on a piece that is one thing uses it, and there is no text to cite.
    if (withNote && (cursor.openSelected() || cursor.onClosedPage())) return true;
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
  }
}
