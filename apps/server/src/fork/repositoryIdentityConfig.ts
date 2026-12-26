import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

/** Which remote names a checkout's repository first. `origin` first only with `preferOriginRemote`. */
export type RemoteOrder = "upstream-first" | "origin-first";

export const PREFERRED_REMOTE_NAMES = {
  "upstream-first": ["upstream", "origin"],
  "origin-first": ["origin", "upstream"],
} as const satisfies Record<RemoteOrder, ReadonlyArray<string>>;

// The one file each repository's Git config includes, as its last read without a remote named it.
// Git names the file only while it reads, so the read after that is the first whose stamp, taken
// before Git starts, holds the file. A change during a read is then seen like any later change.
const includedFiles = new Map<string, string>();

/** The stamp of a repository's config file, followed by the one of the file it includes. */
export const stampConfig = Effect.fnUntraced(function* (
  statStamp: (fs: FileSystem.FileSystem, file: string) => Effect.Effect<string | undefined>,
  fileSystem: FileSystem.FileSystem,
  rootPath: string,
  gitDir: string,
) {
  const config = yield* statStamp(fileSystem, `${gitDir}/config`);
  const file = includedFiles.get(rootPath);
  if (config === undefined || file === undefined) return config;
  return `${config}|${file}=${yield* statStamp(fileSystem, file)}`;
});

/**
 * Whether `stamp` holds everything that `config`, as Git printed it, includes. No for more than
 * one include (a nested one also prints), `includeIf`, a relative path or a missing file.
 */
export function coversInclude(
  rootPath: string,
  config: string,
  stamp: string | undefined,
  home: string | undefined,
): boolean {
  const [line = "", ...others] = config.split("\n").filter((entry) => /^include/u.test(entry));
  const written = /^include\.path (.+)$/u.exec(line)?.[1] ?? "";
  const file = written.startsWith("~/") && home ? `${home}${written.slice(1)}` : written;
  if (others.length > 0 || !/^(?:\/|[a-z]:[\\/])/iu.test(file)) {
    includedFiles.delete(rootPath);
    return false;
  }
  includedFiles.set(rootPath, file);
  return stamp?.includes(`|${file}=File:`) === true;
}
