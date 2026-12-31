import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { getNativeVoice } from "../../state/voice.ts";
import { resolvePendingVoiceSend } from "../voice/voiceInputPresentation.ts";
import { globalVoiceSession, useGlobalVoiceInput } from "../voice/voiceSession.ts";
import { t3Assistant, unsentText } from "./forkAssistant.ts";

const OWNER = "fork-assistant";
const NO_LEVELS: ReadonlyArray<number> = [];

export interface AssistantVoice {
  readonly isAvailable: boolean;
  /** From the first tap until the text is in the field. */
  readonly isActive: boolean;
  readonly isRecording: boolean;
  readonly levels: ReadonlyArray<number>;
  readonly error: string | null;
  /** The spoken text is in the field, and the message can go; claim it with `takeSend`. */
  readonly sendReady: boolean;
  readonly start: () => Promise<void>;
  readonly finish: (andSend: boolean) => void;
  readonly cancel: () => void;
  readonly takeSend: () => boolean;
}

/**
 * Fork: dictation into the assistant panel through the app's one voice session, so it uses the
 * transcription chosen in Settings > Voice. The microphone request opens over the panel.
 */
export function useAssistantVoice(input: {
  readonly label: string;
  readonly commit: (text: string) => void;
  readonly isOpen: () => boolean;
}): AssistantVoice {
  const m = useMessages();
  const voice = useGlobalVoiceInput();
  const [denied, setDenied] = useState(false);
  const owns = voice.ownerKey === OWNER;
  const { phase } = voice.state;

  // Closing the panel, also by locking the phone, ends the recording. Nothing is sent then.
  useEffect(() => {
    globalVoiceSession.setOwnerFocused(OWNER, true);
    return () => {
      globalVoiceSession.cancel(OWNER);
      globalVoiceSession.setOwnerFocused(OWNER, false);
      t3Assistant().keepScreenOn(false);
    };
  }, []);
  const isRecording = owns && phase === "recording";
  useEffect(() => t3Assistant().keepScreenOn(isRecording), [isRecording]);

  const start = async () => {
    if (voiceInputBlocksSubmission(globalVoiceSession.getSnapshot().state)) return;
    const granted =
      getNativeVoice().microphonePermission() === "granted" ||
      (await t3Assistant().requestMicrophone());
    setDenied(!granted);
    // The panel can close while Android asks.
    if (!granted || !input.isOpen()) return;
    await globalVoiceSession.start({
      ownerKey: OWNER,
      label: input.label,
      recordingHandler: null,
      readDraft: () => {
        const text = unsentText.read();
        return { ownerKey: OWNER, text, selection: { start: text.length, end: text.length } };
      },
      commitDraft: input.commit,
    });
  };

  const { pendingSend } = voice;
  return {
    isAvailable: voice.isAvailable && (owns || !voice.isBusy),
    isActive: owns && voice.isBusy,
    isRecording,
    levels: owns ? voice.levels : NO_LEVELS,
    error: denied
      ? m(msg("T3 Code may not use the microphone. Allow it in the Android settings of the app."))
      : owns && phase === "error"
        ? voice.state.error
        : null,
    sendReady:
      pendingSend?.ownerKey === OWNER &&
      resolvePendingVoiceSend(phase, pendingSend.committed) === "fire",
    start,
    finish: (andSend) => {
      if (!andSend || !globalVoiceSession.queueSend(OWNER)) globalVoiceSession.stop();
    },
    cancel: () => globalVoiceSession.cancel(OWNER),
    takeSend: () => globalVoiceSession.takePendingSend(OWNER),
  };
}
