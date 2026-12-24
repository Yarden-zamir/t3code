import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  DEFAULT_TOOL_OUTPUT_CLEAR_AFTER_DAYS,
  DEFAULT_TOOL_OUTPUT_TRUNCATE_AFTER_DAYS,
} from "@t3tools/contracts/forkSettings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type StorageRetentionBlock,
  StorageRetentionError,
  type StorageRetentionPreview,
} from "@t3tools/contracts/forkStorageCleanup";
import * as Schema from "effect/Schema";
import { getMessages, msg, part, plural, T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatBytes } from "../../lib/formatBytes";
import { environmentIdsKey } from "../../state/environmentAtomList";
import {
  previewStorageRetention,
  runStorageRetention,
  storageRetentionRunPermissionsAtom,
} from "../../state/storageRetention";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";

import { supportsToolOutputRetention } from "./forkHistoryRetention";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { RetentionControl } from "./StorageSettings";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type RetentionKey =
  | "toolOutputTruncateAfterDays"
  | "toolOutputClearAfterDays"
  | "usageHistoryRetentionDays";

function useRetentionReset() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (key: RetentionKey, label: string) =>
    settings[key] === DEFAULT_SERVER_SETTINGS[key] ? null : (
      <SettingResetButton
        ariaLabel={label}
        onClick={() => updateSettings({ [key]: DEFAULT_SERVER_SETTINGS[key] })}
      />
    );
}

/**
 * Fork: tool output retention on the Maintenance page. Ages count from the end of each turn, and
 * the database file shrinks only once the freed space is compacted.
 */
export function ToolOutputRetentionSettingsRows() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const reset = useRetentionReset();
  const truncateDays = settings.toolOutputTruncateAfterDays;
  const clearDays = settings.toolOutputClearAfterDays;
  if (!supportsToolOutputRetention(connectedEnvironments)) return null;
  return (
    <>
      <SettingsRow
        {...searchableSetting("tool-output-retention")}
        serverScoped
        settingKeys={["toolOutputTruncateAfterDays"]}
        description={gt`Keep a short preview of command and tool output once its turn finished this many days ago. Inline images are removed. Messages and running work are never changed.`}
        resetAction={reset(
          "toolOutputTruncateAfterDays",
          gt`Reset shorten old tool output to default`,
        )}
        control={
          <RetentionControl
            label={gt`Shorten old tool output`}
            value={truncateDays}
            enableDays={DEFAULT_TOOL_OUTPUT_TRUNCATE_AFTER_DAYS}
            onChange={(toolOutputTruncateAfterDays, onFailed) =>
              updateSettings({ toolOutputTruncateAfterDays }, { onFailed })
            }
          />
        }
      />
      <SettingsRow
        {...searchableSetting("tool-output-clear")}
        serverScoped
        settingKeys={["toolOutputClearAfterDays"]}
        status={
          truncateDays !== null && clearDays !== null && clearDays <= truncateDays
            ? gt`Clears output before it would be shortened.`
            : undefined
        }
        description={gt`Replace command and tool output with a short note once its turn finished this many days ago. Short output is kept.`}
        resetAction={reset("toolOutputClearAfterDays", gt`Reset clear old tool output to default`)}
        control={
          <RetentionControl
            label={gt`Clear old tool output`}
            value={clearDays}
            enableDays={DEFAULT_TOOL_OUTPUT_CLEAR_AFTER_DAYS}
            onChange={(toolOutputClearAfterDays, onFailed) =>
              updateSettings({ toolOutputClearAfterDays }, { onFailed })
            }
          />
        }
      />
      <ClearAllToolOutputsRow />
    </>
  );
}

