import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ShellThreadStatus,
} from "@t3tools/contracts/orchestrationV2";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "vite-plus/test";

import {
  countRunningAgentTurns,
  countRunningTerminalPrograms,
  idleInstallOffer,
  nextAutomaticArm,
  readStoredArm,
  storeArm,
  tryIdleInstall,
} from "./desktopUpdateIdleInstall.logic";

const primary = EnvironmentId.make("primary");
const remote = EnvironmentId.make("remote");
const downloaded = {
  status: "downloaded",
  availableVersion: "1.2.4",
  downloadedVersion: "1.2.4",
  errorContext: null,
} as DesktopUpdateState;

function thread(
  environmentId: EnvironmentId,
  status: OrchestrationV2ShellThreadStatus,
  pendingBackgroundTasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask> = [],
) {
  return { environmentId, source: { status }, pendingBackgroundTasks };
}

describe("countRunningAgentTurns", () => {
  it("counts turns that are queued or in progress, not drained or finished ones", () => {
    const threads = (
      [
        "preparing",
        "queued",
        "starting",
        "running",
        "waiting",
        "idle",
        "completed",
        "interrupted",
        "failed",
        "cancelled",
        "rolled_back",
      ] as const
    ).map((status) => thread(primary, status));

    expect(countRunningAgentTurns(threads, primary)).toBe(4);
  });

  it("counts a finished turn whose background command runs, as the server update does", () => {
    const threads = [
      thread(primary, "completed", [{ taskId: "typecheck", kind: "command" }]),
      // The restart continuation resumes these, so they do not hold the update.
      thread(primary, "completed", [
        { taskId: "watch", kind: "monitor" },
        { taskId: "child", kind: "subagent" },
      ]),
    ];

    expect(countRunningAgentTurns(threads, primary)).toBe(1);
  });

  it("counts only the environment that the update restarts", () => {
    const threads = [thread(primary, "running"), thread(remote, "running")];

    expect(countRunningAgentTurns(threads, primary)).toBe(1);
    expect(countRunningAgentTurns(threads, null)).toBe(0);
  });
});

describe("countRunningTerminalPrograms", () => {
  it("counts the terminal threads of the restarted environment whose program runs", () => {
    const running = { status: "running", attention: null, running: true, failedAt: null } as const;
    const threads = [
      { environmentId: primary, terminal: running },
      { environmentId: primary, terminal: { ...running, running: false } },
      // An agent thread has no terminal state.
      { environmentId: primary },
      { environmentId: remote, terminal: running },
    ];

    expect(countRunningTerminalPrograms(threads, primary)).toBe(1);
    expect(countRunningTerminalPrograms(threads, null)).toBe(0);
  });
});

describe("nextAutomaticArm", () => {
  const automaticArm = { at: 1, by: "automatic" } as const;
  const userArm = { at: 1, by: "user" } as const;

  it("arms for a download in automatic mode and keeps a running wait", () => {
    expect(nextAutomaticArm(null, true, "ready", 5)).toEqual({ at: 5, by: "automatic" });
    expect(nextAutomaticArm(null, true, "pending", 5)).toBeNull();
    expect(nextAutomaticArm(userArm, true, "ready", 5)).toBe(userArm);
  });

  it("keeps a wait and its start over a reload of the window", () => {
    const items = new Map<string, string>();
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    };
    expect(readStoredArm(storage)).toBeNull();
    storeArm(storage, automaticArm);
    const reloaded = readStoredArm(storage);
    expect(reloaded).toEqual(automaticArm);
    // The terminal hold counts from the start of the wait, so a newer download keeps it.
    expect(nextAutomaticArm(reloaded, true, "pending", 5)).toBe(reloaded);
    expect(nextAutomaticArm(reloaded, true, "ready", 5)).toBe(reloaded);
    storeArm(storage, null);
    expect(readStoredArm(storage)).toBeNull();
  });

  it("cancels an automatic wait in manual mode, not a wait that the user chose", () => {
    expect(nextAutomaticArm(automaticArm, false, "ready", 5)).toBeNull();
    expect(nextAutomaticArm(userArm, false, "ready", 5)).toBe(userArm);
  });

  it("ends every wait when the feed has no update any more", () => {
    const gone = idleInstallOffer({ ...downloaded, status: "up-to-date", downloadedVersion: null });
    expect(nextAutomaticArm(automaticArm, true, gone, 5)).toBeNull();
    expect(nextAutomaticArm(userArm, true, gone, 5)).toBeNull();
  });

  it("does not offer a version again whose install failed", () => {
    expect(idleInstallOffer(downloaded)).toBe("ready");
    // A later check clears the error, but not the mark.
    expect(idleInstallOffer({ ...downloaded, installNeedsClick: "failed" })).toBe("pending");
  });
});

