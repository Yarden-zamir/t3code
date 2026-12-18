import { expect, it } from "@effect/vitest";
import * as GitHubRest from "@t3tools/source-control-github/server/GitHubRest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ForkChangelog from "./ForkChangelog.ts";

const commitsOfPage = (page: number, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    sha: `${page}-${index}`,
    html_url: `https://github.com/Yarden-zamir/t3code/commit/${page}-${index}`,
    parents: [{ sha: "parent" }],
    author: null,
    commit: { message: "subject", author: null },
  }));

const answer = (path: string): unknown => {
  if (path.includes("/releases?")) {
    return ["v0.0.3", "v0.0.2", "v0.0.1"].map((tag) => ({
      tag_name: tag,
      name: null,
      draft: false,
      published_at: "2026-12-01T00:00:00Z",
      html_url: `https://github.com/Yarden-zamir/t3code/releases/tag/${tag}`,
    }));
  }
  const page = Number(new URL(path, "https://api.github.com/").searchParams.get("page") ?? "1");
  return {
    html_url: "https://github.com/Yarden-zamir/t3code/compare/v0.0.2...v0.0.3",
    total_commits: 250,
    merge_base_commit: { sha: "upstream-base" },
    commits: commitsOfPage(page, page === 3 ? 50 : 100),
  };
};

it.effect("reads each compare page once, and a second read of a release asks GitHub nothing", () =>
  Effect.gen(function* () {
    const paths: string[] = [];
    const github = Layer.succeed(
      GitHubRest.GitHubRest,
      GitHubRest.GitHubRest.of({
        rest: (input) =>
          Effect.sync(() => {
            paths.push(input.path);
            return {
              status: 200,
              headers: {},
              body: JSON.stringify(answer(input.path)),
              truncated: false,
              invalidUtf8: false,
            };
          }),
        credential: () => Effect.die("unused"),
        appCredential: () => Effect.die("unused"),
        withRepositoryAccount: (_input, effect) => effect,
      }),
    );
    const changelog = yield* ForkChangelog.make.pipe(Effect.provide(github));

    const first = yield* changelog.releaseChanges({ tag: "v0.0.3" });
    const second = yield* changelog.releaseChanges({ tag: "v0.0.3" });

    expect(first.commits).toHaveLength(250);
    expect(first.truncated).toBe(false);
    expect(second).toBe(first);
    expect(paths.toSorted()).toEqual([
      "repos/Yarden-zamir/t3code/compare/v0.0.2...v0.0.3?per_page=100&page=1",
      "repos/Yarden-zamir/t3code/compare/v0.0.2...v0.0.3?per_page=100&page=2",
      "repos/Yarden-zamir/t3code/compare/v0.0.2...v0.0.3?per_page=100&page=3",
      "repos/Yarden-zamir/t3code/releases?per_page=50",
      "repos/pingdotgg/t3code/compare/main...Yarden-zamir:t3code:v0.0.3?per_page=1",
    ]);
  }),
);
