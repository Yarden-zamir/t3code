/** Fork: the fields of a Cloudflare Access service token, which the app sends to one origin only. */
import {
  cloudflareAccessServiceToken,
  connectionRoutes,
  requestHeaderOrigin,
  routeHttpBaseUrl,
} from "@t3tools/client-runtime/connection";
import {
  type AccessTokenForm,
  type AccessTokenUpdate,
  EMPTY_ACCESS_TOKEN_FORM,
  HEADERS_STAYED_MESSAGE,
} from "@t3tools/client-runtime/fork/accessToken";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";

import {
  accessTokenStore,
  moveRequestHeaders,
  readRequestHeaders,
} from "../../connection/forkRequestHeaderCommands.ts";
import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { SENDS_REQUEST_HEADERS } from "../../platform/forkFetch.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { FieldRow } from "../settings/controls.tsx";
import { reconnectEnvironment } from "../settings/environmentActions.ts";
import { accessTokenBelongsElsewhere, asksForAccessToken } from "./forkAccessTokenTarget.ts";

const TITLE = msg("Cloudflare Access service token");
const FOOTER = msg(
  "For servers behind Cloudflare Access. The app sends this service token only to this server.",
);

function TokenFields(props: {
  readonly form: AccessTokenForm;
  readonly disabled: boolean;
  readonly secretSaved?: boolean;
  readonly onChange: (form: AccessTokenForm) => void;
}) {
  const m = useMessages();
  const { form, disabled, onChange } = props;
  return (
    <>
      <FieldRow
        grouped
        label={m(msg("Client ID"))}
        defaultValue={form.clientId}
        verbatim
        disabled={disabled}
        onChange={(clientId) => onChange({ ...form, clientId })}
      />
      <FieldRow
        grouped
        secret
        label={m(msg("Client Secret"))}
        defaultValue=""
        stored={props.secretSaved === true}
        disabled={disabled}
        onChange={(clientSecret) => onChange({ ...form, clientSecret })}
      />
    </>
  );
}

/**
 * Add environment: the token for the address of the form. `linkKey` changes when a link fills the
 * form. A link to another address empties the token, which was typed for the address before it.
 */
export function useAddAccessToken(props: {
  readonly host: string;
  readonly linkKey: number;
  readonly failed: boolean;
  readonly disabled: boolean;
}) {
  const { host, linkKey } = props;
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_ACCESS_TOKEN_FORM);
  const [seen, setSeen] = useState({ host, linkKey, generation: 0 });
  if (seen.host !== host || seen.linkKey !== linkKey) {
    const emptied = accessTokenBelongsElsewhere(seen, { host, linkKey });
    if (emptied) setForm(EMPTY_ACCESS_TOKEN_FORM);
    // Remounts the uncontrolled fields.
    setSeen({ host, linkKey, generation: seen.generation + (emptied ? 1 : 0) });
  }
  const challenged = props.failed && asksForAccessToken(host);
  const section = !SENDS_REQUEST_HEADERS ? null : !open && !challenged ? (
    <GroupedSection key="access-token">
      <GroupedRow icon="lock" title={m(TITLE)} chevron onPress={() => setOpen(true)} />
    </GroupedSection>
  ) : (
    <GroupedSection
      key="access-token"
      separated
      title={m(TITLE)}
      footer={m(FOOTER)}
      {...(challenged
        ? {
            problem: m(
              msg("This server is behind Cloudflare Access. Enter its service token below."),
            ),
          }
        : {})}
    >
      <TokenFields key={seen.generation} form={form} disabled={props.disabled} onChange={setForm} />
    </GroupedSection>
  );
  return { form, section };
}

/** One route of an environment: edits the token of its origin. The saved secret is never shown. */
export function ForkRouteAccessToken(props: {
  readonly environmentId: EnvironmentId;
  readonly address: string;
}) {
  const origin = requestHeaderOrigin(props.address);
  return origin === null || !SENDS_REQUEST_HEADERS ? null : (
    <OriginAccessToken key={origin} origin={origin} environmentId={props.environmentId} />
  );
}

