import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ProjectScript } from "./project.ts";

describe("ProjectScript", () => {
  const decodeProjectScript = Schema.decodeUnknownSync(ProjectScript);
  const encodeProjectScript = Schema.encodeSync(ProjectScript);
  const base = {
    id: "nav",
    name: "Navgator",
    command: "bash nav.sh",
    icon: "play" as const,
    runOnWorktreeCreate: false,
  };

  it("round-trips a global shortcut and the background choice without adding them to legacy scripts", () => {
    const script = { ...base, globalShortcut: "CommandOrControl+Alt+N", runInBackground: true };
    expect(decodeProjectScript(script)).toEqual(script);
    expect(encodeProjectScript(script)).toEqual(script);
    expect(decodeProjectScript(base)).toEqual(base);
    expect(() => decodeProjectScript({ ...base, globalShortcut: " " })).toThrow();
  });
});