describe("tryIdleInstall", () => {
  /** `onCheck` runs during the slow part, `onInstall` when the desktop app gets the install. */
  function setup(
    options: {
      by?: "user" | "automatic";
      state?: DesktopUpdateState;
      onCheck?: () => { failed?: true } | void;
      onInstall?: () => void;
    } = {},
  ) {
    const world = {
      state: options.state ?? downloaded,
      busy: false,
      armed: true,
      steps: [] as string[],
    };
    const bridge = {
      getUpdateState: async () => world.state,
      checkBeforeUpdateInstall: async () => {
        world.steps.push("prepare");
        return { newerVersion: null, ...options.onCheck?.() };
      },
    };
    const attempt = async () => {
      world.steps = [];
      await tryIdleInstall(
        bridge,
        { at: 1, by: options.by ?? "automatic" },
        {
          isArmed: () => world.armed,
          disarm: () => {
            world.armed = false;
          },
          mayInstall: async () => {
            world.steps.push("ask");
            return !world.busy;
          },
          download: async () => {
            world.steps.push("download");
            world.state = downloaded;
            return "1.2.4";
          },
          prepareNewest: async (version) => version,
          lockInput: () => {
            world.steps.push("lock");
            return () => void world.steps.push("unlock");
          },
          install: async (version) => {
            world.steps.push(`install ${version}`);
            options.onInstall?.();
          },
        },
      );
    };
    return { world, attempt };
  }

  it("asks last, after everything slow, while the window takes no input", async () => {
    const { world, attempt } = setup();
    await attempt();
    expect(world.steps).toEqual(["ask", "prepare", "lock", "ask", "install 1.2.4", "unlock"]);
  });

  it("keeps waiting while the answer is no, as after a reload with a running agent", async () => {
    const { world, attempt } = setup();
    world.busy = true;
    await attempt();
    expect(world).toMatchObject({ armed: true, steps: ["ask"] });
    world.busy = false;
    await attempt();
    expect(world.steps).toContain("install 1.2.4");
  });

  it("does not install when work starts during the slow part", async () => {
    const { world, attempt } = setup({
      onCheck: () => {
        world.busy = true;
      },
    });
    await attempt();
    expect(world).toMatchObject({
      armed: true,
      steps: ["ask", "prepare", "lock", "ask", "unlock"],
    });
  });

  it("does not install when a switch to manual ends the wait in between", async () => {
    const { world, attempt } = setup({
      onCheck: () => {
        world.armed = false;
      },
    });
    await attempt();
    expect(world.steps).toEqual(["ask", "prepare", "lock", "ask", "unlock"]);
  });

  it("goes back to waiting after the download of a newer version", async () => {
    const newer = { ...downloaded, availableVersion: "1.2.5", downloadedVersion: "1.2.5" };
    const { world, attempt } = setup({
      onCheck: () => {
        world.state = newer;
      },
    });
    await attempt();
    expect(world).toMatchObject({ armed: true, steps: ["ask", "prepare"] });
    await attempt();
    expect(world.steps).toContain("install 1.2.5");
  });

  it("goes back to waiting when the desktop app refuses, and ends the wait on a failure", async () => {
    const refused = setup();
    await refused.attempt();
    expect(refused.world.armed).toBe(true);
    const failed = setup({
      onInstall: () => {
        failed.world.state = {
          ...downloaded,
          errorContext: "install",
          installNeedsClick: "failed",
        };
      },
    });
    await failed.attempt();
    expect(failed.world.armed).toBe(false);
    const unprepared = setup({ onCheck: () => ({ failed: true }) });
    await unprepared.attempt();
    expect(unprepared.world).toMatchObject({ armed: false, steps: ["ask", "prepare"] });
  });

  it("downloads a missing file only for a wait that the user chose, and waits again", async () => {
    const lost = { ...downloaded, status: "available", downloadedVersion: null } as const;
    const automatic = setup({ state: lost });
    await automatic.attempt();
    expect(automatic.world.steps).toEqual([]);
    const user = setup({ state: lost, by: "user" });
    await user.attempt();
    expect(user.world).toMatchObject({ armed: true, steps: ["download"] });
  });

  it("leaves an install that needs a click to the user", async () => {
    const { world, attempt } = setup({ state: { ...downloaded, installNeedsClick: "failed" } });
    await attempt();
    expect(world.steps).toEqual([]);
  });

  it("ends the wait beside a WSL backend, also one that the user chose", async () => {
    const { world, attempt } = setup({
      by: "user",
      state: { ...downloaded, installNeedsClick: "wsl" },
    });
    await attempt();
    expect(world).toMatchObject({ armed: false, steps: [] });
  });
});
