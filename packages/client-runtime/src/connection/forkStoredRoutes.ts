import type * as Persistence from "../platform/persistence.ts";
import type { ConnectionCatalogEntry } from "./catalog.ts";
import type { PersistedConnectionTarget } from "./model.ts";
import { connectionRoutes } from "./routes.ts";

const storedRoutes = (entry: ConnectionCatalogEntry) =>
  connectionRoutes(entry).map((route) => route.target as PersistedConnectionTarget);

/**
 * Fork: saves the routes of a machine as a change from `known`, the entry that the registry had.
 * Another window can have changed them too (`platform/forkCatalogUpdates.ts`).
 */
export const saveChangedRoutes = (
  registrations: Pick<Persistence.ConnectionRegistrationStore["Service"], "setRoutes">,
  next: ConnectionCatalogEntry,
  known: ConnectionCatalogEntry,
) => registrations.setRoutes(next.target.environmentId, storedRoutes(next), storedRoutes(known));
