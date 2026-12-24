import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectIconColor } from "@t3tools/contracts/projectIcon";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { SlotLayout, ThreadCardElement } from "@t3tools/contracts/slotLayout";
import type { ThreadCardInfo } from "@t3tools/client-runtime/thread-card-info";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  FolderGit2Icon,
  PinIcon,
  SquarePenIcon,
  TerminalIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { IssueGlyph } from "../issue/issuePresentation";
import { ProjectMonogram } from "../ProjectMonogram";
import {
  THREAD_CARD_ACTIVE_CLASS,
  THREAD_CARD_IDLE_CLASS,
  THREAD_CARD_PIN_CLASS,
  THREAD_CARD_STATUS_LABEL_CLASS,
  THREAD_CARD_SURFACE_CLASS,
  THREAD_CARD_TITLE_CLASS,
  ThreadCardBranch,
  threadCardInfoNodes,
  type ThreadCardElementNodes,
  ThreadCardLayoutContent,
  ThreadCardProjectLabel,
  threadCardStatusLabelProps,
  type ThreadCardStatus,
  ThreadCardStatusBadge,
} from "../sidebar/threadCardParts";
import {
  terminalStatusFromRunningIds,
  ThreadLinkBadge,
  ThreadPullRequestBadgeControl,
} from "../ThreadStatusIndicators";
import { InlineButton } from "../ui/button";

interface SampleThread {
  readonly title: string;
  readonly project: {
    readonly name: string;
    readonly monogram: string;
    readonly color: ProjectIconColor;
  };
  readonly branch: string | null;
  readonly worktree: boolean;
  /** Null shows the time label, as an idle card does. */
  readonly status: (ThreadCardStatus & { readonly elapsed: string | null }) | null;
  readonly time: string;
  readonly pinned: boolean;
  readonly draft: boolean;
  readonly hostPressure: boolean;
  readonly terminal: boolean;
  readonly pullRequest: number | null;
  readonly issue: { readonly number: number; readonly title: string } | null;
  readonly remote: boolean;
  readonly model: string;
  readonly unread: boolean;
  readonly info: ThreadCardInfo;
}

const HOUR_MS = 3_600_000;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR_MS).toISOString();

const SAMPLE_THREADS: ReadonlyArray<SampleThread> = [
  {
    title: "Shrinking Thread Card Size Setting",
    project: { name: "yarden-zamir/t3code", monogram: "T3", color: "blue" },
    branch: "smaller-thread-cards-setting",
    worktree: true,
    status: {
      label: "Working",
      icon: "working",
      className: "text-info",
      tone: "info",
      elapsed: "2m",
    },
    time: "2m",
    pinned: false,
    draft: false,
    hostPressure: false,
    terminal: true,
    pullRequest: null,
    issue: { number: 709, title: "Thread cards miss linked issues" },
    remote: false,
    model: "Opus 5.5",
    unread: false,
    info: {
      access: "full-access",
      plan: null,
      backgroundTaskCount: 2,
      subagentCount: 1,
      goal: { objective: "Ship compact thread cards", status: "active" },
      lineage: null,
      limitResetAt: null,
      error: null,
      messageCount: 128,
      createdAt: hoursAgo(2),
    },
  },
  {
    title: "Finish gateway cloud tunnel branch and open its PR",
    project: { name: "cli-utils", monogram: "CU", color: "gray" },
    branch: "feat/yarden/gateway-cloud-tunnel",
    worktree: true,
    status: null,
    time: "39m",
    pinned: true,
    draft: false,
    hostPressure: false,
    terminal: false,
    pullRequest: 58,
    issue: null,
    remote: true,
    model: "Sonnet 5.5",
    unread: true,
    info: {
      access: "approval-required",
      plan: "ready",
      backgroundTaskCount: null,
      subagentCount: null,
      goal: null,
      lineage: "fork",
      limitResetAt: null,
      error: null,
      messageCount: 34,
      createdAt: hoursAgo(72),
    },
  },
  {
    title: "Neo-brutalism style skill",
    project: { name: "dotfiles", monogram: "DF", color: "green" },
    branch: "main",
    worktree: false,
    status: {
      label: "Waiting",
      icon: "waiting",
      className: "text-muted-foreground",
      tone: "neutral",
      elapsed: "19m",
    },
    time: "19m",
    pinned: false,
    draft: true,
    hostPressure: true,
    terminal: false,
    pullRequest: null,
    issue: null,
    remote: false,
    model: "Fable 5.1",
    unread: false,
    info: {
      access: "auto",
      plan: "mode",
      backgroundTaskCount: null,
      subagentCount: null,
      goal: null,
      lineage: "subagent",
      limitResetAt: new Date(Date.now() + 2 * HOUR_MS).toISOString(),
      error: "Usage limit reached",
      messageCount: 9,
      createdAt: hoursAgo(0.3),
    },
  },
];

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
/** The sidebar colours a running terminal through this indicator; one id stands for one process. */
const TERMINAL_RUNNING_COLOR_CLASS = terminalStatusFromRunningIds(["preview"])!.colorClass;

// The preview badge lists no pull requests, so it never reads this environment.
const PREVIEW_ENVIRONMENT_ID = EnvironmentId.make("thread-card-preview");

