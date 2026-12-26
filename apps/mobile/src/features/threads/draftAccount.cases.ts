import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { ServerConfig } from "@t3tools/contracts/server";
import { act } from "react";
import { afterEach, expect, it } from "vite-plus/test";

import {
  describeUnavailableModelSelection,
  isModelSelectionUnavailable,
} from "../../lib/modelOptions";
import type { useNewTaskFlow } from "./new-task-flow-provider";

const IDS = ["claudeAgent", "second", "third"];
interface Change {
  readonly second?: object;
  readonly order?: ReadonlyArray<string>;
  readonly grouped?: boolean;
  readonly defaultOn?: string;
}
/** First is signed out, Second and Third are ready, all in one group. The default is Third. */
const configOf = ({ second, order = IDS, grouped = true, defaultOn = "third" }: Change) => ({
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { second: { driver: "claudeAgent" }, third: { driver: "claudeAgent" } },
    instanceRollover: {
      enabled: false,
      groups: grouped ? [{ id: "g", name: "Claude", instanceIds: order }] : [],
    },
    defaultModelSelection: { instanceId: defaultOn, model: "opus" },
  },
  providers: IDS.map((instanceId, index) => ({
    instanceId,
    driver: "claudeAgent",
    displayName: ["First", "Second", "Third"][index],
    enabled: true,
    installed: true,
    auth: { status: index === 0 ? "unauthenticated" : "authenticated" },
    models: [{ slug: "opus", name: "Opus", isCustom: false, capabilities: null }],
    ...(index === 1 ? second : {}),
  })),
});
type Screen = Disposable & {
  readonly current: ReturnType<typeof useNewTaskFlow>;
  readonly projects: ReadonlyArray<Parameters<ReturnType<typeof useNewTaskFlow>["setProject"]>[0]>;
  render(active: boolean): Promise<void>;
};

/** What a draft on Second does with each event. The mocks belong to the file that runs this. */
export function draftAccountCases(
  setup: () => Screen,
  setConfig: (config: object) => void,
  events: { readonly background: (screen: Screen) => Promise<void> },
) {
  // The apps' own Babel does not compile `using` outside a test file.
  const opened: Array<Screen> = [];
  const open = () => {
    const screen = setup();
    opened.push(screen);
    return screen;
  };
  afterEach(() => {
    for (const screen of opened.splice(0).reverse()) screen[Symbol.dispose]();
  });
  const toThird: Change = { order: ["third", "second", "claudeAgent"] };
  type Event = (screen: Screen) => void | Promise<void>;
  type Row = readonly [string, Change, string, string?, Event?];
  it.each<Row>([
    ["signs out", { second: { auth: { status: "unauthenticated" } } }, "second"],
    [
      "is turned off",
      { second: { enabled: false } },
      "second",
      "Model turned off for this project",
    ],
    ["is uninstalled", { second: { installed: false } }, "second", "Second model unavailable"],
    ["moves in its group", toThird, "second"],
    ["leaves with its group", { grouped: false }, "second"],
    ["is no default any more", { defaultOn: "claudeAgent" }, "second"],
    ["waits in the background", toThird, "second", undefined, events.background],
    [
      "gives way to a pick",
      {},
      "third",
      undefined,
      (it) => it.current.setSelectedModelKey("third:opus", []),
    ],
    [
      "gives way to a new project",
      toThird,
      "third",
      undefined,
      (it) => it.current.setProject(it.projects[1]!),
    ],
  ])("the first account of a draft %s", async (...row) => {
    const [, change, expected, reason, event] = row as unknown as Row;
    const screen = open();
    setConfig(configOf({}));
    await screen.render(true);
    expect(screen.current.selectedModel?.instanceId).toBe("second");
    const config = configOf(change);
    // A provider that is turned off is off in the settings too.
    if (change.second && "enabled" in change.second)
      Object.assign(config.settings.providerInstances.second, { enabled: false });
    setConfig(config);
    await act(async () => event?.(screen));
    await screen.render(true);
    const model = screen.current.selectedModel!;
    expect(model.instanceId).toBe(expected);
    const server = config as unknown as ServerConfig;
    const isBlocked = isModelSelectionUnavailable(server, model, null);
    expect(
      isBlocked ? describeUnavailableModelSelection(server, model, null).title : undefined,
    ).toBe(reason);
  });

  it("a picked account stays when it is turned off, and people without groups notice nothing", async () => {
    const screen = open();
    setConfig(configOf({}));
    await screen.render(true);
    await act(async () => screen.current.setSelectedModelKey("third:opus", []));
    const { providers, settings } = configOf({});
    const off = providers.map((it) => (it.instanceId === "third" ? { ...it, enabled: false } : it));
    const third = { driver: "claudeAgent", enabled: false };
    const providerInstances = { ...settings.providerInstances, third };
    setConfig({ providers: off, settings: { ...settings, providerInstances } });
    await screen.render(true);
    expect(screen.current.selectedModel?.instanceId).toBe("third");
    const ungrouped = open();
    setConfig(configOf({ grouped: false }));
    await ungrouped.render(true);
    expect(ungrouped.current.selectedModel?.instanceId).toBe("third");
    setConfig(configOf({ grouped: false, defaultOn: "second" }));
    await ungrouped.render(true);
    expect(ungrouped.current.selectedModel?.instanceId).toBe("second");
  });
}
