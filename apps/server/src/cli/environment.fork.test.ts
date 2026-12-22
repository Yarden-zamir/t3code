import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestConsole from "effect/testing/TestConsole";
import { CliError } from "effect/cli";
import { runCliWith } from "../binCli.ts";
import { MANUAL_LINK_REFUSAL } from "../fork/machineMap/machineAccess.ts";

const layerCliRuntime = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
);

const runCli = (args: ReadonlyArray<string>) => runCliWith(args, { version: "0.0.0" });

it.effect(
  "rejects a blank environment id during unlink argument parsing without opening state",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-environment-unlink-cli-" });

        const error = yield* runCli(["environment", "unlink", "--base-dir", baseDir, " "]).pipe(
          Effect.flip,
        );

        expect(CliError.isCliError(error)).toBe(true);
        if (!CliError.isCliError(error) || error._tag !== "ShowHelp") {
          expect.unreachable(`Expected ShowHelp, got ${String(error)}`);
        }
        expect(error.errors[0]).toMatchObject({
          _tag: "InvalidValue",
          option: "environment-id",
          value: " ",
        });
        expect(yield* fs.readDirectory(baseDir)).toEqual([]);

        // Fork (MM-1921): a padded nonblank ID passes parsing and reaches the kitshn refusal.
        const refused = yield* runCli([
          "environment",
          "unlink",
          "--base-dir",
          baseDir,
          " env-123 ",
        ]).pipe(Effect.flip);
        expect(refused).toMatchObject({ _tag: "UserError", userMessage: MANUAL_LINK_REFUSAL });
      }),
    ).pipe(Effect.provide(Layer.mergeAll(layerCliRuntime, TestConsole.layer))),
);
