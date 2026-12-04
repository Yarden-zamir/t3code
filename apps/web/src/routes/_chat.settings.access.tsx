import { createFileRoute } from "@tanstack/react-router";
import { ConnectionsSettings } from "../components/settings/ConnectionsSettings";

function validateAccessSearch(search: Record<string, unknown>): {
  readonly createLink?: string | undefined;
  readonly label?: string | undefined;
  readonly scopes?: string | undefined;
} {
  const createLink =
    typeof search.createLink === "string" && search.createLink.trim().length > 0
      ? search.createLink.trim()
      : search.createLink === true || search.createLink === 1
        ? "1"
        : undefined;
  const label =
    typeof search.label === "string" && search.label.trim().length > 0
      ? search.label.trim()
      : undefined;
  const scopes =
    typeof search.scopes === "string" && search.scopes.trim().length > 0
      ? search.scopes.trim()
      : undefined;
  return { createLink, label, scopes };
}

function SettingsAccessRoute() {
  return <ConnectionsSettings view="access" />;
}

export const Route = createFileRoute("/_chat/settings/access")({
  validateSearch: validateAccessSearch,
  component: SettingsAccessRoute,
});
