import { createFileRoute } from "@tanstack/react-router";

import { AccountsSettingsPanel } from "../components/settings/accounts/AccountsSettings";

export const Route = createFileRoute("/_chat/settings/accounts")({
  component: AccountsSettingsPanel,
});