/** Fork: upstream's `usageHistoryRetentionDays`, which has no row upstream. */
export function UsageHistoryRetentionSettingsRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const reset = useRetentionReset();
  return (
    <SettingsRow
      {...searchableSetting("usage-history-retention")}
      serverScoped
      settingKeys={["usageHistoryRetentionDays"]}
      description={gt`Delete usage records older than this many days. Off keeps all usage history.`}
      resetAction={reset("usageHistoryRetentionDays", gt`Reset keep usage history to default`)}
      control={
        <RetentionControl
          label={gt`Keep usage history`}
          value={
            settings.usageHistoryRetentionDays === "unlimited"
              ? null
              : settings.usageHistoryRetentionDays
          }
          enableDays={92}
          onChange={(days, onFailed) =>
            updateSettings({ usageHistoryRetentionDays: days ?? "unlimited" }, { onFailed })
          }
        />
      }
    />
  );
}

const isStorageRetentionError = Schema.is(StorageRetentionError);

type ClearAllPreview = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly preview: StorageRetentionPreview | null;
  readonly error: string | null;
};

/**
 * Fork: Clear all past tool outputs on each selected machine, after a dry run in the dialog. It
 * makes the same call as the kitshn op `t3.storage_retention_run`.
 */
function ClearAllToolOutputsRow() {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const searchableSetting = useSearchableSetting();
  const { connectedEnvironments } = useSettingsScope();
  const machines = connectedEnvironments.filter(
    (environment) =>
      environment.serverConfig?.environment.capabilities.toolOutputRetention === true,
  );
  const permissions = useAtomValue(
    storageRetentionRunPermissionsAtom(
      environmentIdsKey(machines.map((environment) => environment.environmentId)),
    ),
  );
  const allowed = machines.filter((_, index) => permissions[index] === true);
  const preview = useAtomCommand(previewStorageRetention);
  const run = useAtomCommand(runStorageRetention);
  const [previews, setPreviews] = useState<ReadonlyArray<ClearAllPreview> | "loading" | null>(null);
  const [running, setRunning] = useState(false);
  // A preview that answers after its dialog closed, or after a newer one opened, is dropped.
  const request = useRef(0);
  const label = (environment: (typeof machines)[number]) =>
    settingsScopeEnvironmentLabel(environment, connectedEnvironments);
  const blockedText = (blocked: StorageRetentionBlock) =>
    blocked.organization === undefined
      ? gt`A managed policy keeps tool output: clearing it is turned off.`
      : gt`${{ organization: blocked.organization }} keeps tool output: clearing it is turned off.`;
  const failureText = async (result: Parameters<typeof atomCommandFailureMessage>[0]) => {
    const error = squashAtomCommandFailure(result);
    return isStorageRetentionError(error) && error.blocked !== undefined
      ? blockedText(error.blocked)
      : atomCommandFailureMessage(result, await getMessages());
  };

  const openDialog = async () => {
    const token = ++request.current;
    setPreviews("loading");
    const results = await Promise.all(
      allowed.map(async (environment): Promise<ClearAllPreview> => {
        const result = await preview({
          environmentId: environment.environmentId,
          input: { mode: "clear-all" },
        });
        return {
          environmentId: environment.environmentId,
          label: label(environment),
          preview: result._tag === "Success" ? result.value : null,
          error: result._tag === "Success" ? null : await failureText(result),
        };
      }),
    );
    if (request.current === token) setPreviews(results);
  };
  const closeDialog = () => {
    request.current += 1;
    setPreviews(null);
  };
  // Only machines with something to clear and no policy refusal run.
  const runnable = (entry: ClearAllPreview) =>
    entry.preview !== null &&
    entry.preview.outputs > 0 &&
    entry.preview.blockedReason === undefined;

  const clearAll = async () => {
    const targets = Array.isArray(previews) ? previews.filter(runnable) : [];
    closeDialog();
    setRunning(true);
    await Promise.all(
      targets.map(async (target) => {
        const result = await run({
          environmentId: target.environmentId,
          input: { mode: "clear-all", confirm: true },
        });
        const failure =
          result._tag === "Success"
            ? (result.value.toolOutputs?.failure ?? null)
            : isAtomCommandInterrupted(result)
              ? null
              : await failureText(result);
        if (failure !== null) {
          toastManager.add({
            type: "error",
            title: gt`Could not clear tool outputs on ${{ label: target.label }}`,
            description: failure,
          });
        } else if (result._tag === "Success") {
          const cleared = result.value.toolOutputs?.cleared ?? 0;
          toastManager.add({
            type: "success",
            title: gt`${plural(
              { count: cleared },
              {
                one: part`Cleared ${{ count: cleared.toLocaleString(locale) }} tool output on ${{ label: target.label }}`,
                other: part`Cleared ${{ count: cleared.toLocaleString(locale) }} tool outputs on ${{ label: target.label }}`,
              },
            )}`,
            description: gt`${{ size: formatBytes(Math.max(0, result.value.toolOutputs?.bytesRemoved ?? 0)) }} removed from the database. The file shrinks after compaction.`,
          });
        }
      }),
    ).finally(() => setRunning(false));
  };

  if (machines.length === 0) return null;
  const ready = Array.isArray(previews) ? previews : [];
  const anything = ready.some(runnable);
  return (
    <SettingsRow
      {...searchableSetting("tool-output-clear-all")}
      description={gt`Replace the output of every finished command and tool call with a short note now, whatever the ages above. Outputs of 200 characters or less, running work, messages and tool outcomes stay.`}
      control={
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={running || previews !== null || allowed.length === 0}
            onClick={() => void openDialog()}
          >
            {running ? gt`Clearing…` : gt`Clear all…`}
          </Button>
          <AlertDialog
            open={previews !== null}
            onOpenChange={(open) => {
              if (!open) closeDialog();
            }}
          >
            <AlertDialogPopup>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  <T>Clear all past tool outputs?</T>
                </AlertDialogTitle>
                <AlertDialogDescription>
                  <T>
                    Each finished command and tool call keeps a short note instead of its output.
                    This cannot be undone. Outputs of 200 characters or less, running turns,
                    messages and tool outcomes stay. The database file shrinks after compaction.
                  </T>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <div className="grid gap-2 px-6 text-sm">
                {previews === "loading" ? (
                  <p className="text-muted-foreground">
                    <T>Counting…</T>
                  </p>
                ) : (
                  ready.map((entry) => (
                    <div key={entry.environmentId} className="grid gap-0.5">
                      <span className="font-medium">{entry.label}</span>
                      {entry.preview?.blockedReason !== undefined ? (
                        <span className="text-destructive">
                          {entry.preview.blocked === undefined
                            ? entry.preview.blockedReason
                            : blockedText(entry.preview.blocked)}
                        </span>
                      ) : entry.preview?.outputs === 0 ? (
                        <span className="text-muted-foreground">
                          <T>Nothing to clear.</T>
                        </span>
                      ) : entry.preview ? (
                        <span className="text-muted-foreground">
                          {gt`${{ outputs: entry.preview.outputs.toLocaleString(locale) }} tool outputs from ${{ runs: entry.preview.finishedRuns.toLocaleString(locale) }} finished turns, about ${{ size: formatBytes(entry.preview.estimatedBytes) }}.`}
                          {entry.preview.activeRuns > 0
                            ? ` ${gt`${{ active: entry.preview.activeRuns.toLocaleString(locale) }} running turns keep theirs.`}`
                            : null}
                        </span>
                      ) : (
                        <span className="text-destructive">{entry.error ?? m(msg("Unknown"))}</span>
                      )}
                    </div>
                  ))
                )}
              </div>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline" />}>
                  <T>Cancel</T>
                </AlertDialogClose>
                <Button variant="destructive" disabled={!anything} onClick={() => void clearAll()}>
                  <T>Clear all</T>
                </Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
        </>
      }
    />
  );
}
