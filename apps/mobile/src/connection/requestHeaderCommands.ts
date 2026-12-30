/** Fork: the request header commands of client-runtime, bound to this app's runtime. */
import { createRequestHeaderCommands } from "@t3tools/client-runtime/fork/requestHeaderCommands";

import { connectionAtomRuntime } from "./runtime";

export const { readRequestHeaders, saveRequestHeaders, moveRequestHeaders } =
  createRequestHeaderCommands(connectionAtomRuntime, "mobile");
