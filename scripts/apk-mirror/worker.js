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

/** The APKs of both apps, newest first; the last good list when GitHub refuses. */
async function releases(env, ctx) {
  const key = new Request(`https://releases.invalid/${env.REPO}`);
  const kept = await caches.default.match(key).then((hit) => hit?.json());
  if (kept && Date.now() - kept.fetchedAt < INDEX_TTL * 1000) return kept.list;
  const response = await fetch(`https://api.github.com/repos/${env.REPO}/releases?per_page=30`, {
    headers: {
      "user-agent": "t3-apk-mirror",
      accept: "application/vnd.github+json",
      ...(env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
    },
  });
  if (!response.ok) {
    if (kept) return kept.list;
    throw new NoReleaseList(`GitHub releases ${response.status} and no list kept yet`);
  }
  const list = (await response.json())
    .flatMap((release) =>
      release.assets
        .filter((asset) => APPS.some((app) => app.apk.test(asset.name)))
        .map((asset) => ({
          name: asset.name,
          size: asset.size,
          url: asset.browser_download_url,
          publishedAt: release.published_at,
        })),
    )
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  ctx.waitUntil(
    caches.default.put(
      key,
      new Response(JSON.stringify({ fetchedAt: Date.now(), list }), {
        headers: { "cache-control": `max-age=${LIST_KEEP}` },
      }),
    ),
  );
  return list;
}

async function index(app, env, ctx) {
  const rows = (await releases(env, ctx))
    .filter((asset) => app.apk.test(asset.name))
    .map(
      (asset) =>
        `<li><a href="/${asset.name}">${asset.name}</a> ${(asset.size / 1e6).toFixed(0)} MB ${asset.publishedAt}</li>`,
    );
  const html = `<!doctype html><meta charset="utf-8"><title>${app.title}</title><h1>${app.title}</h1><p><a href="/${app.latest}">latest</a></p><ul>${rows.join("")}</ul>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": `max-age=${INDEX_TTL}`,
    },
  });
}

async function latest(app, request, env, ctx) {
  const newest = (await releases(env, ctx)).find((asset) => app.apk.test(asset.name));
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
  const asset = (await releases(env, ctx)).find((item) => item.name === name);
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
