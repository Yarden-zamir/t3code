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

/** The tag in the download address of an asset, `.../download/<tag>/<name>`. */
const tagOf = (asset) => decodeURIComponent(asset.url.split("/").at(-2));

/**
 * The APKs of one app, newest first. The kept list holds both apps, and fills in only for an app that
 * GitHub's answer lacks. `unknown` names the apps without an APK whose search GitHub refused.
 */
async function apksOf(app, env, ctx) {
  const key = new Request(`https://releases.invalid/${env.REPO}`);
  let state = await caches.default.match(key).then((hit) => hit?.json());
  const fresh = state && Date.now() - state.fetchedAt < INDEX_TTL * 1000;
  if (!fresh || state.unknown?.includes(app.title)) {
    const { found, tags, refused, ended } = await search(env);
    // An APK is gone when its release answered without it, or when no release is left to ask.
    const kept = (state?.list ?? []).filter((asset) => !ended && !tags.has(tagOf(asset)));
    const lists = APPS.map((entry) => {
      const own = ofApp(entry, found);
      return own.length > 0 ? own : ofApp(entry, kept);
    });
    state = {
      fetchedAt: Date.now(),
      list: lists.flat().sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)),
      unknown: refused
        ? APPS.filter((_, index) => lists[index].length === 0).map((entry) => entry.title)
        : [],
    };
    // Without any answer there is nothing new to keep.
    if (tags.size > 0 || !refused)
      ctx.waitUntil(
        caches.default.put(
          key,
          new Response(JSON.stringify(state), {
            headers: { "cache-control": `max-age=${LIST_KEEP}` },
          }),
        ),
      );
  }
  if (state.unknown?.includes(app.title))
    throw new NoReleaseList("GitHub refused the release list, and no list is kept yet");
  return ofApp(app, state.list);
}

/** Reads releases, newest first, until each app has an APK, GitHub refuses or the limit is reached. */
async function search(env) {
  const found = [];
  const tags = new Set();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = await releasePage(page, env);
    if (!batch) return { found, tags, refused: true, ended: false };
    for (const release of batch) {
      tags.add(release.tag_name);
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
    }
    if (batch.length < PAGE_SIZE) return { found, tags, refused: false, ended: true };
    if (APPS.every((app) => ofApp(app, found).length > 0)) break;
  }
  return { found, tags, refused: false, ended: false };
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
  const html = `<!doctype html><meta charset="utf-8"><title>${app.title}</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect x='7' y='7' width='55' height='55' rx='9' fill='%2319191b'/%3E%3Crect x='2.5' y='2.5' width='55' height='55' rx='9' fill='%236EE7A0' stroke='%2319191b' stroke-width='3'/%3E%3Crect x='16' y='24' width='28' height='20' rx='4' fill='%23fff' stroke='%2319191b' stroke-width='3'/%3E%3Cpath d='M16 24A14 13 0 0 1 44 24Z' fill='%23fff' stroke='%2319191b' stroke-width='3' stroke-linejoin='round' stroke-linecap='round'/%3E%3Cpath d='M20 13L23 17M40 13L37 17' fill='none' stroke='%2319191b' stroke-width='3' stroke-linejoin='round' stroke-linecap='round'/%3E%3Ccircle cx='25' cy='19' r='2.5' fill='%2319191b'/%3E%3Ccircle cx='35' cy='19' r='2.5' fill='%2319191b'/%3E%3Cpath d='M30 28V38M25 34L30 39L35 34' fill='none' stroke='%2319191b' stroke-width='3.5' stroke-linejoin='round' stroke-linecap='round'/%3E%3C/svg%3E"><h1>${app.title}</h1>${body}`;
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
