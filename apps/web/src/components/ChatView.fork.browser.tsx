import appCss from "~/index.css?inline";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { environmentCatalog } from "~/connection/catalog";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import { startDraftInGroup } from "~/lib/startDraftInGroup";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { environmentThreadDetails } from "~/state/threads";
import {
  answerRpc,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
  handlers,
  installFakeEnvironment,
  PROJECT_ID,
  publishFakeServerConfig,
  pushThreadEvent,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import {
  addPreparingComposerImages,
  joinPreparedImagesToDraft,
  removePreparingComposerImages,
} from "./chat/preparingComposerImages";
import { act, render } from "../../test/render";
import "./PinnedSkills.fork.browser";
import "../machineMap/saveForAll.fork.browser";
import "./ChatView.sendDestination.fork.browser";

it("restores Subagents when switching threads and shows each row's hover details", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  const first = threadWithHistory("first", 1);
  const parent = threadWithHistory("review", 1);
  const run = parent.runs[0]!;
  const reviewerTitle = "Layout reviewer";
  const memberTitle = "Check tests";
  const agent = {
    id: NodeId.make("reviewer"),
    threadId: parent.id,
    runId: run.id,
    parentNodeId: NodeId.make("root"),
    origin: "provider_native",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: run.providerInstanceId,
    providerThreadId: null,
    childThreadId: ThreadId.make("reviewer-thread"),
    nativeTaskRef: null,
    prompt: "Review the layout",
    title: reviewerTitle,
    model: run.modelSelection.model,
    status: "completed",
    result: "The layout fits",
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    updatedAt: run.requestedAt,
  } as const;
  const workflow = {
    ...agent,
    id: NodeId.make("workflow"),
    childThreadId: null,
    result: null,
    workflow: {
      name: "Checks",
      phases: [],
      agents: [{ index: 0, label: memberTitle, state: "completed", result: "Tests pass" }],
    },
  } as const;
  using _environment = installFakeEnvironment([
    first,
    { ...parent, subagents: [agent, workflow] },
    // A settled child whose thread is gone leaves the list, so the reviewer needs its thread.
    {
      ...threadWithHistory("reviewer-thread", 1),
      title: reviewerTitle,
      providerSubagentOf: parent.id,
    },
    { ...threadWithHistory("logs", 1), providerSubagentOf: parent.id },
  ]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Answer 0 for first.")).toBeVisible();

  const ref = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  await act(() => {
    useRightPanelStore.getState().open(ref, "diff");
    useRightPanelStore.getState().open(ref, "subagents");
  });
  await router.navigate({ to: `/${ENVIRONMENT_ID}/${parent.id}` });

  const panel = page.getByTestId("thread-subagents-panel");
  await expect.element(panel).toBeVisible();
  await expect.element(page.getByText("Answer 0 for review.")).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  const card = () => document.querySelector('[data-slot="preview-card-popup"]');
  await userEvent.hover(panel.getByText(reviewerTitle));
  await vi.waitFor(() => expect(card()?.textContent).toContain("The layout fits"));
  await panel.getByRole("button", { name: "Expand Checks" }).click();
  await userEvent.hover(panel.getByText(memberTitle));
  await vi.waitFor(() => expect(card()?.textContent).toContain("Tests pass"));
  await userEvent.hover(panel.getByText("Thread logs"));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
      "Thread logs",
    ),
  );
});

it("middle-click settles only the targeted sidebar thread when enabled", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1400, 900);
  const active = threadWithHistory("active", 1);
  const other = threadWithHistory("other", 1);
  using _environment = installFakeEnvironment([active, other], { acceptCommands: true });
  const settings = {
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  };
  __setClientSettingsForTests({ ...settings, sidebarMiddleClickToSettle: false });
  const pathname = `/${ENVIRONMENT_ID}/${active.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [pathname] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const key = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, other.id));
  const row = page.elementLocator(
    await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>(`[data-sidebar-row="${key}"]`);
      if (!element) throw new Error("Missing sidebar thread");
      return element;
    }),
  );
  const settlements = () =>
    dispatchedCommands().filter((command) => command.type === "thread.settle");
  const title = row.getByText(other.title, { exact: true });
  await userEvent.click(title, { button: "middle" });
  expect(settlements()).toEqual([]);
  __setClientSettingsForTests(settings);
  await userEvent.hover(row);
  await userEvent.click(row.getByRole("button", { name: "Settle thread", exact: true }), {
    button: "middle",
  });
  expect(settlements()).toEqual([]);
  await userEvent.click(title, { button: "middle" });
  await vi.waitFor(() =>
    expect(settlements()).toEqual([expect.objectContaining({ threadId: other.id })]),
  );
  expect(router.state.location.pathname).toBe(pathname);
});

it("a nested side chat in a panel opens its parent as a tab, and the host's side chat has no open action", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  const parent = threadWithHistory("nest-parent", 1);
  const sideChat = { ...threadWithHistory("nest-side", 1), sideChatOf: parent.id };
  const nested = { ...threadWithHistory("nest-inner", 1), sideChatOf: sideChat.id };
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  using _environment = installFakeEnvironment([parent, sideChat, nested]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${parent.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();

  const pane = page.getByTestId("side-thread-pane");
  await act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  await expect.element(pane.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();
  // Its parent is the panel's host, the view around it.
  expect(pane.getByRole("button", { name: "Open parent thread" }).elements()).toHaveLength(0);

  await act(() => useRightPanelStore.getState().openThread(parentRef, nested.id));
  await expect.element(pane.getByText(`Answer 0 for ${nested.id}.`)).toBeVisible();
  await pane.getByRole("button", { name: "Open parent thread" }).click();
  await expect.element(pane.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${parent.id}`);
});

