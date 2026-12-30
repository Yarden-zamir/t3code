// Fork: the installed web app's service worker (`installedAppEnabled`, `src/installedApp.ts`).
// It caches only the offline page, so new builds and Cloudflare Access redirects reach the page.
// RPC and WebSocket traffic never passes through it. `src/webPush.ts` registers it per
// environment with the scope `/push/<environmentId>/` for that server's Web Push messages.

const CACHE = "t3code-offline-v1";
const OFFLINE_PAGE = "/offline.html";
// A Cloudflare tunnel whose T3 server is down answers with one of these.
const UNREACHABLE_STATUSES = new Set([502, 503, 504, 530]);

self.addEventListener("install", (event) => {
  // Requests other than page loads skip this worker, where the browser supports static routes.
  if (event.addRoutes) {
    event
      .addRoutes({ condition: { not: { requestMode: "navigate" } }, source: "network" })
      .catch(() => undefined);
  }
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(OFFLINE_PAGE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
      await self.registration.navigationPreload?.enable();
      await self.clients.claim();
    })(),
  );
});

async function offlinePage() {
  const page = await caches.match(OFFLINE_PAGE);
  if (!page) throw new Error("The offline page is not in the cache.");
  return page;
}

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate" || event.request.method !== "GET") return;
  event.respondWith(
    (async () => {
      try {
        const preloaded = await event.preloadResponse;
        const response = preloaded instanceof Response ? preloaded : await fetch(event.request);
        return UNREACHABLE_STATUSES.has(response.status) ? await offlinePage() : response;
      } catch {
        return offlinePage();
      }
    })(),
  );
});

// A Web Push message from the server (`apps/server/src/fork/webPush/WebPush.ts`). It has the same
// tag as the page notification of the thread, so one replaces the other.
self.addEventListener("push", (event) => {
  const message = event.data?.json();
  if (
    typeof message?.title !== "string" ||
    typeof message.body !== "string" ||
    typeof message.tag !== "string" ||
    typeof message.url !== "string"
  ) {
    return;
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // The window in front already shows this thread.
      const showsPath = (client) => new URL(client.url).pathname === message.url;
      if (windows.some((client) => client.focused && showsPath(client))) return;
      await self.registration.showNotification(message.title, {
        body: message.body,
        tag: message.tag,
        icon: "/icon-192x192.png",
        data: { url: message.url, push: true },
      });
    })(),
  );
});

/** Sends the click to a window. True when it opens the thread, false without an answer in time. */
function opens(client, click, ms) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (event) => resolve(event.data === true);
    setTimeout(() => resolve(false), ms);
    client.postMessage({ ...click, until: Date.now() + ms }, [port2]);
  });
}

// A click goes to one window after the other, the one in front first, until one answers that it opens
// the thread, else to a new window. The browser allows that only shortly after the click. Chromium
// allows one `focus` or `openWindow`, also a failed one. WebKit checks each of the two separately.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { tag, data } = event.notification;
  const { origin } = self.location;
  const target = new URL((typeof data === "string" ? data : data?.url) ?? "/", origin);
  const url =
    target.origin === origin
      ? target.pathname.replace(/^\/+/, "/") + target.search + target.hash
      : "/";
  event.waitUntil(
    (async () => {
      // The push workers control no page, so they also look at windows they do not control.
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const type = data?.push === true ? "t3code:open-url" : "t3code:notification-click";
      const deadline = Date.now() + 800;
      for (const client of windows.toSorted((one, other) => other.focused - one.focused)) {
        const ms = Math.min(300, deadline - Date.now());
        if (ms <= 0) break;
        if (!(await opens(client, { type, tag, url }, ms))) continue;
        const isFocused = await client.focus().then(
          () => true,
          () => false,
        );
        // Without the focus the thread is open there all the same, unless the window is gone.
        if (isFocused || (await self.clients.get(client.id))) return;
        break;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
