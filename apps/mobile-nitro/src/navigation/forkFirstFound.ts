/** The first lookup that finds something, or null once all found nothing or the time is over. */
export function firstFound<A>(
  lookups: ReadonlyArray<Promise<A | null>>,
  timeoutMs: number,
): Promise<A | null> {
  return new Promise((resolve) => {
    let open = lookups.length;
    const finish = (found: A | null) => {
      clearTimeout(timer);
      resolve(found);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const ended = (found: A | null) => {
      open -= 1;
      if (found !== null || open === 0) finish(found);
    };
    if (open === 0) finish(null);
    for (const lookup of lookups) lookup.then(ended, () => ended(null));
  });
}
