// oxlint-disable effecttsgo/node-builtin-import -- Effect's stat drops the nanoseconds of a time.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import * as ProcessRunner from "../processRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import type * as ServerSettings from "../serverSettings.ts";

const Refreshing = Context.Reference("t3/fork/Refreshing", { defaultValue: () => false });

/** A settings read that fails keeps upstream's order. */
export const preferOriginRemote = (settings: ServerSettings.ServerSettingsService["Service"]) =>
  settings.getSettings.pipe(
    Effect.map((current) => current.preferOriginRemote),
    Effect.orElseSucceed(() => false),
  );

/** Changes with each write to the files that hold a checkout's own remotes. */
async function stampRemotes(folder: string) {
  const stamp = async (...file: ReadonlyArray<string>) => {
    const { ino, size, mtimeNs } = await NodeFSP.stat(NodePath.join(...file), { bigint: true });
    return `${ino}:${size}:${mtimeNs}`;
  };
  // Only a linked worktree has these two files.
  const link = await NodeFSP.readFile(NodePath.join(folder, ".git"), "utf8").catch(() => "");
  const gitDir = NodePath.resolve(folder, link.replace("gitdir: ", "").trimEnd() || ".git");
  const common = await NodeFSP.readFile(NodePath.join(gitDir, "commondir"), "utf8").catch(() => "");
  const config = await stamp(NodePath.resolve(gitDir, common.trimEnd()), "config");
  return `${gitDir} ${config} ${await stamp(gitDir, "config.worktree").catch(() => "none")}`;
}

/**
 * Fork: when the resolver looks again after 15 minutes, Git's answers of the last hour count while
 * the checkout's own `config` and `config.worktree` are untouched. Another change (global or
 * included config, `core.worktree`, links) shows once Git runs again, or at once with a refresh.
 */
export const make = Effect.fn("keptRepositoryIdentity.make")(function* (
  options: RepositoryIdentityResolver.RepositoryIdentityResolverOptions,
) {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const kept = new Map<
    string,
    { stamp: string; until: number; output: ProcessRunner.ProcessRunOutput }
  >();
  const run = Effect.fnUntraced(function* (input: ProcessRunner.ProcessRunInput) {
    const folder = input.command === "git" && input.args[0] === "-C" ? input.args[1] : undefined;
    if (folder === undefined) return yield* processRunner.run(input);
    // Taken before Git reads the files, so a write in between changes the next comparison.
    const stamp = yield* Effect.promise(() => stampRemotes(folder).catch(() => undefined)).pipe(
      // A dead drive must not hold the resolver's Git slot; Git has a timeout of its own.
      Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.undefined }),
    );
    const now = yield* Clock.currentTimeMillis;
    const key = input.args.join("\0");
    const last = kept.get(key);
    if (last && last.stamp === stamp && now < last.until && !(yield* Refreshing)) {
      return last.output;
    }
    const output = yield* processRunner.run(input);
    if (kept.size > 2_000) kept.clear();
    // `config` exits 1 when no key matches.
    if (stamp !== undefined && (output.code === 0 || output.code === 1)) {
      kept.set(key, { stamp, until: now + 3_600_000, output });
    } else kept.delete(key);
    return output;
  });
  const resolver = yield* RepositoryIdentityResolver.make(options).pipe(
    Effect.provideService(ProcessRunner.ProcessRunner, { run }),
  );
  return RepositoryIdentityResolver.RepositoryIdentityResolver.of({
    resolve: Effect.fnUntraced(function* (cwd, read) {
      const resolved = resolver.resolve(cwd, read);
      return yield* Effect.provideService(resolved, Refreshing, read?.refresh === true);
    }),
  });
});
