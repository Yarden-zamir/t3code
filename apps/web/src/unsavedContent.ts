/**
 * Fork: what this window holds only in memory, so that a restart nobody clicked can wait for it.
 * A component or store joins while it holds something that a reload loses. Stores load this file, so
 * it imports no window code; `windowContent.ts` answers what a restart would lose.
 */
import { useEffect } from "react";

type Source = { readonly label: string; readonly holds: () => boolean };
const sources = new Set<Source>();

/** For a store: `holds` answers when somebody asks. Returns the way out. */
export function joinUnsavedContent(label: string, holds: () => boolean): () => void {
  const source = { label, holds };
  sources.add(source);
  return () => void sources.delete(source);
}

/** For a component: it holds `label` while `holds` is true. */
export function useUnsavedContent(label: string, holds: boolean): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a registry entry held until the content is gone.
  useEffect(() => (holds ? joinUnsavedContent(label, () => true) : undefined), [label, holds]);
}

/** The labels of everything that joined and holds content now. */
export const heldContentLabels = (): string[] =>
  [...sources].filter((source) => source.holds()).map((source) => source.label);
