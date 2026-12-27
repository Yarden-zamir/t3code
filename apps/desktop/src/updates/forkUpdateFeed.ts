import { compareSemverVersions } from "@t3tools/shared/semver";
import type { AppUpdater } from "electron-updater";
import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as ElectronUpdater from "../electron/ElectronUpdater.ts";

type ProviderArgs = ConstructorParameters<typeof GitHubProvider>;
type Release = Awaited<ReturnType<GitHubProvider["getLatestVersion"]>>;

/** The tag of the release that has no feed file for this platform, or null for any other error. */
function tagWithoutFeedFile(error: unknown): string | null {
  if (!(error instanceof Error) || !("code" in error)) return null;
  if (error.code !== "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND") return null;
  return /\/releases\/download\/([^/]+)\//.exec(error.message)?.[1] ?? null;
}

/**
 * Fork: a release is public before each platform added its app, and some never get one. Such a
 * release is no update for this platform yet, so the feed gives the newest nightly that has the
 * file. Without one, it repeats its last answer or names the running version, which the updater
 * reads as "no update". Every other error stays an error.
 */
export class ForkUpdateFeed extends GitHubProvider {
  private readonly appUpdater: AppUpdater;
  private readonly skippedTags = new Set<string>();
  private lastFound: { readonly allowPrerelease: boolean; readonly release: Release } | undefined;

  constructor(options: ProviderArgs[0], updater: AppUpdater, runtimeOptions: ProviderArgs[2]) {
    super(options, updater, runtimeOptions);
    this.appUpdater = updater;
  }

  // A tag that is no version is skipped by the release search and by the release notes.
  protected override async httpRequest(
    ...args: Parameters<GitHubProvider["httpRequest"]>
  ): Promise<string | null> {
    let body = await super.httpRequest(...args);
    if (body === null || !args[0].pathname.endsWith("/releases.atom")) return body;
    for (const tag of this.skippedTags) {
      body = body.replaceAll(`/releases/tag/${tag}"`, '/releases/tag/skipped"');
    }
    return body;
  }

  override async getLatestVersion(): Promise<Release> {
    const { allowPrerelease, currentVersion, logger } = this.appUpdater;
    this.skippedTags.clear();
    for (;;) {
      try {
        const release = await super.getLatestVersion();
        this.lastFound = { allowPrerelease, release };
        return release;
      } catch (error) {
        const tag = tagWithoutFeedFile(error);
        if (tag === null) throw error;
        logger?.info(`Release ${tag} has no app for this platform yet.`);
        // Without prereleases, GitHub names one release, so there is no older one to try.
        if (
          allowPrerelease &&
          !this.skippedTags.has(tag) &&
          compareSemverVersions(tag.replace(/^v/, ""), currentVersion.version) > 0
        ) {
          this.skippedTags.add(tag);
          continue;
        }
        return this.lastFound?.allowPrerelease === allowPrerelease
          ? this.lastFound.release
          : {
              tag,
              version: currentVersion.version,
              files: [],
              path: "",
              sha512: "",
              releaseDate: "",
            };
      }
    }
  }
}

/** Puts the feed in place of electron-updater's own GitHub provider. */
export const configure = (
  updater: ElectronUpdater.ElectronUpdater["Service"],
  feed: Option.Option<Readonly<Record<string, string>>>,
): Effect.Effect<void> =>
  Option.isSome(feed) && feed.value.provider === "github"
    ? updater.setFeedURL({
        ...feed.value,
        provider: "custom",
        updateProvider: ForkUpdateFeed,
      } as unknown as ElectronUpdater.ElectronUpdaterFeedUrl)
    : Effect.void;
