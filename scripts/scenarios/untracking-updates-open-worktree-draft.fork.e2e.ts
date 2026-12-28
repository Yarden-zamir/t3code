import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { T3_HOME } from "../e2e.config.ts";
import { run } from "./shell.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

test(
  "Removing a tracked repository clears it from the worktree draft behind Settings",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const added = await runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectory({ directory: T3_HOME, prefix: "tracked-" });
        const project = path.join(root, "demo");
        const api = path.join(root, "api");
        const web = path.join(root, "web");
        yield* fs.makeDirectory(project);
        yield* fs.writeFileString(
          path.join(project, "t3.json"),
          '{"defaultThreadEnvMode":"worktree"}',
        );
        const author = ["-c", "user.name=Scenario", "-c", "user.email=scenario@example.invalid"];
        for (const cwd of [api, web]) {
          yield* fs.makeDirectory(cwd);
          yield* run("git", ["init", "--quiet", "--initial-branch=main"], { cwd });
          yield* run("git", [...author, "commit", "--allow-empty", "-m", "Initial"], { cwd });
        }
        return yield* makeState(T3_HOME).cli([
          "project",
          "add",
          project,
          "--track",
          api,
          "--track",
          web,
        ]);
      }),
    );
    const projectId = /Added project (\S+) /.exec(added.stdout)?.[1];
    if (!projectId) throw new Error("The scenario project was not added");
    t3.trackProject(projectId);

    await t3.open("/");
    await screen.getByRole("textbox").fill("Keep this draft");
    const picker = screen.getByRole("button", /^Repositories in the new worktree/);
    await picker.tap();
    await screen.getByRole("menuitemcheckbox", "web", { exact: true }).tap();
    await browser.keyboard.press("Escape");
    await picker.filter({ hasText: "1 repository" }).waitFor();

    await screen.getByRole("button", "Settings", { exact: true }).tap();
    const dialog = browser.locator('[role="dialog"]');
    await dialog.getByText("Projects", { exact: true }).first().tap();
    await screen.getByRole("button", "Project scope: All projects").tap();
    await screen.getByRole("menuitemradio", /^demo/).tap();
    const remove = screen.getByRole("button", "Remove api from the project");
    await remove.tap();
    await remove.waitFor({ state: "hidden" });
    await browser.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });

    // Opening the picker refreshes it and would hide the stale selection used by Send.
    try {
      await expect(picker).toContainText("No repositories");
      await expect(screen.getByRole("textbox")).toHaveValue("Keep this draft");
    } finally {
      await app.screenshot("selection-after-untracking");
    }
  },
);
