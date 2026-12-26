import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

/**
 * Fork: answers the Git commands that only say where a repository is and what its remotes are from
 * the last run, while the files Git reads for them are unchanged. Every call compares the files'
 * contents, so a change shows on the next call. A layout this cannot follow always runs Git.
 */

const KEPT_ANSWERS = 2_048;
// Bounds what the files cannot show, such as a Git upgrade.
const KEPT_ANSWER_TTL = Duration.toMillis("6 hours");
const FAILED_CONFIG_NAMES_TTL = Duration.toMillis("1 hour");
// The commands have their own timeout; a stalled disk must not hang the comparison before them.
const COMPARE_TIMEOUT = "2 seconds";
const MAX_CONFIG_FILES = 32;
const GIT_LOCATION_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_CONFIG",
];

interface GitRunInput {
  readonly command?: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly stdin?: unknown;
  readonly allowNonZeroExit?: boolean | undefined;
}

interface GitRunOutput {
  readonly stdout: string;
  readonly stdoutTruncated?: boolean | undefined;
}

interface GitExitOutput extends GitRunOutput {
  readonly exitCode: number;
}

const LOCATION_READS = new Set([
  "rev-parse --show-toplevel",
  "rev-parse --is-inside-work-tree --show-toplevel --git-common-dir",
  "remote",
  "remote -v",
]);

