import type { ThreadCardInfo } from "@t3tools/client-runtime/thread-card-info";
import type { SlotLayout, ThreadCardElement } from "@t3tools/contracts/slotLayout";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  BotIcon,
  CalendarIcon,
  ClockIcon,
  GitForkIcon,
  LayersIcon,
  ListTodoIcon,
  MessageSquareIcon,
  TargetIcon,
} from "lucide-react";
import { useMessages, type Msg, mSource } from "gt-react";
import type { ComponentType, CSSProperties, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { AppIcon } from "../AppIcon";
import { formatShortTimestamp } from "../../timestampFormat";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { SlotLayoutView } from "../SlotLayoutView";
import { MiddleTruncate } from "../ui/middle-truncate";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/**
 * Presentational parts of the sidebar thread card. The sidebar row and the
 * card builder preview both render these, so theme CSS that targets the card
 * (its classes and data attributes) styles the preview the same way.
 */

/** The clickable card surface. Carries `data-testid="sidebar-row-card"` in both users. */
export const THREAD_CARD_SURFACE_CLASS =
  "group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
export const THREAD_CARD_ACTIVE_CLASS =
  "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2";
export const THREAD_CARD_IDLE_CLASS =
  "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover";
/** Padding of the card content; a custom layout adds no height of its own. */
export const THREAD_CARD_CONTENT_CLASS =
  "relative z-10 px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)";
export const THREAD_CARD_TITLE_CLASS =
  "min-w-0 flex-1 text-start text-sm transition-opacity motion-reduce:transition-none";
/** The element that carries `data-sidebar-status`; themes draw it as a sticker. */
export const THREAD_CARD_STATUS_LABEL_CLASS =
  "flex items-center self-center justify-self-end tabular-nums text-secondary-label";
export const THREAD_CARD_PIN_CLASS = "size-3 shrink-0 text-muted-foreground/65";
/** Fork: sidebar row tooltips open after 150 ms, faster than the shared tooltip's default. */
export const SIDEBAR_TOOLTIP_DELAY_MS = 150;

type ThreadCardStatusIcon =
  | "connection"
  | "working"
  | "waiting"
  | "input"
  | "action"
  | "approval"
  | "failed"
  | "done"
  | "request"
  | "woke";

/** What a thread status means. Themes color a status by it, never by its translated label. */
export type ThreadStatusTone =
  | "info"
  | "neutral"
  | "warning"
  | "input"
  | "guest"
  | "error"
  | "success";

const THREAD_STATUS_TONE_COLOR: Record<ThreadStatusTone, string> = {
  info: "var(--info-foreground)",
  neutral: "var(--muted-foreground)",
  warning: "var(--warning-foreground)",
  input: "light-dark(var(--color-indigo-600), var(--color-indigo-300))",
  guest: "var(--guest-foreground)",
  error: "var(--error-foreground)",
  success: "var(--success-foreground)",
};

/**
 * Props for the `data-sidebar-status` element. Themes draw it as a sticker from
 * `data-sidebar-status-tone` and `--status-tone`, the tone's text color.
 */
export function threadCardStatusLabelProps(status: ThreadCardStatus | null) {
  return {
    "data-sidebar-status": status?.label,
    "data-sidebar-status-tone": status?.tone,
    style:
      status === null
        ? undefined
        : ({ "--status-tone": THREAD_STATUS_TONE_COLOR[status.tone] } as CSSProperties),
  };
}

export interface ThreadCardStatus {
  readonly label: string;
  readonly icon: ThreadCardStatusIcon | null;
  readonly className: string;
  readonly tone: ThreadStatusTone;
}

/** The status label inside the `data-sidebar-status` element. */
export function ThreadCardStatusBadge(props: {
  status: ThreadCardStatus;
  trailing?: ReactNode;
  /** Outline rows keep their room for the title. */
  iconOnly?: boolean;
}) {
  const { status } = props;
  return (
    <span className={cn("inline-flex items-center gap-1 font-medium", status.className)}>
      {status.icon === null ? null : (
        // Icons center on the line box; Inter's caps sit half a pixel above its middle.
        <AppIcon slot={`status.${status.icon}`} className="size-3.5 -translate-y-[0.5px]" />
      )}
      {/* Not a live region: a collapsed sidebar is inert, so
          BackgroundThreadAnnouncer and the open thread's timeline speak status changes. */}
      {props.iconOnly ? null : status.label}
      {props.trailing}
    </span>
  );
}

const THREAD_CARD_PROJECT_LABEL_CLASS = "min-w-0 truncate font-normal text-secondary-label text-xs";

/** The branch name with its leading icon (worktree or machine). */
export function ThreadCardBranch(props: { branch: string; leading: ReactNode }) {
  return (
    <>
      {props.leading}
      <span className="flex min-w-0 flex-1">
        <MiddleTruncate value={props.branch} showTitle={false} />
      </span>
    </>
  );
}

export function ThreadCardProjectLabel(props: { name: string; className?: string }) {
  return (
    <span
      className={cn(THREAD_CARD_PROJECT_LABEL_CLASS, props.className)}
      dir={textDirection(props.name)}
    >
      {props.name}
    </span>
  );
}

/** What each card element shows for one thread; null leaves the element out. */
export type ThreadCardElementNodes = { readonly [Element in ThreadCardElement]: ReactNode };

/** The elements that `threadCardInfoNodes` fills in. */
type ThreadCardInfoElement =
  | "model"
  | "access"
  | "plan"
  | "backgroundTasks"
  | "subagents"
  | "goal"
  | "lineage"
  | "limitReset"
  | "error"
  | "unread"
  | "age"
  | "messageCount";

/**
 * Wraps an element for its place in a custom layout. The `display: contents`
 * span adds no box; its `data-thread-card-element` lets themes style one
 * element, for example `[data-thread-card-element="terminal"] svg`.
 */
function layoutElement(element: ThreadCardElement, node: ReactNode): ReactNode {
  if (node === null || node === undefined) return null;
  return (
    <span data-thread-card-element={element} className="contents">
      {sizedElement(element, node)}
    </span>
  );
}

function sizedElement(element: ThreadCardElement, node: ReactNode): ReactNode {
  switch (element) {
    case "branch":
      // Keeps half the group so a long project name cannot squeeze the branch away.
      return <span className="flex min-w-[50%] flex-1 items-center gap-1.5 text-xs">{node}</span>;
    case "title":
      return <span className="flex min-w-0 flex-1 items-center gap-1.5">{node}</span>;
    case "providers":
      return (
        <span aria-hidden className="pointer-events-none inline-flex shrink-0">
          {node}
        </span>
      );
    case "favicon":
    case "project":
    case "draft":
    case "pin":
    case "status":
    case "hostPressure":
    case "terminal":
    case "pullRequest":
    case "issues":
    case "machine":
    case "model":
    case "access":
    case "plan":
    case "backgroundTasks":
    case "subagents":
    case "goal":
    case "lineage":
    case "limitReset":
    case "error":
    case "unread":
    case "age":
    case "messageCount":
      return node;
  }
}

/** The content of a card with a user-built layout. */
export function ThreadCardLayoutContent(props: {
  layout: SlotLayout<ThreadCardElement>;
  nodes: ThreadCardElementNodes;
}) {
  return (
    <SlotLayoutView
      layout={props.layout}
      renderElement={(element) => layoutElement(element, props.nodes[element])}
      className={THREAD_CARD_CONTENT_CLASS}
    />
  );
}

/** "3d" for "3 days ago" and "now" for "just now", as the sidebar status shows time. */
function compactRelativeTimeLabel(isoDate: string): string {
  const label = formatRelativeTimeLabel(isoDate, mSource);
  if (label === "just now") return "now";
  return label.endsWith(" ago") ? label.slice(0, -4) : label;
}

/** A small icon, with optional text, that explains itself on hover. */
function ThreadCardMeta(props: {
  icon: ComponentType<{ className?: string }>;
  label: string | Msg;
  text?: ReactNode;
  className?: string | undefined;
}) {
  const Icon = props.icon;
  const label = useMessages()(props.label);
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          className={cn(
            "inline-flex min-w-0 shrink-0 items-center gap-0.5 text-muted-foreground",
            props.className,
          )}
        />
      }
      delay={SIDEBAR_TOOLTIP_DELAY_MS}
      label={label}
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      {props.text === undefined ? null : <span className="truncate">{props.text}</span>}
    </SharedTooltipTrigger>
  );
}

