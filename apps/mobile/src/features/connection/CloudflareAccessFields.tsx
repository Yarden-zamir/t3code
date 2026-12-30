/**
 * Fork: the Cloudflare Access service token that the app sends to one server
 * origin. Add environment saves it before pairing; the environment settings
 * edit or remove it.
 */
import {
  type CloudflareAccessServiceToken,
  cloudflareAccessServiceToken,
  requestHeaderOrigin,
} from "@t3tools/client-runtime/connection";
import {
  type AccessTokenForm,
  type AccessTokenUpdate,
  accessTokenFromForm,
  EMPTY_ACCESS_TOKEN_FORM,
  makeAccessTokenStore,
} from "@t3tools/client-runtime/fork/accessToken";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type ReactElement, useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import {
  readRequestHeaders,
  reconnectWithToken,
  saveRequestHeaders,
} from "../../connection/requestHeaderCommands";
import { isCloudflareAccessChallenged } from "../../connection/requestHeaders";
import { useAtomCommand } from "../../state/use-atom-command";
import { setPendingConnectionError } from "../../state/use-remote-environment-registry";
import { SettingsActionRow } from "../settings/components/SettingsActionRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { ConnectionFormField } from "./ConnectionFormField";
import { buildPairingUrl, parsePairingUrl } from "./pairing";

/**
 * The origin of the server that a pairing URL pairs with. A hosted pairing
 * link (app.t3.codes) names the server in its query, so the token never lands
 * on the hosting site.
 */
function pairingTargetOrigin(pairingUrl: string): string | null {
  const { host } = parsePairingUrl(pairingUrl);
  if (host === "") return null;
  // buildPairingUrl adds the scheme that pairing uses for a bare host; the code is a placeholder.
  return requestHeaderOrigin(buildPairingUrl(host, "origin"));
}

/** Reads and writes the service token of one origin, keeping its other headers. */
function useCloudflareAccessStore() {
  const read = useAtomCommand(readRequestHeaders, { reportFailure: false });
  const save = useAtomCommand(saveRequestHeaders, { reportFailure: false });
  return useMemo(
    () => ({
      read,
      ...makeAccessTokenStore({
        read: async (origin) => {
          const current = await read(origin);
          return AsyncResult.isSuccess(current) ? current.value : null;
        },
        save: async (origin, headers) => AsyncResult.isSuccess(await save({ origin, headers })),
      }),
    }),
    [read, save],
  );
}

/** A saved token. `undo` puts back the old headers and returns an error message if it cannot. */
interface SavedCloudflareAccessToken {
  readonly undo: () => Promise<string | null>;
}

/** Saves `token` for `origin` and keeps its other headers, for a flow that may fail after it. */
export function useSaveCloudflareAccessToken() {
  const store = useCloudflareAccessStore();
  return useCallback(
    async (
      origin: string,
      token: CloudflareAccessServiceToken,
    ): Promise<SavedCloudflareAccessToken | { readonly error: string }> => {
      const result = await store.update(origin, () => token);
      if ("error" in result) return result;
      return { undo: () => store.write(origin, result.previous) };
    },
    [store],
  );
}

/** Add environment: saves the form's token for the pairing target before pairing. */
function useStageCloudflareAccessToken() {
  const save = useSaveCloudflareAccessToken();
  return useCallback(
    async (
      pairingUrl: string,
      form: AccessTokenForm,
    ): Promise<SavedCloudflareAccessToken | { readonly error: string }> => {
      const parsed = accessTokenFromForm(form);
      if ("error" in parsed) return parsed;
      const origin = pairingTargetOrigin(pairingUrl);
      if (parsed.token === null || origin === null) return { undo: async () => null };
      return save(origin, parsed.token);
    },
    [save],
  );
}

/** Client ID and Client Secret inputs. The secret stays masked. */
function CloudflareAccessFields(props: {
  readonly form: AccessTokenForm;
  readonly onChange: (form: AccessTokenForm) => void;
  readonly disabled?: boolean;
  readonly secretSaved?: boolean;
}) {
  return (
    <View collapsable={false} className="gap-3">
      <ConnectionFormField
        label="Client ID"
        placeholder="….access"
        autoCapitalize="none"
        autoCorrect={false}
        editable={props.disabled !== true}
        value={props.form.clientId}
        onChangeText={(clientId) => props.onChange({ ...props.form, clientId })}
      />
      <ConnectionFormField
        label="Client Secret"
        placeholder={props.secretSaved ? "Saved" : undefined}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        editable={props.disabled !== true}
        value={props.form.clientSecret}
        onChangeText={(clientSecret) => props.onChange({ ...props.form, clientSecret })}
      />
      <Text className="px-1 text-sm leading-normal text-foreground-muted">
        For servers behind Cloudflare Access. The app sends this service token only to this server.
      </Text>
    </View>
  );
}

/** Add environment: the collapsible token section. A Cloudflare Access login keeps it open. */
function AddEnvironmentCloudflareAccess(props: {
  readonly form: AccessTokenForm;
  readonly onChange: (form: AccessTokenForm) => void;
  readonly challenged: boolean;
  readonly disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const shown = open || props.challenged;
  return (
    <View collapsable={false} className="gap-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: shown }}
        onPress={() => setOpen((value) => !value)}
        className="flex-row items-center justify-between px-4 active:opacity-70"
      >
        <Text className="text-sm font-t3-medium text-foreground-muted">
          Cloudflare Access service token
        </Text>
        <SymbolView
          name={shown ? "chevron.up" : "chevron.down"}
          size={12}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      </Pressable>
      {shown ? (
        <CloudflareAccessFields
          form={props.form}
          onChange={props.onChange}
          disabled={props.disabled}
        />
      ) : null}
    </View>
  );
}

/** The saved Client ID of `origin` and whether a secret is saved. Null while loading. */
function useSavedCloudflareAccess(
  origin: string,
): { readonly clientId: string; readonly hasSecret: boolean } | null {
  const { read } = useCloudflareAccessStore();
  const [saved, setSaved] = useState<{ clientId: string; hasSecret: boolean } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void read(origin).then((result) => {
      if (cancelled) return;
      const token = AsyncResult.isSuccess(result)
        ? cloudflareAccessServiceToken(result.value)
        : null;
      setSaved({ clientId: token?.clientId ?? "", hasSecret: token !== null });
    });
    return () => {
      cancelled = true;
    };
  }, [origin, read]);
  return saved;
}

