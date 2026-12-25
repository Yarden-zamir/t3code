// oxlint-disable effecttsgo/node-builtin-import -- lstat, rmdir and an exclusive create have no Effect FileSystem call, and each one guards data here.
/**
 * Fork: the folder of a further Claude account (docs/fork/features.md, "Accounts"). It shares some
 * files and folders with the first account of its group by relative links. Every step can run again
 * after a failure or a crash: each part is read right before it changes.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  ACCOUNT_PARTS,
  type AccountPart,
  type AccountPartStatus,
} from "@t3tools/contracts/forkInstanceRollover";

import { accountError } from "./accountErrors.ts";

export type FolderFs = Pick<
  typeof NodeFSP,
  "lstat" | "mkdir" | "open" | "readdir" | "realpath" | "rename" | "rmdir" | "stat" | "symlink"
>;

const errorCode = (cause: unknown) =>
  cause instanceof Error && "code" in cause ? cause.code : undefined;

/** `undefined` while nothing is at the path. */
const ifThere = <A>(read: Promise<A>): Promise<A | undefined> =>
  read.catch((cause: unknown) => {
    if (errorCode(cause) === "ENOENT" || errorCode(cause) === "ENOTDIR") return undefined;
    throw cause;
  });

const isInside = (parent: string, child: string) => {
  const relative = NodePath.relative(parent, child);
  return (
    relative !== "" && relative.split(NodePath.sep)[0] !== ".." && !NodePath.isAbsolute(relative)
  );
};

/** Claude Code's own files of a folder that ran before. Its sign-in can be in the Keychain. */
const CLAUDE_FILES = [".claude.json", ".credentials.json"];
const KEPT_SUFFIX = ".before-t3";
/** What T3 Code itself, or the Finder, can leave in a folder that has no Claude Code files yet. */
const isOurs = (entry: string) =>
  entry === ".DS_Store" ||
  ACCOUNT_PARTS.some((part) => entry === part || entry.startsWith(`${part}${KEPT_SUFFIX}`));

/** `~/.claude_<name>` in letters that every shell takes as they are. */
export const proposedAccountFolder = (name: string): string => {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `~/.claude_${slug || "account"}`;
};

export interface AccountFolder {
  /** As written below the home folder. On macOS, Claude Code names its Keychain entry by it. */
  readonly path: string;
  /** The same with `~`, for people and for the settings. */
  readonly shown: string;
  readonly real: string;
  readonly exists: boolean;
  /** Claude Code ran in it before. */
  readonly used: boolean;
}

/** Accepts only a folder below `home`, also after every link, that can hold a Claude account. */
export async function resolveAccountFolder(
  input: string,
  home: string,
  fs: FolderFs = NodeFSP,
): Promise<AccountFolder> {
  const outside = accountError("outside-home", input);
  const written = /^~[\\/]/.test(input) ? NodePath.join(home, input.slice(2)) : input;
  if (
    input.includes("\0") ||
    !NodePath.isAbsolute(written) ||
    input.split(/[\\/]/).includes("..") ||
    !isInside(home, NodePath.resolve(written))
  )
    throw outside;
  const path = NodePath.resolve(written);
  const shown = `~/${NodePath.relative(home, path)}`;
  const realHome = await fs.realpath(home);
  if ((await ifThere(fs.lstat(path))) === undefined) {
    const parent = await ifThere(fs.realpath(NodePath.dirname(path)));
    if (parent === undefined) throw accountError("parent-missing", NodePath.dirname(shown));
    const real = NodePath.join(parent, NodePath.basename(path));
    if (!isInside(realHome, real)) throw outside;
    return { path, shown, real, exists: false, used: false };
  }
  // A link without a target counts as outside: nobody can say where it leads.
  const real = await ifThere(fs.realpath(path));
  if (real === undefined || !isInside(realHome, real)) throw outside;
  if (!(await fs.stat(real)).isDirectory()) throw accountError("not-a-folder", shown);
  const entries = await fs.readdir(real);
  const used = CLAUDE_FILES.some((file) => entries.includes(file));
  if (!used && !entries.every(isOurs)) throw accountError("other-files", shown);
  return { path, shown, real, exists: true, used };
}

