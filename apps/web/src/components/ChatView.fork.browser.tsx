import appCss from "~/index.css?inline";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { MessageId, NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import { startDraftInGroup } from "~/lib/startDraftInGroup";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  answerRpc,
  CLAUDE_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  PROJECT_ID,
  publishFakeServerConfig,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { act, render } from "../../test/render";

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
