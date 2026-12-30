// oxlint-disable-next-line effecttsgo/node-builtin-import -- reads the worker, a plain script of the public folder
import * as NodeFS from "node:fs";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const WORKER = NodeFS.readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

type Worker = {
  readonly click: (data: unknown, tag?: string) => Promise<void>;
};

/** A browser with one service worker and some windows of the installed app. */
function makeBrowser() {
  const windows: ReturnType<typeof makeWindow>[] = [];
  const opened: string[] = [];
  const makeWindow = (name: string, focuses: boolean) => {
    const page = new EventTarget();
    const client = {
      id: name,
      url: "https://t3.example/",
      focused: false,
      focus: async () => {
        if (!focuses) throw new Error("not allowed");
        for (const other of windows) other.client.focused = other.client === client;
        return client;
      },
      postMessage: (data: unknown, ports: MessagePort[] = []) =>
        page.dispatchEvent(new MessageEvent("message", { data, ports })),
    };
    return { name, client, page };
  };
  const listeners = new Map<string, (event: unknown) => void>();
  const self = {
    location: { origin: "https://t3.example" },
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    clients: {
      matchAll: async () => windows.map(({ client }) => client),
      get: async (id: string) => windows.find(({ client }) => client.id === id)?.client,
      openWindow: async (url: string) => void opened.push(url),
    },
  };
  // Runs the script of the worker with a stand-in for its global object.
  new Function("self", "caches", WORKER)(self, {});
  const worker: Worker = {
    click: async (data, tag = "thread") => {
      let done: Promise<unknown> = Promise.resolve();
      listeners.get("notificationclick")!({
        notification: { close: () => undefined, tag, data },
        waitUntil: (work: Promise<unknown>) => (done = work),
      });
      await done;
    },
  };
  return {
    worker,
    opened,
    /** Opens a window and loads the module of the page in it. It notes where the page goes. */
    open: async (name: string, went: string[], options: { readonly focuses?: boolean } = {}) => {
      const window = makeWindow(name, options.focuses !== false);
      windows.push(window);
      vi.resetModules();
      vi.stubGlobal("navigator", {
        platform: "MacIntel",
        userAgent: "Chrome",
        serviceWorker: window.page,
      });
      vi.stubGlobal("window", { location: { origin: "https://t3.example" } });
      const app = await import("./installedAppClicks");
      return {
        show: () => app.setNotificationClickAction("thread", () => went.push(`${name} action`)),
        listen: () =>
          app.listenForInstalledAppNotificationClicks((url) => went.push(`${name} ${url}`)),
        focus: () => window.client.focus(),
        /** Keeps the messages back until the returned function runs. */
        hold: () => {
          const deliver = window.client.postMessage;
          const held: Parameters<typeof deliver>[] = [];
          window.client.postMessage = (...message) => {
            held.push(message);
            return true;
          };
          return () => {
            for (const message of held) deliver(...message);
          };
        },
        closeOnFocus: () => {
          window.client.focus = async () => {
            windows.splice(windows.indexOf(window), 1);
            throw new Error("gone");
          };
        },
        /** The window does not answer any more. */
        mute: () => void (window.client.postMessage = () => true),
        close: () => windows.splice(windows.indexOf(window), 1),
      };
    },
  };
}

