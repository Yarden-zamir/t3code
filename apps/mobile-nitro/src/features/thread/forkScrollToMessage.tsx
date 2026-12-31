import {
  scrollTargets,
  scrollTargetsAbove,
  type ScrollTargetKind,
} from "@t3tools/client-runtime/fork/scrollTargets";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { useCallback, useEffect, useRef, useState } from "react";
import { type ListDataSource, Text, View, type ViewRef } from "nitro-ui-renderer";
import type { View as NativeView } from "nitro-ui-renderer/hybrids";

import { useMessages } from "../../i18n/messages.ts";
import { GlassSurface } from "../../ui/GlassSurface.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";

/*
 * Fork: the "Scroll to message" pill at the top of a chat, as on web. The menu has no "First unread
 * message": this app records no visits, so `lastVisitedAt` does not know what was read here.
 */

const START_SLACK = 4;
/** A change shows once it held this long, so a scroll or a stream passing by never flickers. */
const HOLD_MS = 150;
const MENU_KINDS = ["reply", "own"] as const satisfies ReadonlyArray<ScrollTargetKind>;

// The native list tells no row positions. Each drawn feed entry registers its view, by entry id.
const drawnRows = new Map<string, NativeView>();
const scrollListeners = new Set<() => void>();

/** The ref of a feed entry's outer view. A reused cell moves its view to the new entry. */
export function useForkRowRef(entryId: string) {
  return useCallback(
    (view: NativeView | null) => {
      if (view === null) return;
      drawnRows.set(entryId, view);
      return () => {
        if (drawnRows.get(entryId) === view) drawnRows.delete(entryId);
      };
    },
    [entryId],
  );
}

/** For the timeline's list. */
export const forkTimelineScroll = {
  /** Its `onScroll`. */
  note: () => {
    for (const listener of scrollListeners) listener();
  },
  /** Its top padding. A message that a jump put at the top gets more, so the pill never covers it. */
  topRoom: (jump: object | null) => (jump === null ? 8 : 48),
};

type SourceMessage = Parameters<typeof scrollTargets>[0]["messages"][number];
interface FeedRow {
  readonly key: string;
  readonly message: SourceMessage | null;
}

function feedRows<Types>(source: ListDataSource<Types>): ReadonlyArray<FeedRow> {
  return Array.from({ length: source.itemCount }, (_, index) => {
    const { key, data } = source.getItem(index) as {
      readonly key: string;
      readonly data: {
        readonly entry?: { readonly type: string; readonly message?: SourceMessage };
      } | null;
    };
    const entry = data?.entry;
    return { key, message: entry?.type === "message" ? (entry.message ?? null) : null };
  });
}

type Frame = ReturnType<NativeView["getFrameInWindow"]>;

/**
 * The frames of the drawn rows that are in the list. Android's list also keeps cells that it put
 * away, at their old place, and nothing tells them apart. Only cells in the list move with the
 * host of the list, so this moves the host and back, which draws nothing in between. On iOS a cell
 * that was put away stays in the list, at its true place.
 */
function listedFrames(host: NativeView | undefined): ReadonlyMap<string, Frame> {
  const read = () => new Map([...drawnRows].map(([id, view]) => [id, view.getFrameInWindow()]));
  const frames = read();
  if (Platform.OS !== "android" || host === undefined) return frames;
  const { x, y, z } = host.translation;
  host.setTranslation(x, y + 100, z);
  const moved = read();
  host.setTranslation(x, y, z);
  return new Map([...frames].filter(([id, frame]) => moved.get(id)?.y !== frame.y));
}

/** The targets that start above `area`, or null while no row tells where the list is. */
function readAbove(rows: ReadonlyArray<FeedRow>, frames: ReadonlyMap<string, Frame>, area: Frame) {
  const messages = rows.flatMap((row) => (row.message === null ? [] : [row.message]));
  const targets = scrollTargets({ messages, visit: null, historyComplete: true });
  const first = rows.findIndex((row) => {
    const frame = frames.get(row.key);
    return frame !== undefined && frame.y + frame.height > area.y && frame.y < area.y + area.height;
  });
  if (first < 0) return null;
  const firstTop = frames.get(rows[first]?.key ?? "")?.y ?? area.y;
  return scrollTargetsAbove(targets, (messageId) => {
    const index = rows.findIndex((row) => row.message?.id === messageId);
    return index === first ? firstTop < area.y - START_SLACK : index >= 0 && index < first;
  });
}

