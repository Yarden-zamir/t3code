import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { msg, useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { toastManager } from "../components/ui/toast";
import { useShareServerSettingsToMachineMap } from "../machineMap/shareSettings";
import { usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerConfigAtom, serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { usePrimarySettings } from "./useSettings";

/**
 * Fork: edits a setting that each write replaces whole, on the primary server, and shares it
 * through the machine map. Quick edits build on each other, not on the value that the server still
 * shows. Edits from two devices at the same moment keep only the last one.
 */
export function useSharedPrimarySetting<Key extends "sidebarTabs" | "upNextRules">(
  key: Key,
  failedTitle: string,
) {
  type Value = ServerSettings[Key];
  const saved = usePrimarySettings((settings) => settings[key]);
  const environmentId = usePrimaryEnvironmentId();
  const isLoaded = useAtomValue(primaryServerConfigAtom) !== null;
  const mayWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const persist = useAtomCommand(serverEnvironment.updateSettings, {
    label: `${key} update`,
    reportFailure: false,
  });
  const share = useShareServerSettingsToMachineMap();
  const m = useMessages();
  const savedRef = useRef(saved);
  const pendingRef = useRef<Value | null>(null);
  const writesRef = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the edits that no render shows in step with the server
  useEffect(() => {
    savedRef.current = saved;
    // While a write is under way, `saved` can still be the echo of the one before it.
    if (writesRef.current === 0) pendingRef.current = null;
  }, [saved]);
  const canEdit = environmentId !== null && isLoaded && mayWrite;
  const update = (change: (current: Value) => Value) => {
    if (environmentId === null || !canEdit) return;
    const current = pendingRef.current ?? savedRef.current;
    const next = change(current);
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    pendingRef.current = next;
    writesRef.current += 1;
    void persist({ environmentId, input: { patch: { [key]: next } } }).then((result) => {
      writesRef.current -= 1;
      if (result._tag === "Success") return share(environmentId, [key]);
      // An edit made on top of the one that failed stays: its own save reports its own result.
      if (pendingRef.current === next) pendingRef.current = null;
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: failedTitle,
        description:
          error instanceof Error ? error.message : m(msg("Try reconnecting and saving again.")),
      });
    });
  };
  return { saved, canEdit, update };
}
