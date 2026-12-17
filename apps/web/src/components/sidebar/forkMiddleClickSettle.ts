import type { MouseEvent } from "react";
import { getClientSettings } from "../../hooks/useSettings";
import type { SidebarThreadRowProps } from "./SidebarThreadRow";

function isRowMiddleClick(event: MouseEvent) {
  return (
    event.button === 1 &&
    !event.defaultPrevented &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    event.target instanceof Element &&
    event.target.closest(
      'button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="link"]',
    ) === event.currentTarget &&
    getClientSettings().sidebarMiddleClickToSettle
  );
}

// Cancel autoscroll on press and Linux primary-selection paste on release.
function preventMiddleClickDefault(event: MouseEvent) {
  if (isRowMiddleClick(event)) event.preventDefault();
}

export function middleClickSettleProps(
  props: SidebarThreadRowProps,
  canTriageThread: boolean,
  onSettle: (event: MouseEvent) => void,
) {
  if (
    !props.settlementSupported ||
    props.variantAction !== "settle" ||
    !canTriageThread ||
    props.isRenaming ||
    props.preview ||
    props.sortable?.isDragging
  ) {
    return undefined;
  }
  return {
    onMouseDown: preventMiddleClickDefault,
    onMouseUp: preventMiddleClickDefault,
    onAuxClick(event: MouseEvent) {
      if (isRowMiddleClick(event)) onSettle(event);
    },
  };
}
