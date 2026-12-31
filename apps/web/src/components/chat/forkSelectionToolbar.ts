import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { resolveShortcutCommand, type ShortcutMatchContext } from "~/keybindings";
import { allowCitePrompt } from "~/components/focusLevels/reading/cursorSelection";
import { isEditableFocused } from "~/lib/editableFocus";
import { isSelectionRectVisible } from "~/lib/selectionActions";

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

/** Fork: moves the toolbar along after the chat scrolled. False when the text left the view. */
export function followSelection<
  Shown extends {
    placement: { bounds: Rect; selection: Pick<Rect, "top" | "bottom"> };
    sourceAnchor: { source: HTMLElement; range: Range };
  },
>(
  shown: Shown | null,
  scroller: Node,
  viewport: HTMLElement | null,
  move: (next: Shown) => void,
): boolean {
  if (!shown || !viewport || shown.sourceAnchor.source.contains(scroller)) return false;
  const selection = shown.sourceAnchor.range.getBoundingClientRect();
  const bounds = viewport.getBoundingClientRect();
  if (!isSelectionRectVisible(selection, [bounds])) return false;
  move({ ...shown, placement: { ...shown.placement, bounds, selection } });
  return true;
}

/** Fork: the shortcut can come before the toolbar shows the selection it means. */
export function pressesCite(
  event: KeyboardEvent,
  keybindings: ResolvedKeybindingsConfig,
  getContext: ((target?: EventTarget | null) => ShortcutMatchContext) | undefined,
): boolean {
  if (event.isComposing || event.defaultPrevented) return false;
  const context = getContext?.(event.target) ?? { editableFocus: isEditableFocused(event.target) };
  if (resolveShortcutCommand(event, keybindings, { context }) !== "chat.citeSelection")
    return false;
  allowCitePrompt();
  return true;
}
