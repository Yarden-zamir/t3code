import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { TERMINAL_UPDATE_HOLD_MAX_HOURS } from "@t3tools/contracts/forkTerminalThreads";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useState } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { isElectron } from "../../env";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { unsavedContent, windowDocuments } from "../../unsavedContent";
import { watchWindowUse, windowUsedRecently } from "../../windowUse";
import {
  countRunningAgentTurns,
  countRunningTerminalPrograms,
  type IdleInstallArm,
  idleInstallOffer,
  idleInstallWorkTitle,
  nextAutomaticArm,
  readStoredArm,
  storeArm,
  tryIdleInstall,
} from "../desktopUpdateIdleInstall.logic";
import { downloadLocalUpdate, installLocalUpdate } from "../sidebar/SidebarUpdatePill";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { prepareNewestUpdateInstall } from "./DesktopUpdateNewerCheck";

interface IdleInstallState {
  readonly promptOpen: boolean;
  /**
   * The wait to install as soon as no agent or terminal program runs, or null. The terminal hold
   * counts from its `at` (epoch ms). It survives a window reload, not a restart of the app.
   */
  readonly arm: IdleInstallArm | null;
}

const idleInstallAtom = Atom.make<IdleInstallState>({
  promptOpen: false,
  arm: isElectron ? readStoredArm(window.sessionStorage) : null,
}).pipe(Atom.keepAlive, Atom.withLabel("desktop:update-idle-install"));

// An update restarts the server of the primary environment, so only its agents count.
const runningAgentCountAtom = Atom.make((get) =>
  countRunningAgentTurns(
    get(environmentThreadShells.threadShellsAtom),
    get(primaryEnvironmentIdAtom),
  ),
).pipe(Atom.withLabel("desktop:update-running-agent-count"));

const runningTerminalProgramCountAtom = Atom.make((get) =>
  countRunningTerminalPrograms(
    get(environmentThreadShells.threadShellsAtom),
    get(primaryEnvironmentIdAtom),
  ),
).pipe(Atom.withLabel("desktop:update-running-terminal-program-count"));

const mayInstallCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "desktop:update-may-install",
  tag: WS_METHODS.forkUpdatesMayInstall,
});

function setIdleInstallState(next: Partial<IdleInstallState>): void {
  if (next.arm !== undefined) storeArm(window.sessionStorage, next.arm);
  appAtomRegistry.update(idleInstallAtom, (current) => ({ ...current, ...next }));
}

export function useIdleInstallArmed(): boolean {
  return useAtomValue(idleInstallAtom).arm !== null;
}

/**
 * Call before an update install starts. While an update waits, or agents or terminal programs run,
 * it opens the "Install when idle" prompt and returns true; the caller then stops.
 */
export function openIdleInstallPromptIfWorkRuns(): boolean {
  if (
    appAtomRegistry.get(idleInstallAtom).arm === null &&
    appAtomRegistry.get(runningAgentCountAtom) === 0 &&
    appAtomRegistry.get(runningTerminalProgramCountAtom) === 0
  ) {
    return false;
  }
  setIdleInstallState({ promptOpen: true });
  return true;
}

