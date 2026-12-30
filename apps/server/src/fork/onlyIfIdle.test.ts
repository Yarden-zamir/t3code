import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { makeRefuseBusy, THREAD_NOT_IDLE_MESSAGE } from "./onlyIfIdle.ts";

const threadId = ThreadId.make("thread");
const idle = {
  activeRunId: null,
  pendingRuntimeRequest: null,
  limitRecovery: null,
} as unknown as OrchestrationV2ThreadShell;

const terminals = (options: { readonly polled?: string; readonly active?: string } = {}) =>
  Layer.succeed(TerminalManager.TerminalManager, {
    listMetadata: Effect.succeed([
      { threadId: options.polled ?? "none", terminalId: "a", hasRunningSubprocess: true },
      { threadId, terminalId: "b", hasRunningSubprocess: false },
    ]),
    hasActiveSubprocess: ({ threadId }: { readonly threadId: string }) =>
      Effect.succeed(threadId === options.active),
  } as unknown as TerminalManager.TerminalManager["Service"]);

const answer = (
  shell: OrchestrationV2ThreadShell | null,
  onlyIfIdle: boolean | undefined,
  type: "thread.archive" | "thread.settle" = "thread.archive",
) =>
  Effect.gen(function* () {
    const refuseBusy = yield* makeRefuseBusy({
      getThreadShell: () => Effect.succeed(shell),
      getThreadRecords: () => Effect.succeed({ turnItems: [], runs: [] }),
    } as unknown as ProjectionStoreV2["Service"]);
    return yield* refuseBusy({ type, threadId, onlyIfIdle }).pipe(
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

  it.effect("leaves a thread alone that goes on by itself after a usage limit", () =>
    Effect.gen(function* () {
      const recovery = { runId: "run", resetAt: "2026-12-30T20:00:00.000Z" };
      const armed = { ...idle, limitRecovery: { ...recovery, autoResume: true } };
      expect(yield* answer(armed as never, true, "thread.settle")).toBe(THREAD_NOT_IDLE_MESSAGE);
      const off = { ...idle, limitRecovery: { ...recovery, autoResume: false } };
      expect(yield* answer(off as never, true, "thread.settle")).toBe("taken");
    }).pipe(Effect.provide(terminals())),
  );

  it.effect.each([
    ["one that settle leaves running", { active: threadId }],
    ["one that settle would stop", { polled: threadId }],
  ] as const)("leaves a thread alone while a program runs in a terminal: %s", ([, options]) =>
    answer(idle, true).pipe(
      Effect.tap((result) => Effect.sync(() => expect(result).toBe(THREAD_NOT_IDLE_MESSAGE))),
      Effect.provide(terminals(options)),
    ),
  );

  it.effect("leaves a thread alone when nobody can say what runs in its terminals", () =>
    Effect.gen(function* () {
      expect(yield* answer(idle, true)).toBe(THREAD_NOT_IDLE_MESSAGE);
    }),
  );
});
