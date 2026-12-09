import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { type OrchestrationV2ThreadShell, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as KitshnCli from "./KitshnCli.ts";
import * as KitshnPublish from "./KitshnPublish.ts";

const threadId = ThreadId.make("thread-kitshn");
const projectId = ProjectId.make("project-kitshn");

interface Run {
  readonly op: string;
  readonly input: unknown;
  readonly body: string | undefined;
  readonly claim: KitshnCli.Claim;
}

/**
 * A workspace with a site folder, a dot folder, and a link to a file outside. The fake CLI answers
 * `card.create` with a card id, and makes an Ask for the op named in `askOn`.
 */
const setup = (options: { readonly askOn?: string } = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "kitshn-" }));
    const workspace = path.join(base, "workspace");
    yield* fs.makeDirectory(path.join(workspace, "site", "css"), { recursive: true });
    yield* fs.makeDirectory(path.join(workspace, "site", ".cache"));
    yield* fs.makeDirectory(path.join(workspace, ".git"));
    yield* fs.writeFileString(path.join(workspace, "site", "index.html"), "<h1>hi</h1>");
    yield* fs.writeFileString(path.join(workspace, "site", "css", "a.css"), "h1{}");
    yield* fs.writeFileString(path.join(workspace, "site", ".cache", "x"), "skip");
    yield* fs.writeFileString(path.join(workspace, "notes.txt"), "notes");
    yield* fs.writeFileString(path.join(workspace, ".git", "config"), "token");
    yield* fs.writeFileString(path.join(base, "outside.txt"), "private");
    yield* fs.symlink(path.join(base, "outside.txt"), path.join(workspace, "link.txt"));

    const runs: Array<Run> = [];
    const dependencies = Layer.mergeAll(
      Layer.mock(KitshnCli.KitshnCli)({
        run: (args, claim) =>
          Effect.sync(() => {
            const [, op = "", json = "{}", , body] = args;
            runs.push({ op, input: JSON.parse(json), body, claim });
            if (op === options.askOn) {
              return {
                exitCode: KitshnCli.ASKED_EXIT_CODE,
                stdout: "",
                stderr: "kitshn: approve it here: https://kitshn.example.com/ask/ask-7\n",
              };
            }
            return {
              exitCode: 0,
              stdout: op === "card.create" ? '{"cardId":"card-1","changeId":"ch-1"}\n' : "{}\n",
              stderr: "",
            };
          }),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: () =>
          Effect.succeed({
            id: threadId,
            projectId,
            worktreePath: workspace,
            deletedAt: null,
          } as unknown as OrchestrationV2ThreadShell),
      }),
      Layer.mock(ProjectService.ProjectService)({}),
    );
    const kitshn = yield* KitshnPublish.KitshnPublish.pipe(
      Effect.provide(KitshnPublish.layer.pipe(Layer.provide(dependencies))),
    );
    return { kitshn, runs, workspace };
  });

const CLAIM = KitshnCli.threadClaim(threadId);

it.layer(NodeServices.layer)("KitshnPublish", (it) => {
  it.effect("publishes a folder as a site card, one file per call, without dot paths", () =>
    Effect.gen(function* () {
      const { kitshn, runs, workspace } = yield* setup();
      const result = yield* kitshn.publish(threadId, {
        path: "site",
        hostname: "notes.example.com",
        public: true,
      });
      expect(result).toEqual({
        card: "card-1",
        kind: "folder",
        address: "https://notes.example.com/",
        updated: false,
        files: 2,
      });
      expect(runs.every((run) => run.claim.subject === CLAIM.subject)).toBe(true);
      expect(CLAIM.group).toBe("agents");
      expect(runs[0]).toEqual({
        op: "card.create",
        input: {
          kind: "site",
          roomId: "private",
          placeId: null,
          body: { hostname: "notes.example.com", title: "site" },
        },
        body: undefined,
        claim: CLAIM,
      });
      expect(
        runs
          .slice(1, 3)
          .map((run) => ({ input: run.input, body: run.body }))
          .toSorted((a, b) => String(a.body).localeCompare(String(b.body))),
      ).toEqual([
        {
          input: { cardId: "card-1", path: "css/a.css", contentType: "text/css" },
          body: `${workspace}/site/css/a.css`,
        },
        {
          input: { cardId: "card-1", path: "index.html", contentType: "text/html" },
          body: `${workspace}/site/index.html`,
        },
      ]);
      expect(runs[3]).toEqual({
        op: "wire.set",
        input: {
          wireId: null,
          targetKind: "card",
          targetId: "card-1",
          who: "everyone",
          level: "view",
          ops: null,
          needsPasskey: false,
          asks: null,
          endsAt: null,
        },
        body: undefined,
        claim: CLAIM,
      });
    }),
  );

  it.effect("replaces the bytes of an earlier file card", () =>
    Effect.gen(function* () {
      const { kitshn, runs } = yield* setup();
      const result = yield* kitshn.publish(threadId, { path: "notes.txt", card: "card-9" });
      expect(result).toMatchObject({ card: "card-9", kind: "file", address: null, updated: true });
      expect(runs.map((run) => [run.op, run.input])).toEqual([
        ["files.publish", { cardId: "card-9", path: null, contentType: "text/plain" }],
      ]);
    }),
  );

  it.effect("sends wire.set when retrying with card and public: true", () =>
    Effect.gen(function* () {
      const { kitshn, runs } = yield* setup();
      const result = yield* kitshn.publish(threadId, {
        path: "notes.txt",
        card: "card-9",
        public: true,
      });
      expect(result).toMatchObject({ card: "card-9", kind: "file", updated: true });
      expect(runs.map((run) => run.op)).toEqual(["files.publish", "wire.set"]);
    }),
  );

  it.effect("stops at an Ask and names the card that the steps before made", () =>
    Effect.gen(function* () {
      const { kitshn, runs } = yield* setup({ askOn: "files.publish" });
      const result = yield* kitshn.publish(threadId, { path: "notes.txt" });
      expect(result).toMatchObject({ outcome: "waiting", askId: "ask-7", card: "card-1" });
      expect(runs.map((run) => run.op)).toEqual(["card.create", "files.publish"]);
    }),
  );

  it.effect("refuses a link out of the workspace and a dot folder before kitshn runs", () =>
    Effect.gen(function* () {
      const { kitshn, runs } = yield* setup();
      for (const path of ["link.txt", ".git/config", "../outside.txt"]) {
        const error = yield* Effect.flip(kitshn.publish(threadId, { path }));
        expect(error.reason).toBe("outside_workspace");
      }
      expect(runs).toEqual([]);
    }),
  );

  it.effect("sets a new hostname with card.set_data", () =>
    Effect.gen(function* () {
      const { kitshn, runs } = yield* setup();
      const result = yield* kitshn.address(threadId, {
        card: "card-1",
        hostname: "docs.example.com",
      });
      expect(result).toEqual({ card: "card-1", address: "https://docs.example.com/" });
      expect(runs.map((run) => [run.op, run.input])).toEqual([
        ["card.set_data", { cardId: "card-1", data: { hostname: "docs.example.com" } }],
      ]);
    }),
  );
});
