import "./initI18n";
import {
  type BrowserExtensionAppearance,
  type BrowserExtensionOpenTarget,
  type BrowserExtensionProviderVisual,
  type BrowserExtensionThreadCard,
  type BrowserExtensionWatchRequest,
  DEFAULT_THREAD_CARD_LAYOUT,
  knownSlotLayout,
  THREAD_CARD_ELEMENTS,
} from "@t3tools/contracts";
import type { ThreadCardInfo } from "@t3tools/client-runtime/thread-card-info";
import { ProviderInstanceIcon } from "@t3web/components/chat/ProviderInstanceIcon";
import {
  EnvironmentMachineIcon,
  environmentMachineIcon,
} from "@t3web/components/EnvironmentMachineIcon";
import { ProjectIconView } from "@t3web/components/ProjectFavicon";
import { ProjectMonogram } from "@t3web/components/ProjectMonogram";
import {
  THREAD_CARD_ACTIVE_CLASS,
  THREAD_CARD_IDLE_CLASS,
  THREAD_CARD_PIN_CLASS,
  THREAD_CARD_STATUS_LABEL_CLASS,
  THREAD_CARD_SURFACE_CLASS,
  THREAD_CARD_TITLE_CLASS,
  ThreadCardBranch,
  type ThreadCardElementNodes,
  threadCardInfoNodes,
  ThreadCardLayoutContent,
  ThreadCardProjectLabel,
  ThreadCardStatusBadge,
  threadCardStatusLabelProps,
} from "@t3web/components/sidebar/threadCardParts";
import { runtimeModeConfig } from "@t3web/components/chat/runtimeModeConfig";
import { PULL_REQUEST_STATE_PRESENTATION } from "@t3web/components/pullRequest/pullRequestIcons";
import { deriveProjectIdentity } from "@t3web/projectIdentity";
import {
  AlarmClockIcon,
  ArchiveIcon,
  EyeIcon,
  EyeOffIcon,
  FolderGit2Icon,
  ListTodoIcon,
  PinIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import {
  formatCompactElapsed,
  formatCompactRelativeAge,
  threadCardStatusForExtension,
} from "../shared/status";
import { buildOpenThreadUrl } from "../shared/templates";
import { Hint } from "./Hint";

function useLiveNow(needsSeconds: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const intervalMs = needsSeconds ? 1_000 : 30_000;
    const handle = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(handle);
  }, [needsSeconds]);
  return now;
}

function CardFavicon({ card }: { readonly card: BrowserExtensionThreadCard }) {
  if (card.projectIcon) {
    return <ProjectIconView icon={card.projectIcon} className="size-3.5 shrink-0" />;
  }
  if (card.projectFaviconDataUrl) {
    return (
      <img
        alt=""
        src={card.projectFaviconDataUrl}
        className="size-3.5 shrink-0 rounded-[3px] object-contain"
        draggable={false}
      />
    );
  }
  const identity = deriveProjectIdentity(card.projectTitle || "Project");
  return (
    <ProjectMonogram
      text={identity.monogram}
      color={identity.color}
      className="size-3.5 shrink-0"
    />
  );
}

function CardProviders({
  providerIds,
  providersById,
}: {
  readonly providerIds: ReadonlyArray<string>;
  readonly providersById: ReadonlyMap<string, BrowserExtensionProviderVisual>;
}) {
  if (providerIds.length === 0) return null;
  return (
    <span className="inline-flex shrink-0 items-center -space-x-1">
      {providerIds.map((id, index) => {
        const provider = providersById.get(id);
        if (!provider) return null;
        const isCurrent = index === providerIds.length - 1;
        return (
          <span
            key={id}
            className={isCurrent ? "relative z-10 inline-flex" : "inline-flex opacity-40 grayscale"}
          >
            <ProviderInstanceIcon
              driverKind={provider.driverKind}
              displayName={provider.displayName}
              accentColor={provider.accentColor ?? undefined}
              customIcon={provider.customIcon ?? undefined}
              acpRegistryIconUrl={provider.acpIconUrl ?? undefined}
              showBadge={provider.showBadge}
              size="compact"
            />
          </span>
        );
      })}
    </span>
  );
}

