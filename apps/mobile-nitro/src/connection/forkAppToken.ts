/**
 * Fork: the kitshn device token of this app. client-runtime `fork/appTokenRepair.ts` reads the
 * machine list and pairs again; here are the parts of this app. The state is in the encrypted store
 * and not in `preferences.json`, because the system can delete that file with the cache.
 */
import * as AppTokenRepair from "@t3tools/client-runtime/fork/appTokenRepair";
import * as ClientEnroll from "@t3tools/client-runtime/fork/clientEnroll";
import { setLoginPageMessage } from "@t3tools/client-runtime/fork/requestHeaderRules";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { onAppStateChange } from "../platform/deviceSignals.ts";
import { plainFetch } from "../platform/forkFetch.ts";
import { t3Platform } from "../platform/native.ts";
import { appAtomRegistry } from "../state/registry.ts";

setLoginPageMessage(() =>
  m(
    msg(
      "The login page of the access gate answered instead of the machine. Check its access token.",
    ),
  ),
);

const STATE_KEY = "t3code.fork.app-token.v1";

const StateJson = Schema.fromJsonString(
  Schema.Struct({
    appTokenClient: Schema.optionalKey(
      Schema.Struct({ machinesUrl: Schema.String, clientId: Schema.optionalKey(Schema.String) }),
    ),
    appTokenDisabledEnvironmentIds: Schema.optionalKey(Schema.Array(Schema.String)),
    appTokenRemovedOrigins: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
);
const decodeState = Schema.decodeUnknownOption(StateJson);
const encodeState = Schema.encodeSync(StateJson);

function readSavedState(): AppTokenRepair.AppTokenState {
  try {
    return Option.getOrElse(decodeState(t3Platform().getSecureItem(STATE_KEY)), () => ({}));
  } catch {
    // Without it, the repair finds kitshn by the zone of a machine that holds a token.
    return {};
  }
}

/** The device token client of this app and what its repair turned off. */
export const appTokenStateAtom = Atom.make<AppTokenRepair.AppTokenState>(readSavedState()).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:fork-app-token"),
);

export function saveAppTokenState(update: AppTokenRepair.AppTokenState): void {
  const next = { ...appAtomRegistry.get(appTokenStateAtom), ...update };
  appAtomRegistry.set(appTokenStateAtom, next);
  t3Platform().setSecureItem(STATE_KEY, encodeState(next));
}

export const kitshnTransport = ClientEnroll.makeKitshnTransport(plainFetch);

export const issueMachinePairingCredential = (origin: string) =>
  ClientEnroll.issueMachinePairingCredential(plainFetch, origin);

export const layer = AppTokenRepair.layer({
  atomRegistry: appAtomRegistry,
  send: plainFetch,
  readState: () => appAtomRegistry.get(appTokenStateAtom),
  saveState: saveAppTokenState,
  onForeground: (listener) =>
    onAppStateChange((state) => {
      if (state === "active") listener();
    }),
});
