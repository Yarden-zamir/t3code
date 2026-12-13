import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { displayName } from "./displayName.ts";
import * as KitshnConnection from "./KitshnConnection.ts";

export const makeAttestThread = Effect.gen(function* () {
  const kitshn = yield* KitshnConnection.KitshnConnection;
  const sql = yield* SqlClient.SqlClient;

  // Only a chosen or generated title is public. A seed, inherited fork name or unnamed task can contain a prompt.
  const readName = Effect.fn("Kitshn.readThreadName")(function* (threadId: string) {
    const [row] = yield* sql<{ readonly title: string }>`
      SELECT t.title FROM orchestration_v2_projection_threads t
      WHERE t.thread_id = ${threadId} AND t.deleted_at IS NULL AND (
        json_type(t.payload_json, '$.titleRenamed') = 'true'
        OR (
          json_type(t.payload_json, '$.titleRenamed') = 'false'
          AND json_type(t.payload_json, '$.lineage.parentThreadId') = 'null'
          AND json_extract(t.payload_json, '$.titleRegeneration') IS NULL
        )
        OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_subagents s
          WHERE s.subagent_id = json_extract(t.payload_json, '$.forkedFrom.nodeId')
            AND s.child_thread_id = t.thread_id AND s.origin = 'app_owned'
            AND json_extract(s.payload_json, '$.title') = t.title
        )
      )
    `;
    const name = displayName(row?.title, threadId);
    return name === "New thread" ||
      name === `thread-${threadId}` ||
      name === `t3:thread-${threadId}`
      ? undefined
      : name;
  });

  return Effect.fn("Kitshn.attestThread")(function* (threadId: string, ttlMs: number) {
    const name = yield* readName(threadId).pipe(Effect.orElseSucceed(() => undefined));
    return yield* kitshn.request({
      type: "attest",
      subject: `thread-${threadId}`,
      group: KitshnConnection.AGENTS_GROUP,
      ...(name ? { labels: { displayName: name } } : {}),
      ttlMs,
    });
  });
});
