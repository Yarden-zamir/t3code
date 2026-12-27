import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts/ipc";
import type { OrchestrationV2ShellThreadStatus } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { resolveDesktopUpdateButtonAction } from "./desktopUpdate.logic";

// "waiting" is left out: the agent turn is over and only the checkpoint drains.
const RUNNING_AGENT_STATUSES: ReadonlySet<OrchestrationV2ShellThreadStatus> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
]);

/**
 * Counts the threads, subagents included, whose agent turn or background command runs on the
 * environment that a desktop update restarts. The same rule as the server update in
 * `apps/server/src/fork/ForkUpdates.ts`: the restart kills a background command.
 */
export function countRunningAgentTurns(
  threads: ReadonlyArray<
    Pick<EnvironmentThreadShell, "environmentId" | "pendingBackgroundTasks"> & {
      readonly source: Pick<EnvironmentThreadShell["source"], "status">;
    }
  >,
  environmentId: EnvironmentId | null,
): number {
  if (environmentId === null) return 0;
  return threads.filter(
    (thread) =>
      thread.environmentId === environmentId &&
      (RUNNING_AGENT_STATUSES.has(thread.source.status) ||
        thread.pendingBackgroundTasks.some((task) => task.kind === "command")),
  ).length;
}

/**
 * Counts the terminal threads whose program a desktop update ends: the restart of the server
 * closes their shells.
 */
export function countRunningTerminalPrograms(
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "terminal">>,
  environmentId: EnvironmentId | null,
): number {
  if (environmentId === null) return 0;
  return threads.filter(
    (thread) => thread.environmentId === environmentId && thread.terminal?.running === true,
  ).length;
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The title of the "Install when idle" prompt, such as "2 agents and 1 terminal program running". */
export function idleInstallWorkTitle(agents: number, terminalPrograms: number): string {
  const parts = [
    ...(agents > 0 ? [counted(agents, "agent")] : []),
    ...(terminalPrograms > 0 ? [counted(terminalPrograms, "terminal program")] : []),
  ];
  return parts.length === 0 ? "Nothing running" : `${parts.join(" and ")} running`;
}

/** A wait for idle. "automatic" comes from `forkUpdateMode`, "user" from "Install when idle". */
const IdleInstallArm = Schema.Struct({
  at: Schema.Number,
  by: Schema.Literals(["user", "automatic"]),
});
export type IdleInstallArm = typeof IdleInstallArm.Type;

const ARM_KEY = "t3code:update-idle-install";
const StoredArm = Schema.fromJsonString(Schema.NullOr(IdleInstallArm));
const decodeArm = Schema.decodeUnknownOption(StoredArm);
const encodeArm = Schema.encodeSync(StoredArm);

/** The wait before a reload of the window. The session storage ends with the window. */
export const readStoredArm = (storage: Pick<Storage, "getItem">): IdleInstallArm | null =>
  Option.getOrNull(decodeArm(storage.getItem(ARM_KEY)));

export const storeArm = (storage: Pick<Storage, "setItem">, arm: IdleInstallArm | null): void =>
  storage.setItem(ARM_KEY, encodeArm(arm));

/** `gone`: the feed has no update any more, so a later one starts a new wait. */
type IdleInstallOffer = "ready" | "pending" | "gone";

/** A version whose install failed is not `ready`, so it never installs again without a click. */
export function idleInstallOffer(state: DesktopUpdateState | null): IdleInstallOffer {
  if (state === null) return "pending";
  if (state.status === "up-to-date" || state.status === "disabled") return "gone";
  const installs =
    resolveDesktopUpdateButtonAction(state) === "install" &&
    state.errorContext !== "install" &&
    state.notAppliedVersion !== state.downloadedVersion;
  return installs ? "ready" : "pending";
}

/**
 * The arm after `forkUpdateMode` or the offer changes. Automatic mode arms for a download, and a
 * newer version keeps the wait. Manual mode cancels an automatic arm, not one that the user chose.
 */
export function nextAutomaticArm(
  current: IdleInstallArm | null,
  automatic: boolean,
  offer: IdleInstallOffer,
  now: number,
): IdleInstallArm | null {
  if (offer === "gone") return null;
  if (automatic)
    return offer === "ready" && current === null ? { at: now, by: "automatic" } : current;
  return current?.by === "automatic" ? null : current;
}

type IdleInstallBridge = Pick<DesktopBridge, "getUpdateState" | "checkBeforeUpdateInstall">;

/**
 * One try of the wait. Nothing remembered allows the install: `mayInstall` answers right before it.
 * A download in between ends the try, so the new version waits like the first.
 */
export async function tryIdleInstall<Bridge extends IdleInstallBridge>(
  bridge: Bridge,
  arm: IdleInstallArm,
  deps: {
    readonly isArmed: () => boolean;
    readonly disarm: () => void;
    /** The fresh answer of the server and this window. */
    readonly mayInstall: () => Promise<boolean>;
    readonly download: (bridge: Bridge) => Promise<string | null>;
    readonly prepareNewest: (bridge: Bridge, version: string) => Promise<string | null>;
    readonly install: (bridge: Bridge, version: string) => Promise<unknown>;
  },
): Promise<void> {
  const state = await bridge.getUpdateState();
  const action = resolveDesktopUpdateButtonAction(state);
  // Only a person's own wait downloads from here, and a failure of it ends the wait.
  if (action === "download" && arm.by === "user") {
    if ((await deps.download(bridge)) === null) deps.disarm();
    return;
  }
  const version = state.downloadedVersion;
  if (action !== "install" || version === null) return;
  if (arm.by === "automatic" && idleInstallOffer(state) !== "ready") return;
  if (!(await deps.mayInstall())) return;
  if (arm.by === "user" && (await deps.prepareNewest(bridge, version)) === null) {
    return deps.disarm();
  }
  // Also drops a download whose file is gone: the install would download it and restart at once.
  await bridge.checkBeforeUpdateInstall(true);
  const latest = await bridge.getUpdateState();
  if (latest.downloadedVersion !== version || resolveDesktopUpdateButtonAction(latest) !== action) {
    return;
  }
  if (!(await deps.mayInstall()) || !deps.isArmed()) return;
  deps.disarm();
  await deps.install(bridge, version);
}
