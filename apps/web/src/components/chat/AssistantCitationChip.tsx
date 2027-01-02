import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { ResponseContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  assistantCitationLabel,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PencilIcon, QuoteIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  findAssistantCitationSourceAnchor,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import {
  assistantCitationRoute,
  openAssistantCitation,
  useSideChatParentId,
} from "../../lib/assistantCitationNavigation";
import { isHTMLElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "~/lib/utils";
import { ContextChip, ContextChipAction, ContextChipLabel } from "../ContextChip";
import { copyFromObjectMenu, showObjectMenu } from "../../objectMenu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  AssistantCitationCommentEditor,
  type AssistantCitationCommentEditorHandle,
  type AssistantCitationSpeechTarget,
} from "./AssistantCitationCommentEditor";
import { resolveAssistantCitationCommentDismissal } from "./assistantCitationCommentDismissal";
import { observeAssistantCitationCommentSource } from "./AssistantCitationSource";
import { composerFloatingLayerProps } from "./composerEventScope";
import { textDirection } from "~/textDirection";

function useCitationSource(citation: AssistantCitation, threadRef: ScopedThreadRef | null) {
  const navigate = useNavigate();
  const parentThreadId = useSideChatParentId(
    scopeThreadRef(citation.environmentId, citation.threadId),
  );
  const goToSource = () => openAssistantCitation(navigate, citation, threadRef);
  const linkProps = {
    ...assistantCitationRoute(citation, parentThreadId),
    "data-markdown-copy": serializeAssistantCitation(citation),
    onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      goToSource();
    },
  };
  return { linkProps, goToSource };
}

// Fork: right-click menu entry on the quote card and the composer chip.
const copyQuoteMenuItem = (citation: AssistantCitation, label: string) => ({
  label,
  icon: "copy",
  run: () => copyFromObjectMenu(citation.text, label),
});

/** Where the comment popup attaches; its in-view check must use the same rect. */
function resolveCommentAnchorRect({ source, range, clickedAt }: AssistantCitationSourceAnchor) {
  const bounds = source.getBoundingClientRect();
  if (clickedAt) {
    return new DOMRect(bounds.left + clickedAt.x, bounds.top + clickedAt.y, 0, 0);
  }
  const rects = "frame" in range ? null : range.getClientRects();
  const rect = rects?.item(rects.length - 1) ?? range.getBoundingClientRect();
  // Code blocks and tables scroll sideways inside the message, so the cited
  // text can end in their hidden overflow. Base UI only shifts the popup while
  // it still touches the anchor, so clamp the anchor to the message's width.
  const left = Math.min(Math.max(rect.left, bounds.left), bounds.right);
  const right = Math.max(Math.min(rect.right, bounds.right), left);
  return new DOMRect(left, rect.top, right - left, rect.height);
}

const flat = (text: string) => text.replace(/\s+/g, " ");

export const citationCardClassName =
  "block min-w-0 rounded-lg bg-black/10 px-2.5 py-1.5 text-start text-sm text-muted-foreground! no-underline! wrap-break-word hover:bg-black/14 focus-visible:outline-2 focus-visible:outline-ring dark:bg-black/35 dark:hover:bg-black/50";

export function CitationCardTitle({ children }: { children: ReactNode }) {
  return (
    <span className="block truncate text-xs font-medium text-foreground/80" dir="auto">
      {children}
    </span>
  );
}

/**
 * The card a response shows as inside a message. Clicking it goes to the source; a comment follows
 * as text. `leading` and `trailing` say it starts or ends its block, which already has spacing.
 */
