import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { OrchestrationV2TurnItemJson } from "@t3tools/contracts/orchestrationV2";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { commandIndicatesFailure, compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { projectTurnItemForWire } from "../orchestration-v2/WireProjection.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import {
  CLEARED_OUTPUT_NOTE,
  CLEARED_THROUGH,
  makeRetention,
  makeSweep,
  PREVIEW_HEAD_CHARS,
  PREVIEW_TAIL_CHARS,
  settledRunsPage,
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

const insertRun = (id: string, ordinal: number, status: string, completedAt: string | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
      ) VALUES (
        ${id}, 'thread-2', ${ordinal}, 'codex', ${status}, ${daysAgo(200)}, ${completedAt}, '{}'
      )
    `;
  });

let itemOrdinal = 0;
const insertItem = (
  id: string,
  runId: string,
  fields: Record<string, unknown>,
  status = "completed",
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    itemOrdinal += 1;
    const payload = {
      id,
      threadId: "thread-2",
      runId,
      nodeId: "node-1",
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: itemOrdinal,
      status,
      title: null,
      startedAt: daysAgo(200),
      completedAt: null,
      updatedAt: daysAgo(200),
      ...fields,
    };
    decodeItem(JSON.stringify(payload));
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
      ) VALUES (
        ${id}, 'thread-2', ${runId}, ${itemOrdinal}, ${fields.type as string}, ${status},
        ${daysAgo(200)}, ${JSON.stringify(payload)}
      )
    `;
  });

