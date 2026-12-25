import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeClaudeContinuationGroupKey } from "../provider/Drivers/ClaudeHome.ts";
import { claudeContinuationKey } from "./claudeSharedConversations.ts";

it.layer(NodeServices.layer)("Claude homes that share conversations", (it) => {
  it.effect("shares only the continuation key, and leaves every other home as it was", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const home = Effect.fnUntraced(function* (name: string, projects: "own" | "link" | "none") {
        const homePath = path.join(root, name);
        yield* fs.makeDirectory(homePath);
        if (projects === "own") yield* fs.makeDirectory(path.join(homePath, "projects"));
        if (projects === "link")
          yield* fs.symlink(path.join(root, "first", "projects"), path.join(homePath, "projects"));
        const credentials = yield* makeClaudeContinuationGroupKey({ homePath });
        return { credentials, continuation: yield* claudeContinuationKey(credentials, homePath) };
      });
      const first = yield* home("first", "own");
      const second = yield* home("second", "link");
      const separate = yield* home("separate", "own");
      const fresh = yield* home("fresh", "none");

      expect(first.continuation).toBe(`claude:home:${path.join(root, "first")}`);
      expect(second.continuation).toBe(first.continuation);
      expect(second.credentials).not.toBe(first.credentials);
      for (const other of [first, separate, fresh]) {
        expect(other.continuation).toBe(other.credentials);
      }
    }).pipe(Effect.scoped),
  );
});
