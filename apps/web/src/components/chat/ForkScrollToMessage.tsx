import { useAtomValue } from "@effect/atom-react";
import type { LegendListRef } from "@legendapp/list/react";
import {
  scrollTargets,
  scrollTargetsAbove,
  type ScrollTargetKind,
  type ScrollTargets,
  type ScrollTargetVisit,
} from "@t3tools/client-runtime/fork/scrollTargets";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ForkKeybindingCommand } from "@t3tools/contracts/forkKeybindings";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useState, type RefObject } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { isElementOfAnyWindow } from "../../lib/ownerWindow";
import { isInSideChatPane } from "../../lib/sideChatPane";
import { observeResize } from "../../lib/observeResize";
import { cursorOfChat } from "../focusLevels/reading/cursorOfChat";
import { ShortcutTooltip, useMenuItemShortcut } from "../focusLevels/ShortcutHint";
import { registerFocusLevelCommands } from "../focusLevels/useFocusLevelShortcuts";
import { Button } from "../ui/button";
import { Group } from "../ui/group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import type { ForkMessageLinkRequest } from "./ForkMessageLinkTarget";
import { forkUnreadVisitAtom } from "./forkUnreadVisit";
import type { MessagesTimelineHistoryControls } from "./MessagesTimeline";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { useThreadFindOpen } from "./threadFindStore";
import type { TimelineViewport } from "./timelineViewport";

/*
 * Fork: the "Scroll to message" pill at the top of the timeline, the counterpart of "Scroll to
 * end". It goes to the message through the jump of a message link, which survives a stream.
 */

const COMMANDS = {
  reply: "timeline.scrollToReply",
  unread: "timeline.scrollToUnread",
  own: "timeline.scrollToOwnMessage",
} as const satisfies Record<ScrollTargetKind, ForkKeybindingCommand>;
/** Where the keys work, so the pill and its menu show them. */
const KEY_CONTEXT = { timelineFocus: true };
const MENU_ORDER = ["reply", "own", "unread"] as const satisfies ReadonlyArray<ScrollTargetKind>;

/** Room above the message: the pill stays there while another target is still above. */
const TOP_ROOM_PX = 40;
/** A start that is cut off by less than this counts as on screen. */
const START_SLACK_PX = 4;
/** A change shows once it held this long, so a scroll or a stream passing by never flickers. */
const HOLD_MS = 150;

const NO_VISIT_ATOM = Atom.make(null);

interface Above {
  readonly kinds: ReadonlyArray<ScrollTargetKind>;
  /** The pill's distance from the top, below a banner. */
  readonly top: number;
}
const NOTHING_ABOVE: Above = { kinds: [], top: 0 };

function useTargetLabels(): Record<ScrollTargetKind, string> {
  const gt = useGT();
  return {
    reply: gt`Last message from the agent`,
    own: gt`Last message from you`,
    unread: gt`First unread message`,
  };
}

interface Jump {
  readonly link: ForkMessageLinkRequest;
  /** The message link of the address at the time. A newer one wins over this jump. */
  readonly over: string | undefined;
  /** The sent message that the view was anchored to at the time. A newer one wins too. */
  readonly anchor: string | null;
}

const endJump = (jump: Jump | null): Jump | null =>
  jump === null || jump.link.ended ? jump : { ...jump, link: { ...jump.link, ended: true } };

/** How far a banner reaches into the timeline from its top. */
function bannerClearance(scrollNode: HTMLElement): number {
  const banner = bannerLane(scrollNode)?.getBoundingClientRect();
  return banner && banner.height > 0
    ? Math.max(0, banner.bottom - scrollNode.getBoundingClientRect().top)
    : 0;
}
const bannerLane = (scrollNode: HTMLElement) =>
  scrollNode.closest("[data-chat-canvas]")?.querySelector<HTMLElement>(".chat-banner-lane") ?? null;

let jumpCount = 0;

/**
 * Puts the pill over a timeline. Spread `props` over the props of its `MessagesTimeline`, and
 * render `pill` beside it.
 */
