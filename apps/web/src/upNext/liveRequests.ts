import { createUpNextLiveRequests } from "@t3tools/client-runtime/fork/upNextLiveRequests";

import { environmentThreadDetails, environmentThreadShells } from "../state/threads";

/** Fork: what the transcripts of the open thread ask. See `createUpNextLiveRequests`. */
export const upNextLiveRequestsAtom = createUpNextLiveRequests({
  stateAtom: environmentThreadDetails.stateAtom,
  childThreadInputsAtom: environmentThreadShells.childThreadInputsAtom,
});
