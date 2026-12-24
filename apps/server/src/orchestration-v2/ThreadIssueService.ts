/**
 * Issues linked to threads: the link and unlink commands the server's own surfaces (MCP) go
 * through. A link records how the tracker named the issue when it was made; nothing refreshes
 * it, and opening the issue reads its live state.
 *
 * @module orchestration-v2/ThreadIssueService
 */
import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  threadIssueKeysEqual,
  type IssueDetail,
  type IssueLinkedThreadsResult,
  type IssueOperationError,
  type IssueRef,
  type ThreadIssueKey,
  type ThreadIssueLinkSource,
} from "@t3tools/contracts/issue";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { listLinkedIssueThreads } from "../issue/linkedThreads.ts";
import { evaluateIssueWatch } from "./issueWatch.ts";
import * as Orchestrator from "./Orchestrator.ts";

export interface LinkThreadIssueInput {
  readonly threadId: ThreadId;
  readonly ref: IssueRef & { readonly host: string };
  readonly url: string;
  readonly displayKey: string;
  readonly title: string;
  readonly source: ThreadIssueLinkSource;
}

export interface UnlinkThreadIssueInput {
  readonly threadId: ThreadId;
  readonly key: ThreadIssueKey;
}

export class ThreadIssueService extends Context.Service<
  ThreadIssueService,
  {
    /** Linking a linked issue is a no-op. */
    readonly link: (
      input: LinkThreadIssueInput,
    ) => Effect.Effect<{ readonly alreadyLinked: boolean }, Orchestrator.OrchestratorV2Error>;
    readonly unlink: (
      input: UnlinkThreadIssueInput,
    ) => Effect.Effect<{ readonly wasLinked: boolean }, Orchestrator.OrchestratorV2Error>;
    /** Starts or stops a linked issue's watch. Null when the issue is not linked to the thread. */
    readonly setWatching: (input: {
      readonly threadId: ThreadId;
      readonly key: ThreadIssueKey;
      readonly watching: boolean;
    }) => Effect.Effect<{ readonly wasWatching: boolean } | null, Orchestrator.OrchestratorV2Error>;
    /**
     * After the thread's agent changed the issue through T3 Code, its watch takes `detail`, read
     * after the change, as seen, so the agent is not woken by its own edit. A close it made ends
     * the watch quietly.
     */
    readonly absorbOwnEdit: (input: {
      readonly threadId: ThreadId;
      readonly key: ThreadIssueKey;
      readonly detail: IssueDetail;
    }) => Effect.Effect<void, Orchestrator.OrchestratorV2Error>;
    /** Every thread the issue is linked to, most recently active first. */
    readonly linkedThreads: (
      key: ThreadIssueKey,
    ) => Effect.Effect<IssueLinkedThreadsResult, IssueOperationError>;
  }
>()("t3/orchestration-v2/ThreadIssueService") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;
  const sql = yield* SqlClient.SqlClient;

  const commandId = (tag: string, threadId: ThreadId) =>
    random.uuidV4().pipe(
      Effect.orDie,
      Effect.map((uuid) => CommandId.make(`server:thread-issue-${tag}:${threadId}:${uuid}`)),
    );

  const isLinked = (threadId: ThreadId, key: ThreadIssueKey) =>
    orchestrator
      .getThreadShell(threadId)
      .pipe(
        Effect.map(
          (thread) => thread?.issues?.some((link) => threadIssueKeysEqual(link, key)) === true,
        ),
      );

  const link: ThreadIssueService["Service"]["link"] = Effect.fn("ThreadIssueService.link")(
    function* (input) {
      if (yield* isLinked(input.threadId, input.ref)) return { alreadyLinked: true };
      yield* orchestrator.dispatch({
        type: "thread.issue.link",
        commandId: yield* commandId("link", input.threadId),
        threadId: input.threadId,
        tracker: input.ref.tracker,
        host: input.ref.host,
        scope: input.ref.scope,
        key: input.ref.key,
        projectId: input.ref.projectId,
        url: input.url,
        displayKey: input.displayKey,
        title: input.title,
        source: input.source,
      });
      return { alreadyLinked: false };
    },
  );

  const unlink: ThreadIssueService["Service"]["unlink"] = Effect.fn("ThreadIssueService.unlink")(
    function* (input) {
      if (!(yield* isLinked(input.threadId, input.key))) return { wasLinked: false };
      yield* orchestrator.dispatch({
        type: "thread.issue.unlink",
        commandId: yield* commandId("unlink", input.threadId),
        threadId: input.threadId,
        tracker: input.key.tracker,
        host: input.key.host,
        scope: input.key.scope,
        key: input.key.key,
      });
      return { wasLinked: true };
    },
  );

  const linkOf = (threadId: ThreadId, key: ThreadIssueKey) =>
    orchestrator
      .getThreadShell(threadId)
      .pipe(
        Effect.map((thread) => thread?.issues?.find((link) => threadIssueKeysEqual(link, key))),
      );

  const setWatching: ThreadIssueService["Service"]["setWatching"] = Effect.fn(
    "ThreadIssueService.setWatching",
  )(function* (input) {
    const link = yield* linkOf(input.threadId, input.key);
    if (link === undefined) return null;
    const wasWatching = link.watch !== undefined;
    if (wasWatching !== input.watching) {
      yield* orchestrator.dispatch({
        type: "thread.issue.watch",
        commandId: yield* commandId("watch", input.threadId),
        threadId: input.threadId,
        tracker: link.tracker,
        host: link.host,
        scope: link.scope,
        key: link.key,
        watching: input.watching,
      });
    }
    return { wasWatching };
  });

  const absorbOwnEdit: ThreadIssueService["Service"]["absorbOwnEdit"] = Effect.fn(
    "ThreadIssueService.absorbOwnEdit",
  )(function* (input) {
    const link = yield* linkOf(input.threadId, input.key);
    const watch = link?.watch;
    if (link === undefined || watch === undefined) return;
    const report = evaluateIssueWatch(watch, input.detail);
    yield* orchestrator.dispatch({
      type: "thread.issue-watch.sync",
      commandId: yield* commandId("watch-absorb", input.threadId),
      threadId: input.threadId,
      watches: [
        {
          tracker: link.tracker,
          host: link.host,
          scope: link.scope,
          key: link.key,
          startedAt: watch.startedAt,
          watch: report.ended ? null : { startedAt: watch.startedAt, seen: report.seen },
        },
      ],
    });
  });

  const linkedThreads: ThreadIssueService["Service"]["linkedThreads"] = (key) =>
    listLinkedIssueThreads(key).pipe(Effect.provideService(SqlClient.SqlClient, sql));

  return ThreadIssueService.of({ link, unlink, setWatching, absorbOwnEdit, linkedThreads });
});

export const layer = Layer.effect(ThreadIssueService, make);
