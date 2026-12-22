import { describe, expect, it } from "vite-plus/test";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const state: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  forkArchiveBlock: null,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
    markUnread: true,
  },
  snoozePresets: [],
};

const builders = [
  ["thread header", buildThreadActionMenuItems],
  [
    "sidebar row",
    (menuState: ThreadActionMenuState) =>
      buildSidebarThreadMenuItems({ ...menuState, confirmsDelete: false }),
  ],
] as const;

describe.each(builders)("%s menu (fork)", (_name, build) => {
  const archiveOf = (overrides: Partial<ThreadActionMenuState>) =>
    build({ ...state, ...overrides }).find((item) => item.id === "archive");

  it("names the reason of a disabled Archive, because a native menu has no tooltip", () => {
    expect(archiveOf({})).toMatchObject({ disabled: false });
    const program = archiveOf({ forkArchiveBlock: "program" });
    const agent = archiveOf({ isRunning: true, forkArchiveBlock: "agent" });
    expect(program?.disabled).toBe(true);
    expect(agent?.disabled).toBe(true);
    expect(program?.label).toContain("program");
    expect(agent?.label).toContain("agent");
  });

  it("leaves out Mark unread where the thread has none", () => {
    const ids = build({
      ...state,
      supports: { ...state.supports, markUnread: false },
    }).map((item) => item.id);
    expect(ids).not.toContain("mark-unread");
  });

  it.each([true, false])(
    "shows the thread keybinding on each item, canOperate %s",
    (canOperate) => {
      // Both directions of a toggle link to the same keybinding command.
      for (const reversed of [false, true]) {
        const items = build({
          ...state,
          canOperate,
          isPinned: reversed,
          isSettled: reversed,
          isSnoozed: reversed,
        });
        const commandOf = (id: string) => items.find((item) => item.id === id)?.keybindingCommand;
        expect(commandOf(reversed ? "unpin" : "pin")).toBe("thread.pin");
        expect(commandOf(reversed ? "unsettle" : "settle")).toBe("thread.settle");
        expect(commandOf(reversed ? "unsnooze" : "snooze")).toBe("thread.snooze");
      }
    },
  );
});
