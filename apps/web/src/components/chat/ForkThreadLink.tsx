import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  parseKnownThreadAddress,
  parseThreadAddress,
  type ThreadAddress,
} from "@t3tools/shared/threadAddress";
import type { Element as HastElement } from "hast";
import type { ReactElement, ReactNode } from "react";
import type { ThreadLink } from "@t3tools/shared/threadLinks";
import { threadLinkMessageId } from "@t3tools/shared/threadMessageLinks";
import {
  linkThreadMarkers,
  threadMarkerTargets,
  type ThreadMarkerTargets,
} from "@t3tools/shared/threadMarkers";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { useThreadShell } from "../../state/entities";
import { environmentSummaries } from "../../state/presentation";
import { environmentThreadDetails } from "../../state/threads";
import { ThreadContextChip } from "../ThreadContextChip";
import { forkThreadAddressingAtom, useForkThreadAddressing } from "./ForkMessageLinkTarget";
import { hastPlainTextDeep } from "./markdownHast.logic";
import { safeUrl } from "./markdownUrlTransform";
import { MarkdownThreadLink } from "./MarkdownThreadLink";

/** Fork: a `t3-thread://` link in chat, which opens the thread at the message of its fragment. */
export function ForkThreadLink(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly link: ThreadLink;
  readonly label: string | null;
  readonly href: string;
}) {
  return (
    <MarkdownThreadLink
      environmentId={props.environmentId}
      threadRef={props.threadRef}
      link={props.link}
      label={props.label}
      messageId={threadLinkMessageId(props.href)}
    />
  );
}

/**
 * Fork: the environments that this client knows, while the message environment has
 * `threadAddressing` on, else null. One shared atom for each message environment: every link reads
 * it, and the connection catalog is read only while the setting is on.
 */
const knownThreadEnvironmentIdsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<EnvironmentId> | null =>
    get(forkThreadAddressingAtom(environmentId))
      ? get(environmentSummaries.environmentIdsAtom)
      : null,
  ),
);
const NO_ENVIRONMENT_ATOM = Atom.make<ReadonlyArray<EnvironmentId> | null>(null);

/**
 * Fork: the thread that `href` names by its web address (`parseThreadAddress`), when the message's
 * environment has `threadAddressing` on and this client knows the thread's environment. Null for
 * every other link, which then renders as usual. With the setting off it returns before it parses.
 */
function useForkKnownThreadAddress(
  href: string | undefined,
  environmentId: EnvironmentId | null | undefined,
): ThreadAddress | null {
  const knownIds = useAtomValue(
    environmentId ? knownThreadEnvironmentIdsAtom(environmentId) : NO_ENVIRONMENT_ATOM,
  );
  if (knownIds === null || !href) return null;
  return parseKnownThreadAddress(href, (id) => knownIds.includes(id));
}

/** Fork: the attached-thread chip for a thread web address that `useForkKnownThreadAddress` found. */
function ForkThreadAddressChip(props: {
  readonly address: ThreadAddress;
  readonly href: string;
  readonly label: string;
}) {
  const shell = useThreadShell(scopeThreadRef(props.address.environmentId, props.address.threadId));
  // A bare address is its own label; the chip then needs a word, not the address.
  const label = URL.canParse(props.label) ? "Thread" : props.label;
  const title = shell?.title.trim() || label;
  return (
    <ThreadContextChip
      record={{ ...props.address, title }}
      messageId={props.address.messageId ?? null}
      // Copied text keeps the web address, so it still works outside T3.
      copyMarkdown={`[${title.replace(/[[\]\\\r\n]/g, " ")}](${props.href})`}
    />
  );
}

/**
 * Fork: what a thread web address renders as, or null for the usual link. A known thread is the
 * attached-thread chip. With `threadAddressing` off, an app thread link is text, as `safeUrl` makes it.
 */
export function useForkThreadAddressLink(
  href: string | undefined,
  node: HastElement | undefined,
  children: ReactNode,
  environmentId: EnvironmentId | null | undefined,
): ReactElement | null {
  const address = useForkKnownThreadAddress(href, environmentId);
  const keepAppLinks = useForkThreadAddressing(environmentId);
  if (address && href) {
    return <ForkThreadAddressChip address={address} href={href} label={hastPlainTextDeep(node)} />;
  }
  if (!keepAppLinks && href && safeUrl(href) === "" && parseThreadAddress(href)) {
    return <span>{children}</span>;
  }
  return null;
}

const NO_MARKER_TARGETS: ThreadMarkerTargets = new Map();
// Null, not an empty Map: `Atom.make` reads an iterable as something other than a plain value.
const NO_MARKER_TARGETS_ATOM = Atom.make<ThreadMarkerTargets | null>(null);

/** Fork: `threadMarkerTargets` of a thread, while `threadAddressing` is on. */
const threadMarkerTargetsAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = key.split("\u0000") as [EnvironmentId, ThreadId];
  const ref = scopeThreadRef(environmentId, threadId);
  return Atom.make((get): ThreadMarkerTargets => {
    if (!get(forkThreadAddressingAtom(environmentId))) return NO_MARKER_TARGETS;
    const messages = get(environmentThreadDetails.threadAtom(ref))?.projection.messages ?? [];
    return threadMarkerTargets(messages, Option.getOrNull(get.self<ThreadMarkerTargets>()));
  });
});

/**
 * Fork: `text` with each `[Thread: …; ref=…]` marker that an agent copied turned into a thread link
 * (`linkThreadMarkers`). Only text with `ref=` reads the thread's messages. Without a thread, for
 * example in a task list that edits its source by offset, the text stays as written.
 */
export function useForkThreadMarkers(text: string, threadRef: ScopedThreadRef | undefined): string {
  const targets = useAtomValue(
    threadRef && text.includes("ref=")
      ? threadMarkerTargetsAtom(`${threadRef.environmentId}\u0000${threadRef.threadId}`)
      : NO_MARKER_TARGETS_ATOM,
  );
  return targets === null ? text : linkThreadMarkers(text, targets);
}
