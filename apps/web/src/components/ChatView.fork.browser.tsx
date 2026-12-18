import appCss from "~/index.css?inline";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { NodeId, ProviderDriverKind, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
} from "../../test/fakeEnvironment";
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
