import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Option from "effect/Option";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import { PrimaryConnectionTarget } from "../connection/model.ts";
import { machineMapEnvironmentEntry } from "./environmentLabel.ts";

const ENTRY: ConnectionCatalogEntry = {
  target: new PrimaryConnectionTarget({
    environmentId: EnvironmentId.make("environment:label"),
    label: "My saved name",
    httpBaseUrl: "https://example.test",
    wsBaseUrl: "wss://example.test",
  }),
  enabled: true,
  profile: Option.none(),
};

const config = (labelFromKitshn: boolean | undefined) =>
  ({
    environment: {
      label: "Mac",
      ...(labelFromKitshn === undefined ? {} : { labelFromKitshn }),
    },
    // Decoding fills the fork default in, also for an upstream server that never sent it.
    settings: { environmentLabelFromMachineMap: true },
  }) as unknown as ServerConfig;

describe("machineMapEnvironmentEntry", () => {
  it("renames the saved entry only when the server marks its label as the kitshn name", () => {
    expect(machineMapEnvironmentEntry(ENTRY, config(true)).target.label).toBe("Mac");
    expect(machineMapEnvironmentEntry(ENTRY, config(false))).toBe(ENTRY);
    // An upstream server, or a fork server from before the mark.
    expect(machineMapEnvironmentEntry(ENTRY, config(undefined))).toBe(ENTRY);
  });
});
