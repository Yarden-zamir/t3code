/**
 * Fork: whether the browser selection of a document is the one that the keyboard cursor made. The
 * Cite prompt then stays away: it would cover the next lines, and Enter cites already. Upstream
 * chat code imports this module, so it stays small.
 */
let owner: { readonly document: Document; promptAllowed: boolean } | null = null;

export function setCursorSelection(document: Document | null) {
  owner = document && { document, promptAllowed: false };
}

export function hidesCitePrompt(document: Document): boolean {
  return owner !== null && owner.document === document && !owner.promptAllowed;
}

/** The key of the prompt's own Cite command acts through the prompt, so that press shows it. */
export function allowCitePrompt() {
  if (owner) owner.promptAllowed = true;
}
