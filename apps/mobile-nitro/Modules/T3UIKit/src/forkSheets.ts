import { T3UIKit as NativeT3UIKit } from "./T3UIKit.nitro";

// Fork: which native sheets are open. Navigation does not know them, and every caller makes its own
// T3UIKit, so the count is kept here, where all of them come from.
let open = 0;
const listeners = new Set<() => void>();

function change(by: number) {
  open += by;
  for (const listener of listeners) listener();
}

/** Whether a sheet such as the model picker, the command palette or the queue covers the app. */
export const isNativeSheetOpen = () => open > 0;

export function onNativeSheetChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** T3UIKit whose `presentSheet` is counted. Its prototype is frozen, so each instance gets it. */
export const T3UIKit = function () {
  const native = new NativeT3UIKit();
  const present = native.presentSheet;
  const presentSheet: NativeT3UIKit["presentSheet"] = (
    content,
    title,
    searchPlaceholder,
    fitsContent,
    onSearchTextChanged,
    onDismiss,
    onConfirm,
  ) => {
    let counted = true;
    const dismissed = () => {
      if (counted) change(-1);
      counted = false;
      onDismiss();
    };
    present.call(
      native,
      content,
      title,
      searchPlaceholder,
      fitsContent,
      onSearchTextChanged,
      dismissed,
      onConfirm,
    );
    if (counted) change(1);
  };
  return Object.defineProperty(native, "presentSheet", { value: presentSheet });
} as unknown as typeof NativeT3UIKit;
export type T3UIKit = NativeT3UIKit;
