import { appThreadOpens } from "@t3tools/client-runtime/state/thread-search";

import { withForkThreadOpenings } from "./forkThreadOpenings";

/** This client's own thread opens, shared by the palette, recents and the visit tracker. */
export const threadOpens = withForkThreadOpenings(appThreadOpens);
