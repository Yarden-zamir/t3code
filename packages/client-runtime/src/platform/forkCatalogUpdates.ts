import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { PersistedConnectionTarget } from "../connection/model.ts";
import { type ConnectionCatalogDocument, setRoutesInCatalog } from "./storageDocument.ts";

const isListed = (document: ConnectionCatalogDocument, environmentId: string) =>
  document.targets.some((target) => target.environmentId === environmentId);

/**
 * Fork: new routes of a saved machine, such as after a rename on its server. Only a registration
 * adds a machine: another window can have removed this one, and the caller still knows its routes.
 */
export const updateRoutesInCatalog = (
  document: ConnectionCatalogDocument,
  environmentId: EnvironmentId,
  routes: ReadonlyArray<PersistedConnectionTarget>,
): ConnectionCatalogDocument =>
  isListed(document, environmentId)
    ? setRoutesInCatalog(document, environmentId, routes)
    : document;

/** The ids of saved connections name their machine. Backends on this computer have other ids. */
const machineOf = (connectionId: string) =>
  /^(?:bearer|learned|ssh):([^:]+)/.exec(connectionId)?.[1];

/**
 * Fork: `after` without the profiles and credentials that this update added for a machine that is
 * not in the list. A late sign-in must not leave a credential of a removed machine behind.
 */
export function withoutOrphans(
  before: ConnectionCatalogDocument,
  after: ConnectionCatalogDocument,
): ConnectionCatalogDocument {
  const keep =
    (known: ReadonlyArray<{ readonly connectionId: string }>) =>
    ({ connectionId }: { readonly connectionId: string }) => {
      const machine = machineOf(connectionId);
      return (
        machine === undefined ||
        isListed(after, machine) ||
        known.some((value) => value.connectionId === connectionId)
      );
    };
  return {
    ...after,
    profiles: after.profiles.filter(keep(before.profiles)),
    credentials: after.credentials.filter(keep(before.credentials)),
  };
}
