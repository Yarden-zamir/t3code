/**
 * Fork: when a server push notifies a device. Web Push and native push both use this watcher: a
 * thread starts to wait for the user, completes or fails, or the main terminal of a terminal
 * thread has a new attention. With no target, the watcher reads no thread.
 */
import {
  DEFAULT_TERMINAL_ID,
  type TerminalMetadataStreamEvent,
  type TerminalSummary,
} from "@t3tools/contracts/terminal";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isTerminalThread, type TerminalAttention } from "@t3tools/contracts/forkTerminalThreads";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { type AgentAwarenessPhase, projectThreadAwarenessV2 } from "@t3tools/shared/agentAwareness";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { makeForegroundWorkTracker } from "../orchestration-v2/foregroundWork.ts";
import { shouldPublishAgentAwarenessEvent } from "../relay/AgentAwarenessRelay.ts";
import { forkParked } from "../serverActivation.ts";

const ACTIVE_PHASES: ReadonlySet<AgentAwarenessPhase> = new Set([
  "starting",
  "running",
  "waiting_for_approval",
  "waiting_for_input",
]);

/**
 * The phase change that needs a notification, or null. A thread first seen since start never
 * notifies, so a restart does not repeat alerts. Completion or failure notifies only after an
 * active phase, because a new session reads `completed` before its first turn. Shells leave out
 * silent idle compactions unless they fail, so those notify only on failure.
 */
export function attentionTransition(
  previous: AgentAwarenessPhase | null | undefined,
  next: AgentAwarenessPhase | null,
): "waiting_for_approval" | "waiting_for_input" | "completed" | "failed" | null {
  if (previous === undefined || next === previous) return null;
  if (next === "waiting_for_approval" || next === "waiting_for_input") return next;
  if ((next === "completed" || next === "failed") && previous !== null) {
    return ACTIVE_PHASES.has(previous) ? next : null;
  }
  return null;
}

function transitionTitle(
  thread: Pick<OrchestrationV2ThreadShell, "lastErrorClass">,
  transition: NonNullable<ReturnType<typeof attentionTransition>>,
): string {
  // The same titles as `ThreadNotificationCoordinator`.
  return transition === "completed"
    ? "Thread completed"
    : transition === "waiting_for_approval"
      ? "Approval needed"
      : transition === "waiting_for_input"
        ? "Input needed"
        : thread.lastErrorClass === "usage_limit"
          ? "Usage limit reached"
          : "Thread failed";
}

/** The same titles as `ForkTerminalThreadNotifications` on the web. */
export function terminalAttentionTitle(attention: TerminalAttention): string {
  if (attention.kind === "bell") return "Input needed";
  return (attention.exitCode ?? 0) !== 0 ? "Program failed" : "Program done";
}

/**
 * The attentions of main terminals in a metadata event that were not there before, and the
 * record of each thread's last attention after it. The snapshot at the start of a subscription
 * only records, so a resubscription does not repeat old attentions.
 */
export function newTerminalAttentions(
  seen: ReadonlyMap<string, string>,
  event: TerminalMetadataStreamEvent,
): {
  readonly seen: ReadonlyMap<string, string>;
  readonly fresh: ReadonlyArray<{
    readonly threadId: string;
    readonly attention: TerminalAttention;
  }>;
} {
  if (event.type === "remove") {
    if (event.terminalId !== DEFAULT_TERMINAL_ID) return { seen, fresh: [] };
    const next = new Map(seen);
    next.delete(event.threadId);
    return { seen: next, fresh: [] };
  }
  const terminals: ReadonlyArray<TerminalSummary> =
    event.type === "snapshot" ? event.terminals : [event.terminal];
  const next = new Map(event.type === "snapshot" ? [] : seen);
  const fresh: Array<{ readonly threadId: string; readonly attention: TerminalAttention }> = [];
  for (const terminal of terminals) {
    const attention = terminal.attention;
    if (terminal.terminalId !== DEFAULT_TERMINAL_ID || attention === undefined) continue;
    if (event.type === "upsert" && seen.get(terminal.threadId) !== attention.at) {
      fresh.push({ threadId: terminal.threadId, attention });
    }
    next.set(terminal.threadId, attention.at);
  }
  return { seen: next, fresh };
}

