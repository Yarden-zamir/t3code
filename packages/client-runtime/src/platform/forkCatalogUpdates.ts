import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";

import {
  connectionRegistrationCatalogEntry,
  type ConnectionCredential,
  type ConnectionRegistration,
} from "../connection/catalog.ts";
import type { PersistedConnectionTarget } from "../connection/model.ts";
import {
  connectionRouteId,
  findRouteToSameAddress,
  targetWithLabel,
  upsertRoute,
} from "../connection/routes.ts";
import {
  catalogRoutes,
  type ConnectionCatalogDocument,
  registerConnectionInCatalog as registerWithRoutes,
  replaceCatalogValue,
  setRoutesInCatalog,
} from "./storageDocument.ts";

const withLabel = (routes: ReadonlyArray<PersistedConnectionTarget>, label: string) =>
  routes.map((route) => (route.label === label ? route : targetWithLabel(route, label)));

/**
 * Fork: adds the route of a registration to the routes that are stored now, or updates it there.
 * The caller also sends the routes that it saw. Another window can have added more, with their
 * sign-ins, so that list decides nothing: only an explicit removal removes a route. A route to the
 * same address gives its place up, as in the registry.
 */
export function registerConnectionInCatalog(
  document: ConnectionCatalogDocument,
  registration: ConnectionRegistration,
  _seen?: ReadonlyArray<PersistedConnectionTarget>,
): ConnectionCatalogDocument {
  const { target, profile } = connectionRegistrationCatalogEntry(registration);
  const incoming = { target, profile };
  const stored = catalogRoutes(document, target.environmentId).map((route) => ({
    target: route,
    profile: Option.fromUndefinedOr(
      document.profiles.find((candidate) => candidate.connectionId === connectionRouteId(route)),
    ),
  }));
  const sameAddress = findRouteToSameAddress(stored, incoming);
  const kept = stored.filter(
    (route) =>
      route !== sameAddress || connectionRouteId(route.target) === connectionRouteId(target),
  );
  const routes = upsertRoute(kept, incoming).map(
    (route) => route.target as PersistedConnectionTarget,
  );
  return registerWithRoutes(document, registration, withLabel(routes, target.label));
}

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
  const idsOf = (targets: ReadonlyArray<PersistedConnectionTarget>) =>
    targets.map(connectionRouteId);
  const [storedIds, knownIds, routeIds] = [idsOf(stored), idsOf(known), idsOf(routes)];
  if (!knownIds.some((id) => storedIds.includes(id))) return document;
  const added = routes.filter(
    (_route, index) =>
      !knownIds.includes(routeIds[index]!) && !storedIds.includes(routeIds[index]!),
  );
  let next = [
    ...stored.filter(
      (_route, index) =>
        !knownIds.includes(storedIds[index]!) || routeIds.includes(storedIds[index]!),
    ),
    ...added,
  ];
  if (next.length === 0) return document;
  // Without a change of order by the caller, the stored order stays.
  const isReorder =
    routeIds.filter((id) => knownIds.includes(id)).join("\n") !==
    knownIds.filter((id) => routeIds.includes(id)).join("\n");
  if (isReorder || storedIds.join("\n") === knownIds.join("\n")) {
    const place = (route: PersistedConnectionTarget) => {
      const index = routeIds.indexOf(connectionRouteId(route));
      return index === -1 ? routeIds.length : index;
    };
    next = [...next].sort((one, other) => place(one) - place(other));
  }
  // The routes of a machine share its name. Only a rename may change it.
  const isRename = routes[0]?.label !== known[0]?.label;
  const label = (isRename ? routes[0] : stored[0])?.label ?? next[0]!.label;
  return setRoutesInCatalog(document, environmentId, withLabel(next, label));
}

/**
 * Fork: a new credential of a saved connection. A sign-in that ends after the machine was removed
 * must not write its credential back. A registration brings its first credential itself.
 */
export function putCredentialInCatalog(
  document: ConnectionCatalogDocument,
  connectionId: string,
  credential: ConnectionCredential,
): ConnectionCatalogDocument {
  const isSaved =
    document.credentials.some((entry) => entry.connectionId === connectionId) ||
    document.targets.some((target) => connectionRouteId(target) === connectionId);
  if (!isSaved) return document;
  return {
    ...document,
    credentials: replaceCatalogValue(document.credentials, (value) => value.connectionId, {
      connectionId,
      credential,
    }),
  };
}