function OriginAccessToken(props: {
  readonly environmentId: EnvironmentId;
  readonly origin: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, origin } = props;
  const [saved, setSaved] = useState<{ clientId: string; hasSecret: boolean } | null>(null);
  const [form, setForm] = useState<AccessTokenForm | null>(null);
  // Remounts the uncontrolled fields once their saved text changes.
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);

  // Reads the encrypted store once.
  useEffect(() => {
    let current = true;
    void readRequestHeaders(origin).then((headers) => {
      if (!current) return;
      const token = cloudflareAccessServiceToken(headers ?? []);
      setSaved({ clientId: token?.clientId ?? "", hasSecret: token !== null });
    });
    return () => {
      current = false;
    };
  }, [origin]);

  if (saved === null) return null;
  const shown = form ?? { ...EMPTY_ACCESS_TOKEN_FORM, clientId: saved.clientId };

  const apply = async (change: AccessTokenUpdate, done: string) => {
    setBusy(true);
    const result = await accessTokenStore.update(origin, change);
    setBusy(false);
    if ("error" in result) return setMessage({ text: m(result.error), failed: true });
    const next = change(cloudflareAccessServiceToken(result.previous));
    setSaved({ clientId: next?.clientId ?? "", hasSecret: next !== null });
    setForm(null);
    setGeneration((value) => value + 1);
    setMessage({ text: done, failed: false });
    reconnectEnvironment(environmentId);
  };
  const save = () => {
    const clientId = shown.clientId.trim();
    const clientSecret = shown.clientSecret.trim();
    if (clientId === "") {
      return setMessage({
        text: m(msg("Enter the Client ID, or remove the service token.")),
        failed: true,
      });
    }
    if (clientSecret === "" && !saved.hasSecret) {
      return setMessage({ text: m(msg("Enter the Client Secret.")), failed: true });
    }
    void apply(
      (previous) => ({
        clientId,
        clientSecret: clientSecret === "" ? (previous?.clientSecret ?? "") : clientSecret,
      }),
      m(msg("Service token saved.")),
    );
  };

  return (
    <GroupedSection
      separated
      title={m(TITLE)}
      footer={message !== null && !message.failed ? message.text : m(FOOTER)}
      problem={message?.failed === true ? message.text : undefined}
    >
      <TokenFields
        key={generation}
        form={shown}
        disabled={busy}
        secretSaved={saved.hasSecret}
        onChange={(next) => {
          setForm(next);
          setMessage(null);
        }}
      />
      <GroupedRow
        icon="checkmark"
        title={m(msg("Save service token"))}
        disabled={busy || form === null}
        onPress={save}
      />
      {saved.hasSecret ? (
        <GroupedRow
          icon="trash"
          title={m(msg("Remove service token"))}
          tint={theme.danger}
          disabled={busy}
          onPress={() => void apply(() => null, m(msg("Service token removed.")))}
        />
      ) : null}
    </GroupedSection>
  );
}

/** After an address changed: its headers go along, unless another route still uses the old one. */
export async function moveAccessToken(from: string, to: string): Promise<void> {
  const oldOrigin = requestHeaderOrigin(from);
  const newOrigin = requestHeaderOrigin(to);
  if (oldOrigin === null || newOrigin === null || oldOrigin === newOrigin) return;
  const environments = appAtomRegistry.get(environmentPresentations.presentationsAtom).values();
  const keepFrom = [...environments].some(({ entry }) =>
    connectionRoutes(entry).some(
      (route) => requestHeaderOrigin(routeHttpBaseUrl(route) ?? "") === oldOrigin,
    ),
  );
  const moved = await moveRequestHeaders({ from: oldOrigin, to: newOrigin, keepFrom });
  if (moved._tag === "Success" && !moved.value) {
    await showAlert(mNow(msg("Service token not moved")), mNow(HEADERS_STAYED_MESSAGE), [
      { title: mNow(msg("OK")), style: "cancel" },
    ]);
  }
}
