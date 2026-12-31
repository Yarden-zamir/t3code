import { useAtomValue } from "@effect/atom-react";
import { linkKnownThreadAddresses } from "@t3tools/client-runtime/fork/threadAddressLinks";
import { EnvironmentId, type MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import {
  linkThreadMarkers,
  type ThreadMarkerTargets,
  threadMarkerTargets,
} from "@t3tools/shared/threadMarkers";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useMemo, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { copyText } from "../../platform/native.ts";
import { environmentCatalog } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadStateAtom,
} from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

const addressingAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.settings.threadAddressing === true,
  ),
);

interface LinkContext {
  readonly known: ReadonlySet<EnvironmentId>;
  readonly markers: ThreadMarkerTargets;
}

const NO_CONTEXT = Atom.make<LinkContext | null>(null);
const NO_MARKERS: ThreadMarkerTargets = new Map();

const markersAtom = Atom.family((key: string) => {
  const [environmentId = "", threadId = ""] = key.split("\u0000");
  const ref = {
    environmentId: EnvironmentId.make(environmentId),
    threadId: ThreadId.make(threadId),
  };
  return Atom.make((get): { readonly targets: ThreadMarkerTargets } => {
    const messages = get(environmentThreadDetails.threadAtom(ref))?.projection.messages ?? [];
    const previous = Option.getOrNull(get.self<{ readonly targets: ThreadMarkerTargets }>());
    const targets = threadMarkerTargets(messages, previous?.targets ?? null);
    return previous?.targets === targets ? previous : { targets };
  });
});

/** Null while the server setting `threadAddressing` of the thread's machine is off. */
const linkContextAtom = Atom.family((key: string) => {
  const [environmentId = "", threadId = ""] = key.split("\u0000");
  return Atom.make((get): LinkContext | null =>
    get(addressingAtom(EnvironmentId.make(environmentId)))
      ? {
          known: new Set(get(environmentCatalog.catalogValueAtom).entries.keys()),
          markers: threadId === "" ? NO_MARKERS : get(markersAtom(key)).targets,
        }
      : null,
  );
});

/**
 * Fork: a message's markdown with thread addresses of known machines, and the thread markers that
 * agents copy, written as `t3-thread://` links, so they show and open like every thread link. Text
 * without a URL or marker subscribes to nothing, and off leaves every text as it is.
 */
export function useForkThreadAddresses<
  Props extends { readonly text: string; readonly threadRef: ScopedThreadRef },
>(props: Props): Props {
  const { text, threadRef } = props;
  const marked = text.includes("[Thread: ") && text.includes("ref=");
  const context = useAtomValue(
    marked || text.includes("://")
      ? linkContextAtom(`${threadRef.environmentId}\u0000${marked ? threadRef.threadId : ""}`)
      : NO_CONTEXT,
  );
  return useMemo(() => {
    if (context === null) return props;
    // A marker becomes an app link first, which the second step reads like any other.
    const linked = linkKnownThreadAddresses(
      linkThreadMarkers(text, context.markers),
      context.known,
    );
    return linked === text ? props : { ...props, text: linked };
  }, [context, props, text]);
}

/** Fork: whether the thread caught up with its server, so a message it lacks is older history. */
export function useThreadCaughtUp({ environmentId, threadId }: ScopedThreadRef): boolean {
  return useAtomValue(
    threadStateAtom(environmentId, threadId),
    (result) => AsyncResult.getOrElse(result, () => null)?.status === "live",
  );
}

const COPIED_MS = 1200;

/** Fork: copies a link to one message, beside its copy button. Hidden while the setting is off. */
export function CopyMessageLinkButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: MessageId;
}) {
  const { threadRef, messageId } = props;
  const theme = useTheme();
  const m = useMessages();
  const [copied, setCopied] = useState(false);
  if (!useAtomValue(addressingAtom(threadRef.environmentId))) return null;
  return (
    <Pressable
      onPress={() => {
        // Labelled by the title, so a paste in a chat reads well and becomes a chip.
        const title = appAtomRegistry.get(
          environmentThreadShells.threadShellAtom(threadRef),
        )?.title;
        copyText(formatThreadLink(threadRef, title, messageId));
        setCopied(true);
        setTimeout(() => setCopied(false), COPIED_MS);
      }}
      accessibilityTitle={copied ? m(msg("Copied")) : m(msg("Copy message link"))}
      layout={{ width: 30, height: 30, alignItems: "center", justifyContent: "center" }}
    >
      <Icon name={copied ? "checkmark" : "link"} size={13} color={theme.iconSubtle} />
    </Pressable>
  );
}
