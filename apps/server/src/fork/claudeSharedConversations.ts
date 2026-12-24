import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/**
 * Fork: the continuation key of a Claude home whose `projects` folder is a link. Claude Code finds
 * a session by its file below `projects`, so homes that share that folder resume each other's
 * conversations. Only this key may merge: logins and limits stay with `homeKey`.
 */
export const claudeContinuationKey = Effect.fn("claudeContinuationKey")(function* (
  homeKey: string,
  configDir: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const [home, projects] = yield* Effect.all([
    fileSystem.realPath(configDir),
    fileSystem.realPath(path.join(configDir, "projects")),
  ]).pipe(Effect.orElseSucceed(() => [configDir, undefined] as const));
  if (projects === undefined || projects === path.join(home, "projects")) return homeKey;
  // The home that holds the real folder keeps the key it has always had, and the others take it.
  return path.basename(projects) === "projects"
    ? `claude:home:${path.dirname(projects)}`
    : `claude:projects:${projects}`;
});
