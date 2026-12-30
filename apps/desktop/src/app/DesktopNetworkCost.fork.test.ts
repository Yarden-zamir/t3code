import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopNetworkCost from "./DesktopNetworkCost.ts";

const network = (interfaces: string) => `Network information

IPv4 network interface information
     en0 : flags      : 0x5 (IPv4,DNS)
           address    : 172.20.10.4
           reach      : 0x00000002 (Reachable)

Network interfaces: ${interfaces}
`;

/** `ifconfig -v` of macOS 26, shortened. */
const link = (eflags: string, xflags = "WOL") =>
  `en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500 index 15
	eflags=442008d0<${eflags}>
	xflags=c000001<${xflags}>
	inet 172.20.10.4 netmask 0xfffffff0 broadcast 172.20.10.15
	type: Wi-Fi
`;
const PLAIN = "ACCEPT_RTADV,TXSTART,ARPLL";
const HOTSPOT = "ACCEPT_RTADV,EXPENSIVE,TXSTART";

/** Answers each command line. One without an answer never ends. */
const isMetered = (answers: Readonly<Record<string, string>>) => {
  const spawner = ChildProcessSpawner.make((command) => {
    const line = command._tag === "StandardCommand" ? [command.command, ...command.args] : [];
    const stdout = answers[line.join(" ")];
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: stdout === undefined ? Stream.never : Stream.make(new TextEncoder().encode(stdout)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
  return Effect.gen(function* () {
    return yield* (yield* DesktopNetworkCost.DesktopNetworkCost).isMetered();
  }).pipe(
    Effect.provide(
      DesktopNetworkCost.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "darwin"),
            Layer.succeed(HostProcess.Environment, {}),
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          ),
        ),
      ),
    ),
  );
};
const answers = (interfaces: string, en0: string, en7 = link(PLAIN)) => ({
  "/usr/sbin/scutil --nwi": network(interfaces),
  "/sbin/ifconfig -v en0": en0,
  "/sbin/ifconfig -v en7": en7,
});

describe("DesktopNetworkCost on a Mac", () => {
  it.effect.each([
    ["a phone hotspot", answers("en0", link(HOTSPOT)), true],
    ["a hotspot below a VPN", answers("utun4 en0", link(HOTSPOT)), true],
    ["Low Data Mode", answers("en0", link(PLAIN, "WOL,CONSTRAINED")), true],
    ["a plain network", answers("utun4 en0", link(PLAIN)), false],
    ["a cable that goes before a hotspot", answers("en7 en0", link(HOTSPOT)), false],
    ["no network", { "/usr/sbin/scutil --nwi": network("") }, true],
    ["only a VPN", { "/usr/sbin/scutil --nwi": network("utun4") }, true],
    ["other output", answers("en0", "ifconfig: interface en0 does not exist"), true],
    ["output of another macOS", { "/usr/sbin/scutil --nwi": "" }, true],
  ] as const)("on %s", ([, commands, metered]) =>
    Effect.gen(function* () {
      assert.equal(yield* isMetered(commands), metered);
    }),
  );

  it.effect("counts as metered when macOS does not answer", () =>
    Effect.gen(function* () {
      const asking = yield* Effect.forkChild(isMetered({}), { startImmediately: true });
      yield* TestClock.adjust("15 seconds");
      assert.equal(yield* Fiber.join(asking), true);
    }),
  );
});
