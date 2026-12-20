import type { ServerSettings, StorageCleanupReport } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { commandIndicatesFailure, compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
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
const RESCANNED_AT = "fork-tool-output-rescanned-at";
// The marks skip items that settle after their run, and runs imported with an old end time.
// A rescan reads those again from the start, skipping payloads too small to need a rewrite.
const RESCAN_INTERVAL_MS = 7 * DAY_MS;
const RESCAN_MIN_PAYLOAD_BYTES = PREVIEW_LIMIT_CHARS;
const ESCAPE = 0x1b;

type ToolOutputReport = NonNullable<StorageCleanupReport["toolOutputs"]>;

type ToolItem = {
  readonly type: "command_execution" | "dynamic_tool";
  readonly output?: unknown;
  readonly toolName?: string | null;
  readonly exitCode?: number;
  readonly outputIndicatesFailure?: boolean;
};

const isTextBlockArray = (value: unknown): value is readonly [{ readonly text: string }] =>
  Array.isArray(value) &&
  value.length === 1 &&
  typeof value[0] === "object" &&
  value[0] !== null &&
  value[0].type === "text" &&
  typeof value[0].text === "string";

function outputText(output: unknown): string | undefined {
  if (output === undefined || output === null) return undefined;
  if (typeof output === "string") return output;
  // The failed-tool wrapper this module writes measures as its text, so it is not rewritten again.
  if (
    typeof output === "object" &&
    "content" in output &&
    isTextBlockArray(output.content) &&
    Object.keys(output).every((key) => key === "content" || key === "isError")
  ) {
    return output.content[0].text;
  }
  return JSON.stringify(output);
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** Code points in `text`, counting no further than `limit + 1`. */
function codePointsUpTo(text: string, limit: number): number {
  let count = 0;
  for (let index = 0; index < text.length && count <= limit; index += 1) {
    if (isHighSurrogate(text.charCodeAt(index)) && isLowSurrogate(text.charCodeAt(index + 1))) {
      index += 1;
    }
    count += 1;
  }
  return count;
}

/** The end of the ANSI escape sequence that starts at `start`. */
function escapeEnd(text: string, start: number): number {
  if (text[start + 1] !== "[") return Math.min(start + 2, text.length);
  let index = start + 2;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    index += 1;
    if (code >= 0x40 && code <= 0x7e) return index;
  }
  return index;
}

/** Moves `cut` back so the text before it ends with no split surrogate pair or escape sequence. */
function safeEnd(text: string, cut: number): number {
  let end = isHighSurrogate(text.charCodeAt(cut - 1)) ? cut - 1 : cut;
  const escape = text.lastIndexOf(String.fromCharCode(ESCAPE), end - 1);
  if (escape !== -1 && end - escape <= 32 && escapeEnd(text, escape) > end) end = escape;
  return end;
}

/** Moves `start` forward so the text from it starts with no split surrogate pair or escape sequence. */
function safeStart(text: string, start: number): number {
  let begin = isLowSurrogate(text.charCodeAt(start)) ? start + 1 : start;
  const escape = text.lastIndexOf(String.fromCharCode(ESCAPE), begin - 1);
  if (escape !== -1 && begin - escape <= 32) begin = Math.max(begin, escapeEnd(text, escape));
  return begin;
}

function previewText(text: string): string {
  // Cut at line ends when one is near, so the preview keeps whole lines.
  const headEnd = text.lastIndexOf("\n", PREVIEW_HEAD_CHARS);
  const head = text.slice(
    0,
    safeEnd(text, headEnd > PREVIEW_HEAD_CHARS / 2 ? headEnd : PREVIEW_HEAD_CHARS),
  );
  const tailFrom = text.length - PREVIEW_TAIL_CHARS;
  const tailStart = text.indexOf("\n", tailFrom);
  const tail = text.slice(
    safeStart(
      text,
      tailStart !== -1 && tailStart < tailFrom + PREVIEW_TAIL_CHARS / 2 ? tailStart + 1 : tailFrom,
    ),
  );
  const removed =
    codePointsUpTo(text, Number.MAX_SAFE_INTEGER) -
    codePointsUpTo(head, Number.MAX_SAFE_INTEGER) -
    codePointsUpTo(tail, Number.MAX_SAFE_INTEGER);
  return `${head}\n\n… ${removed.toLocaleString("en-US")} characters removed by storage retention …\n\n${tail}`;
}

/** Keeps the failure that the old output showed, since the new output no longer shows it. */
function withOutput<Item extends ToolItem>(item: Item, text: string): Item {
  if (item.type === "command_execution") {
    const failed =
      item.exitCode === undefined &&
      commandIndicatesFailure({
        ...(typeof item.output === "string" ? { output: item.output } : {}),
        ...(item.outputIndicatesFailure === undefined
          ? {}
          : { outputIndicatesFailure: item.outputIndicatesFailure }),
      });
    return { ...item, output: text, ...(failed ? { outputIndicatesFailure: true } : {}) };
  }
  const failed = compactDynamicToolOutput(item.output, item.toolName)?.isError === true;
  return {
    ...item,
    output: failed ? { isError: true, content: [{ type: "text", text }] } : text,
  };
}

/** The item with a head and tail preview of its output and no inline image bytes, or undefined when nothing changes. */
function truncateToolOutput<Item extends ToolItem>(item: Item): Item | undefined {
  if (item.output === undefined) return undefined;
  const stripped =
    item.type === "dynamic_tool" ? stripAllToolOutputImageBytes(item.output) : item.output;
  const text = outputText(stripped);
  if (
    text !== undefined &&
    text.length > PREVIEW_LIMIT_CHARS &&
    codePointsUpTo(text, PREVIEW_LIMIT_CHARS) > PREVIEW_LIMIT_CHARS
  ) {
    return withOutput(item, previewText(text));
  }
  return stripped === item.output ? undefined : { ...item, output: stripped };
}

/** The item with its output replaced by a note, or undefined when nothing changes. */
function clearToolOutput<Item extends ToolItem>(item: Item): Item | undefined {
  const text = outputText(item.output);
  if (text === undefined || codePointsUpTo(text, CLEAR_KEEP_CHARS) <= CLEAR_KEEP_CHARS) {
    return undefined;
  }
  return withOutput(item, CLEARED_OUTPUT_NOTE);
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

export interface SweepOptions {
  readonly betweenPages?: Effect.Effect<void>;
  /** The settings as they are now, or undefined when unreadable; the pass stops when its ages changed. */
  readonly currentSettings?: Effect.Effect<ServerSettings | undefined>;
  /** Read every settled run again, as Delete now does. */
  readonly rescan?: boolean;
}

type StageResult = { readonly stopped: boolean; readonly fromStart: boolean };

/** One page of settled runs after `after`, in settle order, through fork_projection_runs_completed_idx. */
export const settledRunsPage = (
  sql: SqlClient.SqlClient,
  after: { readonly at: string; readonly row: number },
  cutoff: string,
) => sql<{ readonly row_id: number; readonly run_id: string; readonly completed_at: string }>`
  SELECT rowid AS row_id, run_id, completed_at
  FROM orchestration_v2_projection_runs
  WHERE completed_at IS NOT NULL
    AND (completed_at, rowid) > (${after.at}, ${after.row})
    AND completed_at <= ${cutoff}
    AND status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
  ORDER BY completed_at, rowid
  LIMIT ${RUN_PAGE_SIZE}
`;

export const makeSweep = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  let indexed = false;

  const writeMark = (name: string, sequence: number, at: string) => sql`
    INSERT INTO orchestration_v2_projection_metadata (
      projection_name, schema_version, last_sequence, updated_at
    )
    VALUES (${name}, ${ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION}, ${sequence}, ${at})
    ON CONFLICT(projection_name) DO UPDATE SET
      last_sequence = excluded.last_sequence,
      updated_at = excluded.updated_at
  `;

  const stage = Effect.fnUntraced(function* (
    markName: string,
    cutoff: string,
    transform: (item: ToolItem) => ToolItem | undefined,
    onChanged: (bytesRemoved: number) => void,
    betweenPages: Effect.Effect<void>,
    stillCurrent: Effect.Effect<boolean>,
    rescan: boolean,
  ) {
    const [mark] = yield* sql<{ readonly updated_at: string; readonly last_sequence: number }>`
      SELECT updated_at, last_sequence FROM orchestration_v2_projection_metadata
      WHERE projection_name = ${markName}
    `;
    // Without a mark the pass starts at the beginning anyway, and reads every size.
    const filterSmall = rescan && mark !== undefined;
    const marked = { at: mark?.updated_at ?? "", row: mark?.last_sequence ?? 0 };
    let after = filterSmall ? { at: "", row: 0 } : marked;
    for (;;) {
      if (!(yield* stillCurrent)) return { stopped: true, fromStart: false } satisfies StageResult;
      // Runs in settle order; the mark is the last one finished, by time then rowid.
      const runs = yield* settledRunsPage(sql, after, cutoff).pipe(NodeSqliteClient.readOnly);
      for (const run of runs) {
        // Runs past the mark are new to this stage, so the rescan filter applies only before it.
        const seen =
          filterSmall &&
          (run.completed_at < marked.at ||
            (run.completed_at === marked.at && run.row_id <= marked.row));
        // Keys first: one old output can be many megabytes, so payloads load one at a time.
        // octet_length reads the record header only, so the rescan filter loads no payload.
        const items = yield* sql<{
          readonly row_id: number;
          readonly turn_item_id: string;
          readonly updated_at: string;
        }>`
          SELECT rowid AS row_id, turn_item_id, updated_at
          FROM orchestration_v2_projection_turn_items
          WHERE run_id = ${run.run_id}
            AND type IN ('command_execution', 'dynamic_tool')
            AND inline_work_output = 0
            AND status NOT IN ('pending', 'running', 'waiting')
            ${seen ? sql`AND octet_length(payload_json) > ${RESCAN_MIN_PAYLOAD_BYTES}` : sql``}
          ORDER BY ordinal, rowid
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
          if (!(yield* stillCurrent))
            return { stopped: true, fromStart: false } satisfies StageResult;
          // Every condition holds at the write: the item is the one read and still settled, and
          // its run has not started again.
          const written = yield* sql`
            UPDATE orchestration_v2_projection_turn_items
            SET payload_json = ${payloadJson}
            WHERE rowid = ${key.row_id}
              AND turn_item_id = ${key.turn_item_id}
              AND updated_at = ${key.updated_at}
              AND type IN ('command_execution', 'dynamic_tool')
              AND inline_work_output = 0
              AND status NOT IN ('pending', 'running', 'waiting')
              AND EXISTS (
                SELECT 1 FROM orchestration_v2_projection_runs AS run
                WHERE run.run_id = orchestration_v2_projection_turn_items.run_id
                  AND run.status IN (
                    'completed', 'interrupted', 'failed', 'cancelled', 'rolled_back'
                  )
                  AND run.completed_at IS NOT NULL
                  AND run.completed_at <= ${cutoff}
              )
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
        after = { at: last.completed_at, row: last.row_id };
        // A rescan never moves the mark back, so a stopped rescan leaves no extra work.
        if (after.at > marked.at || (after.at === marked.at && after.row > marked.row)) {
          yield* writeMark(markName, after.row, after.at);
        }
      }
      yield* betweenPages;
      if (runs.length < RUN_PAGE_SIZE) {
        return {
          stopped: false,
          fromStart: mark === undefined || filterSmall,
        } satisfies StageResult;
      }
    }
  });

  /** Returns undefined when both ages are off. */
  return Effect.fn("ForkToolOutputRetention.sweep")(function* (
    settings: ServerSettings,
    now: number,
    options: SweepOptions = {},
  ) {
    const truncateDays = settings.toolOutputTruncateAfterDays;
    const clearDays = settings.toolOutputClearAfterDays;
    if (truncateDays === null && clearDays === null) return undefined;
    const betweenPages = options.betweenPages ?? Effect.void;
    const stillCurrent =
      options.currentSettings === undefined
        ? Effect.succeed(true)
        : options.currentSettings.pipe(
            Effect.map((current) => current !== undefined && sameSettings(current, settings)),
          );
    const cutoff = (days: number) => DateTime.formatIso(DateTime.makeUnsafe(now - days * DAY_MS));
    const totals = { truncated: 0, cleared: 0, bytesRemoved: 0 };
    return yield* Effect.gen(function* () {
      if (!indexed) {
        // Fork state stays out of the migration registry (docs/fork/operations.md "Migrations").
        yield* sql`
          CREATE INDEX IF NOT EXISTS fork_projection_runs_completed_idx
          ON orchestration_v2_projection_runs(completed_at)
          WHERE completed_at IS NOT NULL
        `;
        indexed = true;
      }
      const [rescanned] = yield* sql<{ readonly updated_at: string }>`
        SELECT updated_at FROM orchestration_v2_projection_metadata
        WHERE projection_name = ${RESCANNED_AT}
      `;
      const rescan =
        options.rescan === true ||
        rescanned === undefined ||
        now - Date.parse(rescanned.updated_at) >= RESCAN_INTERVAL_MS;
      const results: Array<StageResult> = [];
      // Clear first, so the older runs are rewritten once.
      if (clearDays !== null) {
        results.push(
          yield* stage(
            CLEARED_THROUGH,
            cutoff(clearDays),
            clearToolOutput,
            (bytes) => {
              totals.cleared += 1;
              totals.bytesRemoved += bytes;
            },
            betweenPages,
            stillCurrent,
            rescan,
          ),
        );
      }
      if (truncateDays !== null && !results.some((result) => result.stopped)) {
        results.push(
          yield* stage(
            TRUNCATED_THROUGH,
            cutoff(truncateDays),
            truncateToolOutput,
            (bytes) => {
              totals.truncated += 1;
              totals.bytesRemoved += bytes;
            },
            betweenPages,
            stillCurrent,
            rescan,
          ),
        );
      }
      if (results.every((result) => !result.stopped && result.fromStart)) {
        yield* writeMark(RESCANNED_AT, 0, DateTime.formatIso(DateTime.makeUnsafe(now)));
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
