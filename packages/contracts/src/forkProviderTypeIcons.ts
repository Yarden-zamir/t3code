/**
 * Fork: one icon per kind of provider, shared by all machines (`providerTypeIcons`). The server
 * resolves it for each instance, so clients read only the snapshot.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Tuple from "effect/Tuple";

import { ProviderInstanceCustomIcon, ReceivedProviderInstanceIcon } from "./projectIcon.ts";

/** Each account of a kind carries the icon in its snapshot, so the icon stays small. */
export const PROVIDER_TYPE_IMAGE_MAX_BYTES = 4 * 1024;
const PROVIDER_TYPE_ICONS_MAX = 16;

/**
 * By `providerTypeKey`. The entries stay raw: a damaged one must not fail the whole settings file,
 * and one of a newer build must survive a save here. `providerTypeIcon` decodes an entry.
 */
export const ProviderTypeIcons = Schema.Record(Schema.String, Schema.Unknown).pipe(
  Schema.catchDecoding(() => Effect.succeedSome({})),
);
export type ProviderTypeIcons = typeof ProviderTypeIcons.Type;

/** The size of an image, or infinity for broken base64. A stored icon of an account may be broken. */
const imageBytes = (data: string) =>
  data.length % 4 === 0 ? (data.replace(/=+$/, "").length * 3) >> 2 : Infinity;

const decodeIcon = Schema.decodeUnknownOption(ReceivedProviderInstanceIcon);
/** None is a damaged or too large entry. Null is an icon kind of a newer build. */
const readEntry = (entry: unknown) =>
  decodeIcon(entry).pipe(
    Option.filter(
      (icon) =>
        JSON.stringify(entry).length <= 2 * PROVIDER_TYPE_IMAGE_MAX_BYTES &&
        (icon?.kind !== "image" || imageBytes(icon.data) <= PROVIDER_TYPE_IMAGE_MAX_BYTES),
    ),
  );

export const ProviderTypeIconsPatch = Schema.Record(Schema.String, Schema.Unknown).check(
  Schema.isMaxProperties(PROVIDER_TYPE_ICONS_MAX),
  Schema.makeFilter(
    (icons) =>
      Object.values(icons).every((entry) => Option.isSome(readEntry(entry))) ||
      `An icon is damaged or larger than ${PROVIDER_TYPE_IMAGE_MAX_BYTES / 1024} KB.`,
  ),
);

export const providerTypeIcon = (icons: ProviderTypeIcons | undefined, key: string | null) =>
  icons && key !== null && Object.hasOwn(icons, key)
    ? Option.getOrNull(readEntry(icons[key]))
    : null;

/** The map to save after one icon changed. Damaged entries go, so they cannot block the save. */
export const withProviderTypeIcon = (
  icons: ProviderTypeIcons,
  key: string,
  icon: ProviderInstanceCustomIcon | null,
): ProviderTypeIcons => {
  const kept = Object.entries(icons).filter(
    ([other, entry]) => other !== key && Option.isSome(readEntry(entry)),
  );
  return Object.fromEntries(icon ? [...kept, [key, icon]] : kept);
};

/** The driver, or `acpRegistry:<agent id>`. Null for an ACP agent that runs by its own command. */
export function providerTypeKey(instance: {
  readonly driver: string;
  readonly config?: unknown;
}): string | null {
  if (instance.driver !== "acpRegistry") return instance.driver;
  const { source, agentId } = (instance.config ?? {}) as Record<string, unknown>;
  const agent = typeof agentId === "string" ? agentId.trim() : "";
  return source === "local" || agent === "" ? null : `acpRegistry:${agent}`;
}

/**
 * The icon on a snapshot. `fromType` marks the icon of the kind, which several accounts share, so
 * a client keeps the initials badge. An older client drops the mark and shows it like an own icon.
 */
export const ProviderSnapshotIcon = ProviderInstanceCustomIcon.mapMembers(
  Tuple.map(Schema.fieldsAssign({ fromType: Schema.optionalKey(Schema.Boolean) })),
);
export type ProviderSnapshotIcon = typeof ProviderSnapshotIcon.Type;

/** Null is an icon kind of a newer build. */
export const ReceivedProviderSnapshotIcon = Schema.NullOr(ProviderSnapshotIcon).pipe(
  Schema.catchDecoding(() => Effect.succeedSome(null)),
);

export const isProviderTypeIcon = (icon: ProviderSnapshotIcon | null | undefined): boolean =>
  icon?.fromType === true;
