import * as Effect from "effect/Effect";
import type * as Path from "effect/Path";

/** Which remote names a checkout's repository first. `origin` first only with `preferOriginRemote`. */
export type RemoteOrder = "upstream-first" | "origin-first";

export const PREFERRED_REMOTE_NAMES = {
  "upstream-first": ["upstream", "origin"],
  "origin-first": ["origin", "upstream"],
} as const satisfies Record<RemoteOrder, ReadonlyArray<string>>;

/** What a read of a repository's remotes needs from its resolver. */
export type RemoteReader = { readonly order: RemoteOrder } & ReturnType<typeof makeIncludedFiles>;

/**
 * The one file each repository's Git config includes, as its last read without a remote named it.
 * Git names the file only while it reads, so the next read is the first whose stamp, taken before
 * Git starts, holds it. A change during a read is then seen like any later change.
 */
export const makeIncludedFiles = (
  statStamp: (file: string) => Effect.Effect<string | undefined>,
  path: Path.Path,
) => {
  const files = new Map<string, string>();

  /** The stamp of a repository's config file, followed by the one of the file it includes. */
  const stampConfig = Effect.fnUntraced(function* (rootPath: string, gitDir: string) {
    const config = yield* statStamp(path.join(gitDir, "config"));
    const file = files.get(rootPath);
    if (config === undefined || file === undefined) return config;
    return `${config}|${file}=${yield* statStamp(file)}`;
  });

  /**
   * Whether `stamp` holds all that `config`, as Git printed it, includes. No for several includes
   * (a nested one also prints), `includeIf`, a relative path, a line break or a missing file.
   */
  const covers = (
    rootPath: string,
    config: string,
    stamp: string | undefined,
    includeLine: RegExp,
  ): boolean => {
    const lines = config.split("\n").filter((line) => line !== "");
    const [include, ...others] = lines.filter((line) => includeLine.test(line));
    const written = /^include\.path (.+)$/u.exec(include ?? "")?.[1] ?? "";
    // HOME, XDG_CONFIG_HOME and GIT_CONFIG_* cannot change while the server runs: startup fills in
    // HOME before any service exists, and later refreshes write only LOGIN_SHELL_ENV_NAMES.
    const home = process.env.HOME;
    const file = written.startsWith("~/") && home ? path.join(home, written.slice(2)) : written;
    const wholeLines = lines.every((line) => includeLine.test(line) || line.startsWith("remote."));
    if (others.length > 0 || !wholeLines || !path.isAbsolute(file)) {
      files.delete(rootPath);
      return include === undefined;
    }
    files.set(rootPath, file);
    return stamp?.includes(`|${file}=File:`) === true;
  };

  return { stampConfig, covers };
};
