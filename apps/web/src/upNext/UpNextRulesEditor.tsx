import { DEFAULT_UP_NEXT_ROWS } from "@t3tools/client-runtime/fork/upNext";
import {
  buildThreadRuleContext,
  buildThreadRuleOptions,
} from "@t3tools/client-runtime/fork/threadRules";
import { sidebarTabRuleOptions } from "@t3tools/client-runtime/state/sidebarTabs";
import type { UpNextRow } from "@t3tools/contracts/forkUpNext";
import { T, useGT, useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";

import { ThreadRuleSet } from "../components/filters/ThreadRuleEditor";
import { Button } from "../components/ui/button";
import { DraftInput } from "../components/ui/draft-input";
import { Switch } from "../components/ui/switch";
import { usePrimarySettings } from "../hooks/useSettings";
import { randomUUID } from "../lib/utils";
import { useSharedPrimarySetting } from "../hooks/useSharedPrimarySetting";
import { useProjects, useQuietThreadShells } from "../state/entities";

/** Fork: the rows of Up next, in the sidebar panel and in Settings. Each change saves at once. */
export function UpNextRulesEditor() {
  const gt = useGT();
  const m = useMessages();
  const {
    saved: rules,
    canEdit,
    update,
  } = useSharedPrimarySetting("upNextRules", gt`Rules not saved`);
  const tabs = usePrimarySettings((settings) => settings.sidebarTabs);
  const threads = useQuietThreadShells();
  const context = buildThreadRuleContext(useProjects(), "");
  const rows = rules.rows ?? DEFAULT_UP_NEXT_ROWS;
  const setRows = (change: (rows: ReadonlyArray<UpNextRow>) => ReadonlyArray<UpNextRow>) =>
    update((current) => ({ ...current, rows: change(current.rows ?? DEFAULT_UP_NEXT_ROWS) }));
  const setRow = (id: string, change: Partial<UpNextRow>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...change } : row)));
  const move = (id: string, by: -1 | 1) =>
    setRows((current) => {
      const index = current.findIndex((row) => row.id === id);
      const next = current.filter((row) => row.id !== id);
      return index === -1 ? current : next.toSpliced(index + by, 0, current[index]!);
    });
  const ruleOptions = (field: Parameters<typeof buildThreadRuleOptions>[0]["field"]) =>
    buildThreadRuleOptions({
      field,
      threads,
      context,
      tabs: sidebarTabRuleOptions(tabs, ""),
      resolve: m,
    });
  return (
    <div className="flex w-full flex-col gap-3 text-xs" inert={!canEdit}>
      {canEdit ? null : (
        <p className="text-warning-foreground">
          <T>These rows cannot change here. Connect to a server that lets you change settings.</T>
        </p>
      )}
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
                onClick={() => move(row.id, -1)}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon-micro"
                variant="ghost-muted"
                disabled={index === rows.length - 1}
                aria-label={gt`Move ${{ name }} down`}
                onClick={() => move(row.id, 1)}
              >
                <ArrowDownIcon />
              </Button>
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Delete ${{ name }}`}
                onClick={() => setRows((current) => current.filter(({ id }) => id !== row.id))}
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
          onSetRules={(leaveOut) => update((current) => ({ ...current, leaveOut }))}
        />
      </div>
      <div className="flex justify-between">
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            setRows((current) => [
              ...current,
              { id: randomUUID(), name: gt`New row`, on: true, rules: [] },
            ])
          }
        >
          <PlusIcon />
          <T>Add row</T>
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={rules.rows === null && rules.leaveOut.length === 0}
          onClick={() => update(() => ({ rows: null, leaveOut: [] }))}
        >
          <T>Use the default rows</T>
        </Button>
      </div>
    </div>
  );
}
