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

function get(path: string, assets: ReadonlyArray<string>): Promise<Response> {
  vi.stubGlobal("caches", { default: { match: async () => undefined, put: async () => {} } });
  vi.stubGlobal("fetch", async () =>
    Response.json([
      {
        published_at: "2026-12-30T16:07:54Z",
        assets: assets.map((name) => ({
          name,
          size: 1,
          browser_download_url: `https://x.test/${name}`,
        })),
      },
    ]),
  );
  return worker.fetch(
    new Request(`https://apk.test/${path}`),
    { REPO: "owner/repo" },
    { waitUntil: () => {} },
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("the APKs of the two fork apps", () => {
  it("are named by the workflows as the filters expect", () => {
    expect(workflow("fork-android")).toContain('"release-android/t3code-${VERSION}-android.apk"');
    expect(workflow("fork-android-nitro")).toContain('"release-android/t3nitro-${VERSION}.apk"');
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
    const html = await (await get(path, [NITRO, MOBILE])).text();
    expect(html).toContain(`href="/${own}"`);
    expect(html).not.toContain(other);
  });

  it("the mirror's latest addresses never lead to the other app", async () => {
    const location = async (path: string, assets: ReadonlyArray<string>) =>
      (await get(path, assets)).headers.get("location");
    expect(await location("latest/t3code-android.apk", [NITRO, MOBILE])).toMatch(MOBILE);
    expect(await location("nitro/latest/t3nitro.apk", [MOBILE, NITRO])).toMatch(NITRO);
    expect((await get("latest", [NITRO])).status).toBe(404);
    expect((await get("nitro/latest", [MOBILE])).status).toBe(404);
  });
});
