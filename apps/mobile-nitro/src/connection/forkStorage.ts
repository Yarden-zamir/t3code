/** Fork: what the encrypted connection catalog does besides upstream, for `storage.ts`. */
import { type ConnectionCredential, RequestHeaderStore } from "@t3tools/client-runtime/connection";
import { makeRequestHeaderStore } from "@t3tools/client-runtime/fork/requestHeaderStore";
import {
  type ConnectionCatalogDocument,
  type Persistence,
  putCredentialInCatalog,
  updateRoutesInCatalog,
} from "@t3tools/client-runtime/platform";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";

export { setRequestHeaderRules } from "@t3tools/client-runtime/fork/requestHeaderRules";

type SetRoutes = Parameters<Persistence.ConnectionRegistrationStore["Service"]["setRoutes"]>;

/** Applies a change of routes to what is stored. It adds no machine that somebody removed. */
export const updateRoutes =
  (environmentId: EnvironmentId, routes: SetRoutes[1], known: SetRoutes[2]) =>
  (document: ConnectionCatalogDocument) =>
    updateRoutesInCatalog(document, environmentId, routes, known);

/** Saves a renewed credential, only while its connection is stored. */
export const putCredential =
  (connectionId: string, credential: ConnectionCredential) =>
  (document: ConnectionCatalogDocument) =>
    putCredentialInCatalog(document, connectionId, credential);

/** Adds the store of the request headers, which are part of the catalog. */
export const addRequestHeaderStore =
  (catalog: Parameters<typeof makeRequestHeaderStore>[0]) =>
  <Services>(context: Context.Context<Services>) =>
    Context.add(context, RequestHeaderStore, makeRequestHeaderStore(catalog));