describe("a click on a notification of the installed app", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens the thread once, in the window that it brings to the front", async () => {
    const browser = makeBrowser();
    const went: string[] = [];
    const a = await browser.open("A", went);
    a.listen();
    a.show();
    const b = await browser.open("B", went);
    b.listen();
    await b.focus();
    await browser.worker.click("/one/thread");
    expect(went).toEqual(["B /one/thread"]);
    await a.focus();
    await browser.worker.click("/one/thread");
    expect(went).toEqual(["B /one/thread", "A action"]);
  });

  it("opens the thread in another window after its window closed or loaded again", async () => {
    const browser = makeBrowser();
    const went: string[] = [];
    const a = await browser.open("A", went);
    a.listen();
    a.show();
    a.close();
    // The page loads, is a pairing or guest page, or runs an older version: it does not say yes.
    const again = await browser.open("A again", went);
    await again.focus();
    await browser.worker.click("/one/thread");
    expect([went, browser.opened]).toEqual([[], ["/one/thread"]]);
    const b = await browser.open("B", went);
    b.listen();
    await again.focus();
    await browser.worker.click("/one/thread");
    expect(went).toEqual(["B /one/thread"]);
    again.listen();
    await browser.worker.click("/one/thread");
    expect(went).toEqual(["B /one/thread", "B /one/thread"]);
    expect(browser.opened).toHaveLength(1);
  });

  it.each([
    ["https://t3.example/one/thread?a=1#guide=x", "/one/thread?a=1#guide=x"],
    ["//evil.example/one", "/"],
    ["/\\evil.example/one", "/"],
    ["https://t3.example//evil.example", "/evil.example"],
    ["https://evil.example/one", "/"],
  ])("keeps the click on this server: %s", async (address, path) => {
    const browser = makeBrowser();
    await browser.worker.click(address);
    expect(browser.opened).toEqual([path]);
    const went: string[] = [];
    (await browser.open("A", went)).listen();
    await browser.worker.click({ url: address, push: true });
    expect(went).toEqual([`A ${path}`]);
  });

  it("opens the thread once, also in a window that does not come to the front", async () => {
    const browser = makeBrowser();
    const went: string[] = [];
    (await browser.open("A", went, { focuses: false })).listen();
    await browser.worker.click({ url: "/one/thread", push: true });
    expect([went, browser.opened]).toEqual([["A /one/thread"], []]);
  });

  it("opens the path of a push message", async () => {
    const browser = makeBrowser();
    const went: string[] = [];
    (await browser.open("A", went)).listen();
    await browser.worker.click({ url: "/one/thread", push: true });
    expect(went).toEqual(["A /one/thread"]);
  });

  it("tries the next window when the first one left the app, and is bounded in time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const browser = makeBrowser();
    const went: string[] = [];
    const a = await browser.open("A", went);
    const leave = a.listen();
    const silent = await browser.open("silent", went);
    silent.mute();
    const b = await browser.open("B", went);
    b.listen();
    await a.focus();
    const clicked = browser.worker.click("/one/thread");
    // "A" can leave the app shell right after it, and the other windows are not asked.
    await vi.waitFor(() => expect(went).toEqual(["A /one/thread"]));
    leave();
    await vi.advanceTimersByTimeAsync(2000);
    await clicked;
    expect([went, browser.opened]).toEqual([["A /one/thread"], []]);

    b.close();
    const more = await Promise.all(["C", "D", "E", "F"].map((name) => browser.open(name, went)));
    for (const window of more) window.mute();
    went.length = 0;
    const late = browser.worker.click("/one/thread");
    await vi.advanceTimersByTimeAsync(1000);
    await late;
    expect([went, browser.opened]).toEqual([[], ["/one/thread"]]);
    vi.useRealTimers();
  });

  it("a busy window ignores a click that already went elsewhere", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const browser = makeBrowser();
    const went: string[] = [];
    const busy = await browser.open("A", went);
    busy.listen();
    const work = busy.hold();
    const clicked = browser.worker.click("/one/thread");
    // The very moment in which the worker gives the click to a new window.
    await vi.advanceTimersByTimeAsync(300);
    await clicked;
    expect(browser.opened).toEqual(["/one/thread"]);
    work();
    expect(went).toEqual([]);
    vi.useRealTimers();
  });

  it("opens a new window when the one that answered is gone before its focus", async () => {
    const browser = makeBrowser();
    const went: string[] = [];
    const a = await browser.open("A", went, { focuses: false });
    a.listen();
    a.closeOnFocus();
    await browser.worker.click("/one/thread");
    expect(browser.opened).toEqual(["/one/thread"]);
  });
});
