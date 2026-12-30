/**
 * Fork: the share of settings saved for all machines through kitshn (MM-411), from the apps. A
 * share carries the exact values of saves that worked. A failed one is not repeated by itself:
 * the user gets a notice with "Try again".
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isMachineLocalSetting,
  type SettingValues,
  withoutMachineLocalSettings,
} from "@t3tools/contracts/machineMap";
import type {
  MachineMapShareSettingsInput,
  MachineMapShareSettingsResult,
} from "@t3tools/contracts/machineMapClient";
import { ServerSettings } from "@t3tools/contracts/settings";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Schema from "effect/Schema";

export interface SettingsShare {
  /** The one environment that gives the values to kitshn. */
  readonly environmentId: EnvironmentId;
  readonly server: SettingValues;
  readonly client: SettingValues;
  /** The other environments that saved the same values. */
  readonly others: ReadonlyMap<EnvironmentId, SettingValues>;
}

const encodeServerSettings = Schema.encodeSync(ServerSettings);

/** The values of `keys` in the answer of a save, without those that belong to one machine. */
export function savedSettingValues(
  saved: ServerSettings,
  keys: ReadonlyArray<string>,
): SettingValues {
  const encoded: SettingValues = { ...encodeServerSettings(saved) };
  return Object.fromEntries(
    keys.flatMap((key) =>
      encoded[key] === undefined || isMachineLocalSetting("server", key)
        ? []
        : [[key, encoded[key]]],
    ),
  );
}

/** The share of `saved`, the values of each environment whose save worked; null without a value. */
export function settingsShare(input: {
  readonly saved: ReadonlyMap<EnvironmentId, SettingValues>;
  readonly preferred: EnvironmentId | null;
  readonly client?: SettingValues;
}): SettingsShare | null {
  const { saved, preferred } = input;
  const environmentId =
    preferred !== null && saved.has(preferred) ? preferred : ([...saved.keys()][0] ?? preferred);
  if (environmentId === null) return null;
  const server = saved.get(environmentId) ?? {};
  const client = Object.fromEntries(
    Object.entries(withoutMachineLocalSettings("client", input.client ?? {})).filter(
      ([, value]) => value !== undefined,
    ),
  );
  if (Object.keys(server).length === 0 && Object.keys(client).length === 0) return null;
  const others = new Map(
    [...saved].flatMap(([id, values]) => {
      // An environment with another value takes the shared one when it comes from kitshn.
      const same = Object.entries(values).filter(
        ([key, value]) => stableStringify(value) === stableStringify(server[key]),
      );
      return id === environmentId || same.length === 0 ? [] : [[id, Object.fromEntries(same)]];
    }),
  );
  return { environmentId, server, client, others };
}

const without = (values: SettingValues, newer: SettingValues): SettingValues =>
  Object.fromEntries(Object.entries(values).filter(([key]) => !Object.hasOwn(newer, key)));
const isEmpty = (values: SettingValues) => Object.keys(values).length === 0;

/** `share` without the settings that `newer` shares again, or null when none is left. */
const superseded = (share: SettingsShare, newer: SettingsShare): SettingsShare | null => {
  const again = (values: SettingValues, by: SettingValues) =>
    Object.keys(values).some((key) => Object.hasOwn(by, key));
  if (!again(share.server, newer.server) && !again(share.client, newer.client)) return share;
  const server = without(share.server, newer.server);
  const client = without(share.client, newer.client);
  if (isEmpty(server) && isEmpty(client)) return null;
  const others = new Map(
    [...share.others].map(([id, values]) => [id, without(values, newer.server)] as const),
  );
  return { ...share, server, client, others };
};
const merged = (share: SettingsShare, newer: SettingsShare): SettingsShare => {
  const rest = superseded(share, newer);
  if (rest === null) return newer;
  const ids = new Set([...rest.others.keys(), ...newer.others.keys()]);
  return {
    environmentId: newer.environmentId,
    server: { ...rest.server, ...newer.server },
    client: { ...rest.client, ...newer.client },
    others: new Map(
      [...ids].map((id) => [id, { ...rest.others.get(id), ...newer.others.get(id) }]),
    ),
  };
};

/** A setting key as words, such as "Branch name prefix". */
const settingName = (key: string) => {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * Sends one share at a time. A slider saves at each step, so saves during a share go together
 * afterwards, with the last value of each setting.
 */
export function createSettingsSharer(options: {
  /** The answer, or null when the call failed or got none in time. */
  readonly send: (
    environmentId: EnvironmentId,
    input: MachineMapShareSettingsInput,
  ) => Promise<MachineMapShareSettingsResult | null>;
  /** Runs before the values can come back from kitshn. */
  readonly onSend?: (share: SettingsShare) => void;
  /** Shows one notice. Returns how to close it. */
  readonly showFailure: (names: string, tryAgain: () => void) => () => void;
  /** Between two shares, so that a slider makes few revisions. */
  readonly pause: () => Promise<void>;
}) {
  let queue: ReadonlyArray<SettingsShare> = [];
  let failures: ReadonlyArray<{ readonly share: SettingsShare; readonly close: () => void }> = [];
  let running = false;

  const fail = (failed: SettingsShare) => {
    const share = queue.reduce<SettingsShare | null>(
      (rest, newer) => rest && superseded(rest, newer),
      failed,
    );
    if (share === null) return;
    const names = [...Object.keys(share.server), ...Object.keys(share.client)].map(settingName);
    const failure = { share, close: options.showFailure(names.join(", "), () => add(share)) };
    failures = [...failures, failure];
  };
  const send = async (share: SettingsShare) => {
    options.onSend?.(share);
    // First, because the values can reach another machine through kitshn at once.
    await Promise.all(
      [...share.others].map(([id, saved]) => options.send(id, { server: [], client: {}, saved })),
    );
    const { server, client } = share;
    const input = { server: Object.keys(server), serverValues: server, client };
    const result = await options.send(share.environmentId, input);
    if (result === null || result.failed === true) fail(share);
  };
  const run = async () => {
    if (running) return;
    running = true;
    for (let next = queue[0]; next !== undefined; next = queue[0]) {
      queue = queue.slice(1);
      await send(next);
      await options.pause();
    }
    running = false;
  };
  const add = (share: SettingsShare) => {
    const last = queue.at(-1);
    queue =
      last?.environmentId === share.environmentId
        ? [...queue.slice(0, -1), merged(last, share)]
        : [...queue, share];
    // An old notice must not offer an old value.
    const before = failures;
    failures = [];
    for (const failure of before) {
      const rest = superseded(failure.share, share);
      if (rest === failure.share) failures = [...failures, failure];
      else {
        failure.close();
        if (rest !== null) fail(rest);
      }
    }
    void run();
  };
  return add;
}
