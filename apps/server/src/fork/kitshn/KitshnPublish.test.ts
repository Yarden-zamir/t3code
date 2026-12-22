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
  readonly args: ReadonlyArray<string>;
  readonly threadId: ThreadId;
}

/** Answers that `kitshn publish --json` gave against a local kitshn Worker. */
const PUBLISHED = {
  state: "starting",
  change: "new",
  page: { id: "card-1", name: "Notes", room: "Private" },
  address: "https://notes.example.com",
  version: 1,
  viewers: { everyone: false, people: 1 },
  leftOut: [".env"],
};
const PROGRESS = 'New page "Notes" in Private. 1 person can open it.\n';
const NO_PUBLIC_ROOM =
  "kitshn: No Room that you see is public, and --public changes no access. Omit it, or ask an owner for one.";

/**
 * A workspace with a site folder, a dot folder, and a link to a file outside. The fake CLI gives
 * `answer` for each call, and the card `card-1` for `state`.
 */
const setup = (answer: Partial<KitshnCli.KitshnCliOutput> = {}) =>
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
        run: (args, caller) =>
          Effect.sync(() => {
            runs.push({ args, threadId: caller });
            const cards = [{ id: "card-1", capabilities: { workload: { config: WORKLOAD } } }];
            return args[0] === "state"
              ? { exitCode: 0, stdout: JSON.stringify({ cards }), stderr: "" }
              : {
                  exitCode: 0,
                  stdout: JSON.stringify(PUBLISHED) + "\n",
                  stderr: PROGRESS,
                  ...answer,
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

/** The workload that a published page has. */
const WORKLOAD = {
  driver: "site",
  name: "Notes",
  hostnames: ["notes.example.com"],
  address: "notes.example.com",
};

it.layer(NodeServices.layer)("KitshnPublish", (it) => {
  it.effect("publishes a real path as the thread and gives the page", () =>
    Effect.gen(function* () {
      const { kitshn, runs, workspace } = yield* setup();
      const result = yield* kitshn.publish(threadId, { path: "site", name: "Notes", public: true });
      expect(result).toEqual({
        card: "card-1",
        name: "Notes",
        room: "Private",
        address: "https://notes.example.com",
        state: "starting",
        change: "new",
        version: 1,
        viewers: { everyone: false, people: 1 },
        leftOut: [".env"],
      });
      yield* kitshn.publish(threadId, { path: "notes.txt", card: "card-9" });
      yield* kitshn.publish(threadId, { path: "site", room: "Team", new: true });
      // One call each: no other op can give access.
      const command = ["publish", `${workspace}/site`, "--json"];
      expect(runs).toEqual([
        { args: [...command, "--name=Notes", "--public"], threadId },
        { args: ["publish", `${workspace}/notes.txt`, "--json", "--to=card-9"], threadId },
        { args: [...command, "--room=Team", "--new"], threadId },
      ]);
    }),
  );

  it.effect("tells the agent to call again after an Ask", () =>
    Effect.gen(function* () {
      const { kitshn } = yield* setup({
        exitCode: KitshnCli.ASKED_EXIT_CODE,
        stdout: "",
        stderr:
          "Waiting for approval: https://kitshn.example.com/ask/ask-7\nRun the same command again after the approval.\n",
      });
      const result = yield* kitshn.publish(threadId, { path: "notes.txt" });
      expect(result).toMatchObject({ outcome: "waiting", askId: "ask-7" });
    }),
  );

  it.effect.each([
    [`${PROGRESS}${NO_PUBLIC_ROOM}\n`, NO_PUBLIC_ROOM],
    [
      "kitshn: You cannot see the Room Private. Choose a Room with --room: Docs (d), Team (t).\nUsage:\n  kitshn publish <file|folder>\nRun kitshn publish --help for flags and examples.\n",
      "kitshn: You cannot see the Room Private. Choose a Room with --room: Docs (d), Team (t).",
    ],
    [
      "kitshn: unknown command.\nRun kitshn --help to see all commands.\n",
      "The kitshn on this machine has no publish command. Tell the user to update it.",
    ],
  ] as const)("gives the reason of a refusal, not the usage text", ([stderr, message]) =>
    Effect.gen(function* () {
      const { kitshn } = yield* setup({ exitCode: 1, stdout: "", stderr });
      const error = yield* Effect.flip(kitshn.publish(threadId, { path: "site", public: true }));
      expect(error).toMatchObject({ reason: "refused", message });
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

  it.effect("gives a published page one exact address instead of a second one", () =>
    Effect.gen(function* () {
      const { kitshn, runs } = yield* setup();
      const result = yield* kitshn.address(threadId, {
        card: "card-1",
        hostname: "docs.example.com",
      });
      expect(result).toEqual({ card: "card-1", address: "https://docs.example.com/" });
      expect(runs.map((run) => run.args.slice(0, 2))).toEqual([
        ["state", "--json"],
        ["op", "card.set_capability"],
      ]);
      expect(JSON.parse(runs[1]?.args[2] ?? "")).toEqual({
        cardId: "card-1",
        capability: "workload",
        config: { driver: "site", name: "Notes", hostname: "docs.example.com" },
      });
      const missing = yield* Effect.flip(
        kitshn.address(threadId, { card: "card-x", hostname: "docs.example.com" }),
      );
      expect(missing.reason).toBe("not_found");
    }),
  );
});