/** One notification for one thread. */
export interface AttentionNotice {
  readonly environmentId: EnvironmentId;
  readonly thread: OrchestrationV2ThreadShell;
  readonly title: string;
  /** Differs for each notice of the same thread. */
  readonly key: string;
}

/** Returns the function that starts the watcher in the scope of the server. */
export const makeAttentionWatcher = Effect.fn("PushAttention.makeAttentionWatcher")(
  function* (options: {
    /** For log messages, for example "Web Push". */
    readonly name: string;
    readonly hasTargets: Effect.Effect<boolean>;
    readonly notify: (notice: AttentionNotice) => Effect.Effect<void>;
  }) {
    const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const terminals = yield* TerminalManager.TerminalManager;

    // The last phase of each thread since the start. Cleared while there is no target.
    const phases = new Map<ThreadId, AgentAwarenessPhase | null>();

    const observeThread = Effect.fn("PushAttention.observeThread")(
      function* (threadId: ThreadId) {
        if (!(yield* options.hasTargets)) {
          phases.clear();
          return;
        }
        const thread = yield* threads.getThreadShell(threadId);
        const environmentId = yield* serverEnvironment.getEnvironmentId;
        const phase =
          thread === null || thread.archivedAt !== null
            ? null
            : (projectThreadAwarenessV2({
                environmentId,
                project: { title: "" },
                thread,
              })?.phase ?? null);
        const transition = attentionTransition(phases.get(threadId), phase);
        phases.set(threadId, phase);
        if (transition === null || thread === null) return;
        yield* options.notify({
          environmentId,
          thread,
          title: transitionTitle(thread, transition),
          key: `${transition}:${thread.updatedAt}`,
        });
      },
      (effect, threadId) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`${options.name} could not read a thread`, {
              threadId,
              cause: String(cause),
            }),
          ),
        ),
    );

    const notifyTerminalAttention = Effect.fn("PushAttention.notifyTerminalAttention")(
      function* (input: { readonly threadId: string; readonly attention: TerminalAttention }) {
        if (!(yield* options.hasTargets)) return;
        const thread = yield* threads.getThreadShell(ThreadId.make(input.threadId));
        if (thread === null || thread.archivedAt !== null || !isTerminalThread(thread)) return;
        const environmentId = yield* serverEnvironment.getEnvironmentId;
        yield* options.notify({
          environmentId,
          thread,
          title: terminalAttentionTitle(input.attention),
          key: `terminal:${input.attention.at}`,
        });
      },
      (effect, input) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`${options.name} could not read a terminal thread`, {
              threadId: input.threadId,
              cause: String(cause),
            }),
          ),
        ),
    );

    const start: () => Effect.Effect<void, never, Scope.Scope> = Effect.fn("PushAttention.start")(
      function* () {
        const worker = yield* makeDrainableWorker(observeThread);
        const terminalWorker = yield* makeDrainableWorker(notifyTerminalAttention);
        const isForegroundItem = makeForegroundWorkTracker();
        yield* forkParked(
          Stream.runForEach(threads.streamDomainEvents, (event) =>
            shouldPublishAgentAwarenessEvent(event, isForegroundItem(event))
              ? worker.enqueue(event.threadId)
              : Effect.void,
          ),
        );
        let seenAttentions: ReadonlyMap<string, string> = new Map();
        yield* forkParked(
          Effect.acquireRelease(
            terminals.subscribeMetadata((event) => {
              const { seen, fresh } = newTerminalAttentions(seenAttentions, event);
              seenAttentions = seen;
              return Effect.forEach(fresh, terminalWorker.enqueue, { discard: true });
            }),
            (unsubscribe) => Effect.sync(unsubscribe),
          ).pipe(Effect.andThen(Effect.never), Effect.scoped),
        );
      },
    );
    return start;
  },
);
