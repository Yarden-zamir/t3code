import * as Atom from "effect/reactivity/Atom";

import { randomUUID } from "../platform/native.ts";
import { appAtomRegistry } from "./registry.ts";

/**
 * Fork: what the assistant panel took from another app. A composer uploads its files as soon as the
 * machine is there, but a capture leaves the phone only when the owner sends it. The mark is in the
 * id, so it stays with the file in a saved draft.
 */
const PREFIX = "capture-";
export const makeCaptureId = () => `${PREFIX}${randomUUID()}`;

type File = { readonly id: string };
const sentAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive);

/** The files of a draft that may upload before the send. */
export function uploadableFiles<A extends File>(
  get: <Value>(atom: Atom.Atom<Value>) => Value,
  files: ReadonlyArray<A>,
): ReadonlyArray<A> {
  if (!files.some(({ id }) => id.startsWith(PREFIX))) return files;
  const sent = get(sentAtom);
  return files.filter(({ id }) => !id.startsWith(PREFIX) || sent.has(id));
}

/** The owner pressed Send. */
export function releaseCaptures(files: ReadonlyArray<File>): void {
  const ids = files.flatMap(({ id }) => (id.startsWith(PREFIX) ? [id] : []));
  if (ids.length > 0) appAtomRegistry.update(sentAtom, (sent) => new Set([...sent, ...ids]));
}
