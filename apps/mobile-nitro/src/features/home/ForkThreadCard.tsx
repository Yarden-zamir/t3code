/**
 * Fork: a thread card in the layout of `threadCardLayouts.mobile`. It draws what `threadCardLines`
 * already worked out for the row, so a status, a badge or a title looks and acts the same in it.
 */
import { minuteTick } from "@t3tools/client-runtime/clock";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadHasUnseenCompletion } from "@t3tools/client-runtime/state/thread-list";
import { snoozeWakeLabel } from "@t3tools/client-runtime/state/thread-settled";
import {
  resolveThreadCardInfo,
  type ThreadCardInfo,
} from "@t3tools/client-runtime/thread-card-info";
import type {
  SidebarRowItemForm,
  SidebarRowItemId,
} from "@t3tools/client-runtime/thread-row-layout";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type {
  MobileThreadCardElement,
  MobileThreadCardLayout,
} from "@t3tools/contracts/slotLayout";
import { formatModelSlugName } from "@t3tools/shared/model";
import { msg, type Msg } from "gt-i18n";
import { type ComponentProps, type ReactNode, useSyncExternalStore } from "react";
import { Text, View } from "nitro-ui-renderer";

import type { MessageResolver } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { AccessibilityTitle } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import type { Theme } from "../../ui/theme.ts";
import {
  ThreadHostPressureIcon,
  type ThreadHostPressureNote,
} from "../thread/ThreadHostPressureIcon.tsx";
import { resolveThreadListRowStatus } from "./forkTerminalProgram.ts";
import { renderThreadRowToken, type ThreadRowItemContent } from "./ThreadRowLines.tsx";

/** The parts of a row's props that the card reads itself. */
export interface ThreadCardSource {
  readonly thread: EnvironmentThreadShell;
  readonly pinned: boolean;
  readonly hasQueuedMessages: boolean;
  readonly context: { readonly yourTurn?: boolean };
  /** Set in a thread group, whose rows show only what differs, as on web. */
  readonly outline?: unknown;
  readonly live?: { readonly hostPressure: ThreadHostPressureNote | null };
}

const METADATA_LINE_HEIGHT = 17;
const FADE_OPACITY = 0.55;
const FADE_STYLE = { opacity: FADE_OPACITY } as const;
const CARD_LAYOUT = { gap: 4 } as const;
const ROW_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
  minHeight: METADATA_LINE_HEIGHT,
} as const;
const START_LAYOUT = {
  flex: 1,
  minWidth: 0,
  flexDirection: "row",
  alignItems: "center",
  gap: 6,
} as const;
const END_LAYOUT = { flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 6 } as const;
const ITEM_LAYOUT = { flexShrink: 0 } as const;
const TEXT_ITEM_LAYOUT = { flexShrink: 1, minWidth: 0 } as const;
// The title keeps room for a few letters beside items that do not shrink.
const TITLE_LAYOUT = { flexShrink: 1, minWidth: 48 } as const;
// The right group keeps its size, so a long text there would push the title out.
const END_TEXT_LAYOUT = { maxWidth: 140 } as const;
const META_LAYOUT = { flexDirection: "row", alignItems: "center", gap: 4 } as const;
const UNREAD_LAYOUT = { width: 7, height: 7 } as const;
const STATUS_LAYOUT = { flexDirection: "row", alignItems: "center", gap: 6 } as const;
// The match under a title starts where the title of the built-in card does, after the icon.
const MATCH_LAYOUT = { marginLeft: -28 } as const;

const TEXT_ELEMENTS: ReadonlySet<MobileThreadCardElement> = new Set([
  "project",
  "branch",
  "machine",
  "model",
  "goal",
  "error",
]);

const ACCESS: Record<RuntimeMode, { readonly icon: string; readonly label: string | Msg }> = {
  "approval-required": { icon: "lock", label: msg("Supervised") },
  "auto-accept-edits": { icon: "pencil", label: msg("Auto-accept edits") },
  auto: { icon: "checkmark.shield", label: msg("Auto") },
  "full-access": { icon: "lock.open", label: msg("Full access") },
};

/** The time to a limit reset. It ticks itself, because the row of a limited thread has no clock. */
function TimeUntil({
  timestamp,
  m,
  ...text
}: ComponentProps<typeof Text> & { readonly timestamp: string; readonly m: MessageResolver }) {
  const label = useSyncExternalStore(minuteTick.subscribe, () =>
    snoozeWakeLabel(timestamp, { now: new Date().toISOString() }, m),
  );
  return <Text {...text}>{label}</Text>;
}

