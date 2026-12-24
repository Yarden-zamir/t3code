import type { ServerConfig } from "@t3tools/contracts/server";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";

const labels = new WeakMap<ConnectionCatalogEntry, ConnectionCatalogEntry>();

export function machineMapEnvironmentEntry(
  entry: ConnectionCatalogEntry,
  config: ServerConfig | null,
) {
  // Only the server's own mark: an upstream server decodes `environmentLabelFromMachineMap` as true.
  if (config?.environment.labelFromKitshn !== true) return entry;
  const label = config.environment.label;
  if (entry.target.label === label) return entry;
  const previous = labels.get(entry);
  if (previous?.target.label === label) return previous;
  const renamed = { ...entry, target: { ...entry.target, label } };
  labels.set(entry, renamed);
  return renamed;
}
