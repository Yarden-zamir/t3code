import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { BrowserExtensionClientRecord } from "@t3tools/contracts/forkExtension";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { formatEnvironmentQueryError } from "./query";

const UNKNOWN_EXTENSION_SUBSCRIPTION_TAG = `Unknown request tag: ${WS_METHODS.extensionSubscribeAttached}`;

const EMPTY_ATTACHED_ATOM = Atom.make(AsyncResult.initial<never, never>(false)).pipe(
  Atom.withLabel("web-browser-extensions:empty"),
);

const attachedBrowserExtensionsAtom = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:browser-extensions:attached",
    tag: WS_METHODS.extensionSubscribeAttached,
    idleTtlMs: 0,
  },
);

export const updateBrowserExtensionSettings = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:browser-extensions:update-settings",
  tag: WS_METHODS.extensionUpdateSettings,
  concurrency: {
    mode: "serial",
    key: ({ environmentId, input }) => `${environmentId}:${input.sessionId}`,
  },
});

function isUnknownRpcTagCause(cause: Cause.Cause<unknown>): boolean {
  const squashed = Cause.squash(cause);
  if (typeof squashed === "string") {
    return squashed === UNKNOWN_EXTENSION_SUBSCRIPTION_TAG;
  }
  if (squashed instanceof Error) {
    return squashed.message === UNKNOWN_EXTENSION_SUBSCRIPTION_TAG;
  }
  return false;
}

export function useAttachedBrowserExtensions(
  environmentId: EnvironmentId | null,
  enabled: boolean,
): {
  readonly clients: ReadonlyArray<BrowserExtensionClientRecord>;
  readonly error: string | null;
  readonly unsupported: boolean;
} {
  const atom =
    environmentId === null || !enabled
      ? EMPTY_ATTACHED_ATOM
      : attachedBrowserExtensionsAtom({ environmentId, input: {} });
  const result = useAtomValue(atom);
  const m = useMessages();
  const unsupported = result._tag === "Failure" && isUnknownRpcTagCause(result.cause);
  return {
    clients: AsyncResult.getOrElse(result, () => []),
    error:
      result._tag === "Failure" && !unsupported
        ? formatEnvironmentQueryError(result.cause, m)
        : null,
    unsupported,
  };
}
