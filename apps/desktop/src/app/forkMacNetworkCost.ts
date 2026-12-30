import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const options = { stdin: "ignore", stderr: "ignore", forceKillAfter: "1 second" } as const;
const networkQuery = ChildProcess.make("/usr/sbin/scutil", ["--nwi"], options);

/** A VPN hides the marks of the network below it. */
const TUNNEL = /^(?:utun|ipsec|ppp|tun|tap)\d/;
/** macOS marks a phone hotspot as expensive, and a network in Low Data Mode as constrained. */
const METERED_FLAG = /[<,](?:EXPENSIVE|(?:ULTRA_)?CONSTRAINED)[,>]/;

/** Fork: whether the first network that a Mac uses, below a VPN, costs money or data. */
export const isMacMetered = Effect.fn("forkMacNetworkCost.isMacMetered")(function* (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
) {
  const network = yield* spawner.string(networkQuery);
  const names = /^Network interfaces:(.*)$/m.exec(network)?.[1]?.trim().split(/\s+/) ?? [];
  const name = names.find((entry) => entry !== "" && !TUNNEL.test(entry));
  if (name === undefined) return false;
  const link = yield* spawner.string(ChildProcess.make("/sbin/ifconfig", ["-v", name], options));
  return METERED_FLAG.test(link);
});