export function ExtensionThreadCard({
  card,
  appearance,
  openTarget,
  endpointUrl,
  canWatch,
  highlighted = false,
  onOpenUrl,
  onToggleWatch,
}: {
  readonly card: BrowserExtensionThreadCard;
  readonly appearance: BrowserExtensionAppearance | null;
  readonly openTarget: BrowserExtensionOpenTarget;
  readonly endpointUrl: string | null;
  readonly canWatch: boolean;
  readonly highlighted?: boolean;
  readonly onOpenUrl: (url: string) => void;
  readonly onToggleWatch?:
    | ((environmentId: string, request: BrowserExtensionWatchRequest) => Promise<void>)
    | undefined;
}) {
  const cardStatus = threadCardStatusForExtension(card);
  const needsSecondTick =
    card.status === "working" || card.status === "preparing" || card.status === "waiting";
  const nowMs = useLiveNow(needsSecondTick);
  const [watchBusy, setWatchBusy] = useState(false);
  const [watchError, setWatchError] = useState<string | null>(null);

  const layout = knownSlotLayout(
    appearance?.threadCardLayout ?? DEFAULT_THREAD_CARD_LAYOUT,
    THREAD_CARD_ELEMENTS,
  );
  const providersById = new Map(
    (appearance?.providers ?? []).map((provider) => [provider.id, provider]),
  );

  const elapsed = needsSecondTick ? formatCompactElapsed(card.statusStartedAt, nowMs) : null;
  const relativeAge = formatCompactRelativeAge(card.activityAt, nowMs);

  const statusNode = (
    <span className={THREAD_CARD_STATUS_LABEL_CLASS} {...threadCardStatusLabelProps(cardStatus)}>
      {cardStatus === null ? (
        <span className="text-xs text-secondary-label">{relativeAge}</span>
      ) : cardStatus.icon === "woke" ? (
        <span className="inline-flex items-center gap-1 font-medium text-warning">
          <AlarmClockIcon aria-hidden className="size-3 shrink-0" />
          {cardStatus.label}
        </span>
      ) : (
        <ThreadCardStatusBadge
          status={cardStatus}
          trailing={elapsed ? <span className="text-[11px] opacity-85">{elapsed}</span> : null}
        />
      )}
    </span>
  );

  const safeRuntimeMode =
    card.runtimeMode in runtimeModeConfig ? card.runtimeMode : ("full-access" as const);
  const info: ThreadCardInfo = {
    access: safeRuntimeMode,
    plan: card.plan,
    backgroundTaskCount: card.backgroundTaskCount,
    subagentCount: card.subagentCount,
    goal: card.goal
      ? {
          objective: card.goal.objective,
          status: card.goal.status as NonNullable<ThreadCardInfo["goal"]>["status"],
        }
      : null,
    lineage: card.lineage,
    limitResetAt: card.limitResetAt,
    error: card.lastError,
    messageCount: card.messageCount,
    createdAt: card.createdAt,
  };

  const infoNodes = threadCardInfoNodes({
    info,
    modelLabel: card.modelLabel,
    unread: card.unread,
    timestampFormat: "locale",
  });

  const primaryPr = card.pullRequests[0] ?? null;
  const PrimaryPrIcon = primaryPr
    ? PULL_REQUEST_STATE_PRESENTATION[primaryPr.state ?? "open"].Icon
    : null;

  const nodes: ThreadCardElementNodes = {
    ...infoNodes,
    favicon: <CardFavicon card={card} />,
    project: card.projectTitle ? <ThreadCardProjectLabel name={card.projectTitle} /> : null,
    branch: card.branch ? (
      <ThreadCardBranch
        branch={card.branch}
        leading={
          card.hasWorktree ? (
            <FolderGit2Icon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
          ) : null
        }
      />
    ) : null,
    title: (
      <span
        className={`${THREAD_CARD_TITLE_CLASS} truncate ${card.settled || card.archived ? "font-normal opacity-80" : "font-medium"}`}
      >
        {card.title}
      </span>
    ),
    draft: null,
    pin: card.pinned ? <PinIcon aria-hidden className={THREAD_CARD_PIN_CLASS} /> : null,
    status: statusNode,
    hostPressure: null,
    terminal: null,
    pullRequest:
      primaryPr && PrimaryPrIcon ? (
        <span className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground">
          <PrimaryPrIcon aria-hidden className="size-3 shrink-0" />
          <span>#{primaryPr.number}</span>
        </span>
      ) : null,
    issues:
      card.issues.length > 0 ? (
        <span className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground">
          <ListTodoIcon aria-hidden className="size-3 shrink-0" />
          <span>{card.issues[0]!.displayKey}</span>
        </span>
      ) : null,
    machine:
      card.environmentMachine && environmentMachineIcon(card.environmentMachine) ? (
        <EnvironmentMachineIcon
          aria-hidden
          kind={card.environmentMachine}
          className="size-3.5 shrink-0 text-icon-muted"
        />
      ) : null,
    providers: <CardProviders providerIds={card.providerIds} providersById={providersById} />,
  };

  const threadHref = buildOpenThreadUrl({
    environmentId: card.environmentId,
    threadId: card.id,
    openTarget,
    endpointUrl,
  });

  const watchTarget = card.linkedWatchTarget;
  const canToggleThisWatch =
    canWatch &&
    onToggleWatch !== undefined &&
    watchTarget !== null &&
    (watchTarget.kind === "issue" || !watchTarget.ended || watchTarget.watching);

  const handleWatchClick = async (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!canToggleThisWatch || !watchTarget || watchBusy) return;
    setWatchBusy(true);
    setWatchError(null);
    try {
      const request: BrowserExtensionWatchRequest =
        watchTarget.kind === "pull-request"
          ? {
              kind: "pull-request",
              threadId: card.id,
              host: watchTarget.host,
              repository: watchTarget.repository,
              number: watchTarget.number,
              watching: !watchTarget.watching,
            }
          : {
              kind: "issue",
              threadId: card.id,
              tracker: watchTarget.tracker,
              host: watchTarget.host,
              scope: watchTarget.scope,
              key: watchTarget.key,
              watching: !watchTarget.watching,
            };
      await onToggleWatch(card.environmentId, request);
    } catch (error) {
      setWatchError(error instanceof Error ? error.message : "Failed to update watch status.");
    } finally {
      setWatchBusy(false);
    }
  };

  const secondaryTags: ReadonlyArray<{ readonly label: string; readonly hint: string }> = [
    ...(card.matchReason === "branch"
      ? [{ label: "Branch match", hint: "Not linked here. This thread works on the same branch." }]
      : []),
    ...(card.matchReason === "cross-link"
      ? [
          {
            label: "Related key",
            hint: "Not linked here. This thread mentions this key in its title, branch or links.",
          },
        ]
      : []),
    ...(card.subagent
      ? [{ label: "Sub-agent", hint: "A sub-agent or delegate thread started by another thread." }]
      : []),
  ];

  const showWatch = canToggleThisWatch && watchTarget !== null;
  const watchLabel =
    watchTarget?.kind === "pull-request" ? `PR #${watchTarget.number}` : (watchTarget?.key ?? "");

  return (
    <li data-thread-item={`${card.environmentId}:${card.id}`} className="list-none">
      <div
        role="button"
        tabIndex={0}
        data-testid="sidebar-row-card"
        aria-current={highlighted ? "page" : undefined}
        onClick={() => onOpenUrl(threadHref)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onOpenUrl(threadHref);
          }
        }}
        className={`${THREAD_CARD_SURFACE_CLASS} ${highlighted ? THREAD_CARD_ACTIVE_CLASS : THREAD_CARD_IDLE_CLASS}`}
      >
        <ThreadCardLayoutContent layout={layout} nodes={nodes} />
        {secondaryTags.length > 0 || card.archived || showWatch ? (
          <div className="flex flex-wrap items-center gap-1.5 px-(--sidebar-row-content-inset) pb-1.5 text-[11px] text-muted-foreground">
            {showWatch ? (
              <Hint
                label={
                  watchTarget.watching
                    ? `This thread watches ${watchLabel} and wakes when it changes. Click to stop watching.`
                    : `This thread does not watch ${watchLabel}. Click to wake it when ${watchLabel} changes.`
                }
              >
                <button
                  type="button"
                  disabled={watchBusy}
                  onClick={(event) => void handleWatchClick(event)}
                  onKeyDown={(event) => event.stopPropagation()}
                  aria-pressed={watchTarget.watching}
                  aria-label={
                    watchTarget.watching
                      ? "Stop waking this thread on changes"
                      : "Wake this thread when this item changes"
                  }
                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                    watchTarget.watching
                      ? "border-info/50 bg-info/10 text-info hover:bg-info/20"
                      : "border-border/70 bg-card text-foreground hover:bg-muted"
                  }`}
                >
                  {watchTarget.watching ? (
                    <EyeIcon aria-hidden className="size-3" />
                  ) : (
                    <EyeOffIcon aria-hidden className="size-3" />
                  )}
                  {watchTarget.watching ? "Watching" : "Watch"}
                </button>
              </Hint>
            ) : null}
            {card.archived ? (
              <span className="inline-flex items-center gap-0.5">
                <ArchiveIcon aria-hidden className="size-3" />
                Archived
              </span>
            ) : null}
            {secondaryTags.map((tag) => (
              <Hint key={tag.label} label={tag.hint}>
                <span className="rounded border border-border/70 bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium">
                  {tag.label}
                </span>
              </Hint>
            ))}
          </div>
        ) : null}
        {watchError ? (
          <p className="mt-1 px-2.5 pb-1 text-[10px] text-error">{watchError}</p>
        ) : null}
      </div>
    </li>
  );
}
