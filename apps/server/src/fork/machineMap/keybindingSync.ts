/**
 * Fork: keybinding sync through kitshn's `t3.settings` (MM-414). The
 * `keybindings` setting is the rule list of `keybindings.json`, synced only while `keybindingSync`
 * is on. Unknown commands stay for a later build. A written value is decoded, so it reads back
 * equal (MM-404). A write replaces the whole file and keeps the old one as `keybindings.json.bak`.
 */
import { KEYBINDINGS_SETTING_KEY } from "@t3tools/contracts/machineMap";
import { MAX_KEYBINDINGS_COUNT } from "@t3tools/contracts/keybindings";
import { renameLegacySidebarTabCommands } from "@t3tools/contracts/sidebarTabs";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { stableStringify } from "@t3tools/shared/relaySigning";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

const SYNC_SETTING_KEY = "keybindingSync" satisfies keyof ServerSettings;
/** Larger than every key, command and `when` limit of the keybinding contracts. */
const MAX_RULE_TEXT_LENGTH = 1024;

const RuleText = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_RULE_TEXT_LENGTH),
);
/** A rule by its shape only: the command list and the `when` grammar change between builds. */
const SyncedKeybindingRule = Schema.Struct({
  key: RuleText,
  command: RuleText,
  when: Schema.optionalKey(RuleText),
});
const SyncedKeybindings = Schema.Array(SyncedKeybindingRule).check(
  Schema.isMaxLength(MAX_KEYBINDINGS_COUNT),
);
const decodeFileEntries = Schema.decodeUnknownExit(fromLenientJson(Schema.Array(Schema.Unknown)));
const decodeRule = Schema.decodeUnknownExit(SyncedKeybindingRule);
const decodeSyncedKeybindings = Schema.decodeUnknownExit(SyncedKeybindings);
const encodeKeybindingsFile = Schema.encodeEffect(fromJsonStringPretty(SyncedKeybindings));

const syncOn = (values: Readonly<Record<string, unknown>>) => values[SYNC_SETTING_KEY] === true;

/** The rules of a keybindings file. Other entries stay out, like the keybindings loader skips them. */
export const syncedRules = (entries: ReadonlyArray<unknown>) =>
  entries.flatMap((entry) => {
    const rule = decodeRule(entry);
    return rule._tag === "Success" ? [rule.value] : [];
  });

const readKeybindingsFile = Effect.fn("MachineMap.readKeybindingsFile")(function* (
  fs: FileSystem.FileSystem,
  keybindingsPath: string,
) {
  if (!(yield* fs.exists(keybindingsPath))) return { _tag: "Missing" } as const;
  const entries = decodeFileEntries(yield* fs.readFileString(keybindingsPath));
  if (entries._tag === "Failure") return { _tag: "NotAnArray" } as const;
  return { _tag: "Rules", rules: syncedRules(entries.value) } as const;
});

/**
 * The reported server settings with the rules of the file as `keybindings`, while the sync is
 * on. A file that is not a JSON array reports no value, so a broken edit is no local change.
 */
export const withSyncedKeybindings = Effect.fn("MachineMap.withSyncedKeybindings")(
  function* (
    fs: FileSystem.FileSystem,
    keybindingsPath: string,
    reported: Readonly<Record<string, unknown>>,
  ) {
    if (!syncOn(reported)) return reported;
    const file = yield* readKeybindingsFile(fs, keybindingsPath);
    switch (file._tag) {
      // The keybindings service writes the defaults at start. Before that, no file is no rules.
      case "Missing":
        return { ...reported, [KEYBINDINGS_SETTING_KEY]: [] };
      case "Rules":
        return { ...reported, [KEYBINDINGS_SETTING_KEY]: file.rules };
      case "NotAnArray":
        return reported;
    }
  },
  (effect, _fs, _keybindingsPath, reported) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Machine map could not read the keybindings file.", {
          cause: Cause.pretty(cause),
        }).pipe(Effect.as(reported)),
      ),
    ),
);

/** Rules saved before sidebar tabs were called groups get the new command names. */
export const withCurrentCommands = (rules: unknown): unknown =>
  Array.isArray(rules) ? (renameLegacySidebarTabCommands(rules) ?? rules) : rules;

/** Why a `keybindings` value cannot apply, or null. The apply path checks the same. */
export const keybindingsProblem = (value: unknown): string | null =>
  decodeSyncedKeybindings(value)._tag === "Failure"
    ? "keybindings is a list of rules with key and command."
    : null;

/** `refused` waits for the next change. `failed` is a write that can work a moment later. */
export type WriteOutcome = "applied" | "refused" | "failed";

/** Replaces the rules of the file. */
export const writeSyncedKeybindings = Effect.fn(function* (
  keybindingsPath: string,
  value: unknown,
) {
  const decoded = decodeSyncedKeybindings(value);
  if (decoded._tag === "Failure") {
    yield* Effect.logWarning("Machine map skipped keybindings: it is not a rule list.", {
      problem: Cause.pretty(decoded.cause),
    });
    return "refused" as const;
  }
  const fs = yield* FileSystem.FileSystem;
  // Limit: a keybinding saved here while this write runs can be lost, because the keybindings
  // service holds its own lock. Revisit if a lost local save shows up in practice.
  return yield* Effect.gen(function* () {
    const file = yield* readKeybindingsFile(fs, keybindingsPath);
    if (file._tag === "NotAnArray") {
      yield* Effect.logWarning(
        "Machine map skipped keybindings: keybindings.json is not a JSON array. Fix the file.",
      );
      return "refused" as const;
    }
    if (file._tag === "Rules") {
      if (stableStringify(withCurrentCommands(file.rules)) === stableStringify(decoded.value))
        return "applied" as const;
      yield* fs.copyFile(keybindingsPath, `${keybindingsPath}.bak`);
    }
    const encoded = yield* encodeKeybindingsFile(decoded.value);
    yield* writeFileStringAtomically({ filePath: keybindingsPath, contents: `${encoded}\n` });
    return "applied" as const;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Machine map could not write the keybindings file.", {
        cause: Cause.pretty(cause),
      }).pipe(Effect.as("failed" as const)),
    ),
  );
});
