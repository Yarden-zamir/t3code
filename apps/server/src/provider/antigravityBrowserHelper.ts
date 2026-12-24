import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { ANTIGRAVITY_BROWSER_HELPER_COMMAND } from "./antigravityBrowserHelperMain.ts";

/**
 * Fork: the arguments that make T3's own runtime act as the browser helper; the URL follows them.
 * Node and Electron run `source`. A packaged executable has no `-e`, so it runs its subcommand.
 */
export const browserHelperArguments = (source: string) =>
  Effect.map(HostProcess.IsExecutable, (packaged) =>
    packaged ? [ANTIGRAVITY_BROWSER_HELPER_COMMAND] : ["-e", source, "--"],
  );
