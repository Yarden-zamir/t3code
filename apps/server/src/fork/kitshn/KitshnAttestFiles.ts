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
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import { makeAttestThread } from "./attestThread.ts";
import * as KitshnConnection from "./KitshnConnection.ts";

/** kitshn signs for 24 hours at most; a short token that T3 renews leaks less. */
const ATTEST_TTL = Duration.hours(1);
/** Half the lifetime, so one failed renewal still leaves a valid token. */
const RENEW_EVERY = Duration.minutes(30);
/** The daemon answers `attest` itself, so a slow answer means no attestation. */
const ATTEST_WAIT = Duration.seconds(2);
/** After a failed write: a daemon that is still starting answers soon. The last one repeats. */
const RETRY_AFTER = [5, 15, 30, 60].map((seconds) => Duration.seconds(seconds));

export interface AgentSession {
  readonly threadId: string;
  readonly providerSessionId: string;
}

export class KitshnAttestFiles extends Context.Service<
  KitshnAttestFiles,
  {
    /**
     * The file of a new agent session, or undefined without the attestation folder. The file
     * appears once the daemon signs, and T3 keeps it current until `forget`.
     */
    readonly issue: (session: AgentSession) => Effect.Effect<string | undefined>;
    /** Removes the files of the sessions that `matches` names, and stops their renewal. */
    readonly forget: (matches: (session: AgentSession) => boolean) => Effect.Effect<void>;
  }
>()("t3/fork/kitshn/KitshnAttestFiles") {}

interface Entry {
  readonly session: AgentSession;
  readonly file: string;
  /** The last write failed while the daemon was connected; only the first failure warns. */
  failing: boolean;
}