/** Three accounts in one group, with the first signed out, and one outside it. */
const accountIds = ["claudeAgent", "claude_second", "claude_third", "claude_office"];
const accountModel = CLAUDE_PROVIDER.models[0]!.slug;
const installAccounts = (threads: Parameters<typeof installFakeEnvironment>[0], full?: object) =>
  installFakeEnvironment(threads, {
    providers: accountIds.map((instanceId, index) => ({
      ...CLAUDE_PROVIDER,
      instanceId,
      displayName: ["First", "Second", "Third", "Office"][index],
      auth: { status: index === 0 ? "unauthenticated" : "authenticated" },
      ...(index === 1 ? full : {}),
    })),
    settings: {
      providerInstances: Object.fromEntries(
        accountIds.map((id) => [id, { driver: "claudeAgent", enabled: true }]),
      ),
      defaultModelSelection: { instanceId: accountIds[0], model: accountModel },
      fallbackModelSelection: { instanceId: accountIds[3], model: accountModel },
      // Without one, the draft waits for the t3.json of the project before it sends.
      defaultThreadEnvMode: "local",
      instanceRollover: {
        enabled: false,
        groups: [{ id: "g", name: "Claude", instanceIds: accountIds.slice(0, 3) }],
      },
    },
  });
const accountOf = (draftId: DraftId) =>
  useComposerDraftStore.getState().getComposerDraft(draftId)?.activeProvider ?? null;
const openNewDraft = async (router: Awaited<ReturnType<typeof openApp>>["router"]) => {
  const project = { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID };
  return (await act(() => createNewThreadHandler(router)(project)))!.draftId;
};

it("starts each new draft on the first ready account of a group, and sends the account that was chosen", async () => {
  // A thread that started on an account which cannot start one now.
  const started = threadWithHistory("started", 1, {
    instanceId: ProviderInstanceId.make(accountIds[0]!),
    model: accountModel,
  });
  using _environment = installAccounts([started]);
  const sent: Array<string> = [];
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: { readonly modelSelection: { readonly instanceId: string } }) => {
      sent.push(input.modelSelection.instanceId);
      return Effect.never;
    },
  );
  await using app = await openApp(`/${ENVIRONMENT_ID}/${started.id}`);
  await expect.element(page.getByText("Answer 0 for started.")).toBeVisible();
  const first = await openNewDraft(app.router);
  expect(accountOf(first)).toBe("claude_second");

  await page
    .getByRole("button", { name: /Choose model|Claude/ })
    .first()
    .click();
  await page.getByRole("button", { name: /Account.*Second.*Ready/ }).click();
  const signedOut = page.getByRole("menuitemradio", { name: /First/ });
  await expect.element(signedOut).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("menuitemradio", { name: /Third/ }).click();
  await expect.poll(() => accountOf(first)).toBe("claude_third");
  // It stays when the group changes, and it is what the draft sends.
  await act(async () => publishFakeServerConfig({ settings: {} }));
  expect(accountOf(first)).toBe("claude_third");
  await act(() => useComposerDraftStore.getState().setPrompt(first, "hello"));
  await page.getByPlaceholder("Search models...").click();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Submit message" }).click();
  await expect.poll(() => sent).toEqual(["claude_third"]);

  const next = await openNewDraft(app.router);
  expect(next).not.toBe(first);
  expect(accountOf(next)).toBe("claude_second");
  expect(dispatchedCommands().map(({ type }) => type)).not.toContain("provider.switch");
});