function ResponseCard({
  citation,
  threadRef,
  copyMarkdown,
  cardCopyMarkdown = copyMarkdown,
  label,
  title,
  preview,
  comment,
  leading,
  trailing,
}: {
  citation: AssistantCitation;
  threadRef: ScopedThreadRef | null;
  copyMarkdown: string;
  cardCopyMarkdown?: string;
  label: string;
  title?: string | undefined;
  preview: ReactNode;
  comment?: string | undefined;
  leading: boolean;
  trailing: boolean;
}) {
  const gt = useGT();
  const { linkProps, goToSource } = useCitationSource(citation, threadRef);
  return (
    // One copy boundary for the card and its comment, so a copied card carries the comment once.
    <span
      data-markdown-copy={copyMarkdown}
      className={cn("block", !leading && "mt-[0.65rem]", !trailing && "mb-[0.65rem]")}
    >
      <Link
        {...linkProps}
        // A selection inside the card's boundary copies the card here and the comment as text.
        data-markdown-copy={cardCopyMarkdown}
        // The response is findable in its own message; here it is clamped and mostly hidden.
        data-thread-find-ignore
        aria-label={label}
        onContextMenu={(event) =>
          showObjectMenu(event, [
            { label: gt`Go to source`, run: goToSource },
            copyQuoteMenuItem(citation, gt`Copy quote`),
          ])
        }
        // The message's markdown styles colour and underline links; a card is neither.
        className={citationCardClassName}
      >
        {title ? <CitationCardTitle>{title}</CitationCardTitle> : null}
        <span className="line-clamp-2" dir={textDirection(citation.text)}>
          {preview}
        </span>
      </Link>
      {comment ? (
        <span className="mt-1.5 block whitespace-pre-wrap" dir={textDirection(comment)}>
          {comment}
        </span>
      ) : null}
    </span>
  );
}

/** A passage quoted from a response, with its surrounding context and the user's comment. */
export function AssistantCitationEmbed({
  citation,
  threadRef,
  leading,
  trailing,
}: {
  citation: AssistantCitation;
  /** The thread the quote shows in. */
  threadRef: ScopedThreadRef | null;
  leading: boolean;
  trailing: boolean;
}) {
  const gt = useGT();
  const wholeResponse = citation.prefix === "" && citation.suffix === "";
  const { comment, ...quoted } = citation;
  return (
    <ResponseCard
      citation={citation}
      threadRef={threadRef}
      copyMarkdown={serializeAssistantCitation(citation)}
      cardCopyMarkdown={serializeAssistantCitation(quoted)}
      label={gt`Go to quoted response: ${{ label: assistantCitationLabel(quoted) }}`}
      comment={comment}
      leading={leading}
      trailing={trailing}
      preview={
        wholeResponse ? (
          flat(citation.text)
        ) : (
          <>
            {citation.prefix ? `…${flat(citation.prefix)}` : null}
            <mark className="rounded-sm bg-foreground/12 px-0.5 text-foreground">
              {flat(citation.text)}
            </mark>
            {citation.suffix ? `${flat(citation.suffix)}…` : null}
          </>
        )
      }
    />
  );
}

/** The response a message replies to: its subagents, when it had any, and how it starts. */
export function ResponseReplyCard({
  record,
  threadRef,
  copyMarkdown,
  leading,
  trailing,
}: {
  record: ResponseContextRecord;
  /** The thread the reply shows in. */
  threadRef: ScopedThreadRef | null;
  copyMarkdown: string;
  leading: boolean;
  trailing: boolean;
}) {
  const gt = useGT();
  return (
    <ResponseCard
      citation={record.citation}
      threadRef={threadRef}
      copyMarkdown={copyMarkdown}
      label={gt`Go to the response this replies to: ${{ label: record.label }}`}
      title={record.subagents?.map((subagent) => subagent.title).join(", ")}
      preview={flat(record.citation.text)}
      leading={leading}
      trailing={trailing}
    />
  );
}

