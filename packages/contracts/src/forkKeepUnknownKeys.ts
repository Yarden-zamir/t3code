import * as Schema from "effect/Schema";

/**
 * Fork: keeps the keys that a newer version stored, through each read and save here. The type stays
 * closed to catch misspellings. `keepUnknownOverrideKeys` of `settings.ts` does the same, and that
 * module imports the fork settings.
 */
export const keepUnknownKeys = <Entry extends Schema.Struct<Schema.Struct.Fields>>(
  entry: Entry,
): Schema.Codec<
  Entry["Type"],
  Entry["Encoded"],
  Entry["DecodingServices"],
  Entry["EncodingServices"]
> => Schema.StructWithRest(entry, [Schema.Record(Schema.String, Schema.Unknown)]);
