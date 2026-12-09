import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import { createContext, use, useRef, useState, type ReactNode, type RefObject } from "react";

import { cn } from "~/lib/utils";
import { usePortalContainer } from "./portal-container";
import { useNativeTitlebarHeight } from "~/lib/windowControlsOverlay";

// Base UI's default, restated because a padding object zeroes the sides it omits.
const COLLISION_PADDING = 5;

// Shorter than Base UI's 600ms so a card feels like a tooltip; closeDelay covers the
// pointer's trip from the trigger into the card.
const OPEN_DELAY = 350;
const CLOSE_DELAY = 150;

type PreviewCardActionsRef = RefObject<PreviewCardPrimitive.Root.Actions | null>;
const PreviewCardActionsContext = createContext<{
  actionsRef: PreviewCardActionsRef;
  nestedOpen: boolean;
  setNestedOpen: (open: boolean) => void;
} | null>(null);

function PreviewCard<Payload>(props: PreviewCardPrimitive.Root.Props<Payload>) {
  const localActionsRef = useRef<PreviewCardPrimitive.Root.Actions | null>(null);
  const actionsRef = props.actionsRef ?? localActionsRef;
  const parent = use(PreviewCardActionsContext);
  // A card whose trigger sits inside another card's trigger (the PR chip in a thread row)
  // hides the outer card while it is open, so only one card shows at a time.
  const [nestedOpen, setNestedOpen] = useState(false);
  return (
    <PreviewCardActionsContext value={{ actionsRef, nestedOpen, setNestedOpen }}>
      <PreviewCardPrimitive.Root
        {...props}
        actionsRef={actionsRef}
        onOpenChange={(open, details) => {
          props.onOpenChange?.(open, details);
          parent?.setNestedOpen(open);
        }}
      />
    </PreviewCardActionsContext>
  );
}

function PreviewCardTrigger<Payload>({
  delay = OPEN_DELAY,
  closeDelay = CLOSE_DELAY,
  ...props
}: PreviewCardPrimitive.Trigger.Props<Payload>) {
  const card = use(PreviewCardActionsContext);
  return (
    <PreviewCardPrimitive.Trigger
      data-slot="preview-card-trigger"
      delay={delay}
      closeDelay={closeDelay}
      {...props}
      // Base UI keeps the card open on press; a trigger press here navigates or opens
      // a panel, so the card leaves with it.
      onClick={(event) => {
        props.onClick?.(event);
        (props.handle ?? card?.actionsRef.current)?.close();
      }}
    />
  );
}

// A hoverable card that flips onto the next row takes the pointer from it. Keeping its side
// shifts it over its own row instead, and at the top edge also over part of the next row.
const ROW_COLLISION_AVOIDANCE = { side: "shift", align: "shift" } as const;

const PreviewCardGroupContext = createContext<PreviewCardPrimitive.Handle<ReactNode> | null>(null);

/** One card for a list of rows, so the next row's card opens at once and replaces it. */
function PreviewCardGroup({ children }: { children: ReactNode }) {
  const [handle] = useState(() => PreviewCardPrimitive.createHandle<ReactNode>());
  return (
    <PreviewCardGroupContext value={handle}>
      {children}
      <PreviewCard handle={handle}>{({ payload }) => payload}</PreviewCard>
    </PreviewCardGroupContext>
  );
}

/** A row's card: the enclosing PreviewCardGroup's, or a card of its own outside a group. */
function PreviewCardRow({
  popup,
  ...props
}: Omit<PreviewCardPrimitive.Trigger.Props<ReactNode>, "handle" | "payload"> & {
  popup: ReactNode;
}) {
  const handle = use(PreviewCardGroupContext);
  if (handle !== null) return <PreviewCardTrigger {...props} handle={handle} payload={popup} />;
  return (
    <PreviewCard>
      <PreviewCardTrigger {...props} />
      {popup}
    </PreviewCard>
  );
}

function PreviewCardPopup({
  className,
  align = "start",
  side = "top",
  sideOffset = 6,
  collisionAvoidance,
  variant = "default",
  ...props
}: PreviewCardPrimitive.Popup.Props & {
  align?: PreviewCardPrimitive.Positioner.Props["align"];
  side?: PreviewCardPrimitive.Positioner.Props["side"];
  sideOffset?: PreviewCardPrimitive.Positioner.Props["sideOffset"];
  collisionAvoidance?: PreviewCardPrimitive.Positioner.Props["collisionAvoidance"];
  variant?: "default" | "glass";
}) {
  const titlebarHeight = useNativeTitlebarHeight();
  const card = use(PreviewCardActionsContext);
  const portalContainer = usePortalContainer();
  if (card?.nestedOpen) return null;
  return (
    <PreviewCardPrimitive.Portal container={portalContainer}>
      <PreviewCardPrimitive.Positioner
        align={align}
        className="z-[140] max-w-(--available-width) data-anchor-hidden:pointer-events-none data-anchor-hidden:opacity-0"
        collisionAvoidance={collisionAvoidance}
        collisionPadding={{
          top: COLLISION_PADDING + titlebarHeight,
          right: COLLISION_PADDING,
          bottom: COLLISION_PADDING,
          left: COLLISION_PADDING,
        }}
        data-slot="preview-card-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <PreviewCardPrimitive.Popup
          className={cn(
            "origin-(--transform-origin) text-popover-foreground outline-none transition-[scale,opacity] data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0",
            // Rounder, with a firmer edge and deeper shadow than a glass tooltip, so a card
            // reads as a surface the pointer can enter.
            variant === "glass"
              ? "dropdown-glass rounded-lg border-foreground/20 text-xs shadow-2xl shadow-black/35"
              : "rounded-lg border bg-popover shadow-lg",
            className,
          )}
          data-slot="preview-card-popup"
          {...props}
        />
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  );
}

export {
  PreviewCard,
  PreviewCardGroup,
  PreviewCardPopup,
  PreviewCardRow,
  PreviewCardTrigger,
  ROW_COLLISION_AVOIDANCE,
};
