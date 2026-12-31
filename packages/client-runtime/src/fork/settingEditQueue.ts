// oxlint-disable effecttsgo/global-timers -- The queue runs in clients, outside an Effect runtime.
import * as Equal from "effect/Equal";

export type SettingEdit<Value> = (current: Value) => Value;

export interface WaitingEdits<Value> {
  readonly edits: ReadonlyArray<SettingEdit<Value>>;
  /** What the edits run on, or null for the value that the subscription brings. */
  readonly base: Value | null;
}

/** What the screen shows: the value of the server with the waiting edits. */
export const withWaitingEdits = <Value>(saved: Value, waiting: WaitingEdits<Value> | undefined) =>
  waiting === undefined
    ? saved
    : waiting.edits.reduce((value, edit) => edit(value), waiting.base ?? saved);

/** Another device can have changed the value, so the subscription never brings the last answer. */
const CATCH_UP_MS = 10_000;

/**
 * Fork: saves edits of a setting that each write replaces whole, one after the other. Each edit runs
 * on the answer of the save before it. The subscription counts again once it brings the last answer:
 * until then it can still bring older ones. An edit of another device in the same burst loses. After a save without an answer nobody knows what
 * the server has, so the edits that wait are dropped too.
 */
export function createEditQueue<Value>(server: {
  readonly read: () => Value | null;
  /** The value that the server has now, or null when nothing changed. It reports every failure. */
  readonly save: (value: Value) => Promise<{ value: Value | null; isConfirmed: boolean }>;
  readonly publish: (waiting: WaitingEdits<Value>) => void;
}) {
  let edits: ReadonlyArray<SettingEdit<Value>> = [];
  let base: Value | null = null;
  let catchUp: ReturnType<typeof setTimeout> | undefined;
  const publish = () => server.publish({ edits, base });
  const endBase = () => {
    clearTimeout(catchUp);
    base = null;
    publish();
  };
  const follow = () => {
    if (edits.length === 0 && base !== null && Equal.equals(server.read(), base)) endBase();
  };
  const run = async () => {
    clearTimeout(catchUp);
    base ??= server.read();
    for (let edit = edits[0]; edit !== undefined; edit = edits[0]) {
      publish();
      const next = base === null ? null : edit(base);
      if (next !== null && !Equal.equals(next, base)) {
        const { value, isConfirmed } = await server.save(next);
        base = value ?? base;
        if (!isConfirmed) edits = [];
      }
      edits = edits.slice(1);
    }
    publish();
    catchUp = setTimeout(endBase, CATCH_UP_MS);
    follow();
  };
  return {
    /** Call it for each update of the subscription. */
    follow,
    edit: (edit: SettingEdit<Value>) => {
      edits = [...edits, edit];
      if (edits.length > 1) publish();
      else void run();
    },
  };
}
