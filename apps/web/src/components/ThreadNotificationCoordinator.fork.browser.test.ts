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
import { environmentShell } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import { useUiStateStore } from "../uiStateStore";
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

function thread(id: string, request: string | null = null) {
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
    status: "running",
    pendingRuntimeRequest: request && { id: request, kind: "command", createdAt: AT },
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
  const toasts = new Map<string, { readonly text: string; readonly gone: () => void }>();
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
  });
  stack.defer(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
  const resetScope = () =>
    useUiStateStore.setState({ sidebarProjectScopeKeys: [], sidebarExcludedEnvironmentIds: [] });
  resetScope();
  stack.defer(resetScope);
  const router = {
    state: { matches: [{ params: {} }] },
    navigate: () => undefined,
    subscribe: () => () => undefined,
  } as unknown as AnyRouter;
  return {
    setThreads,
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
    removeMachine: () => feed(environmentSummaries.environmentIdsAtom, []),
    shown: () => [...toasts.values()].map(({ text }) => text),
    closeToast: (text: string) => close([...toasts].find(([, toast]) => toast.text === text)![0]),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

const NAMES = ["a", "b", "c", "d"];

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