type Outcome = "written" | "failed" | "offline";

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const kitshn = yield* KitshnConnection.KitshnConnection;
  const attestThread = yield* makeAttestThread;
  const dir = path.join(config.stateDir, "kitshn-attest");
  // Without the folder, `issue` answers undefined: agents get no kitshn identity.
  const prepare = (folder: Effect.Effect<void, PlatformError.PlatformError>) =>
    folder.pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("kitshn: no folder for agent attestations.", {
          cause: error.message,
        }).pipe(Effect.as(false)),
      ),
    );
  const makeFolder = fileSystem.makeDirectory(dir, { recursive: true, mode: 0o700 });
  // The files of an earlier run name sessions that no longer exist. A later `issue` only creates
  // the folder, so it never removes the files of live sessions.
  let ready = yield* prepare(
    fileSystem.remove(dir, { recursive: true, force: true }).pipe(Effect.andThen(makeFolder)),
  );

  const sessions = new Map<string, Entry>();
  const loops = yield* FiberMap.make<string>();
  // Only around file changes: a write never recreates a file that `forget` removed meanwhile.
  const files = yield* Semaphore.make(1);
  const isCurrent = (entry: Entry) => sessions.get(entry.session.providerSessionId) === entry;

  /** A new token in the file; new files are owner-only (`writeFileStringAtomically`). */
  const write = Effect.fn("KitshnAttestFiles.write")(
    function* (entry: Entry) {
      const { token } = yield* attestThread(
        entry.session.threadId,
        Duration.toMillis(ATTEST_TTL),
      ).pipe(Effect.timeout(ATTEST_WAIT));
      yield* files.withPermit(
        Effect.suspend(() =>
          isCurrent(entry)
            ? writeFileStringAtomically({ filePath: entry.file, contents: token })
            : Effect.void,
        ),
      );
    },
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
  );

  // Without a daemon connection there is nothing to ask, and nothing to warn about.
  const attempt = Effect.fn("KitshnAttestFiles.attempt")(function* (entry: Entry) {
    if ((yield* kitshn.current) === null) return "offline" as const;
    const outcome: Outcome = yield* write(entry).pipe(
      Effect.as("written" as const),
      Effect.catch((error) => {
        const log = entry.failing ? Effect.logDebug : Effect.logWarning;
        return log("kitshn: could not write the attestation of an agent; retrying.", {
          cause: error.message,
        }).pipe(Effect.as("failed" as const));
      }),
    );
    if (outcome === "written" && entry.failing)
      yield* Effect.logInfo("kitshn: wrote the attestation of an agent after a failure.");
    entry.failing = outcome === "failed";
    return outcome;
  });

  const connected = kitshn.live.pipe(
    Stream.filter((live) => live !== null),
    Stream.runHead,
  );

  /** Writes when the daemon connects, retries soon after a failure, and renews a written token. */
  // Untraced: it lives as long as the session; each attempt has its own span.
  const maintain = Effect.fnUntraced(function* (entry: Entry, first: Outcome) {
    let outcome = first;
    let failures = 0;
    while (true) {
      if (outcome === "offline") yield* connected;
      else if (outcome === "written") yield* Effect.sleep(RENEW_EVERY);
      else yield* Effect.sleep(RETRY_AFTER[Math.min(failures, RETRY_AFTER.length - 1)]!);
      if (!isCurrent(entry)) return;
      failures = outcome === "failed" ? failures + 1 : 0;
      outcome = yield* attempt(entry);
    }
  });

  /** Removes the sessions that `matches` names, with their files and loops. */
  const drop = Effect.fn("KitshnAttestFiles.drop")(function* (matches: (entry: Entry) => boolean) {
    const dropped: Array<Entry> = [];
    yield* files
      .withPermit(
        // Uninterruptible once it starts: a dropped session never keeps its file.
        Effect.uninterruptible(
          Effect.suspend(() => {
            dropped.push(...[...sessions.values()].filter(matches));
            for (const entry of dropped) sessions.delete(entry.session.providerSessionId);
            return Effect.forEach(
              dropped,
              (entry) => fileSystem.remove(entry.file, { force: true }).pipe(Effect.ignore),
              { discard: true },
            );
          }),
        ),
      )
      .pipe(
        // Outside the lock, so a loop that waits for it ends without a deadlock; also after an
        // interruption, since a later `forget` no longer finds these sessions.
        Effect.ensuring(
          Effect.suspend(() =>
            Effect.forEach(
              dropped,
              (entry) => FiberMap.remove(loops, entry.session.providerSessionId),
              { discard: true },
            ),
          ),
        ),
      );
  });

  return KitshnAttestFiles.of({
    issue: Effect.fn("KitshnAttestFiles.issue")(function* (session) {
      const key = session.providerSessionId;
      const entry: Entry = { session, file: path.join(dir, key), failing: false };
      // Only the folder creation and the first token can be interrupted: the registration, its
      // cleanup and the handoff of a started loop to the caller cannot.
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          // First, so a `forget` during the folder creation finds it. The agent gets the path
          // before the first token: the kitshn CLI then refuses instead of acting as the machine.
          sessions.set(key, entry);
          const outcome = yield* restore(
            Effect.gen(function* () {
              // Only ever set, so a concurrent failure never undoes a success.
              if (!ready && (yield* prepare(makeFolder))) ready = true;
              return ready && isCurrent(entry) ? yield* attempt(entry) : undefined;
            }),
          ).pipe(Effect.onInterrupt(() => drop((current) => current === entry)));
          if (outcome === undefined) {
            if (isCurrent(entry)) sessions.delete(key);
            return undefined;
          }
          // Under the lock, so `forget` either sees no loop yet or stops this one.
          yield* files.withPermit(
            Effect.suspend(() =>
              isCurrent(entry) ? FiberMap.run(loops, key, maintain(entry, outcome)) : Effect.void,
            ),
          );
          return entry.file;
        }),
      );
    }),
    forget: Effect.fn("KitshnAttestFiles.forget")(function* (matches) {
      yield* drop((entry) => matches(entry.session));
    }),
  });
});

export const layer = Layer.effect(KitshnAttestFiles, make);
