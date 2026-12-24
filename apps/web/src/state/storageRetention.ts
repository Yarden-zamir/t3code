import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentAtomList } from "./environmentAtomList";

/** Fork: a dry run of history retention on one machine. */
export const previewStorageRetention = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:storage-retention:preview",
  tag: WS_METHODS.storageRetentionPreview,
  concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
});

/** Fork: runs history retention on one machine; the same call that the kitshn op makes. */
export const runStorageRetention = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:storage-retention:run",
  tag: WS_METHODS.storageRetentionRun,
  concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
});

export const storageRetentionRunPermissionsAtom = environmentAtomList(
  "web-storage-retention-run-permissions",
  runStorageRetention.permissionAtom,
);
