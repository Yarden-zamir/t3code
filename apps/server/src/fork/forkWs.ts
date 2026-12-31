/**
 * Fork WebSocket handlers and hooks. `ws.ts` merges `layerForkWsRpc` next to its own handler
 * layer and calls the helpers below, so the upstream file keeps one line per hook.
 */
import { BrowserExtensionError } from "@t3tools/contracts/forkExtension";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { FORK_WS_METHODS, ForkWsRpcGroup } from "@t3tools/contracts/forkRpc";
import { OrchestrationV2ThreadLaunchError } from "@t3tools/contracts/orchestrationV2";
import type { AccountError } from "@t3tools/contracts/forkInstanceRollover";
import { StorageRetentionError } from "@t3tools/contracts/forkStorageCleanup";
import type { KeybindingsConfigError } from "@t3tools/contracts/keybindings";
import { KEYBINDINGS_SETTING_KEY, type SettingValues } from "@t3tools/contracts/machineMap";
import type {
  ServerSettings as ServerSettingsValue,
  ServerSettingsError,
} from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import * as Keybindings from "../keybindings.ts";
import * as ServerSettings from "../serverSettings.ts";
import { syncedKeybindingRules } from "./machineMap/keybindingSync.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ForkChangelog from "./ForkChangelog.ts";
import { sessionAllowed } from "./kitshn/kitshnGrantRules.ts";
import * as KitshnGrants from "./kitshn/KitshnGrants.ts";
import * as ForkUpdates from "./ForkUpdates.ts";
import { isMachineSubject } from "./machineMap/machineAccess.ts";
import * as KitshnProvider from "./kitshn/KitshnProvider.ts";
import * as KitshnSettingsSync from "./kitshn/KitshnSettingsSync.ts";
import * as Accounts from "./accounts/Accounts.ts";
import { accountError } from "./accounts/accountErrors.ts";
import * as MachinePeers from "./machineMap/MachinePeers.ts";
import * as PreviewServerGroups from "./PreviewServerGroups.ts";
import * as TerminalThreadMove from "./TerminalThreadMove.ts";
import * as ForkWorktreeRecreate from "./ForkWorktreeRecreate.ts";
import { editSidebarTabs } from "./sidebarTabEdit.ts";
import * as WebPush from "./webPush/WebPush.ts";
import * as NativePush from "./nativePush/NativePush.ts";
import * as BrowserExtensionService from "./extension/BrowserExtensionService.ts";
import * as StorageCleanup from "../storageCleanup.ts";
import { previewStorageRetention, runStorageRetention } from "./storageRetentionOps.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

/** The fork RPC tags, which the upstream handler object in `ws.ts` omits. */
export const FORK_WS_RPC_TAGS = Object.values(FORK_WS_METHODS);

type EnvironmentLabel = Pick<ExecutionEnvironmentDescriptor, "label" | "labelFromKitshn">;

/** A label or kitshn provenance change, which `withLateConfigDiscovery` applies to its config. */
export interface EnvironmentLabelEvent {
  readonly type: "forkEnvironmentLabel";
  readonly label: string;
  readonly labelFromKitshn: boolean;
}

const labelKey = (environment: EnvironmentLabel) =>
  `${environment.labelFromKitshn === true}:${environment.label}`;

/**
 * Label changes from kitshn and the settings. They carry no settings: a config loaded for them
 * could arrive after a newer settings change and overwrite it.
 */
export const environmentLabelUpdates = (initial: EnvironmentLabel) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const provider = yield* Effect.serviceOption(KitshnProvider.KitshnProvider);
      if (Option.isNone(provider)) return Stream.empty;
      const settings = yield* ServerSettings.ServerSettingsService;
      const environment = yield* ServerEnvironment.ServerEnvironment;
      // Each `register` answer can bring a new machine name; the label reads it again.
      const changes = Stream.merge(
        provider.value.state.pipe(Stream.map(() => "kitshn")),
        // `environmentName` too: a name wins over the kitshn name, so clearing it brings that back.
        settings.streamChanges.pipe(
          Stream.map((value) => `${value.environmentLabelFromMachineMap}:${value.environmentName}`),
          Stream.changes,
        ),
      ).pipe(Stream.mapEffect(() => environment.getDescriptor));
      // The provenance counts too: a name equal to the kitshn name changes it, not the label.
      return Stream.concat(Stream.make(initial), changes).pipe(
        Stream.changesWith((a, b) => labelKey(a) === labelKey(b)),
        Stream.drop(1),
        Stream.map((descriptor): EnvironmentLabelEvent => ({
          type: "forkEnvironmentLabel",
          label: descriptor.label,
          labelFromKitshn: descriptor.labelFromKitshn === true,
        })),
      );
    }),
  );

