import type { SidebarTabEdit, SidebarTabEditResult } from "@t3tools/contracts/forkSidebarTabEdit";
import { SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import { applySidebarTabEdit } from "@t3tools/shared/sidebarTabEdits";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as ServerSettings from "../serverSettings.ts";
import type * as KitshnSettingsSync from "./kitshn/KitshnSettingsSync.ts";

const decodeTabs = Schema.decodeUnknownOption(SidebarTabs);
const encodeTabs = Schema.encodeSync(SidebarTabs);

/** Changes the tabs under the write lock, and gives them to kitshn as any save for all machines. */
export const editSidebarTabs = (
  settings: Pick<ServerSettings.ServerSettingsService["Service"], "updateWith">,
  sync: Pick<KitshnSettingsSync.KitshnSettingsSync["Service"], "savedValues" | "saveForAll">,
) =>
  Effect.fn("ForkWs.editSidebarTabs")(function* (edit: SidebarTabEdit) {
    type Answer = Pick<SidebarTabEditResult, "outcome" | "tabs">;
    const applyTo = (tabs: SidebarTabs): Answer => {
      const edited = applySidebarTabEdit(tabs, edit);
      return edited === null ? { outcome: "gone", tabs } : { outcome: "saved", tabs: edited };
    };
    let here: Answer = { outcome: "gone", tabs: { tabs: [], assignments: {}, defaultTab: {} } };
    let everywhere: Answer | undefined;
    const save = settings
      .updateWith((stored) =>
        Effect.sync(() => {
          here = applyTo(stored.sidebarTabs);
          return here.outcome === "gone" ? stored : { ...stored, sidebarTabs: here.tabs };
        }),
      )
      .pipe(
        Effect.flatMap((saved) =>
          here.outcome === "gone"
            ? Effect.succeed({})
            : sync.savedValues(saved, { sidebarTabs: saved.sidebarTabs }),
        ),
      );
    const { status } = yield* sync.saveForAll(save, {}, (newer) => {
      // Another machine changed the tabs, and its change comes here next. Without this, the tabs
      // from before it would go to every machine.
      const tabs = decodeTabs(newer["sidebarTabs"]);
      if (Option.isNone(tabs)) return null;
      everywhere = applyTo(tabs.value);
      return { sidebarTabs: encodeTabs(everywhere.tabs) };
    });
    return { ...((status === "published" && everywhere) || here), shared: status };
  });
