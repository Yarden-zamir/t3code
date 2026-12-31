import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { buildThreadRuleContext } from "./threadRules.ts";
import { buildUpNextSnapshot } from "./upNextSnapshot.ts";
import { createUpNext, EMPTY_UP_NEXT, type UpNextState } from "./upNextState.ts";

const NOW = "2026-12-27T12:00:00.000Z";
const environmentId = EnvironmentId.make("mac");

const shell = (id: string, minutesAgo: number, more: Partial<EnvironmentThreadShell> = {}) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    title: id,
    pendingBackgroundTasks: [],
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    runtime: null,
    latestRun: {
      runId: RunId.make(`run-${id}`),
      status: "completed",
      completedAt: DateTime.formatIso(DateTime.makeUnsafe(Date.parse(NOW) - minutesAgo * 60_000)),
    },
    lastVisitedAt: null,
    archivedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    source: { createdBy: "user", pendingRuntimeRequest: null },
    ...more,
  }) as unknown as EnvironmentThreadShell;

/** A client with the threads of `shells`. Opening a thread or settling one publishes again. */
function client(
  initial: ReadonlyArray<EnvironmentThreadShell>,
  drafts: ReadonlyArray<string> = [],
) {
  let state: UpNextState = EMPTY_UP_NEXT;
  let shells = initial;
  let open: string | null = null;
  const opened: string[] = [];
  const upNext = createUpNext({
    store: {
      getState: () => state,
      setState: (patch) => {
        state = { ...state, ...patch };
      },
    },
    hasDraft: (key) => drafts.includes(key.slice(4)),
    openNewThread: () => opened.push("new"),
  });
  const publish = () => {
    const key = open === null ? null : `mac:${open}`;
    upNext.publishUpNext(
      buildUpNextSnapshot<never>({
        shells,
        listed: shells,
        isOnline: ({ id }) => !id.startsWith("offline"),
        helpers: new Map(),
        drafts: new Set(drafts.map((id) => `mac:${id}`)),
        queued: state.queued,
        ignoresRead: true,
        pinnedFirst: true,
        rules: { rows: null, leaveOut: [] },
        context: buildThreadRuleContext([], NOW),
        tabs: "all",
        tabNames: new Map(),
        tabIdOf: () => "",
        inOpenTab: () => true,
        route: open === null ? null : { environmentId, threadId: ThreadId.make(open) },
        routeKey: key,
        openKey: key,
        fromList: true,
        live: [],
        phase: "connected",
        machines: [],
        projects: [],
        navigate: ({ threadId }) => {
          opened.push(threadId);
          show(threadId);
        },
      }),
    );
  };
  const show = (id: string | null) => {
    open = id;
    publish();
  };
  publish();
  return {
    upNext,
    opened,
    show,
    replace: (next: ReadonlyArray<EnvironmentThreadShell>) => {
      shells = next;
      publish();
    },
    state: () => state,
  };
}

describe("going through Up next", () => {
  const pinned = shell("pinned", 1, { pinnedAt: NOW });
  const threads = [shell("new", 5), shell("old", 50), pinned, shell("offline", 90)];

  it("goes from the pinned thread to the longest wait, and around at the end", () => {
    const { upNext, opened, show, state } = client(threads);
    expect(state().round.order).toEqual(["mac:pinned", "mac:old", "mac:new"]);
    expect(state().snapshot?.offline.map(({ key }) => key)).toEqual(["mac:offline"]);
    show("pinned");
    for (let press = 0; press < 3; press += 1) upNext.goOn({ kind: "press" });
    expect(opened).toEqual(["old", "new", "pinned"]);
  });

  it("goes on below a thread that was settled", () => {
    const { upNext, opened, show, replace, state } = client(threads);
    show("old");
    upNext.goOn({ kind: "parked", keys: new Set(["mac:old"]) });
    replace(
      threads.map((item) =>
        item.id === "old" ? shell("old", 50, { settledOverride: "settled" }) : item,
      ),
    );
    expect(opened).toEqual(["new"]);
    expect(state().round.order).toEqual(["mac:pinned", "mac:new"]);
  });

  it("goes on once after a send, and not when the user already left", () => {
    const { upNext, opened, show } = client(threads);
    show("pinned");
    const leave = upNext.goOnAfterSend("mac:pinned");
    leave?.();
    leave?.();
    expect(opened).toEqual(["old"]);
    const late = upNext.goOnAfterSend("mac:old");
    show("new");
    late?.();
    expect(opened).toEqual(["old"]);
  });

  it("notes a thread that it opens with an unsent message", () => {
    const { upNext, show, state } = client(threads, ["old"]);
    show("new");
    upNext.goOn({ kind: "press" });
    expect(state().passingDraft).toBe(null);
    upNext.goOn({ kind: "press" });
    expect(state().snapshot?.routeKey).toBe("mac:old");
    expect(state().passingDraft).toBe("mac:old");
  });
});
