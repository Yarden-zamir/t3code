import "../ui/initI18n";
import { AuthBrowserExtensionScopes } from "@t3tools/contracts/auth";
import {
  BROWSER_EXTENSION_MAX_CARDS_MAX,
  BROWSER_EXTENSION_MAX_CARDS_MIN,
  type BrowserExtensionOpenTarget,
  type BrowserExtensionSettingsPatch,
  type BrowserExtensionTemplates,
  DEFAULT_BROWSER_EXTENSION_TEMPLATES,
} from "@t3tools/contracts/forkExtension";
import { buildPrefilledPairingLink } from "@t3tools/shared/forkPairingLink";
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import type { ExtensionPublicState, ExtensionRequest } from "../shared/messages";
import { normalizeEndpointUrl, permissionOriginPattern } from "../shared/storage";
import { ThemeSurface } from "../ui/ShadowThemeHost";
import "../ui/styles.css";

function sendBg<T>(message: ExtensionRequest): Promise<T> {
  return chrome.runtime.sendMessage<T>(message);
}

function OptionsApp() {
  const [state, setState] = useState<ExtensionPublicState | null>(null);
  const [endpointInput, setEndpointInput] = useState("http://127.0.0.1:3773");
  const [labelInput, setLabelInput] = useState("Browser Extension");
  const [codeInput, setCodeInput] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [customHostsDraft, setCustomHostsDraft] = useState("");
  const [templatesDraft, setTemplatesDraft] = useState<BrowserExtensionTemplates>({
    ...DEFAULT_BROWSER_EXTENSION_TEMPLATES,
  });

  const loadState = useCallback(async () => {
    const resp = await sendBg<
      { readonly ok: true; readonly data: ExtensionPublicState } | { readonly ok: false }
    >({ type: "getState" });
    if (resp && resp.ok) {
      setState(resp.data);
      setCustomHostsDraft(resp.data.settings.enabledSites.customJiraHosts.join(", "));
      setTemplatesDraft(resp.data.settings.templates);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void sendBg<
      { readonly ok: true; readonly data: ExtensionPublicState } | { readonly ok: false }
    >({ type: "getState" }).then((resp) => {
      if (cancelled || !resp || !resp.ok) return;
      setState(resp.data);
      setCustomHostsDraft(resp.data.settings.enabledSites.customJiraHosts.join(", "));
      setTemplatesDraft(resp.data.settings.templates);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const openPrefilledLink = (target: "desktop" | "web") => {
    setErrorMessage(null);
    let normalized: string;
    try {
      normalized = normalizeEndpointUrl(endpointInput);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Invalid endpoint URL.");
      return;
    }
    const url = buildPrefilledPairingLink({
      ...(target === "web" ? { origin: normalized } : {}),
      label: labelInput.trim() || "Browser Extension",
      scopes: [...AuthBrowserExtensionScopes],
    });
    if (target === "desktop") {
      window.open(url, "_blank");
    } else {
      void chrome.tabs.create({ url });
    }
  };

  const handlePair = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    let normalized: string;
    try {
      normalized = normalizeEndpointUrl(endpointInput);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Invalid endpoint URL.");
      return;
    }
    if (!codeInput.trim()) {
      setErrorMessage("Paste the one-time pairing code from T3 Code.");
      return;
    }

    const origin = permissionOriginPattern(normalized);
    const hasPerm = await chrome.permissions.contains({ origins: [origin] });
    if (!hasPerm) {
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (!granted) {
        setErrorMessage(`Permission for ${origin} was not granted.`);
        return;
      }
    }

    setPairingBusy(true);
    try {
      const resp = await sendBg<
        | { readonly ok: true; readonly data: ExtensionPublicState }
        | { readonly ok: false; readonly error: string }
      >({
        type: "pairEndpoint",
        ...(editingId ? { id: editingId } : {}),
        name: labelInput.trim() || new URL(normalized).host,
        endpoint: normalized,
        pairingCode: codeInput.trim(),
      });
      if (!resp.ok) {
        setErrorMessage(resp.error);
        return;
      }
      setState(resp.data);
      setCodeInput("");
      setEditingId(null);
      setStatusMessage("Connected to T3 Code.");
    } finally {
      setPairingBusy(false);
    }
  };

  const handleRemove = async (id: string) => {
    const resp = await sendBg<
      { readonly ok: true; readonly data: ExtensionPublicState } | { readonly ok: false }
    >({ type: "removeEndpoint", id });
    if (resp && resp.ok) {
      setState(resp.data);
      setStatusMessage("Removed endpoint.");
    }
  };

  const patchSettings = async (patch: BrowserExtensionSettingsPatch) => {
    const resp = await sendBg<
      { readonly ok: true; readonly data: ExtensionPublicState } | { readonly ok: false }
    >({ type: "updateSettings", patch });
    if (resp && resp.ok) {
      setState(resp.data);
      setStatusMessage(
        resp.data.canEditSettings
          ? "Saved and synced with T3 Code."
          : "Saved locally (pair with extension:settings to sync back to T3 Code).",
      );
    }
  };

  const settings = state?.settings;

  return (
    <ThemeSurface appearance={state?.appearance ?? null} className="min-h-screen bg-background">
      <div className="mx-auto max-w-3xl space-y-6 px-6 py-8 text-foreground">
        <header className="flex items-center justify-between gap-4 border-b border-border pb-4">
          <div className="flex items-center gap-2.5">
            <ZapIcon aria-hidden className="size-6 text-primary" />
            <div>
              <h1 className="text-lg font-semibold">T3 Code Browser Extension</h1>
              <p className="text-xs text-muted-foreground">
                Least-privilege GitHub and Jira integration powered directly by your T3 Code server.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void sendBg({ type: "refreshAll" }).then(loadState)}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted"
          >
            <RefreshCwIcon aria-hidden className="size-3.5" />
            Check connections
          </button>
        </header>

        {statusMessage ? (
          <div className="flex items-center gap-2 rounded-md border border-success/40 bg-success/10 px-3 py-2 text-xs text-success">
            <CheckCircle2Icon aria-hidden className="size-4 shrink-0" />
            <span>{statusMessage}</span>
          </div>
        ) : null}
        {errorMessage ? (
          <div className="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-xs text-error">
            {errorMessage}
          </div>
        ) : null}

        <section className="space-y-4 rounded-xl border border-border bg-card p-5">
          <div>
            <h2 className="text-sm font-semibold">
              {editingId ? "Re-pair T3 Code server" : "Connect a T3 Code server"}
            </h2>
            <p className="text-xs text-muted-foreground">
              Open T3 Code with prefilled least-privilege scopes (
              {AuthBrowserExtensionScopes.join(", ")}), create the one-time pairing code, and paste
              it below.
            </p>
          </div>

          <form onSubmit={(event) => void handlePair(event)} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-xs font-medium">Endpoint URL</span>
                <input
                  type="url"
                  value={endpointInput}
                  onChange={(event) => setEndpointInput(event.target.value)}
                  placeholder="http://127.0.0.1:3773"
                  className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs outline-none focus:border-ring"
                  required
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">Display label</span>
                <input
                  type="text"
                  value={labelInput}
                  onChange={(event) => setLabelInput(event.target.value)}
                  placeholder="Mac Chrome"
                  className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs outline-none focus:border-ring"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => openPrefilledLink("desktop")}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-secondary px-2.5 py-1.5 text-xs font-medium text-secondary-foreground hover:opacity-90"
              >
                <ExternalLinkIcon aria-hidden className="size-3.5" />
                Open T3 Desktop (prefilled scopes)
              </button>
              <button
                type="button"
                onClick={() => openPrefilledLink("web")}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium hover:bg-muted"
              >
                <ExternalLinkIcon aria-hidden className="size-3.5" />
                Open T3 Web (prefilled scopes)
              </button>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={codeInput}
                onChange={(event) => setCodeInput(event.target.value)}
                placeholder="Paste one-time pairing code"
                className="flex-1 rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-xs outline-none focus:border-ring"
              />
              <button
                type="submit"
                disabled={pairingBusy}
                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                <PlusIcon aria-hidden className="size-3.5" />
                {pairingBusy ? "Connecting…" : editingId ? "Update pairing" : "Connect"}
              </button>
            </div>
          </form>

          {state && state.endpoints.length > 0 ? (
            <div className="divide-y divide-border/60 rounded-lg border border-border/70">
              {state.endpoints.map((ep) => (
                <div key={ep.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`size-2 shrink-0 rounded-full ${ep.connected ? "bg-success" : "bg-warning"}`}
                      />
                      <span className="truncate text-xs font-medium">
                        {ep.name}
                        {ep.environmentLabel ? ` (${ep.environmentLabel})` : ""}
                      </span>
                    </div>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {ep.endpoint} · Scopes: {ep.scopes.join(", ") || "none"}
                      {ep.expiresAt
                        ? ` · Expires ${new Date(ep.expiresAt).toLocaleDateString()}`
                        : ""}
                    </p>
                    {ep.lastError ? (
                      <p className="truncate text-[11px] text-error">{ep.lastError}</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(ep.id);
                        setEndpointInput(ep.endpoint);
                        setLabelInput(ep.name);
                      }}
                      className="rounded-md border border-border px-2 py-1 text-[11px] hover:bg-muted"
                    >
                      Re-pair
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRemove(ep.id)}
                      aria-label={`Remove ${ep.name}`}
                      className="inline-flex size-7 items-center justify-center rounded-md border border-border text-muted-foreground hover:border-error/50 hover:text-error"
                    >
                      <Trash2Icon aria-hidden className="size-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>

        {settings ? (
          <section className="space-y-4 rounded-xl border border-border bg-card p-5">
            <div>
              <h2 className="text-sm font-semibold">Extension settings</h2>
              <p className="text-xs text-muted-foreground">
                You can also edit these directly inside T3 Code under Settings &gt; Access &gt;
                Browser extensions.
              </p>
            </div>

            <div className="divide-y divide-border/60 rounded-lg border border-border/70">
              <label className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <span>Enable on GitHub (github.com)</span>
                <input
                  type="checkbox"
                  checked={settings.enabledSites.github}
                  onChange={(event) =>
                    void patchSettings({ enabledSites: { github: event.target.checked } })
                  }
                />
              </label>
              <label className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <span>Enable on Jira (*.atlassian.net)</span>
                <input
                  type="checkbox"
                  checked={settings.enabledSites.jira}
                  onChange={(event) =>
                    void patchSettings({ enabledSites: { jira: event.target.checked } })
                  }
                />
              </label>
              <div className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <div>
                  <span>Custom Jira hosts (comma-separated)</span>
                  <p className="text-[11px] text-muted-foreground">
                    Grant host permission to inject T3 Code panels on self-hosted Jira domains.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={customHostsDraft}
                    placeholder="jira.company.com"
                    onChange={(event) => setCustomHostsDraft(event.target.value)}
                    className="w-48 rounded-md border border-input bg-background px-2 py-1 text-xs outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const hosts = [
                        ...new Set(
                          customHostsDraft
                            .split(/[\s,]+/)
                            .map((h) =>
                              h
                                .trim()
                                .toLowerCase()
                                .replace(/^https?:\/\//, "")
                                .replace(/\/.*$/, ""),
                            )
                            .filter(Boolean),
                        ),
                      ];
                      const origins = hosts.map((host) => `https://${host}/*`);
                      void (
                        origins.length > 0
                          ? chrome.permissions.request({ origins }).catch(() => false)
                          : Promise.resolve(true)
                      ).then(() => patchSettings({ enabledSites: { customJiraHosts: hosts } }));
                    }}
                    className="rounded-md border border-border bg-background px-2 py-1 text-xs font-medium hover:bg-muted"
                  >
                    Save
                  </button>
                </div>
              </div>
              <label className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <span>Show live-status badges on PR, Issue, and Jira lists</span>
                <input
                  type="checkbox"
                  checked={settings.showListBadges}
                  onChange={(event) => void patchSettings({ showListBadges: event.target.checked })}
                />
              </label>
              <label className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <span>Include archived threads</span>
                <input
                  type="checkbox"
                  checked={settings.includeArchived}
                  onChange={(event) =>
                    void patchSettings({ includeArchived: event.target.checked })
                  }
                />
              </label>
              <label className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <span>Include sub-agent threads</span>
                <input
                  type="checkbox"
                  checked={settings.includeSubagents}
                  onChange={(event) =>
                    void patchSettings({ includeSubagents: event.target.checked })
                  }
                />
              </label>
              <div className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <span>Open thread and Ask T3 links in</span>
                <select
                  value={settings.openTarget}
                  onChange={(event) =>
                    void patchSettings({
                      openTarget: event.target.value as BrowserExtensionOpenTarget,
                    })
                  }
                  className="rounded-md border border-input bg-background px-2 py-1 text-xs"
                >
                  <option value="desktop">T3 Desktop app</option>
                  <option value="web">T3 Web app</option>
                </select>
              </div>
              <div className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <span>Max cards per page</span>
                <input
                  type="number"
                  min={BROWSER_EXTENSION_MAX_CARDS_MIN}
                  max={BROWSER_EXTENSION_MAX_CARDS_MAX}
                  value={settings.maxCardsPerPage}
                  onChange={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    if (
                      Number.isFinite(parsed) &&
                      parsed >= BROWSER_EXTENSION_MAX_CARDS_MIN &&
                      parsed <= BROWSER_EXTENSION_MAX_CARDS_MAX
                    ) {
                      void patchSettings({ maxCardsPerPage: parsed });
                    }
                  }}
                  className="w-20 rounded-md border border-input bg-background px-2 py-1 text-xs"
                />
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-semibold">Ask T3 composer templates</h3>
                  <p className="text-[11px] text-muted-foreground">
                    Variables: {"{{url}}"}, {"{{title}}"}, {"{{number}}"}, {"{{repo}}"}, {"{{key}}"}
                    , {"{{author}}"}, {"{{body}}"}, {"{{checkName}}"}, {"{{checkUrl}}"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const defaults = { ...DEFAULT_BROWSER_EXTENSION_TEMPLATES };
                    setTemplatesDraft(defaults);
                    void patchSettings({ templates: defaults });
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] hover:bg-muted"
                >
                  <RotateCcwIcon aria-hidden className="size-3" />
                  Reset defaults
                </button>
              </div>

              {(
                [
                  ["pr", "Pull request"],
                  ["prComment", "Pull request comment"],
                  ["ciCheck", "Failing CI check"],
                  ["issue", "Issue / Jira ticket"],
                  ["issueComment", "Issue / Jira comment"],
                  ["page", "Any page (right-click menu)"],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="block space-y-1">
                  <span className="text-xs font-medium">{label}</span>
                  <textarea
                    rows={2}
                    value={templatesDraft[key]}
                    onChange={(event) =>
                      setTemplatesDraft((current) => ({ ...current, [key]: event.target.value }))
                    }
                    onBlur={() => void patchSettings({ templates: { [key]: templatesDraft[key] } })}
                    className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-xs outline-none focus:border-ring"
                  />
                </label>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </ThemeSurface>
  );
}

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(<OptionsApp />);
}
