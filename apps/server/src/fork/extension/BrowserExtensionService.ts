import {
  applyBrowserExtensionSettingsPatch,
  type BrowserExtensionAppearance,
  type BrowserExtensionBootstrapResponse,
  type BrowserExtensionClientRecord,
  BrowserExtensionError,
  type BrowserExtensionMatchBatchRequest,
  type BrowserExtensionMatchRequest,
  type BrowserExtensionProviderVisual,
  BrowserExtensionSettings,
  type BrowserExtensionSettingsPatch,
  type BrowserExtensionStreamEvent,
  type BrowserExtensionThreadCard,
  type BrowserExtensionWatchRequest,
  DEFAULT_BROWSER_EXTENSION_SETTINGS,
} from "@t3tools/contracts/forkExtension";
import { AuthSessionId, IsoDateTime, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderSnapshotIcon } from "@t3tools/contracts/forkSettings";
import { threadIssueKeysEqual } from "@t3tools/contracts/issue";
import {
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../../sourceControl/threadPullRequests.ts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../../environmentTheme.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../../orchestration-v2/ThreadIssueService.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectEnrichmentService from "../../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../project/ProjectFaviconResolver.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as PullRequestWatchService from "../../pullRequest/PullRequestWatchService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  listRecentThreadCards,
  type MatchProjectContext,
  matchThreadsForQuery,
} from "./matchThreads.ts";

const STATE_FILE_NAME = "browser-extensions.json";
const MAX_FAVICON_BYTES = 32 * 1024;
const LAST_SEEN_PERSIST_INTERVAL_MS = 5 * 60 * 1000;
// Rebuilding the shell snapshot takes seconds on large histories, so lookups serve the last
// snapshot and refresh it in the background after a thread change or once it is this old.
const SNAPSHOT_MAX_AGE_MS = 60_000;

const SHELL_IGNORED_DOMAIN_EVENT_TYPES = new Set([
  "message.updated",
  "turn-item.updated",
  "checkpoint-scope.created",
  "checkpoint.captured",
  "context-transfer.created",
  "context-transfer.updated",
]);

function isExtensionRelevantDomainEvent(type: string): boolean {
  return !SHELL_IGNORED_DOMAIN_EVENT_TYPES.has(type);
}

const SavedExtensionClient = Schema.Struct({
  sessionId: AuthSessionId,
  label: Schema.String,
  browser: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  lastSeenAt: IsoDateTime,
  settings: BrowserExtensionSettings,
});
type SavedExtensionClient = typeof SavedExtensionClient.Type;

const SavedState = Schema.Struct({
  clients: Schema.Array(SavedExtensionClient),
});
type SavedState = typeof SavedState.Type;

const decodeSavedState = Schema.decodeUnknownEffect(fromLenientJson(SavedState));
const encodeSavedState = Schema.encodeEffect(fromJsonStringPretty(SavedState));
const isValidCustomIcon = Schema.is(ProviderSnapshotIcon);

function mimeTypeForImagePath(filePath: string): string | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".ico")) return "image/x-icon";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return null;
}

function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  return `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`;
}

export interface BrowserExtensionClientInfo {
  readonly label?: string | undefined;
  readonly browser?: string | undefined;
  readonly version?: string | undefined;
}

