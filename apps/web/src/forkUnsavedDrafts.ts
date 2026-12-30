import type { ComposerThreadDraftState } from "./composerDraftStore";
import { joinUnsavedContent } from "./unsavedContent";

/** Whether the last write of the drafts failed, for example because the storage is full. */
export const draftWrites = { areFailing: false };

/** An attachment that has neither an upload nor stored bytes. A file without bytes is lost already. */
export const hasLosableAttachment = (
  draft: Pick<
    ComposerThreadDraftState,
    "images" | "files" | "nonPersistedImageIds" | "persistedAttachments"
  >,
): boolean =>
  draft.images.some(
    ({ id }) =>
      draft.nonPersistedImageIds.includes(id) ||
      !draft.persistedAttachments.some((stored) => stored.id === id),
  ) || draft.files.some((file) => file.file !== null && file.uploadedAttachmentId === undefined);

/** Fork: what of the drafts a reload loses. */
export function joinUnsavedDrafts(drafts: {
  readonly read: () => Readonly<Record<string, ComposerThreadDraftState>>;
  readonly hasContent: (draft: ComposerThreadDraftState) => boolean;
  /**
   * Writes what waits now, and with `again` also what an earlier write lost. False when it still
   * waits, because the storage cannot be read.
   */
  readonly write: (again: boolean) => boolean;
}): void {
  joinUnsavedContent("an attachment that is not stored", () =>
    Object.values(drafts.read()).some(hasLosableAttachment),
  );
  joinUnsavedContent("a message that could not be stored", () => {
    // The answer has to be true for this moment, so it does not wait for the next edit.
    const isDone = drafts.write(draftWrites.areFailing) && !draftWrites.areFailing;
    return !isDone && Object.values(drafts.read()).some(drafts.hasContent);
  });
}
