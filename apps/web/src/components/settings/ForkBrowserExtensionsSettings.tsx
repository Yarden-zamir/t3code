import {
  AuthSettingsWriteScope,
  BROWSER_EXTENSION_MAX_CARDS_MAX,
  BROWSER_EXTENSION_MAX_CARDS_MIN,
  type BrowserExtensionClientRecord,
  type BrowserExtensionOpenTarget,
  type BrowserExtensionSettingsPatch,
  DEFAULT_BROWSER_EXTENSION_TEMPLATES,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, PuzzleIcon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentScope } from "~/state/session";
import { cn } from "~/lib/utils";
import {
  updateBrowserExtensionSettings,
  useAttachedBrowserExtensions,
} from "~/state/browserExtensions";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function parseCustomHosts(raw: string): ReadonlyArray<string> {
  return [
    ...new Set(
      raw
        .split(/[\s,]+/)
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry.length > 0),
    ),
  ];
}

function isUnsupportedExtensionRpcError(error: string): boolean {
  const lower = error.toLowerCase();
  return (
    lower.includes("unknown method") ||
    lower.includes("method not found") ||
    lower.includes("unsupported") ||
    lower.includes("not implemented") ||
    lower.includes("extension.subscribeattached")
  );
}

function AttachedExtensionSettingsBody({
  environmentId,
  client,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly client: BrowserExtensionClientRecord;
  readonly canWrite: boolean;
}) {
  const gt = useGT();
  const [customHostsDraft, setCustomHostsDraft] = useState(
    client.settings.enabledSites.customJiraHosts.join(", "),
  );
  const [maxCardsDraft, setMaxCardsDraft] = useState(String(client.settings.maxCardsPerPage));
  const [templatesDraft, setTemplatesDraft] = useState(client.settings.templates);
  const [saving, setSaving] = useState(false);

  const saveSettings = useAtomCommand(updateBrowserExtensionSettings, { reportFailure: true });

  const applyPatch = async (patch: BrowserExtensionSettingsPatch) => {
    if (!canWrite) return;
    setSaving(true);
    await saveSettings({
      environmentId,
      input: { sessionId: client.sessionId, patch },
    });
    setSaving(false);
  };

  const handleSaveCustomHosts = async () => {
    const nextHosts = parseCustomHosts(customHostsDraft);
    if (nextHosts.join(",") === client.settings.enabledSites.customJiraHosts.join(",")) return;
    await applyPatch({
      enabledSites: { customJiraHosts: nextHosts },
    });
  };

  const handleSaveMaxCards = async () => {
    const parsed = Number.parseInt(maxCardsDraft, 10);
    if (!Number.isFinite(parsed)) {
      setMaxCardsDraft(String(client.settings.maxCardsPerPage));
      return;
    }
    const clamped = Math.max(
      BROWSER_EXTENSION_MAX_CARDS_MIN,
      Math.min(BROWSER_EXTENSION_MAX_CARDS_MAX, parsed),
    );
    setMaxCardsDraft(String(clamped));
    if (clamped !== client.settings.maxCardsPerPage) {
      await applyPatch({ maxCardsPerPage: clamped });
    }
  };

  const handleSaveTemplate = async (key: keyof typeof DEFAULT_BROWSER_EXTENSION_TEMPLATES) => {
    if (templatesDraft[key] === client.settings.templates[key]) return;
    await applyPatch({ templates: { [key]: templatesDraft[key] } });
  };

  const handleResetTemplates = async () => {
    const defaults = { ...DEFAULT_BROWSER_EXTENSION_TEMPLATES };
    setTemplatesDraft(defaults);
    await applyPatch({ templates: defaults });
  };

  return (
    <div className="space-y-4 border-t border-border/50 bg-muted/15 px-3 py-4 sm:px-4">
      <div className="divide-y divide-border/50 rounded-lg border border-border/60 bg-background">
        <SettingsRow
          title={gt`GitHub`}
          description={gt`Show related threads, status badges, and Ask T3 on github.com.`}
          control={
            <Switch
              checked={client.settings.enabledSites.github}
              disabled={!canWrite || saving}
              onCheckedChange={(checked) => void applyPatch({ enabledSites: { github: checked } })}
            />
          }
        />
        <SettingsRow
          title={gt`Jira`}
          description={gt`Show related threads, status badges, and Ask T3 on Atlassian Jira.`}
          control={
            <Switch
              checked={client.settings.enabledSites.jira}
              disabled={!canWrite || saving}
              onCheckedChange={(checked) => void applyPatch({ enabledSites: { jira: checked } })}
            />
          }
        />
        <SettingsRow
          title={gt`Custom Jira hosts`}
          description={gt`Optional self-hosted Jira hostnames, comma-separated.`}
          control={
            <Input
              size="sm"
              className="w-56"
              value={customHostsDraft}
              disabled={!canWrite || saving}
              placeholder="jira.company.com"
              onChange={(event) => setCustomHostsDraft(event.target.value)}
              onBlur={() => void handleSaveCustomHosts()}
            />
          }
        />
        <SettingsRow
          title={gt`List status badges`}
          description={gt`Show compact live-status badges on pull request, issue, and Jira lists.`}
          control={
            <Switch
              checked={client.settings.showListBadges}
              disabled={!canWrite || saving}
              onCheckedChange={(checked) => void applyPatch({ showListBadges: checked })}
            />
          }
        />
        <SettingsRow
          title={gt`Include archived threads`}
          description={gt`Include archived threads below active matches.`}
          control={
            <Switch
              checked={client.settings.includeArchived}
              disabled={!canWrite || saving}
              onCheckedChange={(checked) => void applyPatch({ includeArchived: checked })}
            />
          }
        />
        <SettingsRow
          title={gt`Include sub-agent threads`}
          description={gt`Show delegated and provider sub-agent threads in results.`}
          control={
            <Switch
              checked={client.settings.includeSubagents}
              disabled={!canWrite || saving}
              onCheckedChange={(checked) => void applyPatch({ includeSubagents: checked })}
            />
          }
        />
        <SettingsRow
          title={gt`Open links in`}
          description={gt`Choose whether thread and Ask T3 links open in the desktop app or web app.`}
          control={
            <Select
              value={client.settings.openTarget}
              disabled={!canWrite || saving}
              onValueChange={(next) => {
                if (next === "desktop" || next === "web") {
                  void applyPatch({ openTarget: next as BrowserExtensionOpenTarget });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-36" aria-label={gt`Open links in`}>
                <SelectValue>
                  {(value: BrowserExtensionOpenTarget) =>
                    value === "web" ? gt`Web app` : gt`Desktop app`
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                <SelectItem value="desktop">
                  <T>Desktop app</T>
                </SelectItem>
                <SelectItem value="web">
                  <T>Web app</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          title={gt`Max cards per page`}
          description={gt`Maximum related thread cards shown inline before expanding.`}
          control={
            <Input
              size="sm"
              type="number"
              min={BROWSER_EXTENSION_MAX_CARDS_MIN}
              max={BROWSER_EXTENSION_MAX_CARDS_MAX}
              className="w-20"
              value={maxCardsDraft}
              disabled={!canWrite || saving}
              onChange={(event) => setMaxCardsDraft(event.target.value)}
              onBlur={() => void handleSaveMaxCards()}
            />
          }
        />
      </div>

      <div className="space-y-3 rounded-lg border border-border/60 bg-background p-3 sm:p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-medium text-foreground">
              <T>Composer templates</T>
            </h4>
            <p className="text-xs text-muted-foreground">
              <T>
                Prefilled text when opening T3 from GitHub or Jira. Variables: {"{{url}}"},{" "}
                {"{{title}}"}, {"{{number}}"}, {"{{repo}}"}, {"{{key}}"}, {"{{author}}"},{" "}
                {"{{body}}"}, {"{{checkName}}"}, {"{{checkUrl}}"}.
              </T>
            </p>
          </div>
          <Button
            size="xs"
            variant="outline"
            disabled={!canWrite || saving}
            onClick={() => void handleResetTemplates()}
          >
            <RotateCcwIcon className="size-3" />
            <T>Reset templates</T>
          </Button>
        </div>
        <div className="grid gap-3">
          {(
            [
              ["pr", gt`Pull request`],
              ["prComment", gt`Pull request comment`],
              ["ciCheck", gt`CI check`],
              ["issue", gt`Issue / Jira ticket`],
              ["issueComment", gt`Issue / Jira comment`],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="block space-y-1">
              <span className="block text-xs font-medium text-foreground">{label}</span>
              <Textarea
                size="sm"
                rows={2}
                value={templatesDraft[key]}
                disabled={!canWrite || saving}
                onChange={(event) =>
                  setTemplatesDraft((current) => ({ ...current, [key]: event.target.value }))
                }
                onBlur={() => void handleSaveTemplate(key)}
              />
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

function AttachedExtensionRow({
  environmentId,
  client,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly client: BrowserExtensionClientRecord;
  readonly canWrite: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const metadataParts = [client.browser, client.version ? `v${client.version}` : null].filter(
    (part): part is string => part !== null && part.length > 0,
  );
  const settingsSyncKey = JSON.stringify(client.settings);

  return (
    <div className="border-b border-border/60 last:border-b-0">
      <div className="flex items-center justify-between gap-3 px-3 py-3 sm:px-4">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
          <PuzzleIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium text-foreground">{client.label}</span>
              <Badge variant={client.connected ? "success" : "secondary"} size="sm">
                {client.connected ? <T>Connected</T> : <T>Paired</T>}
              </Badge>
            </div>
            {metadataParts.length > 0 ? (
              <p className="truncate text-xs text-muted-foreground">{metadataParts.join(" · ")}</p>
            ) : null}
          </div>
        </button>
        <Button size="xs" variant="outline" onClick={() => setExpanded((open) => !open)}>
          {expanded ? <T>Hide settings</T> : <T>Configure</T>}
        </Button>
      </div>

      {expanded ? (
        <AttachedExtensionSettingsBody
          key={settingsSyncKey}
          environmentId={environmentId}
          client={client}
          canWrite={canWrite}
        />
      ) : null}
    </div>
  );
}

export function BrowserExtensionsSection({
  environmentId,
  canRead,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly canRead: boolean;
}) {
  const gt = useGT();
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const { clients, error } = useAttachedBrowserExtensions(environmentId, canRead);

  if (environmentId === null || !canRead) return null;
  if (clients.length === 0 && (error === null || isUnsupportedExtensionRpcError(error))) {
    return null;
  }

  return (
    <SettingsSection title={gt`Browser extensions`}>
      <p className="border-b border-border/60 px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
        <T>
          Configure attached browser extensions. Changes sync immediately to connected extensions.
        </T>
      </p>
      {error !== null ? (
        <p className="px-3 py-3 text-xs text-destructive sm:px-4">{error}</p>
      ) : (
        <div>
          {clients.map((client) => (
            <AttachedExtensionRow
              key={client.sessionId}
              environmentId={environmentId}
              client={client}
              canWrite={canWriteSettings}
            />
          ))}
        </div>
      )}
    </SettingsSection>
  );
}
