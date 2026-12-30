// Fork: the Android APKs of each fork release through Cloudflare's cache (kitshn.recipe.ts). Obtainium
// reads /index.html and /nitro/index.html as HTML sources; docs/fork/features.md has the link filters.
// GitHub often answers 403, because its limit counts Cloudflare's shared addresses: the last good list
// stays 30 days, and a secret KITSHN_GITHUB_TOKEN lifts the limit.

// Each app has its own names, so no list or "latest" address ever offers the other app's APK.
const MOBILE = {
  apk: /^t3code-.+-android\.apk$/,
  title: "T3 Code fork Android builds",
  latest: "latest/t3code-android.apk",
};
const NITRO = {
  apk: /^t3nitro-.+\.apk$/,
  title: "T3 Nitro fork Android builds",
  latest: "nitro/latest/t3nitro.apk",
};
const APPS = [MOBILE, NITRO];
const INDEX_TTL = 300;
const LIST_KEEP = 30 * 24 * 3600;
const PAGE_SIZE = 30;
// GitHub allows 60 calls an hour without a token, and a list is asked for every 5 minutes.
const MAX_PAGES = 4;

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response("GET only", { status: 405 });
    const name = decodeURIComponent(new URL(request.url).pathname.slice(1));
    try {
      if (name === "" || name === "index.html") return await index(MOBILE, env, ctx);
      if (name === "nitro" || name === "nitro/index.html") return await index(NITRO, env, ctx);
      if (name === MOBILE.latest || name === "latest")
        return await latest(MOBILE, request, env, ctx);
      if (name === NITRO.latest || name === "nitro/latest")
        return await latest(NITRO, request, env, ctx);
      if (!APPS.some((app) => app.apk.test(name)))
        return new Response("Not found", { status: 404 });
      return await apk(name, request, env, ctx);
    } catch (error) {
      if (!(error instanceof NoReleaseList)) throw error;
      return new Response(error.message, { status: 503, headers: { "retry-after": "300" } });
    }
  },
};

class NoReleaseList extends Error {}

/** One page of releases, newest first, or undefined when GitHub does not give it. */
async function releasePage(page, env) {
  try {
    const response = await fetch(
      `https://api.github.com/repos/${env.REPO}/releases?per_page=${PAGE_SIZE}&page=${page}`,
      {
        headers: {
          "user-agent": "t3-apk-mirror",
          accept: "application/vnd.github+json",
          ...(env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
        },
      },
    );
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

const ofApp = (app, list) => list.filter((asset) => app.apk.test(asset.name));

/**
 * The APKs of both apps, newest first. An app whose newest APK is on an older release, or whose page
 * GitHub refuses, keeps the APKs of the last list. `complete` is false when a page was refused, so
 * an app without an APK may still have one.
 */
async function releases(env, ctx) {
  const key = new Request(`https://releases.invalid/${env.REPO}`);
  const kept = await caches.default.match(key).then((hit) => hit?.json());
  if (kept && Date.now() - kept.fetchedAt < INDEX_TTL * 1000)
    return { list: kept.list, complete: true };
  const found = [];
  let complete = true;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = await releasePage(page, env);
    if (!batch) {
      complete = false;
      break;
    }
    for (const release of batch)
      for (const asset of release.assets) {
        // An interrupted upload leaves an empty asset that is not "uploaded".
        if (asset.state !== "uploaded" || !(asset.size > 0)) continue;
        if (!APPS.some((app) => app.apk.test(asset.name))) continue;
        found.push({
          name: asset.name,
          size: asset.size,
          url: asset.browser_download_url,
          publishedAt: release.published_at,
        });
      }
    // An app with a kept APK needs no search in older releases.
    if (batch.length < PAGE_SIZE) break;
    if (APPS.every((app) => ofApp(app, [...found, ...(kept?.list ?? [])]).length > 0)) break;
  }
  const list = APPS.flatMap((app) => {
    const own = ofApp(app, found);
    return own.length > 0 ? own : ofApp(app, kept?.list ?? []);
  }).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  if (complete)
    ctx.waitUntil(
      caches.default.put(
        key,
        new Response(JSON.stringify({ fetchedAt: Date.now(), list }), {
          headers: { "cache-control": `max-age=${LIST_KEEP}` },
        }),
      ),
    );
  return { list, complete };
}

/** The APKs of one app. Throws when there are none only because GitHub refused. */
async function apksOf(app, env, ctx) {
  const { list, complete } = await releases(env, ctx);
  const own = ofApp(app, list);
  if (own.length === 0 && !complete)
    throw new NoReleaseList("GitHub refused the release list, and no list is kept yet");
  return own;
}

async function index(app, env, ctx) {
  const rows = (await apksOf(app, env, ctx)).map(
    (asset) =>
      `<li><a href="/${asset.name}">${asset.name}</a> ${(asset.size / 1e6).toFixed(0)} MB ${asset.publishedAt}</li>`,
  );
  const body =
    rows.length > 0
      ? `<p><a href="/${app.latest}">latest</a></p><ul>${rows.join("")}</ul>`
      : "<p>No APK is available yet. The next release that changes the app adds one.</p>";
  const html = `<!doctype html><meta charset="utf-8"><title>${app.title}</title><h1>${app.title}</h1>${body}`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": `max-age=${INDEX_TTL}`,
    },
  });
}

async function latest(app, request, env, ctx) {
  const [newest] = await apksOf(app, env, ctx);
  if (!newest) return new Response("No release", { status: 404 });
  return Response.redirect(new URL(`/${newest.name}`, request.url).toString(), 302);
}

async function apk(name, request, env, ctx) {
  // The stored copy has no range; the match carries the request's Range header so one copy
  // answers every range request with a 206.
  const key = new Request(new URL(`/${name}`, request.url).toString());
  const hit = await caches.default.match(new Request(key, { headers: request.headers }), {
    ignoreMethod: true,
  });
  if (hit) return hit;
  const app = APPS.find((entry) => entry.apk.test(name));
  const asset = (await apksOf(app, env, ctx)).find((item) => item.name === name);
  if (!asset) return new Response("Not found", { status: 404 });
  const upstream = await fetch(asset.url, { headers: { "user-agent": "t3-apk-mirror" } });
  if (!upstream.ok || !upstream.body)
    return new Response(`GitHub ${upstream.status}`, { status: 502 });
  const response = new Response(upstream.body, {
    headers: {
      "content-type": "application/vnd.android.package-archive",
      "content-length": upstream.headers.get("content-length") ?? String(asset.size),
      "cache-control": "public, max-age=31536000, immutable",
      "accept-ranges": "bytes",
      // Cloudflare's cache answers Range requests only for a response with an ETag.
      etag: `"${name}"`,
    },
  });
  ctx.waitUntil(caches.default.put(key, response.clone()));
  return response;
}
