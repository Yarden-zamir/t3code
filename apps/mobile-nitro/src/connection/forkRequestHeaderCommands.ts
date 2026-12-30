import { makeAccessTokenStore } from "@t3tools/client-runtime/fork/accessToken";
import { createRequestHeaderCommands } from "@t3tools/client-runtime/fork/requestHeaderCommands";
import { createTokenReconnectCommand } from "@t3tools/client-runtime/fork/tokenReconnect";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { appAtomRegistry } from "../state/registry.ts";
import { connectionAtomRuntime } from "./runtime.ts";

const commands = createRequestHeaderCommands(connectionAtomRuntime, "nitro");
const reconnect = createTokenReconnectCommand(connectionAtomRuntime, "nitro");
const quiet = { reportFailure: false };

/** Fork: the saved request headers of `origin`, or null when they cannot be read. */
export async function readRequestHeaders(origin: string) {
  const result = await runAtomCommand(appAtomRegistry, commands.readRequestHeaders, origin, quiet);
  return result._tag === "Success" ? result.value : null;
}

/** Fork: the Cloudflare Access service token of one origin. */
export const accessTokenStore = makeAccessTokenStore({
  read: readRequestHeaders,
  save: async (origin, headers) =>
    (await runAtomCommand(appAtomRegistry, commands.saveRequestHeaders, { origin, headers }, quiet))
      ._tag === "Success",
});

export const moveRequestHeaders = (input: {
  readonly from: string;
  readonly to: string;
  readonly keepFrom: boolean;
}) => runAtomCommand(appAtomRegistry, commands.moveRequestHeaders, input, quiet);

/** Fork: connects with the changed token. A machine that is switched off stays off. */
export const reconnectWithToken = (environmentId: EnvironmentId): void =>
  void runAtomCommand(appAtomRegistry, reconnect, environmentId);
