import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { linkedMessageIds } from "@t3tools/client-runtime/fork/linkedMessageIds";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  finishThreadMessageJump,
  requestThreadMessageJump,
} from "@t3tools/client-runtime/thread-message-jump";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { readThreadAppLink, type ThreadAddress } from "@t3tools/shared/threadAddress";
import { threadLinkMessageId } from "@t3tools/shared/threadMessageLinks";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { environmentCatalog, environmentPresentations } from "../state/environments.ts";
import { peerLinkEnvironment } from "../state/peerLinks.ts";
import { appAtomRegistry } from "../state/registry.ts";
import { showAlert } from "../ui/uikit.ts";
import { openAppLink, openTabDetail } from "./rootNavigation.ts";

/*
 * Fork: opens a thread that something outside the navigation tree names: a link from another
 * Android app, or a notification. It only navigates. Nothing here sends, starts, approves or pairs.
 */

/** The other spelling of a requested message id, for when the thread lacks the first one. */
const otherSpelling = new Map<string, MessageId>();

function requestMessage(threadRef: ScopedThreadRef, fragment: string): void {
  const threadKey = scopedThreadKey(threadRef);
  const [first, second] = linkedMessageIds(fragment);
  otherSpelling.clear();
  if (second !== null) otherSpelling.set(threadKey, second);
  requestThreadMessageJump(threadKey, first);
}

/** Asks the thread to show the message that a link names, once its screen has the message. */
export function requestLinkedMessage(threadRef: ScopedThreadRef, href: string): void {
  const fragment = threadLinkMessageId(href);
  if (fragment !== null) requestMessage(threadRef, fragment);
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
  void showAlert(
    m(msg("Thread on another machine")),
    m(
      msg`This app is not connected to the machine ${{ machine: environmentId }}. Add it as an environment to open this thread.`,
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
  openForkThread(address, threadLinkMessageId(url) ?? address.messageId);
  return true;
}

let latest = 0;

/**
 * Opens `address`, also before the app finished its cold start. A machine this app did not add
 * opens read only through a connected machine that links to it, or an alert names it.
 */
export function openForkThread(
  address: ThreadAddress,
  fragment: string | undefined = address.messageId,
): void {
  const request = ++latest;
  const threadRef = { environmentId: address.environmentId, threadId: address.threadId };
  whenCatalogReady(() => {
    // A later link wins over one that waited for the start or for the links of a machine.
    if (request !== latest) return;
    const known = appAtomRegistry
      .get(environmentCatalog.catalogValueAtom)
      .entries.has(address.environmentId);
    if (known) {
      if (fragment !== undefined) requestMessage(threadRef, fragment);
      openAppLink({ kind: "thread", ...threadRef });
      return;
    }
    void findLinkingMachine(threadRef).then((found) => {
      if (request !== latest) return;
      if (found === null) showUnknownMachine(address.environmentId);
      else openTabDetail("Chats", "LinkedThread", { ...found, ...threadRef });
    });
  });
}

/** Runs `then` now, or once the saved environments are read from the disk. */
function whenCatalogReady(then: () => void): void {
  const { catalogValueAtom } = environmentCatalog;
  if (appAtomRegistry.get(catalogValueAtom).isReady) {
    then();
    return;
  }
  const stop = appAtomRegistry.subscribe(catalogValueAtom, (catalog) => {
    if (!catalog.isReady) return;
    stop();
    then();
  });
}

async function findLinkingMachine({ environmentId }: ScopedThreadRef) {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const found = await Promise.all(
    [...presentations].map(async ([viaEnvironmentId, presentation]) => {
      if (presentation.connection.phase !== "connected") return null;
      if (!offersLinkedEnvironments(presentation.serverConfig)) return null;
      const result = await executeAtomQuery(
        appAtomRegistry,
        peerLinkEnvironment.names({ environmentId: viaEnvironmentId, input: {} }),
        { label: "thread link environments", reportFailure: false },
      );
      const link =
        result._tag === "Success"
          ? result.value.links.find((entry) => entry.environmentId === environmentId)
          : undefined;
      return link === undefined ? null : { viaEnvironmentId, label: link.label };
    }),
  );
  return found.find((entry) => entry !== null) ?? null;
}