export function ForkThreadCard(props: {
  readonly layout: MobileThreadCardLayout;
  readonly source: ThreadCardSource;
  readonly content: ThreadRowItemContent;
  /** The status of the row; without one, the time stands in its place. */
  readonly status?: ReactNode;
  readonly error?: { readonly text: string; readonly color: string } | null;
  readonly belowTitle?: ReactNode;
  readonly projectIconReplacement?: ReactNode;
  readonly theme: Theme;
  readonly m: MessageResolver;
}) {
  const { layout, source, content, error = null, theme, m } = props;
  const { thread } = source;
  const info = resolveThreadCardInfo(thread);
  const fade = content.fade === true;
  const color = content.tone?.tertiary ?? theme.tertiary;
  const token = (id: SidebarRowItemId, form: SidebarRowItemForm | null) =>
    renderThreadRowToken({ id, form, key: id }, content, theme, m);

  const lineStyle = {
    fontSize: 13,
    lineHeight: METADATA_LINE_HEIGHT,
    numberOfLines: 1,
    iosRenderer: "core-text",
    ellipsizeMode: "tail",
    layout: TEXT_ITEM_LAYOUT,
    style: fade ? FADE_STYLE : undefined,
  } as const;
  const line = (text: string, textColor: string) => (
    <Text {...lineStyle} color={textColor}>
      {text}
    </Text>
  );
  const meta = (icon: string, label: string, text?: ReactNode, textColor = color) => (
    <View layout={META_LAYOUT}>
      <Icon name={icon} size={12} color={textColor} opacity={fade ? FADE_OPACITY : 1} />
      {typeof text === "string" ? line(text, textColor) : text}
      <AccessibilityTitle title={label} />
    </View>
  );

  const element = (name: MobileThreadCardElement, card: ThreadCardInfo): ReactNode => {
    switch (name) {
      case "favicon":
        return content.project === null
          ? null
          : (props.projectIconReplacement ?? token("projectIcon", null));
      case "title":
        return (
          <>
            {token("title", "truncate")}
            {props.belowTitle ? (
              <View layout={content.project === null ? undefined : MATCH_LAYOUT}>
                {props.belowTitle}
              </View>
            ) : null}
          </>
        );
      case "branch":
        return token("branch", "wide");
      case "status":
        return (
          <View layout={STATUS_LAYOUT}>
            {source.hasQueuedMessages ? (
              <Icon
                name="tray.and.arrow.up"
                size={12}
                color={color}
                opacity={fade ? FADE_OPACITY : 1}
              />
            ) : null}
            {props.status ?? token("time", null)}
          </View>
        );
      case "pin":
        return source.pinned ? (
          <Icon name="pin" size={11} color={color} opacity={fade ? FADE_OPACITY : 1} />
        ) : null;
      case "hostPressure": {
        const note = source.live?.hostPressure ?? null;
        return note === null ? null : (
          <ThreadHostPressureIcon note={note} opacity={fade ? FADE_OPACITY : 1} />
        );
      }
      case "model":
        return line(formatModelSlugName(thread.modelSelection.model), color);
      case "access":
        return meta(ACCESS[card.access].icon, m(ACCESS[card.access].label));
      case "plan":
        return card.plan === null
          ? null
          : card.plan === "ready"
            ? meta("list.bullet", m(msg("Plan ready")), undefined, theme.primaryText)
            : meta("list.bullet", m(msg("Plan mode")));
      case "backgroundTasks":
        return card.backgroundTaskCount === null
          ? null
          : meta("timer", m(msg("Background tasks")), String(card.backgroundTaskCount));
      case "subagents":
        return card.subagentCount === null
          ? null
          : meta("robot", m(msg("Running subagents")), String(card.subagentCount));
      case "goal":
        return card.goal === null
          ? null
          : meta(
              "target",
              m(msg({ context: "thread status, working toward a goal" })`Goal`),
              card.goal.objective,
            );
      case "lineage":
        return card.lineage === null
          ? null
          : card.lineage === "fork"
            ? meta("arrow.triangle.branch", m(msg("Forked from another thread")))
            : meta("robot", m(msg("Subagent of another thread")));
      case "limitReset":
        return card.limitResetAt === null
          ? null
          : meta(
              "clock",
              m(msg("Usage limit resets")),
              <TimeUntil
                {...lineStyle}
                timestamp={card.limitResetAt}
                m={m}
                color={theme.warningForeground}
              />,
              theme.warningForeground,
            );
      case "error":
        return card.error === null ? null : line(card.error, error?.color ?? theme.danger);
      case "unread":
        return source.context.yourTurn !== true &&
          resolveThreadListRowStatus(thread) === "ready" &&
          threadHasUnseenCompletion(thread) ? (
          <View
            layout={UNREAD_LAYOUT}
            style={{ background: theme.primaryText, cornerRadius: 3.5 }}
          />
        ) : null;
      case "age":
        return meta(
          "calendar",
          m(msg({ context: "label before how long ago a thread was started" })`Started`),
          <RelativeTimeText {...lineStyle} timestamp={card.createdAt} color={color} />,
        );
      case "messageCount":
        return card.messageCount === null
          ? null
          : meta(
              "bubble.left",
              m(msg({ context: "label of the number of messages in a thread" })`Messages`),
              String(card.messageCount),
            );
      case "project":
        return token("projectName", null);
      case "pullRequest":
        return token("pullRequest", null);
      case "issues":
        return token("issues", null);
      case "machine":
        return token("environment", "wide");
      case "providers":
        return token("agents", null);
    }
  };

  const group = (elements: ReadonlyArray<MobileThreadCardElement>, end: boolean) =>
    elements.map((name) => {
      const node = element(name, info);
      if (node === null) return null;
      const text = TEXT_ELEMENTS.has(name);
      return (
        <View
          key={name}
          layout={
            name === "title"
              ? TITLE_LAYOUT
              : !text
                ? ITEM_LAYOUT
                : end
                  ? END_TEXT_LAYOUT
                  : TEXT_ITEM_LAYOUT
          }
        >
          {node}
        </View>
      );
    });

  // The checkbox of the selection mode stands in for the project icon. A layout without the icon
  // gets it at its start, so it is never lost.
  const placesIcon =
    content.project !== null &&
    layout.rows.some((row) => row.start.includes("favicon") || row.end.includes("favicon"));
  const leading = placesIcon ? undefined : props.projectIconReplacement;
  const rows = layout.rows.map((row, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- a row has no identity but its place.
    <View key={index} layout={ROW_LAYOUT}>
      <View layout={START_LAYOUT}>
        {index === 0 ? leading : null}
        {group(row.start, false)}
      </View>
      {row.end.length === 0 ? null : <View layout={END_LAYOUT}>{group(row.end, true)}</View>}
    </View>
  ));
  return <View layout={CARD_LAYOUT}>{rows}</View>;
}
