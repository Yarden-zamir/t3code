// oxlint-disable effecttsgo/node-builtin-import -- The lookup must see the files just before the spawn, as libuv does on the same thread.
import * as NodeFS from "node:fs";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { childPath } from "../process/NonBlockingSpawner.ts";

// Only programs that ignore the folder in argv[0], which a full path changes.
const PROGRAMS = new Set(["git", "gh", "ps", "lsof"]);
const APPLE_GIT_SHIM = "/usr/bin/git";
// `.`, `..` and control characters: what they name is left to the kernel. Entries behind the
// folder that decides are never searched, so only those before it count.
const UNUSUAL_ENTRY = /(?:^|\/)\.\.?(?:\/|$)|\p{Cc}/u;

/** The file that a bare `program` starts, or undefined where only the real start can tell. */
function fullPath(program: string, pathValue: string | undefined): string | undefined {
  const entries = pathValue?.split(":") ?? [];
  try {
    for (const entry of entries) {
      if (!entry.startsWith("/") || UNUSUAL_ENTRY.test(entry)) return;
      const file = `${entry}/${program}`;
      if (NodeFS.lstatSync(file, { throwIfNoEntry: false }) === undefined) continue;
      if (!NodeFS.statSync(file).isFile()) return;
      NodeFS.accessSync(file, NodeFS.constants.X_OK);
      // Without developer tools the shim opens an install dialog; `resolveSpawnCommand` owns it.
      if (program === "git" && NodeFS.realpathSync.native(file) === APPLE_GIT_SHIM) return;
      return file;
    }
  } catch {}
  return;
}

const make = Effect.gen(function* () {
  const native = yield* ChildProcessSpawner.ChildProcessSpawner;
  if ((yield* HostProcess.Platform) !== "darwin") return native;
  return ChildProcessSpawner.make((command) => {
    if (command._tag !== "StandardCommand" || command.options.shell) return native.spawn(command);
    if (!PROGRAMS.has(command.command)) return native.spawn(command);
    const file = fullPath(command.command, childPath(command.options));
    if (file === undefined) return native.spawn(command);
    return native.spawn(ChildProcess.make(file, command.args, command.options)).pipe(
      // Nothing started, for example a script without its interpreter: the bare name goes on to
      // later folders, and otherwise reports the same error as without this layer.
      Effect.catchIf(
        (error) => error.reason.method === "spawn",
        () => native.spawn(command),
      ),
    );
  });
});

/**
 * macOS starts a short-lived process for each PATH folder without the program, and each one
 * inherits the server's open files. Starting the file itself skips them; the child keeps its PATH.
 */
export const layer = Layer.effect(ChildProcessSpawner.ChildProcessSpawner, make);