it("the limit banner names, takes and waits for the account where the group starts", async () => {
  const session = { id: "five_hour", kind: "session", label: "session", usedPercent: 100 };
  const checkedAt = new Date().toISOString();
  const resetsAt = new Date(Date.now() + 4_000).toISOString();
  const other = threadWithHistory("beside-the-draft", 1);
  using _environment = installAccounts([other], {
    usageLimits: { checkedAt, windows: [{ ...session, resetsAt }] },
  });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${other.id}`);
  await expect.element(page.getByText(`Answer 0 for ${other.id}.`)).toBeVisible();
  const banner = page.getByText(/^Second is out of usage/);
  const taken = await openNewDraft(app.router);
  await expect.element(banner).toBeVisible();
  await page.getByRole("button", { name: /^Use / }).click();
  expect(accountOf(taken)).toBe("claude_second");
  // The next draft has no choice, so its banner goes when that account has room again.
  await act(() => useComposerDraftStore.getState().setPrompt(taken, "keeps this draft"));
  await openNewDraft(app.router);
  await expect.element(banner).toBeVisible();
  await expect.poll(() => banner.elements().length, { timeout: 6_000 }).toBe(0);
});

it("a remembered account that is gone gives way to the default, on the start of its group", async () => {
  const other = threadWithHistory("beside-the-draft", 1);
  using _environment = installAccounts([other]);
  await using app = await openApp(`/${ENVIRONMENT_ID}/${other.id}`);
  await expect.element(page.getByText(`Answer 0 for ${other.id}.`)).toBeVisible();
  const draftId = await openNewDraft(app.router);
  const gone = { instanceId: ProviderInstanceId.make("claude_gone"), model: accountModel };
  const project = { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID };
  await act(() => useComposerDraftStore.getState().setModelSelection(draftId, gone));
  await act(() => startDraftInGroup(draftId, project));
  expect(accountOf(draftId)).toBe("claude_second");
});

it("plain Enter bound to send and go to next still breaks a code line and picks a menu item", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  const thread = threadWithHistory("enter-next", 1);
  const next = threadWithHistory("enter-next-other", 1);
  using _environment = installFakeEnvironment([thread, next], {
    acceptCommands: true,
    keybindings: mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        {
          key: "enter",
          command: "composer.sendAndNextThread",
          when: "composerFocus && !draftThreadRoute && !turnRunning",
        },
      ]),
    ),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const sent = () => dispatchedCommands().filter((command) => command.type === "message.dispatch");

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("```{Enter}one{Enter}two");
  await vi.waitFor(() => expect(editor.element().textContent).toMatch(/one\s*two$/));
  for (let held = 0; held < 2; held++) {
    editor.element().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        repeat: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await userEvent.keyboard("held");
  }
  await vi.waitFor(() => expect(editor.element().textContent).toMatch(/two\s+held\s+held$/));
  expect(sent()).toEqual([]);

  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}{Backspace}done{Enter}");
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  await expect.element(page.getByText(`Answer 0 for ${next.id}.`)).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${next.id}`);

  await userEvent.click(editor);
  await userEvent.keyboard("/mod");
  await expect.element(page.getByRole("option").first()).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(editor.element().textContent).not.toContain("/mod"));
  expect(sent()).toHaveLength(1);
});

it("Ctrl+Enter on Linux sends the draft and goes to the next thread, not a queued message", async () => {
  await using stack = new AsyncDisposableStack();
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  stack.defer(() => platform.mockRestore());
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  const history = threadWithHistory("ctrl-enter", 1);
  const queuedRun = {
    ...history.runs[0]!,
    id: RunId.make("ctrl-enter-queued"),
    ordinal: 2,
    userMessageId: MessageId.make("ctrl-enter-queued-user"),
    status: "queued" as const,
    queueHeld: true,
    startedAt: null,
    completedAt: null,
  };
  // A stop holds the queued message, so the thread is idle.
  const stoppedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [stoppedRun, queuedRun] };
  const next = threadWithHistory("ctrl-enter-other", 1);
  using _environment = installFakeEnvironment([thread, next], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await expect.element(page.getByLabelText("Edit queued message")).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  const text = "my draft";
  await userEvent.keyboard(`${text}{Control>}{Enter}{/Control}`);
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "message.dispatch", text }),
    ),
  );
  await expect.element(page.getByText(`Answer 0 for ${next.id}.`)).toBeVisible();
  const types = dispatchedCommands().map((command) => command.type);
  expect(types).not.toContain("queued-message.promote-to-steer");
  expect(types).not.toContain("queued-run.start");
});

const working = (name: string, queued: boolean) => {
  const history = threadWithHistory(name, 1);
  const run = history.runs[0]!;
  return {
    ...history,
    runs: [
      { ...run, status: "running" as const, completedAt: null },
      ...(queued
        ? [
            {
              ...run,
              id: RunId.make(`${name}-queued`),
              ordinal: 2,
              userMessageId: MessageId.make(`${name}-queued-user`),
              status: "queued" as const,
              startedAt: null,
              completedAt: null,
            },
          ]
        : []),
    ],
  };
};

const askingForApproval = (name: string) => {
  const thread = working(name, false);
  return {
    ...thread,
    runtimeRequests: [
      {
        id: RuntimeRequestId.make(`${name}-request`),
        nodeId: NodeId.make(`${name}-node`),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command" as const,
        status: "pending" as const,
        responseCapability: {
          type: "live" as const,
          providerSessionId: ProviderSessionId.make(`${name}-session`),
        },
        createdAt: thread.runs[0]!.requestedAt,
        resolvedAt: null,
      },
    ],
  };
};

const heldQueue = (name: string) => {
  const { runs, ...thread } = working(name, true);
  return {
    ...thread,
    runs: [
      { ...runs[0]!, status: "interrupted" as const },
      { ...runs[1]!, queueHeld: true },
    ],
  };
};

const ENTER_GOES_ON = mergeWithDefaultKeybindings(
  compileResolvedKeybindingsConfig([
    {
      key: "enter",
      command: "composer.sendAndNextThread",
      when: "composerFocus && !draftThreadRoute && (!turnRunning || composerEmpty)",
    },
  ]),
);

it("Enter bound to send and go to next goes past a thread while the composer is empty", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  const busy = working("past-1-busy", true);
  const held = heldQueue("past-2-held");
  const asking = askingForApproval("past-3-approval");
  // The sidebar lists them by id.
  const last = threadWithHistory("past-4-last", 1);
  using _environment = installFakeEnvironment([busy, held, asking, last], {
    acceptCommands: true,
    keybindings: ENTER_GOES_ON,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const pathOf = (id: ThreadId) => `/${ENVIRONMENT_ID}/${id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [pathOf(busy.id)] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  const open = async (id: ThreadId) => {
    await expect.element(page.getByText(`Answer 0 for ${id}.`)).toBeVisible();
    expect(router.state.location.pathname).toBe(pathOf(id));
    await userEvent.click(editor);
  };
  const types = () => dispatchedCommands().map((command) => command.type);
  const actions = () =>
    types().filter((type) => /^(message|queued-|run\.|runtime-request)/.test(type));

  await open(busy.id);
  await expect.element(page.getByLabelText("Edit queued message")).toBeVisible();
  // A held key and a composition do not go on.
  for (const init of [{ repeat: true }, { isComposing: true }]) {
    editor.element().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  }
  expect(router.state.location.pathname).toBe(pathOf(busy.id));
  await userEvent.keyboard("{Enter}");
  await open(held.id);
  await userEvent.keyboard("{Enter}");
  await open(asking.id);
  await expect.element(page.getByRole("button", { name: /approve/i }).first()).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(router.state.location.pathname).toBe(pathOf(asking.id));

  await router.navigate({ to: pathOf(last.id) });
  await open(last.id);
  await userEvent.keyboard("{ControlOrMeta>}{Alt>}{Shift>}{Enter}{/Shift}{/Alt}{/ControlOrMeta}");
  await expect.element(page.getByText("No unread threads in view")).toBeVisible();
  expect(router.state.location.pathname).toBe(pathOf(last.id));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(router.state.location.pathname).toMatch(/^\/draft\//));
  const draftPath = router.state.location.pathname;
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  expect(router.state.location.pathname).toBe(draftPath);
  expect(actions()).toEqual([]);

  await router.navigate({ to: pathOf(busy.id) });
  await open(busy.id);
  await userEvent.keyboard("later{Enter}");
  await vi.waitFor(() => expect(actions()).toEqual(["message.dispatch"]));
  expect(router.state.location.pathname).toBe(pathOf(busy.id));
});

it("an empty Enter in a new draft does not hold back the message typed while t3.json loads", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1400, 900);
  const thread = threadWithHistory("beside-the-draft", 1);
  // Projects of their own: another test can have left a read of the shared project's file open.
  const slow = ProjectId.make("project-slow-file");
  const stuck = ProjectId.make("project-stuck-file");
  using _environment = installFakeEnvironment([thread], {
    extraProjects: [
      { id: slow, title: "slow" },
      { id: stuck, title: "stuck" },
    ],
  });
  const file = Promise.withResolvers<void>();
  using _files = answerRpc(WS_METHODS.projectsReadFile, ({ cwd }: { readonly cwd: string }) =>
    cwd.includes("stuck")
      ? Effect.never
      : Effect.promise(() => file.promise).pipe(
          Effect.as({
            relativePath: "t3.json",
            contents: '{"defaultThreadEnvMode":"worktree"}',
            byteLength: 35,
            truncated: false,
          }),
        ),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  // A worktree draft reads its base branch before it is sent.
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  const sent: string[] = [];
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: {
      readonly initialMessage?: { readonly text: string };
      readonly workspaceStrategy: { readonly type: string };
    }) => {
      sent.push(`${input.workspaceStrategy.type}: ${input.initialMessage?.text}`);
      return Effect.never;
    },
  );
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const openDraft = (projectId: ProjectId) =>
    act(() => createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId }));
  const editor = page.getByTestId("composer-editor");

  await openDraft(slow);
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await userEvent.keyboard("the real message");
  await page.getByRole("button", { name: "Submit message" }).click();
  await expect.element(page.getByRole("button", { name: "Submitting message" })).toBeDisabled();
  expect(page.getByText("Still sending your previous message.").query()).toBeNull();
  // Another press does not send it twice.
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveTextContent("the real message");
  expect(sent).toEqual([]);
  file.resolve();
  await vi.waitFor(() => expect(sent).toEqual(["worktree: the real message"]));

  // The same empty draft, opened again where no file is needed, does not wait for the first read.
  const first = await openDraft(stuck);
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${thread.id}` });
  await act(async () => publishFakeServerConfig({ settings: { defaultThreadEnvMode: "local" } }));
  expect(await openDraft(stuck)).toEqual(first);
  await userEvent.click(editor);
  await userEvent.keyboard("no file needed{Enter}");
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toMatch(/: no file needed$/);
});

it("a message that waits for t3.json is not sent once its draft moves or is emptied", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1400, 900);
  const from = ProjectId.make("project-waits-here");
  using _environment = installFakeEnvironment([], {
    extraProjects: [
      { id: from, title: "origin" },
      { id: ProjectId.make("project-moved-to"), title: "docs" },
    ],
  });
  const file = Promise.withResolvers<void>();
  using _files = answerRpc(WS_METHODS.projectsReadFile, ({ cwd }: { readonly cwd: string }) =>
    Effect.promise(async () => {
      if (cwd.includes("origin")) await file.promise;
      return { relativePath: "t3.json", contents: "", byteLength: 0, exists: false };
    }),
  );
  const sent: string[] = [];
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (
      input: { readonly projectId: string; readonly initialMessage?: { readonly text: string } },
      environmentId,
    ) => {
      sent.push(`${environmentId} ${input.projectId}: ${input.initialMessage?.text}`);
      return Effect.never;
    },
  );
  await using app = await openApp("/");
  const other = EnvironmentId.make("environment-send-wait-other");
  const connectionId = "bearer:send-wait-other";
  stack.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, other);
  });
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId: other, label: other, connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: other,
        label: other,
        httpBaseUrl: "http://other.test",
        wsBaseUrl: "ws://other.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  const editor = page.getByTestId("composer-editor");
  const send = page.getByRole("button", { name: "Submit message" });
  const busy = page.getByRole("button", { name: "Submitting message" });
  const openDraft = () =>
    act(() =>
      createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId: from }),
    );
  const sendAndWait = async (text: string) => {
    await userEvent.click(editor);
    await userEvent.keyboard(text);
    await send.click();
    await expect.element(busy).toBeDisabled();
  };

  // Emptied and opened again: the lock is free, so the next message waits instead of being refused.
  const emptied = await openDraft();
  await sendAndWait("cleared");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent?.trim()).toBe(""));
  expect(useComposerDraftStore.getState().getComposerDraft(emptied!.draftId)?.prompt ?? "").toBe(
    "",
  );
  await expect.element(busy).not.toBeInTheDocument();
  expect(await openDraft()).toEqual(emptied);

  for (const machine of [other, ENVIRONMENT_ID]) {
    await openDraft();
    await sendAndWait(`to ${machine}`);
    expect(page.getByText("Still sending your previous message.").query()).toBeNull();
    await userEvent.click(page.getByRole("combobox", { name: "origin" }));
    await userEvent.click(
      page.getByRole("option", {
        name: machine === other ? /docs\s*On / : /docs$/,
      }),
    );
    if (machine === ENVIRONMENT_ID) file.resolve();
    await expect.element(page.getByText(/^Draft changed while preparing/)).toBeVisible();
    await expect.element(send).toBeEnabled();
    await expect.element(editor).toHaveTextContent(`to ${machine}`);
    expect(sent.filter((launch) => launch.includes(`to ${machine}`))).toEqual([]);
    await send.click();
    await vi.waitFor(() => expect(sent.at(-1)).toBe(`${machine} project-moved-to: to ${machine}`));
  }
  expect(sent).toHaveLength(2);
});

it("a message that waits for an image or a base branch ends with its draft too", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1400, 900);
  const from = ProjectId.make("project-image-waits");
  using _environment = installFakeEnvironment([], {
    settings: { defaultThreadEnvMode: "worktree" },
    extraProjects: [
      { id: from, title: "origin" },
      { id: ProjectId.make("project-image-moved"), title: "docs" },
    ],
  });
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  const refs = Promise.withResolvers<void>();
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.promise(async () => {
      await refs.promise;
      return { refs: [], isRepo: true, hasPrimaryRemote: false, nextCursor: null, totalCount: 0 };
    }),
  );
  // An upload that is never answered keeps one of the three upload slots from later tests.
  using _uploads = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.die("This server takes no uploads"),
  );
  const sent: Array<string | undefined> = [];
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: { readonly initialMessage?: { readonly text: string } }) => {
      sent.push(input.initialMessage?.text);
      return Effect.never;
    },
  );
  await using app = await openApp("/");
  const openDraft = () =>
    act(() =>
      createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId: from }),
    );
  const editor = page.getByTestId("composer-editor");

  const { draftId } = (await openDraft())!;
  await userEvent.click(editor);
  await userEvent.keyboard("look at this");
  const file = new File(["png"], "shot.png", { type: "image/png" });
  act(() =>
    addPreparingComposerImages(draftId, [{ id: "shot", name: file.name, file, hidden: false }]),
  );
  await userEvent.keyboard("{Enter}");
  const held = page.getByRole("button", { name: "Sending when ready" });
  await expect.element(held).toBeVisible();
  await userEvent.click(page.getByRole("combobox", { name: "origin" }));
  await userEvent.click(page.getByRole("option", { name: /docs$/ }));
  await expect.element(held).not.toBeInTheDocument();
  act(() => {
    removePreparingComposerImages(draftId, new Set(["shot"]));
    joinPreparedImagesToDraft(() =>
      useComposerDraftStore.getState().addImages(draftId, [
        {
          type: "image",
          id: "shot",
          name: file.name,
          mimeType: "image/png",
          sizeBytes: file.size,
          previewUrl: URL.createObjectURL(file),
          file,
        },
      ]),
    );
  });
  await expect.element(page.getByRole("button", { name: "Preview shot.png" })).toBeVisible();
  await expect.element(editor).toHaveTextContent("look at this");

  const cleared = (await openDraft())!;
  await expect.element(editor).toHaveTextContent("");
  await userEvent.click(editor);
  await userEvent.keyboard("cleared{Enter}");
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent?.trim()).toBe(""));
  expect(useComposerDraftStore.getState().getComposerDraft(cleared.draftId)?.prompt ?? "").toBe("");
  await userEvent.keyboard("the next one{Enter}");
  expect(page.getByText("Still sending your previous message.").query()).toBeNull();
  refs.resolve();
  // Only this one: the moved message and the cleared one stay unsent.
  await vi.waitFor(() => expect(sent).toEqual(["the next one"]));
});

// The app keeps one shell connection for all tests, so this wraps it before the first one opens.
const subscribeShell = handlers[ORCHESTRATION_V2_WS_METHODS.subscribeShell]!;
const shellUpdates = Effect.runSync(Queue.unbounded<OrchestrationV2ShellStreamItem>());
let shell: Extract<OrchestrationV2ShellStreamItem, { kind: "snapshot" }> | null = null;
handlers[ORCHESTRATION_V2_WS_METHODS.subscribeShell] = (input, environmentId) => {
  const items = subscribeShell(input, environmentId);
  if (environmentId !== ENVIRONMENT_ID) return items;
  return (items as Stream.Stream<OrchestrationV2ShellStreamItem>).pipe(
    Stream.tap((item) =>
      Effect.sync(() => {
        if (item.kind === "snapshot") shell = item;
      }),
    ),
    Stream.merge(Stream.fromQueue(shellUpdates)),
  );
};

/** Lists an approval of the thread, which its details do not hold, or drops it again. */
const listApproval = (
  id: ThreadId,
  pending: boolean,
  listed?: Partial<OrchestrationV2ThreadShell>,
) => {
  const { snapshot } = shell!;
  const threads = snapshot.threads.map((thread) =>
    thread.id === id && pending
      ? {
          ...thread,
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make(`${id}-request`),
            kind: "command" as const,
            createdAt: thread.createdAt,
          },
          ...listed,
        }
      : thread,
  );
  Queue.offerUnsafe(shellUpdates, { kind: "snapshot", snapshot: { ...snapshot, threads } });
  Queue.offerUnsafe(shellUpdates, { kind: "synchronized" });
};

it("fast Enter presses skip no draft and no approval that loads late", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  const busy = working("fast-1-busy", false);
  const drafted = threadWithHistory("fast-2-draft", 1);
  const asking = askingForApproval("fast-3-approval");
  const last = threadWithHistory("fast-4-last", 1);
  using _environment = installFakeEnvironment([busy, drafted, asking, last], {
    acceptCommands: true,
    keybindings: ENTER_GOES_ON,
  });
  const loads = new Map([drafted, asking].map(({ id }) => [id, Promise.withResolvers<void>()]));
  const subscribeThread = handlers[ORCHESTRATION_V2_WS_METHODS.subscribeThread]!;
  using _late = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.subscribeThread,
    (input: { readonly threadId: ThreadId }, environmentId) =>
      Stream.unwrap(
        Effect.promise(async () => {
          await loads.get(input.threadId)?.promise;
          return subscribeThread(input as never, environmentId) as Stream.Stream<unknown>;
        }),
      ),
  );
  useComposerDraftStore
    .getState()
    .setPrompt(scopeThreadRef(ENVIRONMENT_ID, drafted.id), "saved draft");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const pathOf = (id: ThreadId) => `/${ENVIRONMENT_ID}/${id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [pathOf(busy.id)] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${busy.id}.`)).toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));

  const visited: string[] = [];
  stack.defer(
    router.subscribe("onResolved", ({ toLocation }) => void visited.push(toLocation.pathname)),
  );
  const press = () =>
    document.querySelector('[data-testid="composer-editor"]')?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
  const pressFast = async (frames: number) => {
    for (let frame = 0; frame < frames; frame += 1) {
      press();
      press();
      await new Promise(requestAnimationFrame);
    }
  };
  const sent = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch" ? [command.text] : [],
    );

  await pressFast(40);
  expect(router.state.location.pathname).toBe(pathOf(drafted.id));
  expect(sent()).toEqual([]);

  // Once the thread has loaded, the next press sends its draft and goes on, as always.
  loads.get(drafted.id)!.resolve();
  await pressFast(40);
  expect(sent()).toEqual(["saved draft"]);
  expect(router.state.location.pathname).toBe(pathOf(asking.id));

  loads.get(asking.id)!.resolve();
  await pressFast(40);
  await expect.element(page.getByRole("button", { name: /approve/i }).first()).toBeVisible();
  expect(visited).toEqual([pathOf(drafted.id), pathOf(asking.id)]);
  expect(sent()).toEqual(["saved draft"]);
  expect(dispatchedCommands().map(({ type }) => type)).not.toContain("runtime-request.respond");

  // The store can hold a draft that the composer has not rendered yet.
  await router.navigate({ to: pathOf(last.id) });
  await expect.element(page.getByText(`Answer 0 for ${last.id}.`)).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  useComposerDraftStore.getState().setPrompt(scopeThreadRef(ENVIRONMENT_ID, last.id), "just in");
  press();
  await expect.element(editor).toHaveTextContent("just in");
  expect(router.state.location.pathname).toBe(pathOf(last.id));
  expect(sent()).toEqual(["saved draft"]);

  // Reopened: its retained details are old, and the list already shows an approval.
  await router.navigate({ to: pathOf(busy.id) });
  await expect.element(page.getByText(`Answer 0 for ${busy.id}.`)).toBeVisible();
  const lastRef = scopeThreadRef(ENVIRONMENT_ID, last.id);
  useComposerDraftStore.getState().setPrompt(lastRef, "");
  listApproval(last.id, true);
  await vi.waitFor(() => expect(readThreadShell(lastRef)?.hasPendingApprovals).toBe(true));
  await router.navigate({ to: pathOf(last.id) });
  await expect.element(page.getByText(`Answer 0 for ${last.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await pressFast(20);
  expect(router.state.location.pathname).toBe(pathOf(last.id));
  // An answered request holds the key only until the list drops it.
  listApproval(last.id, false);
  await vi.waitFor(() => expect(readThreadShell(lastRef)?.hasPendingApprovals).toBe(false));
  await pressFast(20);
  expect(router.state.location.pathname).toMatch(/^\/draft\//);
  expect(sent()).toEqual(["saved draft"]);
});

it("a key that is also Send now sends the held message; a key of its own goes on", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  const held = heldQueue("chord-1-held");
  const next = threadWithHistory("chord-2-next", 1);
  using _environment = installFakeEnvironment([held, next], {
    acceptCommands: true,
    keybindings: mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        {
          key: "alt+enter",
          command: "composer.sendAndNextThread",
          when: "composerFocus && !draftThreadRoute",
        },
      ]),
    ),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sendShortcut: "mod-enter",
  });
  await page.viewport(1400, 900);
  const pathOf = (id: ThreadId) => `/${ENVIRONMENT_ID}/${id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [pathOf(held.id)] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  const queueActions = () =>
    dispatchedCommands().flatMap(({ type }) => (type.startsWith("queued-") ? [type] : []));
  await expect.element(page.getByLabelText("Edit queued message")).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
  await expect.element(page.getByText(`Answer 0 for ${next.id}.`)).toBeVisible();
  expect(queueActions()).toEqual([]);

  await act(() => publishFakeServerConfig({ keybindings: DEFAULT_RESOLVED_KEYBINDINGS }));
  await router.navigate({ to: pathOf(held.id) });
  await expect.element(page.getByLabelText("Edit queued message")).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}{Enter}{/Shift}{/ControlOrMeta}");
  await vi.waitFor(() => expect(queueActions()).toHaveLength(1));
  expect(router.state.location.pathname).toBe(pathOf(held.id));
});

it("Enter stays in a thread while a subagent's approval waits above its composer", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  const parent = threadWithHistory("child-0-parent", 1);
  const cold = { ...askingForApproval("child-1-cold"), providerSubagentOf: parent.id };
  const warm = { ...askingForApproval("child-2-warm"), providerSubagentOf: parent.id };
  using _environment = installFakeEnvironment([parent, cold, warm], {
    acceptCommands: true,
    keybindings: ENTER_GOES_ON,
  });
  const loads = new Map([[cold.id, Promise.withResolvers<void>()]]);
  const subscribeThread = handlers[ORCHESTRATION_V2_WS_METHODS.subscribeThread]!;
  using _late = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.subscribeThread,
    (input: { readonly threadId: ThreadId }, environmentId) =>
      Stream.unwrap(
        Effect.promise(async () => {
          await loads.get(input.threadId)?.promise;
          const items = subscribeThread(
            input as never,
            environmentId,
          ) as Stream.Stream<OrchestrationV2ThreadStreamItem>;
          if (input.threadId !== warm.id) return items;
          // Its request arrives as an event.
          return items.pipe(
            Stream.map((item) =>
              item.kind === "snapshot"
                ? { ...item, projection: { ...item.projection, runtimeRequests: [] } }
                : item,
            ),
          );
        }),
      ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const pathOf = (id: ThreadId) => `/${ENVIRONMENT_ID}/${id}`;
  const refOf = (id: ThreadId) => scopeThreadRef(ENVIRONMENT_ID, id);
  const router = getRouter(createMemoryHistory({ initialEntries: [pathOf(parent.id)] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const approval = page.getByRole("region", { name: /^Approval from/ });
  const open = async (id: ThreadId) => {
    await router.navigate({ to: pathOf(id) });
    await expect.element(page.getByText(`Answer 0 for ${id}.`)).toBeVisible();
  };
  const list = async (id: ThreadId, pending: boolean, kind: "command" | "user_input") => {
    listApproval(id, pending, {
      // The fixture is a provider's own subagent, which asks in its parent's own requests.
      creationSource: "mcp",
      status: "running",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make(`${id}-request`),
        kind,
        createdAt: parent.runs[0]!.requestedAt,
      },
    });
    await vi.waitFor(() =>
      expect(readThreadShell(refOf(id))?.source.pendingRuntimeRequest?.kind).toBe(
        pending ? kind : undefined,
      ),
    );
  };
  const pressEnter = async () => {
    await userEvent.click(page.getByTestId("composer-editor"));
    await userEvent.keyboard("{Enter}{Enter}");
    await new Promise(requestAnimationFrame);
  };
  const expectStays = async () => {
    await pressEnter();
    expect(router.state.location.pathname).toBe(pathOf(parent.id));
  };
  const expectGoesOn = async () => {
    await pressEnter();
    await vi.waitFor(() => expect(router.state.location.pathname).toMatch(/^\/draft\//));
  };

  // Its details load late.
  await open(parent.id);
  await list(cold.id, true, "command");
  await expectStays();
  expect(approval.elements()).toEqual([]);
  loads.get(cold.id)!.resolve();
  await expect.element(approval).toBeVisible();
  await expectStays();
  await list(cold.id, false, "command");
  await expect.element(approval).not.toBeInTheDocument();
  await expectGoesOn();

  // Its question shows only in its own thread.
  await open(parent.id);
  await list(cold.id, true, "user_input");
  await expectGoesOn();

  // Opened before it asked: its retained details are live, without the request.
  await open(warm.id);
  await open(parent.id);
  await list(warm.id, true, "command");
  const { status } = appAtomRegistry.get(environmentThreadDetails.stateAtom(refOf(warm.id)));
  expect(status).toBe("live");
  await expectStays();
  expect(approval.elements()).toEqual([]);
  const first = warm.runtimeRequests[0]!;
  const second = { ...first, id: RuntimeRequestId.make("child-2-second") };
  const update = (request: typeof first, resolved: boolean) =>
    pushThreadEvent({
      id: EventId.make(`${request.id}-${resolved}`),
      type: "runtime-request.updated",
      threadId: warm.id,
      occurredAt: request.createdAt,
      payload: resolved
        ? { ...request, status: "resolved", resolvedAt: request.createdAt }
        : request,
    });
  update(first, false);
  await expect.element(approval).toBeVisible();
  await expectStays();

  // The list still shows the first request while its details hold the answer and a second one.
  const pendingIds = () =>
    appAtomRegistry
      .get(environmentThreadDetails.pendingRequestsAtom(refOf(warm.id)))
      ?.approvals.map(({ requestId }) => requestId);
  update(second, false);
  update(first, true);
  await vi.waitFor(() => expect(pendingIds()).toEqual([second.id]));
  await expect.element(approval).toBeVisible();
  await expectStays();
  update(second, true);
  await expect.element(approval).not.toBeInTheDocument();
  expect(readThreadShell(refOf(warm.id))?.hasPendingApprovals).toBe(true);
  await expectGoesOn();
  expect(dispatchedCommands().map(({ type }) => type)).not.toContain("message.dispatch");
});

const PINNED_SKILL = {
  keybindings: mergeWithDefaultKeybindings(
    compileResolvedKeybindingsConfig([{ key: "ctrl+u", command: "skill.release-notes.run" }]),
  ),
  providers: [
    {
      ...CODEX_PROVIDER,
      skills: [{ name: "release-notes", path: "/skills/release-notes/SKILL.md", enabled: true }],
    },
  ],
  settings: { pinnedSkills: ["release-notes"] },
};
const dispatched = () =>
  dispatchedCommands().flatMap((command) => (command.type === "message.dispatch" ? [command] : []));

it("a pinned skill waits its turn behind a running one, also for a person who steers", async () => {
  const thread = working("skill-running", false);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true, ...PINNED_SKILL });
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await act(() =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      followUpBehavior: "steer",
    }),
  );
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Control>}u{/Control}");
  await vi.waitFor(() => expect(dispatched()).toHaveLength(1));
  expect(dispatched()[0]).toMatchObject({
    text: "$release-notes",
    dispatchMode: { type: "queue_after_active" },
  });
  expect(dispatched()[0]).not.toHaveProperty("deliveryIntent");
});

it("a pinned skill has no button and no key while a queued message is edited", async () => {
  const thread = working("skill-editing", true);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true, ...PINNED_SKILL });
  // Without the styles nothing fits, and the button goes into the overflow menu.
  await using stack = new AsyncDisposableStack();
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent = appCss;
  stack.defer(() => style.remove());
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const button = page.getByRole("button", { name: "Send skill release-notes" });
  await expect.element(button).toBeVisible();
  await page.getByLabelText("Edit queued message").click();
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Control>}u{/Control}");
  await expect.element(page.getByText("This message cannot be sent now.")).toBeVisible();
  expect(button.elements()).toEqual([]);
  expect(dispatched()).toEqual([]);
});

it("a skill from an open thread menu is not sent once the thread waits for an approval", async () => {
  const shown = threadWithHistory("skill-shown", 1);
  const asks = threadWithHistory("skill-asks", 1);
  using _environment = installFakeEnvironment([shown, asks], {
    acceptCommands: true,
    ...PINNED_SKILL,
  });
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${shown.id}`);
  const ref = scopeThreadRef(ENVIRONMENT_ID, asks.id);
  const row = `[data-sidebar-row="${scopedThreadKey(ref)}"]`;
  await vi.waitFor(() => expect(document.querySelector(row)).not.toBeNull());
  await userEvent.click(document.querySelector(row)!, { button: "right" });
  const entry = page.getByRole("menuitem", { name: /^release-notes/ });
  await expect.element(entry).toBeVisible();
  listApproval(asks.id, true);
  await vi.waitFor(() => expect(readThreadShell(ref)?.hasPendingApprovals).toBe(true));
  await entry.click();
  await expect.element(page.getByText("Waiting for your answer")).toBeVisible();
  expect(dispatched()).toEqual([]);
});

