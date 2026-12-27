export type SettingEdit<Value> = (current: Value) => Value;

export interface WaitingEdits<Value> {
  readonly edits: ReadonlyArray<SettingEdit<Value>>;
  /** What the first edit saves, as JSON, while the server has not answered it. */
  readonly saving: string | null;
}

/** What the screen shows: the value of the server with the waiting edits. */
export function withWaitingEdits<Value>(saved: Value, waiting: WaitingEdits<Value> | undefined) {
  if (waiting === undefined || waiting.edits.length === 0) return saved;
  // The server has the first edit already. Running it again would move a row twice.
  const isFirstSaved = JSON.stringify(saved) === waiting.saving;
  const edits = isFirstSaved ? waiting.edits.slice(1) : waiting.edits;
  return edits.reduce((value, edit) => edit(value), saved);
}

/**
 * Fork: saves edits of a setting that each write replaces whole. An edit runs on the value that the
 * server has by then, one after the other, so it never brings back what another device removed. It
 * is gone once it is answered, also when it failed: `save` reports that and never throws.
 */
export function createEditQueue<Value>(server: {
  readonly read: () => Value | null;
  readonly save: (value: Value) => Promise<void>;
  readonly publish: (waiting: WaitingEdits<Value>) => void;
}): (edit: SettingEdit<Value>) => void {
  let edits: ReadonlyArray<SettingEdit<Value>> = [];
  let saving: string | null = null;
  const publish = () => server.publish({ edits, saving });
  const run = async () => {
    for (let edit = edits[0]; edit !== undefined; edit = edits[0]) {
      const current = server.read();
      const next = current === null ? null : edit(current);
      saving = JSON.stringify(next);
      if (next !== null && saving !== JSON.stringify(current)) {
        publish();
        await server.save(next);
      }
      edits = edits.slice(1);
      saving = null;
      publish();
    }
  };
  return (edit) => {
    edits = [...edits, edit];
    if (edits.length > 1) publish();
    else void run();
  };
}
