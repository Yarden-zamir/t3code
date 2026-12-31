import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { linkedIds } from "@t3tools/client-runtime/fork/linkedIds";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  finishThreadMessageJump,
  requestThreadMessageJump,
} from "@t3tools/client-runtime/thread-message-jump";
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { readThreadAppLink, type ThreadAddress } from "@t3tools/shared/threadAddress";
import { parseThreadLinkHref, type ThreadLink } from "@t3tools/shared/threadLinks";
import { threadLinkMessageId } from "@t3tools/shared/threadMessageLinks";
import type * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { environmentCatalog, environmentPresentations } from "../state/environments.ts";
import { orchestrationEnvironment } from "../state/orchestration.ts";
import { peerLinkEnvironment } from "../state/peerLinks.ts";
import { appAtomRegistry } from "../state/registry.ts";
import { environmentThreadDetails, environmentThreadShells } from "../state/threads.ts";
import { showAlert } from "../ui/uikit.ts";
import { startAttempt } from "./forkAttempt.ts";
import { firstFound } from "./forkFirstFound.ts";
import {
  activeNavigationRouteAtom,
  goBackInActiveStack,
  openAppLink,
  openTabDetail,
} from "./rootNavigation.ts";

/*
 * Fork: opens a thread that something outside the navigation tree names: a link from another
 * Android app, or a notification. It only navigates. Nothing here sends, starts, approves or pairs.
 */

/** The other spelling of a requested message id, for when the thread lacks the first one. */
const otherSpelling = new Map<string, MessageId>();

function requestMessage(threadRef: ScopedThreadRef, fragment: string): void {
  const threadKey = scopedThreadKey(threadRef);
  const [first, second] = linkedIds(fragment);
  otherSpelling.clear();
  if (second !== null) otherSpelling.set(threadKey, MessageId.make(second));
  requestThreadMessageJump(threadKey, MessageId.make(first));
}

/** A thread link with the text it was read from, which can also name a message. */
export type Link = ThreadLink & { readonly href?: string };

/** Asks the thread to show the message that a link names, once its screen has the message. */
export function requestLinkedMessage(threadRef: ScopedThreadRef, href = ""): void {
  const fragment = threadLinkMessageId(href);
  if (fragment !== null) requestMessage(threadRef, fragment);
}

/** A link in a chat opened a thread that the list does not have: its message, or why it is empty. */
export function openedUnlistedThread(threadRef: ScopedThreadRef, href?: string): void {
  requestLinkedMessage(threadRef, href);
  void explainOffline(threadRef);
}

/** The thread has no message with the requested id: tries its other spelling, else says so. */
export function requestedMessageMissing(threadKey: string): void {
  const second = otherSpelling.get(threadKey);
  otherSpelling.clear();
  finishThreadMessageJump(threadKey);
  if (second !== undefined) {
    requestThreadMessageJump(threadKey, second);
    return;
  }
  void showAlert(
    m(msg("Message not found")),
    m(msg("It may be deleted, or it is not part of this thread.")),
  );
}

export function showUnknownMachine(environmentId: string): void {
  // The id comes from the link, so it must not read as a sentence of this app.
  const machine = environmentId.replace(/[^\w-]+/g, "").slice(0, 48);
  void showAlert(
    m(msg("Thread on another machine")),
    m(
      msg`This app is not connected to the machine ${{ machine }}. Add it as an environment to open this thread.`,
    ),
  );
}

/**
 * Opens a link that another app handed over (`t3-thread://v2/…`, `t3code://threads/…`). False for
 * any other link, and for a malformed one, which opens nothing.
 */
export function openForkThreadLink(url: string): boolean {
  const address = readThreadAppLink(url);
  if (address === null) return false;
  // The address is decoded, but a copied link holds the ids as they are.
  const [threadId, otherThreadId] = linkedIds(
    parseThreadLinkHref(url)?.threadId ?? address.threadId,
  );
  openForkThread(
    { ...address, threadId: ThreadId.make(threadId) },
    {
      fromOutside: true,
      fragment: threadLinkMessageId(url) ?? address.messageId,
      otherThreadId: otherThreadId === null ? undefined : ThreadId.make(otherThreadId),
    },
  );
  return true;
}

/**
 * Opens `address`, also before the app finished its cold start. A machine this app did not add
 * opens read only through a connected machine that links to it, or an alert names it. Nothing opens
 * late once the owner went to another screen.
 */
export function openForkThread(
  address: ThreadAddress,
  link: {
    readonly fragment?: string | undefined;
    /** The other spelling of the thread id, for when only that thread exists. */
    readonly otherThreadId?: ThreadId | undefined;
    /** Another app asks for it, so a terminal thread starts no shell. */
    readonly fromOutside?: boolean | undefined;
  } = { fragment: address.messageId },
): void {
  const isWanted = startAttempt();
  const { environmentId } = address;
  const threadRef = { environmentId, threadId: address.threadId };
  const show = (ref: ScopedThreadRef) => {
    if (link.fragment !== undefined) requestMessage(ref, link.fragment);
    openAppLink({ kind: "thread", ...ref, fromOutside: link.fromOutside === true });
  };
  whenCatalogReady(async () => {
    if (!isWanted()) return;
    if (appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.has(environmentId)) {
      show(threadRef);
      if (isListed(threadRef)) return;
      const other = await explainEmptyThread(threadRef, link.otherThreadId);
      if (other !== null) show(other);
      return;
    }
    const found = await findLinkingMachine(environmentId);
    if (!isWanted()) return;
    if (found === null) showUnknownMachine(environmentId);
    // Known limit: the read-only view opens at its end, not at the message.
    else openTabDetail("Chats", "LinkedThread", { ...found, ...threadRef });
  });
}

