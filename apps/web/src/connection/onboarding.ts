import { ConnectionOnboarding } from "@t3tools/client-runtime/connection";
import { type RequestHeader, RequestHeaderStore } from "@t3tools/client-runtime/connection";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopSshEnvironmentTarget } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";

import { whenListed } from "./forkSavedConnections";
import { connectionAtomRuntime } from "./runtime";

const onboardingScheduler = createAtomCommandScheduler();

export const connectPairing = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:connect-pairing",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "singleFlight",
    key: (input: ConnectionOnboarding.PairingConnectionInput) => JSON.stringify(input),
  },
  execute: (input: ConnectionOnboarding.PairingConnectionInput) =>
    whenListed(ConnectionOnboarding.ConnectionOnboarding).pipe(
      Effect.flatMap((onboarding) => onboarding.registerPairing(input)),
    ),
});

export const connectSshEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:connect-ssh",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "serial",
    key: (input: { readonly target: DesktopSshEnvironmentTarget }) => JSON.stringify(input.target),
  },
  execute: (input: ConnectionOnboarding.SshConnectionInput) =>
    whenListed(ConnectionOnboarding.ConnectionOnboarding).pipe(
      Effect.flatMap((onboarding) => onboarding.registerSsh(input)),
    ),
});

export const readRequestHeaders = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:read-request-headers",
  execute: (origin: string) =>
    RequestHeaderStore.pipe(Effect.flatMap((store) => store.get(origin))),
});

export const saveRequestHeaders = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:save-request-headers",
  concurrency: {
    mode: "serial",
    key: (input: { readonly origin: string }) => input.origin,
  },
  execute: (input: { readonly origin: string; readonly headers: ReadonlyArray<RequestHeader> }) =>
    RequestHeaderStore.pipe(Effect.flatMap((store) => store.set(input.origin, input.headers))),
});

export const reachesEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:reaches-environment",
  execute: (input: { readonly host: string; readonly environmentId: EnvironmentId }) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.reaches(input)),
    ),
});

export const pairRouteDirectly = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:pair-route-directly",
  scheduler: onboardingScheduler,
  concurrency: {
    mode: "singleFlight",
    key: (input: ConnectionOnboarding.DirectPairingInput) => input.routeId,
  },
  execute: (input: ConnectionOnboarding.DirectPairingInput) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.pairDirectly(input)),
    ),
});
