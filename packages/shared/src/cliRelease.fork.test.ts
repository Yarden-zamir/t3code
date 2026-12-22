import { describe, expect, it } from "vite-plus/test";
import { newestCliReleaseVersion } from "./cliRelease.ts";

describe("cliRelease", () => {
  it("compares build numbers even when the release list is out of order", () => {
    const releases = [
      { tag_name: "v1.2.4-nightly.20260912.9" },
      { tag_name: "v1.2.4-nightly.20260912.11", draft: true },
      { tag_name: "v1.2.4-nightly.20260912.10" },
      { tag_name: "v1.2.4-nightly.20260911.99" },
    ];
    expect(newestCliReleaseVersion(releases, "nightly")).toBe("1.2.4-nightly.20260912.10");
  });
});
