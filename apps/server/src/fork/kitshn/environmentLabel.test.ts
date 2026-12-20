import { expect, it } from "vite-plus/test";

import { kitshnEnvironmentLabel } from "./environmentLabel.ts";

it("uses the kitshn machine name only while the setting is on, kitshn named it and no name is set", () => {
  expect(kitshnEnvironmentLabel(true, "", "Mac")).toBe("Mac");
  expect(kitshnEnvironmentLabel(false, "", "Mac")).toBeUndefined();
  expect(kitshnEnvironmentLabel(true, "Work laptop", "Mac")).toBeUndefined();
  expect(kitshnEnvironmentLabel(true, "", "  ")).toBeUndefined();
  expect(kitshnEnvironmentLabel(true, "", null)).toBeUndefined();
});
