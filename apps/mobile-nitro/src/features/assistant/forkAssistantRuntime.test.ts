// oxlint-disable effecttsgo/node-builtin-import -- plain file reads in a Node test.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

/**
 * RuntimeHandover.kt uses parts of Nitro UI that an update may change. When this fails: compare the
 * file with its last version, and follow "Check the takeover" in docs/fork/operations.md. Then update
 * the hash.
 */
const RELIED_ON = {
  "nitro-ui-runtime/android/src/main/java/com/margelo/nitroui/runtime/NitroActivity.kt":
    "a57b6062c066f90c",
  "nitro-ui-runtime/android/src/main/java/com/margelo/nitroui/runtime/NitroSession.kt":
    "eeba8b02d2bb3954",
  "nitro-ui-runtime/android/src/main/java/com/margelo/nitroui/runtime/JSRuntime.kt":
    "236c435becf70328",
  "nitro-ui-renderer/android/src/main/java/com/margelo/nitro/renderer/AndroidHost.kt":
    "c30da5444f73e50b",
  "nitro-ui-renderer/android/src/main/java/com/margelo/nitro/renderer/HybridApplication.kt":
    "846bcab9296e844f",
  "nitro-ui-renderer/android/src/main/java/com/margelo/nitro/renderer/HybridWindow.kt":
    "87df30c304971004",
  "nitro-ui-renderer/android/src/main/java/com/margelo/nitro/renderer/HybridViewController.kt":
    "c15584bc7bc54849",
};

const APP = NodePath.resolve(import.meta.dirname, "../../..");
const read = (path: string) => NodeFS.readFileSync(NodePath.join(APP, path), "utf8");
const readFramework = (path: string) => read(NodePath.join("node_modules", path));

describe("the runtime that the assistant panel hands over", () => {
  it.each(Object.entries(RELIED_ON))("relies on an unchanged %s", (path, hash) => {
    const current = NodeCrypto.createHash("sha256").update(readFramework(path)).digest("hex");
    expect(current.slice(0, 16)).toBe(hash);
  });

  it("gets the main window before that starts a runtime of its own", () => {
    const module = JSON.parse(read("Modules/T3Assistant/package.json")) as {
      readonly nitroUI: { readonly android: { readonly activityInitializer: string } };
    };
    const handover = read(
      "Modules/T3Assistant/android/src/main/java/com/margelo/nitro/app/t3assistant/RuntimeHandover.kt",
    );
    const name = module.nitroUI.android.activityInitializer.split(".").at(-1);
    expect(handover).toContain(`object ${name} : NitroActivityInitializer`);
  });

  it("is used in one file only", () => {
    const folder = "Modules/T3Assistant/android/src/main/java/com/margelo/nitro/app/t3assistant";
    const others = NodeFS.readdirSync(NodePath.join(APP, folder)).filter(
      (name) => name !== "RuntimeHandover.kt",
    );
    for (const name of others) {
      expect(read(NodePath.join(folder, name))).not.toMatch(
        /nitroui\.runtime|AndroidHost\.(at|de)tach/,
      );
    }
  });
});