/** Desktop only. Hosts the prompt and runs an armed install when the work finishes. */
export function DesktopUpdateIdleInstall() {
  const { promptOpen, arm } = useAtomValue(idleInstallAtom);
  const environmentId = useAtomValue(primaryEnvironmentIdAtom);
  const armed = arm !== null;
  return (
    <>
      {environmentId === null ? null : <AutomaticInstall environmentId={environmentId} />}
      {environmentId === null || !armed ? null : (
        <ArmedInstallWatcher environmentId={environmentId} />
      )}
      <AlertDialog
        open={promptOpen}
        onOpenChange={(open) => {
          if (!open) setIdleInstallState({ promptOpen: false });
        }}
      >
        <AlertDialogPopup>
          <IdleInstallPromptContent armed={armed} />
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/**
 * Fork update policy: with `forkUpdateMode` "automatic" on this app's server, a downloaded update
 * waits for idle as after "Install when idle". "Stop waiting" holds it until the next download.
 * A switch to "manual" cancels that wait.
 */
function AutomaticInstall({ environmentId }: { readonly environmentId: EnvironmentId }) {
  // Null until the server sent its settings, so that a reload does not end the wait.
  const mode = useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.forkUpdateMode;
  const offer = idleInstallOffer(useDesktopUpdateState());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop updater outside React finishes a download.
  useEffect(() => {
    if (mode === undefined) return;
    const current = appAtomRegistry.get(idleInstallAtom).arm;
    const next = nextAutomaticArm(current, mode === "automatic", offer, Date.now());
    if (next !== current) setIdleInstallState({ arm: next });
  }, [mode, offer]);
  return null;
}

const TRY_INTERVAL_MS = 30_000;
const ANSWER_WAIT_MS = 10_000;

/** The server decides as for its own updates. No answer in time means no, and ends the question. */
async function mayInstall(environmentId: EnvironmentId, arm: IdleInstallArm): Promise<boolean> {
  const isWindowFree = () => !windowUsedRecently() && unsavedContent().length === 0;
  if (!isWindowFree()) return false;
  const answer = await runAtomCommand(
    appAtomRegistry,
    mayInstallCommand,
    { environmentId, input: { heldSince: arm.at, automatic: arm.by === "automatic" } },
    { reportFailure: false, signal: AbortSignal.timeout(ANSWER_WAIT_MS) },
  );
  return answer._tag === "Success" && answer.value && isWindowFree();
}

const INPUT_EVENTS = ["keydown", "beforeinput", "paste", "drop"] as const;
const blockEvent = (event: Event) => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

/** Shows that the update installs. Nothing typed after the last question can get lost. */
function lockInput(): () => void {
  const pages = windowDocuments();
  const focused = document.activeElement;
  const toast = toastManager.add({ type: "loading", title: "Installing the update…", timeout: 0 });
  for (const page of pages) {
    page.body.inert = true;
    for (const type of INPUT_EVENTS) page.addEventListener(type, blockEvent, { capture: true });
  }
  return () => {
    for (const page of pages) {
      page.body.inert = false;
      for (const type of INPUT_EVENTS) {
        page.removeEventListener(type, blockEvent, { capture: true });
      }
    }
    toastManager.close(toast);
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  };
}

let trying = false;
async function runIdleInstall(environmentId: EnvironmentId): Promise<void> {
  const { arm } = appAtomRegistry.get(idleInstallAtom);
  const bridge = window.desktopBridge;
  if (trying || arm === null || bridge === undefined) return;
  trying = true;
  try {
    await tryIdleInstall(bridge, arm, {
      isArmed: () => appAtomRegistry.get(idleInstallAtom).arm === arm,
      disarm: () => setIdleInstallState({ promptOpen: false, arm: null }),
      mayInstall: () => mayInstall(environmentId, arm),
      download: () => downloadLocalUpdate(bridge, { notifyDownloaded: false }),
      prepareNewest: (version) => prepareNewestUpdateInstall(bridge, version),
      lockInput,
      install: (version) =>
        installLocalUpdate(
          { ...bridge, installUpdate: () => bridge.installUpdateUnattended(version) },
          version,
          undefined,
          { pinned: true },
        ),
    });
  } catch (error) {
    console.warn("The update waits for the next try.", error);
  } finally {
    trying = false;
  }
}

/** Tries at once when the last agent of this window's list stops, and then again and again. */
function ArmedInstallWatcher({ environmentId }: { readonly environmentId: EnvironmentId }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the window while an update waits.
  useEffect(watchWindowUse, []);
  const isIdle = useAtomValue(runningAgentCountAtom) === 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer asks the server again until the update installs.
  useEffect(() => {
    if (!isIdle) return;
    void runIdleInstall(environmentId);
    const timer = window.setInterval(() => void runIdleInstall(environmentId), TRY_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [environmentId, isIdle]);
  return null;
}

function IdleInstallPromptContent({ armed }: { readonly armed: boolean }) {
  const agents = useAtomValue(runningAgentCountAtom);
  const terminalPrograms = useAtomValue(runningTerminalProgramCountAtom);
  const [unsaved] = useState(unsavedContent);
  const canWait = useDesktopUpdateState()?.installNeedsClick !== "wsl";

  const installNow = () => {
    setIdleInstallState({ promptOpen: false, arm: null });
    const bridge = window.desktopBridge;
    if (!bridge) return;
    void bridge.getUpdateState().then(({ downloadedVersion }) => {
      if (downloadedVersion !== null) return installLocalUpdate(bridge, downloadedVersion);
    });
  };

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>
          {idleInstallWorkTitle(agents, terminalPrograms, unsaved)}
        </AlertDialogTitle>
        <AlertDialogDescription>
          {armed
            ? "The update installs when nothing runs, nothing is unsaved and nobody used this window for 5 minutes."
            : "Installing the update restarts the server and interrupts them."}
          {unsaved.length > 0 ? ` Not saved: ${unsaved.join(", ")}.` : null}
          {terminalPrograms > 0
            ? ` A terminal program holds the update at most ${TERMINAL_UPDATE_HOLD_MAX_HOURS} hours, then its terminal gets a notice and the program ends.`
            : null}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogClose render={<Button variant="outline" />}>
          {armed ? "Keep waiting" : "Cancel"}
        </AlertDialogClose>
        {armed ? (
          <Button
            variant="outline"
            onClick={() => setIdleInstallState({ promptOpen: false, arm: null })}
          >
            Stop waiting
          </Button>
        ) : null}
        <Button variant="destructive-outline" onClick={installNow}>
          Install now
        </Button>
        {armed || !canWait ? null : (
          <Button
            onClick={() =>
              setIdleInstallState({ promptOpen: false, arm: { at: Date.now(), by: "user" } })
            }
          >
            Install when idle
          </Button>
        )}
      </AlertDialogFooter>
    </>
  );
}
