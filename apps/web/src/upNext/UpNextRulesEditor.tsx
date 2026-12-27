import { DEFAULT_UP_NEXT_ROWS } from "@t3tools/client-runtime/fork/upNext";
import {
  buildThreadRuleContext,
  buildThreadRuleOptions,
} from "@t3tools/client-runtime/fork/threadRules";
import { sidebarTabRuleOptions } from "@t3tools/client-runtime/state/sidebarTabs";
import type { UpNextRow, UpNextRules } from "@t3tools/contracts/forkUpNext";
import { T, useGT, useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";

import { ThreadRuleSet } from "../components/filters/ThreadRuleEditor";
import { Button } from "../components/ui/button";
import { DraftInput } from "../components/ui/draft-input";
import { Switch } from "../components/ui/switch";
import { toastManager } from "../components/ui/toast";
import { usePrimarySettings } from "../hooks/useSettings";
import { randomUUID } from "../lib/utils";
import { useShareServerSettingsToMachineMap } from "../machineMap/shareSettings";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

/** Saves the rows on the primary environment and shares them, like the sidebar tabs. */
function useSaveRules() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const persist = useAtomCommand(serverEnvironment.updateSettings, "Up next rules update");
  const share = useShareServerSettingsToMachineMap();
  const gt = useGT();
  const failed = gt`Rules not saved`;
  return async (upNextRules: UpNextRules) => {
    if (primaryEnvironmentId === null) return;
    const result = await persist({
      environmentId: primaryEnvironmentId,
      input: { patch: { upNextRules } },
    });
    if (result._tag === "Success") share(primaryEnvironmentId, ["upNextRules"]);
    else toastManager.add({ type: "error", title: failed });
  };
}

/** Fork: the rows of Up next, in the sidebar panel and in Settings. Each change saves at once. */
export function UpNextRulesEditor() {
  const gt = useGT();
  const m = useMessages();
  const rules = usePrimarySettings((settings) => settings.upNextRules);
  const tabs = usePrimarySettings((settings) => settings.sidebarTabs);
  const threads = useQuietThreadShells();
  const context = buildThreadRuleContext(useProjects(), "");
  const save = useSaveRules();
  const rows = rules.rows ?? DEFAULT_UP_NEXT_ROWS;
  const setRows = (next: ReadonlyArray<UpNextRow>) => void save({ ...rules, rows: next });
  const setRow = (id: string, change: Partial<UpNextRow>) =>
    setRows(rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
  const move = (index: number, by: -1 | 1) => {
    const next = [...rows];
    const [row] = next.splice(index, 1);
    next.splice(index + by, 0, row!);
    setRows(next);
  };
  const ruleOptions = (field: Parameters<typeof buildThreadRuleOptions>[0]["field"]) =>
    buildThreadRuleOptions({
      field,
      threads,
      context,
      tabs: sidebarTabRuleOptions(tabs, ""),
      resolve: m,
    });
  return (
    <div className="flex w-full flex-col gap-3 text-xs">
      <p className="text-muted-foreground">
        <T>A thread goes to the first row whose rules all match it. The longest wait is first.</T>
      </p>
      {rows.map((row, index) => {
        const isDefault = DEFAULT_UP_NEXT_ROWS.some(({ name }) => name === row.name);
        const name = isDefault ? m(row.name) : row.name;
        return (
          <div key={row.id} className="flex flex-col gap-1.5 border-b border-border pb-3">
            <div className="flex items-center gap-1">
              <Switch
                checked={row.on}
                onCheckedChange={(on) => setRow(row.id, { on: Boolean(on) })}
                aria-label={name}
              />
              <DraftInput
                size="sm"
                value={name}
                aria-label={gt`Row name`}
                onCommit={(next) => {
                  const text = next.trim();
                  if (text.length > 0 && text !== name) setRow(row.id, { name: text });
                }}
              />
              <Button
                size="icon-micro"
                variant="ghost-muted"
                disabled={index === 0}
                aria-label={gt`Move ${{ name }} up`}
                onClick={() => move(index, -1)}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon-micro"
                variant="ghost-muted"
                disabled={index === rows.length - 1}
                aria-label={gt`Move ${{ name }} down`}
                onClick={() => move(index, 1)}
              >
                <ArrowDownIcon />
              </Button>
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Delete ${{ name }}`}
                onClick={() => setRows(rows.filter(({ id }) => id !== row.id))}
              >
                <Trash2Icon />
              </Button>
            </div>
            <ThreadRuleSet
              rules={row.rules}
              ruleOptions={ruleOptions}
              onSetRules={(next) => setRow(row.id, { rules: next })}
            />
          </div>
        );
      })}
      <div className="flex flex-col gap-1.5 border-b border-border pb-3">
        <span className="font-medium">
          <T>Leave out</T>
        </span>
        <p className="text-muted-foreground">
          <T>Threads that match all of these are in no row. What you put on top stays.</T>
        </p>
        <ThreadRuleSet
          rules={rules.leaveOut}
          ruleOptions={ruleOptions}
          onSetRules={(leaveOut) => void save({ ...rules, leaveOut })}
        />
      </div>
      <div className="flex justify-between">
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            setRows([...rows, { id: randomUUID(), name: gt`New row`, on: true, rules: [] }])
          }
        >
          <PlusIcon />
          <T>Add row</T>
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={rules.rows === null && rules.leaveOut.length === 0}
          onClick={() => void save({ rows: null, leaveOut: [] })}
        >
          <T>Use the default rows</T>
        </Button>
      </div>
    </div>
  );
}