export function ForkScrollToMessage<Types>(props: {
  readonly threadRef: ScopedThreadRef;
  readonly rows: ListDataSource<Types>;
}) {
  const { threadRef, rows } = props;
  const theme = useTheme();
  const m = useMessages();
  const { top } = useSafeArea("top");
  const markerRef = useRef<ViewRef | null>(null);
  const [above, setAbove] = useState<ReturnType<typeof scrollTargetsAbove>>([]);

  useEffect(() => {
    let feed = feedRows(rows);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let shown = "";
    let held = "";
    const measure = () => {
      timer = undefined;
      const marker = markerRef.current;
      const next =
        marker === null
          ? null
          : readAbove(feed, listedFrames(marker.parent), marker.getFrameInWindow());
      if (next === null) return;
      const key = next.map((target) => `${target.kind}:${target.messageId}`).join();
      if (key !== held) {
        held = key;
        if (key !== shown) schedule();
      } else if (key !== shown) {
        shown = key;
        setAbove(next);
      }
    };
    // A stream or a fling sends an event per frame, and this reads the rows a few times a second.
    const schedule = () => {
      timer ??= setTimeout(measure, HOLD_MS);
    };
    schedule();
    scrollListeners.add(schedule);
    const stopRows = rows.subscribe(() => {
      feed = feedRows(rows);
      schedule();
    });
    return () => {
      scrollListeners.delete(schedule);
      stopRows();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [rows]);

  const [primary] = above;
  const labels: Record<(typeof MENU_KINDS)[number], string> = {
    reply: m(msg("Last message from the agent")),
    own: m(msg("Last message from you")),
  };
  const go = (messageId: string) =>
    requestThreadMessageJump(scopedThreadKey(threadRef), messageId as MessageId);
  const pill =
    primary === undefined ? null : (
      <GlassSurface
        cornerRadius={18}
        interactive
        layout={{
          position: "absolute",
          top: Platform.OS === "android" ? 6 : top + 6,
          alignSelf: "center",
          height: 36,
          flexDirection: "row",
          alignItems: "center",
        }}
      >
        <Pressable
          onPress={() => go(primary.messageId)}
          layout={{
            height: 36,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingLeft: 14,
            paddingRight: 8,
          }}
        >
          <Icon name="chevron.up" size={12} color={theme.iconMuted} />
          <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
            {primary.kind === "own" ? labels.own : m(msg("Scroll to message"))}
          </Text>
        </Pressable>
        <View
          layout={{
            width: 36,
            height: 36,
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
          }}
          style={{ cornerRadius: 18 }}
        >
          <Icon name="chevron.down" size={11} color={theme.iconMuted} />
          <MenuOverlay
            accessibilityTitle={m(msg("Choose the message to scroll to"))}
            items={MENU_KINDS.filter((kind) => above.some((target) => target.kind === kind)).map(
              (kind) => ({ id: kind, title: labels[kind], group: "", on: false }),
            )}
            onSelect={(id) => {
              const target = above.find((candidate) => candidate.kind === id);
              if (target) go(target.messageId);
            }}
          />
        </View>
      </GlassSurface>
    );
  // The Android host lifts every short child with the keyboard, so there the pill sits in a tall
  // one, which lets touches through. On iOS that view would take them.
  return Platform.OS === "android" ? (
    <View ref={markerRef} layout={{ position: "absolute", top, bottom: 0, left: 0, right: 0 }}>
      {pill}
    </View>
  ) : (
    <>
      <View ref={markerRef} layout={{ position: "absolute", top, bottom: 0, left: 0, width: 0 }} />
      {pill}
    </>
  );
}
