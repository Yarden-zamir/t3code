import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import {
  redirectSettingsEntry,
  rememberSettingsPage,
  retainSettingsScope,
  validateSettingsRouteSearch,
} from "./settingsScopeNavigation";
import { Route as ProvidersRoute } from "../../routes/_chat.settings.providers";
import { validateScheduledTasksSearch } from "./scheduledTasksSettings.logic";

function createSettingsRouter(initialEntry = "/settings/general") {
  // The last page is device storage that outlives one router.
  rememberSettingsPage("/settings/general");
  const root = createRootRoute();
  const settings = createRoute({
    getParentRoute: () => root,
    path: "settings",
    validateSearch: validateSettingsRouteSearch,
    search: { middlewares: [retainSettingsScope] },
    beforeLoad: (context): void => redirectSettingsEntry(context, settings),
  });
  const general = createRoute({ getParentRoute: () => settings, path: "general" });
  const projects = createRoute({ getParentRoute: () => settings, path: "projects" });
  const integrations = createRoute({ getParentRoute: () => settings, path: "integrations" });
  const sourceControl = createRoute({ getParentRoute: () => settings, path: "source-control" });
  const providers = createRoute({
    getParentRoute: () => settings,
    path: "providers",
    validateSearch: ProvidersRoute.options.validateSearch,
  });
  const scheduledTasks = createRoute({
    getParentRoute: () => settings,
    path: "scheduled-tasks",
    validateSearch: validateScheduledTasksSearch,
  });
  const legacyProject = createRoute({
    getParentRoute: () => root,
    path: "projects/$projectKey",
    beforeLoad: ({ params }) => {
      throw redirect({
        to: "/settings/projects",
        search: { project: params.projectKey, machine: undefined },
        replace: true,
      });
    },
  });
  return createRouter({
    routeTree: root.addChildren([
      settings.addChildren([
        general,
        projects,
        integrations,
        sourceControl,
        providers,
        scheduledTasks,
      ]),
      legacyProject,
    ]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
}

describe("settings scope navigation", () => {
  it("opens the last settings page viewed unless it is gone or a link names a page", async () => {
    const router = createSettingsRouter();
    const openSettings = async () => {
      await router.navigate({ to: "/settings" });
      await router.navigate(router.state.redirect!.options);
      return router.state.location.pathname;
    };
    await router.navigate({ to: "/settings/projects" });
    expect(await openSettings()).toBe("/settings/projects");
    await router.navigate({ to: "/settings/integrations" });
    expect(router.state.location.pathname).toBe("/settings/integrations");
    rememberSettingsPage("/settings/removed-page");
    expect(await openSettings()).toBe("/settings/general");
  });
});
