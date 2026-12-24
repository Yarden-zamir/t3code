import type {
  ServerSettings,
  ServerSettingsError,
  StorageCleanupReport,
  WorktreeCleanupRules,
} from "@t3tools/contracts/settings";
import {
  StorageRetentionError,
  type StorageRetentionMode,
  type StorageCleanupScope,
  type StorageRetentionPreview,
} from "@t3tools/contracts/forkStorageCleanup";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { commandIndicatesFailure, compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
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
/** Each stage keeps its own rescan mark, so a stage that was off still rescans when turned on. */
const rescanMarkName = (markName: string) => `${markName}:rescanned`;
// The marks skip items that settle after their run, and runs imported with an old end time. A
// rescan reads runs inserted since the previous rescan began, and items changed since then.
const RESCAN_INTERVAL_MS = 7 * DAY_MS;
// Room for item times that a provider stamps a little behind the server clock.
const RESCAN_CLOCK_MARGIN_MS = DAY_MS;
const ESCAPE = "\u001b";
// The kept head, tail and the line between them of a shortened output.
const SHORTENED_OUTPUT_CHARS = PREVIEW_HEAD_CHARS + PREVIEW_TAIL_CHARS + 60;
/** Marks an output this module rewrote that kept the outcome fields clients summarize. */
const RETAINED_OUTPUT_KEY = "storageRetention";

type ToolOutputReport = NonNullable<StorageCleanupReport["toolOutputs"]>;

type ToolItem = {
  readonly type: "command_execution" | "dynamic_tool";
  readonly output?: unknown;
  readonly toolName?: string | null;
  readonly exitCode?: number;
  readonly outputIndicatesFailure?: boolean;
};

function outputText(output: unknown): string | undefined {
  if (output === undefined || output === null) return undefined;
  if (typeof output === "string") return output;
  // A wrapper this module wrote measures as its text, so a later pass leaves it alone.
  if (
    typeof output === "object" &&
    RETAINED_OUTPUT_KEY in output &&
    "text" in output &&
    typeof output.text === "string"
  ) {
    return output.text;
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

/** The end of the escape sequence that starts at `start`, or the text's end when it has none. */
function escapeEnd(text: string, start: number): number {
  const kind = text[start + 1];
  if (kind === "[") {
    // CSI: parameter and intermediate bytes of any length, then one final byte.
    for (let index = start + 2; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code >= 0x40 && code <= 0x7e) return index + 1;
      if (code < 0x20 || code > 0x3f) return index;
    }
    return text.length;
  }
  if (kind === "]" || kind === "P" || kind === "_" || kind === "^") {
    // OSC and other strings (hyperlinks, titles) end with BEL or ESC \.
    for (let index = start + 2; index < text.length; index += 1) {
      if (text.charCodeAt(index) === 0x07) return index + 1;
      if (text[index] === ESCAPE && text[index + 1] === "\\") return index + 2;
    }
    return text.length;
  }
  return Math.min(start + 2, text.length);
}

/** The escape sequence that `position` falls inside, if any. */
function enclosingEscape(text: string, position: number) {
  let start = text.lastIndexOf(ESCAPE, position - 1);
  if (start === -1) return undefined;
  // A string terminator belongs to the string sequence before it.
  if (text[start + 1] === "\\") {
    const opener = text.lastIndexOf(ESCAPE, start - 1);
    if (opener !== -1 && escapeEnd(text, opener) === start + 2) start = opener;
  }
  const end = escapeEnd(text, start);
  return end > position ? { start, end } : undefined;
}

/** Moves `cut` back so the text before it ends with no split surrogate pair or escape sequence. */
function safeEnd(text: string, cut: number): number {
  const end = isHighSurrogate(text.charCodeAt(cut - 1)) ? cut - 1 : cut;
  return enclosingEscape(text, end)?.start ?? end;
}

/** Moves `start` forward so the text from it starts with no split surrogate pair or escape sequence. */
function safeStart(text: string, start: number): number {
  const begin = isLowSurrogate(text.charCodeAt(start)) ? start + 1 : start;
  return enclosingEscape(text, begin)?.end ?? begin;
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

const OUTCOME_FIELDS = ["checks", "guides", "created", "state"] as const;
const hasOutcomeFields = (compact: object) => OUTCOME_FIELDS.some((key) => key in compact);
const asRecord = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * The result envelope as the client tool summaries read it (`readResult` in
 * packages/client-runtime/src/t3ToolSummary.ts), with no size budget: the result data and
 * whether any level reports a failure.
 */
function readEnvelope(
  value: unknown,
  depth = 0,
): { readonly data?: Record<string, unknown>; readonly failed: boolean } {
  if (depth > 4) return { failed: false };
  if (typeof value === "string") {
    try {
      return readEnvelope(JSON.parse(value), depth + 1);
    } catch {
      return { failed: false };
    }
  }
  if (Array.isArray(value)) {
    let data: Record<string, unknown> | undefined;
    let failed = false;
    for (const block of value) {
      const record = asRecord(block);
      const text = record?.text ?? asRecord(record?.content)?.text;
      const result = readEnvelope(asRecord(text)?.text ?? text, depth + 1);
      data ??= result.data;
      failed ||= result.failed;
    }
    return { ...(data === undefined ? {} : { data }), failed };
  }
  const record = asRecord(value);
  if (record === undefined) return { failed: false };
  const failed =
    record.isError === true ||
    record.is_error === true ||
    (typeof record._tag === "string" && /(?:Error|Failure)$/.test(record._tag)) ||
    record.error != null;
  const content = record.structuredContent ?? record.content;
  if (content === undefined) return { data: record, failed };
  const nested = readEnvelope(content, depth + 1);
  return {
    ...(nested.data === undefined ? {} : { data: nested.data }),
    failed: failed || nested.failed,
  };
}

/** The outcomes that the tool summaries count as failed: refused re-runs, failed guides, no PR. */
const dataShowsFailure = (data: Record<string, unknown> | undefined) =>
  data !== undefined &&
  ((Array.isArray(data.checks) && data.checks.some((check) => asRecord(check)?.rerun !== true)) ||
    (Array.isArray(data.guides) &&
      data.guides.some((guide) => asRecord(guide)?.outcome === "failed")) ||
    data.created === false);

/**
 * The fields clients summarize a tool call from. A result past the compaction budget loses them,
 * so they come from its data read in full, and a failure the fields cannot carry keeps `isError`.
 */
function retainedOutcome(output: unknown, toolName: string | null | undefined) {
  const compact = compactDynamicToolOutput(output, toolName) ?? {};
  if (hasOutcomeFields(compact)) return compact;
  const envelope = readEnvelope(output);
  const outcome = {
    ...(envelope.data === undefined ? {} : compactDynamicToolOutput(envelope.data, toolName)),
    ...compact,
  };
  // Kept fields already count a refused re-run; isError on top would count it twice.
  const failed = envelope.failed || (!hasOutcomeFields(outcome) && dataShowsFailure(envelope.data));
  return outcome.isError !== true && failed ? { ...outcome, isError: true as const } : outcome;
}

/** Keeps the failure that the old output showed, since the new output no longer shows it. */
function withOutput<Item extends ToolItem>(
  item: Item,
  text: string,
  action: "shortened" | "cleared",
): Item {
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
  const outcome = retainedOutcome(item.output, item.toolName);
  return {
    ...item,
    output:
      Object.keys(outcome).length === 0
        ? text
        : {
            ...outcome,
            [RETAINED_OUTPUT_KEY]: action,
            text,
          },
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
    return withOutput(item, previewText(text), "shortened");
  }
  return stripped === item.output ? undefined : { ...item, output: stripped };
}

/** The item with its output replaced by a note, or undefined when nothing changes. */
function clearToolOutput<Item extends ToolItem>(item: Item): Item | undefined {
  const text = outputText(item.output);
  if (text === undefined || codePointsUpTo(text, CLEAR_KEEP_CHARS) <= CLEAR_KEEP_CHARS) {
    return undefined;
  }
  return withOutput(item, CLEARED_OUTPUT_NOTE, "cleared");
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

const worktreeRulesOn = (rules: WorktreeCleanupRules) =>
  rules.worktreeAfterDays !== null ||
  rules.worktreeSettledAfterDays !== null ||
  rules.worktreeOnMerge ||
  rules.worktreeOnDelete ||
  rules.worktreeUnchanged;

/** The other cleanup that a configured run (Delete now) also does with these settings. */
const otherCleanup = (settings: ServerSettings): Array<StorageCleanupScope> => [
  ...(worktreeRulesOn(resolveWorktreeCleanup(settings, null)) ||
  Object.values(settings.projectSettingsOverrides).some(
    (override) =>
      override.worktreeCleanup?.mode === "custom" &&
      worktreeRulesOn(override.worktreeCleanup.rules),
  )
    ? (["worktrees"] as const)
    : []),
  ...(settings.worktreeArtifactsAfterDays === null ? [] : (["worktree-artifacts"] as const)),
  ...(settings.restoreWorktreesOnResume ? (["worktree-branches"] as const) : []),
  ...(settings.storageCleanup.browserArtifactsAfterDays === null
    ? []
    : (["browser-artifacts"] as const)),
  ...(settings.storageCleanup.logsAfterDays === null ? [] : (["rotated-logs"] as const)),
];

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
  /**
   * Runs `use` with the current settings while no settings save can complete, as
   * `ServerSettingsService.withSettingsSnapshot` does. The pass stops when its ages changed.
   */
  readonly withSettings?: <A, E, R>(
    use: (settings: ServerSettings) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ServerSettingsError, R>;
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

export const makeRetention = Effect.gen(function* () {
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
    /** Null for a pass that keeps no mark, as Clear all past tool outputs does. */
    markName: string | null,
    cutoff: string,
    transform: (item: ToolItem) => ToolItem | undefined,
    onChanged: (bytesRemoved: number) => void,
    betweenPages: Effect.Effect<void>,
    withCurrent: <A, E, R>(
      use: () => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A | undefined, E | ServerSettingsError, R>,
    rescan: { readonly runsAfterRow: number; readonly itemsAfter: string } | undefined,
  ) {
    const [mark] =
      markName === null
        ? []
        : yield* sql<{ readonly updated_at: string; readonly last_sequence: number }>`
            SELECT updated_at, last_sequence FROM orchestration_v2_projection_metadata
            WHERE projection_name = ${markName}
          `;
    // Without a mark the pass starts at the beginning anyway, and reads every item.
    const rescanning = rescan !== undefined && mark !== undefined;
    const marked = { at: mark?.updated_at ?? "", row: mark?.last_sequence ?? 0 };
    let after = rescanning ? { at: "", row: 0 } : marked;
    for (;;) {
      if ((yield* withCurrent(() => Effect.succeed(true))) === undefined) {
        return { stopped: true, fromStart: false } satisfies StageResult;
      }
      // Runs in settle order; the mark is the last one finished, by time then rowid.
      const runs = yield* settledRunsPage(sql, after, cutoff).pipe(NodeSqliteClient.readOnly);
      for (const run of runs) {
        // A rescan reads a run it saw before only for items that changed since the last rescan.
        const changedSince =
          rescanning &&
          run.row_id <= rescan.runsAfterRow &&
          (run.completed_at < marked.at ||
            (run.completed_at === marked.at && run.row_id <= marked.row))
            ? rescan.itemsAfter
            : undefined;
        // Keys first: one old output can be many megabytes, so payloads load one at a time.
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
            ${changedSince === undefined ? sql`` : sql`AND updated_at > ${changedSince}`}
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
          // The settings check and the write hold the settings lock together, so turning
          // retention off cannot land between them. In SQL, the item is the one read and still
          // settled, and its run has not started again.
          const written = yield* withCurrent(
            () => sql`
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
          `,
          );
          if (written === undefined)
            return { stopped: true, fromStart: false } satisfies StageResult;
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
        if (
          markName !== null &&
          (after.at > marked.at || (after.at === marked.at && after.row > marked.row))
        ) {
          yield* writeMark(markName, after.row, after.at);
        }
      }
      yield* betweenPages;
      if (runs.length < RUN_PAGE_SIZE) {
        return {
          stopped: false,
          fromStart: mark === undefined || rescanning,
        } satisfies StageResult;
      }
    }
  });

  // Fork state stays out of the migration registry (docs/fork/operations.md "Migrations").
  const ensureIndex = Effect.suspend(() =>
    indexed
      ? Effect.void
      : sql`
          CREATE INDEX IF NOT EXISTS fork_projection_runs_completed_idx
          ON orchestration_v2_projection_runs(completed_at)
          WHERE completed_at IS NOT NULL
        `.pipe(
          Effect.andThen(
            Effect.sync(() => {
              indexed = true;
            }),
          ),
        ),
  );

  /**
   * What a stage reads again behind its mark: runs inserted since its last rescan began and items
   * changed since then. Undefined when no rescan is due.
   */
  const rescanScope = Effect.fnUntraced(function* (markName: string, now: number, force: boolean) {
    const [rescanned] = yield* sql<{ readonly updated_at: string; readonly last_sequence: number }>`
      SELECT updated_at, last_sequence FROM orchestration_v2_projection_metadata
      WHERE projection_name = ${rescanMarkName(markName)}
    `;
    if (
      !force &&
      rescanned !== undefined &&
      now - Date.parse(rescanned.updated_at) < RESCAN_INTERVAL_MS
    ) {
      return undefined;
    }
    return {
      runsAfterRow: rescanned?.last_sequence ?? 0,
      itemsAfter:
        rescanned === undefined
          ? ""
          : DateTime.formatIso(
              DateTime.makeUnsafe(Date.parse(rescanned.updated_at) - RESCAN_CLOCK_MARGIN_MS),
            ),
    };
  });

  /** Returns undefined when both ages are off. */
  const sweep = Effect.fn("ForkToolOutputRetention.sweep")(function* (
    settings: ServerSettings,
    now: number,
    options: SweepOptions = {},
  ) {
    const truncateDays = settings.toolOutputTruncateAfterDays;
    const clearDays = settings.toolOutputClearAfterDays;
    if (truncateDays === null && clearDays === null) return undefined;
    const betweenPages = options.betweenPages ?? Effect.void;
    const withSettings =
      options.withSettings ??
      (<A, E, R>(use: (current: ServerSettings) => Effect.Effect<A, E, R>) => use(settings));
    // Undefined when the ages changed since the pass started.
    const withCurrent = <A, E, R>(use: () => Effect.Effect<A, E, R>) =>
      withSettings((current) => (sameSettings(current, settings) ? use() : Effect.undefined));
    const cutoff = (days: number) => DateTime.formatIso(DateTime.makeUnsafe(now - days * DAY_MS));
    const totals = { truncated: 0, cleared: 0, bytesRemoved: 0 };
    return yield* Effect.gen(function* () {
      yield* ensureIndex;
      const [runs] = yield* sql<{ readonly row_id: number }>`
        SELECT COALESCE(MAX(rowid), 0) AS row_id FROM orchestration_v2_projection_runs
      `;
      const nowIso = DateTime.formatIso(DateTime.makeUnsafe(now));
      // Runs one stage with its own rescan, and marks the rescan once the stage read everything.
      const runStage = Effect.fnUntraced(function* (
        markName: string,
        days: number,
        transform: (item: ToolItem) => ToolItem | undefined,
        onChanged: (bytesRemoved: number) => void,
      ) {
        const rescan = yield* rescanScope(markName, now, options.rescan === true);
        const result = yield* stage(
          markName,
          cutoff(days),
          transform,
          onChanged,
          betweenPages,
          withCurrent,
          rescan,
        );
        if (!result.stopped && result.fromStart) {
          // The next rescan reads what changed after this one began.
          yield* writeMark(rescanMarkName(markName), runs?.row_id ?? 0, nowIso);
        }
        return result;
      });
      const results: Array<StageResult> = [];
      // Clear first, so the older runs are rewritten once.
      if (clearDays !== null) {
        results.push(
          yield* runStage(CLEARED_THROUGH, clearDays, clearToolOutput, (bytes) => {
            totals.cleared += 1;
            totals.bytesRemoved += bytes;
          }),
        );
      }
      if (truncateDays !== null && !results.some((result) => result.stopped)) {
        results.push(
          yield* runStage(TRUNCATED_THROUGH, truncateDays, truncateToolOutput, (bytes) => {
            totals.truncated += 1;
            totals.bytesRemoved += bytes;
          }),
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

  /**
   * Clears every past tool output of a finished turn, whatever the ages, and keeps no mark. The
   * same item guards as a configured pass apply, so running work and inline renders stay.
   */
  const clearAll = Effect.fn("ForkToolOutputRetention.clearAll")(function* (
    now: number,
    options: Pick<SweepOptions, "betweenPages"> = {},
  ) {
    const totals = { truncated: 0, cleared: 0, bytesRemoved: 0 };
    return yield* Effect.gen(function* () {
      yield* ensureIndex;
      yield* stage(
        null,
        DateTime.formatIso(DateTime.makeUnsafe(now)),
        clearToolOutput,
        (bytes) => {
          totals.cleared += 1;
          totals.bytesRemoved += bytes;
        },
        options.betweenPages ?? Effect.void,
        (use) => use(),
        undefined,
      );
      return { mode: "clear-all", ...totals } satisfies ToolOutputReport as ToolOutputReport;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("clearing all tool outputs failed", { error }).pipe(
          Effect.as<ToolOutputReport>({
            mode: "clear-all",
            ...totals,
            failure: error.message.split(/\r?\n/)[0] ?? "",
          }),
        ),
      ),
    );
  });

  type PreviewScope = {
    readonly cutoff: string;
    readonly mark: { readonly at: string; readonly row: number };
    /** Undefined for clear-all, which reads every finished run. */
    readonly rescan: { readonly runsAfterRow: number; readonly itemsAfter: string } | undefined;
    readonly marked: boolean;
  } | null;

  /**
   * A dry run: exactly the outputs that a run of `mode` now would rewrite, by the same rules. It
   * reads each output in scope, on the reader connection. `configured` is Delete now, which also
   * rescans, and lists the other cleanup that Delete now runs.
   */
  const preview = Effect.fn("ForkToolOutputRetention.preview")(function* (
    mode: StorageRetentionMode,
    settings: ServerSettings,
    now: number,
  ) {
    const iso = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));
    const scopeOf = Effect.fnUntraced(function* (markName: string, days: number | null) {
      if (days === null) return null;
      const [mark] = yield* sql<{ readonly updated_at: string; readonly last_sequence: number }>`
        SELECT updated_at, last_sequence FROM orchestration_v2_projection_metadata
        WHERE projection_name = ${markName}
      `;
      return {
        cutoff: iso(now - days * DAY_MS),
        mark: { at: mark?.updated_at ?? "", row: mark?.last_sequence ?? 0 },
        rescan: yield* rescanScope(markName, now, true),
        marked: mark !== undefined,
      };
    });
    const clear: PreviewScope =
      mode === "clear-all"
        ? { cutoff: iso(now), mark: { at: "", row: 0 }, rescan: undefined, marked: false }
        : yield* scopeOf(CLEARED_THROUGH, settings.toolOutputClearAfterDays);
    const truncate: PreviewScope =
      mode === "clear-all"
        ? null
        : yield* scopeOf(TRUNCATED_THROUGH, settings.toolOutputTruncateAfterDays);
    // The run reaches an item past the mark, or behind it when the rescan reads it.
    const inScope = (scope: PreviewScope) =>
      scope === null
        ? sql`0`
        : sql`(
            run.completed_at <= ${scope.cutoff}
            AND (
              (run.completed_at, run.rowid) > (${scope.mark.at}, ${scope.mark.row})
              ${
                scope.rescan === undefined || !scope.marked
                  ? sql``
                  : sql`OR run.rowid > ${scope.rescan.runsAfterRow}
                      OR item.updated_at > ${scope.rescan.itemsAfter}`
              }
            )
          )`;
    // SQL decides most rows. The rest go through the writer's own rules: text with a NUL, where
    // SQLite length() stops counting, and tool output that may hold image bytes to strip.
    // Only ids, flags and lengths are stored: output text in a temp table or sorter spills to
    // temp files, which fail on the full disks that most need this.
    const rows = yield* sql<{
      readonly run_id: string;
      readonly outputs: number;
      readonly bytes: number;
      readonly check_row: number | null;
      readonly in_clear: number;
      readonly in_truncate: number;
    }>`
      WITH checked AS MATERIALIZED (
        SELECT
          item_row,
          run_id,
          in_clear,
          in_truncate,
          length(output_text) AS chars,
          octet_length(output_text) AS octets,
          instr(CAST(output_text AS BLOB), X'00') > 0 OR (in_truncate AND may_hold_image)
            AS needs_check
        FROM (
          SELECT
            item.rowid AS item_row,
            item.run_id,
            ${inScope(clear)} AS in_clear,
            ${inScope(truncate)} AS in_truncate,
            CASE
              WHEN json_type(item.payload_json, '$.output') = 'text'
                THEN json_extract(item.payload_json, '$.output')
              -- RETAINED_OUTPUT_KEY: a wrapper this module wrote measures as its text.
              WHEN json_type(item.payload_json, '$.output.storageRetention') IS NOT NULL
                THEN json_extract(item.payload_json, '$.output.text')
              ELSE json_extract(item.payload_json, '$.output')
            END AS output_text,
            -- Every image body that stripAllToolOutputImageBytes removes sits under a key or
            -- MIME type that says "image" in any case, which LIKE matches.
            item.type = 'dynamic_tool'
              AND json_type(item.payload_json, '$.output') IN ('object', 'array')
              AND json_extract(item.payload_json, '$.output') LIKE '%image%' AS may_hold_image
          FROM orchestration_v2_projection_runs AS run
          JOIN orchestration_v2_projection_turn_items AS item ON item.run_id = run.run_id
          WHERE run.completed_at IS NOT NULL
            AND run.status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
            AND item.type IN ('command_execution', 'dynamic_tool')
            AND item.inline_work_output = 0
            AND item.status NOT IN ('pending', 'running', 'waiting')
            AND (${inScope(clear)} OR ${inScope(truncate)})
        )
      ),
      rewritten AS (
        -- Clear runs first; shortening reaches what clearing leaves.
        SELECT
          run_id,
          CASE
            WHEN in_clear AND chars > ${CLEAR_KEEP_CHARS}
              THEN octets - ${CLEARED_OUTPUT_NOTE.length}
            WHEN in_truncate AND chars > ${PREVIEW_LIMIT_CHARS}
              THEN octets - ${SHORTENED_OUTPUT_CHARS}
          END AS bytes
        FROM checked
        WHERE NOT needs_check
      )
      SELECT
        run_id,
        COUNT(bytes) AS outputs,
        COALESCE(SUM(MAX(bytes, 0)), 0) AS bytes,
        NULL AS check_row,
        0 AS in_clear,
        0 AS in_truncate
      FROM rewritten
      WHERE bytes IS NOT NULL
      GROUP BY run_id
      UNION ALL
      SELECT run_id, 0, 0, item_row, in_clear, in_truncate FROM checked WHERE needs_check
    `.pipe(NodeSqliteClient.readOnly);
    const counts = { outputs: 0, bytes: 0, runs: new Set<string>() };
    for (const row of rows) {
      if (row.check_row === null) {
        counts.outputs += row.outputs;
        counts.bytes += row.bytes;
        counts.runs.add(row.run_id);
        continue;
      }
      const [stored] = yield* sql<{ readonly payload_json: string; readonly bytes: number }>`
        SELECT payload_json, length(CAST(payload_json AS BLOB)) AS bytes
        FROM orchestration_v2_projection_turn_items
        WHERE rowid = ${row.check_row}
      `.pipe(NodeSqliteClient.readOnly);
      const item = stored === undefined ? undefined : parseToolItem(stored.payload_json);
      if (stored === undefined || item === undefined) continue;
      const cleared = row.in_clear ? clearToolOutput(item) : undefined;
      const next = (row.in_truncate ? truncateToolOutput(cleared ?? item) : undefined) ?? cleared;
      if (next === undefined) continue;
      const nextBytes = new TextEncoder().encode(yield* encodePayloadJson(next)).byteLength;
      counts.outputs += 1;
      counts.bytes += Math.max(0, stored.bytes - nextBytes);
      counts.runs.add(row.run_id);
    }
    const [active] = yield* sql<{ readonly runs: number }>`
      SELECT COUNT(*) AS runs FROM orchestration_v2_projection_runs
      WHERE completed_at IS NULL
        OR status NOT IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
    `.pipe(NodeSqliteClient.readOnly);
    return {
      mode,
      outputs: counts.outputs,
      estimatedBytes: counts.bytes,
      finishedRuns: counts.runs.size,
      activeRuns: active?.runs ?? 0,
      alsoRuns: mode === "clear-all" ? [] : otherCleanup(settings),
    } satisfies StorageRetentionPreview;
  });

  return { sweep, clearAll, preview };
});

export const makeSweep = makeRetention.pipe(Effect.map(({ sweep }) => sweep));

/** A queued Clear all past tool outputs; the storage cleanup worker runs it between sweeps. */
export interface ClearAllJob {
  readonly _tag: "ForkClearAllToolOutputs";
  readonly completion: Deferred.Deferred<StorageCleanupReport>;
}

export const isClearAllJob = (job: unknown): job is ClearAllJob =>
  typeof job === "object" &&
  job !== null &&
  "_tag" in job &&
  job._tag === "ForkClearAllToolOutputs";

/** Runs one Clear all past tool outputs; its report holds the tool output result only. */
export const runClearAll = Effect.fn("ForkToolOutputRetention.runClearAll")(function* (
  retention: Effect.Success<typeof makeRetention>,
) {
  const startedAt = yield* Clock.currentTimeMillis;
  const toolOutputs = yield* retention.clearAll(startedAt, {
    betweenPages: yield* dutyCycle(1),
  });
  return {
    trigger: "manual",
    startedAt: DateTime.formatIso(DateTime.makeUnsafe(startedAt)),
    finishedAt: DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis)),
    entries: [],
    counts: { removed: 0, kept: 0, failed: 0 },
    omittedCount: 0,
    bytesFreed: 0,
    toolOutputs,
  } satisfies StorageCleanupReport;
});

/** A preview whose database error reads as a `StorageRetentionError`. */
export const previewOrFail = (
  retention: Effect.Success<typeof makeRetention>,
  mode: StorageRetentionMode,
  settings: ServerSettings,
  now: number,
) =>
  retention.preview(mode, settings, now).pipe(
    Effect.mapError(
      (error) =>
        new StorageRetentionError({
          reason: `Could not preview history retention: ${error.message.split(/\r?\n/)[0] ?? ""}`,
        }),
    ),
  );
