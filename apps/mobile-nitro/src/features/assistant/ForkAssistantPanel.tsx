import { RegistryContext, useAtomMount, useAtomValue } from "@effect/atom-react";
import {
  resolveAssistantProject,
  sharedTextLabel,
} from "@t3tools/client-runtime/state/fork-assistant";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AssistantPanelState } from "app-t3assistant";
import { msg } from "gt-i18n";
import {
  renderRoot,
  Text,
  TextInput,
  type TextInputRef,
  View,
  ViewController,
} from "nitro-ui-renderer";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import * as Atom from "effect/reactivity/Atom";

import { useMessages } from "../../i18n/messages.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { workspaceConnections } from "../../state/threadList.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable, useTouchStart } from "../../ui/Pressable.tsx";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { problemText } from "../upNext/forkUpNextSend.ts";
import {
  assistantPanelAtom,
  assistantSettingsAtom,
  t3Assistant,
  unsentText,
  watchNewThreads,
} from "./forkAssistant.ts";
import {
  type AssistantMessage,
  type AssistantOutcome,
  type AssistantTarget,
  continueInApp,
  projectRefsAtom,
  sendAssistantMessage,
  takesMessages,
} from "./forkAssistantSend.ts";
import { ForkAssistantTargetPicker } from "./ForkAssistantTargetPicker.tsx";
import { type AssistantVoice, useAssistantVoice } from "./forkAssistantVoice.ts";
import { useAssistantTheme } from "./useAssistantTheme.ts";

const FILL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;
const BUTTON_SIZE = 44;
const NO_REFS = Atom.make(null).pipe(Atom.keepAlive);

/** Fork: draws the panel once; later presses show the same view with new content. */
export function renderAssistantPanel(): ViewController {
  void watchNewThreads();
  const controller = new ViewController();
  renderRoot(
    <RegistryContext.Provider value={appAtomRegistry}>
      <PanelRoot />
    </RegistryContext.Provider>,
    controller,
  );
  return controller;
}

function PanelRoot() {
  const panel = useAtomValue(assistantPanelAtom);
  const backdrop = useTouchStart(() => t3Assistant().closePanel());
  if (panel === null || !panel.isOpen) return null;
  return (
    <View layout={{ flex: 1, justifyContent: "flex-end" }}>
      <View layout={FILL} gestureRecognizers={backdrop} />
      <Panel key={panel.id} panel={panel} />
    </View>
  );
}

type PickedPlace = {
  readonly type: AssistantTarget["type"];
  readonly environmentId: EnvironmentId;
  readonly id: string;
};

/**
 * The place the owner picked, else a new thread in the project of the last one. A picked place that
 * is gone leaves none, because another one is not what the owner chose.
 */
function useTarget() {
  const [picked, setPicked] = useState<PickedPlace | null>(null);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const last = useAtomValue(preferencesAtom, (preferences) => preferences.lastThreadProject);
  const lastNew = useAtomValue(assistantSettingsAtom, (settings) => settings.lastProject);
  const shells = useAtomValue(environmentThreadShells.visibleThreadShellsAtom);
  const threads = shells.filter(takesMessages);
  const readTarget = (): AssistantTarget | null => {
    if (picked === null) {
      const project = resolveAssistantProject({
        projects,
        // The app also counts the last thread that was opened.
        recent: [lastNew, last],
        scratchWorkspaceRoot: (environmentId) =>
          appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))
            ?.scratchWorkspaceRoot,
      });
      return project === null ? null : { type: "project", project };
    }
    const isPicked = (entry: { readonly environmentId: EnvironmentId; readonly id: string }) =>
      entry.environmentId === picked.environmentId && entry.id === picked.id;
    if (picked.type === "thread") {
      const thread = threads.find(isPicked);
      return thread === undefined ? null : { type: "thread", thread };
    }
    const project = projects.find(isPicked);
    return project === undefined ? null : { type: "project", project };
  };
  const target = readTarget();
  const pick = (next: AssistantTarget) => {
    const { environmentId, id } = next.type === "thread" ? next.thread : next.project;
    setPicked({ type: next.type, environmentId, id });
  };
  return { target, isGone: picked !== null && target === null, pick, projects, threads };
}

