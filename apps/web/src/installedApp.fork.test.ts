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
      url: "https://t3.example/",
      focused: false,
      focus: async () => {
        if (!focuses) throw new Error("not allowed");
        for (const other of windows) other.client.focused = other.client === client;
        return client;
      },
      postMessage: (data: unknown) => page.dispatchEvent(new MessageEvent("message", { data })),
    };
    return { name, client, page };
  };
  const listeners = new Map<string, (event: unknown) => void>();
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    clients: {
      matchAll: async () => windows.map(({ client }) => client),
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
      const registration = {
        active: {},
        showNotification: async () => undefined,
        getNotifications: async () => [],
      };
      vi.stubGlobal("navigator", {
        platform: "MacIntel",
        userAgent: "Chrome",
        serviceWorker: Object.assign(window.page, { getRegistration: async () => registration }),
      });
      const app = await import("./installedApp");
      return {
        show: () =>
          app.showInstalledAppNotification(
            "Done",
            { body: "", tag: "thread", url: "/one/thread" },
            () => went.push(`${name} action`),
          ),
        listen: () =>
          app.listenForInstalledAppNotificationClicks((url) => went.push(`${name} ${url}`)),
        focus: () => window.client.focus(),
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
    await a.show();
    const b = await browser.open("B", went);
    b.listen();
    await b.focus();
    await browser.worker.click("/one/thread");
    expect(went).toEqual(["B /one/thread"]);
    await a.focus();
    await browser.worker.click("/one/thread");
    expect(went).toEqual(["B /one/thread", "A action"]);
  });

  it("opens the thread after its window closed or loaded again", async () => {
    const browser = makeBrowser();
    const went: string[] = [];
    const a = await browser.open("A", went);
    a.listen();
    await a.show();
    a.close();
    const again = await browser.open("A again", went);
    // The click comes before the page is ready for it.
    await browser.worker.click("/one/thread");
    expect(went).toEqual([]);
    again.listen();
    expect(went).toEqual(["A again /one/thread"]);
    again.listen();
    expect(went).toHaveLength(1);
    again.close();
    await browser.worker.click("/one/thread");
    expect(browser.opened).toEqual(["/one/thread"]);
  });

  it("opens a new window when the open one does not come to the front", async () => {
    const browser = makeBrowser();
    const went: string[] = [];
    (await browser.open("A", went, { focuses: false })).listen();
    await browser.worker.click({ url: "/one/thread", push: true });
    expect([went, browser.opened]).toEqual([[], ["/one/thread"]]);
  });

  it("opens the path of a push message", async () => {
    const browser = makeBrowser();
    const went: string[] = [];
    (await browser.open("A", went)).listen();
    await browser.worker.click({ url: "/one/thread", push: true });
    expect(went).toEqual(["A /one/thread"]);
  });
});