it("a message that waits for t3.json stays here once the user picks the previous worktree", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1400, 900);
  const projectId = ProjectId.make("project-previous-worktree");
  const earlier = threadWithHistory("previous-worktree", 1);
  using _environment = installFakeEnvironment([earlier], {
    extraProjects: [{ id: projectId, title: "previous-worktree" }],
  });
  // An icon request that is never answered would block the uploads of later tests.
  using _assets = answerRpc(WS_METHODS.assetsCreateUrl, () => Effect.die("No assets here"));
  const file = Promise.withResolvers<void>();
  using _files = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.promise(() => file.promise).pipe(
      Effect.as({ relativePath: "t3.json", contents: "", byteLength: 0, exists: false }),
    ),
  );
  const sent: string[] = [];
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: { readonly workspaceStrategy: { readonly worktreePath?: string } }) => {
      sent.push(input.workspaceStrategy.worktreePath ?? "root");
      return Effect.never;
    },
  );
  await using app = await openApp("/");
  await act(async () =>
    listApproval(earlier.id, true, {
      projectId,
      branch: "earlier",
      worktreePath: "/worktrees/earlier",
      pendingRuntimeRequest: null,
    }),
  );
  await act(() => createNewThreadHandler(app.router)({ environmentId: ENVIRONMENT_ID, projectId }));
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("where I wrote it");
  await page.getByRole("button", { name: "Submit message" }).click();
  await expect.element(page.getByRole("button", { name: "Submitting message" })).toBeDisabled();
  await userEvent.click(page.getByRole("combobox", { name: "Workspace" }).first());
  await userEvent.click(page.getByRole("option", { name: /earlier/ }));
  file.resolve();
  const notice = page.getByText(/^Draft changed while preparing/);
  await vi.waitFor(() => expect(sent.length > 0 || notice.query() !== null).toBe(true));
  expect(sent).toEqual([]);
  await expect.element(editor).toHaveTextContent("where I wrote it");
  await page.getByRole("button", { name: "Submit message" }).click();
  await vi.waitFor(() => expect(sent).toEqual(["/worktrees/earlier"]));
});
