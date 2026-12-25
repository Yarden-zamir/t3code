import { TERMINAL_THREAD_INSTANCE_ID } from "@t3tools/contracts/forkTerminalThreads";
import { type ScheduledTask, ScheduledTaskError } from "@t3tools/contracts/scheduledTask";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";

import type * as ServerSettings from "../serverSettings.ts";

/**
 * Fork: the model of a run that starts a thread. A project-default task resolves it when the run
 * starts, as a new composer thread does: the project, then the app default.
 */
export const makeScheduledTaskLaunchModel = (
  serverSettings: ServerSettings.ServerSettingsService["Service"],
) =>
  Effect.fn("scheduledTaskLaunchModel")(function* (task: ScheduledTask, fromWebhook: boolean) {
    if (task.useProjectDefaultModel !== true) return task.modelSelection;
    const settings = yield* serverSettings.getSettings;
    const selection = resolveProjectSettings(settings, task.projectId).settings
      .defaultModelSelection;
    if (selection === null) {
      return yield* new ScheduledTaskError({
        message: "Neither the project nor the app has a default model.",
        taskId: task.id,
      });
    }
    // The project default can be the terminal, which types the text into a shell.
    if (fromWebhook && selection.instanceId === TERMINAL_THREAD_INSTANCE_ID) {
      return yield* new ScheduledTaskError({
        message: "A webhook task cannot run in a terminal thread.",
        taskId: task.id,
      });
    }
    return selection;
  });
