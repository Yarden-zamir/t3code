import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";

import { useReadableEnvironmentIdsByEnvironment } from "../../state/machineMap";

/** Fork: MM-1906. Only a draft with attached threads asks the machines what they can read. */
export function useReadableThreadEnvironments(input: {
  readonly environmentId: EnvironmentId;
  readonly logicalProjectEnvironments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>;
  readonly referencedThreadContexts: ReadonlyArray<ThreadContextRecord>;
}) {
  const readable = useReadableEnvironmentIdsByEnvironment(
    input.referencedThreadContexts.length > 0
      ? [
          input.environmentId,
          ...input.logicalProjectEnvironments.map((candidate) => candidate.environmentId),
        ]
      : [],
  );
  return (target: EnvironmentId) => readable.get(target) ?? [target];
}
