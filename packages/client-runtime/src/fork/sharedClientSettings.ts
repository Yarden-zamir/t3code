/**
 * Fork: shared client settings on a browser or a phone (MM-416). Such a
 * device is not a machine of the map, so it reports nothing. A change on the device stays until
 * the shared value of that key changes again.
 */
import type { SettingValues } from "@t3tools/contracts/machineMap";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Atom from "effect/reactivity/Atom";

/** For each shared key, the stable JSON of the value that this device applied last. */
export type AppliedSharedSettings = Readonly<Record<string, string>>;

/**
 * The shared values that changed since this device applied them, and the record to save after
 * they apply. A key without a shared value leaves the record, so its value stays on the device.
 */
export function sharedSettingsToApply(
  desired: SettingValues,
  applied: AppliedSharedSettings,
): { readonly changed: SettingValues; readonly applied: AppliedSharedSettings } {
  const changed: Record<string, unknown> = {};
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(desired)) {
    const json = stableStringify(value);
    next[key] = json;
    if (applied[key] !== json) changed[key] = value;
  }
  return { changed, applied: next };
}

/** What one machine says about kitshn. `null` while it has not answered. */
export type MachineAnswer<Value> = { readonly joined: Value } | "notJoined" | null;

/**
 * The value of the first machine that is on kitshn. It listens to one machine at a time: a machine
 * that is not on kitshn is passed over, which ends its stream, until it connects again or
 * `askAgain` runs.
 */
export function createFirstJoinedMachine<Id extends string, Value>(machines: {
  /** The connected machines in the order of the user. */
  readonly connectedAtom: Atom.Atom<ReadonlyArray<Id>>;
  readonly answerAtom: (id: Id) => Atom.Atom<MachineAnswer<Value>>;
}) {
  const passedOverAtom = Atom.make<ReadonlySet<Id>>(new Set<Id>()).pipe(Atom.keepAlive);
  const valueAtom = Atom.make((get): Value | null => {
    const connected = get(machines.connectedAtom);
    const passedOver = get(passedOverAtom);
    const { registry } = get;
    const pass = (next: ReadonlySet<Id>) =>
      queueMicrotask(() => registry.set(passedOverAtom, next));
    const kept = new Set([...passedOver].filter((id) => connected.includes(id)));
    if (kept.size !== passedOver.size) {
      pass(kept);
      return null;
    }
    const id = connected.find((candidate) => !passedOver.has(candidate));
    if (id === undefined) return null;
    const answer = get(machines.answerAtom(id));
    if (answer === "notJoined") pass(new Set([...passedOver, id]));
    return answer === null || answer === "notJoined" ? null : answer.joined;
  });
  return {
    valueAtom,
    askAgain: (registry: {
      readonly set: (atom: typeof passedOverAtom, value: ReadonlySet<Id>) => void;
    }) => registry.set(passedOverAtom, new Set<Id>()),
  };
}
