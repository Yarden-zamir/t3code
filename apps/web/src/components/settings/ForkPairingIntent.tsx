import {
  AuthBrowserExtensionScopes,
  type AuthEnvironmentScope,
  type AuthGrantScope,
} from "@t3tools/contracts/auth";
import {
  readPrefilledPairingIntent,
  type PrefilledPairingLinkIntent,
} from "@t3tools/shared/forkPairingLink";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, Var } from "gt-react";

import { Button } from "../ui/button";

export function useForkPairingIntent(): {
  readonly intent: PrefilledPairingLinkIntent | null;
  readonly key: string;
  readonly consume: () => void;
} {
  const navigate = useNavigate();
  const searchState = useSearch({
    strict: false,
    select: (search) => ({
      createLink: search.createLink,
      label: search.label,
      scopes: search.scopes,
    }),
  });
  const intent = readPrefilledPairingIntent(searchState);
  const key = intent
    ? `${intent.label ?? ""}:${intent.scopes.join(",")}:${intent.unknownScopes.join(",")}`
    : "default";
  const consume = () => {
    void navigate({
      to: "/settings/access",
      search: (previous) => {
        const next = { ...previous } as Record<string, unknown>;
        delete next.createLink;
        delete next.label;
        delete next.scopes;
        return next;
      },
      replace: true,
    });
  };
  return { intent, key, consume };
}

export function ForkPairingIntentBanner({
  intent,
  requestedScopes,
  delegatableScopes,
}: {
  readonly intent: PrefilledPairingLinkIntent | null;
  readonly requestedScopes: ReadonlyArray<AuthGrantScope>;
  readonly delegatableScopes: ReadonlyArray<AuthEnvironmentScope>;
}) {
  const unavailableScopes = requestedScopes.filter((scope) => !delegatableScopes.includes(scope));
  const unknownScopes = intent?.unknownScopes ?? [];

  if (intent === null && unavailableScopes.length === 0 && unknownScopes.length === 0) return null;

  return (
    <div className="mt-2 space-y-1.5">
      {intent !== null ? (
        <p className="rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
          <T>
            Permissions were prefilled by the link that opened this dialog. Review them before
            creating the link.
          </T>
        </p>
      ) : null}
      {unavailableScopes.length > 0 ? (
        <p className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-foreground">
          <T>
            Your current session cannot grant{" "}
            <Var>
              <code>{unavailableScopes.join(", ")}</code>
            </Var>
            . Sign in again to grant these permissions.
          </T>
        </p>
      ) : null}
      {unknownScopes.length > 0 ? (
        <p className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-foreground">
          <T>
            Not recognized by this server:{" "}
            <Var>
              <code>{unknownScopes.join(", ")}</code>
            </Var>
            .
          </T>
        </p>
      ) : null}
    </div>
  );
}

export function ForkExtensionScopePresetButton({
  disabled,
  onSelect,
}: {
  readonly disabled: boolean;
  readonly onSelect: (scopes: ReadonlyArray<AuthGrantScope>) => void;
}) {
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={disabled}
      onClick={() => onSelect([...AuthBrowserExtensionScopes])}
    >
      <T>Extension</T>
    </Button>
  );
}
