import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Hash from "effect/Hash";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";

/** Which remote names a checkout's repository first. `origin` first only with `preferOriginRemote`. */
export type RemoteOrder = "upstream-first" | "origin-first";

export const PREFERRED_REMOTE_NAMES = {
  "upstream-first": ["upstream", "origin"],
  "origin-first": ["origin", "upstream"],
} as const satisfies Record<RemoteOrder, ReadonlyArray<string>>;

/** A repository without a usable remote, as the identity cache keeps it. */
export interface Miss {
  readonly stamp: string | undefined;
  /** The `include` and `remote` lines that Git printed. */
  readonly config?: string;
  /** The included file that `stamp` holds next to the repository's own files. */
  readonly include?: string;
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
export const watchInclude = <M extends Miss>(
  MissClass: new (fields: Miss) => M,
  statStamp: (file: string) => Effect.Effect<string | undefined>,
  path: Pick<Path.Path, "isAbsolute">,
) => {
  // HOME, XDG_CONFIG_HOME and GIT_CONFIG_* cannot change while the server runs: startup fills in
  // HOME before any service exists, and later refreshes write only LOGIN_SHELL_ENV_NAMES.
  const includeOf = (miss: Miss) =>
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
    <A, E, R>(readGit: (stamp: string | undefined) => Effect.Effect<A | M, E, R>) =>
    (own: Effect.Effect<string | undefined>) =>
      Effect.gen(function* () {
        const first = yield* Effect.flatMap(own, readGit);
        if (!(first instanceof MissClass)) return first;
        const include = includeOf(first);
        const watched = include === undefined ? undefined : yield* stamp(own, include);
        if (include === undefined || watched === undefined)
          return new MissClass({ stamp: first.stamp });
        const second = yield* readGit(watched);
        if (!(second instanceof MissClass)) return second;
        return new MissClass(
          includeOf(second) === include ? { stamp: watched, include } : { stamp: undefined },
        );
      });

  /** Whether nothing that the miss was read from has changed. */
  const holds = (miss: Miss, own: Effect.Effect<string | undefined>) =>
    Effect.map(stamp(own, miss.include), (current) => current === miss.stamp);

  return { holds, read };
};

const KEPT_FOLDERS = 512;

/**
 * Lets the lookup of an expired identity use Git's last answers about the remotes while the text
 * of all config that Git read for them is the same. Whatever is not certain asks Git again.
 */
export const keepAnswers = Effect.fnUntraced(function* (
  runner: ProcessRunner.ProcessRunner["Service"],
  env: NodeJS.ProcessEnv,
  sharedConfigFiles: Effect.Effect<ReadonlyArray<string> | undefined>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  type Answers = ReadonlyMap<string, ProcessRunner.ProcessRunOutput>;
  const kept = new Map<string, { readonly source: string; readonly answers: Answers }>();

  // The config outside any repository, with every included file. The folders of one sweep share
  // it. An `includeIf` can read another file in each repository.
  const machine = yield* Cache.make({
    capacity: 1,
    timeToLive: "1 second",
    lookup: (_: "config") =>
      Effect.map(
        runner.run({ command: "git", args: ["--git-dir=/dev/null", "config", "--list"], env }),
        ({ code, stdout }) => (code === 0 && !/^includeif\./imu.test(stdout) ? stdout : undefined),
      ),
  });

  const sourceOf = Effect.fnUntraced(
    function* (rootPath: string) {
      // Undefined for a relative global config file, which Git reads from each repository.
      const shared = (yield* sharedConfigFiles) && (yield* Cache.get(machine, "config"));
      const read = (file: string) => Effect.orElseSucceed(fs.readFileString(file), () => "");
      const dotGit = path.join(rootPath, ".git");
      // The `.git` file of a linked worktree names its folder, and `commondir` there the main one.
      const link = (yield* read(dotGit)).slice("gitdir: ".length).trimEnd();
      const gitDir = link ? path.resolve(rootPath, link) : dotGit;
      const common = path.resolve(gitDir, (yield* read(path.join(gitDir, "commondir"))).trimEnd());
      const config = yield* fs.readFileString(path.join(common, "config"));
      const own = `${config}\0${yield* read(path.join(gitDir, "config.worktree"))}`;
      return shared === undefined || /\[\s*include/iu.test(own) ? undefined : `${shared}\0${own}`;
    },
    Effect.orElseSucceed(() => undefined),
  );

  const read =
    (rootPath: string) =>
    <A extends object, E, R>(lookup: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        // Read before Git starts, so a change in between shows at the next lookup.
        const source = yield* sourceOf(rootPath);
        const last = kept.get(rootPath);
        const known = last?.source === source ? last?.answers : undefined;
        const answers = new Map(known);
        const run: ProcessRunner.ProcessRunner["Service"]["run"] = (input) => {
          const key = input.args.join("\0");
          const answer = known?.get(key);
          if (answer || input.command !== "git")
            return answer ? Effect.succeed(answer) : runner.run(input);
          return Effect.tap(runner.run(input), (result) =>
            Effect.sync(() => answers.set(key, result)),
          );
        };
        const result = yield* Effect.provideService(lookup, ProcessRunner.ProcessRunner, { run });
        kept.delete(rootPath);
        // T3 asks for the version when the answer depends on it, and no file shows a new Git.
        const usable = [...answers].every(
          ([key, { code }]) => code === 0 && !key.endsWith("version"),
        );
        // A miss has no root and keeps its own rules.
        if (source === undefined || !usable || !("rootPath" in result)) return result;
        const [oldest] = kept.size < KEPT_FOLDERS ? [] : kept.keys();
        if (oldest !== undefined) kept.delete(oldest);
        kept.set(rootPath, { source, answers });
        return result;
      });

  /** A refresh asks Git, whatever the files say. */
  return { read, forget: (rootPath: string) => kept.delete(rootPath) };
});

/**
 * How long an answer may live, at most `period`. Each key has its own turn in every period, so
 * entries that one sweep filled together do not expire together again.
 */
export const makeTurns = (period: Duration.Duration) =>
  Effect.map(Clock.Clock, (clock) => (key: unknown) => {
    const length = Duration.toMillis(period);
    const untilTurn =
      length - ((clock.currentTimeMillisUnsafe() + Math.abs(Hash.hash(key))) % length);
    // A turn that comes too soon would read a new answer again at once.
    return Duration.millis(untilTurn < length / 3 ? untilTurn + length / 3 : untilTurn);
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
