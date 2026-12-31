/** Fork: what the keyboard cursor draws over the chat: a ring, and numbers on things to use. */

export interface ReadingMarks {
  /** Null clears. Elements that leave the chat stop showing. */
  readonly show: (
    marks: {
      readonly ring: Element | null;
      /** Null for a number whose element is gone. */
      readonly numbered: ReadonlyArray<Element | null>;
      /** Stands on the upper edge of the ring. */
      readonly hint: string | null;
    } | null,
  ) => void;
  readonly place: () => void;
  readonly dispose: () => void;
}

const RING = "absolute rounded-md ring-2 ring-ring ring-inset";
/** The ring stands around its element, and a number on the corner of it. */
const RING_REACH_PX = 5;
const BADGE_REACH_PX = 8;
const BADGE =
  "absolute flex h-4 min-w-4 items-center justify-center rounded-sm bg-primary px-1 font-medium text-[10px] text-primary-foreground leading-none shadow-sm";

const HINT =
  "absolute rounded-sm bg-primary px-1.5 py-0.5 text-[10px] text-primary-foreground leading-none shadow-sm";

/** `layer` covers the timeline and does not scroll. Everything in it is placed on demand. */
export function makeReadingMarks(layer: HTMLElement): ReadingMarks {
  let placed: Array<readonly [mark: HTMLElement, target: Element]> = [];
  const add = (target: Element, className: string, label = "") => {
    const mark = layer.ownerDocument.createElement("div");
    mark.className = className;
    mark.textContent = label;
    layer.append(mark);
    placed.push([mark, target]);
  };
  const clear = () => {
    for (const [mark] of placed) mark.remove();
    placed = [];
  };
  const place = () => {
    if (placed.length === 0) return;
    const box = layer.getBoundingClientRect();
    // Read every place before the first write, so the browser lays out once.
    const rects = placed.map(([, target]) =>
      target.isConnected ? target.getBoundingClientRect() : null,
    );
    for (const [index, [mark]] of placed.entries()) {
      const rect = rects[index];
      mark.hidden = !rect || rect.width === 0;
      if (!rect) continue;
      const badge = mark.textContent !== "";
      const reach = badge ? BADGE_REACH_PX : RING_REACH_PX;
      const left = Math.max(0, rect.left - box.left - reach);
      mark.style.transform = `translate(${left}px, ${rect.top - box.top - reach}px)`;
      if (badge) continue;
      mark.style.width = `${rect.width + 2 * reach}px`;
      mark.style.height = `${rect.height + 2 * reach}px`;
    }
  };
  return {
    show: (marks) => {
      clear();
      if (marks?.ring) add(marks.ring, RING);
      if (marks?.ring && marks.hint) add(marks.ring, HINT, marks.hint);
      for (const [index, target] of (marks?.numbered ?? []).entries()) {
        if (target) add(target, BADGE, String(index + 1));
      }
      place();
    },
    place,
    dispose: clear,
  };
}