/**
 * Edits the service token of a saved environment. The secret never loads into the form: an empty
 * secret field keeps the saved one. It uses the origin of the main address; a route with another
 * origin keeps its headers. Revisit if routes on several Access-protected origins become common.
 */
function CloudflareAccessOriginSection(props: {
  readonly origin: string;
  readonly environmentId: EnvironmentId;
}) {
  const loaded = useSavedCloudflareAccess(props.origin);
  // The state after the last save on this screen; null until then.
  const [stored, setStored] = useState<{ clientId: string; hasSecret: boolean } | null>(null);
  const [form, setForm] = useState<AccessTokenForm | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const store = useCloudflareAccessStore();
  const reconnect = useAtomCommand(reconnectWithToken, "environment retry");
  const saved = stored ?? loaded;
  if (saved === null) return null;
  const current = form ?? { clientId: saved.clientId, clientSecret: "" };

  const apply = async (change: AccessTokenUpdate, done: string) => {
    setPending(true);
    const result = await store.update(props.origin, change);
    setPending(false);
    if ("error" in result) {
      setMessage(result.error);
      return;
    }
    setMessage(done);
    const next = change(cloudflareAccessServiceToken(result.previous));
    setStored({ clientId: next?.clientId ?? "", hasSecret: next !== null });
    setForm(null);
    void reconnect(props.environmentId);
  };

  const save = () => {
    const clientId = current.clientId.trim();
    const clientSecret = current.clientSecret.trim();
    if (clientId === "") {
      setMessage("Enter the Client ID, or remove the service token.");
      return;
    }
    if (clientSecret === "" && !saved.hasSecret) {
      setMessage("Enter the Client Secret.");
      return;
    }
    void apply(
      (previous) => ({
        clientId,
        clientSecret: clientSecret === "" ? (previous?.clientSecret ?? "") : clientSecret,
      }),
      "Service token saved.",
    );
  };

  return (
    <SettingsSection title="Cloudflare Access">
      <View collapsable={false} className="gap-3 bg-grouped-card px-4 py-4">
        <CloudflareAccessFields
          form={current}
          onChange={setForm}
          disabled={pending}
          secretSaved={saved.hasSecret}
        />
        {message ? <Text className="px-1 text-sm text-foreground-muted">{message}</Text> : null}
      </View>
      <SettingsActionRow
        icon="checkmark"
        label="Save service token"
        loading={pending}
        disabled={pending || form === null}
        onPress={save}
      />
      {saved.hasSecret ? (
        <SettingsActionRow
          icon="trash"
          label="Remove service token"
          tone="danger"
          disabled={pending}
          onPress={() => void apply(() => null, "Service token removed.")}
        />
      ) : null}
    </SettingsSection>
  );
}

/** Environment settings: the token section, or nothing for a relay environment. */
export function CloudflareAccessSection(props: {
  readonly environment: {
    readonly environmentId: EnvironmentId;
    readonly isRelayManaged: boolean;
    readonly displayUrl: string;
  };
}) {
  const origin = props.environment.isRelayManaged
    ? null
    : requestHeaderOrigin(props.environment.displayUrl);
  return origin === null ? null : (
    <CloudflareAccessOriginSection
      key={origin}
      origin={origin}
      environmentId={props.environment.environmentId}
    />
  );
}

/**
 * Add environment: the token fields for the pairing target. `stage` saves the
 * token before pairing; its `undo` restores the headers after a failed
 * pairing. `message` explains a Cloudflare Access login seen while pairing.
 */
export function useAddEnvironmentCloudflareAccess(input: {
  readonly pairingUrl: string;
  readonly failure: string | null;
  readonly disabled: boolean;
}): {
  readonly message: string | null;
  readonly section: ReactElement;
  readonly stage: () => Promise<
    { readonly undo: () => Promise<void> } | { readonly error: string }
  >;
} {
  const [form, setForm] = useState<AccessTokenForm>(EMPTY_ACCESS_TOKEN_FORM);
  const stageToken = useStageCloudflareAccessToken();
  const origin = pairingTargetOrigin(input.pairingUrl);
  const challenged =
    input.failure !== null && origin !== null && isCloudflareAccessChallenged(origin);
  return {
    message: challenged
      ? "This server is behind Cloudflare Access. Enter its service token below."
      : null,
    section: (
      <AddEnvironmentCloudflareAccess
        form={form}
        onChange={(next) => {
          setForm(next);
          setPendingConnectionError(null);
        }}
        challenged={challenged}
        disabled={input.disabled}
      />
    ),
    stage: async () => {
      const staged = await stageToken(input.pairingUrl, form);
      if ("error" in staged) return staged;
      return {
        undo: async () => {
          const error = await staged.undo();
          if (error !== null) {
            Dialog.alert(
              "Service token not removed",
              `The pairing failed, and the saved service token could not be removed. ${error}`,
            );
          }
        },
      };
    },
  };
}
