import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { loadBalancingSendWarning } from "./composerSend.logic";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const localThread = threadContextRecord(scopeThreadRef(local, ThreadId.make("a")), "Local");
const remoteThread = threadContextRecord(scopeThreadRef(remote, ThreadId.make("b")), "Remote");

describe("loadBalancingSendWarning", () => {
  it("accepts a machine that reads the other machine through the machine map (MM-1906)", () => {
    expect(
      loadBalancingSendWarning({
        pending: false,
        threadContexts: [localThread, remoteThread],
        candidateEnvironmentIds: [remote, local],
        readableEnvironmentIds: (id) => (id === local ? [local, remote] : [id]),
      }).description,
    ).toMatch(/No eligible machine has available resources/);
  });
});
