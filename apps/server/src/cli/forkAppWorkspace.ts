/**
 * Fork: what `t3 app <path>` asks the desktop app for. A path in a worktree opens in the project
 * of its repository, in that checkout. The app knows its projects, so it gets every checkout of the
 * repository to look for one. See `docs/fork/features.md`, "Open workspace with a checkout".
 */
import type {
  DesktopAppActivationRequest,
  DesktopAppActivationSuccess,
} from "@t3tools/contracts/desktopAppActivation";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as CliError from "effect/cli/CliError";

import * as ProcessRunner from "../processRunner.ts";
import { explicitBareRepositoryEnv, unsetInheritedRepositoryEnv } from "../vcs/VcsProcess.ts";

type OpenWorkspace = Pick<DesktopAppActivationRequest, "workspaceRoot" | "checkout" | "repository">;

interface Checkout {
  readonly worktreePath: string;
  readonly branch: string | null;
}

/** The app refuses a request of more than 64 KiB, and a repository can have hundreds of worktrees. */
const MAX_CHECKOUTS_BYTES = 48 * 1024;
const encoder = new TextEncoder();
const HEADS = "refs/heads/";
const ORIGIN = "refs/remotes/origin/";

/**
 * The folder that the app says it opened. An app that does not know worktrees opens the project
 * folder and reports success without naming it, so then the command cannot say that it worked.
 */
export const confirmOpened = Effect.fn("cli.app.confirmOpened")(function* (
  { workspaceRoot, checkout }: OpenWorkspace,
  { openedPath }: Pick<DesktopAppActivationSuccess, "openedPath">,
) {
  if (openedPath !== undefined || checkout === undefined) return openedPath ?? workspaceRoot;
  const userMessage = `T3 Code did not confirm that it opened the worktree ${checkout.worktreePath}. The running app is older than this command and may have opened ${workspaceRoot} instead. Update the desktop app, then run \`t3 app\` again.`;
  return yield* new CliError.UserError({ cause: new Error(userMessage), userMessage });
});

/** The app may open the project a little shorter than this command waits for its answer. */
export function withDeadline(
  request: DesktopAppActivationRequest,
  patienceMs: number,
): DesktopAppActivationRequest {
  // oxlint-disable-next-line effecttsgo/global-date -- The app compares this with its own clock, in another process.
  return { ...request, expiresAt: Date.now() + patienceMs - 1_000 };
}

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

  const isFile = yield* fileSystem.stat(opened).pipe(
    Effect.map((info) => info.type === "File"),
    // Git cannot enter a folder without this right, and would leave the project beside it.
    Effect.tap((isFile) => (isFile ? Effect.void : fileSystem.stat(`${opened}/.`))),
    // Without this, a deleted worktree would open the project beside it.
    Effect.mapError((cause) => {
      const isMissing = cause.reason._tag === "NotFound";
      const userMessage = `${opened} ${isMissing ? "does not exist" : "cannot be read"}. T3 Code opened nothing.`;
      return new CliError.UserError({ cause, userMessage });
    }),
  );
  // A link to a file opens where the file is.
  const directory = isFile ? path.dirname(yield* realPath(opened)) : opened;
  const physical = yield* realPath(directory);
  const asFolder: OpenWorkspace = { workspaceRoot: directory };

  /** The folder with the `.bare` repository that holds a path outside every checkout. */
  const findContainer = Effect.fn(function* () {
    for (let folder = physical; ; folder = path.dirname(folder)) {
      const bare = path.join(folder, ".bare");
      if (yield* fileSystem.exists(bare).pipe(Effect.orElseSucceed(() => false))) return bare;
      if (folder === path.dirname(folder)) return null;
    }
  });
  const place = yield* git(
    "-C",
    physical,
    "rev-parse",
    "--show-toplevel",
    "--git-common-dir",
    "--git-dir",
  );
  // Git before 2.31 has no `--path-format`, and can answer relative to the folder.
  const [topLevel = null, commonDir = "", gitDir = ""] =
    place
      ?.trimEnd()
      .split("\n")
      .map((line) => path.resolve(physical, line)) ?? [];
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
  const registered = records.flatMap(([first = "", ...attributes]): Checkout[] => {
    // Also a moved worktree whose old folder exists again.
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
  // Git keeps a locked worktree in the list while its drive is away, and lists a worktree under the
  // path that it got, which can lead through a link.
  const checkouts = yield* Effect.filter(
    registered,
    ({ worktreePath }) => fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)),
    { concurrency: 16 },
  );
  const findCheckout = Effect.fn(function* (folder: string) {
    for (const checkout of checkouts)
      if (checkout.worktreePath === folder || (yield* realPath(checkout.worktreePath)) === folder)
        return checkout;
    return undefined;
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
        checkouts.find((checkout) => checkout.branch === branch) ?? (yield* findCheckout(folder));
      if (found !== undefined) return found;
    }
    return undefined;
  });
  const primary = yield* findPrimary();
  const current =
    topLevel === null
      ? primary
      : ((yield* findCheckout(topLevel)) ?? { worktreePath: topLevel, branch: null });
  const root = primary ?? current;
  // A project can have the path of Git or the physical one.
  const folders = new Set<string>();
  for (const { worktreePath } of checkouts)
    folders.add(worktreePath).add(yield* realPath(worktreePath));
  let bytes = 0;
  const known = {
    openedPaths: [
      ...new Set([directory, topLevel, current?.worktreePath].filter((folder) => folder != null)),
    ],
    checkouts: [...folders].filter((folder) => {
      bytes += encoder.encode(JSON.stringify(folder)).byteLength + 1;
      return bytes <= MAX_CHECKOUTS_BYTES;
    }),
  };
  const beside: OpenWorkspace = { ...asFolder, repository: known };
  if (root === undefined || current === undefined) return beside;
  const inCheckout: OpenWorkspace = {
    workspaceRoot: root.worktreePath,
    ...(root.worktreePath === current.worktreePath ? {} : { checkout: current }),
    repository: { ...known, openedCheckout: current },
  };
  return inCheckout;
});