/**
 * The published themes for a phone. They follow `mobilePublishedThemes`, so a server with the
 * setting off sends none. The phone draws no CSS and no icons, which are most of a theme's size.
 */
export const mobileThemeUpdates = Stream.unwrap(
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const environmentTheme = yield* EnvironmentTheme.EnvironmentThemeService;
    // Before the read, so a change between the two is not lost.
    const changes = yield* settings.subscribeChanges;
    const initial = yield* Effect.option(settings.getSettings);
    return Stream.concat(Stream.fromIterable(Option.toArray(initial)), changes).pipe(
      Stream.map((value) => value.mobilePublishedThemes),
      Stream.changes,
      Stream.switchMap((enabled) => (enabled ? environmentTheme.streamChanges : Stream.empty)),
      Stream.map((themes) => ({
        version: 1 as const,
        type: "environmentThemesUpdated" as const,
        payload: {
          themes: themes.map(({ css: _css, icons: _icons, ...theme }) => theme),
        },
      })),
    );
  }),
);

/** What the fork adds to the live updates of a `subscribeServerConfig` stream. */
export const serverConfigUpdates = (
  initial: EnvironmentLabel,
  input: { readonly mobilePublishedThemes?: boolean | undefined },
) =>
  Stream.merge(
    environmentLabelUpdates(initial),
    input.mobilePublishedThemes === true ? mobileThemeUpdates : Stream.empty,
  );

/** Puts a label event into the client config and resends it whole; older clients read snapshots. */
export const applyEnvironmentLabel = <C extends { readonly environment: EnvironmentLabel }>(
  current: C,
  event: EnvironmentLabelEvent,
) => {
  const next: C = {
    ...current,
    environment: {
      ...current.environment,
      label: event.label,
      labelFromKitshn: event.labelFromKitshn,
    },
  };
  return [next, [{ version: 1 as const, type: "snapshot" as const, config: next }]] as const;
};

