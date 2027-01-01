import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import {
  redirectSettingsEntry,
  rememberSettingsPage,
  retainSettingsScope,
  validateSettingsRouteSearch,
} from "./settingsScopeNavigation";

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
  return createRouter({
    routeTree: root.addChildren([settings.addChildren([general, projects, integrations])]),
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
