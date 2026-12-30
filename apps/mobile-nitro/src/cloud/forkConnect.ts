/**
 * Fork: this build has no T3 Connect, so it never contacts Clerk, the relay or its push service.
 * Every other place reads this one switch.
 */
export const T3_CONNECT: boolean = false;

/** Settings without the rows that need T3 Connect. Push from own servers brings back notifications. */
export const withoutConnectRows = <
  Section extends { readonly rows: ReadonlyArray<{ id: string }> },
>(
  sections: ReadonlyArray<Section>,
): ReadonlyArray<Section> =>
  T3_CONNECT
    ? sections
    : sections.map((section) => ({
        ...section,
        rows: section.rows.filter(({ id }) => id !== "account" && id !== "notifications"),
      }));
