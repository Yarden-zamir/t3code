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

/** Whether the app runs in the window, so that it can open a path. Other pages do not answer. */
function canOpen(client) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (event) => resolve(event.data === true);
    setTimeout(() => resolve(false), 400);
    client.postMessage({ type: "t3code:can-open" }, [port2]);
  });
}

// Page notifications come from `showInstalledAppNotification`. A click goes to one window that can
// open the thread, the one in front first. That window runs its click action for the tag, or opens
// the path when another window showed the notification. Without such a window, a new one opens.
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
      const answers = await Promise.all(windows.map(canOpen));
      const able = windows.filter((_client, index) => answers[index]);
      const client = able.find((candidate) => candidate.focused) ?? able[0];
      try {
        await client.focus();
      } catch {
        // No window, or it closed meanwhile, or the browser does not let it come to the front.
        await self.clients.openWindow(url);
        return;
      }
      const type = data?.push === true ? "t3code:open-url" : "t3code:notification-click";
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- `Client.postMessage` has no target origin. The clients of a worker share its origin.
      client.postMessage({ type, tag, url });
    })(),
  );
});
