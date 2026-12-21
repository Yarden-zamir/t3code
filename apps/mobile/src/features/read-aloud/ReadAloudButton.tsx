import { useEffect, useSyncExternalStore } from "react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { readAloudButtonAction, type ReadAloudHighlight } from "@t3tools/client-runtime/read-aloud";
import { useForkReadAloudThread } from "./forkReadAloudThread";
import { readAloudController, warmReadAloud } from "./playback";
import { useReadAloudSettings } from "./useReadAloudSettings";

/**
 * The block and word being read in message `id` (the button's id), as markdown ranges of the
 * text that message renders plus text cues, or null while another message or none is read.
 */
export function useReadAloudHighlight(id: string): ReadAloudHighlight | null {
  return useSyncExternalStore(readAloudController.subscribeHighlight, () => {
    const highlight = readAloudController.getHighlight();
    return highlight?.id === id ? highlight : null;
  });
}

/** Shows `title` and the error when reading message `id` failed. */
export function alertReadAloudError(id: string, title: string) {
  const result = readAloudController.getSnapshot();
  if (result.id === id && result.status === "error") Dialog.alert(title, result.error);
}

export function ReadAloudButton({
  id,
  text,
  buttonSize,
  iconSize,
  environmentId,
  threadId,
  windowsDrivePaths,
}: {
  id: string;
  text: string;
  buttonSize: number;
  iconSize: number;
  /** Fork: when set, long-pressing toggles reading every new reply of this thread aloud. */
  environmentId?: EnvironmentId;
  threadId?: ThreadId;
  /** The reply's host's `windowsDrivePaths` capability. */
  windowsDrivePaths: boolean | undefined;
}) {
  const settings = useReadAloudSettings();
  const { threadReads, toggleThread, accessibilityHint } = useForkReadAloudThread(
    environmentId,
    threadId,
  );
  const state = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loading the environment's local model while replies are on screen hides its startup from the first click.
  useEffect(() => warmReadAloud(settings), [settings]);
  const gt = useGT();
  if (settings.provider === "off" && !threadReads) return null;
  const effectiveSettings =
    settings.provider === "off" ? { ...settings, provider: "system" as const } : settings;
  const action = readAloudButtonAction(state, id);
  const reading = action !== "read";
  const label =
    action === "cancel"
      ? gt`Cancel speech generation`
      : action === "stop"
        ? gt`Stop reading`
        : action === "resume"
          ? gt`Resume reading`
          : gt`Read aloud`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ selected: reading || threadReads }}
      className="items-center justify-center"
      style={{ width: buttonSize, height: buttonSize }}
      onPress={async () => {
        await readAloudController.toggle(id, text, effectiveSettings, { windowsDrivePaths });
        alertReadAloudError(id, gt`Could not read aloud`);
      }}
      onLongPress={toggleThread}
    >
      {/* The same speaker as web; the player above the composer shows what is being read. */}
      <SymbolView
        name={threadReads ? "speaker.wave.2.fill" : "speaker.wave.2"}
        size={iconSize}
        tintColorClassName={
          threadReads
            ? "accent-primary"
            : reading
              ? "accent-foreground"
              : "accent-foreground-secondary"
        }
      />
    </Pressable>
  );
}