const commandItem = (output: string, extra: Record<string, unknown> = {}) => ({
  type: "command_execution",
  input: "ls",
  output,
  ...extra,
});
const isShortened = (output: unknown) =>
  typeof output === "string" && output.includes("characters removed by storage retention");

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "ForkToolOutputRetention stops",
  (it) => {
    it.effect("stops at once when the ages change and keeps the mark before unfinished work", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        yield* insertRun("run-a", 1, "completed", daysAgo(30));
        yield* insertItem("a-1", "run-a", commandItem(LONG_OUTPUT));
        yield* insertItem("a-2", "run-a", commandItem(LONG_OUTPUT));
        const sweep = yield* makeSweep;
        let current = settings(14, null);
        const result = yield* sweep(settings(14, null), NOW, {
          withSettings: <A, E, R>(use: (current: ServerSettings) => Effect.Effect<A, E, R>) =>
            Effect.suspend(() => use(current)),
          // The owner turns retention off right after the first write.
          betweenPages: Effect.sync(() => {
            current = settings(null, null);
          }),
        });
        assert.strictEqual(result?.truncated, 1);
        const items = yield* readItems;
        assert.isTrue(isShortened(outputOf(items, "a-1")));
        assert.strictEqual(outputOf(items, "a-2"), LONG_OUTPUT);
        const marks = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_metadata WHERE projection_name = ${TRUNCATED_THROUGH}
      `;
        assert.lengthOf(marks, 0);
        // Turned on again, the next pass finishes the run that the stop left.
        assert.strictEqual((yield* sweep(settings(14, null), NOW))?.truncated, 1);
        assert.isTrue(isShortened(outputOf(yield* readItems, "a-2")));
      }),
    );
  },
);

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "ForkToolOutputRetention guard",
  (it) => {
    it.effect("writes nothing to a run that starts again between its read and the write", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        yield* insertRun("run-b", 1, "completed", daysAgo(120));
        yield* insertItem("b-1", "run-b", commandItem(LONG_OUTPUT));
        yield* insertItem("b-2", "run-b", commandItem(LONG_OUTPUT));
        const sweep = yield* makeSweep;
        const result = yield* sweep(settings(null, 90), NOW, {
          // The run resumes after the first write; its second item was already selected.
          betweenPages: sql`
          UPDATE orchestration_v2_projection_runs
          SET status = 'starting', completed_at = NULL
          WHERE run_id = 'run-b'
        `.pipe(Effect.orDie, Effect.asVoid),
        });
        assert.strictEqual(result?.cleared, 1);
        const items = yield* readItems;
        assert.strictEqual(outputOf(items, "b-1"), CLEARED_OUTPUT_NOTE);
        assert.strictEqual(outputOf(items, "b-2"), LONG_OUTPUT);
      }),
    );

    it.effect("pages settled runs through the completion index without sorting", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        // The first pass creates the index.
        yield* (yield* makeSweep)(settings(14, null), NOW);
        const plan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN ${settledRunsPage(sql, { at: daysAgo(50), row: 3 }, daysAgo(14))}
      `;
        const details = plan.map((row) => row.detail).join("\n");
        assert.include(details, "fork_projection_runs_completed_idx");
        assert.notInclude(details, "TEMP B-TREE");
      }),
    );
  },
);

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("ForkToolOutputRetention late", (it) => {
  it.effect("reaches items that settle late and runs that arrive behind the mark", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* insertRun("run-c", 1, "completed", daysAgo(40));
      yield* insertItem("c-monitor", "run-c", commandItem(LONG_OUTPUT), "running");
      yield* insertRun("run-d", 2, "completed", daysAgo(20));
      yield* insertItem("d-1", "run-d", commandItem(LONG_OUTPUT));
      const sweep = yield* makeSweep;
      assert.strictEqual((yield* sweep(settings(14, null), NOW))?.truncated, 1);
      assert.strictEqual(outputOf(yield* readItems, "c-monitor"), LONG_OUTPUT);

      // The monitor finishes, and an imported run lands with an end time behind the mark.
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items
        SET status = 'completed', updated_at = ${daysAgo(0)}
        WHERE turn_item_id = 'c-monitor'
      `;
      yield* insertRun("run-e", 3, "completed", daysAgo(60));
      yield* insertItem("e-1", "run-e", commandItem(LONG_OUTPUT));
      assert.strictEqual((yield* sweep(settings(14, null), NOW + DAY_MS))?.truncated, 0);

      // Delete now reads every settled run again.
      assert.strictEqual(
        (yield* sweep(settings(14, null), NOW + DAY_MS, { rescan: true }))?.truncated,
        2,
      );
      const items = yield* readItems;
      assert.isTrue(isShortened(outputOf(items, "c-monitor")));
      assert.isTrue(isShortened(outputOf(items, "e-1")));

      // Without Delete now, the automatic pass rescans once a week.
      yield* insertRun("run-f", 4, "completed", daysAgo(60));
      yield* insertItem("f-1", "run-f", commandItem(LONG_OUTPUT));
      assert.strictEqual((yield* sweep(settings(14, null), NOW + 2 * DAY_MS))?.truncated, 0);
      assert.strictEqual((yield* sweep(settings(14, null), NOW + 9 * DAY_MS))?.truncated, 1);
    }),
  );
});

const EMOJI = "\u{1F600}";
const ANSI_LINE = "\u001b[31mred\u001b[0m";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("ForkToolOutputRetention text", (it) => {
  it.effect("counts code points, keeps pairs and escapes whole, and keeps failures", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      yield* insertRun("run-g", 1, "completed", daysAgo(120));
      yield* insertRun("run-h", 2, "completed", daysAgo(30));
      yield* insertItem("g-emoji", "run-g", commandItem(EMOJI.repeat(101)));
      yield* insertItem("g-missing", "run-g", commandItem(`ls: ENOENT ${"x".repeat(400)}`));
      yield* insertItem("g-tool-error", "run-g", {
        type: "dynamic_tool",
        toolName: "fetch",
        input: {},
        output: { isError: true, content: [{ type: "text", text: "y".repeat(400) }] },
      });
      // No newline near either cut, so the cuts land inside pairs and escape sequences.
      yield* insertItem("h-emoji", "run-h", commandItem(`a${EMOJI.repeat(5_000)}b`));
      yield* insertItem("h-ansi", "run-h", commandItem(ANSI_LINE.repeat(800)));
      const sweep = yield* makeSweep;
      yield* sweep(settings(14, 90), NOW);
      const items = yield* readItems;

      assert.strictEqual(outputOf(items, "g-emoji"), EMOJI.repeat(101));
      const missing = decodeItem(items.get("g-missing"));
      assert.isTrue(missing.type === "command_execution" && missing.outputIndicatesFailure);
      assert.isTrue(
        missing.type === "command_execution" &&
          commandIndicatesFailure({
            ...(missing.output === undefined ? {} : { output: missing.output }),
            ...(missing.outputIndicatesFailure === undefined
              ? {}
              : { outputIndicatesFailure: missing.outputIndicatesFailure }),
          }),
      );
      const toolError = outputOf(items, "g-tool-error");
      assert.isTrue(compactDynamicToolOutput(toolError, "fetch")?.isError);
      assert.include(JSON.stringify(toolError), CLEARED_OUTPUT_NOTE);

      for (const id of ["h-emoji", "h-ansi"]) {
        const preview = outputOf(items, id);
        assert.isTrue(isShortened(preview), id);
        if (typeof preview === "string") {
          assert.isTrue(preview.isWellFormed(), id);
          const [head = "", tail = ""] = preview.split(
            /\n\n… .* removed by storage retention …\n\n/,
          );
          if (id === "h-ansi") {
            // Only whole sequences: what remains around them is the plain "red" text.
            const sequences = new RegExp(String.raw`\u001b\[[0-9;]*m`, "g");
            assert.match(head.replace(sequences, ""), /^[red]*$/);
            assert.match(tail.replace(sequences, ""), /^[red]*$/);
          }
        }
      }
    }),
  );
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("ForkToolOutputRetention lock", (it) => {
  it.effect(
    "checks the ages and writes under one settings lock, so a save waits for the write",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        yield* insertRun("run-i", 1, "completed", daysAgo(30));
        yield* insertItem("i-1", "run-i", commandItem(LONG_OUTPUT));
        yield* insertItem("i-2", "run-i", commandItem(LONG_OUTPUT));
        yield* sql`CREATE TABLE write_log (id INTEGER PRIMARY KEY)`;
        yield* sql`
        CREATE TRIGGER write_logged AFTER UPDATE OF payload_json
        ON orchestration_v2_projection_turn_items
        BEGIN INSERT INTO write_log (id) VALUES (NULL); END
      `;
        const writes = sql<{
          readonly count: number;
        }>`SELECT COUNT(*) AS count FROM write_log`.pipe(
          Effect.map((rows) => rows[0]?.count ?? 0),
          Effect.orDie,
        );
        // Stands in for ServerSettingsService: a save takes the same lock as a snapshot.
        const lock = yield* Semaphore.make(1);
        let current = settings(14, null);
        let calls = 0;
        let writesInsideLock = 0;
        let writesSeenBySave: number | undefined;
        const saves: Array<Fiber.Fiber<void>> = [];
        const sweep = yield* makeSweep;
        yield* sweep(settings(14, null), NOW, {
          // The real pass rests between items, which lets a waiting save take the lock.
          betweenPages: Effect.yieldNow,
          withSettings: <A, E, R>(use: (settings: ServerSettings) => Effect.Effect<A, E, R>) =>
            lock.withPermits(1)(
              Effect.gen(function* () {
                calls += 1;
                // The owner saves retention off while the first item's write is pending.
                if (calls === 2) {
                  saves.push(
                    yield* lock
                      .withPermits(1)(
                        Effect.gen(function* () {
                          writesSeenBySave = yield* writes;
                          current = settings(null, null);
                        }),
                      )
                      .pipe(Effect.forkChild),
                  );
                }
                const before = yield* writes;
                const result = yield* use(current);
                writesInsideLock += (yield* writes) - before;
                return result;
              }),
            ),
        });
        yield* Fiber.join(saves[0]!);
        assert.strictEqual(writesSeenBySave, 1);
        assert.strictEqual(yield* writes, 1);
        assert.strictEqual(writesInsideLock, 1);
        const items = yield* readItems;
        assert.isTrue(isShortened(outputOf(items, "i-1")));
        assert.strictEqual(outputOf(items, "i-2"), LONG_OUTPUT);
      }),
  );
});

const MEDIUM_OUTPUT = "z".repeat(800);
const LINK = (n: number) =>
  `\u001b]8;;https://example.com/${"p".repeat(40)}/${n}\u001b\\link\u001b]8;;\u001b\\`;
const LONG_CSI = `\u001b[${Array.from({ length: 30 }, (_, n) => `${n}`).join(";")}m`;

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "ForkToolOutputRetention round 2",
  (it) => {
    it.effect("clears medium output that settles late or arrives behind the mark", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        yield* insertRun("run-j", 1, "completed", daysAgo(120));
        yield* insertItem("j-monitor", "run-j", commandItem(MEDIUM_OUTPUT), "running");
        const sweep = yield* makeSweep;
        yield* sweep(settings(null, 90), NOW);
        yield* sql`
        UPDATE orchestration_v2_projection_turn_items
        SET status = 'completed', updated_at = ${daysAgo(0)}
        WHERE turn_item_id = 'j-monitor'
      `;
        yield* insertRun("run-k", 2, "completed", daysAgo(150));
        yield* insertItem("k-1", "run-k", commandItem(MEDIUM_OUTPUT));
        assert.strictEqual((yield* sweep(settings(null, 90), NOW + DAY_MS))?.cleared, 0);
        assert.strictEqual(
          (yield* sweep(settings(null, 90), NOW + DAY_MS, { rescan: true }))?.cleared,
          2,
        );
        const items = yield* readItems;
        assert.strictEqual(outputOf(items, "j-monitor"), CLEARED_OUTPUT_NOTE);
        assert.strictEqual(outputOf(items, "k-1"), CLEARED_OUTPUT_NOTE);
        // Settled items nobody changed since are not read again.
        assert.strictEqual(
          (yield* sweep(settings(null, 90), NOW + 2 * DAY_MS, { rescan: true }))?.cleared,
          0,
        );
      }),
    );

    it.effect("keeps the outcome fields that tool summaries read", () =>
      Effect.gen(function* () {
        yield* insertRun("run-l", 3, "completed", daysAgo(120));
        const before = {
          structuredContent: {
            checks: [{ name: "build", rerun: false, reason: "r".repeat(400) }],
          },
        };
        yield* insertItem("l-rerun", "run-l", {
          type: "dynamic_tool",
          toolName: "mcp__t3-code__ci_rerun",
          input: {},
          output: before,
        });
        yield* (yield* makeSweep)(settings(null, 90), NOW, { rescan: true });
        const after = outputOf(yield* readItems, "l-rerun");
        assert.include(JSON.stringify(after), CLEARED_OUTPUT_NOTE);
        assert.deepStrictEqual(
          compactDynamicToolOutput(after, "mcp__t3-code__ci_rerun"),
          compactDynamicToolOutput(before, "mcp__t3-code__ci_rerun"),
        );
        assert.deepStrictEqual(compactDynamicToolOutput(after, "mcp__t3-code__ci_rerun"), {
          checks: [{ rerun: false }],
        });
      }),
    );

    it.effect("removes inline data URL images too", () =>
      Effect.gen(function* () {
        yield* insertRun("run-n", 5, "completed", daysAgo(30));
        yield* insertItem("n-data-url", "run-n", {
          type: "dynamic_tool",
          toolName: "screenshot",
          input: {},
          output: { image: `data:image/png;base64,${PNG_BASE64}`, caption: "captured" },
        });
        yield* (yield* makeSweep)(settings(14, null), NOW, { rescan: true });
        const after = (yield* readItems).get("n-data-url");
        assert.notInclude(after, PNG_BASE64);
        assert.include(after, '"caption":"captured"');
        assert.include(after, '"sizeBytes":3000');
      }),
    );

    it.effect("keeps OSC hyperlinks and long CSI sequences whole at both cuts", () =>
      Effect.gen(function* () {
        yield* insertRun("run-m", 4, "completed", daysAgo(30));
        yield* insertItem(
          "m-links",
          "run-m",
          commandItem(Array.from({ length: 80 }, (_, n) => LINK(n)).join("")),
        );
        yield* insertItem("m-csi", "run-m", commandItem(`${LONG_CSI}text`.repeat(150)));
        yield* (yield* makeSweep)(settings(14, null), NOW, { rescan: true });
        const items = yield* readItems;
        const sequences = new RegExp(
          String.raw`\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)`,
          "g",
        );
        for (const [id, plain] of [
          ["m-links", /^(?:link)*$/],
          ["m-csi", /^(?:text)*$/],
        ] as const) {
          const preview = outputOf(items, id);
          assert.isTrue(isShortened(preview), id);
          if (typeof preview !== "string") continue;
          const [head = "", tail = ""] = preview.split(
            /\n\n… .* removed by storage retention …\n\n/,
          );
          assert.match(head.replace(sequences, ""), plain, `${id} head`);
          assert.match(tail.replace(sequences, ""), plain, `${id} tail`);
        }
      }),
    );
  },
);

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "ForkToolOutputRetention clear all",
  (it) => {
    it.effect(
      "clears every finished output whatever the ages, previews it, and keeps the marks",
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations();
          // A turn that finished an hour ago, far inside both ages, and one still running.
          yield* insertRun("run-o", 1, "completed", daysAgo(1 / 24));
          yield* insertItem("o-command", "run-o", commandItem(LONG_OUTPUT));
          yield* insertItem("o-short", "run-o", commandItem("ok"));
          yield* insertItem("o-monitor", "run-o", commandItem(LONG_OUTPUT), "running");
          yield* insertItem("o-answer", "run-o", {
            type: "assistant_message",
            messageId: "message-o",
            text: LONG_OUTPUT,
            streaming: false,
          });
          yield* insertItem("o-rerun", "run-o", {
            type: "dynamic_tool",
            toolName: "mcp__t3-code__ci_rerun",
            input: {},
            output: { structuredContent: { checks: [{ rerun: false, reason: "r".repeat(400) }] } },
          });
          yield* insertRun("run-p", 2, "running", null);
          yield* insertItem("p-command", "run-p", commandItem(LONG_OUTPUT));
          const retention = yield* makeRetention;
          const off = settings(null, null);

          const preview = yield* retention.preview("clear-all", off, NOW);
          assert.deepStrictEqual(
            { ...preview, estimatedBytes: undefined },
            {
              mode: "clear-all",
              // Exactly what the run clears: the long command and the long ci_rerun result.
              outputs: 2,
              estimatedBytes: undefined,
              finishedRuns: 1,
              activeRuns: 1,
              alsoRuns: [],
            },
          );
          assert.isAbove(preview.estimatedBytes, LONG_OUTPUT.length);
          // The configured ages reach nothing this young.
          assert.strictEqual(
            (yield* retention.preview("configured", settings(14, 90), NOW)).outputs,
            0,
          );

          const before = yield* readItems;
          const result = yield* retention.clearAll(NOW);
          assert.deepStrictEqual(
            { ...result, bytesRemoved: undefined },
            { mode: "clear-all", truncated: 0, cleared: 2, bytesRemoved: undefined },
          );
          const after = yield* readItems;
          assert.strictEqual(outputOf(after, "o-command"), CLEARED_OUTPUT_NOTE);
          assert.deepStrictEqual(compactDynamicToolOutput(outputOf(after, "o-rerun"), "x"), {
            checks: [{ rerun: false }],
          });
          for (const id of ["o-short", "o-monitor", "o-answer", "p-command"]) {
            assert.strictEqual(after.get(id), before.get(id), id);
          }
          const marks = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_metadata
        WHERE projection_name IN (${TRUNCATED_THROUGH}, ${CLEARED_THROUGH})
      `;
          assert.lengthOf(marks, 0);
          assert.strictEqual((yield* retention.clearAll(NOW)).cleared, 0);
        }),
    );
  },
);

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "ForkToolOutputRetention round 3",
  (it) => {
    it.effect("previews exactly what clear all clears, and nothing once it is cleared", () =>
      Effect.gen(function* () {
        yield* runMigrations();
        yield* insertRun("run-q", 1, "completed", daysAgo(1));
        // 800 characters of output under a 5 KB input: its row is large either way.
        yield* insertItem("q-medium", "run-q", {
          type: "command_execution",
          input: "i".repeat(5_000),
          output: MEDIUM_OUTPUT,
        });
        yield* insertItem("q-short", "run-q", commandItem("s".repeat(200)));
        const retention = yield* makeRetention;
        const before = yield* retention.preview("clear-all", settings(null, null), NOW);
        assert.strictEqual(before.outputs, 1);
        assert.isAtLeast(before.estimatedBytes, MEDIUM_OUTPUT.length - 100);
        assert.strictEqual((yield* retention.clearAll(NOW)).cleared, 1);
        assert.strictEqual(
          (yield* retention.preview("clear-all", settings(null, null), NOW)).outputs,
          0,
        );
      }),
    );

    it.effect("previews Delete now with its rescan and the other cleanup it runs", () =>
      Effect.gen(function* () {
        yield* insertRun("run-r", 2, "completed", daysAgo(30));
        yield* insertItem("r-command", "run-r", commandItem(LONG_OUTPUT));
        const retention = yield* makeRetention;
        const configured = {
          ...settings(14, 90),
          storageCleanup: { ...DEFAULT_SERVER_SETTINGS.storageCleanup, logsAfterDays: 30 },
          worktreeArtifactsAfterDays: 14,
        };
        yield* retention.sweep(configured, NOW);
        // An imported run behind the mark: a configured run (Delete now) rescans and reaches it.
        yield* insertRun("run-s", 3, "completed", daysAgo(60));
        yield* insertItem("s-command", "run-s", commandItem(LONG_OUTPUT));
        const preview = yield* retention.preview("configured", configured, NOW + DAY_MS);
        assert.strictEqual(preview.outputs, 1);
        assert.deepStrictEqual(preview.alsoRuns, ["worktree-artifacts", "rotated-logs"]);
        assert.strictEqual(
          (yield* retention.sweep(configured, NOW + DAY_MS, { rescan: true }))?.truncated,
          1,
        );
        assert.strictEqual(
          (yield* retention.preview("configured", configured, NOW + DAY_MS)).outputs,
          0,
        );
      }),
    );

    it.effect("a stage that was off rescans what arrived while it was off", () =>
      Effect.gen(function* () {
        const sweep = yield* makeSweep;
        yield* insertRun("run-t", 4, "completed", daysAgo(120));
        yield* insertItem("t-command", "run-t", commandItem(MEDIUM_OUTPUT));
        yield* sweep(settings(14, 90), NOW);
        // A run arrives behind both marks; then only shortening runs, with a rescan.
        yield* insertRun("run-u", 5, "completed", daysAgo(150));
        yield* insertItem("u-command", "run-u", commandItem(MEDIUM_OUTPUT));
        yield* sweep(settings(14, null), NOW + DAY_MS, { rescan: true });
        assert.strictEqual(outputOf(yield* readItems, "u-command"), MEDIUM_OUTPUT);
        // Clearing turns on again; its own rescan still reaches the import.
        assert.strictEqual(
          (yield* sweep(settings(14, 90), NOW + 2 * DAY_MS, { rescan: true }))?.cleared,
          1,
        );
        assert.strictEqual(outputOf(yield* readItems, "u-command"), CLEARED_OUTPUT_NOTE);
      }),
    );

    it.effect("keeps a failure that compaction cannot read", () =>
      Effect.gen(function* () {
        yield* insertRun("run-v", 6, "completed", daysAgo(120));
        const checks = Array.from({ length: 101 }, (_, n) => ({
          name: `check-${n}`,
          rerun: false,
          reason: "not rerunnable",
        }));
        const before = { structuredContent: { checks } };
        yield* insertItem("v-rerun", "run-v", {
          type: "dynamic_tool",
          toolName: "mcp__t3-code__ci_rerun",
          input: {},
          output: before,
        });
        yield* (yield* makeSweep)(settings(null, 90), NOW, { rescan: true });
        const after = outputOf(yield* readItems, "v-rerun");
        assert.include(JSON.stringify(after), CLEARED_OUTPUT_NOTE);
        assert.isTrue(compactDynamicToolOutput(after, "mcp__t3-code__ci_rerun")?.isError);
      }),
    );

    it.effect("keeps a long OSC string whole", () =>
      Effect.gen(function* () {
        yield* insertRun("run-w", 7, "completed", daysAgo(30));
        const osc = `\u001b]8;;https://example.com/${"p".repeat(70_000)}\u0007`;
        yield* insertItem(
          "w-osc",
          "run-w",
          commandItem(`start ${osc}visible tail ${"t".repeat(900)}`),
        );
        yield* (yield* makeSweep)(settings(14, null), NOW, { rescan: true });
        const preview = outputOf(yield* readItems, "w-osc");
        assert.isTrue(isShortened(preview));
        if (typeof preview === "string") {
          assert.notInclude(preview, "\u001b]8;;");
          assert.include(preview, "visible tail");
        }
      }),
    );
  },
);

