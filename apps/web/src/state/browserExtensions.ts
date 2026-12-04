import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  type BrowserExtensionClientRecord,
  type EnvironmentId,
  WS_METHODS,
} from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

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

export function useAttachedBrowserExtensions(
  environmentId: EnvironmentId | null,
  enabled: boolean,
): {
  readonly clients: ReadonlyArray<BrowserExtensionClientRecord>;
  readonly error: string | null;
} {
  const query = useEnvironmentQuery(
    environmentId === null || !enabled
      ? null
      : attachedBrowserExtensionsAtom({ environmentId, input: {} }),
  );
  return {
    clients: query.data ?? [],
    error: query.error,
  };
}
