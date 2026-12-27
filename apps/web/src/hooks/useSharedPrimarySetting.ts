import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { getMessages, msg } from "gt-react";
import { create } from "zustand";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../state/environments";
import { shareMachineMapSettings } from "../state/machineMap";
import { primaryServerConfigAtom, serverEnvironment } from "../state/server";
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

/** Resolves when the client shows `value`. An answer can arrive before the update it announces. */
function whenShown(environmentId: EnvironmentId, key: SharedKey, value: Value) {
  const { promise, resolve } = Promise.withResolvers<void>();
  const expected = JSON.stringify(value);
  const stop = appAtomRegistry.subscribe(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) => JSON.stringify(settings?.[key]) === expected && resolve(),
  );
  const giveUp = setTimeout(resolve, 3_000);
  return {
    promise,
    [Symbol.dispose]: () => {
      stop();
      clearTimeout(giveUp);
    },
  };
}

async function save(environmentId: EnvironmentId, key: SharedKey, value: Value) {
  using shown = whenShown(environmentId, key, value);
  const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
    environmentId,
    input: { patch: { [key]: value } },
  });
  if (result._tag === "Success") {
    await shown.promise;
    void runAtomCommand(appAtomRegistry, shareMachineMapSettings, {
      environmentId,
      input: { server: [key], client: {} },
    });
  } else if (!isAtomCommandInterrupted(result)) {
    void showFailure(key, squashAtomCommandFailure(result));
  }
}

async function showFailure(key: SharedKey, error: unknown) {
  const m = await getMessages();
  toastManager.add({
    type: "error",
    title: m(FAILED_TITLES[key]),
    description:
      error instanceof Error ? error.message : m(msg("Try reconnecting and saving again.")),
  });
}

const queues = new Map<string, (edit: SettingEdit<Value>) => void>();

// One queue per server and setting, so that every open editor sees and continues the same edits.
function queueOf(environmentId: EnvironmentId, key: SharedKey) {
  const id = `${environmentId}:${key}`;
  const queue =
    queues.get(id) ??
    createEditQueue<Value>({
      read: () =>
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.[key] ?? null,
      save: (value) => save(environmentId, key, value),
      publish: (waiting) => useWaitingEdits.setState({ [id]: waiting }),
    });
  queues.set(id, queue);
  return queue;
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
      if (canEdit) queueOf(environmentId, key)(edit as unknown as SettingEdit<Value>);
    },
  };
}
