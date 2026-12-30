import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { useGT, useMessages } from "gt-react";

import { toastManager } from "../ui/toast";

type KeybindingWriteTarget = { readonly environmentId: string; readonly label: string };

export type KeybindingWriteOutcome = {
  readonly savedOn: ReadonlyArray<string>;
  readonly failures: ReadonlyArray<{
    readonly label: string;
    /** Null when the server's schema does not know the command: it runs an older T3 Code. */
    readonly message: string | null;
  }>;
};

// An older server rejects a command it does not know while it decodes the request payload.
const unknownCommandPattern = /\bat \["command"\]/;

/**
 * Null unless the shown environment saved the write and some others did not. The list and the
 * keybinding sync read the shown environment, so a write it lost is no save. Interrupts are skipped.
 */
export function partialKeybindingWriteOutcome(
  shownEnvironmentId: string,
  targets: ReadonlyArray<KeybindingWriteTarget>,
  results: ReadonlyArray<AtomCommandResult<unknown, unknown>>,
  resolve: ReturnType<typeof useMessages>,
): KeybindingWriteOutcome | null {
  const savedOn = targets
    .filter((_, index) => results[index]?._tag === "Success")
    .map((target) => target.label);
  const shownIndex = targets.findIndex((target) => target.environmentId === shownEnvironmentId);
  if (results[shownIndex]?._tag !== "Success") return null;
  const failures = targets.flatMap((target, index) => {
    const result = results[index];
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return [];
    const error = squashAtomCommandFailure(result);
    const message =
      error instanceof Error ? (thrownErrorMessage(error, resolve) ?? error.message) : "";
    const firstLine = message.split("\n")[0] ?? "";
    return [
      { label: target.label, message: unknownCommandPattern.test(message) ? null : firstLine },
    ];
  });
  return { savedOn, failures };
}

/**
 * Keybinding writes go to every connected environment. When some saved it, the write still
 * counts: warn about the others and return true. Returns false when the shown one did not save it.
 */
export function reportPartialWrite(
  kind: "save" | "remove",
  shown: { readonly environmentId: string },
  targets: ReadonlyArray<KeybindingWriteTarget>,
  results: ReadonlyArray<AtomCommandResult<unknown, unknown>>,
  gt: ReturnType<typeof useGT>,
  resolve: ReturnType<typeof useMessages>,
): boolean {
  const outcome = partialKeybindingWriteOutcome(shown.environmentId, targets, results, resolve);
  if (outcome === null) return false;
  if (outcome.failures.length === 0) return true;
  const servers = outcome.savedOn.join(", ");
  const requestFailed = gt`The request failed.`;
  const lines = [
    kind === "save" ? gt`Saved on ${{ servers }}.` : gt`Removed on ${{ servers }}.`,
    ...outcome.failures.map(({ label: server, message }) =>
      message === null
        ? gt`${{ server }}: its T3 Code version does not know this command. Update it to apply the change there.`
        : gt`${{ server }}: ${{ error: message || requestFailed }}`,
    ),
  ];
  toastManager.add({
    type: "warning",
    title:
      kind === "save"
        ? gt`Keybinding saved on some servers only`
        : gt`Keybinding removed on some servers only`,
    description: <span className="whitespace-pre-line">{lines.join("\n")}</span>,
  });
  return true;
}
