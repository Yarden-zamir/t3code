import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadRuleRowStatus } from "@t3tools/client-runtime/fork/threadRules";
import {
  upNextThread,
  type UpNextOpenThread,
  type UpNextSnapshot,
} from "@t3tools/client-runtime/fork/upNextState";
import {
  resolveThreadListSnoozePresets,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-list";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GestureRecognizerState, PanGestureRecognizer, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { goBackInActiveStack } from "../../navigation/rootNavigation.ts";
import { composerDraftsAtom, isEmptyComposerDraft } from "../../state/composerDrafts.ts";
import {
  environmentOperateScopesAtom,
  threadListEnvironmentsAtom,
  useThreadListNow,
} from "../../state/threadList.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { GlassSurface } from "../../ui/GlassSurface.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import { chooseCustomSnooze, settleThread, snoozeThread } from "../home/threadListActions.ts";
import { sendAndGoOn } from "./forkUpNextSend.ts";
import { upNext, upNextAtom } from "./forkUpNextState.ts";

const HEIGHT = 44;
const SWIPE_DISTANCE = 48;
const PILL_LAYOUT = {
  height: HEIGHT,
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 6,
  paddingLeft: 14,
  paddingRight: 14,
};

/** A swipe to the left on the line itself. It starts inside the screen, so Back keeps the edges. */
function useSwipeLeft(onSwipe: () => void) {
  const latest = useRef(onSwipe);
  useLayoutEffect(() => {
    latest.current = onSwipe;
  });
  return useMemo(() => {
    const pan = new PanGestureRecognizer();
    pan.minimumNumberOfTouches = 1;
    pan.maximumNumberOfTouches = 1;
    pan.gestureRecognizerShouldBegin = (recognizer, view) => {
      const { x, y } = recognizer.velocity(view);
      return x < 0 && Math.abs(x) > Math.abs(y);
    };
    pan.onPan = (recognizer, view) => {
      if (recognizer.state !== GestureRecognizerState.Ended) return;
      if (recognizer.translation(view).x < -SWIPE_DISTANCE) latest.current();
    };
    return [pan];
  }, []);
}

/** Goes on after the open thread was settled or snoozed. After the last one the list shows. */
function leaveParked(snapshot: UpNextSnapshot, key: string): void {
  if (upNextThread(snapshot) === null) goBackInActiveStack();
  else upNext.goOn({ kind: "parked", keys: new Set([key]) });
}

function Pill(props: {
  readonly icon: string;
  readonly label: string;
  readonly onPress?: () => void;
  readonly children?: ReactNode;
}) {
  const theme = useTheme();
  const content = (
    <GlassSurface cornerRadius={HEIGHT / 2} interactive layout={PILL_LAYOUT}>
      <Icon name={props.icon} size={14} color={theme.foreground} />
      <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
        {props.label}
      </Text>
      {props.children}
    </GlassSurface>
  );
  if (props.onPress === undefined) return content;
  return (
    <Pressable onPress={props.onPress} accessibilityTitle={props.label}>
      {content}
    </Pressable>
  );
}

/** "Done" settles the open thread and "Later" snoozes it. Both go on and can be undone. */
function Decide(props: { readonly snapshot: UpNextSnapshot; readonly open: UpNextOpenThread }) {
  const { snapshot, open } = props;
  const m = useMessages();
  const { environmentId } = open.thread;
  const environments = useAtomValue(threadListEnvironmentsAtom);
  const isDenied = useAtomValue(
    environmentOperateScopesAtom,
    (scopes) => scopes.get(environmentId)?.denied === true,
  );
  const thread: EnvironmentThreadShell | null = useAtomValue(
    environmentThreadShells.quietThreadShellAtom({ environmentId, threadId: open.thread.id }),
  );
  const now = useThreadListNow(thread === null ? [] : [thread]);
  if (thread === null || isDenied) return null;
  const isBusy = ["working", "waiting"].includes(threadRuleRowStatus(thread));
  const isParked = thread.settledOverride === "settled" || thread.archivedAt !== null;
  if (isBusy || isParked) return null;
  const canSettle =
    open.waitsFor === null && environments.settlementEnvironmentIds.has(environmentId);
  // The transcript can know an approval that the list of threads does not show yet.
  const mayWait = open.waitsFor !== "approval" && open.waitsFor !== "guest";
  const presets = resolveThreadListSnoozePresets(
    {
      secondary:
        mayWait &&
        environments.snoozeEnvironmentIds.has(environmentId) &&
        canSnooze(thread, { now })
          ? "snooze"
          : null,
      now,
      presets: environments.snoozePresetsByEnvironmentId.get(environmentId),
    },
    m,
  );
  const snooze = async (id: string) => {
    const until =
      id === "custom"
        ? await chooseCustomSnooze()
        : presets.find((preset) => preset.id === id)?.snoozedUntil;
    if (until === undefined) return;
    leaveParked(snapshot, open.key);
    void snoozeThread(thread, until);
  };
  return (
    <>
      {canSettle ? (
        <Pill
          icon="checkmark"
          label={m(msg({ context: "button, the user is done with this thread" })`Done`)}
          onPress={() => {
            impactHaptic();
            leaveParked(snapshot, open.key);
            void settleThread(thread);
          }}
        />
      ) : null}
      {presets.length > 0 ? (
        <Pill icon="clock" label={m(msg({ context: "button, snooze this thread" })`Later`)}>
          <MenuOverlay
            accessibilityTitle={m(msg({ context: "button, snooze this thread" })`Later`)}
            items={[
              ...presets.map((preset) => ({
                id: preset.id,
                title: preset.label,
                subtitle: preset.whenLabel,
              })),
              { id: "custom", title: m(msg({ context: "custom snooze time" })`Custom…`) },
            ].map((item) => ({ ...item, group: "", on: false }))}
            onSelect={(id) => void snooze(id)}
          />
        </Pill>
      ) : null}
    </>
  );
}

const STATUS_ICONS: Partial<Record<string, string>> = {
  approval: "exclamationmark.shield.fill",
  input: "questionmark.circle.fill",
  action: "person.crop.circle.badge.exclamationmark.fill",
  request: "person.fill",
  failed: "exclamationmark.circle.fill",
  limited: "exclamationmark.circle.fill",
};

/**
 * Fork: Up next above the composer: a decision about the open thread on the left, and the next one
 * on the right. A tap or a swipe to the left goes there, and sends first what the user typed.
 */
export function ForkUpNextLine(props: { readonly threadRef: ScopedThreadRef }) {
  const key = scopedThreadKey(props.threadRef);
  const snapshot = useAtomValue(upNextAtom, (state) =>
    state.snapshot?.routeKey === key ? state.snapshot : null,
  );
  return snapshot === null ? null : <Line snapshot={snapshot} threadRef={props.threadRef} />;
}

function Line(props: { readonly snapshot: UpNextSnapshot; readonly threadRef: ScopedThreadRef }) {
  const { snapshot, threadRef } = props;
  const key = scopedThreadKey(threadRef);
  const theme = useTheme();
  const m = useMessages();
  const stop = useAtomValue(upNextAtom, upNext.currentUpNextStop);
  const isPassing = useAtomValue(upNextAtom, (state) => state.passingDraft === key);
  const hasDraft = useAtomValue(
    composerDraftsAtom,
    (drafts) =>
      !isEmptyComposerDraft(drafts[key]) || (drafts[key]?.files?.attachments.length ?? 0) > 0,
  );
  // A draft that waited here stays unsent until the user changes it.
  const text = useAtomValue(composerDraftsAtom, (drafts) => drafts[key]?.text ?? "");
  const [textAtOpen] = useState(text);
  // Sending would decline an approval, so the text waits there too.
  const isAsking = snapshot.open !== null && snapshot.open.waitsFor !== null;
  const sends = hasDraft && !isAsking && !(isPassing && text === textAtOpen);
  const goOn = () => {
    impactHaptic();
    void sendAndGoOn(threadRef, sends);
  };
  const swipe = useSwipeLeft(goOn);
  const { open, entries, workingCount } = snapshot;
  const next = upNextThread(snapshot);
  const endLabel =
    stop !== null
      ? m(msg("Tap again for a new thread"))
      : isAsking
        ? m(msg("This is the last thread"))
        : workingCount > 0
          ? m(msg`Caught up · ${{ workingCount }} working`)
          : m(msg("Caught up"));
  const label = next === null ? endLabel : next.thread.title;
  const statusIcon =
    next === null
      ? undefined
      : STATUS_ICONS[resolveThreadListStatus(next.thread as EnvironmentThreadShell)];
  return (
    <View
      gestureRecognizers={swipe}
      layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}
    >
      {open === null ? null : <Decide snapshot={snapshot} open={open} />}
      <Pressable
        onPress={goOn}
        accessibilityTitle={
          next === null
            ? label
            : sends
              ? m(msg`Send, then go to: ${{ title: label }}`)
              : m(msg`Next: ${{ title: label }}`)
        }
        layout={{ flex: 1 }}
      >
        <GlassSurface cornerRadius={HEIGHT / 2} interactive layout={PILL_LAYOUT}>
          {sends ? (
            <Icon name="arrow.up" size={14} color={theme.primaryText} />
          ) : statusIcon === undefined ? null : (
            <Icon name={statusIcon} size={14} color={theme.warningForeground} />
          )}
          <Text
            fontSize={14}
            fontWeight="medium"
            color={theme.foreground}
            numberOfLines={1}
            layout={{ flex: 1 }}
          >
            {label}
          </Text>
          {entries.length > 1 ? (
            <Text fontSize={12} color={theme.muted}>
              {String(entries.length)}
            </Text>
          ) : null}
          <Icon name="arrow.right" size={14} color={theme.muted} />
        </GlassSurface>
      </Pressable>
    </View>
  );
}
