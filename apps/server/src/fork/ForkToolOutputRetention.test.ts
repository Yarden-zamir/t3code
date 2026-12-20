import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, OrchestrationV2TurnItemJson } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import {
  CLEARED_OUTPUT_NOTE,
  CLEARED_THROUGH,
  makeSweep,
  PREVIEW_HEAD_CHARS,
  PREVIEW_TAIL_CHARS,
  TRUNCATED_THROUGH,
} from "./ForkToolOutputRetention.ts";

const DAY_MS = 86_400_000;
const NOW = Date.parse("2026-12-20T00:00:00.000Z");
const daysAgo = (days: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW - days * DAY_MS));
const PNG_BASE64 = Buffer.alloc(3_000, 7).toString("base64");
const LONG_OUTPUT = Array.from({ length: 400 }, (_, line) => `line ${line} ${"x".repeat(40)}`).join(
  "\n",
);
const decodeItem = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const settings = (truncate: number | null, clear: number | null) => ({
  ...DEFAULT_SERVER_SETTINGS,
  toolOutputTruncateAfterDays: truncate,
  toolOutputClearAfterDays: clear,
});

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  let runOrdinal = 0;
  const run = (id: string, status: string, completedAt: string | null) => sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
    ) VALUES (
      ${id}, 'thread-1', ${(runOrdinal += 1)}, 'codex', ${status}, ${daysAgo(200)},
      ${completedAt}, '{}'
    )
  `;
  yield* run("run-old", "completed", daysAgo(100));
  yield* run("run-mid", "interrupted", daysAgo(30));
  yield* run("run-new", "completed", daysAgo(2));
  yield* run("run-active", "running", null);
  let ordinal = 0;
  const item = (
    id: string,
    runId: string,
    fields: Record<string, unknown>,
    options: { readonly status?: string; readonly inline?: boolean } = {},
  ) => {
    ordinal += 1;
    const status = options.status ?? "completed";
    const payload = {
      id,
      threadId: "thread-1",
      runId,
      nodeId: "node-1",
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status,
      title: null,
      startedAt: daysAgo(200),
      completedAt: status === "completed" ? daysAgo(200) : null,
      updatedAt: daysAgo(200),
      ...fields,
    };
    decodeItem(JSON.stringify(payload));
    return sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json,
        inline_work_output
      ) VALUES (
        ${id}, 'thread-1', ${runId}, ${ordinal}, ${fields.type as string}, ${status},
        ${daysAgo(200)}, ${JSON.stringify(payload)}, ${options.inline === true ? 1 : 0}
      )
    `;
  };
  const command = (output: string) => ({ type: "command_execution", input: "ls", output });
  const imageTool = (text: string) => ({
    type: "dynamic_tool",
    toolName: "screenshot",
    input: {},
    output: {
      content: [
        { type: "text", text },
        { type: "image", data: PNG_BASE64, mimeType: "image/png" },
      ],
    },
  });
  yield* item("old-command", "run-old", command(LONG_OUTPUT));
  yield* item("old-tool", "run-old", imageTool("captured"));
  yield* item("old-short-command", "run-old", command("ok"));
  yield* item("old-answer", "run-old", {
    type: "assistant_message",
    messageId: "message-1",
    text: LONG_OUTPUT,
    streaming: false,
  });
  yield* item("mid-command", "run-mid", command(LONG_OUTPUT));
  yield* item("mid-tool", "run-mid", imageTool("captured"));
  yield* item("mid-render", "run-mid", imageTool(LONG_OUTPUT), { inline: true });
  yield* item("mid-monitor", "run-mid", command(LONG_OUTPUT), { status: "running" });
  yield* item("new-command", "run-new", command(LONG_OUTPUT));
  yield* item("active-command", "run-active", command(LONG_OUTPUT));
});

const readItems = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly turn_item_id: string; readonly payload_json: string }>`
    SELECT turn_item_id, payload_json FROM orchestration_v2_projection_turn_items
  `;
  return new Map(rows.map((row) => [row.turn_item_id, row.payload_json]));
});

