import { useAtomValue } from "@effect/atom-react";
import { savedSettingsToShare } from "@t3tools/client-runtime/fork/sharedClientSettings";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { getMessages, msg } from "gt-react";
import { create } from "zustand";

import { connectionAtomRuntime } from "../connection/runtime";
import { toastManager } from "../components/ui/toast";
import { shareSavedSettings } from "../machineMap/shareSavedSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../state/environments";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import {
  primaryServerConfigAtom,
  primaryServerSettingsAtom,
  serverEnvironment,
} from "../state/server";
import { useEnvironmentScope } from "../state/session";
import {
  createEditQueue,
  type SettingEdit,
  type WaitingEdits,
  withWaitingEdits,
} from "./settingEditQueue";
import { usePrimarySettings } from "./useSettings";

type SharedKey = "sidebarTabs" | "upNextRules";
type Value = ServerSettings[SharedKey];

const FAILED_TITLES: Record<SharedKey, string> = {
  sidebarTabs: msg("Tabs not saved"),
  upNextRules: msg("Rules not saved"),
};

const useWaitingEdits = create<Record<string, WaitingEdits<Value>>>(() => ({}));

const readSettings = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:read-settings",
  tag: WS_METHODS.serverGetSettings,
});

const ANSWER_WITHIN_MS = 10_000;

/** Interrupted by its time limit, so that the server can go on with the next write. */
const inTime = () => ({ signal: AbortSignal.timeout(ANSWER_WITHIN_MS) });

async function save(environmentId: EnvironmentId, key: SharedKey, value: Value) {
  const patch = { environmentId, input: { patch: { [key]: value } } };
  const options = inTime();
  const { updateSettings } = serverEnvironment;
  const result = await runAtomCommand(appAtomRegistry, updateSettings, patch, options);
  if (result._tag === "Success") {
    void shareSavedSettings(environmentId, savedSettingsToShare(result.value, [key]));
    return { value: result.value[key], isConfirmed: true };
  }
  if (!options.signal.aborted && !isAtomCommandOutcomeUnknown(result)) {
    if (!isAtomCommandInterrupted(result)) void showFailure(key, squashAtomCommandFailure(result));
    return { value: null, isConfirmed: true };
  }
  void showFailure(key, null);
  const read = { environmentId, input: {} };
  const settings = await runAtomCommand(appAtomRegistry, readSettings, read, inTime());
  return { value: settings._tag === "Success" ? settings.value[key] : null, isConfirmed: false };
}

/** `error` is null when the server did not answer. */
async function showFailure(key: SharedKey, error: unknown) {
  const m = await getMessages();
  toastManager.add({
    type: "error",
    title: error === null ? m(msg("No answer from the server")) : m(FAILED_TITLES[key]),
    description:
      error === null
        ? m(msg("Your last changes may not be saved. Check them here."))
        : error instanceof Error
          ? error.message
          : m(msg("Try reconnecting and saving again.")),
  });
}

const queues = new Map<string, ReturnType<typeof createEditQueue<Value>>>();

// One queue per server and setting, so that every open editor sees and continues the same edits.
function queueOf(environmentId: EnvironmentId, key: SharedKey) {
  const id = `${environmentId}:${key}`;
  const known = queues.get(id);
  if (known !== undefined) return known;
  const settings = serverEnvironment.settingsValueAtom(environmentId);
  const queue = createEditQueue<Value>({
    read: () => appAtomRegistry.get(settings)?.[key] ?? null,
    save: (value) => save(environmentId, key, value),
    publish: (waiting) => useWaitingEdits.setState({ [id]: waiting }),
  });
  appAtomRegistry.subscribe(settings, queue.follow);
  queues.set(id, queue);
  return queue;
}

/** The value of `useSharedPrimarySetting` outside React, also with the edits that wait. */
export function readSharedPrimarySetting<Key extends SharedKey>(key: Key): ServerSettings[Key] {
  const environmentId = appAtomRegistry.get(primaryEnvironmentIdAtom);
  // The queue of a key holds only values of that key.
  const waiting = useWaitingEdits.getState()[`${environmentId}:${key}`] as
    | WaitingEdits<ServerSettings[Key]>
    | undefined;
  return withWaitingEdits(appAtomRegistry.get(primaryServerSettingsAtom)[key], waiting);
}

export function subscribeSharedPrimarySetting(key: SharedKey, run: () => void): () => void {
  let value = readSharedPrimarySetting(key);
  const check = () => {
    const next = readSharedPrimarySetting(key);
    if (next === value) return;
    value = next;
    run();
  };
  const stops = [
    useWaitingEdits.subscribe(check),
    appAtomRegistry.subscribe(primaryServerSettingsAtom, check),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

/**
 * Fork: a setting that is saved whole, on the primary server, and shared through the machine map.
 * `value` already shows the edits that wait. An edit must be pure: it runs again on the newest value.
 */
export function useSharedPrimarySetting<Key extends SharedKey>(key: Key) {
  type Setting = ServerSettings[Key];
  const saved = usePrimarySettings((settings) => settings[key]);
  const environmentId = usePrimaryEnvironmentId();
  const isLoaded = useAtomValue(primaryServerConfigAtom) !== null;
  const mayWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // The queue of a key holds only values of that key.
  const waiting = useWaitingEdits((state) => state[`${environmentId}:${key}`]) as
    | WaitingEdits<Setting>
    | undefined;
  const canEdit = environmentId !== null && isLoaded && mayWrite;
  return {
    value: withWaitingEdits(saved, waiting),
    canEdit,
    edit: (edit: SettingEdit<Setting>) => {
      if (canEdit) queueOf(environmentId, key).edit(edit as unknown as SettingEdit<Value>);
    },
  };
}
