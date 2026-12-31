import appCss from "~/index.css?inline";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DEFAULT_SERVER_SETTINGS,
  ServerSettingsError,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import {
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  answerRpc,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { openApp as openAppAt } from "../../test/openApp";
import { act } from "../../test/render";

const skill = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  path: `/skills/${name}/SKILL.md`,
  enabled: true,
  // oxlint-disable-next-line t3code/no-untranslated-copy -- skill text comes from its file
  shortDescription: `About ${name}`,
  ...extra,
});
const SKILLS = [
  skill("release-notes"),
  skill("tools:review"),
  skill("agent-only", { userInvocable: false }),
];
/** The text of the composer names another skill, which must not become a second call. */
const TYPED = "after $tools:review ran";
const PROVIDER = { ...CODEX_PROVIDER, skills: SKILLS };
const keybindings = mergeWithDefaultKeybindings(
  compileResolvedKeybindingsConfig([
    { key: "ctrl+u", command: "skill.release-notes.run" },
    { key: "ctrl+y", command: "skill.not-here.run" },
  ]),
);

async function openApp(threadId: ThreadId) {
  await page.viewport(1400, 900);
  const app = await openAppAt(`/${ENVIRONMENT_ID}/${threadId}`);
  await expect.element(page.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
  return app;
}

/** Without the styles nothing fits, and every button goes into the overflow menu. */
function installStyles(): Disposable {
  const css = document.head.appendChild(document.createElement("style"));
  css.textContent = appCss;
  return { [Symbol.dispose]: () => css.remove() };
}

/** Records each settings patch and answers it, because saves run one after the other. */
function recordSettings() {
  const patches: unknown[] = [];
  const answer = answerRpc(
    WS_METHODS.serverUpdateSettings,
    (input: { readonly patch: ServerSettingsPatch }) => {
      patches.push(input.patch);
      return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...input.patch });
    },
  );
  return { patches, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

const messages = () =>
  dispatchedCommands().flatMap((command) => (command.type === "message.dispatch" ? [command] : []));
const row = (id: ThreadId) =>
  vi.waitFor(() => {
    const key = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, id));
    const element = document.querySelector<HTMLElement>(`[data-sidebar-row="${key}"]`);
    if (!element) throw new Error("Missing sidebar thread");
    return page.elementLocator(element);
  });

it("a pinned skill sends one message with the composer text, inserts, and unpins", async () => {
  const thread = threadWithHistory("pin-button", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    keybindings,
    providers: [PROVIDER],
    settings: { pinnedSkills: ["release-notes", "agent-only", "not-here", "tools:review"] },
  });
  using _styles = installStyles();
  using saved = recordSettings();
  await using _app = await openApp(thread.id);
  const editor = page.getByTestId("composer-editor");
  const button = page.getByRole("button", { name: "Send skill release-notes" });
  await expect.element(button).toBeVisible();
  const pinned = [...document.querySelectorAll<HTMLElement>("[data-pinned-skill]")];
  expect(pinned.map((element) => element.dataset.pinnedSkill)).toEqual([
    "release-notes",
    "tools:review",
  ]);

  await userEvent.click(button, { button: "right" });
  await page.getByRole("menuitem", { name: "Insert without sending" }).click();
  await vi.waitFor(() => expect(editor.element().textContent).toContain("release-notes"));
  await userEvent.click(button, { button: "right" });
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  await vi.waitFor(() =>
    expect(saved.patches).toEqual([{ pinnedSkills: ["agent-only", "not-here", "tools:review"] }]),
  );
  {
    using _failing = answerRpc(WS_METHODS.serverUpdateSettings, () =>
      Effect.fail(new ServerSettingsError({ settingsPath: "", operation: "write-file" })),
    );
    await userEvent.click(page.getByRole("button", { name: "Send skill tools:review" }), {
      button: "right",
    });
    await page.getByRole("menuitem", { name: "Unpin" }).click();
    await expect.element(page.getByText("Setting not saved")).toBeVisible();
  }

  // A key for a skill that the thread lacks says so, and keeps the text.
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await userEvent.keyboard(TYPED);
  await userEvent.keyboard("{Control>}y{/Control}");
  await expect.element(page.getByText("This thread has no skill not-here")).toBeVisible();
  expect(editor.element().textContent).toContain("ran");
  expect(messages()).toEqual([]);

  await userEvent.keyboard("{Control>}{u>3/}{/Control}");
  await vi.waitFor(() => expect(messages()).toHaveLength(1));
  expect(messages()[0]).toMatchObject({
    threadId: thread.id,
    text: `$release-notes ${TYPED}`,
  });
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));
});

