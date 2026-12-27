/** Fork: whether a person used this window, or a thread window that it draws, a short time ago. */
import { useThreadPopoutStore } from "./threadPopoutStore";
import { windowDocuments } from "./unsavedContent";

const RECENT_MS = 5 * 60_000;
const USE_EVENTS = ["keydown", "pointerdown", "pointermove", "wheel", "focus"] as const;

let lastUsedAt = Date.now();
let pointer = "";

const noteUse = (event: Event) => {
  if (event.type === "pointermove") {
    // A layout change under a resting pointer can send a move, too.
    const { screenX, screenY } = event as PointerEvent;
    const position = `${screenX},${screenY}`;
    if (position === pointer) return;
    pointer = position;
  }
  lastUsedAt = Date.now();
};

/** Counts from now on, as if a person used the window just now. Returns the way out. */
export function watchWindowUse(): () => void {
  lastUsedAt = Date.now();
  let targets: Window[] = [];
  const leave = () => {
    for (const target of targets) {
      for (const type of USE_EVENTS) target.removeEventListener(type, noteUse, { capture: true });
    }
  };
  const enter = () => {
    leave();
    targets = windowDocuments().flatMap((page) => page.defaultView ?? []);
    for (const target of targets) {
      for (const type of USE_EVENTS) {
        target.addEventListener(type, noteUse, { capture: true, passive: true });
      }
    }
  };
  enter();
  const unsubscribe = useThreadPopoutStore.subscribe((state, before) => {
    if (state.popouts !== before.popouts) enter();
  });
  return () => {
    unsubscribe();
    leave();
  };
}

export const windowUsedRecently = (): boolean =>
  Date.now() - lastUsedAt < RECENT_MS ||
  // Input inside an embedded page never reaches this one, so its focus counts as use.
  windowDocuments().some(
    (page) => page.hasFocus() && page.activeElement?.matches("webview, iframe") === true,
  );
