import { createContext, use } from "react";

// Lets an embedder (the browser extension's shadow DOM) host Base UI popups inside its own styled root.
export const PortalContainerContext = createContext<HTMLElement | null>(null);

export const usePortalContainer = (): HTMLElement | undefined =>
  use(PortalContainerContext) ?? undefined;