const CI_RERUN = "mcp__t3-code__ci_rerun";
const wireOutput = (payloads: ReadonlyMap<string, string>, id: string) => {
  const item = projectTurnItemForWire(decodeItem(payloads.get(id)));
  return item.type === "dynamic_tool" ? item.output : undefined;
};

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "ForkToolOutputRetention round 4",
  (it) => {
    it.effect("previews output with a NUL exactly as clear all counts it", () =>
      Effect.gen(function* () {
        yield* runMigrations();
        yield* insertRun("run-x", 1, "completed", daysAgo(1));
        // SQLite length() stops at the NUL, three characters in.
        yield* insertItem("x-nul", "run-x", commandItem(`abc\u0000${"x".repeat(800)}`));
        const retention = yield* makeRetention;
        const preview = () => retention.preview("clear-all", settings(null, null), NOW);
        assert.strictEqual((yield* preview()).outputs, 1);
        assert.strictEqual((yield* retention.clearAll(NOW)).cleared, 1);
        assert.strictEqual((yield* preview()).outputs, 0);
      }),
    );

    it.effect("previews a small image that shortening strips", () =>
      Effect.gen(function* () {
        yield* insertRun("run-y", 2, "completed", daysAgo(30));
        const data = Buffer.alloc(1_536, 7).toString("base64");
        assert.strictEqual(data.length, 2_048);
        yield* insertItem("y-image", "run-y", {
          type: "dynamic_tool",
          toolName: "screenshot",
          input: {},
          output: { content: [{ type: "image", mimeType: "image/png", data }] },
        });
        const retention = yield* makeRetention;
        const preview = () => retention.preview("configured", settings(14, 90), NOW);
        assert.strictEqual((yield* preview()).outputs, 1);
        assert.strictEqual(
          (yield* retention.sweep(settings(14, 90), NOW, { rescan: true }))?.truncated,
          1,
        );
        assert.notInclude(JSON.stringify(outputOf(yield* readItems, "y-image")), data);
        assert.strictEqual((yield* preview()).outputs, 0);
      }),
    );

    it.effect("keeps a refused re-run from an oversized text block, and nothing else", () =>
      Effect.gen(function* () {
        yield* insertRun("run-z", 3, "completed", daysAgo(120));
        const refused = {
          content: [
            {
              type: "text",
              text: JSON.stringify({ checks: [{ rerun: false, reason: "x".repeat(17_000) }] }),
            },
          ],
        };
        // Past the compaction budget, so the stored compact form has no checks to keep.
        assert.isUndefined(compactDynamicToolOutput(refused, CI_RERUN));
        yield* insertItem("z-refused", "run-z", {
          type: "dynamic_tool",
          toolName: CI_RERUN,
          input: {},
          output: refused,
        });
        // A nested field of the same name is not an outcome.
        const unrelated = [
          { structuredContent: { payload: { rerun: false }, log: "y".repeat(17_000) } },
          {
            content: [
              {
                type: "text",
                text: JSON.stringify({ payload: { rerun: false }, log: "y".repeat(17_000) }),
              },
            ],
          },
        ];
        for (const [index, output] of unrelated.entries()) {
          yield* insertItem(`z-unrelated-${index}`, "run-z", {
            type: "dynamic_tool",
            toolName: CI_RERUN,
            input: {},
            output,
          });
        }
        assert.strictEqual(
          (yield* (yield* makeSweep)(settings(null, 90), NOW, { rescan: true }))?.cleared,
          3,
        );
        const after = yield* readItems;
        assert.include(JSON.stringify(outputOf(after, "z-refused")), CLEARED_OUTPUT_NOTE);
        assert.deepStrictEqual(compactDynamicToolOutput(outputOf(after, "z-refused"), CI_RERUN), {
          checks: [{ rerun: false }],
        });
        assert.deepStrictEqual(wireOutput(after, "z-refused"), { checks: [{ rerun: false }] });
        for (const index of unrelated.keys()) {
          assert.strictEqual(outputOf(after, `z-unrelated-${index}`), CLEARED_OUTPUT_NOTE);
          assert.isUndefined(wireOutput(after, `z-unrelated-${index}`));
        }
      }),
    );
  },
);
