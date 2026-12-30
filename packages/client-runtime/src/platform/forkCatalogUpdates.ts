import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { PersistedConnectionTarget } from "../connection/model.ts";
import { connectionRouteId, targetWithLabel } from "../connection/routes.ts";
import {
  catalogRoutes,
  type ConnectionCatalogDocument,
  setRoutesInCatalog,
} from "./storageDocument.ts";

/**
 * Fork: changes the routes of a saved machine from `known`, which the caller saw, to `routes`. Other
 * windows change the list too, so only the difference applies to what is stored now. Without a route
 * that the caller knew, the machine was removed or registered again elsewhere, and nothing changes:
 * only a registration adds a machine.
 */
export function updateRoutesInCatalog(
  document: ConnectionCatalogDocument,
  environmentId: EnvironmentId,
  routes: ReadonlyArray<PersistedConnectionTarget>,
  known: ReadonlyArray<PersistedConnectionTarget>,
): ConnectionCatalogDocument {
  const stored = catalogRoutes(document, environmentId);
  const storedIds = new Set(stored.map(connectionRouteId));
  const knownIds = new Set(known.map(connectionRouteId));
  const routeIds = new Set(routes.map(connectionRouteId));
  if (!known.some((route) => storedIds.has(connectionRouteId(route)))) return document;
  const next = [
    ...routes.filter((route) => {
      const id = connectionRouteId(route);
      return storedIds.has(id) || !knownIds.has(id);
    }),
    ...stored.filter((route) => {
      const id = connectionRouteId(route);
      return !knownIds.has(id) && !routeIds.has(id);
    }),
  ];
  if (next.length === 0) return document;
  // The routes of a machine share its name. Only a rename may change it.
  const isRename = routes[0]?.label !== known[0]?.label;
  const label = (isRename ? routes[0] : stored[0])?.label ?? next[0]!.label;
  return setRoutesInCatalog(
    document,
    environmentId,
    next.map((route) => (route.label === label ? route : targetWithLabel(route, label))),
  );
}