function Panel(props: { readonly panel: AssistantPanelState }) {
  const { panel } = props;
  const theme = useAssistantTheme();
  const m = useMessages();
  const size = useTextRoles();
  const settings = useAtomValue(assistantSettingsAtom);
  const { target, isGone, pick, projects, threads } = useTarget();
  const environments = useAtomValue(workspaceConnections.environmentsAtom);
  const [picking, setPicking] = useState(false);
  const [text, setText] = useState(unsentText.read);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState<Kept | null>(null);
  const input = useRef<TextInputRef>(null);
  useAtomMount(target?.type === "project" ? projectRefsAtom(target.project) : NO_REFS);

  const environmentLabel = (environmentId: EnvironmentId) =>
    environments.find((each) => each.environmentId === environmentId)?.environmentLabel ?? "";
  const targetEnvironment =
    target === null
      ? null
      : target.type === "thread"
        ? target.thread.environmentId
        : target.project.environmentId;
  const offline =
    targetEnvironment !== null &&
    environments.find((each) => each.environmentId === targetEnvironment)?.connectionState !==
      "connected";

  const pills = [
    ...(panel.sharedText === ""
      ? []
      : [{ id: "sharedText", icon: "text.alignleft", label: sharedTextLabel(panel.sharedText) }]),
    ...(panel.hasSharedImage
      ? [{ id: "sharedImage", icon: "photo", label: m(msg("Shared image")) }]
      : []),
    ...(panel.hasScreenshot
      ? [{ id: "screenshot", icon: "photo", label: m(msg("Screenshot")) }]
      : []),
    ...(panel.screenText === ""
      ? []
      : [{ id: "screenText", icon: "text.alignleft", label: m(msg("Text on the screen")) }]),
  ];
  const attached = (id: string) => !left.has(id) && pills.some((pill) => pill.id === id);
  const readMessage = (): AssistantMessage => ({
    typed: unsentText.read(),
    panel,
    screenshot: attached("screenshot"),
    screenText: attached("screenText"),
    sharedText: attached("sharedText"),
    sharedImage: attached("sharedImage"),
  });

  const isOpen = () => {
    const now = appAtomRegistry.get(assistantPanelAtom);
    return now?.isOpen === true && now.id === panel.id;
  };
  const changeText = (next: string) => {
    unsentText.write(next);
    setText(next);
    setError(null);
  };
  const voice = useAssistantVoice({
    label: m(msg("Assistant panel")),
    commit: (next) => {
      changeText(next);
      input.current?.setText(next);
    },
    isOpen,
  });
  const listening = voice.isActive;
  const canSend =
    target !== null &&
    !busy &&
    !listening &&
    (text.trim() !== "" || pills.some((pill) => !left.has(pill.id)));

  /** One message at a time. It takes the text, so a panel that opens meanwhile cannot send it too. */
  const run = async (
    work: (target: AssistantTarget, message: AssistantMessage) => Promise<string | null>,
  ) => {
    if (target === null || busy) return;
    setBusy(true);
    setError(null);
    const message = readMessage();
    const claimed = unsentText.claim();
    const failure = await work(target, message);
    if (failure === null) return;
    unsentText.putBack(claimed);
    setBusy(false);
    setError(failure);
  };
  const openThere = (openThread: () => void) => {
    if (t3Assistant().openMainWindow()) openThread();
  };
  const send = () =>
    run(async (to, message) => {
      const outcome = await sendAssistantMessage(to, message);
      if (outcome.type === "failed") return outcome.reason;
      // The owner closed the panel or locked the phone meanwhile, so nothing opens.
      if (!isOpen()) return null;
      if (outcome.type === "kept") setKept(outcome);
      else if (settings.afterSending === "openThread") openThere(outcome.openThread);
      else t3Assistant().closePanel();
      return null;
    });
  const continueThere = () => run(continueInApp);

  const { foreground, placeholder, primary } = theme;
  useEffect(
    () => t3Assistant().setFieldColors(foreground, placeholder, primary),
    [foreground, placeholder, primary],
  );

  // A share comes from another app, so it never turns on the microphone by itself.
  const wantsVoice = settings.startWithVoice && !panel.isShare;
  const start = useEffectEvent(() => {
    if (!wantsVoice) input.current?.focus();
  });
  useEffect(() => start(), []);
  const voiceStarted = useRef(false);
  const startVoice = useEffectEvent(() => {
    if (!wantsVoice || voiceStarted.current || text !== "") return;
    voiceStarted.current = true;
    void voice.start();
  });
  useEffect(() => {
    if (voice.isAvailable) startVoice();
  }, [voice.isAvailable]);
  const sendSpoken = useEffectEvent(() => {
    if (voice.takeSend()) void send();
  });
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- The voice session, outside React, says when the spoken text is in the field.
    if (voice.sendReady) sendSpoken();
  }, [voice.sendReady]);

  const problem =
    error ??
    (isGone ? m(msg("This place is gone. Choose another one.")) : null) ??
    voice.error ??
    (panel.sharedImageFailed ? m(msg("The shared image could not be read.")) : null);

  if (kept !== null) return <KeptNotice kept={kept} onOpen={() => openThere(kept.openThread)} />;

  return (
    <View
      layout={{
        width: "100%",
        maxWidth: 640,
        alignSelf: "center",
        padding: 8,
        // The picker takes the height that the keyboard leaves, and scrolls inside.
        ...(picking ? { flex: 1, maxHeight: 520 } : {}),
      }}
    >
      <View
        layout={{
          padding: 12,
          gap: 10,
          ...(picking ? { flex: 1 } : {}),
          borderWidth: 1,
        }}
        style={{
          background: theme.sheetSolid,
          cornerRadius: 28,
          borderColor: theme.border,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Pressable
            onPress={() => setPicking((open) => !open)}
            disabled={busy || listening}
            layout={{
              flex: 1,
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              minHeight: 48,
              paddingLeft: 10,
              paddingRight: 10,
            }}
            style={{ cornerRadius: rem(1) }}
          >
            <Icon
              name={target?.type === "thread" ? "text.bubble" : "square.and.pencil"}
              size={20}
              color={theme.icon}
            />
            <View layout={{ flex: 1, gap: 1 }}>
              <Text
                fontSize={size("body")}
                fontWeight="medium"
                color={theme.foreground}
                numberOfLines={1}
              >
                {target === null
                  ? isGone
                    ? m(msg("Choose where to send"))
                    : m(msg("No project yet"))
                  : target.type === "thread"
                    ? target.thread.title.trim() || m(msg("Untitled thread"))
                    : target.project.title}
              </Text>
              <Text fontSize={size("footnote")} color={theme.muted} numberOfLines={1}>
                {[
                  target === null
                    ? isGone
                      ? ""
                      : m(msg("Connect an environment first"))
                    : target.type === "thread"
                      ? m(msg("Thread"))
                      : m(msg("New thread")),
                  environments.length > 1 && targetEnvironment !== null
                    ? environmentLabel(targetEnvironment)
                    : "",
                  !offline
                    ? ""
                    : target?.type === "thread"
                      ? m(msg("not connected"))
                      : m(msg("sends when connected")),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
            <Icon name="chevron.down" size={16} color={theme.iconMuted} />
          </Pressable>
          <IconButton
            icon="arrow.up.right"
            title={m(msg("Continue in the app"))}
            disabled={target === null || busy || listening}
            onPress={() => void continueThere()}
          />
          <IconButton
            icon="xmark"
            title={m(msg("Close"))}
            onPress={() => t3Assistant().closePanel()}
          />
        </View>
        {picking ? (
          <ForkAssistantTargetPicker
            target={target}
            threads={threads}
            projects={projects}
            environmentLabel={environmentLabel}
            showsEnvironment={environments.length > 1}
            onPick={(next) => {
              pick(next);
              setError(null);
              setPicking(false);
            }}
          />
        ) : (
          <>
            {pills.length === 0 ? null : (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {pills.map((pill) => (
                  <ContextPill
                    key={pill.id}
                    icon={pill.icon}
                    label={pill.label}
                    attached={!left.has(pill.id)}
                    onPress={() =>
                      setLeft((current) => {
                        const next = new Set(current);
                        if (!next.delete(pill.id)) next.add(pill.id);
                        return next;
                      })
                    }
                  />
                ))}
              </View>
            )}
            {problem === null ? null : (
              <Text
                fontSize={size("footnote")}
                color={theme.danger}
                numberOfLines={0}
                layout={{ paddingLeft: 10, paddingRight: 10 }}
              >
                {problem}
              </Text>
            )}
            <View
              style={{
                background: theme.inputBackground,
                borderColor: theme.inputBorder,
                cornerRadius: 26,
              }}
              layout={{
                flexDirection: "row",
                alignItems: "flex-end",
                padding: 4,
                gap: 4,
                borderWidth: 1,
              }}
            >
              {/* Stays while listening, because it holds the text and the caret. */}
              <TextInput
                ref={input}
                multiline
                defaultValue={text}
                placeholder={m(msg("Ask anything"))}
                fontSize={size("body")}
                isUserInteractionEnabled={!listening && !busy}
                onTextChanged={(change) => changeText(change.text)}
                layout={{
                  flex: 1,
                  height: undefined,
                  minHeight: BUTTON_SIZE,
                  maxHeight: 160,
                  paddingLeft: 12,
                  paddingRight: 4,
                  paddingTop: 11,
                  paddingBottom: 11,
                }}
              />
              <VoiceControls voice={voice} sendAfter={settings.sendAfterSpeaking} busy={busy} />
              {listening ? null : (
                <SendButton
                  busy={busy}
                  enabled={canSend}
                  title={m(msg("Send"))}
                  onPress={() => void send()}
                />
              )}
            </View>
          </>
        )}
      </View>
    </View>
  );
}

type Kept = Extract<AssistantOutcome, { readonly type: "kept" }>;

/** The message did not arrive, and waits in the composer of its thread. */
function KeptNotice(props: { readonly kept: Kept; readonly onOpen: () => void }) {
  const theme = useAssistantTheme();
  const m = useMessages();
  const size = useTextRoles();
  const { heading, hint } = problemText(props.kept.problem);
  return (
    <View layout={{ width: "100%", maxWidth: 640, alignSelf: "center", padding: 8 }}>
      <View
        layout={{ padding: 20, gap: 12, borderWidth: 1 }}
        style={{ background: theme.sheetSolid, cornerRadius: 28, borderColor: theme.border }}
      >
        <Text fontSize={size("headline")} fontWeight="medium" color={theme.foreground}>
          {heading}
        </Text>
        <Text fontSize={size("body")} color={theme.secondary} numberOfLines={0}>
          {[hint, m(msg("It waits in the thread’s composer. Send it there."))]
            .filter(Boolean)
            .join(" ")}
        </Text>
        <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <TextButton label={m(msg("Close"))} onPress={() => t3Assistant().closePanel()} />
          <TextButton label={m(msg("Open thread"))} primary onPress={props.onOpen} />
        </View>
      </View>
    </View>
  );
}

/** `Button` in the panel's own theme. */
function TextButton(props: {
  readonly label: string;
  readonly primary?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useAssistantTheme();
  const size = useTextRoles();
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        minHeight: BUTTON_SIZE,
        paddingLeft: 20,
        paddingRight: 20,
        alignItems: "center",
        justifyContent: "center",
      }}
      style={{
        cornerRadius: BUTTON_SIZE / 2,
        background: props.primary === true ? theme.primary : theme.secondaryButton,
      }}
    >
      <Text
        fontSize={size("body")}
        fontWeight="medium"
        color={props.primary === true ? theme.primaryForeground : theme.secondaryButtonForeground}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function IconButton(props: {
  readonly icon: string;
  readonly title: string;
  readonly color?: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useAssistantTheme();
  return (
    <Pressable
      accessibilityTitle={props.title}
      onPress={props.onPress}
      disabled={props.disabled === true}
      layout={{
        width: BUTTON_SIZE,
        height: BUTTON_SIZE,
        alignItems: "center",
        justifyContent: "center",
      }}
      style={{ cornerRadius: BUTTON_SIZE / 2, opacity: props.disabled === true ? 0.4 : 1 }}
    >
      <Icon name={props.icon} size={20} color={props.color ?? theme.icon} />
    </Pressable>
  );
}

function ContextPill(props: {
  readonly icon: string;
  readonly label: string;
  readonly attached: boolean;
  readonly onPress: () => void;
}) {
  const theme = useAssistantTheme();
  const m = useMessages();
  const size = useTextRoles();
  const color = props.attached ? theme.foreground : theme.muted;
  return (
    <Pressable
      accessibilityTitle={props.attached ? m(msg("Attached")) : m(msg("Left out"))}
      onPress={props.onPress}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 40,
        paddingLeft: 12,
        paddingRight: 12,
        borderWidth: 1,
      }}
      style={{
        cornerRadius: 20,
        borderColor: props.attached ? theme.border : theme.borderSubtle,
        ...(props.attached ? { background: theme.subtleStrong } : {}),
      }}
    >
      <Icon name={props.attached ? props.icon : "plus"} size={16} color={color} />
      <Text fontSize={size("footnote")} color={color} numberOfLines={1}>
        {props.label}
      </Text>
      {props.attached ? <Icon name="xmark" size={12} color={theme.iconMuted} /> : null}
    </Pressable>
  );
}

const LEVEL_BARS = 14;

function VoiceControls(props: {
  readonly voice: AssistantVoice;
  readonly sendAfter: boolean;
  readonly busy: boolean;
}) {
  const theme = useAssistantTheme();
  const m = useMessages();
  const { voice } = props;
  if (!voice.isActive) {
    return voice.isAvailable ? (
      <IconButton
        icon="mic"
        title={m(msg("Speak"))}
        disabled={props.busy}
        onPress={() => void voice.start()}
      />
    ) : null;
  }
  return (
    <>
      {voice.isRecording ? (
        <View
          isUserInteractionEnabled={false}
          layout={{
            height: BUTTON_SIZE,
            width: LEVEL_BARS * 5,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          {voice.levels.slice(-LEVEL_BARS).map((level, index) => (
            <View
              // Bars are positional: index is the slot, its height the level shifting through it.
              // oxlint-disable-next-line react/no-array-index-key
              key={index}
              layout={{ width: 3, height: 3 + level * 21 }}
              style={{ background: theme.secondary, cornerRadius: 1.5 }}
            />
          ))}
        </View>
      ) : (
        <View layout={{ height: BUTTON_SIZE, justifyContent: "center" }}>
          <ActivityIndicator layout={{ width: 20, height: 20 }} />
        </View>
      )}
      <IconButton icon="xmark" title={m(msg("Cancel"))} onPress={voice.cancel} />
      <SendButton
        busy={false}
        enabled={voice.isRecording}
        icon={props.sendAfter ? "arrow.up" : "checkmark"}
        title={props.sendAfter ? m(msg("Send")) : m(msg("Done"))}
        onPress={() => voice.finish(props.sendAfter)}
      />
    </>
  );
}

function SendButton(props: {
  readonly busy: boolean;
  readonly enabled: boolean;
  readonly icon?: string;
  readonly title: string;
  readonly onPress: () => void;
}) {
  const theme = useAssistantTheme();
  return (
    <Pressable
      accessibilityTitle={props.title}
      onPress={props.onPress}
      disabled={!props.enabled}
      layout={{
        width: BUTTON_SIZE,
        height: BUTTON_SIZE,
        alignItems: "center",
        justifyContent: "center",
      }}
      style={{
        cornerRadius: BUTTON_SIZE / 2,
        background: props.enabled ? theme.prominentAction : theme.composerSendDisabled,
      }}
    >
      {props.busy ? (
        <ActivityIndicator layout={{ width: 20, height: 20 }} />
      ) : (
        <Icon
          name={props.icon ?? "arrow.up"}
          size={20}
          color={props.enabled ? theme.prominentActionForeground : theme.muted}
        />
      )}
    </Pressable>
  );
}
