import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  createThreadNotificationList,
  inAppNotificationTimeout,
} from "./forkInAppNotifications.logic";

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
    const toasts = new Map<string, string>();
    const ended: string[] = [];
    const state = { isMuted: false, isNews: true };
    const list = createThreadNotificationList<string>({
      newId: () => `${(id += 1)}`,
      isMuted: () => state.isMuted,
      isNews: () => state.isNews,
      show: (notification, toast) => {
        const toastId = `toast ${(id += 1)}`;
        toasts.set(toastId, notification.content);
        closeByHand.set(notification.content, () => list.toastClosed(notification, toast));
        return toastId;
      },
      update: () => {},
      hide: (toastId) => {
        const closed = toasts.get(toastId);
        toasts.delete(toastId);
        closeByHand.get(closed ?? "")?.();
      },
      onEnd: (content) => ended.push(content),
    });
    const closeByHand = new Map<string, () => void>();
    const setMuted = (isMuted: boolean) => {
      state.isMuted = isMuted;
      list.sync();
    };
    return { list, state, ended, closeByHand, setMuted, shown: () => [...toasts.values()] };
  };

  it("keeps notifications back, shows them in another tab, and hides them again", () => {
    const { list, ended, setMuted, shown } = setup();
    list.add("a", "asks", 0);
    setMuted(true);
    list.add("b", "first", 1);
    list.add("b", "last", 2);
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

  it("does not bring back what was closed or seen", () => {
    const { list, state, ended, closeByHand, setMuted, shown } = setup();
    list.add("a", "by hand", 0);
    closeByHand.get("by hand")!();
    setMuted(true);
    list.close(list.add("b", "while it waited", 1));
    list.add("c", "seen", 2);
    state.isNews = false;
    setMuted(false);
    expect(shown().filter((title) => title !== "by hand")).toEqual([]);
    expect(ended).toEqual(["by hand", "while it waited", "seen"]);
  });
});
