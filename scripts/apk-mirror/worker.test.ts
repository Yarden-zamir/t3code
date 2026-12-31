// oxlint-disable effecttsgo/node-builtin-import -- reads the workflow files that name the APKs.
// Fork: older releases still hold the APK of the old phone app next to the one of Nitro. Neither the
// mirror nor the update filter may offer it.
import * as NodeFS from "node:fs";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// @ts-expect-error -- kitshn deploys the Worker as plain JavaScript, so it has no types.
import worker from "./worker.js";

const VERSION = "0.1.19-nightly.20261230.9350000";
const MOBILE = `t3code-${VERSION}-android.apk`;
const NITRO = `t3nitro-${VERSION}.apk`;
const workflow = (name: string) =>
  NodeFS.readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), "utf8");

/** The pattern that a workflow uses to find the newest earlier release with an APK. */
const planPattern = (name: string) =>
  new RegExp(/^ {6}asset: '(.+)'$/m.exec(workflow(name))?.[1] ?? "missing");

interface Asset {
  readonly name: string;
  readonly state?: string;
  readonly size?: number;
}

interface Release {
  readonly tag: string;
  readonly assets: ReadonlyArray<string | Asset>;
  readonly publishedAt?: string;
}

/** Each release is a minute older than the one before it. */
const publishedAt = (index: number) => {
  const minutes = 1439 - index;
  const two = (value: number) => String(value).padStart(2, "0");
  return `2026-12-30T${two(Math.floor(minutes / 60))}:${two(minutes % 60)}:00Z`;
};

/** A mirror with its own cache. `releases` holds the assets of each release, newest first. */
function mirror(releases: ReadonlyArray<Release>) {
  const cache = new Map<string, string>();
  const github = { releases, refuseFromPage: Infinity, pages: [] as number[] };
  vi.stubGlobal("caches", {
    default: {
      match: async (request: Request) => {
        const body = cache.get(request.url);
        return body === undefined ? undefined : new Response(body);
      },
      put: async (request: Request, response: Response) => {
        cache.set(request.url, await response.text());
      },
    },
  });
  vi.stubGlobal("fetch", async (url: string) => {
    const query = new URL(url).searchParams;
    const page = Number(query.get("page"));
    const size = Number(query.get("per_page"));
    github.pages.push(page);
    if (page >= github.refuseFromPage) return new Response("rate limit", { status: 403 });
    return Response.json(
      github.releases
        .slice((page - 1) * size, page * size)
        .map(({ tag, assets, publishedAt: published }, index) => ({
          tag_name: tag,
          published_at: published ?? publishedAt((page - 1) * size + index),
          assets: assets.map((asset) => {
            const {
              name,
              state = "uploaded",
              size: bytes = 1,
            } = typeof asset === "string" ? { name: asset } : asset;
            return {
              name,
              state,
              size: bytes,
              browser_download_url: `https://x.test/download/${tag}/${name}`,
            };
          }),
        })),
    );
  });
  const get = async (path: string): Promise<Response> => {
    const writes: Array<Promise<unknown>> = [];
    const response = await worker.fetch(
      new Request(`https://apk.test/${path}`),
      { REPO: "owner/repo" },
      { waitUntil: (write: Promise<unknown>) => writes.push(write) },
    );
    await Promise.all(writes);
    return response;
  };
  const keep = (state: unknown) =>
    cache.set("https://releases.invalid/owner/repo", JSON.stringify(state));
  return {
    get,
    github,
    keep,
    latest: async (path: string) => (await get(path)).headers.get("location"),
  };
}

const release = (tag: string, ...assets: ReadonlyArray<string | Asset>): Release => ({
  tag,
  assets,
});
const noAssets = (count: number) =>
  Array.from({ length: count }, (_, index) => release(`empty-${index}`));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the APKs of Nitro", () => {
  it("are named by the workflow as the filters expect", () => {
    const version = "${{ needs.plan.outputs.version }}";
    expect(workflow("fork-android-nitro")).toContain(`file: t3nitro-${version}.apk\n`);
  });

  it.each([
    ["the plan of Fork Android Nitro", planPattern("fork-android-nitro")],
    // The filter that docs/fork/features.md gives for Obtainium.
    ["the Obtainium filter", /t3nitro-.*\.apk/],
  ])("%s takes only Nitro's APK", (_name, pattern) => {
    expect(pattern.test(NITRO)).toBe(true);
    expect(pattern.test(MOBILE)).toBe(false);
  });

  it("come from one GitHub page on a cold cache, although 120 releases lack the old app", async () => {
    const { get, github } = mirror([release("v2", NITRO), ...noAssets(130), release("v1", MOBILE)]);
    const html = await (await get("nitro/index.html")).text();
    expect(html).toContain(`href="/${NITRO}"`);
    expect(github.pages).toEqual([1]);
  });

  it("leaves the old app out of a list that the version for both apps kept", async () => {
    const now = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ["Date"], now });
    const { get, latest, keep } = mirror([]);
    const asset = (name: string) => ({
      name,
      size: 1,
      url: `https://x.test/download/v1/${name}`,
      publishedAt: publishedAt(0),
    });
    keep({ fetchedAt: now, list: [asset(MOBILE), asset(NITRO)], unknown: [] });
    expect(await latest("nitro/latest")).toMatch(NITRO);
    expect(await (await get("nitro/index.html")).text()).not.toContain(MOBILE);
  });
});

