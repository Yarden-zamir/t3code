// oxlint-disable effecttsgo/node-builtin-import -- reads the workflow files that name the APKs.
// Fork: the old app and the Nitro app publish their APKs on the same releases. No update filter may
// offer the APK of one app to the other.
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
      github.releases.slice((page - 1) * size, page * size).map(({ tag, assets }, index) => ({
        tag_name: tag,
        published_at: publishedAt((page - 1) * size + index),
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
  return { get, github, latest: async (path: string) => (await get(path)).headers.get("location") };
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

describe("the APKs of the two fork apps", () => {
  it("are named by the workflows as the filters expect", () => {
    const version = "${{ needs.plan.outputs.version }}";
    expect(workflow("fork-android")).toContain(`file: t3code-${version}-android.apk\n`);
    expect(workflow("fork-android-nitro")).toContain(`file: t3nitro-${version}.apk\n`);
  });

  it.each([
    ["the plan of Fork Android", planPattern("fork-android"), MOBILE, NITRO],
    ["the plan of Fork Android Nitro", planPattern("fork-android-nitro"), NITRO, MOBILE],
    // The filters that docs/fork/features.md gives for Obtainium.
    ["the old app's Obtainium filter", /t3code-.*-android\.apk/, MOBILE, NITRO],
    ["the old app's GitHub filter", /android\.apk$/, MOBILE, NITRO],
    ["the Nitro app's Obtainium filter", /t3nitro-.*\.apk/, NITRO, MOBILE],
  ])("%s takes only its own APK", (_name, pattern, own, other) => {
    expect(pattern.test(own)).toBe(true);
    expect(pattern.test(other)).toBe(false);
  });

  it.each([
    ["index.html", MOBILE, NITRO],
    ["nitro/index.html", NITRO, MOBILE],
  ])("the mirror's %s lists only its own APK", async (path, own, other) => {
    const html = await (await mirror([release("v1", NITRO, MOBILE)]).get(path)).text();
    expect(html).toContain(`href="/${own}"`);
    expect(html).not.toContain(other);
  });

  it("the mirror's latest addresses never lead to the other app", async () => {
    const both = mirror([release("v1", NITRO, MOBILE)]);
    expect(await both.latest("latest/t3code-android.apk")).toMatch(MOBILE);
    expect(await both.latest("nitro/latest/t3nitro.apk")).toMatch(NITRO);
    expect((await mirror([release("v1", NITRO)]).get("latest")).status).toBe(404);
    expect((await mirror([release("v1", MOBILE)]).get("nitro/latest")).status).toBe(404);
  });
});

describe.each([
  ["old app", "index.html", "latest", "nitro/latest", MOBILE, NITRO],
  ["Nitro app", "nitro/index.html", "nitro/latest", "latest", NITRO, MOBILE],
])("the mirror's list of the %s", (_app, index, latest, otherLatest, own, other) => {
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

  it("answers 503 only for the app that a refused page may hold", async () => {
    onFakeTime();
    const {
      get,
      latest: location,
      github,
    } = mirror([release("v2", other), ...noAssets(40), release("v1", own)]);
    github.refuseFromPage = 2;
    expect((await get(index)).status).toBe(503);
    expect((await get(latest)).status).toBe(503);
    // The other app stays available when GitHub then refuses everything.
    github.refuseFromPage = 1;
    for (const wait of [() => {}, later]) {
      wait();
      expect(await location(otherLatest)).toMatch(other);
      expect((await get(latest)).status).toBe(503);
    }
    github.refuseFromPage = Infinity;
    expect(await location(latest)).toMatch(own);
  });
});