export function useForkScrollToMessage(
  timeline: {
    readonly routeThreadKey: string;
    readonly listRef: RefObject<LegendListRef | null>;
    readonly forkMessageLink?: ForkMessageLinkRequest | null;
    readonly historyControls?: MessagesTimelineHistoryControls | undefined;
    readonly onViewportAttach?: (viewport: TimelineViewport) => () => void;
    readonly anchorMessageId?: string | null;
  },
  threadRef: ScopedThreadRef | null,
) {
  const {
    routeThreadKey,
    forkMessageLink = null,
    onViewportAttach,
    anchorMessageId = null,
  } = timeline;
  const [viewport, setViewport] = useState<TimelineViewport | null>(null);
  const [storedJump, setJump] = useState<Jump | null>(null);
  const kept =
    storedJump?.link.threadKey === routeThreadKey && storedJump.over === forkMessageLink?.key
      ? storedJump
      : null;
  const jump = anchorMessageId !== null && anchorMessageId !== kept?.anchor ? endJump(kept) : kept;
  // Kept, it would run again on the next visit of its thread.
  if (jump !== storedJump) setJump(jump);
  const attach = useStableCallback((next: TimelineViewport) => {
    const detach = onViewportAttach?.(next);
    // A scroll, "Scroll to end", the cursor and the minimap: the newest wish wins.
    const stop = next.subscribe(() => setJump(endJump));
    setViewport(next);
    return () => {
      stop();
      detach?.();
      setViewport((current) => (current === next ? null : current));
    };
  });
  const scrollTo = useStableCallback((messageId: string) => {
    // At once: until the row is in place, a stream would pull the view back to the end.
    // It also ends an earlier jump.
    if (!viewport) return;
    viewport.navigate({ releasesFollow: true });
    const { scrollNode } = viewport;
    jumpCount += 1;
    setJump({
      over: forkMessageLink?.key,
      anchor: anchorMessageId,
      link: {
        target: {
          _tag: "message",
          messageId: MessageId.make(messageId),
          room: () => bannerClearance(scrollNode) + TOP_ROOM_PX,
          onArrive: (rowId) => cursorOfChat(scrollNode)?.startAt(rowId),
        },
        key: `scroll-to-message:${jumpCount}`,
        threadKey: routeThreadKey,
        synced: true,
      },
    });
  });
  return {
    props: { forkMessageLink: jump?.link ?? forkMessageLink, onViewportAttach: attach },
    pill:
      viewport === null ? null : (
        <ScrollToMessagePill
          key={routeThreadKey}
          viewport={viewport}
          listRef={timeline.listRef}
          threadRef={threadRef}
          historyComplete={timeline.historyControls?.hasMoreHistory !== true}
          onScrollTo={scrollTo}
        />
      ),
  };
}

/** Reads the targets of the shown rows, once per change of the rows. */
function createTargetReader(
  listRef: RefObject<LegendListRef | null>,
  options: Omit<Parameters<typeof scrollTargets>[0], "messages">,
) {
  let rows: ReadonlyArray<MessagesTimelineRow> | undefined;
  let targets: ScrollTargets = { reply: null, unread: null, own: null };
  const indexes = new Map<string, number>();
  return () => {
    const state = listRef.current?.getState();
    const next = state?.data as ReadonlyArray<MessagesTimelineRow> | undefined;
    if (next !== rows) {
      rows = next;
      indexes.clear();
      const messages = (next ?? []).flatMap((row, index) => {
        if (row.kind !== "message") return [];
        indexes.set(row.message.id, index);
        return [row.message];
      });
      targets = scrollTargets({ ...options, messages });
    }
    return { state, targets, indexOf: (messageId: string) => indexes.get(messageId) };
  };
}

