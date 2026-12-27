import * as NodeModule from "node:module";

import type { AppUpdater } from "electron-updater";
import type { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js";
import { describe, expect, it } from "vite-plus/test";

import { ForkUpdateFeed } from "./forkUpdateFeed.ts";

const requireFromUpdater = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
);
const semver = requireFromUpdater("semver") as { parse: (version: string) => object };
const { HttpError } = requireFromUpdater("builder-util-runtime") as {
  HttpError: new (statusCode: number, message: string) => Error;
};

const REPO = "/Yarden-zamir/t3code";
const version = (build: number) => `0.1.19-nightly.20261227.${build}0000`;

/** GitHub with these nightlies, newest first. `withFile` lists the ones that have a Mac app. */
const makeFeed = (options: {
  readonly nightlies: ReadonlyArray<number>;
  readonly withFile: Set<number>;
  readonly allowPrerelease?: boolean;
  readonly manifestError?: Error;
}) => {
  const requests: string[] = [];
  const request = async ({ path = "" }: { readonly path?: string | null }) => {
    requests.push(path ?? "");
    if (path === `${REPO}/releases.atom`) {
      const entries = options.nightlies.map(
        (build) =>
          `<entry><link rel="alternate" href="https://github.com${REPO}/releases/tag/v${version(build)}"/><title>${build}</title><content type="html">notes ${build}</content></entry>`,
      );
      return `<feed xmlns="http://www.w3.org/2005/Atom">${entries.join("")}</feed>`;
    }
    if (path === `${REPO}/releases/latest`) {
      return JSON.stringify({ tag_name: `v${version(options.nightlies[0]!)}` });
    }
    if (path?.startsWith(`/repos${REPO}/releases?`)) {
      return JSON.stringify(
        options.nightlies.map((build) => ({ tag_name: `v${version(build)}`, body: "" })),
      );
    }
    const build = [...options.withFile].find((candidate) =>
      path?.endsWith(`/v${version(candidate)}/nightly-mac.yml`),
    );
    if (build === undefined) throw new HttpError(404, "Not Found");
    if (options.manifestError) throw options.manifestError;
    return `version: ${version(build)}\npath: T3-Code.zip\nsha512: abc\n`;
  };
  const provider = new ForkUpdateFeed(
    { provider: "github", owner: "Yarden-zamir", repo: "t3code" },
    // Only the fields that the provider reads; a real AppUpdater needs Electron.
    {
      allowPrerelease: options.allowPrerelease ?? true,
      channel: "nightly",
      currentVersion: semver.parse(version(900)),
      fullChangelog: true,
      logger: null,
    } as unknown as AppUpdater,
    {
      isUseMultipleRangeRequest: false,
      platform: "darwin",
      executor: { request },
    } as unknown as ConstructorParameters<typeof GitHubProvider>[2],
  );
  return { provider, requests };
};

describe("ForkUpdateFeed", () => {
  it("offers the newest nightly that has its Mac app, with notes up to that one", async () => {
    const withFile = new Set([902, 901, 900]);
    const { provider } = makeFeed({ nightlies: [904, 903, 902, 901, 900], withFile });
    const release = await provider.getLatestVersion();
    expect(release.tag).toBe(`v${version(902)}`);
    expect(release.releaseNotes).toEqual([
      { version: version(902), note: "notes 902" },
      { version: version(901), note: "notes 901" },
    ]);

    withFile.add(904);
    expect((await provider.getLatestVersion()).version).toBe(version(904));
  });

  it("names the running version when no newer release has a Mac app", async () => {
    const running = makeFeed({ nightlies: [901, 900], withFile: new Set([900]) });
    expect((await running.provider.getLatestVersion()).version).toBe(version(900));

    const none = makeFeed({ nightlies: [902, 901], withFile: new Set() });
    expect((await none.provider.getLatestVersion()).version).toBe(version(900));

    const older = makeFeed({ nightlies: [899, 898], withFile: new Set([898]) });
    expect((await older.provider.getLatestVersion()).version).toBe(version(900));
    expect(older.requests.some((path) => path.includes(version(898)))).toBe(false);
  });

  it("takes only the promoted release on the daily track and keeps an earlier offer", async () => {
    const nightlies = [902, 901];
    const withFile = new Set([901]);
    const { provider } = makeFeed({ nightlies, withFile, allowPrerelease: false });
    expect((await provider.getLatestVersion()).version).toBe(version(900));

    nightlies.shift();
    expect((await provider.getLatestVersion()).version).toBe(version(901));
    nightlies.unshift(902);
    expect((await provider.getLatestVersion()).version).toBe(version(901));
  });

  it.each([new Error("net::ERR_INTERNET_DISCONNECTED"), new HttpError(503, "unavailable")])(
    "keeps a real error: $message",
    async (manifestError) => {
      const { provider } = makeFeed({
        nightlies: [901, 900],
        withFile: new Set([900]),
        manifestError,
      });
      await expect(provider.getLatestVersion()).rejects.toBe(manifestError);
    },
  );

  it("keeps a broken feed file an error", async () => {
    const { provider } = makeFeed({ nightlies: [901], withFile: new Set([901]) });
    const broken = Object.assign(provider, {
      executor: {
        request: async ({ path }: { readonly path: string }) =>
          path.endsWith(".atom")
            ? `<feed><entry><link href="https://github.com${REPO}/releases/tag/v${version(901)}"/><title>x</title></entry></feed>`
            : path.endsWith("nightly-mac.yml")
              ? "version: [broken"
              : null,
      },
    });
    await expect(broken.getLatestVersion()).rejects.toThrow("Cannot parse update info");
  });
});
