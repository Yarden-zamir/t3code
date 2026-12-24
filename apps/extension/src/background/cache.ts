import type {
  BrowserExtensionAppearance,
  BrowserExtensionThreadCard,
} from "@t3tools/contracts/forkExtension";

type Cards = ReadonlyArray<BrowserExtensionThreadCard>;

const APPEARANCE_KEY = "t3ExtensionAppearanceV1";
const MATCHES_KEY = "t3ExtensionMatchesV1";
// Cards carry favicon data URLs; this bound keeps the cache well under storage.session's 10 MB quota.
const MAX_CACHED_MATCHES = 100;

let matches: Map<string, Cards> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

// storage.session survives service-worker restarts, so a cold worker still answers from cache.
async function loadMatches(): Promise<Map<string, Cards>> {
  if (!matches) {
    const raw = (await chrome.storage.session.get(MATCHES_KEY))[MATCHES_KEY];
    matches = new Map(Array.isArray(raw) ? (raw as Array<[string, Cards]>) : []);
  }
  return matches;
}

export async function readCachedMatches(
  keys: ReadonlyArray<string>,
): Promise<Record<string, Cards>> {
  const cache = await loadMatches();
  const found: Record<string, Cards> = {};
  for (const key of keys) {
    const cards = cache.get(key);
    if (cards) found[key] = cards;
  }
  return found;
}

export async function writeCachedMatches(entries: Readonly<Record<string, Cards>>): Promise<void> {
  const cache = await loadMatches();
  for (const [key, cards] of Object.entries(entries)) {
    cache.delete(key);
    cache.set(key, cards);
  }
  for (const key of cache.keys()) {
    if (cache.size <= MAX_CACHED_MATCHES) break;
    cache.delete(key);
  }
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void chrome.storage.session.set({ [MATCHES_KEY]: [...cache] }).catch(() => undefined);
  }, 1_000);
}

export async function loadCachedAppearances(): Promise<
  Readonly<Record<string, BrowserExtensionAppearance>>
> {
  const raw = (await chrome.storage.local.get(APPEARANCE_KEY))[APPEARANCE_KEY];
  return raw && typeof raw === "object" ? (raw as Record<string, BrowserExtensionAppearance>) : {};
}

export async function saveCachedAppearance(
  endpointId: string,
  appearance: BrowserExtensionAppearance,
): Promise<void> {
  const current = await loadCachedAppearances();
  await chrome.storage.local.set({ [APPEARANCE_KEY]: { ...current, [endpointId]: appearance } });
}
