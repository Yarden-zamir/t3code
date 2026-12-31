import { assert, describe, it } from "@effect/vitest";
import { SidebarTabEdit } from "@t3tools/contracts/forkSidebarTabEdit";
import type { SettingValues } from "@t3tools/contracts/machineMap";
import type { SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ServerSettings from "../serverSettings.ts";
import { editSidebarTabs } from "./sidebarTabEdit.ts";

const review = { field: "title", operator: "is", values: ["review"] } as const;
const tabs: SidebarTabs = {
  tabs: [
    { id: "work", name: "Work", icon: "star", rules: [] },
    { id: "reviews", name: "Reviews", rules: [review] },
    { id: "all", name: "All", rules: [{ field: "tab", operator: "is_not", values: [] }] },
  ],
  assignments: { "mac:a": "work" },
  defaultTab: {},
};

const setup = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const published: SettingValues[] = [];
  const edit = editSidebarTabs(settings, {
    savedValues: (_, patch) => Effect.succeed(patch as SettingValues),
    saveForAll: (save) =>
      Effect.map(save, (values) => {
        const keys = Object.keys(values);
        if (keys.length > 0) published.push(values);
        return { status: keys.length > 0 ? "published" : "notOnKitshn", keys } as const;
      }),
  });
  return {
    edit,
    published,
    read: Effect.map(settings.getSettings, ({ sidebarTabs }) => sidebarTabs),
    /** Another client saves the whole value. */
    desktop: (change: (current: SidebarTabs) => SidebarTabs) =>
      settings.getSettings.pipe(
        Effect.flatMap(({ sidebarTabs }) =>
          settings.updateSettings({ sidebarTabs: change(sidebarTabs) }),
        ),
      ),
  };
});
const layer = ServerSettings.ServerSettingsService.layerTest({ sidebarTabs: tabs });

describe("a change of the sidebar tabs", () => {
  it.effect("keeps what another device changed since the phone saw the tabs", () =>
    Effect.gen(function* () {
      const { edit, desktop, read, published } = yield* setup;
      yield* desktop((current) => ({
        ...current,
        tabs: current.tabs.map((tab) =>
          tab.id === "work" ? { ...tab, icon: "rocket", rules: [review] } : tab,
        ),
        assignments: { ...current.assignments, "mac:b": "reviews" },
      }));
      yield* edit({ type: "set", tabId: "work", name: "Office" });
      yield* edit({ type: "assign", tabId: "work", threadKeys: ["pi:c"], byRules: false });
      const saved = yield* read;
      assert.deepEqual(saved.tabs[0], {
        id: "work",
        name: "Office",
        icon: "rocket",
        rules: [review],
      });
      assert.deepEqual(saved.assignments, {
        "mac:a": "work",
        "mac:b": "reviews",
        "pi:c": "work",
      });
      assert.deepEqual(published.at(-1), { sidebarTabs: saved });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("says that a tab is gone, and neither changes nor shares anything", () =>
    Effect.gen(function* () {
      const { edit, desktop, read, published } = yield* setup;
      yield* desktop((current) => ({ ...current, tabs: current.tabs.slice(1), assignments: {} }));
      const before = yield* read;
      for (const change of [
        { type: "set", tabId: "work", name: "Office" },
        { type: "delete", tabId: "work" },
        { type: "assign", tabId: "work", threadKeys: ["mac:a"], byRules: false },
        // A view holds no threads.
        { type: "assign", tabId: "all", threadKeys: ["mac:a"], byRules: false },
      ] as const)
        assert.strictEqual((yield* edit(change)).outcome, "gone");
      assert.deepEqual(yield* read, before);
      assert.deepEqual(published, []);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a thread that the user put into the tab stays there when the rules agree", () =>
    Effect.gen(function* () {
      const { edit, read } = yield* setup;
      const threadKeys = ["mac:a", "mac:b"];
      const { tabs: answered } = yield* edit({
        type: "assign",
        tabId: "work",
        threadKeys,
        byRules: true,
      });
      assert.deepEqual((yield* read).assignments, { "mac:a": "work" });
      assert.deepEqual(answered, yield* read);
    }).pipe(Effect.provide(layer)),
  );

  it("refuses long texts and many threads", () => {
    const takes = Schema.is(SidebarTabEdit);
    const assign = (threadKeys: string[]) =>
      takes({ type: "assign", tabId: "work", threadKeys, byRules: false });
    const rename = (name: string) => takes({ type: "set", tabId: "work", name });
    assert.deepEqual(
      [rename("a".repeat(100)), rename("a".repeat(101)), rename("")],
      [true, false, false],
    );
    const keys = (count: number) => Array.from({ length: count }, (_, index) => `mac:${index}`);
    assert.deepEqual([assign(keys(200)), assign(keys(201))], [true, false]);
  });

  it.effect("makes, moves and deletes a tab, and clears the name of the first one", () =>
    Effect.gen(function* () {
      const { edit, read } = yield* setup;
      const make = { type: "make", tabId: "new", name: "Later", threadKeys: ["mac:a"] } as const;
      yield* edit(make);
      // The first answer got lost, so the user tried again.
      yield* edit(make);
      yield* edit({ type: "move", tabId: "new", by: -1 });
      yield* edit({ type: "move", tabId: "work", by: -1 });
      yield* edit({ type: "set", tabId: "default", name: "Inbox" });
      const names = ({ tabs }: SidebarTabs) => tabs.map(({ name }) => name).join();
      const made = yield* read;
      assert.strictEqual(names(made), "Work,Reviews,Later,All");
      assert.strictEqual(made.assignments["mac:a"], "new");
      assert.strictEqual(made.defaultTab.name, "Inbox");
      yield* edit({ type: "delete", tabId: "new" });
      yield* edit({ type: "set", tabId: "default", name: null });
      const after = yield* read;
      assert.strictEqual(names(after), "Work,Reviews,All");
      assert.deepEqual(after.assignments, {});
      assert.deepEqual(after.defaultTab, {});
    }).pipe(Effect.provide(layer)),
  );
});