const outputOf = (payloads: ReadonlyMap<string, string>, id: string) => {
  const item = decodeItem(payloads.get(id));
  assert.isTrue(item.type === "command_execution" || item.type === "dynamic_tool");
  return item.type === "command_execution" || item.type === "dynamic_tool"
    ? item.output
    : undefined;
};

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("ForkToolOutputRetention", (it) => {
  it.effect("shortens and clears only settled tool output past each age, once", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seed;
      const before = yield* readItems;
      const sweep = yield* makeSweep;

      const first = yield* sweep(settings(14, 90), NOW);
      assert.deepStrictEqual(
        { ...first, bytesRemoved: undefined },
        {
          truncated: 2,
          cleared: 2,
          bytesRemoved: undefined,
        },
      );
      assert.isAbove(first?.bytesRemoved ?? 0, LONG_OUTPUT.length);

      const after = yield* readItems;
      assert.strictEqual(outputOf(after, "old-command"), CLEARED_OUTPUT_NOTE);
      assert.strictEqual(outputOf(after, "old-tool"), CLEARED_OUTPUT_NOTE);
      const preview = outputOf(after, "mid-command");
      assert.isString(preview);
      if (typeof preview === "string") {
        const [head = "", tail = ""] = preview.split(
          /\n\n… .* characters removed by storage retention …\n\n/,
        );
        // Whole lines from each end, within the preview budget.
        assert.isTrue(LONG_OUTPUT.startsWith(`${head}\n`));
        assert.isTrue(LONG_OUTPUT.endsWith(`\n${tail}`));
        assert.isAtMost(head.length, PREVIEW_HEAD_CHARS);
        assert.isAtMost(tail.length, PREVIEW_TAIL_CHARS);
        assert.isAbove(head.length + tail.length, (PREVIEW_HEAD_CHARS + PREVIEW_TAIL_CHARS) / 2);
      }
      // A small structured output keeps its shape and loses only the image bytes.
      assert.notInclude(after.get("mid-tool"), PNG_BASE64);
      assert.include(after.get("mid-tool"), '"captured"');
      assert.include(after.get("mid-tool"), '"sizeBytes":3000');
      for (const id of [
        "old-short-command",
        "old-answer",
        "mid-render",
        "mid-monitor",
        "new-command",
        "active-command",
      ]) {
        assert.strictEqual(after.get(id), before.get(id), id);
      }

      // The marks skip settled runs; with them gone the content alone keeps the pass a no-op.
      assert.deepStrictEqual(yield* sweep(settings(14, 90), NOW), {
        truncated: 0,
        cleared: 0,
        bytesRemoved: 0,
      });
      yield* sql`
        DELETE FROM orchestration_v2_projection_metadata
        WHERE projection_name IN (${TRUNCATED_THROUGH}, ${CLEARED_THROUGH})
      `;
      assert.deepStrictEqual(yield* sweep(settings(14, 90), NOW), {
        truncated: 0,
        cleared: 0,
        bytesRemoved: 0,
      });
      assert.deepStrictEqual(yield* readItems, after);

      // Later, the newer run crosses the age, and a lower clear age reaches the shortened run.
      const later = yield* sweep(settings(14, 25), NOW + 20 * DAY_MS);
      assert.deepStrictEqual(
        { ...later, bytesRemoved: undefined },
        {
          truncated: 1,
          cleared: 1,
          bytesRemoved: undefined,
        },
      );
      const last = yield* readItems;
      assert.strictEqual(outputOf(last, "mid-command"), CLEARED_OUTPUT_NOTE);
      assert.include(outputOf(last, "new-command"), "characters removed by storage retention");
      assert.strictEqual(last.get("active-command"), before.get("active-command"));
      assert.strictEqual(last.get("mid-monitor"), before.get("mid-monitor"));
    }),
  );
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("ForkToolOutputRetention off", (it) => {
  it.effect("changes nothing when both ages are off", () =>
    Effect.gen(function* () {
      yield* seed;
      const before = yield* readItems;
      const sweep = yield* makeSweep;
      assert.isUndefined(yield* sweep(settings(null, null), NOW));
      assert.deepStrictEqual(yield* readItems, before);
    }),
  );
});
