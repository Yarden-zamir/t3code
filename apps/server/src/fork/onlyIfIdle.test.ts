import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import {
  CUSTOM_SHELL_MESSAGE,
  makeRefuseBusy,
  OPEN_COMMAND_MESSAGE,
  THREAD_NOT_IDLE_MESSAGE,
} from "./onlyIfIdle.ts";
import type { ProgramState } from "./terminalSessionFork.ts";

const threadId = ThreadId.make("thread");
const idle = {
  activeRunId: null,
  pendingRuntimeRequest: null,
  limitRecovery: null,
} as unknown as OrchestrationV2ThreadShell;

const terminals = (busy?: string, why: ProgramState = "program") =>
  Layer.succeed(TerminalManager.TerminalManager, {
    forkMayRunProgram: ({ threadId }: { readonly threadId: string }) =>
      Effect.succeed(threadId === busy && why),
  } as unknown as TerminalManager.TerminalManager["Service"]);

const answer = (
  shell: OrchestrationV2ThreadShell | null,
  onlyIfIdle: boolean | undefined,
  recovery: { readonly candidate?: object; readonly isStopped?: boolean } = {},
) =>
  Effect.gen(function* () {
    const refuseBusy = yield* makeRefuseBusy(
      {
        getThreadShell: () => Effect.succeed(shell),
        getThreadRecords: () => Effect.succeed({ turnItems: [], runs: [] }),
        getLimitRecoveryCandidates: () =>
          Effect.succeed(recovery.candidate === undefined ? [] : [recovery.candidate]),
        hasRunInterruptRequest: () => Effect.succeed(recovery.isStopped === true),
      } as unknown as ProjectionStoreV2["Service"],
      {
        getSettings: Effect.succeed({
          ...DEFAULT_SERVER_SETTINGS,
          autoResumeLimitedThreads: true,
        }),
      },
    );
    return yield* refuseBusy({ type: "thread.settle", threadId, onlyIfIdle }).pipe(
      Effect.match({ onFailure: (message) => message, onSuccess: () => "taken" }),
    );
  });

describe("onlyIfIdle", () => {
  it.effect("takes an idle thread, and looks at nothing without the field", () =>
    Effect.gen(function* () {
      expect(yield* answer(idle, true)).toBe("taken");
      expect(yield* answer(null, undefined)).toBe("taken");
    }).pipe(Effect.provide(terminals())),
  );

  const limited = {
    id: threadId,
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: "1970-01-01T01:00:00.000Z",
    latestRunId: "run",
    latestRunCompletedAt: DateTime.makeUnsafe(0),
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
    lineage: {},
  };
  const armed = { runId: "run", resetAt: limited.usageLimitResetAt, autoResume: true };

  it.effect("leaves a thread alone that goes on by itself after its last usage limit", () =>
    Effect.gen(function* () {
      const candidate = { ...limited, limitRecovery: armed };
      expect(yield* answer(idle, true, { candidate })).toBe(THREAD_NOT_IDLE_MESSAGE);
      // The recovery worker did not get to it yet.
      expect(yield* answer(idle, true, { candidate: limited })).toBe(THREAD_NOT_IDLE_MESSAGE);
      expect(yield* answer(idle, true, { candidate: limited, isStopped: true })).toBe("taken");
      // An old flag of a thread that went on since.
      const finished = { ...idle, limitRecovery: armed } as never;
      expect(yield* answer(finished, true)).toBe("taken");
    }).pipe(Effect.provide(terminals())),
  );

  it.effect("leaves a thread alone while a program can run in a terminal", () =>
    Effect.gen(function* () {
      expect(yield* answer(idle, true)).toBe(THREAD_NOT_IDLE_MESSAGE);
    }).pipe(Effect.provide(terminals(threadId))),
  );

  it.effect.each([
    ["customShell", CUSTOM_SHELL_MESSAGE],
    ["openCommand", OPEN_COMMAND_MESSAGE],
  ] as const)("says that a terminal is why it leaves a thread alone: %s", ([why, message]) =>
    Effect.gen(function* () {
      expect(yield* answer(idle, true)).toBe(message);
    }).pipe(Effect.provide(terminals(threadId, why))),
  );

  it.effect("leaves a thread alone when nobody can say what runs in its terminals", () =>
    Effect.gen(function* () {
      expect(yield* answer(idle, true)).toBe(THREAD_NOT_IDLE_MESSAGE);
    }),
  );
});
