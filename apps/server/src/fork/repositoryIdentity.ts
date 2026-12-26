import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Digest from "effect/crypto/Digest";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import type * as ServerSettings from "../serverSettings.ts";

const KEPT_FOLDERS = 512;
const KEPT_FOR = Duration.toMillis("1 hour");
const MAX_CONFIG_BYTES = 256 * 1024;
// Any other inherited GIT_ variable can name another repository or other configuration.
const HARMLESS_GIT_VARIABLE =
  /^GIT_(?:(?:SEQUENCE_)?EDITOR|PAGER|ASKPASS|SSH(?:_\w+)?|TERMINAL_PROMPT|OPTIONAL_LOCKS|(?:AUTHOR|COMMITTER)_\w+)$/u;

const Refreshing = Context.Reference<boolean>("t3/fork/repositoryIdentity/Refreshing", {
  defaultValue: () => false,
});

interface KeptReads {
  readonly snapshot: string;
  readonly readAt: number;
  /** The snapshot has every file the config includes. */
  complete: boolean;
  readonly outputs: Map<string, ProcessRunner.ProcessRunOutput>;
}

/** A settings read that fails keeps upstream's order. */
export const preferOriginRemote = (settings: ServerSettings.ServerSettingsService["Service"]) =>
  settings.getSettings.pipe(
    Effect.map((current) => current.preferOriginRemote),
    Effect.orElseSucceed(() => false),
  );

/**
 * Fork: the identity resolver, whose expired entries reuse Git's last answers for up to an hour
 * while the config files of an ordinary checkout are unchanged. Anything else runs Git.
 */
export const make = Effect.fn("repositoryIdentity.make")(function* (
  options: RepositoryIdentityResolver.RepositoryIdentityResolverOptions = {},
) {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const environment = yield* HostProcess.Environment;
  const isOrdinaryEnvironment = () =>
    Object.keys(environment).every(
      (name) => !/^GIT_/iu.test(name) || HARMLESS_GIT_VARIABLE.test(name),
    );
  const kept = new Map<string, KeptReads>();
  // Learned from Git's answers. A snapshot from before an include was known is not reused.
  const includedFiles = new Set<string>();

  const sharedConfigFiles = yield* Effect.cached(
    Effect.forEach(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"], (name) =>
      processRunner.run({ command: "git", args: ["var", name] }),
    ).pipe(
      Effect.map((outputs) => {
        const files = outputs.flatMap(({ stdout }) => stdout.split("\n").filter(Boolean));
        // Exits 1 when the source is disabled.
        const named = outputs.every(({ code }) => code === 0 || code === 1);
        return named && files.every((file) => path.isAbsolute(file)) ? files : undefined;
      }),
      Effect.orElseSucceed(() => undefined),
    ),
  );

  const isPlainPath = (target: string) =>
    Effect.map(fileSystem.realPath(target), (real) => real === target);

  /** The contents of every config file Git reads in `folder`, or undefined when that is unclear. */
  const readSnapshot = Effect.fnUntraced(
    function* (folder: string) {
      const shared = yield* sharedConfigFiles;
      const dotGit = path.join(folder, ".git");
      if (shared === undefined || !(yield* isPlainPath(dotGit))) return undefined;
      let gitDir = dotGit;
      let commonDir = dotGit;
      if ((yield* fileSystem.stat(dotGit)).type === "File") {
        const target = /^gitdir: ([^\n]+)\n$/u.exec(yield* fileSystem.readFileString(dotGit))?.[1];
        if (target === undefined) return undefined;
        gitDir = path.resolve(folder, target);
        // Only a linked worktree has this file; a submodule fails here.
        const common = yield* fileSystem.readFileString(path.join(gitDir, "commondir"));
        commonDir = path.resolve(gitDir, common.replace(/\n$/u, ""));
        if (!(yield* isPlainPath(gitDir)) || !(yield* isPlainPath(commonDir))) return undefined;
      }
      const lines: Array<string> = [];
      for (const file of [
        path.join(commonDir, "config"),
        path.join(gitDir, "config.worktree"),
        ...shared,
        ...includedFiles,
      ]) {
        const info = yield* fileSystem
          .stat(file)
          .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
        if (info !== null && (info.type !== "File" || info.size > MAX_CONFIG_BYTES)) {
          return undefined;
        }
        const contents =
          info && (yield* digest.digest(Digest.sha256, yield* fileSystem.readFile(file)));
        lines.push(`${file}\0${contents ? Hex.encode(contents) : "missing"}`);
      }
      return lines.join("\n");
    },
    Effect.orElseSucceed(() => undefined),
  );

  /** Files that the config named in `include.path`, or undefined when one is unclear. */
  const includesOf = (config: string) => {
    const files: Array<string> = [];
    for (const line of config.split("\n").filter(Boolean)) {
      if (line.startsWith("remote.")) continue;
      const target = /^include\.path (.+)$/u.exec(line)?.[1];
      const file =
        target?.startsWith("~/") && environment.HOME
          ? path.join(environment.HOME, target.slice(2))
          : target;
      if (file === undefined || !path.isAbsolute(file)) return undefined;
      files.push(file);
    }
    return files;
  };

  const run: ProcessRunner.ProcessRunner["Service"]["run"] = Effect.fnUntraced(function* (input) {
    const [flag, folder, command = ""] = input.args;
    if (
      !isOrdinaryEnvironment() ||
      input.command !== "git" ||
      flag !== "-C" ||
      folder === undefined ||
      !["rev-parse", "remote", "config"].includes(command)
    ) {
      return yield* processRunner.run(input);
    }
    const snapshot = yield* readSnapshot(folder);
    const now = yield* Clock.currentTimeMillis;
    const previous = kept.get(folder);
    const known =
      previous?.complete && previous.snapshot === snapshot && now - previous.readAt < KEPT_FOR
        ? previous.outputs.get(command)
        : undefined;
    if (known !== undefined && !(yield* Refreshing)) return known;

    const output = yield* processRunner.run(input);
    const answered =
      command === "rev-parse"
        ? // `core.worktree` makes this another folder.
          output.code === 0 && path.normalize(output.stdout.replace(/\n$/u, "")) === folder
        : output.code === 0 || (command === "config" && output.code === 1);
    // A write during the read can leave an answer that matches neither version of the files.
    if (!answered || snapshot === undefined || (yield* readSnapshot(folder)) !== snapshot) {
      kept.delete(folder);
      return output;
    }
    let entry = kept.get(folder);
    if (entry?.snapshot !== snapshot || now - entry.readAt >= KEPT_FOR) {
      entry = { snapshot, readAt: now, complete: false, outputs: new Map() };
      const oldest = kept.size >= KEPT_FOLDERS ? kept.keys().next().value : undefined;
      if (oldest !== undefined) kept.delete(oldest);
      kept.set(folder, entry);
    }
    entry.outputs.set(command, output);
    if (command === "config") {
      const files = includesOf(output.stdout);
      entry.complete = files?.every((file) => includedFiles.has(file)) ?? false;
      for (const file of files ?? []) includedFiles.add(file);
    }
    return output;
  });

  const resolver = yield* RepositoryIdentityResolver.make(options).pipe(
    Effect.provideService(ProcessRunner.ProcessRunner, { run }),
  );
  return RepositoryIdentityResolver.RepositoryIdentityResolver.of({
    resolve: Effect.fnUntraced(function* (cwd, resolveOptions) {
      return yield* resolver
        .resolve(cwd, resolveOptions)
        .pipe(Effect.provideService(Refreshing, resolveOptions?.refresh === true));
    }),
  });
});
