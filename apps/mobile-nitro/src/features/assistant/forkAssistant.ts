import { createUnsentText } from "@t3tools/client-runtime/state/fork-unsent-text";
import { T3Assistant, type AssistantPanelState } from "app-t3assistant";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "nitro-ui-core";
import type { ViewController } from "nitro-ui-renderer";

import { whenLaunchSettled } from "../../platform/startupTrace.ts";
import { appAtomRegistry } from "../../state/registry.ts";

/**
 * Fork: the Android assistant panel. This module only listens; the panel's screens load with
 * the first press.
 */
let instance: T3Assistant | undefined;

export function t3Assistant(): T3Assistant {
  instance ??= new T3Assistant();
  return instance;
}

const AssistantSettings = Schema.Struct({
  /** The native side reads these two before the app starts. */
  screenshot: Schema.Boolean,
  screenText: Schema.Boolean,
  startWithVoice: Schema.Boolean,
  sendAfterSpeaking: Schema.Boolean,
  afterSending: Schema.Literals(["close", "openThread"]),
  /** Where this phone started its last new thread, in the app or here. */
  lastProject: Schema.optionalKey(
    Schema.Struct({ environmentId: Schema.String, projectId: Schema.String }),
  ),
});
export type AssistantSettings = typeof AssistantSettings.Type;

const DEFAULT_SETTINGS: AssistantSettings = {
  screenshot: true,
  screenText: true,
  startWithVoice: false,
  sendAfterSpeaking: false,
  afterSending: "close",
};
const decodeSettings = Schema.decodeUnknownOption(Schema.fromJsonString(AssistantSettings));

const savedSettingsAtom = Atom.make<AssistantSettings | null>(null).pipe(Atom.keepAlive);

export const assistantSettingsAtom = Atom.make(
  (get) =>
    get(savedSettingsAtom) ??
    Option.getOrElse(decodeSettings(t3Assistant().readSettings()), () => DEFAULT_SETTINGS),
).pipe(Atom.keepAlive, Atom.withLabel("fork:assistant-settings"));

export function saveAssistantSettings(patch: Partial<AssistantSettings>): void {
  const next = { ...appAtomRegistry.get(assistantSettingsAtom), ...patch };
  t3Assistant().writeSettings(JSON.stringify(next));
  appAtomRegistry.set(savedSettingsAtom, next);
}

export const assistantPanelAtom = Atom.make<AssistantPanelState | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:assistant-panel"),
);

/** What the owner wrote and did not send yet. */
export const unsentText = createUnsentText();

let controller: Promise<ViewController> | undefined;

/** Called once per start of the app, also when the assistant button started it. */
export function installForkAssistant(): void {
  if (Platform.OS !== "android") return;
  const native = t3Assistant();
  native.setListener((state) => {
    const before = appAtomRegistry.get(assistantPanelAtom);
    if (!state.isOpen) {
      if (before?.isOpen === true) unsentText.close();
      appAtomRegistry.set(assistantPanelAtom, state);
      return;
    }
    if (before?.isOpen !== true || before.id !== state.id) unsentText.open(state.isShare);
    appAtomRegistry.set(assistantPanelAtom, state);
    controller ??= import("./ForkAssistantPanel.tsx").then(({ renderAssistantPanel }) =>
      renderAssistantPanel(),
    );
    // A panel that already shows this view ignores the call.
    void controller.then((view) => native.showPanel(view));
  });
  void whenLaunchSettled().then(() => {
    // A file too many can wait for the next start.
    void native.removeLeftFiles().catch(() => undefined);
    return watchNewThreads();
  });
}

let isWatching = false;

/** Remembers where this phone starts threads. Each one passes the outbox, from the app and from here. */
export async function watchNewThreads(): Promise<void> {
  if (isWatching) return;
  isWatching = true;
  const { threadOutboxAtom } = await import("../../state/threadOutbox.ts");
  let count = 0;
  appAtomRegistry.subscribe(threadOutboxAtom, (chats) => {
    const added = chats.length > count;
    count = chats.length;
    const newest = chats.at(-1);
    if (!added || newest === undefined) return;
    const { environmentId, projectId } = newest;
    saveAssistantSettings({ lastProject: { environmentId, projectId } });
  });
}