it("a thread menu sends a skill to that thread and leaves its draft and the route alone", async () => {
  const open = threadWithHistory("menu-open", 1);
  const other = threadWithHistory("menu-other", 1);
  using _environment = installFakeEnvironment([open, other], {
    acceptCommands: true,
    providers: [PROVIDER],
    settings: { pinnedSkills: ["release-notes", "not-here"] },
  });
  await using app = await openApp(open.id);
  const pathname = app.router.state.location.pathname;
  const otherRef = scopeThreadRef(ENVIRONMENT_ID, other.id);
  useComposerDraftStore.getState().setPrompt(otherRef, "unsent words");

  await userEvent.click(await row(other.id), { button: "right" });
  await expect.element(page.getByRole("menuitem", { name: /not-here/ })).not.toBeInTheDocument();
  await page.getByRole("menuitem", { name: "Skills" }).click();
  await expect.element(page.getByRole("menuitem", { name: "tools:review" })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "agent-only" }).elements()).toEqual([]);
  await page.getByRole("menuitem", { name: "tools:review" }).click();
  await vi.waitFor(() => expect(messages()).toHaveLength(1));
  expect(messages()[0]).toMatchObject({
    threadId: other.id,
    text: "$tools:review",
    dispatchMode: { type: "queue_after_active" },
  });
  expect(useComposerDraftStore.getState().getComposerDraft(otherRef)?.prompt).toBe("unsent words");
  expect(app.router.state.location.pathname).toBe(pathname);
  await expect.element(page.getByText(`Sent tools:review to “${other.title}”`)).toBeVisible();

  // Several selected threads offer the pins and report once.
  await userEvent.click(await row(open.id), { modifiers: ["ControlOrMeta"] });
  await userEvent.click(await row(other.id), { modifiers: ["ControlOrMeta"] });
  await userEvent.click(await row(other.id), { button: "right" });
  await page.getByRole("menuitem", { name: "release-notes (2)" }).click();
  await expect.element(page.getByText("Sent release-notes to 2 of 2 threads")).toBeVisible();
  expect(
    messages()
      .slice(1)
      .map((command) => [command.threadId, command.text]),
  ).toEqual([
    [open.id, "$release-notes"],
    [other.id, "$release-notes"],
  ]);
});

it("a blocked pinned skill gives the text and the attachment back with the reason", async () => {
  const thread = threadWithHistory("pin-blocked", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [PROVIDER],
    settings: { pinnedSkills: ["release-notes"] },
  });
  using _styles = installStyles();
  using _upload = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () => Effect.fail("No space"));
  await using _app = await openApp(thread.id);
  const files = new DataTransfer();
  files.items.add(new File(["step 1"], "build.log", { type: "text/plain" }));
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  )!;
  input.files = files.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  // The chip also names the upload error.
  await expect.element(page.getByText(/build\.log/).first()).toBeVisible();
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const draft = () => useComposerDraftStore.getState().getComposerDraft(ref);
  // One character below the limit, so the skill's name makes the message too long to send.
  const text = "a".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS - 1);
  await act(() => useComposerDraftStore.getState().setPrompt(ref, text));
  await page.getByRole("button", { name: "Send skill release-notes" }).click();
  await expect.element(page.getByText("This message cannot be sent now.")).toBeVisible();
  expect(draft()?.prompt === text).toBe(true);
  expect(draft()?.files.map((file) => file.name)).toEqual(["build.log"]);
  expect(messages()).toEqual([]);
});

it("a skill key in a side chat sends to the side chat, not to its parent", async () => {
  const parent = threadWithHistory("skill-parent", 1);
  const side = { ...threadWithHistory("skill-side", 1), sideChatOf: parent.id };
  using _environment = installFakeEnvironment([parent, side], {
    acceptCommands: true,
    keybindings,
    providers: [PROVIDER],
  });
  await using _app = await openApp(parent.id);
  await act(() =>
    useRightPanelStore.getState().openThread(scopeThreadRef(ENVIRONMENT_ID, parent.id), side.id),
  );
  const pane = page.getByTestId("side-thread-pane");
  await expect.element(pane.getByText(`Answer 0 for ${side.id}.`)).toBeVisible();
  // While the person types anywhere else, the key does nothing.
  await userEvent.click(page.getByRole("combobox", { name: "Search threads" }));
  await userEvent.keyboard("{Control>}u{/Control}");
  expect(messages()).toEqual([]);
  await userEvent.click(pane.getByTestId("composer-editor"));
  await userEvent.keyboard("{Control>}u{/Control}");
  await vi.waitFor(() => expect(messages()).toHaveLength(1));
  expect(messages()[0]).toMatchObject({ threadId: side.id, text: "$release-notes" });

  // From each timeline the same key sends to the thread of that timeline.
  await userEvent.click(pane.getByText(`Answer 0 for ${side.id}.`));
  await userEvent.keyboard("{Control>}u{/Control}");
  await vi.waitFor(() => expect(messages()).toHaveLength(2));
  expect(messages()[1]).toMatchObject({ threadId: side.id, text: "$release-notes" });
  await userEvent.click(page.getByText(`Answer 0 for ${parent.id}.`));
  await userEvent.keyboard("{Control>}u{/Control}");
  await vi.waitFor(() => expect(messages()).toHaveLength(3));
  expect(messages()[2]).toMatchObject({ threadId: parent.id, text: "$release-notes" });
});

