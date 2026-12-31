import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { type ComposerPort, placeAfterFailure, returnToComposer } from "./forkAssistantReturn.ts";

interface File {
  readonly id: string;
  readonly path: string;
}
const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const files: ReadonlyArray<File> = [{ id: "uploaded", path: "capture-1.jpg" }];

/** A composer as the app's: a text that comes back goes ahead of the one written since. */
function composerWith(text: string) {
  const drafts: Record<string, { text: string; files: ReadonlyArray<File> }> = {
    "env:thread": { text, files: [{ id: "mine", path: "photo.jpg" }] },
  };
  const calls: string[] = [];
  const port: ComposerPort<File> = {
    cancelPendingSend: (key) => calls.push(`cancel send ${key}`),
    restore: (_ref, key, returned, returnedFiles) => {
      calls.push(`restore ${key}`);
      const now = drafts[key] ?? { text: "", files: [] };
      drafts[key] = {
        text: [returned, now.text].filter(Boolean).join("\n\n"),
        files: [...returnedFiles, ...now.files],
      };
    },
    show: (ref, key) => calls.push(`show ${ref.threadId} ${key}`),
  };
  return { drafts, calls, port };
}

it("puts a failed new thread under its own id, not under its project's", () => {
  const { drafts, port } = composerWith("");
  const draft = { environmentId, threadId, projectId: ProjectId.make("project") };
  const returned = returnToComposer(port, draft, { text: "Plan it", files }, () => "capture-new");
  expect(Object.keys(drafts)).toEqual(["env:thread"]);
  expect(drafts["env:thread"]!.text).toBe("Plan it");
  // A new mark, because the old one was let go for the upload.
  expect(returned).toEqual([{ id: "capture-new", path: "capture-1.jpg" }]);
});

it("keeps what was written since, and only holds back the send of a dictation", () => {
  const { drafts, calls, port } = composerWith("written since");
  const ref = { environmentId, threadId };
  returnToComposer(port, ref, { text: "late", files }, () => "capture-new");
  expect(drafts["env:thread"]).toEqual({
    text: "late\n\nwritten since",
    files: [
      { id: "capture-new", path: "capture-1.jpg" },
      { id: "mine", path: "photo.jpg" },
    ],
  });
  expect(calls).toEqual(["cancel send env:thread", "restore env:thread", "show thread env:thread"]);
});

it.each([
  { isMachineRemoved: true, isNewThread: false, isPanelOpen: false, place: "panel" },
  { isMachineRemoved: true, isNewThread: true, isPanelOpen: false, place: "panel" },
  { isMachineRemoved: true, isNewThread: false, isPanelOpen: true, place: "panel" },
  { isMachineRemoved: false, isNewThread: true, isPanelOpen: true, place: "panel" },
  { isMachineRemoved: false, isNewThread: true, isPanelOpen: false, place: "composer" },
  { isMachineRemoved: false, isNewThread: false, isPanelOpen: true, place: "composer" },
  { isMachineRemoved: false, isNewThread: false, isPanelOpen: false, place: "composer" },
])("goes to the $place: $isMachineRemoved $isNewThread $isPanelOpen", ({ place, ...state }) => {
  expect(placeAfterFailure(state)).toBe(place);
});
