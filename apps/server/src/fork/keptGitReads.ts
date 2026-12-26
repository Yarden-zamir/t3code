import * as Effect from "effect/Effect";

import * as ProcessRunner from "../processRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import type * as ServerSettings from "../serverSettings.ts";
import * as GitConfigReads from "./GitConfigReads.ts";

/** A settings read that fails keeps upstream's order. */
export const preferOriginRemote = (settings: ServerSettings.ServerSettingsService["Service"]) =>
  settings.getSettings.pipe(
    Effect.map((current) => current.preferOriginRemote),
    Effect.orElseSucceed(() => false),
  );

/**
 * Fork: the identity resolver with its Git reads kept while the config behind them is unchanged.
 * The SSH alias and the host's refinement depend on more, so they keep the resolver's expiry.
 */
export const makeRepositoryIdentity = Effect.fn("keptGitReads.makeRepositoryIdentity")(function* (
  options: RepositoryIdentityResolver.RepositoryIdentityResolverOptions = {},
) {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const reads = yield* GitConfigReads.make();
  const resolver = yield* RepositoryIdentityResolver.make(options).pipe(
    Effect.provideService(ProcessRunner.ProcessRunner, {
      run: reads.keep(processRunner.run, (output) => output.code),
    }),
  );
  const resolve: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"]["resolve"] =
    Effect.fnUntraced(function* (cwd, resolveOptions) {
      // A refresh asks Git itself.
      if (resolveOptions?.refresh) yield* reads.forget(cwd);
      return yield* resolver.resolve(cwd, resolveOptions);
    });
  return RepositoryIdentityResolver.RepositoryIdentityResolver.of({ resolve });
});
