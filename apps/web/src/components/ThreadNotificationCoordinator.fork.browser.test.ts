import type { AnyRouter } from "@tanstack/react-router";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { __setClientSettingsForTests } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "../state/presentation";
import { environmentProjects } from "../state/projects";
import { primaryServerConfigAtom, primaryServerSettingsAtom } from "../state/server";
import { environmentShell } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import { useUiStateStore } from "../uiStateStore";
import { useSidebarTabStore } from "./sidebar/sidebarTabStore";
import { terminalSummariesAtom } from "./ForkTerminalThreadNotifications";
import { startThreadNotifications } from "./ThreadNotificationCoordinator";
import { toastManager } from "./ui/toast";

const ONE = EnvironmentId.make("one");
const AT = DateTime.makeUnsafe("2026-12-30T07:00:00.000Z");
const project = {
  id: "project",
  environmentId: ONE,
  title: "project",
  workspaceRoot: "/repo/project",
  repositoryIdentity: null,
};

function thread(
  id: string,
  request: string | null = null,
  kind = "command",
  completedAt: DateTime.Utc | null = null,
) {
  return {
    id,
    title: id,
    projectId: "project",
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: `run-${id}`,
    activeRunId: null,
    status: completedAt ? "completed" : "running",
    ...(completedAt && { latestRunCompletedAt: completedAt }),
    pendingRuntimeRequest: request && { id: request, kind, createdAt: AT },
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: AT,
    updatedAt: AT,
    latestRunRequestedAt: AT,
    latestRunStartedAt: AT,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

/** The coordinator with threads and terminals that the test sets. No connection runs. */
function setup() {
  const stack = new DisposableStack();
  const registry = AtomRegistry.make();
  stack.defer(() => registry.dispose());
  const sources = new Map<unknown, Atom.Writable<unknown>>();
  const feed = (atom: unknown, value: unknown) => {
    const source = sources.get(atom);
    if (source) return registry.set(source, value);
    sources.set(atom, Atom.keepAlive(Atom.make(value)));
  };
  const fed = <A>(atom: Atom.Atom<A>) => (sources.get(atom) ?? atom) as Atom.Atom<A>;
  const setThreads = (...threads: ReturnType<typeof thread>[]) => {
    feed(
      environmentThreadShells.visibleThreadShellsAtom,
      threads.map((row) => ({ ...row, environmentId: ONE, archivedAt: null })),
    );
    feed(environmentThreadShells.threadRefsAtom, []);
    feed(environmentShell.stateValueAtom(ONE), {
      status: "live",
      snapshot: Option.some({ threads }),
    });
  };
  const loseTerminals = () => feed(terminalSummariesAtom(ONE), null);
  const loseConnection = () =>
    feed(environmentShell.stateValueAtom(ONE), { status: "stale", snapshot: Option.none() });
  const ring = (...threadIds: string[]) =>
    feed(
      terminalSummariesAtom(ONE),
      threadIds.map((threadId) => ({
        threadId,
        terminalId: "term-1",
        attention: { kind: "bell", at: `${threadId}-rings` },
      })),
    );
  feed(environmentSummaries.environmentIdsAtom, [ONE]);
  feed(environmentProjects.projectsAtom, [project]);
  feed(environmentThreadShells.pendingSubagentRequestsAtom(ONE), new Map());
  feed(environmentThreadShells.delegatedUnderParentAtom, new Set());
  feed(environmentThreadShells.hiddenThreadKeysAtom, new Set());
  feed(environmentThreadShells.anyEnvironmentHidingAtom, false);
  ring();

  // The tabs read the registry of the app.
  const readApp = appAtomRegistry.get.bind(appAtomRegistry);
  stack.use(
    vi
      .spyOn(appAtomRegistry, "get")
      .mockImplementation((atom) => (sources.has(atom) ? registry.get(fed(atom)) : readApp(atom))),
  );
  stack.use(vi.spyOn(document, "hasFocus").mockReturnValue(true));
  const toasts = new Map<
    string,
    { readonly text: string; readonly title: string; readonly gone: () => void }
  >();
  let count = 0;
  const close = (id?: string) => {
    const toast = toasts.get(id ?? "");
    toasts.delete(id ?? "");
    toast?.gone();
  };
  stack.use(
    vi.spyOn(toastManager, "add").mockImplementation((options) => {
      const id = `toast-${(count += 1)}`;
      toasts.set(id, {
        text: String(options.description),
        title: String(options.title),
        gone: () => options.onClose?.(),
      });
      return id;
    }),
  );
  stack.use(vi.spyOn(toastManager, "close").mockImplementation(close));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    notificationMode: "off",
    inAppNotificationsEnabled: true,
    inAppNotificationAttentionStays: true,
    sidebarTabsEnabled: true,
  });
  stack.defer(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
  const resetScope = () =>
    useUiStateStore.setState({ sidebarProjectScopeKeys: [], sidebarExcludedEnvironmentIds: [] });
  resetScope();
  stack.defer(resetScope);
  stack.defer(() => useSidebarTabStore.setState({ tabId: "default" }));
  const router = {
    state: { matches: [{ params: {} }] },
    navigate: () => undefined,
    subscribe: () => () => undefined,
  } as unknown as AnyRouter;
  return {
    setThreads,
    setProjects: (...projects: unknown[]) => feed(environmentProjects.projectsAtom, projects),
    setRequests: (requests: ReadonlyMap<string, unknown>) =>
      feed(environmentThreadShells.pendingSubagentRequestsAtom(ONE), requests),
    loseTerminals,
    loseConnection,
    ring,
    start: () => {
      stack.defer(
        startThreadNotifications(
          {
            get: (atom) => registry.get(fed(atom)),
            subscribe: (atom, listener, options) =>
              registry.subscribe(fed(atom), listener, options),
          } as AtomRegistry.AtomRegistry,
          router,
        ),
      );
    },
    titles: () => [...toasts.values()].map(({ title }) => title),
    /** Whether the open tab mutes the threads of the test. */
    mute: (isMuted: boolean) => {
      feed(primaryServerConfigAtom, {});
      feed(primaryServerSettingsAtom, {
        sidebarTabs: {
          tabs: [{ id: "open", name: "Open", rules: [], mutesOtherTabs: true }],
          assignments: {},
          defaultTab: {},
        },
      });
      useSidebarTabStore.setState({ tabId: isMuted ? "open" : "default" });
    },
    removeMachine: () => feed(environmentSummaries.environmentIdsAtom, []),
    shown: () => [...toasts.values()].map(({ text }) => text),
    titleOf: (text: string) => [...toasts.values()].find((toast) => toast.text === text)?.title,
    closeToast: (text: string) => close([...toasts].find(([, toast]) => toast.text === text)![0]),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

const NAMES = ["a", "b", "c", "d"];

/** The gate announces after a promise, and the list fills a free place after another one. */
const settled = async () => {
  for (const _turn of Array.from({ length: 10 })) await Promise.resolve();
};

describe("notifications that wait", () => {
  it.each([
    ["was answered on another device", null, ["b", "c"]],
    ["was answered, and another one waits", "request-2", ["b", "c", "a"]],
    ["still waits", "request-a", ["b", "c", "a"]],
  ] as const)("an approval that %s", async (_name, request, shown) => {
    using app = setup();
    app.setThreads(...NAMES.map((name) => thread(name)));
    app.start();
    // Only three show at a time, so the first one waits, like in a tab that is muted.
    for (let asking = 1; asking <= NAMES.length; asking += 1) {
      app.setThreads(
        ...NAMES.map((name, at) => thread(name, at < asking ? `request-${name}` : null)),
      );
      await vi.waitFor(() => expect(app.shown()).toContain(NAMES[asking - 1]));
    }
    expect(app.shown()).toEqual(["b", "c", "d"]);
    app.setThreads(
      ...NAMES.map((name) => thread(name, name === "a" ? request : `request-${name}`)),
    );
    if (request === "request-2") await vi.waitFor(() => expect(app.shown()).toContain("a"));
    else app.closeToast("d");
    await Promise.resolve();
    if (request === "request-2") expect(app.shown().filter((name) => name === "a")).toHaveLength(1);
    else expect(app.shown()).toEqual(shown);
  });
});

describe("what a waiting notification says", () => {
  /** Four threads ask, so the first one waits. */
  async function waiting(app: ReturnType<typeof setup>) {
    app.setThreads(...NAMES.map((name) => thread(name)));
    app.start();
    for (let asking = 1; asking <= NAMES.length; asking += 1) {
      app.setThreads(
        ...NAMES.map((name, at) => thread(name, at < asking ? `request-${name}` : null)),
      );
      await vi.waitFor(() => expect(app.shown()).toContain(NAMES[asking - 1]));
    }
    expect(app.shown()).toEqual(["b", "c", "d"]);
  }
  const asking = (first: ReturnType<typeof thread>) => [
    first,
    ...NAMES.slice(1).map((name) => thread(name, `request-${name}`)),
  ];

  it("comes back to an older question after a newer one was answered elsewhere", async () => {
    using app = setup();
    const more = ["e", "f", "g"];
    const ask = async (first: string, others: readonly string[], shows: string) => {
      const all = [...NAMES.slice(1), ...more];
      app.setThreads(
        thread("a", first),
        ...all.map((name) => thread(name, others.includes(name) ? `request-${name}` : null)),
      );
      await vi.waitFor(() => expect(app.shown()).toContain(shows));
    };
    app.setThreads(...[...NAMES, ...more].map((name) => thread(name)));
    app.start();
    await ask("request-a", [], "a");
    for (const at of [2, 3, 4]) await ask("request-a", NAMES.slice(1, at), NAMES[at - 1]!);
    // The newer question takes the place of the older one, and then waits too.
    await ask("newer", NAMES.slice(1), "a");
    for (const at of [1, 2, 3]) {
      await ask("newer", [...NAMES.slice(1), ...more.slice(0, at)], more[at - 1]!);
    }
    expect(app.shown()).toEqual(more);
    app.setThreads(
      thread("a", "request-a"),
      ...[...NAMES.slice(1), ...more].map((name) => thread(name)),
    );
    for (const name of more) app.closeToast(name);
    await vi.waitFor(() => expect(app.shown()).toEqual(["a"]));
  });

  it("names what the thread asks when it shows", async () => {
    using app = setup();
    await waiting(app);
    app.setThreads(...asking(thread("a", "request-a", "user_input")));
    app.closeToast("d");
    await vi.waitFor(() => expect(app.titleOf("a")).toBe("Input needed"));
  });

  it("waits while the connection is away, and shows once it is back", async () => {
    using app = setup();
    await waiting(app);
    app.loseConnection();
    app.closeToast("d");
    await Promise.resolve();
    expect(app.shown()).toEqual(["b", "c"]);
    app.setThreads(...asking(thread("a", "request-a")));
    await vi.waitFor(() => expect(app.shown()).toContain("a"));
  });

  it("shows once when the machine comes back with another question", async () => {
    using app = setup();
    await waiting(app);
    app.closeToast("d");
    app.closeToast("c");
    // "a" shows now. Three newer ones push it back.
    await vi.waitFor(() => expect(app.shown()).toEqual(["b", "a"]));
    app.closeToast("b");
    app.closeToast("a");
    app.setThreads(...NAMES.map((name) => thread(name)));
    app.setThreads(thread("a", "again"), ...NAMES.slice(1).map((name) => thread(name)));
    await vi.waitFor(() => expect(app.shown()).toEqual(["a"]));
    for (const [at, name] of NAMES.slice(1).entries()) {
      app.setThreads(
        thread("a", "again"),
        ...NAMES.slice(1).map((other, index) =>
          thread(other, index <= at ? `more-${other}` : null),
        ),
      );
      await vi.waitFor(() => expect(app.shown()).toContain(name));
    }
    expect(app.shown()).toEqual(["b", "c", "d"]);
    app.loseConnection();
    app.closeToast("d");
    app.closeToast("c");
    app.setThreads(
      thread("a", "other"),
      ...NAMES.slice(1).map((name) => thread(name, `more-${name}`)),
    );
    await vi.waitFor(() => expect(app.shown()).toContain("a"));
    await settled();
    expect(app.shown().filter((name) => name === "a")).toHaveLength(1);
  });

  it("does not announce an old completion after the question was answered elsewhere", async () => {
    using app = setup();
    const done = thread("a", null, "command", AT);
    const others = (count: number) =>
      NAMES.slice(1).map((name, at) => thread(name, at < count ? `request-${name}` : null));
    app.setThreads(done, ...others(0));
    app.start();
    const asks = thread("a", "request-a", "command", AT);
    app.setThreads(asks, ...others(0));
    await vi.waitFor(() => expect(app.shown()).toEqual(["a"]));
    for (const count of [1, 2, 3]) {
      app.setThreads(asks, ...others(count));
      await vi.waitFor(() => expect(app.shown()).toContain(NAMES[count]));
    }
    expect(app.shown()).toEqual(["b", "c", "d"]);
    app.setThreads(done, ...others(3));
    app.closeToast("d");
    await settled();
    expect(app.shown()).toEqual(["b", "c"]);
  });

  it.each([
    ["in front", false],
    ["muted", true],
  ] as const)(
    "keeps the first of two questions of one moment, with the tab %s",
    async (_tab, isMuted) => {
      using app = setup();
      app.setThreads(thread("a"));
      app.start();
      app.mute(isMuted);
      app.setThreads(thread("a", "first"));
      app.setThreads(thread("a", "second", "user_input"));
      await settled();
      // The second one was answered on another device, so the first one is open again.
      app.setThreads(thread("a", "first"));
      await settled();
      app.mute(false);
      await vi.waitFor(() => expect(app.titles()).toContain("Approval needed"));
    },
  );

  it("shows only the failure when the run of an approval failed before its text loaded", async () => {
    using app = setup();
    app.setThreads(thread("a"));
    app.start();
    app.setThreads(thread("a", "gone"));
    app.setThreads({ ...thread("a"), status: "failed" });
    await vi.waitFor(() => expect(app.titles()).toContain("Thread failed"));
    await settled();
    expect(app.titles()).toEqual(["Thread failed"]);
  });

  it("shows nothing for a request that was withdrawn before its text loaded", async () => {
    using app = setup();
    app.setThreads(thread("a"));
    app.start();
    app.setThreads(thread("a", "short"));
    app.setThreads(thread("a"));
    await settled();
    expect(app.shown()).toEqual([]);
    app.setThreads(thread("a", "stays"));
    await vi.waitFor(() => expect(app.shown()).toEqual(["a"]));
  });

  it("forgets a waiting one when only a question from before the start is left", async () => {
    using app = setup();
    const old = thread("a", "old");
    const others = (count: number) =>
      NAMES.slice(1).map((name, at) => thread(name, at < count ? `request-${name}` : null));
    app.setThreads(old, ...others(0));
    app.start();
    app.setThreads(thread("a", "newer"), ...others(0));
    await vi.waitFor(() => expect(app.shown()).toEqual(["a"]));
    for (const count of [1, 2, 3]) {
      app.setThreads(thread("a", "newer"), ...others(count));
      await vi.waitFor(() => expect(app.shown()).toContain(NAMES[count]));
    }
    app.setThreads(old, ...others(3));
    app.closeToast("d");
    await settled();
    // A place is free, and the newer question is open again without an announcement.
    app.setThreads(thread("a", "newer"), ...others(3));
    await settled();
    expect(app.shown()).toEqual(["b", "c"]);
  });

  it("keeps a bell while the terminals cannot be read", async () => {
    using app = setup();
    app.setThreads(...NAMES.map((name) => thread(name)));
    app.start();
    app.ring(...NAMES);
    expect(app.shown()).toEqual(["b", "c", "d"]);
    app.loseTerminals();
    app.closeToast("d");
    await Promise.resolve();
    expect(app.shown()).toEqual(["b", "c"]);
    app.ring(...NAMES);
    expect(app.shown()).toEqual(["b", "c", "a"]);
  });
});

describe("hidden projects", () => {
  const archived = { ...project, id: "old", workspaceRoot: "/repo/old", archivedAt: AT };
  const hideProject = () =>
    useUiStateStore.setState({
      sidebarProjectScopeKeys: ["one:/repo/project"],
      sidebarProjectScopeOperator: "is_not",
    });

  it("stay quiet next to an archived project, whose listed threads still notify", () => {
    using app = setup();
    app.setProjects(project, archived);
    app.setThreads(thread("hidden"), { ...thread("listed"), projectId: "old" });
    app.start();
    hideProject();
    app.ring("hidden", "listed");
    expect(app.shown()).toEqual(["listed"]);
    useUiStateStore.setState({ sidebarProjectScopeOperator: "is" });
  });
});

describe("terminal notifications", () => {
  it("follow the hidden projects and machines, without a replay", () => {
    using app = setup();
    app.setThreads(thread("shell"), thread("build"), thread("logs"));
    app.start();
    useUiStateStore.setState({ sidebarExcludedEnvironmentIds: [ONE] });
    app.ring("shell");
    expect(app.shown()).toEqual([]);
    useUiStateStore.setState({
      sidebarExcludedEnvironmentIds: [],
      sidebarProjectScopeKeys: ["one:/repo/project"],
      sidebarProjectScopeOperator: "is_not",
    });
    app.ring("shell", "build");
    expect(app.shown()).toEqual([]);
    useUiStateStore.setState({ sidebarProjectScopeKeys: [], sidebarProjectScopeOperator: "is" });
    expect(app.shown()).toEqual([]);
    app.ring("shell", "build", "logs");
    expect(app.shown()).toEqual(["logs"]);
    useUiStateStore.setState({ sidebarExcludedEnvironmentIds: [ONE] });
    expect(app.shown()).toEqual([]);
  });

  it("go when their machine is removed", () => {
    using app = setup();
    app.setThreads(thread("shell"));
    app.start();
    app.ring("shell");
    expect(app.shown()).toEqual(["shell"]);
    app.removeMachine();
    expect(app.shown()).toEqual([]);
  });
});
