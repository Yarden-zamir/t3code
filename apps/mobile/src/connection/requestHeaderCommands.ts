/** Fork: the request header commands of client-runtime, bound to this app's runtime. */
import { createInvitePairingCommand } from "@t3tools/client-runtime/fork/invitePairing";
import { createTokenReconnectCommand } from "@t3tools/client-runtime/fork/tokenReconnect";
import { createRequestHeaderCommands } from "@t3tools/client-runtime/fork/requestHeaderCommands";

import { readAppTokenState } from "./forkAppTokenState";
import { connectionAtomRuntime } from "./runtime";

export const { readRequestHeaders, saveRequestHeaders, moveRequestHeaders } =
  createRequestHeaderCommands(connectionAtomRuntime, "mobile");

export const pairInvitedMachine = createInvitePairingCommand(
  connectionAtomRuntime,
  "mobile",
  () => readAppTokenState().appTokenRemovedOrigins ?? [],
);

export const reconnectWithToken = createTokenReconnectCommand(connectionAtomRuntime, "mobile");
