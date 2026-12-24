import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { AccessibilityInfo, Platform, ToastAndroid } from "react-native";

import { useUpdateVoicePreferences, useVoicePreferences } from "../../state/voice-preferences";

function announce(message: string) {
  if (Platform.OS === "android") ToastAndroid.show(message, ToastAndroid.SHORT);
  else AccessibilityInfo.announceForAccessibility(message);
}

/**
 * Fork: long-pressing a reply's read-aloud button toggles reading every new reply of that thread
 * aloud through `ReadAloudWorker`.
 */
export function useForkReadAloudThread(
  environmentId: EnvironmentId | undefined,
  threadId: ThreadId | undefined,
) {
  const voice = useVoicePreferences();
  const updateVoice = useUpdateVoicePreferences();
  const enabled = environmentId !== undefined && threadId !== undefined;
  const threadReads =
    enabled &&
    voice.readAloudThreads.some(
      (ref) => ref.environmentId === environmentId && ref.threadId === threadId,
    );
  const toggleThread = enabled
    ? () => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        updateVoice({
          readAloudThreads: threadReads
            ? voice.readAloudThreads.filter(
                (ref) => ref.environmentId !== environmentId || ref.threadId !== threadId,
              )
            : [...voice.readAloudThreads, { environmentId, threadId }],
        });
        announce(
          threadReads ? "New replies are no longer read aloud" : "New replies are read aloud",
        );
      }
    : undefined;
  return {
    threadReads,
    toggleThread,
    accessibilityHint: enabled
      ? threadReads
        ? "Hold to stop reading new replies of this thread"
        : "Hold to read every new reply of this thread"
      : undefined,
  };
}
