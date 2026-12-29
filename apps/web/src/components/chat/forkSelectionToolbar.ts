import { isSelectionRectVisible, type SelectionPoint } from "~/lib/selectionActions";

/**
 * Fork: the composer and the "Scroll to end" pill float over the bottom of the timeline, so the
 * selection toolbar moves up past each one it meets.
 */
export function clearOfOverlays(toolbar: HTMLElement, position: { x: number; y: number }): number {
  const { offsetWidth: width, offsetHeight: height } = toolbar;
  const blockers = [
    ...toolbar.ownerDocument.querySelectorAll(
      '[data-chat-composer-stack="true"], [data-scroll-to-end]',
    ),
  ].map((element) => element.getBoundingClientRect());
  let top = position.y;
  for (let tries = 0; tries < blockers.length; tries += 1) {
    const blocker = blockers.find(
      ({ left, right, top: blockerTop, bottom }) =>
        position.x < right &&
        position.x + width > left &&
        top < bottom &&
        top + height > blockerTop,
    );
    if (!blocker) break;
    top = blocker.top - height - 4;
  }
  return Math.max(8, top);
}

type Rect = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

/** Fork: the placement after the chat scrolled, or null when the text left the view. */
export function placementAfterScroll<
  Placement extends {
    bounds: Rect;
    selection: Pick<Rect, "top" | "bottom">;
    release?: SelectionPoint | null;
  },
>(placement: Placement, range: Range, viewport: HTMLElement): Placement | null {
  const selection = range.getBoundingClientRect();
  const bounds = viewport.getBoundingClientRect();
  if (!isSelectionRectVisible(selection, [bounds])) return null;
  const release = placement.release && {
    x: placement.release.x,
    y: placement.release.y + selection.top - placement.selection.top,
  };
  return { ...placement, bounds, selection, release };
}
