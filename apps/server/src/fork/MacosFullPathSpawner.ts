// oxlint-disable effecttsgo/node-builtin-import -- This is the spawn callback of Effect's Node spawner.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";

const PROGRAMS = new Set(["git", "gh", "ps", "lsof"]);
const APPLE_GIT_SHIM = "/usr/bin/git";
// `.`, `..` and control characters: what they name is left to the kernel. Entries behind the
// folder that decides are never searched, so only those before it count.
const UNUSUAL_ENTRY = /(?:^|\/)\.\.?(?:\/|$)|\p{Cc}/u;

/** The file that a bare `program` starts, or undefined where only the real start can tell. */
export function fullPath(program: string, pathValue: string | undefined): string | undefined {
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

const start = (
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.SpawnOptions,
) => {
  const file =
    PROGRAMS.has(command) && !options.shell
      ? fullPath(command, (options.env ?? process.env).PATH)
      : undefined;
  if (file !== undefined) {
    try {
      // The kernel gets the same path and argv[0] as when libuv finds the file on PATH.
      const child = NodeChildProcess.spawn(file, args, { ...options, argv0: command });
      if (child.pid !== undefined) return child;
      child.once("error", () => {});
      // Its pipes would stay open until that error, and the retry could run out of descriptors.
      for (const stream of child.stdio ?? []) stream?.destroy();
    } catch {}
    // No process exists, for example for a script without its interpreter: the bare name goes on
    // to later folders, or reports the error.
  }
  return NodeChildProcess.spawn(command, args, options);
};

/**
 * macOS starts a short-lived process for each PATH folder without the program, and each one
 * inherits the server's open files. Starting the file itself skips them; the child keeps its PATH.
 */
export const layer = NodeChildProcessSpawner.layerWithSpawn(
  (command, args, options, halfOpen: ReadonlyArray<number> = []) => {
    const child = start(command, args, options);
    // As Effect's own callback does; the type of `layerWithSpawn` leaves the argument out.
    for (const fd of halfOpen) {
      const stream = child.stdio[fd];
      if (stream && "allowHalfOpen" in stream) stream.allowHalfOpen = true;
    }
    return child;
  },
);
