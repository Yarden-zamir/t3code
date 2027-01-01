import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { describe, expect, it } from "vite-plus/test";

import {
  createThreadNotificationList,
  inAppNotificationTimeout,
} from "./forkInAppNotifications.logic";
import { formatShortcutLabel } from "./keybindings";

describe("inAppNotificationTimeout", () => {
  it("keeps the toast default of 5 seconds for both kinds", () => {
    expect(inAppNotificationTimeout("completion", DEFAULT_CLIENT_SETTINGS)).toBe(5000);
    expect(inAppNotificationTimeout("attention", DEFAULT_CLIENT_SETTINGS)).toBe(5000);
  });

  it("uses the chosen seconds, hides completions, and keeps attention open", () => {
    const settings = {
      ...DEFAULT_CLIENT_SETTINGS,
      inAppNotificationSeconds: 12,
      inAppNotificationCompletions: false,
      inAppNotificationAttentionStays: true,
    };
    expect(inAppNotificationTimeout("completion", settings)).toBeNull();
    expect(inAppNotificationTimeout("attention", settings)).toBe(0);
    expect(
      inAppNotificationTimeout("attention", {
        ...settings,
        inAppNotificationAttentionStays: false,
      }),
    ).toBe(12000);
  });
});

describe("createThreadNotificationList", () => {
  const setup = () => {
    let id = 0;
    const toasts = new Map<string, { readonly title: string; readonly gone: () => void }>();
    const ended: string[] = [];
    const newest: { title: string | null } = { title: null };
    const view = { isMuted: false, mutedPrefix: "", seen: new Set<string>() };
    const list = createThreadNotificationList<string, typeof view>({
      newId: () => `${(id += 1)}`,
      look: () => view,
      isMuted: (title, { isMuted, mutedPrefix }) =>
        isMuted || (mutedPrefix !== "" && title.startsWith(mutedPrefix)),
      isNews: (title, { seen }) => !seen.has(title),
      show: (notification, toast) => {
        const toastId = `toast ${(id += 1)}`;
        const gone = () => list.toastClosed(notification, toast);
        toasts.set(toastId, { title: notification.content, gone });
        return toastId;
      },
      update: () => {},
      hide: (toastId) => close(toastId),
      replace: () => {},
      onEnd: (title) => ended.push(title),
      onNewest: (notification) => void (newest.title = notification?.content ?? null),
    });
    const close = (toastId: string) => {
      const toast = toasts.get(toastId);
      toasts.delete(toastId);
      toast?.gone();
    };
    const setMuted = (isMuted: boolean) => {
      view.isMuted = isMuted;
      list.sync();
    };
    return {
      add: (thread: string, title: string) => list.add(thread, title, view),
      list,
      view,
      ended,
      newest: () => newest.title,
      setMuted,
      shown: () => [...toasts.values()].map(({ title }) => title),
      /** Closes a toast like its time or the user does. */
      closeToast: (title: string) =>
        close([...toasts].find(([, toast]) => toast.title === title)![0]),
    };
  };

  it("keeps notifications back, shows them in another tab, and hides them again", () => {
    const { add, ended, setMuted, shown } = setup();
    add("a", "asks");
    setMuted(true);
    add("b", "first");
    add("b", "last");
    expect(shown()).toEqual([]);
    // Only the last news of a thread that waits counts.
    expect(ended).toEqual(["first"]);
    setMuted(false);
    expect(shown()).toEqual(["asks", "last"]);
    setMuted(true);
    expect(shown()).toEqual([]);
    setMuted(false);
    expect(shown()).toEqual(["asks", "last"]);
    expect(ended).toEqual(["first"]);
  });

  it("keeps only the last one of a thread when it takes two toasts", () => {
    const { add, ended, setMuted, shown } = setup();
    add("a", "bell");
    add("a", "done");
    expect(shown()).toEqual(["bell", "done"]);
    setMuted(true);
    setMuted(false);
    expect(shown()).toEqual(["done"]);
    expect(ended).toEqual(["bell"]);
  });

  it("does not bring back what was closed, seen or opened", () => {
    const { add, list, view, ended, setMuted, shown, closeToast } = setup();
    add("a", "by hand");
    closeToast("by hand");
    add("open", "stays");
    list.threadOpened("open", false);
    expect(shown()).toEqual(["stays"]);
    setMuted(true);
    list.close(add("b", "while it waited"));
    add("c", "seen");
    list.threadOpened("open", false);
    view.seen.add("seen");
    setMuted(false);
    expect(shown()).toEqual([]);
    expect(ended).toEqual(["by hand", "while it waited", "stays", "seen"]);
  });

  it("shows three after a wait, and the next one when a toast goes", async () => {
    const { add, setMuted, shown, closeToast } = setup();
    setMuted(true);
    for (const thread of ["a", "b", "c", "d"]) add(thread, thread);
    setMuted(false);
    expect(shown()).toEqual(["a", "b", "c"]);
    closeToast("b");
    await Promise.resolve();
    expect(shown()).toEqual(["a", "c", "d"]);
  });

  it("gives the newest one a place, and shows the oldest one again later", async () => {
    const { add, ended, shown, closeToast } = setup();
    for (const thread of ["a", "b", "c", "d"]) add(thread, thread);
    expect(shown()).toEqual(["b", "c", "d"]);
    expect(ended).toEqual([]);
    closeToast("d");
    await Promise.resolve();
    expect(shown()).toEqual(["b", "c", "a"]);
  });

  it("names the newest toast, also one that came back, and none while all wait", async () => {
    const { add, newest, setMuted, closeToast } = setup();
    for (const thread of ["a", "b", "c", "d"]) add(thread, thread);
    closeToast("b");
    await Promise.resolve();
    expect(newest()).toBe("a");
    closeToast("a");
    expect(newest()).toBe("d");
    setMuted(true);
    expect(newest()).toBeNull();
  });

  it("shows a thread that lost its places only once again", async () => {
    const { add, ended, shown, closeToast } = setup();
    add("a", "bell");
    add("a", "done");
    for (const thread of ["b", "c", "d"]) add(thread, thread);
    expect(shown()).toEqual(["b", "c", "d"]);
    expect(ended).toEqual(["bell"]);
    closeToast("b");
    closeToast("c");
    await Promise.resolve();
    expect(shown()).toEqual(["d", "done"]);
  });

  it("fills the places after a move between two tabs that both mute", () => {
    const { add, list, view, shown } = setup();
    view.mutedPrefix = "b";
    for (const title of ["b1", "b2", "b3", "a1", "a2", "a3"]) add(title, title);
    expect(shown()).toEqual(["a1", "a2", "a3"]);
    view.mutedPrefix = "a";
    list.sync();
    expect(shown()).toEqual(["b1", "b2", "b3"]);
  });
});

describe("the keys of a notification", () => {
  it.each(["MacIntel", "Linux x86_64", "Win32"])("are no other default key on %s", (platform) => {
    const label = ({ shortcut }: (typeof DEFAULT_RESOLVED_KEYBINDINGS)[number]) =>
      formatShortcutLabel(shortcut, platform);
    for (const command of ["notification.open", "notification.makeNext"]) {
      const rule = DEFAULT_RESOLVED_KEYBINDINGS.find((candidate) => candidate.command === command)!;
      const same = DEFAULT_RESOLVED_KEYBINDINGS.filter((other) => label(other) === label(rule));
      expect(same).toEqual([rule]);
      expect(rule.whenAst).toBeUndefined();
    }
  });
});
