import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import type * as Path from "effect/Path";

/** Which remote names a checkout's repository first. `origin` first only with `preferOriginRemote`. */
export type RemoteOrder = "upstream-first" | "origin-first";

export const PREFERRED_REMOTE_NAMES = {
  "upstream-first": ["upstream", "origin"],
  "origin-first": ["origin", "upstream"],
} as const satisfies Record<RemoteOrder, ReadonlyArray<string>>;

/** What Git said about a repository. `identity` is null for one without a usable remote. */
export interface Answer {
  readonly identity: unknown;
  readonly stamp: string | undefined;
  /** The `include` and `remote` lines that Git printed for a miss. */
  readonly config?: string | undefined;
  /** The included file that `stamp` holds next to the repository's own files. */
  readonly include?: string | undefined;
}

/**
 * The one file that `config` includes, when it is written in the simple way. Everything else gives
 * undefined, and T3 then asks Git again every minute: several includes (a nested one also prints),
 * `includeIf`, a relative path, a `..`, which Git follows through links, or a line break.
 */
function onlyInclude(
  config: string,
  home: string | undefined,
  isAbsolute: (file: string) => boolean,
): string | undefined {
  const lines = config.replace(/\n$/u, "").split("\n");
  const [include = "", ...others] = lines.filter((line) => !line.startsWith("remote."));
  const written = /^include\.path (.+)$/u.exec(include)?.[1] ?? "";
  const file = written.startsWith("~/") && home ? `${home}${written.slice(1)}` : written;
  const simple = others.length === 0 && isAbsolute(file) && !file.split(/[\\/]/u).includes("..");
  return simple ? file : undefined;
}

/** Lets a miss hold until the one file that the repository's Git config includes changes. */
export const watchInclude = (
  statStamp: (file: string) => Effect.Effect<string | undefined>,
  path: Pick<Path.Path, "isAbsolute">,
) => {
  // HOME, XDG_CONFIG_HOME and GIT_CONFIG_* cannot change while the server runs: startup fills in
  // HOME before any service exists, and later refreshes write only LOGIN_SHELL_ENV_NAMES.
  const includeOf = (miss: Answer) =>
    onlyInclude(miss.config ?? "", process.env.HOME, path.isAbsolute);

  /** The stamp of the repository's own files with that of the included file, if both exist. */
  const stamp = Effect.fnUntraced(function* (
    own: Effect.Effect<string | undefined>,
    include: string | undefined,
  ) {
    const files = yield* own;
    if (files === undefined || include === undefined) return files;
    const included = yield* statStamp(include);
    return included?.startsWith("File:") ? `${files}|${included}` : undefined;
  });

  /**
   * Git names the included file only while it reads. A second read then starts with that file in
   * its stamp, so a change during it is seen like any later change.
   */
  const read =
    <A extends Answer, E, R>(readGit: (stamp: string | undefined) => Effect.Effect<A, E, R>) =>
    (own: Effect.Effect<string | undefined>) =>
      Effect.gen(function* () {
        const first = yield* Effect.flatMap(own, readGit);
        if (first.identity !== null) return first;
        const include = includeOf(first);
        const watched = include === undefined ? undefined : yield* stamp(own, include);
        if (include === undefined || watched === undefined) return first;
        const second = yield* readGit(watched);
        if (second.identity !== null) return second;
        return includeOf(second) === include
          ? { ...second, stamp: watched, include }
          : { ...second, stamp: undefined };
      });

  /** Whether nothing that the answer was read from has changed. */
  const holds = (answer: Answer, own: Effect.Effect<string | undefined>) =>
    Effect.map(stamp(own, answer.include), (current) => current === answer.stamp);

  return { holds, read };
};

/** Off in tests that wait for less than a period: the turn depends on their random folder. */
export const ExpireInTurns = Context.Reference<boolean>(
  "t3/fork/repositoryIdentity/ExpireInTurns",
  {
    defaultValue: () => true,
  },
);

/**
 * Life of an answer, up to the turn that its key has in every period, so one sweep's entries spread.
 * After every cold fill (a start, a long sleep) that costs one extra read. A turn is never skipped,
 * however soon: folders of one repository would expire minutes apart and disagree. */
export const makeTurns = (period: Duration.Duration) =>
  Effect.map(Effect.all([Clock.Clock, ExpireInTurns]), ([clock, inTurns]) => (key: unknown) => {
    const length = Duration.toMillis(period);
    const sinceTurn = (clock.currentTimeMillisUnsafe() + Math.abs(Hash.hash(key))) % length;
    return inTurns ? Duration.millis(length - sinceTurn) : period;
  });

/** One cache per remote order, so turning the setting on or off never reads a stale identity. */
export const makeCachePerOrder = <Key, A, E, R>(
  lookup: (key: Key, order: RemoteOrder) => Effect.Effect<A, E, R>,
  options: Pick<Parameters<typeof Cache.makeWith<Key, A, E, R>>[1], "capacity" | "timeToLive">,
) => {
  const make = (order: RemoteOrder) => Cache.makeWith((key: Key) => lookup(key, order), options);
  return Effect.all({
    "upstream-first": make("upstream-first"),
    "origin-first": make("origin-first"),
  });
};