export class BrowserExtensionService extends Context.Service<
  BrowserExtensionService,
  {
    readonly bootstrap: (
      session: EnvironmentAuth.AuthenticatedSession,
      clientInfo?: BrowserExtensionClientInfo,
    ) => Effect.Effect<BrowserExtensionBootstrapResponse, BrowserExtensionError>;
    readonly getAppearance: Effect.Effect<BrowserExtensionAppearance, BrowserExtensionError>;
    readonly matchThreads: (
      input: BrowserExtensionMatchRequest,
    ) => Effect.Effect<ReadonlyArray<BrowserExtensionThreadCard>, BrowserExtensionError>;
    readonly matchBatch: (
      input: BrowserExtensionMatchBatchRequest,
    ) => Effect.Effect<
      Readonly<Record<string, ReadonlyArray<BrowserExtensionThreadCard>>>,
      BrowserExtensionError
    >;
    readonly recentThreads: (input: {
      readonly search?: string;
      readonly includeArchived?: boolean;
      readonly includeSubagents?: boolean;
      readonly limit?: number;
    }) => Effect.Effect<ReadonlyArray<BrowserExtensionThreadCard>, BrowserExtensionError>;
    readonly setWatching: (
      input: BrowserExtensionWatchRequest,
    ) => Effect.Effect<{ readonly watching: boolean }, BrowserExtensionError>;
    readonly listAttached: (
      currentSessionId: AuthSessionId,
    ) => Effect.Effect<ReadonlyArray<BrowserExtensionClientRecord>, BrowserExtensionError>;
    readonly updateSettings: (
      sessionId: AuthSessionId,
      patch: BrowserExtensionSettingsPatch,
      currentSessionId?: AuthSessionId,
      options?: { readonly allowCreate?: boolean },
    ) => Effect.Effect<BrowserExtensionClientRecord, BrowserExtensionError>;
    readonly subscribeAttached: (
      currentSessionId: AuthSessionId,
    ) => Stream.Stream<ReadonlyArray<BrowserExtensionClientRecord>, BrowserExtensionError>;
    readonly streamEvents: (
      sessionId: AuthSessionId,
    ) => Stream.Stream<BrowserExtensionStreamEvent, BrowserExtensionError>;
  }
