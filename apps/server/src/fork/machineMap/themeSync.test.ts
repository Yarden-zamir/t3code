import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { applyThemeSettings } from "./themeSync.ts";

const theme = (css: string | null) => ({
  json: { name: "Harbor", appearance: "dark", colors: { background: "#102030" } },
  css,
});

it.effect("writes only valid changed shared themes inside the themes folder", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-theme-sync-" });
    const themesDir = path.join(root, "themes");
    yield* fs.makeDirectory(themesDir);
    yield* fs.writeFileString(path.join(themesDir, "plain.css"), "old");
    yield* fs.writeFileString(path.join(themesDir, "same.json"), "untouched");
    const outside = path.join(root, "outside.json");
    yield* fs.writeFileString(outside, "outside");
    if (symlinksSupported) yield* fs.symlink(outside, path.join(themesDir, "linked.json"));

    yield* applyThemeSettings({
      settingsPath: path.join(root, "settings.json"),
      themesDir,
      changed: {
        sharedThemes: {
          harbor: theme("body {}"),
          // A null css removes the old css file.
          plain: theme(null),
          // Equal to the current value, so it is not written again.
          same: theme(null),
          "../escape": theme(null),
          "t3-code": theme(null),
          ocean: theme(null),
          linked: theme(null),
          colorless: { json: { name: "Plain", appearance: "dark" }, css: null },
        },
      },
      current: { sharedThemes: { same: theme(null) } },
    });

    const written = (yield* fs.readDirectory(themesDir)).toSorted();
    assert.deepEqual(written, [
      "harbor.css",
      "harbor.json",
      ...(symlinksSupported ? ["linked.json"] : []),
      "plain.json",
      "same.json",
    ]);
    assert.equal(yield* fs.readFileString(path.join(themesDir, "harbor.css")), "body {}");
    assert.equal(yield* fs.readFileString(path.join(themesDir, "same.json")), "untouched");
    assert.equal(yield* fs.readFileString(outside), "outside");
    assert.isFalse(yield* fs.exists(path.join(root, "escape.json")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
