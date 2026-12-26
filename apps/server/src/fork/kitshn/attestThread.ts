// oxlint-disable effecttsgo/node-builtin-import -- a synchronous hash for a name.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { displayName } from "./displayName.ts";
import * as KitshnConnection from "./KitshnConnection.ts";

/**
 * The name of the thread for kitshn, which takes 128 characters at most. The id of a delegated
 * thread can be longer: it holds the ids above it. A short id stays, because grants name it, but
 * not one that looks like a hash: two threads must never share a name.
 */
const threadSubject = (threadId: string) => {
  const subject = `thread-${threadId}`;
  return subject.length <= 128 && !threadId.startsWith("sha256:")
    ? subject
    : `thread-sha256:${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}`;
};

export const makeAttestThread = Effect.gen(function* () {
  const kitshn = yield* KitshnConnection.KitshnConnection;
  const sql = yield* SqlClient.SqlClient;

  // Only a chosen or generated title is public. A seed, inherited fork name or unnamed task can contain a prompt.
  const readName = Effect.fn("Kitshn.readThreadName")(function* (threadId: string) {
    const [row] = yield* sql<{ readonly title: string; readonly changedAt: string | null }>`
      SELECT t.title, json_extract(t.payload_json, '$.titleChangedAt') AS changedAt FROM orchestration_v2_projection_threads t
      WHERE t.thread_id = ${threadId} AND t.deleted_at IS NULL AND (
        json_type(t.payload_json, '$.titleRenamed') = 'true'
        OR json_type(t.payload_json, '$.titleChangedAt') = 'text'
        OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_subagents s
          WHERE s.subagent_id = json_extract(t.payload_json, '$.forkedFrom.nodeId')
            AND s.child_thread_id = t.thread_id AND s.origin = 'app_owned'
            AND json_extract(s.payload_json, '$.title') = t.title
        )
      )
    `;
    const name = displayName(row?.title, threadId);
    if (
      !name ||
      name === "New thread" ||
      name === `thread-${threadId}` ||
      name === `t3:thread-${threadId}`
    )
      return undefined;
    if (!row?.changedAt) return { displayName: name };
    const timestamp = Date.parse(row.changedAt);
    return Number.isFinite(timestamp)
      ? { displayName: name, displayNameAt: String(timestamp) }
      : undefined;
  });

  return Effect.fn("Kitshn.attestThread")(function* (threadId: string, ttlMs: number) {
    const labels = yield* readName(threadId).pipe(Effect.orElseSucceed(() => undefined));
    return yield* kitshn.request({
      type: "attest",
      subject: threadSubject(threadId),
      group: KitshnConnection.AGENTS_GROUP,
      ...(labels ? { labels } : {}),
      ttlMs,
    });
  });
});
