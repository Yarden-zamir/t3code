import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { openItemsFirst, openThreadsFirst } from "@t3tools/client-runtime/fork/openThreadsFirst";
import { insertLead } from "@t3tools/client-runtime/state/thread-search";
import {
  foldSearchQuery,
  isMessagePhraseMatch,
  isNamePhraseMatch,
  PALETTE_SECONDARY_LIMIT,
  PALETTE_THREAD_LIMIT,
  rankSearchGroups,
  scoreSearchTerms,
  scoreThreadSearch,
  type SearchMatchHint,
  type SearchRange,
  type SearchTermsMatch,
  type ThreadSearchSubject,
} from "@t3tools/shared/paletteSearch";
import { parseCommandPaletteQuery } from "@t3tools/shared/forkPaletteQuery";

export interface CommandPaletteItem {
  readonly key: string;
  readonly kind: "action" | "project" | "thread";
  readonly project?: EnvironmentProject;
  readonly title: string;
  readonly detail?: string;
  readonly searchTerms: ReadonlyArray<string>;
  /** Thread rows rank by match quality and use instead of by `searchTerms`. */
  readonly threadSearch?: ThreadSearchSubject;
  /** Listed last in its group, as the thread already open. */
  readonly secondary?: boolean;
  readonly run: () => void;
}

export interface CommandPaletteResult extends CommandPaletteItem {
  /** Listed because its messages match; the row shows the message snippet. */
  readonly fromMessages?: boolean;
  /** The message match listed among the threads, so it takes no "In messages" heading. */
  readonly leads?: boolean;
  /** Matched only by its project or environment name; the leading message match goes above it. */
  readonly contextOnly?: boolean;
  /** Title ranges the query matched, for highlighting. */
  readonly titleRanges?: ReadonlyArray<SearchRange>;
  /** Shown in place of the detail when the match is not in the title. */
  readonly matchHint?: SearchMatchHint;
}

/**
 * Names holding the whole query, then exact message phrases, precede weaker matches,
 * as in the web and RN palette.
 */
export function filterCommandPaletteItems(
  items: ReadonlyArray<CommandPaletteItem>,
  query: string,
  messageMatchKeys: ReadonlyArray<string>,
  now = Date.now(),
  currentMessageMatches?: ReadonlyMap<string, { readonly quality?: number | undefined }>,
  /** The key of the message match that leads; see `leadFor`. */
  leadKey: string | null = null,
): CommandPaletteResult[] {
  const { filter, search } = parseCommandPaletteQuery(query);
  const actionsOnly = filter === "actions";
  // Fork: `@` lists open threads before settled ones.
  const threadsOnly = filter === "threads";
  const normalizedQuery = foldSearchQuery(filter ? search : query);
  // Fork: `@` keeps only threads.
  const keptKind = actionsOnly ? "action" : filter === "threads" ? "thread" : null;
  const candidates = keptKind ? items.filter((item) => item.kind === keptKind) : items;
  if (!normalizedQuery) {
    return threadsOnly
      ? openItemsFirst(candidates)
      : candidates.filter((item) => item.kind !== "project");
  }

  const kinds = ["action", "thread", "project"] as const;
  const groups = rankSearchGroups(
    kinds.map((kind) => ({ group: kind, items: candidates.filter((item) => item.kind === kind) })),
    (
      item,
      options,
    ):
      | (SearchTermsMatch & {
          explain?: () => SearchMatchHint | undefined;
          contextOnly?: boolean;
        })
      | null => {
      const match = item.threadSearch
        ? scoreThreadSearch(normalizedQuery, item.threadSearch, now, options)
        : scoreSearchTerms(normalizedQuery, [item.title, ...item.searchTerms], options);
      return match && item.secondary ? { ...match, groupQuality: 0 } : match;
    },
  );
  const threadsMatch = groups.some(({ group }) => group === "thread");
  const settledKeys = new Set(
    threadsOnly ? items.flatMap((item) => (item.threadSearch?.settled ? item.key : [])) : [],
  );
  const phraseKeys = new Set(
    currentMessageMatches
      ? messageMatchKeys.filter(
          (key) =>
            !settledKeys.has(key) && isMessagePhraseMatch(currentMessageMatches.get(key)?.quality),
        )
      : [],
  );
  const namePhrases: CommandPaletteResult[] = [];
  const ranked: CommandPaletteResult[] = [];
  for (const { group, ranked: entries } of groups) {
    const limit =
      group === "thread"
        ? PALETTE_THREAD_LIMIT
        : threadsMatch && !actionsOnly
          ? PALETTE_SECONDARY_LIMIT
          : entries.length;
    let remaining = limit;
    for (const { item, match } of (threadsOnly ? openThreadsFirst(entries) : [...entries]).sort(
      (left, right) => Number(left.item.secondary ?? false) - Number(right.item.secondary ?? false),
    )) {
      if (remaining === 0) break;
      const namePhrase =
        !item.secondary &&
        !settledKeys.has(item.key) &&
        phraseKeys.size > 0 &&
        isNamePhraseMatch(match.quality);
      if (!namePhrase && phraseKeys.has(item.key)) continue;
      const matchHint = match.explain?.();
      const result = {
        ...item,
        titleRanges: match.ranges,
        ...(matchHint ? { matchHint } : {}),
        ...(match.contextOnly ? { contextOnly: true } : {}),
      };
      (namePhrase ? namePhrases : ranked).push(result);
      remaining -= 1;
    }
  }
  if (actionsOnly || messageMatchKeys.length === 0) return ranked;

  const listed = new Set([...namePhrases, ...ranked].map((item) => item.key));
  const threadByKey = new Map(
    items.filter((item) => item.kind === "thread").map((item) => [item.key, item]),
  );
  const phrases: CommandPaletteResult[] = [];
  const fromMessages: CommandPaletteResult[] = [];
  const found = messageMatchKeys.flatMap((key) => threadByKey.get(key) ?? []);
  for (const item of threadsOnly ? openItemsFirst(found) : found) {
    if (listed.has(item.key)) continue;
    (phraseKeys.has(item.key) ? phrases : fromMessages).push({ ...item, fromMessages: true });
  }
  const lead = ranked.some((item) => item.contextOnly)
    ? fromMessages.find((item) => item.key === leadKey)
    : undefined;
  if (lead === undefined) return [...namePhrases, ...phrases, ...ranked, ...fromMessages];
  return [
    ...namePhrases,
    ...phrases,
    ...insertLead(ranked, { ...lead, leads: true }, (item) => item.contextOnly === true),
    ...fromMessages.filter((item) => item !== lead),
  ];
}

export function nextPaletteIndex(index: number, direction: -1 | 1, count: number): number {
  return count === 0 ? 0 : (index + direction + count) % count;
}
