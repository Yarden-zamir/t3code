import type { SidebarTabEdit, SidebarTabEditResult } from "@t3tools/contracts/forkSidebarTabEdit";
import { applySidebarTabEdit } from "@t3tools/shared/sidebarTabEdits";
import * as Effect from "effect/Effect";

import type * as ServerSettings from "../serverSettings.ts";
import type * as KitshnSettingsSync from "./kitshn/KitshnSettingsSync.ts";

/** Changes the tabs under the write lock, and gives them to kitshn as any save for all machines. */
export const editSidebarTabs = (
  settings: Pick<ServerSettings.ServerSettingsService["Service"], "updateWith">,
  sync: Pick<KitshnSettingsSync.KitshnSettingsSync["Service"], "savedValues" | "saveForAll">,
) =>
  Effect.fn("ForkWs.editSidebarTabs")(function* (edit: SidebarTabEdit) {
    let outcome: SidebarTabEditResult["outcome"] = "saved";
    const save = settings
      .updateWith((stored) =>
        Effect.sync(() => {
          const sidebarTabs = applySidebarTabEdit(stored.sidebarTabs, edit);
          if (sidebarTabs === null) outcome = "gone";
          return sidebarTabs === null ? stored : { ...stored, sidebarTabs };
        }),
      )
      .pipe(
        Effect.flatMap((saved) =>
          outcome === "gone"
            ? Effect.succeed({})
            : sync.savedValues(saved, { sidebarTabs: saved.sidebarTabs }),
        ),
      );
    const { status } = yield* sync.saveForAll(save);
    return { outcome, shared: status };
  });
