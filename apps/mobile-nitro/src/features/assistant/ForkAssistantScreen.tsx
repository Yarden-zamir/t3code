import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { useEffect, useState } from "react";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ChoiceMenuRow, Note, SettingsPage, ToggleRow } from "../settings/controls.tsx";
import { assistantSettingsAtom, saveAssistantSettings, t3Assistant } from "./forkAssistant.ts";

const hasAssistant = () => Platform.OS === "android" && t3Assistant().isSupported();

const AFTER_SENDING = [
  { id: "close", title: msg("Close the panel") },
  { id: "openThread", title: msg("Open the thread") },
] as const;

/** Fork: Settings > Assistant. */
export function ForkAssistantScreen() {
  return hasAssistant() ? <AssistantSettingsPage /> : null;
}

function AssistantSettingsPage() {
  const m = useMessages();
  const settings = useAtomValue(assistantSettingsAtom);
  const [chosen, setChosen] = useState(() => t3Assistant().isAssistant());
  // The choice is made on a page of Android, so it can differ when the owner comes back.
  useEffect(
    () =>
      onAppStateChange((state) => {
        if (state === "active") setChosen(t3Assistant().isAssistant());
      }),
    [],
  );
  return (
    <SettingsPage>
      <GroupedSection
        footer={m(
          msg(
            "The assistant button or gesture of the phone opens a panel over the app in front. Choose this app as the digital assistant app.",
          ),
        )}
      >
        <GroupedRow
          icon="sparkles"
          title={m(msg("Digital assistant app"))}
          detail={chosen ? m(msg("This app")) : m(msg("Another app"))}
          chevron
          onPress={() => t3Assistant().openAssistantChoice()}
        />
      </GroupedSection>
      <GroupedSection
        title={m(msg("Attach by itself"))}
        footer={m(
          msg(
            "Only for the app in front, and only until the panel closes. Passwords are left out. Nothing is sent before you send it.",
          ),
        )}
      >
        <ToggleRow
          title={m(msg("Screenshot"))}
          value={settings.screenshot}
          onChange={(screenshot) => saveAssistantSettings({ screenshot })}
        />
        <ToggleRow
          title={m(msg("Text on the screen"))}
          value={settings.screenText}
          onChange={(screenText) => saveAssistantSettings({ screenText })}
        />
      </GroupedSection>
      <GroupedSection title={m(msg("Voice"))}>
        <ToggleRow
          title={m(msg("Start with voice"))}
          description={m(msg("Listen as soon as the panel opens."))}
          value={settings.startWithVoice}
          onChange={(startWithVoice) => saveAssistantSettings({ startWithVoice })}
        />
        <ToggleRow
          title={m(msg("Send right after speaking"))}
          value={settings.sendAfterSpeaking}
          onChange={(sendAfterSpeaking) => saveAssistantSettings({ sendAfterSpeaking })}
        />
      </GroupedSection>
      <GroupedSection>
        <ChoiceMenuRow
          label={m(msg("After sending"))}
          options={AFTER_SENDING}
          selected={settings.afterSending}
          onSelect={(afterSending) => saveAssistantSettings({ afterSending })}
        />
      </GroupedSection>
      <Note>
        {m(
          msg(
            "“Ask T3 Code” in the Android share sheet opens the same panel with a text or an image.",
          ),
        )}
      </Note>
    </SettingsPage>
  );
}

/** Fork: the Assistant row of the settings list, on phones that can open the panel. */
export function forkAssistantRow<Open>(m: MessageResolver, open: Open) {
  if (!hasAssistant()) return [];
  return [
    {
      id: "assistant",
      icon: "sparkles",
      title: m(msg("Assistant")),
      terms: [
        msg({ context: "settings search keyword" })`assistant button`,
        msg({ context: "settings search keyword" })`digital assistant`,
        msg({ context: "settings search keyword" })`panel`,
        msg({ context: "settings search keyword" })`screenshot`,
        msg({ context: "settings search keyword" })`share sheet`,
      ],
      open,
    },
  ];
}
