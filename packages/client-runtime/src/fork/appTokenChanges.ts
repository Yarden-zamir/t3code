/**
 * Fork: what a person does with the tokens and the machines of a phone wins over a repair that
 * already runs. Each of these acts counts here, and the repair applies nothing it read before one.
 */
let changes = 0;

/** A person changed a token or used an invite. */
export function noteAppTokenChange(): void {
  changes += 1;
}

/** Tells later if `noteAppTokenChange` ran after this call. */
export function watchAppTokenChanges(): () => boolean {
  const before = changes;
  return () => changes !== before;
}