const isListed = (threadRef: ScopedThreadRef) =>
  appAtomRegistry.get(environmentThreadShells.threadShellAtom(threadRef)) !== null;

/** The thread is on screen, and there is nothing of it to show. */
function isShownEmpty(threadRef: ScopedThreadRef): boolean {
  const shown = appAtomRegistry.get(activeNavigationRouteAtom).threadRef;
  return (
    shown?.environmentId === threadRef.environmentId &&
    shown.threadId === threadRef.threadId &&
    !isListed(threadRef) &&
    appAtomRegistry.get(environmentThreadDetails.threadOutlineAtom(threadRef)) === null
  );
}

const environmentLabel = (environmentId: ScopedThreadRef["environmentId"]) =>
  appAtomRegistry.get(environmentPresentations.presentationsAtom).get(environmentId)?.entry.target
    .label ?? "";

/** Names the machine of an empty thread when it does not connect. True once it is connected. */
async function explainOffline(threadRef: ScopedThreadRef): Promise<boolean> {
  const { environmentId } = threadRef;
  const connected = await waitFor(
    environmentPresentations.connectionPhaseAtom(environmentId),
    (phase) => phase === "connected",
  );
  if (!connected && isShownEmpty(threadRef)) {
    void showAlert(
      m(msg`${{ environment: environmentLabel(environmentId) }} is not connected.`),
      m(msg("This thread shows when the machine is back.")),
    );
  }
  return connected;
}

/**
 * A thread that the list does not have opens at once, since it can be archived or not synced yet.
 * An empty chat must not stand for an offline machine or a deleted thread. Returns the thread of
 * the other spelling when only that one exists.
 */
async function explainEmptyThread(
  threadRef: ScopedThreadRef,
  otherThreadId: ThreadId | undefined,
): Promise<ScopedThreadRef | null> {
  if (!(await explainOffline(threadRef))) return null;
  const { environmentId, threadId } = threadRef;
  const threadIds = otherThreadId === undefined ? [threadId] : [threadId, otherThreadId];
  const result = await executeAtomQuery(
    appAtomRegistry,
    orchestrationEnvironment.threadLinkMetadata({ environmentId, input: { threadIds } }),
    { label: "thread link target", reportFailure: false },
  );
  if (result._tag !== "Success" || result.value[threadId] !== undefined) return null;
  if (!isShownEmpty(threadRef)) return null;
  if (otherThreadId !== undefined && result.value[otherThreadId] !== undefined) {
    return { environmentId, threadId: otherThreadId };
  }
  goBackInActiveStack();
  const environment = environmentLabel(environmentId);
  void showAlert(
    m(msg("Thread not found")),
    m(msg`It may be deleted or not on ${{ environment }}.`),
  );
  return null;
}

/** How long a link waits for a machine before it says that the machine is not connected. */
const CONNECT_WAIT_MS = 8_000;

/** Whether `accepts` came true in time. */
function waitFor<A>(atom: Atom.Atom<A>, accepts: (value: A) => boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (accepted: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(accepted);
    };
    const timer = setTimeout(() => finish(false), CONNECT_WAIT_MS);
    const stop = appAtomRegistry.subscribe(atom, (value) => {
      if (accepts(value)) finish(true);
    });
    if (accepts(appAtomRegistry.get(atom))) finish(true);
  });
}

/** Runs `then` now, or once the saved environments are read from the disk. */
function whenCatalogReady(then: () => Promise<void>): void {
  const { catalogValueAtom } = environmentCatalog;
  if (appAtomRegistry.get(catalogValueAtom).isReady) {
    void then();
    return;
  }
  const stop = appAtomRegistry.subscribe(catalogValueAtom, (catalog) => {
    if (!catalog.isReady) return;
    stop();
    void then();
  });
}

/** The first connected machine that links to `environmentId`. One that does not answer holds up no other. */
function findLinkingMachine(environmentId: ScopedThreadRef["environmentId"]) {
  const { presentationsAtom } = environmentPresentations;
  const lookups = [...appAtomRegistry.get(presentationsAtom).keys()].map(async (via) => {
    // At a cold start, the machine may still be connecting.
    await waitFor(presentationsAtom, (presentations) => {
      const machine = presentations.get(via);
      const phase = machine?.connection.phase;
      return phase === "connected" ? machine?.serverConfig !== null : phase !== "connecting";
    });
    const machine = appAtomRegistry.get(presentationsAtom).get(via);
    if (machine?.connection.phase !== "connected") return null;
    if (!offersLinkedEnvironments(machine.serverConfig)) return null;
    const result = await executeAtomQuery(
      appAtomRegistry,
      peerLinkEnvironment.names({ environmentId: via, input: {} }),
      { label: "thread link environments", reportFailure: false },
    );
    if (result._tag !== "Success") return null;
    const link = result.value.links.find((entry) => entry.environmentId === environmentId);
    return link === undefined ? null : { viaEnvironmentId: via, label: link.label };
  });
  return firstFound(lookups, CONNECT_WAIT_MS);
}