function sampleNodes(
  sample: SampleThread,
  timestampFormat: TimestampFormat,
): ThreadCardElementNodes {
  return {
    ...threadCardInfoNodes({
      info: sample.info,
      modelLabel: sample.model,
      unread: sample.unread,
      timestampFormat,
    }),
    favicon: (
      <ProjectMonogram
        text={sample.project.monogram}
        color={sample.project.color}
        className="size-4 shrink-0"
      />
    ),
    project: <ThreadCardProjectLabel name={sample.project.name} className="shrink" />,
    branch:
      sample.branch === null ? null : (
        <ThreadCardBranch
          branch={sample.branch}
          leading={
            sample.worktree ? <FolderGit2Icon className="size-3 text-muted-foreground/40" /> : null
          }
        />
      ),
    title: (
      <span className={cn(THREAD_CARD_TITLE_CLASS, "truncate font-medium text-foreground/90")}>
        {sample.title}
      </span>
    ),
    draft: sample.draft ? (
      <SquarePenIcon
        aria-label="Unsent draft"
        role="img"
        className="size-3 shrink-0 text-warning-foreground"
      />
    ) : null,
    hostPressure: sample.hostPressure ? (
      <TriangleAlertIcon
        aria-label="Heavy agent on a machine short on memory"
        role="img"
        className="size-3 shrink-0 text-warning-foreground"
      />
    ) : null,
    pin: sample.pinned ? (
      <PinIcon aria-label="Pinned" role="img" className={THREAD_CARD_PIN_CLASS} />
    ) : null,
    status: (
      <span className="relative ml-auto flex h-5 min-w-8 shrink-0 items-stretch justify-end text-xs">
        <span
          {...threadCardStatusLabelProps(sample.status)}
          className={THREAD_CARD_STATUS_LABEL_CLASS}
        >
          {sample.status === null ? (
            sample.time
          ) : (
            <ThreadCardStatusBadge
              status={sample.status}
              trailing={
                sample.status.elapsed === null ? null : (
                  <span aria-hidden>{sample.status.elapsed}</span>
                )
              }
            />
          )}
        </span>
      </span>
    ),
    terminal: sample.terminal ? (
      <span className={cn("inline-flex shrink-0 items-center", TERMINAL_RUNNING_COLOR_CLASS)}>
        <TerminalIcon className="size-3.5" />
      </span>
    ) : null,
    pullRequest:
      sample.pullRequest === null ? null : (
        <ThreadPullRequestBadgeControl
          render={<InlineButton />}
          badge={null}
          environmentId={PREVIEW_ENVIRONMENT_ID}
          projectId={null}
          pullRequests={[]}
          number={sample.pullRequest}
          url="https://github.com"
          status={null}
          onOpenList={() => {}}
          onOpenPullRequest={(event) => event.preventDefault()}
        />
      ),
    issues:
      sample.issue === null ? null : (
        <ThreadLinkBadge
          control={
            <InlineButton aria-label={`Issue #${sample.issue.number}: ${sample.issue.title}`} />
          }
          Icon={IssueGlyph.issue}
          tone={null}
          text={sample.issue.number}
          side="right"
        >
          <span className="block px-2 py-1 text-xs">{sample.issue.title}</span>
        </ThreadLinkBadge>
      ),
    machine: sample.remote ? (
      <span className="inline-flex shrink-0 items-center text-sidebar-muted-foreground/70">
        <EnvironmentMachineIcon aria-hidden kind="cloud" className="size-3.5" />
      </span>
    ) : null,
    providers: (
      <ProviderInstanceIcon
        driverKind={CLAUDE_DRIVER}
        displayName="Claude"
        iconClassName="size-3.5 opacity-60"
        badgeClassName="right-[-0.1875rem] bottom-[-0.1875rem] h-3 min-w-3 px-0.5 text-5xs"
      />
    ),
  };
}

/**
 * Sample cards built from the sidebar's own card parts and markup
 * (`data-thread-item`, `sidebar-row-card`, `data-sidebar-status`), so the
 * active theme and its CSS style them as they style the sidebar.
 */
export function ThreadCardLayoutPreview(props: {
  layout: SlotLayout<ThreadCardElement>;
  /** Mobile previews at phone width. The phone draws its cards natively, so this shows the arrangement only. */
  surface: "desktop" | "mobile";
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <div
      className="rounded-md border bg-sidebar p-2 text-sidebar-foreground"
      style={{
        width: props.surface === "desktop" ? "var(--sidebar-width, 16rem)" : "24rem",
        maxWidth: "100%",
      }}
    >
      <ul className="m-0 flex list-none flex-col p-0">
        {SAMPLE_THREADS.map((sample, index) => (
          <li key={sample.title} data-thread-item={`preview:${index}`} className="list-none py-0.5">
            <div
              data-testid="sidebar-row-card"
              aria-current={index === 0 ? "page" : undefined}
              className={cn(
                THREAD_CARD_SURFACE_CLASS,
                "cursor-default",
                index === 0 ? THREAD_CARD_ACTIVE_CLASS : THREAD_CARD_IDLE_CLASS,
              )}
            >
              <ThreadCardLayoutContent
                layout={props.layout}
                nodes={sampleNodes(sample, timestampFormat)}
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