// A handler layer of its own: one handler object for every RPC is too deep a type for tsc.
export const layerForkWsRpc = (currentSession: EnvironmentAuth.AuthenticatedSession) =>
  ForkWsRpcGroup.toLayer(
    Effect.gen(function* () {
      const forkChangelog = yield* ForkChangelog.ForkChangelog;
      const settingsSync = yield* KitshnSettingsSync.KitshnSettingsSync;
      // The server provides it; a bare RPC layer, as in tests, reads only this environment.
      const machinePeers = yield* Effect.serviceOption(MachinePeers.MachinePeers);
      const environment = yield* ServerEnvironment.ServerEnvironment;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const keybindings = yield* Keybindings.Keybindings;
      const webPush = yield* WebPush.WebPush;
      const nativePush = yield* NativePush.NativePush;
      const portDiscovery = yield* PortScanner.PortDiscovery;
      const previewServerGroups = yield* PreviewServerGroups.PreviewServerGroups;
      const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
      const terminalThreadMove = yield* TerminalThreadMove.TerminalThreadMove;
      const forkUpdates = yield* ForkUpdates.ForkUpdates;
      const worktreeRecreate = yield* ForkWorktreeRecreate.ForkWorktreeRecreate;
      // The server provides it; bare RPC layers in tests omit the extension service.
      const browserExtension = yield* Effect.serviceOption(
        BrowserExtensionService.BrowserExtensionService,
      );
      // The server provides it; bare RPC layers in tests omit storage cleanup.
      const storageCleanup = yield* Effect.serviceOption(StorageCleanup.StorageCleanup);
      // The server provides it; bare RPC layers in tests omit the accounts.
      const accounts = yield* Effect.serviceOption(Accounts.Accounts);
      const withAccounts = <A>(
        use: (service: Accounts.Accounts["Service"]) => Effect.Effect<A, AccountError>,
      ) =>
        Option.match(accounts, {
          onNone: () => Effect.fail(accountError("failed", "Accounts are not available.")),
          onSome: use,
        });
      const policy = Option.getOrUndefined(
        yield* Effect.serviceOption(ManagedPolicy.ManagedPolicy),
      );
      const storageUnavailable = Effect.fail(
        new StorageRetentionError({ reason: "Storage cleanup is not running on this server." }),
      );
      /** MM-1907: this environment first, then the machines that its agents read. */
      const readableEnvironments = Effect.fn("ForkWs.readableEnvironments")(function* () {
        const self = yield* environment.getDescriptor;
        // Another machine uses its own arrows, so it does not learn the arrows of this one.
        const peers =
          Option.isNone(machinePeers) || isMachineSubject(currentSession.subject)
            ? []
            : yield* machinePeers.value.readableEnvironments;
        return [
          { environmentId: self.environmentId, name: self.label },
          ...peers.map(({ environmentId, name }) => ({ environmentId, name })),
        ];
      });
      return ForkWsRpcGroup.of({
        [FORK_WS_METHODS.forkChangelogListReleases]: (_input) => forkChangelog.listReleases,
        [FORK_WS_METHODS.forkChangelogReleaseChanges]: (input) =>
          forkChangelog.releaseChanges(input),
        [FORK_WS_METHODS.forkChangelogUpstreamPending]: (_input) => forkChangelog.upstreamPending,
        [FORK_WS_METHODS.machineMapSubscribe]: (_input) => settingsSync.clientState,
        // Older apps name settings without the values of their save.
        [FORK_WS_METHODS.machineMapShareSettings]: () => Effect.succeed({ shared: false }),
        [FORK_WS_METHODS.machineMapSaveForAll]: Effect.fn("ForkWs.saveForAll")(function* (input) {
          const { patch, upsertKeybinding, removeKeybinding } = input;
          const entriesOf = ({ entries = [] }: Keybindings.KeybindingsConfigState) => ({
            [KEYBINDINGS_SETTING_KEY]: syncedKeybindingRules(entries),
          });
          let saved: ServerSettingsValue | undefined;
          const save: Effect.Effect<SettingValues, ServerSettingsError | KeybindingsConfigError> =
            patch
              ? serverSettings.updateSettings(patch).pipe(
                  Effect.tap((settings) => Effect.sync(() => (saved = settings))),
                  Effect.flatMap((settings) => settingsSync.savedValues(settings, patch)),
                )
              : upsertKeybinding
                ? keybindings.upsertKeybindingRule(upsertKeybinding).pipe(Effect.map(entriesOf))
                : removeKeybinding
                  ? keybindings.removeKeybindingRule(removeKeybinding).pipe(Effect.map(entriesOf))
                  : Effect.succeed({});
          const result = yield* settingsSync.saveForAll(save, input.client);
          if (saved === undefined) return result;
          const client = { secretReferences: false };
          return {
            ...result,
            settings: ServerSettings.redactServerSettingsForClient(saved, client),
          };
        }),
        [FORK_WS_METHODS.machineMapReadableEnvironments]: (_input) => readableEnvironments(),
        [FORK_WS_METHODS.sidebarTabsEdit]: editSidebarTabs(serverSettings, settingsSync),
        [FORK_WS_METHODS.webPushPublicKey]: (_input) =>
          webPush.publicKey.pipe(Effect.map((publicKey) => ({ publicKey }))),
        [FORK_WS_METHODS.webPushSubscribe]: (input) => webPush.subscribe(input).pipe(Effect.as({})),
        [FORK_WS_METHODS.webPushTest]: (input) => webPush.test(input.endpoint),
        [FORK_WS_METHODS.nativePushRegister]: (input) =>
          nativePush.register(input).pipe(Effect.as({})),
        [FORK_WS_METHODS.nativePushUnregister]: (input) =>
          nativePush.unregister(input.deviceId).pipe(Effect.as({})),
        [FORK_WS_METHODS.nativePushTest]: (input) => nativePush.test(input.deviceId),
        // The scanner polls only while retained, as for `subscribeDiscoveredLocalServers`.
        [FORK_WS_METHODS.forkPreviewSubscribeLocalListeners]: (_input) =>
          Stream.unwrap(portDiscovery.retain.pipe(Effect.as(previewServerGroups.listeners))),
        [FORK_WS_METHODS.vcsPrepareDraftWorktree]: (input) =>
          threadLaunch.prepareDraftWorktree(input).pipe(
            Effect.mapError(
              (cause) =>
                new OrchestrationV2ThreadLaunchError({
                  commandId: CommandId.make(`fork-draft-worktree:${input.threadId}`),
                  projectId: input.projectId,
                  message: ThreadLaunchService.failureDetail(cause),
                  cause,
                }),
            ),
          ),
        [FORK_WS_METHODS.terminalMoveToThread]: (input) =>
          terminalThreadMove.moveToThread(input).pipe(Effect.as({})),
        [FORK_WS_METHODS.forkUpdatesMayInstall]: (input) => forkUpdates.mayInstall(input),
        [FORK_WS_METHODS.threadRecreateWorktree]: (input) => worktreeRecreate.recreate(input),
        [FORK_WS_METHODS.extensionListAttached]: (_input) =>
          Option.isSome(browserExtension)
            ? browserExtension.value.listAttached(currentSession.sessionId)
            : Effect.succeed([]),
        [FORK_WS_METHODS.extensionUpdateSettings]: (input) =>
          Option.isSome(browserExtension)
            ? browserExtension.value.updateSettings(
                input.sessionId,
                input.patch,
                currentSession.sessionId,
              )
            : Effect.fail(
                new BrowserExtensionError({
                  code: "unavailable",
                  message: "Browser extension service is unavailable.",
                }),
              ),
        [FORK_WS_METHODS.extensionSubscribeAttached]: (_input) =>
          Option.isSome(browserExtension)
            ? browserExtension.value.subscribeAttached(currentSession.sessionId)
            : Stream.make([]),
        [FORK_WS_METHODS.storageRetentionPreview]: (input) =>
          Option.isSome(storageCleanup)
            ? previewStorageRetention(storageCleanup.value, policy, input.mode)
            : storageUnavailable,
        [FORK_WS_METHODS.storageRetentionRun]: (input) =>
          Option.isSome(storageCleanup)
            ? runStorageRetention(storageCleanup.value, policy, input.mode)
            : storageUnavailable,
        [FORK_WS_METHODS.accountsSharing]: (_input) => withAccounts(({ sharing }) => sharing),
        [FORK_WS_METHODS.accountsInspect]: (input) => withAccounts(({ inspect }) => inspect(input)),
        [FORK_WS_METHODS.accountsAdd]: (input) => withAccounts(({ add }) => add(input)),
        [FORK_WS_METHODS.accountsShare]: ({ instanceId }) =>
          withAccounts(({ share }) => share(instanceId)).pipe(Effect.as({})),
        [FORK_WS_METHODS.accountsEdit]: (input) =>
          withAccounts(({ edit }) => edit(input)).pipe(Effect.as({})),
      });
    }),
  );