/** The folder a command reads from, or undefined when it reads more than location and remotes. */
export function gitConfigReadFolder(input: GitRunInput): string | undefined {
  if ((input.command ?? "git") !== "git" || input.stdin !== undefined) return undefined;
  if (GIT_LOCATION_VARIABLES.some((name) => input.env?.[name] !== undefined)) return undefined;
  const [folder, args] =
    input.args[0] === "-C" ? [input.args[1], input.args.slice(2)] : [input.cwd, input.args];
  if (folder === undefined) return undefined;
  if (LOCATION_READS.has(args.join(" "))) return folder;
  const [command, ...rest] = args[1] === "-z" ? [args[0], ...args.slice(2)] : args;
  const [mode, key] = rest;
  if (command !== "config" || rest.length !== 2 || key === undefined) return undefined;
  if (mode === "--get-all") return key.startsWith("remote.") ? folder : undefined;
  // Branch sections are left out of the comparison, so a pattern that names them is not kept.
  return mode === "--get-regexp" && /^\^\(?remote\\\./u.test(key) && !key.includes("branch")
    ? folder
    : undefined;
}

const hasContinuedLine = (config: string) => /\\\r?$/mu.test(config);

/** Every new branch writes its section to the config all worktrees share; no remote is in there. */
export function withoutBranchSections(config: string): string {
  if (hasContinuedLine(config)) return config;
  let inBranch = false;
  return config
    .split("\n")
    .filter((line) => {
      if (/^\s*\[/u.test(line)) inBranch = /^\s*\[branch "[^"\\]*"\]\s*$/iu.test(line);
      return !inBranch && line.trim() !== "";
    })
    .join("\n");
}

/** Paths a config includes, whether or not a condition holds. Undefined when one is unclear. */
export function includedConfigPaths(config: string): ReadonlyArray<string> | undefined {
  if (!/\[\s*include/iu.test(config)) return [];
  if (hasContinuedLine(config)) return undefined;
  const paths: Array<string> = [];
  let inInclude = false;
  for (const line of config.split("\n").map((text) => text.trim())) {
    if (/\[\s*include/iu.test(line)) {
      // Other conditions, such as `onbranch:`, depend on more than config files.
      inInclude =
        /^\[include(?:if "(?:gitdir(?:\/i)?|hasconfig:remote\.\*\.url):[^"\\]*")?\]$/iu.test(line);
      if (!inInclude) return undefined;
    } else if (line.startsWith("[")) {
      inInclude = false;
    } else if (inInclude && line !== "" && !/^[#;]/u.test(line)) {
      const path = /^path\s*=\s*(?:"([^"\\]+)"|([^"\\#;]+))$/iu.exec(line);
      const target = path?.[1] ?? path?.[2];
      if (target === undefined) return undefined;
      paths.push(target);
    }
  }
  return paths;
}

const environmentKey = (env: NodeJS.ProcessEnv | undefined) =>
  Object.entries(env ?? {})
    .filter(([name]) => /^(?:GIT_|HOME$|XDG_|LC_|LANG)/u.test(name))
    .map(([name, value]) => `${name}=${value ?? ""}`)
    .toSorted()
    .join("\0");

const NO_REPOSITORY = "no repository";

export const make = Effect.fn("GitConfigReads.make")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const kept = new Map<
    string,
    {
      readonly folder: string;
      readonly stamp: string;
      readonly output: unknown;
      readonly until: number;
    }
  >();
  const configNames = new Map<
    string,
    { readonly files: ReadonlyArray<string> | undefined; readonly until: number }
  >();

  // null is a missing file; undefined is one that did not answer.
  const orMissing = <A, R>(effect: Effect.Effect<A, PlatformError.PlatformError, R>) =>
    effect.pipe(
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)),
      Effect.orElseSucceed(() => undefined),
    );
  const typeOf = (file: string) =>
    orMissing(fileSystem.stat(file).pipe(Effect.map((info) => info.type)));
  const textOf = (file: string) => orMissing(fileSystem.readFileString(file));

  // Untraced: these run before every kept answer, inside the span of the command they replace.
  const readConfigs = Effect.fnUntraced(function* (
    files: ReadonlyArray<string>,
    home: string | undefined,
  ) {
    const queue = new Set(files);
    const contents: Array<string> = [];
    let filesRead = 0;
    // A Set iterates over entries added during the loop.
    for (const file of queue) {
      const text = yield* textOf(file);
      if (text === undefined || filesRead++ >= MAX_CONFIG_FILES) return undefined;
      const config = text === null ? null : withoutBranchSections(text);
      contents.push(file, config === null ? "missing" : `file\n${config}`);
      const included = config === null ? [] : includedConfigPaths(config);
      if (included === undefined) return undefined;
      for (const target of included) {
        if (path.isAbsolute(target)) queue.add(target);
        else if (target.startsWith("~/") && home) queue.add(path.join(home, target.slice(2)));
        else return undefined;
      }
    }
    return contents;
  });

  const stampOf = Effect.fnUntraced(function* (
    cwd: string,
    sharedConfigs: ReadonlyArray<string>,
    home: string | undefined,
  ) {
    const folder = yield* orMissing(fileSystem.realPath(cwd));
    if (!folder || (yield* typeOf(folder)) !== "Directory") return undefined;
    let root = folder;
    let dotGitType = yield* typeOf(path.join(root, ".git"));
    while (dotGitType === null) {
      // Git also takes a folder with a HEAD for a bare repository.
      if ((yield* typeOf(path.join(root, "HEAD"))) !== null) return undefined;
      const parent = path.dirname(root);
      if (parent === root) return `${NO_REPOSITORY}\0${folder}`;
      root = parent;
      dotGitType = yield* typeOf(path.join(root, ".git"));
    }
    const dotGit = path.join(root, ".git");
    let gitDir = dotGit;
    if (dotGitType === "File") {
      const linked = /^gitdir: ([^\n]+)\n?$/u.exec((yield* textOf(dotGit)) ?? "")?.[1];
      if (linked === undefined) return undefined;
      gitDir = path.resolve(root, linked);
    } else if (dotGitType !== "Directory") return undefined;
    const common = yield* textOf(path.join(gitDir, "commondir"));
    if (common === undefined) return undefined;
    const commonDir = common === null ? gitDir : path.resolve(gitDir, common.replace(/\n$/u, ""));
    for (const entry of [
      path.join(gitDir, "HEAD"),
      path.join(commonDir, "objects"),
      path.join(commonDir, "refs"),
    ]) {
      if (!(yield* typeOf(entry))) return undefined;
    }
    const configs = yield* readConfigs(
      [path.join(commonDir, "config"), path.join(gitDir, "config.worktree"), ...sharedConfigs],
      home,
    );
    return configs && [folder, root, gitDir, commonDir, ...configs].join("\0");
  });

  /** Wraps a runner. `codeOf` reads its exit code. */
  const keep = <I extends GitRunInput, O extends GitRunOutput, E, R>(
    run: (input: I) => Effect.Effect<O, E, R>,
    codeOf: (output: O) => number | null,
  ): ((input: I) => Effect.Effect<O, E, R>) => {
    // Git names its global and system files whether or not they exist yet.
    const sharedConfigsOf = Effect.fnUntraced(function* (input: I, environment: string) {
      const now = yield* Clock.currentTimeMillis;
      const known = configNames.get(environment);
      if (known !== undefined && now < known.until) return known.files;
      const named = yield* Effect.forEach(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"], (name) =>
        run({ ...input, args: ["var", name], allowNonZeroExit: true }).pipe(
          // Exits 1 when the source is disabled, such as with GIT_CONFIG_NOSYSTEM.
          Effect.map((output) =>
            [0, 1].includes(codeOf(output) ?? -1)
              ? output.stdout.split("\n").filter((line) => line.length > 0)
              : undefined,
          ),
          Effect.orElseSucceed(() => undefined),
        ),
      );
      const files = named.some((names) => names === undefined)
        ? undefined
        : named.flatMap((names) => names ?? []);
      // Git reads a relative path from each repository it runs in.
      const usable = files?.every((file) => path.isAbsolute(file)) ? files : undefined;
      configNames.set(environment, {
        files: usable,
        until: usable === undefined ? now + FAILED_CONFIG_NAMES_TTL : Infinity,
      });
      return usable;
    });

    return Effect.fnUntraced(function* (input: I) {
      const folder = gitConfigReadFolder(input);
      if (folder === undefined) return yield* run(input);
      const environment = environmentKey(input.env);
      const sharedConfigs = yield* sharedConfigsOf(input, environment);
      if (sharedConfigs === undefined) return yield* run(input);
      const home = input.env?.HOME ?? (yield* HostProcess.Environment).HOME;
      // Read before Git reads the files, so a write in between changes the next comparison.
      const stamp = yield* stampOf(folder, sharedConfigs, home).pipe(
        Effect.timeoutOption(COMPARE_TIMEOUT),
        Effect.map(Option.getOrUndefined),
      );
      if (stamp === undefined) return yield* run(input);
      // A caller that refuses a failed exit must not get one that another caller allowed.
      const key = [folder, environment, input.allowNonZeroExit, ...input.args].join("\0");
      const now = yield* Clock.currentTimeMillis;
      const previous = kept.get(key);
      if (previous?.stamp === stamp && now < previous.until) return previous.output as O;
      const output = yield* run(input);
      const code = codeOf(output);
      const answered =
        code === 0 ||
        (code === 1 && input.args.includes("config")) ||
        (code === 128 && stamp.startsWith(NO_REPOSITORY));
      kept.delete(key);
      if (answered && !output.stdoutTruncated) {
        const oldest = kept.size >= KEPT_ANSWERS ? kept.keys().next().value : undefined;
        if (oldest !== undefined) kept.delete(oldest);
        kept.set(key, { folder, stamp, output, until: now + KEPT_ANSWER_TTL });
      }
      return output;
    });
  };

  /** Makes the next read of this folder and of the repository around it run Git. */
  const forget = Effect.fnUntraced(function* (cwd: string) {
    const real = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    for (const [key, { folder }] of kept) {
      const relative = path.relative(folder, real);
      const inside = relative !== ".." && !relative.startsWith(`..${path.sep}`);
      if (folder === cwd || (inside && !path.isAbsolute(relative))) kept.delete(key);
    }
  });

  return { keep, forget };
});

/** `VcsProcess` with its config reads kept. */
export const keepRun = <I extends GitRunInput, O extends GitExitOutput, E, E1, R, R1>(
  service: Effect.Effect<{ readonly run: (input: I) => Effect.Effect<O, E, R> }, E1, R1>,
) =>
  Effect.map(Effect.all([service, make()]), ([{ run }, reads]) => ({
    run: reads.keep(run, (output) => output.exitCode),
  }));