it.each(["", "index.html", "latest", "latest/t3code-android.apk", MOBILE])(
  "the old app's address /%s names Nitro's, without a GitHub request",
  async (path) => {
    const { get, github } = mirror([release("v1", NITRO, MOBILE)]);
    const response = await get(path);
    expect(response.status).toBe(410);
    expect(await response.text()).toContain("https://apk.test/nitro/index.html");
    expect(github.pages).toEqual([]);
  },
);

describe("the mirror's list", () => {
  const [index, latest, own, other] = ["nitro/index.html", "nitro/latest", NITRO, MOBILE];
  const older = own.replace("9350000", "9340000");
  const newer = (name: string) => name.replace("9350000", "9360000");

  it("skips an upload that did not finish", async () => {
    for (const broken of [
      { name: own, state: "starter", size: 0 },
      { name: own, state: "starter", size: 5 },
      { name: own, size: 0 },
    ]) {
      const { get, latest: location } = mirror([
        release("v2", broken, other),
        release("v1", older),
      ]);
      expect(await location(latest)).toMatch(older);
      expect(await (await get(index)).text()).not.toContain(own);
    }
  });

  it("puts the APK that was published last first, whatever the order of GitHub", async () => {
    const { latest: location } = mirror([
      { ...release("v1", own), publishedAt: "2026-12-30T08:00:00Z" },
      { ...release("v2", newer(own)), publishedAt: "2026-12-31T08:00:00Z" },
    ]);
    expect(await location(latest)).toMatch(newer(own));
  });

  it("finds an APK on an older page, and stops there", async () => {
    const { latest: location, github } = mirror([
      release("v2", other),
      ...noAssets(69),
      release("v1", own),
      ...noAssets(60),
    ]);
    expect(await location(latest)).toMatch(own);
    expect(github.pages).toEqual([1, 2, 3]);
  });

  it("stops looking after 4 pages, and says that there is no APK", async () => {
    const { get, github } = mirror([release("v2", other), ...noAssets(299)]);
    const response = await get(index);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain("No APK is available yet");
    expect(html).not.toContain("<a ");
    expect((await get(latest)).status).toBe(404);
    expect(github.pages).toEqual([1, 2, 3, 4]);
  });

  /** Lets the kept list expire. */
  const later = () => {
    vi.setSystemTime(vi.getMockedSystemTime()!.valueOf() + 6 * 60_000);
  };
  const onFakeTime = () => vi.useFakeTimers({ toFake: ["Date"], now: 1_800_000_000_000 });

  it("keeps the last known APK past the search limit, and when GitHub refuses", async () => {
    onFakeTime();
    const { latest: location, github } = mirror([release("v1", own, other)]);
    expect(await location(latest)).toMatch(own);
    github.releases = [release("v2", newer(other)), ...noAssets(200), release("v1", own)];
    for (const [refuseFromPage, pages] of [
      [Infinity, [1, 2, 3, 4]],
      [2, [1, 2]],
      [1, [1]],
    ] as const) {
      later();
      github.refuseFromPage = refuseFromPage;
      github.pages = [];
      expect(await location(latest)).toMatch(own);
      expect(github.pages).toEqual(pages);
    }
  });

  it("finds a newer APK on an older page although an old one is kept", async () => {
    onFakeTime();
    const { latest: location, github } = mirror([release("v1", own, other)]);
    expect(await location(latest)).toMatch(own);
    later();
    github.releases = [
      release("v3", newer(other)),
      ...noAssets(40),
      release("v2", newer(own)),
      release("v1", own, other),
    ];
    expect(await location(latest)).toMatch(newer(own));
  });

  it("drops a kept APK that its release no longer has", async () => {
    onFakeTime();
    const { get, latest: location, github } = mirror([release("v1", own, other)]);
    expect(await location(latest)).toMatch(own);
    for (const [releases, refuseFromPage, status] of [
      // The release answers without the APK, but an older one may be on the refused page.
      [[release("v1", other), ...noAssets(40)], 2, 503],
      // GitHub refuses everything, so nothing says that the APK is gone.
      [[], 1, 503],
      [[release("v1", other), ...noAssets(40)], Infinity, 404],
    ] as const) {
      later();
      github.releases = releases;
      github.refuseFromPage = refuseFromPage;
      expect((await get(latest)).status).toBe(status);
    }
  });

  it("answers 503 while a refused page may hold the APK", async () => {
    const { get, latest: location, github } = mirror([...noAssets(40), release("v1", own)]);
    github.refuseFromPage = 2;
    expect((await get(index)).status).toBe(503);
    expect((await get(latest)).status).toBe(503);
    github.refuseFromPage = Infinity;
    expect(await location(latest)).toMatch(own);
  });
});
