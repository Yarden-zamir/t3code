import { expect, it } from "vite-plus/test";

import { draftsEndedElsewhere } from "./composerDraftWindows";

const drafts = (prompt?: string) =>
  prompt === undefined ? {} : { thread: { prompt, attachments: [] } };
const text = (prompt?: string) =>
  JSON.stringify({ state: { draftsByThreadKey: drafts(prompt) }, version: 9 });

it.each<[string, string, string | undefined, string | undefined, string[]]>([
  ["typed here, and sent there unchanged", "hello", undefined, "hello", ["thread"]],
  ["typed here, and changed there before the send", "hello there", undefined, "hello", []],
  ["loaded here, and changed there before the send", "hello there", "hello", "hello", ["thread"]],
  ["changed here after the load", "hello", "hello", "hello, and more", []],
  ["gone here already", "hello", "hello", undefined, []],
])("a draft %s", (_name, sent, loaded, local, ended) => {
  expect(
    draftsEndedElsewhere({
      before: text(sent),
      after: text(),
      local: drafts(local),
      loaded: drafts(loaded),
    }),
  ).toEqual(ended);
});

it("takes no draft away when the storage was emptied", () => {
  const local = drafts("hello");
  expect(draftsEndedElsewhere({ before: text("hello"), after: null, local, loaded: {} })).toEqual(
    [],
  );
});
