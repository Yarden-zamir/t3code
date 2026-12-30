import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as VcsDriverRegistry from "./VcsDriverRegistry.ts";
import * as VcsProcess from "./VcsProcess.ts";

const PlatformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

/** The registry over the real Git, with a count of its launches. */
const makeRegistry = Effect.gen(function* () {
  const real = yield* VcsProcess.VcsProcess;
  let launches = 0;
  const counted = VcsProcess.VcsProcess.of({
    ...real,
    run: (input) => {
      launches++;
      return real.run(input);
    },
  });
  const context = yield* Layer.build(
    VcsDriverRegistry.layer.pipe(Layer.provide(Layer.succeed(VcsProcess.VcsProcess, counted))),
  );
  const registry = yield* VcsDriverRegistry.VcsDriverRegistry.pipe(Effect.provide(context));
  return {
    root: (cwd: string) =>
      registry.detect({ cwd }).pipe(Effect.map((handle) => handle?.repository.rootPath ?? null)),
    launchesOf: <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const before = launches;
        yield* work;
        return launches - before;
      }),
  };
});

describe("a checkout behind a symlink", () => {
  it.effect("follows the symlink to another checkout, without more Git launches", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const base = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-alias-" }));
      for (const name of ["a", "b"]) {
        yield* fs.makeDirectory(`${base}/${name}/packages/web`, { recursive: true });
        yield* spawner.exitCode(ChildProcess.make("git", ["init", "-q", `${base}/${name}`]));
      }
      yield* fs.makeDirectory(`${base}/plain`);
      const alias = `${base}/current`;
      const nested = `${alias}/packages/web`;
      const pointTo = (name: string) =>
        fs
          .remove(alias, { force: true })
          .pipe(Effect.andThen(fs.symlink(`${base}/${name}`, alias)));

      const registry = yield* makeRegistry;
      yield* pointTo("a");
      expect(yield* registry.root(alias)).toBe(`${base}/a`);
      expect(yield* registry.root(nested)).toBe(`${base}/a`);

      yield* pointTo("b");
      expect(yield* registry.root(alias)).toBe(`${base}/b`);
      expect(yield* registry.root(nested)).toBe(`${base}/b`);

      yield* pointTo("plain");
      expect(yield* registry.root(alias)).toBeNull();
      yield* pointTo("a");
      expect(yield* registry.root(alias)).toBe(`${base}/a`);

      const again = Effect.forEach(
        [alias, nested, `${base}/a`, `${base}/a/packages/web`, `${base}/plain`],
        registry.root,
      );
      yield* again;
      expect(yield* registry.launchesOf(again)).toBe(0);
    }).pipe(
      Effect.provide(VcsProcess.layer.pipe(Layer.provideMerge(PlatformLayer))),
      Effect.scoped,
    ),
  );
});