function ScrollToMessagePill(props: {
  readonly viewport: TimelineViewport;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly threadRef: ScopedThreadRef | null;
  readonly historyComplete: boolean;
  readonly onScrollTo: (messageId: string) => void;
}) {
  const { viewport, listRef, threadRef, historyComplete, onScrollTo } = props;
  const gt = useGT();
  const enabled = useClientSettings((settings) => settings.scrollToMessage);
  const finding = useThreadFindOpen(threadRef, true);
  const visit = useAtomValue(
    threadRef === null ? NO_VISIT_ATOM : forkUnreadVisitAtom(threadKey(threadRef)),
  );

  const go = (kind: ScrollTargetKind) => {
    const messageId = createTargetReader(listRef, { visit, historyComplete })().targets[kind];
    if (messageId !== null) onScrollTo(messageId);
    return messageId !== null;
  };
  const runCommand = useStableCallback((kind: ScrollTargetKind, event: KeyboardEvent) => {
    const { scrollNode } = viewport;
    // A key acts on the chat that has focus, the command palette on the main one.
    const mine = isElementOfAnyWindow(event.target)
      ? scrollNode.contains(event.target)
      : !isInSideChatPane(scrollNode) && scrollNode.ownerDocument === document;
    if (!mine) return false;
    if (event.repeat || go(kind)) return true;
    toastManager.add({
      type: "info",
      title: {
        reply: gt`No message from the agent yet`,
        own: gt`No message from you in the loaded part of the thread`,
        unread: gt`No unread message`,
      }[kind],
    });
    return true;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the keyboard commands of this timeline
  useEffect(
    () =>
      registerFocusLevelCommands({
        [COMMANDS.reply]: (event) => runCommand("reply", event),
        [COMMANDS.own]: (event) => runCommand("own", event),
        [COMMANDS.unread]: (event) => runCommand("unread", event),
      }),
    [runCommand],
  );

  // Mounted only while it can show, so nothing measures the chat otherwise.
  if (!enabled || finding) return null;
  return (
    <ShownPill
      viewport={viewport}
      listRef={listRef}
      visit={visit}
      historyComplete={historyComplete}
      onGo={go}
    />
  );
}

function ShownPill(props: {
  readonly viewport: TimelineViewport;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly visit: ScrollTargetVisit | null;
  readonly historyComplete: boolean;
  readonly onGo: (kind: ScrollTargetKind) => void;
}) {
  const { viewport, listRef, visit, historyComplete, onGo: go } = props;
  const gt = useGT();
  const labels = useTargetLabels();
  const [above, setAbove] = useState(NOTHING_ABOVE);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the scroll position and the row layout of the list, which live outside React
  useEffect(() => {
    const { scrollNode } = viewport;
    const view = scrollNode.ownerDocument.defaultView ?? window;
    const read = createTargetReader(listRef, { visit, historyComplete });
    let frame: number | null = null;
    let timer: number | undefined;
    let waitingFor: string | null = null;
    const measure = () => {
      frame = null;
      const { state, targets, indexOf } = read();
      if (!state) return;
      const area = scrollNode.getBoundingClientRect();
      const top = bannerClearance(scrollNode);
      const next: Above = {
        kinds: scrollTargetsAbove(targets, (messageId) => {
          const index = indexOf(messageId);
          if (index === undefined) return false;
          const row = state.elementAtIndex(index);
          return row
            ? row.getBoundingClientRect().top < area.top + top - START_SLACK_PX
            : index < state.start;
        }).map((target) => target.kind),
        top,
      };
      const key = `${next.kinds.join()}:${next.top}`;
      if (key === waitingFor) return;
      waitingFor = key;
      view.clearTimeout(timer);
      timer = view.setTimeout(() => setAbove(next), HOLD_MS);
    };
    const schedule = () => {
      frame ??= view.requestAnimationFrame(measure);
    };
    schedule();
    scrollNode.addEventListener("scroll", schedule, { passive: true });
    const stopSize = listRef.current?.getState().listen("totalSize", schedule);
    const banner = bannerLane(scrollNode);
    const stopResize = observeResize(banner ? [scrollNode, banner] : scrollNode, schedule);
    return () => {
      scrollNode.removeEventListener("scroll", schedule);
      stopSize?.();
      stopResize();
      if (frame !== null) view.cancelAnimationFrame(frame);
      view.clearTimeout(timer);
    };
  }, [viewport, listRef, visit, historyComplete]);

  const [primary] = above.kinds;
  if (primary === undefined) return null;
  return (
    <div
      className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex select-none justify-center py-1.5"
      style={{ top: above.top }}
    >
      <Group className="pointer-events-auto" data-scroll-to-message={primary}>
        <ShortcutTooltip
          command={COMMANDS[primary]}
          context={KEY_CONTEXT}
          label={labels[primary]}
          side="bottom"
          render={
            <Button
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => go(primary)}
              size="xs"
              variant="glass"
            />
          }
        >
          <ChevronUpIcon className="size-3.5" />
          {primary === "reply" ? gt`Scroll to message` : labels[primary]}
        </ShortcutTooltip>
        <Menu>
          <MenuTrigger
            render={
              <Button aria-label={gt`Choose the message to scroll to`} size="xs" variant="glass" />
            }
          >
            <ChevronDownIcon className="size-3" />
          </MenuTrigger>
          <MenuPopup align="end">
            {MENU_ORDER.filter((kind) => above.kinds.includes(kind)).map((kind) => (
              <TargetItem key={kind} kind={kind} label={labels[kind]} onSelect={go} />
            ))}
          </MenuPopup>
        </Menu>
      </Group>
    </div>
  );
}

function TargetItem(props: {
  readonly kind: ScrollTargetKind;
  readonly label: string;
  readonly onSelect: (kind: ScrollTargetKind) => void;
}) {
  const shortcut = useMenuItemShortcut(COMMANDS[props.kind], KEY_CONTEXT);
  return (
    <MenuItem {...shortcut.props} onClick={() => props.onSelect(props.kind)}>
      {props.label}
      {shortcut.hint ? <span className="ms-auto ps-3">{shortcut.hint}</span> : null}
    </MenuItem>
  );
}