/** Answers each scan of a Claude folder with what `read` gives, as the server does. */
const answerScans = (provider: object, read: () => Promise<object>) =>
  answerRpc(
    WS_METHODS.serverRefreshProviders,
    (input: { readonly cwd?: string; readonly instanceId?: string }) => {
      if (input.instanceId !== CLAUDE_PROVIDER.instanceId) return Effect.never;
      const folder = { cwd: input.cwd, checkedAt: new Date().toISOString(), slashCommands: [] };
      return Effect.promise(read).pipe(
        Effect.map((snapshot) => ({
          providers: [{ ...provider, workspaceSnapshots: [{ ...folder, ...snapshot }] }],
        })),
      );
    },
  );
/** Claude has no skills of the machine. The digest marks a provider that reads folders. */
const CLAUDE = { ...CLAUDE_PROVIDER, slashCommands: [], skills: [], catalogDigest: "digest" };
const CLAUDE_MODEL = {
  instanceId: ProviderInstanceId.make(CLAUDE.instanceId),
  model: "claude-opus-4-6",
};

it("a thread menu sends a Claude skill to an old thread although the command probe failed", async () => {
  const open = threadWithHistory("claude-open", 1);
  const old = threadWithHistory("claude-old", 1, CLAUDE_MODEL);
  using _environment = installFakeEnvironment([open, old], {
    acceptCommands: true,
    providers: [PROVIDER, CLAUDE],
    settings: { pinnedSkills: ["release-notes"] },
  });
  const reads: string[] = [];
  using _scan = answerScans(CLAUDE, async () => {
    reads.push("read");
    return { skills: SKILLS, slashCommandsPending: true };
  });
  await using _app = await openApp(open.id);
  expect(reads).toEqual([]);
  await userEvent.click(await row(old.id), { button: "right" });
  await page.getByRole("menuitem", { name: "release-notes" }).click();
  await vi.waitFor(() => expect(messages()).toHaveLength(1));
  expect(messages()[0]).toMatchObject({
    threadId: old.id,
    text: "$release-notes",
    dispatchMode: { type: "queue_after_active" },
  });
});

it("the skills of a thread menu load, pin by keyboard, and say why they are off", async () => {
  const open = threadWithHistory("skill-beside", 1);
  const thread = threadWithHistory("skill-scan", 1, CLAUDE_MODEL);
  const terminal = threadWithHistory("skill-shell", 1, {
    instanceId: ProviderInstanceId.make("terminal"),
    model: "terminal",
  });
  using _environment = installFakeEnvironment([open, thread, terminal], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER, CLAUDE],
  });
  let scan = Promise.withResolvers<object>();
  using _scan = answerScans(CLAUDE, () => scan.promise);
  using saved = recordSettings();
  // Not "/": that opens a draft which waits for a t3.json, and the next test would get it.
  await using _app = await openApp(open.id);
  const openMenu = async (id: ThreadId) => {
    await userEvent.click(await row(id), { button: "right" });
    return page.getByRole("menuitem", { name: /^Skills/ });
  };
  await (await openMenu(thread.id)).click();
  const loading = page.getByRole("menuitem", { name: "Loading skills…" });
  await expect.element(loading).toBeVisible();
  // What the server sends after a failed scan: the machine's list, still pending.
  scan.resolve({ skills: CLAUDE.skills, slashCommandsPending: true });
  const unreadable = page.getByRole("menuitem", {
    name: "Could not read the skills of this folder",
  });
  await expect.element(unreadable).toBeVisible();
  await userEvent.keyboard("{Escape}{Escape}");
  scan = Promise.withResolvers();
  await (await openMenu(thread.id)).click();
  await expect.element(loading).toBeVisible();
  scan.resolve({ skills: SKILLS });
  const entry = page.getByRole("menuitem", { name: "tools:review" });
  await expect.element(entry).toBeVisible();
  await userEvent.hover(entry);
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await page.getByRole("menuitem", { name: "Pin as button" }).click();
  await vi.waitFor(() => expect(saved.patches).toEqual([{ pinnedSkills: ["tools:review"] }]));
  await userEvent.keyboard("{Escape}{Escape}{Escape}");

  const off = await openMenu(terminal.id);
  await expect.element(off).toHaveTextContent("SkillsTerminal thread");
  await expect.element(off).toHaveAttribute("aria-disabled", "true");
  expect(messages()).toEqual([]);
});
