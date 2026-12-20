import type { ServerSettings, StorageCleanupReport } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from "../orchestration-v2/ProjectionStore.ts";
import { stripAllToolOutputImageBytes } from "../orchestration-v2/toolOutputImageBytes.ts";

/**
 * Fork history retention: rewrites command and tool output of settled runs, never active work.
 * Each stage marks the last run it finished, so a pass reads only newly aged runs. The new output
 * is a short plain string that every client shows as is and a repeat pass leaves unchanged.
 */

const DAY_MS = 86_400_000;
const encodePayloadJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
export const PREVIEW_HEAD_CHARS = 2_000;
export const PREVIEW_TAIL_CHARS = 1_000;
// A preview stays under this length, so a later pass leaves it alone.
const PREVIEW_LIMIT_CHARS = 4_000;
// Clearing output this short would save nothing.
const CLEAR_KEEP_CHARS = 200;
export const CLEARED_OUTPUT_NOTE = "Output cleared by storage retention.";
const RUN_PAGE_SIZE = 20;
export const TRUNCATED_THROUGH = "fork-tool-output-truncated-through";
export const CLEARED_THROUGH = "fork-tool-output-cleared-through";

type ToolOutputReport = NonNullable<StorageCleanupReport["toolOutputs"]>;

type ToolItem = {
  readonly type: "command_execution" | "dynamic_tool";
  readonly output?: unknown;
};

function outputText(output: unknown): string | undefined {
  if (output === undefined || output === null) return undefined;
  return typeof output === "string" ? output : JSON.stringify(output);
}

function previewText(text: string): string {
  // Cut at line ends when one is near, so the preview keeps whole lines.
  const headEnd = text.lastIndexOf("\n", PREVIEW_HEAD_CHARS);
  const head = text.slice(0, headEnd > PREVIEW_HEAD_CHARS / 2 ? headEnd : PREVIEW_HEAD_CHARS);
  const tailFrom = text.length - PREVIEW_TAIL_CHARS;
  const tailStart = text.indexOf("\n", tailFrom);
  const tail = text.slice(
    tailStart !== -1 && tailStart < tailFrom + PREVIEW_TAIL_CHARS / 2 ? tailStart + 1 : tailFrom,
  );
  const removed = text.length - head.length - tail.length;
  return `${head}\n\n… ${removed.toLocaleString("en-US")} characters removed by storage retention …\n\n${tail}`;
}

/** The item with a head and tail preview of its output and no inline image bytes, or undefined when nothing changes. */
function truncateToolOutput<Item extends ToolItem>(item: Item): Item | undefined {
  if (item.output === undefined) return undefined;
  const stripped =
    item.type === "dynamic_tool" ? stripAllToolOutputImageBytes(item.output) : item.output;
  const text = outputText(stripped);
  if (text !== undefined && text.length > PREVIEW_LIMIT_CHARS) {
    return { ...item, output: previewText(text) };
  }
  return stripped === item.output ? undefined : { ...item, output: stripped };
}

/** The item with its output replaced by a note, or undefined when nothing changes. */
function clearToolOutput<Item extends ToolItem>(item: Item): Item | undefined {
  const text = outputText(item.output);
  if (text === undefined || text.length <= CLEAR_KEEP_CHARS) return undefined;
  return { ...item, output: CLEARED_OUTPUT_NOTE };
}

function parseToolItem(payloadJson: string): ToolItem | undefined {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    return typeof parsed === "object" &&
      parsed !== null &&
      "type" in parsed &&
      (parsed.type === "command_execution" || parsed.type === "dynamic_tool")
      ? (parsed as ToolItem)
      : undefined;
  } catch {
    return undefined;
  }
}

export const sameSettings = (left: ServerSettings, right: ServerSettings) =>
  left.toolOutputTruncateAfterDays === right.toolOutputTruncateAfterDays &&
  left.toolOutputClearAfterDays === right.toolOutputClearAfterDays;

/** Rests between pages so that the pass uses at most 1 / (1 + restFactor) of the writer. */
export const dutyCycle = Effect.fn("ForkToolOutputRetention.dutyCycle")(function* (
  restFactor: number,
) {
  let sliceStarted = yield* Clock.monotonicTimeNanos;
  return Effect.gen(function* () {
    const elapsed = (yield* Clock.monotonicTimeNanos) - sliceStarted;
    if (elapsed < 25_000_000n) return;
    yield* Effect.sleep((Number(elapsed) / 1_000_000) * restFactor);
    sliceStarted = yield* Clock.monotonicTimeNanos;
  });
});

