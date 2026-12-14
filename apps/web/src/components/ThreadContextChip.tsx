import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { MessageId, ProjectId, ThreadContextRecord } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { HashIcon, MessagesSquareIcon } from "lucide-react";
import { useGT } from "gt-react";

import { forkMessageLinkNavigation } from "./chat/forkMessageLinkNavigation";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";
import { ThreadChipHoverCard } from "./ThreadChipHoverCard";
import { ThreadHoverCardPopup } from "./ThreadHoverCard";
// Fork: thread hover cards are preview cards, so the pointer can move into them.
import { PreviewCard, PreviewCardTrigger } from "./ui/preview-card";

export function ThreadContextChip(props: {
  record: Pick<ThreadContextRecord, "environmentId" | "threadId" | "title">;
  projectId?: ProjectId | null;
  copyMarkdown?: string;
  unreadable?: boolean;
  /** Fork: the link opens the thread at this message. */
  messageId?: MessageId | null;
}) {
  const gt = useGT();
  const { environmentId, threadId } = props.record;
  const shell = useQuietThreadShell({ environmentId, threadId });
  const lookup = useEnvironmentQuery(
    shell === null && props.projectId === undefined
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId,
          input: { threadIds: [threadId] },
        })
      : null,
  );
  const metadata = lookup.data?.[threadId];
  const projectId = shell?.projectId ?? props.projectId ?? metadata?.projectId;
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const title = shell?.title?.trim() || metadata?.title.trim() || props.record.title;
  const navigate = useNavigate();
  const view = useOwnerWindow();
  return (
    <PreviewCard>
      <PreviewCardTrigger
        render={
          <ContextChip
            kind="thread"
            {...(props.unreadable ? { state: "invalid" as const } : {})}
            render={
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId }}
                {...forkMessageLinkNavigation(props.messageId)}
                onClick={(event) => {
                  if (shell?.lineage.sideChat !== true || event.button !== 0) return;
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  // A side chat opens as a tab beside its parent, not as its own page.
                  event.preventDefault();
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(
                      resolveThreadOpenRoute({ environmentId, threadId }, shell, view !== window),
                    ),
                    ...forkMessageLinkNavigation(props.messageId),
                  });
                }}
                draggable={false}
              />
            }
            aria-label={
              props.messageId ? gt`Message in thread, ${{ title }}` : gt`Thread, ${{ title }}`
            }
            data-markdown-copy={props.copyMarkdown}
            className="no-underline"
          >
            {project ? (
              <ProjectFavicon project={project} className="size-[1em] self-center" />
            ) : (
              <MessagesSquareIcon />
            )}
            <ContextChipLabel dir={textDirection(title)}>{title}</ContextChipLabel>
            {props.messageId ? <HashIcon aria-hidden /> : null}
          </ContextChip>
        }
      />
      <ThreadHoverCardPopup side="top">
        <ThreadChipHoverCard
          title={title}
          project={project}
          shell={shell}
          unreadable={props.unreadable === true}
        />
      </ThreadHoverCardPopup>
    </PreviewCard>
  );
}
