import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { guideAddress, openGuideOf } from "./forkGuideAddress";
import { guideRunKey, useGuideRunStore } from "./guideRunStore";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("the address of a guide opens its pull request and its tab in another window", () => {
  vi.stubGlobal("window", { location: { origin: "https://t3.example" } });
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path: "/pull-requests" });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    origin: "https://t3.example",
  });
  const environmentId = EnvironmentId.make("one");
  const reference = {
    projectId: ProjectId.make("project"),
    repository: "owner/name",
    number: 12,
    host: "git.example",
  };
  const runKey = guideRunKey(environmentId, reference);
  const address = guideAddress(router, runKey, {
    environmentId,
    reference,
    title: null,
    previousGuideAt: null,
    previousFailedAt: null,
    since: 0,
  });
  const { pathname, searchParams } = new URL(address, "https://t3.example");
  expect(pathname).toBe("/pull-requests");
  expect(Object.fromEntries(searchParams)).toMatchObject({
    repository: "owner/name",
    number: "12",
    selectedProjectId: "project",
    selectedEnvironmentId: "one",
    selectedHost: "git.example",
  });
  openGuideOf(address);
  expect(useGuideRunStore.getState().pageDetailTabs[runKey]).toBe("guide");
});
