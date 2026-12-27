/**
 * Fork: one icon per kind of provider, shared by all machines (`providerTypeIcons`). The server
 * resolves it for each instance, so clients read only the snapshot.
 */
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  ForwardCompatibleUnion,
  isUnknownUnionMember,
  type UnknownUnionMember,
} from "./baseSchemas.ts";
import { ProviderInstanceCustomIcon, ReceivedProviderInstanceIcon } from "./projectIcon.ts";

/** Settings go to every client, and one image icon can be 16 KB. */
const PROVIDER_TYPE_ICONS_MAX = 32;

/** By `providerTypeKey`. An icon kind of a newer build is left out, so the logo shows. */
export const ProviderTypeIcons = Schema.Record(Schema.String, ReceivedProviderInstanceIcon).pipe(
  Schema.decodeTo(
    Schema.Record(Schema.String, Schema.toType(ProviderInstanceCustomIcon)).check(
      Schema.isMaxProperties(PROVIDER_TYPE_ICONS_MAX),
    ),
    SchemaTransformation.transform<
      Readonly<Record<string, ProviderInstanceCustomIcon>>,
      Readonly<Record<string, ProviderInstanceCustomIcon | null>>
    >({
      decode: (icons) =>
        Object.fromEntries(
          Object.entries(icons).flatMap(([key, icon]) => (icon ? [[key, icon] as const] : [])),
        ),
      encode: (icons) => icons,
    }),
  ),
);
export type ProviderTypeIcons = typeof ProviderTypeIcons.Type;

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

const [lucide, emoji, monogram, image] = ProviderInstanceCustomIcon.members;
const fromType = { fromType: Schema.optionalKey(Schema.Boolean) };
const snapshotIconMembers = [
  Schema.Struct({ ...lucide.fields, ...fromType }),
  Schema.Struct({ ...emoji.fields, ...fromType }),
  Schema.Struct({ ...monogram.fields, ...fromType }),
  Schema.Struct({ ...image.fields, ...fromType }),
] as const;

/**
 * The icon on a snapshot. `fromType` marks the icon of the kind, which several accounts share, so
 * a client keeps the initials badge. An older client drops the mark and shows it like an own icon.
 */
export const ProviderSnapshotIcon = Schema.Union(snapshotIconMembers);
export type ProviderSnapshotIcon = typeof ProviderSnapshotIcon.Type;

export const ReceivedProviderSnapshotIcon = ForwardCompatibleUnion(
  snapshotIconMembers,
  "kind",
).pipe(
  Schema.decodeTo(
    Schema.NullOr(Schema.toType(ProviderSnapshotIcon)),
    SchemaTransformation.transform<
      ProviderSnapshotIcon | null,
      ProviderSnapshotIcon | UnknownUnionMember<"kind">
    >({
      decode: (icon) => (isUnknownUnionMember(icon) ? null : icon),
      encode: (icon) => icon as ProviderSnapshotIcon,
    }),
  ),
);

export const isProviderTypeIcon = (icon: ProviderSnapshotIcon | null | undefined): boolean =>
  icon?.fromType === true;

/** One account can be on two machines: its own icon on either one wins over the icon of the kind. */
export const preferOwnProviderIcon = <Icon extends ProviderSnapshotIcon | null | undefined>(
  left: Icon,
  right: Icon,
): Icon => (left && (!isProviderTypeIcon(left) || !right) ? left : (right ?? left));
