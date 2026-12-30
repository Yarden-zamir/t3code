/**
 * Fork: what `t3 app <path>` asks the desktop app for. A path in a worktree opens in the project
 * of its repository, in that checkout. The app knows its projects, so it gets every checkout of the
 * repository to look for one. See `docs/fork/features.md`, "Open a worktree from outside".
 */
import type { DesktopAppActivationRequest } from "@t3tools/contracts/desktopAppActivation";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { explicitBareRepositoryEnv, unsetInheritedRepositoryEnv } from "../vcs/VcsProcess.ts";

type OpenWorkspace = Pick<DesktopAppActivationRequest, "workspaceRoot" | "checkout" | "repository">;

interface Checkout {
  readonly worktreePath: string;
  readonly branch: string | null;
}

/** The request has a size limit, and a repository can have hundreds of worktrees. */
const MAX_CHECKOUTS = 250;
const HEADS = "refs/heads/";
const ORIGIN = "refs/remotes/origin/";

export const resolveOpenWorkspace = Effect.fn("cli.app.resolveOpenWorkspace")(function* (
  opened: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const processEnv = yield* HostProcess.Environment;
  const env = {
    ...unsetInheritedRepositoryEnv(processEnv, platform),
    ...explicitBareRepositoryEnv(processEnv, platform),
  };
  const git = (...args: ReadonlyArray<string>) =>
    processRunner.run({ command: "git", args, env }).pipe(
      Effect.map((result) => (result.code === 0 ? result.stdout : null)),
      Effect.orElseSucceed(() => null),
    );
  const realPath = (target: string) =>
    fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => target));

  const isFile = (yield* fileSystem.stat(opened).pipe(Effect.option)).pipe(
    Option.exists((info) => info.type === "File"),
  );
  const directory = isFile ? path.dirname(opened) : opened;
  const asFolder: OpenWorkspace = { workspaceRoot: directory };

  /** The folder with the `.bare` repository that holds a path outside every checkout. */
  const findContainer = Effect.fn(function* () {
    for (let folder = directory; ; folder = path.dirname(folder)) {
      const bare = path.join(folder, ".bare");
      if (yield* fileSystem.exists(bare).pipe(Effect.orElseSucceed(() => false))) return bare;
      if (folder === path.dirname(folder)) return null;
    }
  });
  const place = yield* git(
    "-C",
    directory,
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--git-common-dir",
    "--git-dir",
  );
  const [topLevel = null, commonDir = "", gitDir = ""] = place?.trimEnd().split("\n") ?? [];
  // The main checkout of an ordinary clone opens like any folder.
  if (topLevel !== null && commonDir === gitDir) return asFolder;
  const repository = topLevel === null ? yield* findContainer() : commonDir;
  if (repository === null) return asFolder;

  const inRepository = (...args: ReadonlyArray<string>) => git("--git-dir", repository, ...args);
  // Pre-2.36 Git rejects worktree list -z; normalize its line output to NUL records.
  const list =
    (yield* inRepository("worktree", "list", "--porcelain", "-z")) ??
    (yield* inRepository("worktree", "list", "--porcelain"))?.replaceAll("\n", "\0") ??
    "";
  const records = list.split("\0\0").map((record) => record.split("\0"));
  const checkouts = records.flatMap(([first = "", ...attributes]): Checkout[] => {
    const isGone = attributes.some((attribute) => attribute.startsWith("prunable"));
    if (!first.startsWith("worktree ") || attributes.includes("bare") || isGone) return [];
    const branch = attributes.find((attribute) => attribute.startsWith(`branch ${HEADS}`));
    return [
      {
        worktreePath: first.slice("worktree ".length),
        branch: branch?.slice(`branch ${HEADS}`.length) ?? null,
      },
    ];
  });

  const findPrimary = Effect.fn(function* () {
    // Git lists the main checkout of a clone first. A container has none.
    if (records[0]?.includes("bare") === false) return checkouts[0];
    for (const [ref, prefix] of [
      [`${ORIGIN}HEAD`, ORIGIN],
      ["HEAD", HEADS],
    ] as const) {
      const target = (yield* inRepository("symbolic-ref", "--quiet", ref))?.trim();
      if (!target?.startsWith(prefix)) continue;
      const branch = target.slice(prefix.length);
      // The folder with the name of the branch can be detached.
      const folder = yield* realPath(path.join(path.dirname(repository), branch));
      const found =
        checkouts.find((checkout) => checkout.branch === branch) ??
        checkouts.find((checkout) => checkout.worktreePath === folder);
      if (found !== undefined) return found;
    }
    return undefined;
  });
  const primary = yield* findPrimary();
  const current =
    topLevel === null
      ? primary
      : (checkouts.find((checkout) => checkout.worktreePath === topLevel) ?? {
          worktreePath: topLevel,
          branch: null,
        });
  if (current === undefined) return asFolder;
  const root = primary ?? current;
  return {
    workspaceRoot: root.worktreePath,
    ...(root.worktreePath === current.worktreePath ? {} : { checkout: current }),
    repository: {
      openedPath: directory,
      openedCheckout: current,
      checkouts: checkouts.slice(0, MAX_CHECKOUTS).map(({ worktreePath }) => worktreePath),
    },
  } satisfies OpenWorkspace;
});