const PLAN_LABELS = { mode: "Plan mode", ready: "Plan ready for review" } as const;

/** The optional elements that show thread facts, from `resolveThreadCardInfo` and client state. */
export function threadCardInfoNodes(input: {
  info: ThreadCardInfo;
  modelLabel: string;
  unread: boolean;
  timestampFormat: TimestampFormat;
}): Pick<ThreadCardElementNodes, ThreadCardInfoElement> {
  const { info } = input;
  const access = runtimeModeConfig[info.access];
  return {
    model: (
      <span className="min-w-0 max-w-[40%] shrink truncate text-muted-foreground">
        {input.modelLabel}
      </span>
    ),
    access: <ThreadCardMeta icon={access.icon} label={access.label} />,
    plan:
      info.plan === null ? null : (
        <ThreadCardMeta
          icon={ListTodoIcon}
          label={PLAN_LABELS[info.plan]}
          className={info.plan === "ready" ? "text-info" : undefined}
        />
      ),
    backgroundTasks:
      info.backgroundTaskCount === null ? null : (
        <ThreadCardMeta
          icon={LayersIcon}
          label={`${info.backgroundTaskCount} background ${info.backgroundTaskCount === 1 ? "task" : "tasks"}`}
          text={info.backgroundTaskCount}
        />
      ),
    subagents:
      info.subagentCount === null ? null : (
        <ThreadCardMeta
          icon={BotIcon}
          label={`${info.subagentCount} ${info.subagentCount === 1 ? "subagent" : "subagents"} running`}
          text={info.subagentCount}
        />
      ),
    goal:
      info.goal === null ? null : (
        <ThreadCardMeta
          icon={TargetIcon}
          label={`Goal (${info.goal.status.replaceAll("_", " ")}): ${info.goal.objective}`}
          text={info.goal.objective}
          className="max-w-[45%] shrink"
        />
      ),
    lineage:
      info.lineage === null ? null : info.lineage === "fork" ? (
        <ThreadCardMeta icon={GitForkIcon} label="Forked from another thread" />
      ) : (
        <ThreadCardMeta icon={BotIcon} label="Subagent of another thread" />
      ),
    limitReset:
      info.limitResetAt === null ? null : (
        <ThreadCardMeta
          icon={ClockIcon}
          label={`Usage limit resets at ${formatShortTimestamp(info.limitResetAt, input.timestampFormat)}`}
          text={formatShortTimestamp(info.limitResetAt, input.timestampFormat)}
          className="text-warning"
        />
      ),
    error:
      info.error === null ? null : (
        <SharedTooltipTrigger
          render={<span className="min-w-0 max-w-[50%] shrink truncate text-error" />}
          delay={SIDEBAR_TOOLTIP_DELAY_MS}
          label={info.error}
        >
          {info.error}
        </SharedTooltipTrigger>
      ),
    unread: input.unread ? (
      <span role="img" aria-label="Unread" className="size-1.5 shrink-0 rounded-full bg-primary" />
    ) : null,
    age: (
      <ThreadCardMeta
        icon={CalendarIcon}
        label={`Started ${formatShortTimestamp(info.createdAt, input.timestampFormat)}`}
        text={compactRelativeTimeLabel(info.createdAt)}
      />
    ),
    messageCount:
      info.messageCount === null ? null : (
        <ThreadCardMeta
          icon={MessageSquareIcon}
          label={`${info.messageCount} messages`}
          text={info.messageCount}
        />
      ),
  };
}