>()("t3/fork/extension/BrowserExtensionService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const themeService = yield* EnvironmentTheme.EnvironmentThemeService;
  const providerRegistry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projectEnrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;
  const faviconResolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
  const prWatch = yield* PullRequestWatchService.PullRequestWatchService;
  const issueService = yield* ThreadIssueService.ThreadIssueService;

  const statePath = path.join(config.stateDir, STATE_FILE_NAME);
  const stateLock = Semaphore.makeUnsafe(1);
  const clientsRef = yield* Ref.make<ReadonlyMap<AuthSessionId, SavedExtensionClient>>(new Map());
  const faviconDataCache = yield* Ref.make<ReadonlyMap<string, string | null>>(new Map());
  const settingsPubSub = yield* PubSub.sliding<{
    readonly sessionId: AuthSessionId;
    readonly settings: BrowserExtensionSettings;
  }>(64);
  const attachedChangedPubSub = yield* PubSub.sliding<void>(32);

  const loadStateFromDisk = Effect.fn("BrowserExtensionService.loadState")(function* () {
    const raw = yield* fs.readFileString(statePath).pipe(
      Effect.catchTags({
        PlatformError: () => Effect.succeed(null),
      }),
    );
    if (raw === null) return;
    const decoded = yield* decodeSavedState(raw).pipe(Effect.orElseSucceed(() => null));
    if (decoded === null) return;
    yield* Ref.set(
      clientsRef,
      new Map(decoded.clients.map((client) => [client.sessionId, client])),
    );
  });

  const persistState = Effect.fn("BrowserExtensionService.persistState")(function* (
    clients: ReadonlyMap<AuthSessionId, SavedExtensionClient>,
  ) {
    const encoded = yield* encodeSavedState({ clients: [...clients.values()] }).pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the extension shows only this message
          new BrowserExtensionError({
            code: "unavailable",
            message: "Failed to encode browser extension state.",
          }),
      ),
    );
    yield* writeFileStringAtomically({ filePath: statePath, contents: `${encoded}\n` }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the extension shows only this message
          new BrowserExtensionError({
            code: "unavailable",
            message: "Failed to persist browser extension state.",
          }),
      ),
    );
  });

  yield* loadStateFromDisk();

  const readImageDataUrl = Effect.fnUntraced(function* (filePath: string, maxBytes: number) {
    const mime = mimeTypeForImagePath(filePath);
    if (!mime) return null;
    const info = yield* fs.stat(filePath).pipe(Effect.orElseSucceed(() => null));
    if (!info || info.type !== "File" || Number(info.size) > maxBytes) return null;
    const bytes = yield* fs.readFile(filePath).pipe(Effect.orElseSucceed(() => null));
    if (!bytes || bytes.byteLength > maxBytes) return null;
    return bytesToDataUrl(bytes, mime);
  });

  const resolveProjectFaviconDataUrl = Effect.fnUntraced(function* (
    workspaceRoot: string,
    faviconPath: string | null | undefined,
  ) {
    const resolved = yield* faviconResolver
      .resolvePath(workspaceRoot, faviconPath ?? undefined)
      .pipe(Effect.orElseSucceed(() => null));
    if (!resolved) return null;
    const cache = yield* Ref.get(faviconDataCache);
    if (cache.has(resolved)) return cache.get(resolved) ?? null;
    const dataUrl = yield* readImageDataUrl(resolved, MAX_FAVICON_BYTES);
    yield* Ref.update(faviconDataCache, (current) => {
      const next = new Map(current);
      if (next.size > 128) {
        const firstKey = next.keys().next().value;
        if (firstKey !== undefined) next.delete(firstKey);
      }
      next.set(resolved, dataUrl);
      return next;
    });
    return dataUrl;
  });

  const getAppearanceImpl = Effect.fn("BrowserExtensionService.getAppearance")(function* () {
    const [descriptor, settings, themes, instances, unavailable] = yield* Effect.all([
      environment.getDescriptor,
      settingsService.getSettings.pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the extension shows only this message
            new BrowserExtensionError({
              code: "unavailable",
              message: "Failed to read server settings.",
            }),
        ),
      ),
      themeService.current,
      providerRegistry.listInstances,
      providerRegistry.listUnavailable,
    ]);

    const rawDefaultTheme = settings.defaultTheme?.trim() || null;
    const rawDefaultAppearance =
      settings.defaultAppearance === "light" ||
      settings.defaultAppearance === "dark" ||
      settings.defaultAppearance === "system"
        ? settings.defaultAppearance
        : null;
    const matchedTheme = rawDefaultTheme
      ? (themes.find((theme) => theme.id === rawDefaultTheme) ?? null)
      : null;

    const liveSnapshots = yield* Effect.forEach(
      instances,
      (instance) =>
        instance.snapshot.getSnapshot.pipe(
          Effect.map((snapshot) => ({
            id: instance.instanceId,
            driverKind: instance.driverKind,
            displayName: instance.displayName ?? instance.instanceId,
            accentColor: instance.accentColor ?? null,
            customIcon:
              snapshot.customIcon && isValidCustomIcon(snapshot.customIcon)
                ? snapshot.customIcon
                : null,
            acpIconUrl: snapshot.iconUrl ?? null,
          })),
          Effect.orElseSucceed(() => ({
            id: instance.instanceId,
            driverKind: instance.driverKind,
            displayName: instance.displayName ?? instance.instanceId,
            accentColor: instance.accentColor ?? null,
            customIcon: null,
            acpIconUrl: null as string | null,
          })),
        ),
      { concurrency: 8 },
    );

    const seenIds = new Set(liveSnapshots.map((entry) => entry.id));
    const allProviderRows = [
      ...liveSnapshots,
      ...unavailable
        .filter((entry) => !seenIds.has(entry.instanceId))
        .map((entry) => ({
          id: entry.instanceId,
          driverKind: entry.driver,
          displayName: entry.displayName ?? entry.instanceId,
          accentColor: entry.accentColor ?? null,
          customIcon:
            entry.customIcon && isValidCustomIcon(entry.customIcon) ? entry.customIcon : null,
          acpIconUrl: entry.iconUrl ?? null,
        })),
    ];

    const driverCounts = new Map<string, number>();
    for (const row of allProviderRows) {
      driverCounts.set(row.driverKind, (driverCounts.get(row.driverKind) ?? 0) + 1);
    }

    const providers: ReadonlyArray<BrowserExtensionProviderVisual> = allProviderRows.map((row) => ({
      ...row,
      showBadge: (driverCounts.get(row.driverKind) ?? 0) > 1,
    }));

    return {
      defaultTheme: rawDefaultTheme,
      defaultAppearance: rawDefaultAppearance,
      theme: matchedTheme,
      threadCardLayout: settings.threadCardLayouts.extension ?? settings.threadCardLayouts.desktop,
      providers,
      environment: {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        machine: descriptor.platform?.machine ?? null,
      },
    };
  });
  const getAppearance: BrowserExtensionService["Service"]["getAppearance"] = getAppearanceImpl();

  interface CachedSnapshotContext {
    readonly includeArchived: boolean;
    readonly loadedAtMs: number;
    readonly stale: boolean;
    readonly value: {
      readonly environment: BrowserExtensionAppearance["environment"];
      readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
      readonly projects: ReadonlyMap<ProjectId, MatchProjectContext>;
    };
  }

  const snapshotCacheRef = yield* Ref.make<CachedSnapshotContext | null>(null);
  const snapshotRebuildLock = yield* Semaphore.make(1);
  // Counts thread changes, so a rebuild that read its data before a change stays marked stale.
  const threadChangeCountRef = yield* Ref.make(0);

  const usableSnapshot = (cached: CachedSnapshotContext | null, includeArchived: boolean) =>
    cached && (cached.includeArchived || !includeArchived) ? cached : null;

  const buildSnapshotContext = Effect.fn("BrowserExtensionService.buildSnapshotContext")(function* (
    includeArchived: boolean,
  ) {
    const changeCountAtStart = yield* Ref.get(threadChangeCountRef);
    const nowMs = yield* Clock.currentTimeMillis;
    const [descriptor, activeSnapshot, archivedSnapshot, projects] = yield* Effect.all([
      environment.getDescriptor,
      orchestrator.getShellSnapshot({ location: "active" }).pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the extension shows only this message
            new BrowserExtensionError({
              code: "unavailable",
              message: "Failed to read active thread metadata.",
            }),
        ),
      ),
      includeArchived
        ? orchestrator.getShellSnapshot({ location: "archive" }).pipe(
            Effect.mapError(
              () =>
                // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the extension shows only this message
                new BrowserExtensionError({
                  code: "unavailable",
                  message: "Failed to read archived thread metadata.",
                }),
            ),
          )
        : Effect.succeed(null),
      projectStore.listShells().pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the extension shows only this message
            new BrowserExtensionError({
              code: "unavailable",
              message: "Failed to read projects.",
            }),
        ),
      ),
    ]);

    const projectEntries = yield* Effect.forEach(
      projects,
      (project) =>
        Effect.gen(function* () {
          const enrichment = yield* projectEnrichment
            .getAvailable(project.workspaceRoot)
            .pipe(Effect.orElseSucceed(() => null));
          const faviconDataUrl = project.projectIcon
            ? null
            : yield* resolveProjectFaviconDataUrl(project.workspaceRoot, project.faviconPath);
          const ctx: MatchProjectContext = {
            project,
            repositoryIdentity:
              enrichment?.repositoryIdentity ?? project.repositoryIdentity ?? null,
            faviconDataUrl,
          };
          return [project.id, ctx] as const;
        }),
      { concurrency: 12 },
    );

    const threadMap = new Map(activeSnapshot.threads.map((thread) => [thread.id, thread]));
    if (archivedSnapshot) {
      for (const thread of archivedSnapshot.threads) {
        if (!threadMap.has(thread.id)) threadMap.set(thread.id, thread);
      }
    }

    const value = {
      environment: {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        machine: descriptor.platform?.machine ?? null,
      },
      threads: [...threadMap.values()],
      projects: new Map<ProjectId, MatchProjectContext>(projectEntries),
    };
    const stale = (yield* Ref.get(threadChangeCountRef)) !== changeCountAtStart;
    yield* Ref.set(snapshotCacheRef, { includeArchived, loadedAtMs: nowMs, stale, value });
    return value;
  });

  const loadSnapshotContext = Effect.fn("BrowserExtensionService.loadSnapshotContext")(function* (
    includeArchived: boolean,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const cached = usableSnapshot(yield* Ref.get(snapshotCacheRef), includeArchived);
    if (cached) {
      if (cached.stale || nowMs - cached.loadedAtMs >= SNAPSHOT_MAX_AGE_MS) {
        yield* buildSnapshotContext(cached.includeArchived).pipe(
          snapshotRebuildLock.withPermitsIfAvailable(1),
          Effect.ignoreCause({ log: true }),
          Effect.forkDetach,
        );
      }
      return cached.value;
    }
    // Cold start: one rebuild; concurrent lookups wait for it instead of starting their own.
    return yield* snapshotRebuildLock.withPermits(1)(
      Effect.gen(function* () {
        const ready = usableSnapshot(yield* Ref.get(snapshotCacheRef), includeArchived);
        return ready ? ready.value : yield* buildSnapshotContext(includeArchived);
      }),
    );
  });

  const upsertAttachedClient = Effect.fn("BrowserExtensionService.upsertAttachedClient")(function* (
    session: EnvironmentAuth.AuthenticatedSession,
    clientInfo?: BrowserExtensionClientInfo,
  ) {
    const sessions = yield* auth
      .listClientSessions(session.sessionId)
      .pipe(Effect.orElseSucceed(() => []));
    const authSession = sessions.find((entry) => entry.sessionId === session.sessionId);
    const nowMs = yield* Clock.currentTimeMillis;
    const now = DateTime.formatIso(yield* DateTime.now);
    const label =
      clientInfo?.label?.trim() || authSession?.client.label?.trim() || "Browser Extension";
    const browser = clientInfo?.browser?.trim() || authSession?.client.browser?.trim() || null;
    const version = clientInfo?.version?.trim() || null;

    return yield* stateLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(clientsRef);
        const existing = current.get(session.sessionId);
        const nextBrowser = browser ?? existing?.browser ?? null;
        const nextVersion = version ?? existing?.version ?? null;
        const previousSeenMs = existing ? Date.parse(existing.lastSeenAt) : Number.NaN;
        const seenStale =
          !Number.isFinite(previousSeenMs) ||
          nowMs - previousSeenMs >= LAST_SEEN_PERSIST_INTERVAL_MS;
        const metadataChanged =
          !existing ||
          existing.label !== label ||
          existing.browser !== nextBrowser ||
          existing.version !== nextVersion;

        if (existing && !metadataChanged && !seenStale) {
          return existing;
        }

        const record: SavedExtensionClient = {
          sessionId: session.sessionId,
          label,
          browser: nextBrowser,
          version: nextVersion,
          lastSeenAt: now,
          settings: existing?.settings ?? DEFAULT_BROWSER_EXTENSION_SETTINGS,
        };
        const next = new Map(current);
        next.set(session.sessionId, record);
        yield* persistState(next);
        yield* Ref.set(clientsRef, next);
        if (metadataChanged) {
          yield* PubSub.publish(attachedChangedPubSub, undefined);
        }
        return record;
      }),
    );
  });

  const bootstrap: BrowserExtensionService["Service"]["bootstrap"] = Effect.fn(
    "BrowserExtensionService.bootstrap",
  )(function* (session, clientInfo) {
    const [record, appearance] = yield* Effect.all([
      upsertAttachedClient(session, clientInfo),
      getAppearance,
    ]);
    return {
      sessionId: session.sessionId,
      scopes: [...session.scopes],
      appearance,
      settings: record.settings,
    };
  });

  const matchThreads: BrowserExtensionService["Service"]["matchThreads"] = Effect.fn(
    "BrowserExtensionService.matchThreads",
  )(function* (input) {
    const includeArchived = input.includeArchived ?? false;
    const includeSubagents = input.includeSubagents ?? false;
    const limit = input.limit ?? 50;
    const [ctx, nowMs] = yield* Effect.all([
      loadSnapshotContext(includeArchived),
      Clock.currentTimeMillis,
    ]);
    return matchThreadsForQuery({
      query: input.query,
      threads: ctx.threads,
      projects: ctx.projects,
      environment: ctx.environment,
      includeArchived,
      includeSubagents,
      limit,
      nowMs,
    });
  });

  const matchBatch: BrowserExtensionService["Service"]["matchBatch"] = Effect.fn(
    "BrowserExtensionService.matchBatch",
  )(function* (input) {
    const includeArchived = input.includeArchived ?? false;
    const includeSubagents = input.includeSubagents ?? false;
    const limitPerItem = input.limitPerItem ?? 6;
    const [ctx, nowMs] = yield* Effect.all([
      loadSnapshotContext(includeArchived),
      Clock.currentTimeMillis,
    ]);
    const matches: Record<string, ReadonlyArray<BrowserExtensionThreadCard>> = {};
    for (const item of input.items) {
      const cards = matchThreadsForQuery({
        query: item.query,
        threads: ctx.threads,
        projects: ctx.projects,
        environment: ctx.environment,
        includeArchived,
        includeSubagents,
        limit: limitPerItem,
        nowMs,
      });
      if (cards.length > 0) {
        matches[item.itemKey] = cards;
      }
    }
    return matches;
  });

  const recentThreads: BrowserExtensionService["Service"]["recentThreads"] = Effect.fn(
    "BrowserExtensionService.recentThreads",
  )(function* (input) {
    const includeArchived = input.includeArchived ?? false;
    const includeSubagents = input.includeSubagents ?? false;
    const limit = Math.max(1, Math.min(100, input.limit ?? 30));
    const [ctx, nowMs] = yield* Effect.all([
      loadSnapshotContext(includeArchived),
      Clock.currentTimeMillis,
    ]);
    return listRecentThreadCards({
      search: input.search ?? "",
      threads: ctx.threads,
      projects: ctx.projects,
      environment: ctx.environment,
      includeArchived,
      includeSubagents,
      limit,
      nowMs,
    });
  });

  const setWatching: BrowserExtensionService["Service"]["setWatching"] = Effect.fn(
    "BrowserExtensionService.setWatching",
  )(function* (input) {
    const thread = yield* orchestrator.getThreadShell(input.threadId).pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the extension shows only this message
          new BrowserExtensionError({
            code: "unavailable",
            message: "Failed to read thread.",
          }),
      ),
    );
    if (!thread || thread.deletedAt !== null) {
      return yield* new BrowserExtensionError({
        code: "not_found",
        message: "Thread was not found.",
      });
    }

    if (input.kind === "pull-request") {
      const linked = threadPullRequestsOf(thread).find(
        (link) =>
          link.source !== "stack-dismissed" &&
          threadPullRequestKeysEqual(link, {
            host: input.host,
            repository: input.repository,
            number: input.number,
          }),
      );
      if (!linked) {
        return yield* new BrowserExtensionError({
          code: "not_linked",
          message: "Pull request is not linked to this thread.",
        });
      }
      const result = yield* prWatch
        .setWatching({
          threadId: input.threadId,
          target: {
            host: linked.host,
            repository: linked.repository,
            number: linked.number,
          },
          watching: input.watching,
          source: "manual",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new BrowserExtensionError({
                code: "unavailable",
                message: cause.message,
              }),
          ),
        );
      return { watching: result.watching };
    }

    const issueKey = {
      tracker: input.tracker,
      host: input.host,
      scope: input.scope,
      key: input.key,
    };
    const linkedIssue = (thread.issues ?? []).find((issue) =>
      threadIssueKeysEqual(issue, issueKey),
    );
    if (!linkedIssue) {
      return yield* new BrowserExtensionError({
        code: "not_linked",
        message: "Issue is not linked to this thread.",
      });
    }
    const result = yield* issueService
      .setWatching({
        threadId: input.threadId,
        key: issueKey,
        watching: input.watching,
      })
      .pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the extension shows only this message
            new BrowserExtensionError({
              code: "unavailable",
              message: "Failed to update issue watch state.",
            }),
        ),
      );
    if (result === null) {
      return yield* new BrowserExtensionError({
        code: "not_linked",
        message: "Issue is not linked to this thread.",
      });
    }
    return { watching: input.watching };
  });

  const listAttached: BrowserExtensionService["Service"]["listAttached"] = Effect.fn(
    "BrowserExtensionService.listAttached",
  )(function* (currentSessionId) {
    const activeSessions = yield* auth.listClientSessions(currentSessionId).pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the extension shows only this message
          new BrowserExtensionError({
            code: "unavailable",
            message: "Failed to list authorized client sessions.",
          }),
      ),
    );
    const activeById = new Map(activeSessions.map((session) => [session.sessionId, session]));
    const saved = yield* Ref.get(clientsRef);

    // Prune saved records whose sessions were revoked or expired.
    const staleIds: AuthSessionId[] = [];
    for (const id of saved.keys()) {
      if (!activeById.has(id)) staleIds.push(id);
    }
    if (staleIds.length > 0) {
      yield* stateLock.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(clientsRef);
          const next = new Map(current);
          let changed = false;
          for (const id of staleIds) {
            if (next.delete(id)) changed = true;
          }
          if (changed) {
            yield* persistState(next).pipe(Effect.ignore);
            yield* Ref.set(clientsRef, next);
          }
        }),
      );
    }

    const latest = yield* Ref.get(clientsRef);
    const records: BrowserExtensionClientRecord[] = [];
    for (const entry of latest.values()) {
      const liveSession = activeById.get(entry.sessionId);
      if (!liveSession) continue;
      records.push({
        sessionId: entry.sessionId,
        label: liveSession.client.label?.trim() || entry.label,
        browser: liveSession.client.browser?.trim() || entry.browser,
        version: entry.version,
        connected: liveSession.connected,
        lastSeenAt: entry.lastSeenAt,
        settings: entry.settings,
      });
    }
    records.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
    return records;
  });

  const updateSettings: BrowserExtensionService["Service"]["updateSettings"] = Effect.fn(
    "BrowserExtensionService.updateSettings",
  )(function* (sessionId, patch, currentSessionId, options) {
    const activeSessions = yield* auth
      .listClientSessions(currentSessionId ?? sessionId)
      .pipe(Effect.orElseSucceed(() => []));
    const liveSession = activeSessions.find((session) => session.sessionId === sessionId);
    const now = DateTime.formatIso(yield* DateTime.now);

    const updated = yield* stateLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(clientsRef);
        const existing = current.get(sessionId);
        if (!existing && (!options?.allowCreate || !liveSession)) {
          return yield* new BrowserExtensionError({
            code: "not_found",
            message: "Attached browser extension was not found.",
          });
        }
        const nextSettings = applyBrowserExtensionSettingsPatch(
          existing?.settings ?? DEFAULT_BROWSER_EXTENSION_SETTINGS,
          patch,
        );
        const savedRecord: SavedExtensionClient = {
          sessionId,
          label: liveSession?.client.label?.trim() || existing?.label || "Browser Extension",
          browser: liveSession?.client.browser?.trim() || existing?.browser || null,
          version: existing?.version ?? null,
          lastSeenAt: existing?.lastSeenAt ?? now,
          settings: nextSettings,
        };
        const next = new Map(current);
        next.set(sessionId, savedRecord);
        yield* persistState(next);
        yield* Ref.set(clientsRef, next);
        return savedRecord;
      }),
    );

    yield* PubSub.publish(settingsPubSub, {
      sessionId: updated.sessionId,
      settings: updated.settings,
    });
    yield* PubSub.publish(attachedChangedPubSub, undefined);

    return {
      sessionId: updated.sessionId,
      label: updated.label,
      browser: updated.browser,
      version: updated.version,
      connected: liveSession?.connected ?? false,
      lastSeenAt: updated.lastSeenAt,
      settings: updated.settings,
    };
  });

  const subscribeAttached: BrowserExtensionService["Service"]["subscribeAttached"] = (
    currentSessionId,
  ) =>
    Stream.concat(
      Stream.fromEffect(listAttached(currentSessionId)),
      Stream.fromPubSub(attachedChangedPubSub).pipe(
        Stream.mapEffect(() => listAttached(currentSessionId)),
      ),
    );

  const streamEvents: BrowserExtensionService["Service"]["streamEvents"] = (sessionId) => {
    const settingsStream: Stream.Stream<BrowserExtensionStreamEvent, BrowserExtensionError> =
      Stream.fromPubSub(settingsPubSub).pipe(
        Stream.filter((event) => event.sessionId === sessionId),
        Stream.map((event) => ({
          type: "settingsUpdated" as const,
          settings: event.settings,
        })),
      );

    const appearanceStream: Stream.Stream<BrowserExtensionStreamEvent, BrowserExtensionError> =
      Stream.mergeAll(
        [
          settingsService.streamChanges.pipe(Stream.as(undefined)),
          themeService.streamChanges.pipe(Stream.as(undefined)),
          providerRegistry.streamChanges,
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.debounce(Duration.millis(200)),
        Stream.mapEffect(() => getAppearance),
        Stream.map((appearance) => ({
          type: "appearanceUpdated" as const,
          appearance,
        })),
      );

    const threadsStream: Stream.Stream<BrowserExtensionStreamEvent, BrowserExtensionError> =
      orchestrator.streamDomainEvents.pipe(
        Stream.catch(() => Stream.empty),
        Stream.filter((event) => isExtensionRelevantDomainEvent(event.type)),
        Stream.tap(() =>
          Ref.update(threadChangeCountRef, (count) => count + 1).pipe(
            Effect.andThen(
              Ref.update(snapshotCacheRef, (cached) =>
                cached ? { ...cached, stale: true } : cached,
              ),
            ),
          ),
        ),
        Stream.debounce(Duration.seconds(2)),
        Stream.map(() => ({ type: "threadsChanged" as const })),
      );

    return Stream.mergeAll([settingsStream, appearanceStream, threadsStream], {
      concurrency: "unbounded",
    });
  };

  return BrowserExtensionService.of({
    bootstrap,
    getAppearance,
    matchThreads,
    matchBatch,
    recentThreads,
    setWatching,
    listAttached,
    updateSettings,
    subscribeAttached,
    streamEvents,
  });
});

export const layer = Layer.effect(BrowserExtensionService, make);