export const makeSweep = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const stage = Effect.fnUntraced(function* (
    markName: string,
    cutoff: string,
    transform: (item: ToolItem) => ToolItem | undefined,
    onChanged: (bytesRemoved: number) => void,
    betweenPages: Effect.Effect<void>,
  ) {
    const [mark] = yield* sql<{ readonly updated_at: string; readonly last_sequence: number }>`
      SELECT updated_at, last_sequence FROM orchestration_v2_projection_metadata
      WHERE projection_name = ${markName}
    `;
    let afterAt = mark?.updated_at ?? "";
    let afterRow = mark?.last_sequence ?? 0;
    for (;;) {
      // Runs in settle order; the mark is the last one finished, by time then rowid.
      const runs = yield* sql<{
        readonly row_id: number;
        readonly run_id: string;
        readonly completed_at: string;
      }>`
        SELECT rowid AS row_id, run_id, completed_at
        FROM orchestration_v2_projection_runs
        WHERE status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
          AND completed_at IS NOT NULL
          AND completed_at <= ${cutoff}
          AND (completed_at > ${afterAt} OR (completed_at = ${afterAt} AND rowid > ${afterRow}))
        ORDER BY completed_at, rowid
        LIMIT ${RUN_PAGE_SIZE}
      `.pipe(NodeSqliteClient.readOnly);
      for (const run of runs) {
        // Keys first: one old output can be many megabytes, so payloads load one at a time.
        const items = yield* sql<{ readonly row_id: number; readonly updated_at: string }>`
          SELECT rowid AS row_id, updated_at
          FROM orchestration_v2_projection_turn_items
          WHERE run_id = ${run.run_id}
            AND type IN ('command_execution', 'dynamic_tool')
            AND inline_work_output = 0
            AND status NOT IN ('pending', 'running', 'waiting')
        `.pipe(NodeSqliteClient.readOnly);
        for (const key of items) {
          const [row] = yield* sql<{ readonly payload_json: string; readonly bytes: number }>`
            SELECT payload_json, length(CAST(payload_json AS BLOB)) AS bytes
            FROM orchestration_v2_projection_turn_items
            WHERE rowid = ${key.row_id}
          `.pipe(NodeSqliteClient.readOnly);
          const item = row === undefined ? undefined : parseToolItem(row.payload_json);
          const next = item === undefined ? undefined : transform(item);
          if (row === undefined || next === undefined) continue;
          const payloadJson = yield* encodePayloadJson(next);
          // A projection write since the read wins; the item is no longer the one transformed.
          const written = yield* sql`
            UPDATE orchestration_v2_projection_turn_items
            SET payload_json = ${payloadJson}
            WHERE rowid = ${key.row_id}
              AND updated_at = ${key.updated_at}
              AND status NOT IN ('pending', 'running', 'waiting')
            RETURNING 1 AS written
          `;
          if (written.length > 0) {
            onChanged(row.bytes - new TextEncoder().encode(payloadJson).byteLength);
          }
          yield* betweenPages;
        }
      }
      const last = runs.at(-1);
      if (last !== undefined) {
        afterAt = last.completed_at;
        afterRow = last.row_id;
        yield* sql`
          INSERT INTO orchestration_v2_projection_metadata (
            projection_name, schema_version, last_sequence, updated_at
          )
          VALUES (
            ${markName}, ${ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION}, ${afterRow}, ${afterAt}
          )
          ON CONFLICT(projection_name) DO UPDATE SET
            last_sequence = excluded.last_sequence,
            updated_at = excluded.updated_at
        `;
      }
      yield* betweenPages;
      if (runs.length < RUN_PAGE_SIZE) return;
    }
  });

  /** Returns undefined when both ages are off. */
  return Effect.fn("ForkToolOutputRetention.sweep")(function* (
    settings: ServerSettings,
    now: number,
    betweenPages: Effect.Effect<void> = Effect.void,
  ) {
    const truncateDays = settings.toolOutputTruncateAfterDays;
    const clearDays = settings.toolOutputClearAfterDays;
    if (truncateDays === null && clearDays === null) return undefined;
    const cutoff = (days: number) => DateTime.formatIso(DateTime.makeUnsafe(now - days * DAY_MS));
    const totals = { truncated: 0, cleared: 0, bytesRemoved: 0 };
    // Clear first, so the older runs are rewritten once.
    return yield* Effect.gen(function* () {
      if (clearDays !== null) {
        yield* stage(
          CLEARED_THROUGH,
          cutoff(clearDays),
          clearToolOutput,
          (bytes) => {
            totals.cleared += 1;
            totals.bytesRemoved += bytes;
          },
          betweenPages,
        );
      }
      if (truncateDays !== null) {
        yield* stage(
          TRUNCATED_THROUGH,
          cutoff(truncateDays),
          truncateToolOutput,
          (bytes) => {
            totals.truncated += 1;
            totals.bytesRemoved += bytes;
          },
          betweenPages,
        );
      }
      return totals satisfies ToolOutputReport as ToolOutputReport;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("tool output retention failed", { error }).pipe(
          Effect.as<ToolOutputReport>({
            ...totals,
            failure: error.message.split(/\r?\n/)[0] ?? "",
          }),
        ),
      ),
    );
  });
});
