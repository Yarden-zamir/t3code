/**
 * Fork: the kitshn attestation of each agent session, in a 0600 file (`KITSHN_ATTEST_FILE`). The
 * kitshn CLI reads the file again on each call, so T3 renews the token before it expires, and the
 * token never sits in the environment of the agent's processes (kitshn
 * packages/daemon/src/v3/machine-cli.ts).
 */
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../../config.ts";
import { threadClaim } from "./KitshnCli.ts";
import * as KitshnConnection from "./KitshnConnection.ts";

/** kitshn signs for 24 hours at most; a short token that T3 renews leaks less. */
const ATTEST_TTL = Duration.hours(1);
/** Half the lifetime, so one failed renewal still leaves a valid token. */
const RENEW_EVERY = Duration.minutes(30);
/** The daemon answers `attest` itself, so a slow answer means no attestation. */
const ATTEST_WAIT = Duration.seconds(2);

export interface AgentSession {
  readonly threadId: string;
  readonly providerSessionId: string;
}

export class KitshnAttestFiles extends Context.Service<
  KitshnAttestFiles,
  {
    /** Writes the file of a new agent session: its path, or undefined with no attestation. */
    readonly issue: (session: AgentSession) => Effect.Effect<string | undefined>;
    /** Removes the files of the sessions that `matches` names, and stops their renewal. */
    readonly forget: (matches: (session: AgentSession) => boolean) => Effect.Effect<void>;
  }
>()("t3/fork/kitshn/KitshnAttestFiles") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const kitshn = yield* KitshnConnection.KitshnConnection;
  const dir = path.join(config.stateDir, "kitshn-attest");
  // The files of an earlier run name sessions that no longer exist.
  // Without the folder, each `issue` answers undefined: agents get no kitshn identity.
  yield* fileSystem.remove(dir, { recursive: true, force: true }).pipe(
    Effect.andThen(fileSystem.makeDirectory(dir, { recursive: true, mode: 0o700 })),
    Effect.catch((error) =>
      Effect.logWarning("kitshn: no folder for agent attestations.", { cause: error.message }),
    ),
  );

  const sessions = new Map<string, { readonly session: AgentSession; readonly file: string }>();
  // A renewal never writes a file that `forget` removed meanwhile.
  const files = yield* Semaphore.make(1);

  /** A new token in the file; new files are owner-only (`writeFileStringAtomically`). */
  const write = (session: AgentSession, file: string) =>
    kitshn
      .request({
        type: "attest",
        ...threadClaim(session.threadId),
        ttlMs: Duration.toMillis(ATTEST_TTL),
      })
      .pipe(
        Effect.timeout(ATTEST_WAIT),
        Effect.flatMap(({ token }) =>
          writeFileStringAtomically({ filePath: file, contents: token }),
        ),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );

  // `suspend`: each round reads the sessions of that moment.
  const renewAll = files.withPermit(
    Effect.suspend(() =>
      Effect.forEach(
        [...sessions.values()],
        ({ session, file }) =>
          write(session, file).pipe(
            Effect.catch((error) =>
              Effect.logWarning("kitshn: could not renew the attestation of an agent.", {
                cause: error.message,
              }),
            ),
          ),
        { discard: true },
      ),
    ),
  );
  yield* renewAll.pipe(Effect.delay(RENEW_EVERY), Effect.forever, Effect.forkScoped);

  return KitshnAttestFiles.of({
    issue: Effect.fn("KitshnAttestFiles.issue")(function* (session) {
      const file = path.join(dir, session.providerSessionId);
      return yield* files.withPermit(
        write(session, file).pipe(
          Effect.tap(() =>
            Effect.sync(() => sessions.set(session.providerSessionId, { session, file })),
          ),
          Effect.as(file),
          // Without a daemon the agent has no kitshn identity; the kitshn CLI then refuses.
          Effect.orElseSucceed(() => undefined),
        ),
      );
    }),
    forget: Effect.fn("KitshnAttestFiles.forget")(function* (matches) {
      yield* files.withPermit(
        Effect.forEach(
          [...sessions].filter(([, entry]) => matches(entry.session)),
          ([key, entry]) =>
            Effect.sync(() => sessions.delete(key)).pipe(
              Effect.andThen(fileSystem.remove(entry.file, { force: true })),
              Effect.ignore,
            ),
          { discard: true },
        ),
      );
    }),
  });
});

export const layer = Layer.effect(KitshnAttestFiles, make);
