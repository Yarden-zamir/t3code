import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MachineMapShareSettingsInput } from "@t3tools/contracts/machineMapClient";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { shareMachineMapSettings } from "../state/machineMap";
import { rememberAppliedClientSettings } from "./appliedClientSettings";

/**
 * Fork, MM-411: hands saved values to the server at once, so a closed app loses nothing. The
 * server tries until kitshn has them (`KitshnSettingsSync.share`).
 */
export async function shareSavedSettings(
  environmentId: EnvironmentId,
  input: MachineMapShareSettingsInput,
): Promise<void> {
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the client settings scope, not an RPC client.
  if (input.server.length === 0 && Object.keys(input.client).length === 0) return;
  const result = await runAtomCommand(
    appAtomRegistry,
    shareMachineMapSettings,
    { environmentId, input },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the client settings scope, not an RPC client.
    if (result.value.shared) rememberAppliedClientSettings(input.client);
    return;
  }
  // The save itself worked, so without this, nobody learns that the other machines miss it.
  const m = await getMessages();
  toastManager.add({
    type: "warning",
    title: m(msg("Not shared with your other machines")),
    description: m(
      msg("The setting is saved, but the server did not answer. Save it again to share it."),
    ),
  });
}