/** The citation chip in the composer, with its comment editor. */
export function AssistantCitationChip({
  citation,
  threadRef,
  commentEditor,
}: {
  citation: AssistantCitation;
  /** The thread the chip shows in. */
  threadRef: ScopedThreadRef | null;
  commentEditor?: {
    open: boolean;
    sourceAnchor?: AssistantCitationSourceAnchor | undefined;
    speechTarget?: AssistantCitationSpeechTarget | undefined;
    onOpenChange: (open: boolean) => void;
    onCancel?: () => void;
    onSave: (comment: string) => boolean;
    onSaveAndSend?: (comment: string) => boolean;
    onDraftChange?: (comment: string) => void;
    onRestoreFocus?: () => void;
  };
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const { linkProps: sourceLinkProps, goToSource } = useCitationSource(citation, threadRef);
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const commentPopupRef = useRef<HTMLDivElement>(null);
  const commentTriggerRef = useRef<HTMLButtonElement>(null);
  const focusMovedToControlRef = useRef(false);
  const anchorName = `--citation-${useId()}`;
  const draftCommentRef = useRef<string | null>(null);
  const editorRef = useRef<AssistantCitationCommentEditorHandle>(null);
  const [voiceSetupOpen, setVoiceSetupOpen] = useState(false);
  const [unavailableSourceAnchor, setUnavailableSourceAnchor] =
    useState<AssistantCitationSourceAnchor | null>(null);
  const commentOpen = commentEditor?.open ?? false;
  const sourceAnchor = commentEditor?.sourceAnchor;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the uncommitted comment draft held in a ref once the parent closes the comment editor
  useEffect(() => {
    if (!commentOpen) draftCommentRef.current = null;
  }, [commentOpen]);
  const settleDraft = (reason: string): boolean => {
    const dismissal = resolveAssistantCitationCommentDismissal({
      reason,
      draft: draftCommentRef.current,
      savedComment: citation.comment,
    });
    if (dismissal.kind === "commit") return commentEditor?.onSave(dismissal.comment) ?? true;
    return dismissal.kind !== "keep-open";
  };
  // Closing unmounts the editor, which would discard its dictation, so it stays open until that lands.
  const settleDraftOnClose = (reason: string): boolean => {
    if (reason === "escape-key") {
      if (editorRef.current?.confirmDiscard()) return false;
      editorRef.current?.cancelDictation();
      return settleDraft(reason);
    }
    const finishing = editorRef.current?.finish((comment) => {
      draftCommentRef.current = comment;
      if (settleDraft(reason)) commentEditor?.onOpenChange(false);
    });
    return !finishing && settleDraft(reason);
  };
  // The timeline virtualizes rows, so a vanished source is routine; the user may still be typing.
  const onSourceUnavailable = useEffectEvent(() => {
    if (sourceAnchor) setUnavailableSourceAnchor(sourceAnchor);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the cited DOM source while the comment editor is open and reacts when it disappears
  useEffect(() => {
    if (!commentOpen || sourceAnchor === unavailableSourceAnchor) return;
    const anchor = sourceAnchor ?? findAssistantCitationSourceAnchor(view.document, citation);
    if (!anchor) return;
    const stopObserving = observeAssistantCitationCommentSource({
      anchor,
      anchorName,
      citation,
      onUnavailable: onSourceUnavailable,
    });
    if (!sourceAnchor) return stopObserving;
    // Base UI hides the popup once its anchor scrolls out of view, leaving focus in an unseen editor.
    const { viewport } = sourceAnchor;
    const checkInView = () => {
      const rect = resolveCommentAnchorRect(sourceAnchor);
      const bounds = viewport.getBoundingClientRect();
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) onSourceUnavailable();
    };
    checkInView();
    viewport.addEventListener("scroll", checkInView, { capture: true, passive: true });
    return () => {
      viewport.removeEventListener("scroll", checkInView, { capture: true });
      stopObserving();
    };
  }, [anchorName, citation, commentOpen, sourceAnchor, unavailableSourceAnchor, view]);
  // The card sits above its chip, inside the main pane. Anchored at the cited text, it could
  // cover the sidebar or the chip.
  // An element anchor, so the card follows the chip when the composer scrolls.
  const popupAnchor = () =>
    commentTriggerRef.current?.closest<HTMLElement>('[data-assistant-citation-chip="true"]') ??
    commentTriggerRef.current;
  const label = assistantCitationLabel(citation);
  const composerSourceLink = (
    <Link
      {...sourceLinkProps}
      className="inline-flex min-w-0 items-center gap-[0.2em] self-baseline text-inherit no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current rounded-sm"
      aria-label={gt`View cited assistant text: ${{ label }}`}
    >
      <QuoteIcon aria-hidden="true" />
      <ContextChipLabel className="max-w-[16em]" dir={textDirection(label)}>
        {label}
      </ContextChipLabel>
    </Link>
  );
  return (
    <ContextChip
      kind="citation"
      contentEditable={false}
      onContextMenu={(event) =>
        showObjectMenu(event, [
          { label: gt`Go to source`, run: goToSource },
          commentEditor
            ? {
                label: citation.comment ? gt`Edit note` : gt`Add note`,
                run: () => commentTriggerRef.current?.click(),
              }
            : null,
          copyQuoteMenuItem(citation, gt`Copy quote`),
        ])
      }
      data-assistant-citation-chip="true"
      data-markdown-copy={serializeAssistantCitation(citation)}
    >
      {composerSourceLink}
      {commentEditor ? (
        <Popover
          open={commentEditor.open && !voiceSetupOpen}
          onOpenChange={(open, eventDetails) => {
            if (
              !open &&
              eventDetails.reason === "escape-key" &&
              (eventDetails.event.repeat ||
                eventDetails.event.metaKey ||
                eventDetails.event.ctrlKey ||
                eventDetails.event.altKey ||
                eventDetails.event.shiftKey)
            ) {
              eventDetails.cancel();
              return;
            }
            if (!open && !settleDraftOnClose(eventDetails.reason)) {
              eventDetails.cancel();
              return;
            }
            // The popup closes during focusout, while the document's active element is still the body.
            const focusTarget =
              eventDetails.reason === "focus-out" && "relatedTarget" in eventDetails.event
                ? eventDetails.event.relatedTarget
                : null;
            focusMovedToControlRef.current =
              isHTMLElementOfAnyWindow(focusTarget) && focusTarget.tabIndex >= 0;
            commentEditor.onOpenChange(open);
          }}
        >
          <PopoverTrigger
            ref={commentTriggerRef}
            aria-label={citation.comment ? gt`Edit citation comment` : gt`Add comment to citation`}
            data-citation-comment-trigger="true"
            render={<ContextChipAction />}
          >
            <PencilIcon aria-hidden="true" />
          </PopoverTrigger>
          {commentEditor.open ? (
            <PopoverPopup
              // The editor stays mounted while its voice setup dialog replaces the popover.
              keepMounted
              {...composerFloatingLayerProps}
              side="top"
              align="start"
              anchor={popupAnchor}
              initialFocus={() => {
                const input = commentInputRef.current;
                if (input) {
                  input.focus({ preventScroll: true });
                  input.setSelectionRange(input.value.length, input.value.length);
                  // Moving the caret doesn't scroll a long comment to it.
                  input.scrollTop = input.scrollHeight;
                }
                return false;
              }}
              finalFocus={
                commentEditor.onRestoreFocus
                  ? () => {
                      const focusMovedToControl = focusMovedToControlRef.current;
                      focusMovedToControlRef.current = false;
                      if (focusMovedToControl) return false;
                      const { activeElement, body } = view.document;
                      if (
                        activeElement === body ||
                        (activeElement !== null && commentPopupRef.current?.contains(activeElement))
                      ) {
                        commentEditor.onRestoreFocus?.();
                      }
                      return false;
                    }
                  : undefined
              }
              ref={commentPopupRef}
              aria-label={gt`Edit citation comment`}
              width="md"
              padding="compact"
              onPointerDown={(event) => event.stopPropagation()}
            >
              <AssistantCitationCommentEditor
                key={serializeAssistantCitation(citation)}
                citation={citation}
                inputRef={commentInputRef}
                editorRef={editorRef}
                speechTarget={commentEditor.speechTarget}
                onVoiceSetupOpenChange={setVoiceSetupOpen}
                onDraftChange={(comment) => {
                  draftCommentRef.current = comment;
                  commentEditor.onDraftChange?.(comment);
                }}
                onSubmit={(comment) => {
                  if (!commentEditor.onSave(comment)) return false;
                  commentEditor.onOpenChange(false);
                  return true;
                }}
                {...(commentEditor.onSaveAndSend
                  ? {
                      onSubmitAndSend: (comment: string) => {
                        if (!commentEditor.onSaveAndSend?.(comment)) return false;
                        commentEditor.onOpenChange(false);
                        return true;
                      },
                    }
                  : {})}
                onCancel={() => {
                  if (commentEditor.onCancel) {
                    commentEditor.onCancel();
                  } else {
                    commentEditor.onOpenChange(false);
                  }
                }}
              />
            </PopoverPopup>
          ) : null}
        </Popover>
      ) : null}
    </ContextChip>
  );
}
