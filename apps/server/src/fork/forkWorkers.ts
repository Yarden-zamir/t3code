import * as Layer from "effect/Layer";

import * as InstanceRolloverWorker from "./InstanceRolloverWorker.ts";
import * as UpNextMarks from "./upNextMarks.ts";

/** Fork: the background workers that follow threads, in one line of the upstream runtime layer. */
export const layer = Layer.merge(InstanceRolloverWorker.layer, UpNextMarks.layer);
