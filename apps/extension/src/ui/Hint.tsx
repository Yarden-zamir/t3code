import { Tooltip, TooltipPopup, TooltipTrigger } from "@t3web/components/ui/tooltip";
import type { ReactElement, ReactNode } from "react";

/** Explains a control on hover; `children` must be a single element that accepts a ref. */
export function Hint({
  label,
  side = "top",
  children,
}: {
  readonly label: ReactNode;
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side={side}>{label}</TooltipPopup>
    </Tooltip>
  );
}

// The web app's popup glass is a utility in its global CSS, which the extension does not load.
// Popups here use the same opaque fallback that the web app uses without backdrop blur.
export const EXTENSION_POPUP_CLASS = "border border-border bg-popover";