/** MM-1311: linked machines join the explicit list of trusted browser origins (K-1609). */
export const trustedBrowserOriginsConfig = (configured: ReadonlyArray<string> | undefined) =>
  Effect.serviceOption(KitshnGrants.KitshnGrants).pipe(
    Effect.map((grants) => {
      const origins = [
        ...new Set([
          ...(configured ?? []),
          ...(Option.isSome(grants) ? grants.value.peerOrigins() : []),
        ]),
      ];
      return origins.length === 0 ? {} : { trustedBrowserOrigins: origins };
    }),
  );

/**
 * K-721: a socket that a kitshn visitor opened closes when its level no longer covers the session:
 * after a re-check on `grants-changed`, or at its `until`. The upgrade then checks it again.
 */
export const awaitKitshnLoss = (
  request: HttpServerRequest.HttpServerRequest,
  session: Pick<EnvironmentAuth.AuthenticatedSession, "sessionId" | "subject" | "scopes">,
) =>
  Effect.serviceOption(KitshnGrants.KitshnGrants).pipe(
    Effect.flatMap((grants) =>
      Option.isNone(grants)
        ? Effect.never
        : grants.value.visitor(request).pipe(
            Effect.flatMap((result) =>
              result._tag === "visitor"
                ? grants.value.awaitLoss(result.visitor, (latest) =>
                    sessionAllowed(session, latest.levels),
                  )
                : Effect.never,
            ),
            Effect.as(HttpServerResponse.empty()),
          ),
    ),
  );
