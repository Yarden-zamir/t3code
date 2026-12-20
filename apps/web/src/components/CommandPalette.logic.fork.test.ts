import { describe, expect, it } from "vite-plus/test";

import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteUiState,
  filterCommandPaletteGroups,
  reduceCommandPaletteUiState,
} from "./CommandPalette.logic";
import { forkTerminalNewThreadInView } from "./ForkTerminalThreadPaletteItems";

const closed: CommandPaletteUiState = {
  open: false,
  mode: "command",
  openIntent: null,
  session: 0,
};

describe("command palette terminal thread intent (fork)", () => {
  it("opens 'new thread in' for the requested thread kind", () => {
    expect(
      reduceCommandPaletteUiState(closed, { _tag: "OpenNewThreadIn", threadKind: "terminal" }),
    ).toMatchObject({
      open: true,
      openIntent: { kind: "new-thread-in", threadKind: "terminal" },
      session: 1,
    });
  });

  it("keeps the terminal project list apart from the chat one", () => {
    // The palette fills a view whose group is "projects" with chat thread items.
    expect(forkTerminalNewThreadInView().groups.map((group) => group.value)).not.toContain(
      "projects",
    );
  });
});

function item(value: string, title: string): CommandPaletteActionItem {
  return { kind: "action", value, title, searchTerms: [title], icon: null, run: async () => {} };
}

describe("command palette @ filter (fork)", () => {
  const rootGroups: CommandPaletteGroup[] = [
    { value: "actions", label: "Actions", items: [item("action:deploy", "Deploy notes")] },
    { value: "recent-threads", label: "Recent", items: [item("thread:recent", "Recent notes")] },
  ];
  const filter = (query: string, isInSubmenu = false) =>
    filterCommandPaletteGroups({
      activeGroups: rootGroups,
      query,
      isInSubmenu,
      projectSearchItems: [item("project:notes", "Notes project")],
      settingsSearchItems: [item("setting:notes", "Notes setting")],
      threadSearchItems: [item("thread:notes", "Release notes")],
      threadMessageItems: [item("thread:message", "Message thread")],
    }).map((group) => [group.value, group.items.map((entry) => entry.value)]);

  it("lists recent threads for a bare @", () => {
    expect(filter("@")).toEqual([["recent-threads", ["thread:recent"]]]);
  });

  it("keeps only thread and message matches", () => {
    expect(filter("@notes")).toEqual([
      ["threads-search", ["thread:notes"]],
      ["threads-messages", ["thread:message"]],
    ]);
  });

  it("still searches everything without a prefix and only actions with >", () => {
    expect(filter("notes").map(([value]) => value)).toEqual(
      expect.arrayContaining(["actions", "threads-search", "projects-search", "settings-search"]),
    );
    expect(filter(">notes")).toEqual([["actions", ["action:deploy"]]]);
  });

  it("reads @ as text in a submenu", () => {
    const groups = filterCommandPaletteGroups({
      activeGroups: [{ value: "hosts", label: "Hosts", items: [item("host:vps", "dev@vps")] }],
      query: "@vps",
      isInSubmenu: true,
      projectSearchItems: [],
      threadSearchItems: [item("thread:vps", "vps thread")],
    });
    expect(groups.flatMap((group) => group.items.map((entry) => entry.value))).toEqual([
      "host:vps",
    ]);
  });
});
