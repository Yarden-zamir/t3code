import { Tooltip, TooltipPopup, TooltipTrigger } from "@t3web/components/ui/tooltip";
import type { ReactElement, ReactNode } from "react";

/** Explains a control on hover; `children` must be a single element that accepts a ref. */
export function Hint({
  label,
  side = "top",
  hoverable = true,
  children,
}: {
  readonly label: ReactNode;
  readonly side?: "top" | "bottom" | "left" | "right";
  /** False lets clicks pass through, for controls packed next to each other. */
  readonly hoverable?: boolean;
  readonly children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side={side} hoverable={hoverable}>
        {label}
      </TooltipPopup>
    </Tooltip>
  );
}

// The web app's popup glass is a utility in its global CSS, which the extension does not load.
// Popups here use the same opaque fallback that the web app uses without backdrop blur.
export const EXTENSION_POPUP_CLASS = "border border-border bg-popover";
