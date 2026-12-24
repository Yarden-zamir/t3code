import { useNavigation } from "@react-navigation/native";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { READ_ALOUD_LABELS } from "@t3tools/contracts/readAloud";
import { PermissionsAndroid, Platform, View, type Permission } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { assistantNative } from "../../native/assistant";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import {
  ASSISTANT_GLOW_SECONDS,
  type AssistantAfterSend,
  type AssistantGlowSeconds,
  type AssistantInputMode,
  type AssistantTarget,
} from "../../persistence/forkVoicePreferences";
import { useProject } from "../../state/entities";
import { useUpdateVoicePreferences, useVoicePreferences } from "../../state/voice-preferences";
import { useReadAloudSettings } from "../read-aloud/useReadAloudSettings";
import { SettingsActionRow } from "./components/SettingsActionRow";
import { SettingsChoiceRow } from "./components/SettingsChoiceRow";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const TARGET_OPTIONS: ReadonlyArray<{
  readonly target: AssistantTarget;
  readonly label: string;
  readonly description: string;
}> = [
  { target: "newThread", label: "A new thread", description: "In the project set below." },
  {
    target: "lastThread",
    label: "The last thread you opened",
    description: "Tap the title in the panel to pick another thread or project.",
  },
];

const INPUT_OPTIONS: ReadonlyArray<{
  readonly mode: AssistantInputMode;
  readonly label: string;
  readonly description: string;
}> = [
  { mode: "text", label: "Keyboard", description: "The panel opens with the keyboard up." },
  { mode: "voice", label: "Voice", description: "The panel opens the speech dialog right away." },
];

const AFTER_SEND_OPTIONS: ReadonlyArray<{
  readonly afterSend: AssistantAfterSend;
  readonly label: string;
  readonly description: string;
}> = [
  {
    afterSend: "close",
    label: "Close the panel",
    description: "The agent works in the background.",
  },
  {
    afterSend: "stay",
    label: "Show the reply in the panel",
    description: "Reply from the panel, or tap the arrow on top to open the thread.",
  },
  { afterSend: "openThread", label: "Open the thread", description: "Continues in the app." },
];

const GLOW_LABELS: Record<`${AssistantGlowSeconds}`, string> = {
  "0": "Off",
  "3": "3 seconds",
  "5": "5 seconds",
  "10": "10 seconds",
  null: "Until the panel closes",
};

// Android 13 split photo access out of storage access.
const PHOTO_PERMISSION =
  Platform.OS === "android" && Platform.Version >= 33
    ? PermissionsAndroid.PERMISSIONS.READ_MEDIA_IMAGES
    : PermissionsAndroid.PERMISSIONS.READ_EXTERNAL_STORAGE;

/**
 * Fork: the Android assistant panel and auto-read threads. Every value is local to this phone.
 * Voice and speed settings live in Settings → Voice.
 */
