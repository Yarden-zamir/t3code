import { useAtomValue } from "@effect/atom-react";
import { withRolloverRecovery } from "@t3tools/client-runtime/fork/instanceRolloverWait";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { serverEnvironment } from "../../state/server";

/** Fork: `thread` as its usage-limit notice shows it while the server continues it by itself. */
export const useRolloverThread = (
  thread: EnvironmentThreadShell,
  environmentId: EnvironmentId,
  nowMs: number,
) =>
  withRolloverRecovery(
    thread,
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId)),
    nowMs,
  );