/** Refuses a folder that an account uses, or one inside another. */
export async function assertUnusedFolder(
  folder: AccountFolder,
  accounts: ReadonlyArray<{ readonly name: string; readonly home: string }>,
  fs: FolderFs = NodeFSP,
): Promise<void> {
  for (const { name, home } of accounts) {
    const real = (await ifThere(fs.realpath(home))) ?? home;
    if (real === folder.real) throw accountError("folder-in-use", name);
    if (isInside(real, folder.real) || isInside(folder.real, real))
      throw accountError("folder-inside-account", name);
  }
}

/** The first free name for the file or folder that a link replaces. */
async function keptName(folder: string, part: AccountPart, fs: FolderFs): Promise<string> {
  for (let n = 1; ; n++) {
    const name = `${part}${KEPT_SUFFIX}${n === 1 ? "" : `-${n}`}`;
    if ((await ifThere(fs.lstat(NodePath.join(folder, name)))) === undefined) return name;
  }
}

/** `undefined` for a part that the first account does not have: it gets no link. */
async function partStatus(
  first: string,
  folder: string,
  part: AccountPart,
  fs: FolderFs,
): Promise<AccountPartStatus | undefined> {
  const source = await ifThere(fs.realpath(NodePath.join(first, part)));
  if (source === undefined) return undefined;
  const target = NodePath.join(folder, part);
  const present = await ifThere(fs.lstat(target));
  if (present === undefined) return { part, state: "free" };
  if ((await ifThere(fs.realpath(target))) === source) return { part, state: "shared" };
  if (present.isSymbolicLink()) return { part, state: "elsewhere" };
  if (present.isDirectory() && (await fs.readdir(target)).length === 0)
    return { part, state: "free" };
  if (part === "projects") return { part, state: "own-conversations" };
  return { part, state: "own", keptAs: await keptName(folder, part, fs) };
}

/** What the account in `folder` shares with the one in `first`. */
export async function accountParts(
  first: string,
  folder: string,
  fs: FolderFs = NodeFSP,
): Promise<ReadonlyArray<AccountPartStatus>> {
  const parts: Array<AccountPartStatus> = [];
  for (const part of ACCOUNT_PARTS) {
    const status = await partStatus(first, folder, part, fs);
    if (status !== undefined) parts.push(status);
  }
  return parts;
}

/** Makes the folder, readable only by its owner. An existing one stays as it is. */
export const makeAccountFolder = (folder: AccountFolder, fs: FolderFs = NodeFSP) =>
  fs.mkdir(folder.real, { mode: 0o700 }).catch((cause: unknown) => {
    if (errorCode(cause) !== "EEXIST") throw cause;
  });

/**
 * Makes the links that are missing, and returns their parts. Own conversations and links to
 * another place stay. `rmdir` takes only an empty folder, and a file or folder in the way moves
 * onto a name that this call reserved, so neither can replace anything.
 */
export async function shareAccountParts(
  first: string,
  folder: string,
  fs: FolderFs = NodeFSP,
): Promise<ReadonlyArray<AccountPart>> {
  const linked: Array<AccountPart> = [];
  const [realFirst, realFolder] = [await fs.realpath(first), await fs.realpath(folder)];
  for (const part of ACCOUNT_PARTS) {
    const status = await partStatus(realFirst, realFolder, part, fs);
    if (status?.state !== "free" && status?.state !== "own") continue;
    const target = NodePath.join(realFolder, part);
    if (status.keptAs !== undefined) {
      const kept = NodePath.join(realFolder, status.keptAs);
      if ((await fs.lstat(target)).isDirectory()) await fs.mkdir(kept);
      else await (await fs.open(kept, "wx", 0o600)).close();
      await fs.rename(target, kept);
    } else if ((await ifThere(fs.lstat(target))) !== undefined) {
      await fs.rmdir(target);
    }
    await fs.symlink(NodePath.relative(realFolder, NodePath.join(realFirst, part)), target);
    linked.push(part);
  }
  return linked;
}