export function SettingsAssistantRouteScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const voice = useVoicePreferences();
  const updateVoice = useUpdateVoicePreferences();
  const readAloudSettings = useReadAloudSettings();
  // Turning a pill on asks for its access first; a refusal keeps it off.
  const setWithPermission = async (
    key: "assistantRecentPhoto" | "assistantLocation",
    value: boolean,
    permission: Permission,
    access: string,
  ) => {
    if (!value) return updateVoice({ [key]: false });
    const result = await PermissionsAndroid.request(permission);
    if (result === PermissionsAndroid.RESULTS.GRANTED) return updateVoice({ [key]: true });
    Dialog.alert(
      `No ${access} access`,
      `Allow ${access} access for T3 Code in Android settings to use this pill.`,
    );
  };
  const chosenProject = useProject(
    voice.assistantProject
      ? {
          environmentId: voice.assistantProject.environmentId,
          projectId: ProjectId.make(voice.assistantProject.projectId),
        }
      : null,
  );

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      {Platform.OS === "android" ? (
        <>
          <NativeStackScreenOptions options={{ headerShown: false }} />
          <AppBar embedded title="Assistant" onBack={() => navigation.goBack()} />
        </>
      ) : null}
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {assistantNative ? (
          <>
            <SettingsSection title="Android assistant">
              <SettingsActionRow
                icon="gearshape"
                label="Choose the digital assistant"
                description="Pick T3 Code, and turn on screen text and screenshots there."
                onPress={() => assistantNative?.openAssistantSettings()}
              />
            </SettingsSection>
            <SettingsSection title="The panel sends to">
              {TARGET_OPTIONS.map((option, index) => (
                <SettingsChoiceRow
                  key={option.target}
                  label={option.label}
                  description={option.description}
                  selected={voice.assistantTarget === option.target}
                  separated={index > 0}
                  onPress={() => updateVoice({ assistantTarget: option.target })}
                />
              ))}
            </SettingsSection>
            <SettingsSection title="The panel opens with">
              {INPUT_OPTIONS.map((option, index) => (
                <SettingsChoiceRow
                  key={option.mode}
                  label={option.label}
                  description={option.description}
                  selected={voice.assistantInput === option.mode}
                  separated={index > 0}
                  onPress={() => updateVoice({ assistantInput: option.mode })}
                />
              ))}
            </SettingsSection>
            <SettingsSection title="Panel">
              <SettingsSwitchRow
                label="Start the thread after speaking"
                subtitle="Skips the Start thread tap when the speech dialog returns text."
                value={voice.assistantSendAfterVoice}
                onValueChange={(value) => updateVoice({ assistantSendAfterVoice: value })}
              />
              <SettingsSwitchRow
                label="Attach the screenshot"
                value={voice.assistantAttachScreenshot}
                onValueChange={(value) => updateVoice({ assistantAttachScreenshot: value })}
              />
              <SettingsSwitchRow
                label="Attach the screen text"
                value={voice.assistantAttachScreenText}
                onValueChange={(value) => updateVoice({ assistantAttachScreenText: value })}
              />
              <SettingsSwitchRow
                label="Whole page in Chrome"
                subtitle="On a Chrome page, the screen text holds the whole page, not only what is on screen."
                value={voice.assistantFullPageText}
                onValueChange={(value) => updateVoice({ assistantFullPageText: value })}
              />
              <SettingsSwitchRow
                label="Read the first reply aloud"
                subtitle="The panel stays open until it reads the agent's reply aloud."
                value={voice.assistantSpeakFirstReply}
                onValueChange={(value) => updateVoice({ assistantSpeakFirstReply: value })}
              />
            </SettingsSection>
            <SettingsSection title="After sending">
              {AFTER_SEND_OPTIONS.map((option, index) => (
                <SettingsChoiceRow
                  key={option.afterSend}
                  label={option.label}
                  description={option.description}
                  selected={voice.assistantAfterSend === option.afterSend}
                  separated={index > 0}
                  onPress={() => updateVoice({ assistantAfterSend: option.afterSend })}
                />
              ))}
            </SettingsSection>
            <SettingsSection
              title="Edge glow"
              footer="The panel marks the screen with a glow along its edges instead of dimming it."
            >
              {ASSISTANT_GLOW_SECONDS.map((seconds, index) => (
                <SettingsChoiceRow
                  key={`${seconds}`}
                  label={GLOW_LABELS[`${seconds}`]}
                  selected={voice.assistantGlowSeconds === seconds}
                  separated={index > 0}
                  onPress={() => updateVoice({ assistantGlowSeconds: seconds })}
                />
              ))}
            </SettingsSection>
            <SettingsSection
              title="Context pills"
              footer="These pills wait for a tap before they go along. Revoke the access in Android settings."
            >
              <SettingsSwitchRow
                label="Recent photo"
                subtitle="Offers the newest photo from the last 15 minutes. Asks for photo access."
                value={voice.assistantRecentPhoto}
                onValueChange={(value) =>
                  void setWithPermission("assistantRecentPhoto", value, PHOTO_PERMISSION, "photo")
                }
              />
              <SettingsSwitchRow
                label="Location"
                subtitle="Offers the place the phone last knew. Asks for approximate location."
                value={voice.assistantLocation}
                onValueChange={(value) =>
                  void setWithPermission(
                    "assistantLocation",
                    value,
                    PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
                    "location",
                  )
                }
              />
            </SettingsSection>
            <SettingsSection title="New threads">
              <SettingsRow
                icon="folder"
                label="Project"
                value={chosenProject?.title ?? "Last new thread project"}
                target="SettingsAssistantProject"
              />
            </SettingsSection>
          </>
        ) : null}

        <SettingsSection title="Read aloud">
          <SettingsRow
            icon="speaker.wave.2"
            label="Voice and speed"
            value={
              readAloudSettings.provider === "off"
                ? "Off"
                : `${READ_ALOUD_LABELS[readAloudSettings.provider]} · ${readAloudSettings.speed}×`
            }
            target="SettingsVoice"
          />
          {voice.readAloudThreads.length > 0 ? (
            <SettingsActionRow
              label="Stop reading threads aloud"
              description={`${voice.readAloudThreads.length} ${voice.readAloudThreads.length === 1 ? "thread reads" : "threads read"} new replies aloud.`}
              onPress={() => updateVoice({ readAloudThreads: [] })}
            />
          ) : null}
        </SettingsSection>
        <Text className="px-2 text-sm text-foreground-muted">
          {readAloudSettings.provider === "off"
            ? "Turn on Read aloud in Voice to show the button on replies. Hold a reply's read-aloud button to read every new reply of that thread. Replies are read only while the app or the assistant panel is on screen."
            : "Hold a reply's read-aloud button to read every new reply of that thread. Replies are read only while the app or the assistant panel is on screen."}
        </Text>
      </ScrollView>
    </View>
  );
}
