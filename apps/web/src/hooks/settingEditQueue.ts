import * as Equal from "effect/Equal";

export type SettingEdit<Value> = (current: Value) => Value;

export interface WaitingEdits<Value> {
  readonly edits: ReadonlyArray<SettingEdit<Value>>;
  /** What the edits run on, or null for the value that the subscription brings. */
  readonly base: Value | null;
}

/** What the screen shows: the newest known value of the server with the waiting edits. */
export const withWaitingEdits = <Value>(saved: Value, waiting: WaitingEdits<Value> | undefined) =>
  waiting === undefined
    ? saved
    : waiting.edits.reduce((value, edit) => edit(value), waiting.base ?? saved);

/**
 * Fork: saves edits of a setting that each write replaces whole. An edit runs on the newest known
 * value of the server, one after the other, so it never brings back what another device removed. It
 * is gone once its save is answered. That answer is the newest value until the subscription has it.
 */
export function createEditQueue<Value>(server: {
  readonly read: () => Value | null;
  /** The value of the server after it, or null when nothing changed. It reports every failure. */
  readonly save: (value: Value) => Promise<Value | null>;
  readonly publish: (waiting: WaitingEdits<Value>) => void;
}) {
  let edits: ReadonlyArray<SettingEdit<Value>> = [];
  let base: Value | null = null;
  // The values before `base`. The subscription can still bring them.
  const older: Value[] = [];
  let isSaving = false;
  const publish = () => server.publish({ edits, base });
  const run = async () => {
    for (let edit = edits[0]; edit !== undefined; edit = edits[0]) {
      const answered = base;
      const current = answered ?? server.read();
      const next = current === null ? null : edit(current);
      if (current !== null && next !== null && !Equal.equals(next, current)) {
        base = current;
        isSaving = true;
        publish();
        const answer = await server.save(next);
        isSaving = false;
        base = answer ?? answered;
        if (answer !== null) older.push(current);
      }
      edits = edits.slice(1);
      follow();
      publish();
    }
  };
  /** Call it for each update of the subscription. */
  const follow = () => {
    const value = server.read();
    if (base === null || isSaving || value === null) return;
    const isOlder = !Equal.equals(value, base) && older.some((old) => Equal.equals(old, value));
    if (isOlder) return;
    base = null;
    older.length = 0;
    publish();
  };
  return {
    follow,
    edit: (edit: SettingEdit<Value>) => {
      edits = [...edits, edit];
      if (edits.length > 1) publish();
      else void run();
    },
  };
}
