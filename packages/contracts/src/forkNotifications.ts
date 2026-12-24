/** Fork: parts of a thread notification that upstream does not have. */
import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** One provider task a notification reports, as far as the provider names it. */
export const OrchestrationV2NotificationTask = Schema.Struct({
  taskId: TrimmedNonEmptyString,
  /** The provider tool call that started the task. */
  toolUseId: Schema.optional(TrimmedNonEmptyString),
  /** The file the provider wrote the task's output to. */
  outputFile: Schema.optional(TrimmedNonEmptyString),
});
export type OrchestrationV2NotificationTask = typeof OrchestrationV2NotificationTask.Type;

/**
 * The thread went on with another provider instance, because its own was at the usage limit. Clients
 * write the line from it, in their language and time zone. The names are from that moment.
 */
export const InstanceRolloverNotice = Schema.Struct({
  from: TrimmedNonEmptyString,
  to: TrimmedNonEmptyString,
  /** Absent when the provider named no reset time. */
  fullUntil: Schema.optional(IsoDateTime),
});
export type InstanceRolloverNotice = typeof InstanceRolloverNotice.Type;
