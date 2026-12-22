import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as DesktopAppUpdate from "../desktopUpdate/DesktopAppUpdate.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSelfUpdate from "./selfUpdate.ts";
import * as ServiceLauncherClient from "./serviceLauncherClient.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "./serviceProtocol.ts";

/** A boot-service server whose fork release list, download and launcher record their order. */
const makeHarness = Effect.fnUntraced(function* (options: { readonly mode?: "desktop" } = {}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-self-update-fork-" });
  const order: string[] = [];
  const archive = new TextEncoder().encode("not really a tarball");
  const http = HttpClient.make((request) =>
    Effect.promise(async () => {
      const respond = (response: Response) => HttpClientResponse.fromWeb(request, response);
      if (request.url.startsWith("https://api.github.com/")) {
        order.push("index");
        return respond(Response.json([{ tag_name: "v1.1.0", assets: [{ name: "SHA256SUMS" }] }]));
      }
      if (request.url.endsWith("/SHA256SUMS")) {
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", archive));
        return respond(new Response(`${digest.toHex()}  t3-1.1.0-linux-x64.tar.gz\n`));
      }
      order.push("download");
      return respond(new Response(archive));
    }),
  );
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.gen(function* () {
        let stdout = "";
        if (input.command === "tar") {
          order.push("extract");
          const stagingDir = input.args[input.args.indexOf("-C") + 1]!;
          yield* fs.writeFileString(path.join(stagingDir, "t3"), "#!/bin/sh\n").pipe(Effect.orDie);
        } else if (input.command !== "busctl") {
          order.push("preflight");
          const launcherProtocol = SERVICE_LAUNCHER_PROTOCOL;
          stdout = JSON.stringify({ status: "ready", version: "1.1.0", launcherProtocol });
        }
        return {
          stdout,
          stderr: "",
          // No user bus: the unit directory falls back to XDG_CONFIG_HOME or ~/.config.
          code: ChildProcessSpawner.ExitCode(input.command === "busctl" ? 1 : 0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });
  const config = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
  );
  const selfUpdate = yield* ServerSelfUpdate.make().pipe(
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
    Effect.provideService(ServiceLauncherClient.ServiceLauncherClient, {
      managed: true,
      protocol: SERVICE_LAUNCHER_PROTOCOL,
      requestUpdate: () =>
        Effect.sync(() => {
          order.push("accept");
          return "launcher-id";
        }),
      prepareTrial: () => Effect.undefined,
    }),
    Effect.provideService(DesktopAppUpdate.DesktopAppUpdate, {
      available: false,
    } as DesktopAppUpdate.DesktopAppUpdate["Service"]),
    Effect.provideService(HttpClient.HttpClient, http),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.Architecture, "x64"),
    Effect.provide(
      Layer.merge(
        ServerConfig.layer({ ...config, mode: options.mode ?? "web" }),
        ManagedPolicy.layerTest(),
      ),
    ),
  );
  return { selfUpdate, order };
});

it.layer(NodeServices.layer)("server self update", (it) => {
  // regression: #5181 make remote updates rollback-safe
  it.effect("rejects invalid versions and desktop-managed servers before staging", () =>
    Effect.gen(function* () {
      const web = yield* makeHarness();
      expect(
        (yield* web.selfUpdate.update({ targetVersion: "latest" }).pipe(Effect.flip)).reason,
      ).toBe("'latest' is not an exact t3 version.");
      const desktop = yield* makeHarness({ mode: "desktop" });
      expect(
        (yield* desktop.selfUpdate.update({ targetVersion: "1.1.0" }).pipe(Effect.flip)).reason,
      ).toContain("desktop app");
      // Fork: a fork desktop app has no Stable track to switch to.
      expect(
        (yield* desktop.selfUpdate
          .update({ targetVersion: "1.1.0", channel: "latest" })
          .pipe(Effect.flip)).reason,
      ).toBe("This machine updates only to fork releases.");
      expect([...web.order, ...desktop.order]).toEqual([]);
    }),
  );

  // Fork: the fork release is chosen first, so the track check sees the release that installs.
  it.effect("installs the newer fork release for a request on the other track", () =>
    Effect.gen(function* () {
      const { selfUpdate, order } = yield* makeHarness();
      const result = yield* selfUpdate.update({ targetVersion: "0.1.5-nightly.20261028.1" });
      expect(result.updateId).toBe("launcher-id");
      expect(order).toEqual(["index", "download", "extract", "preflight", "accept"]);
    }),
  );

  it.effect("checks the fork release again before it reuses a staged version", () =>
    Effect.gen(function* () {
      const { selfUpdate, order } = yield* makeHarness();
      yield* selfUpdate.update({ targetVersion: "1.1.0", stageOnly: true });
      expect(order).toEqual(["index", "download", "extract", "preflight"]);
      yield* selfUpdate.update({ targetVersion: "1.1.0" });
      expect(order.slice(4)).toEqual(["index", "preflight", "accept"]);
    }),
  );
});
