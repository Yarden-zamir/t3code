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
import { randomUUID } from "../lib/utils";
import { useSharedPrimarySetting } from "../hooks/useSharedPrimarySetting";
import { useProjects, useQuietThreadShells } from "../state/entities";

/** Fork: the rows of Up next, in the sidebar panel and in Settings. Each change saves at once. */
export function UpNextRulesEditor() {
  const gt = useGT();
  const m = useMessages();
  const { value: rules, canEdit, edit } = useSharedPrimarySetting("upNextRules");
  const { value: tabs } = useSharedPrimarySetting("sidebarTabs");
  const threads = useQuietThreadShells();
  const context = buildThreadRuleContext(useProjects(), "");
  const rows = rules.rows ?? DEFAULT_UP_NEXT_ROWS;
  const setRows = (change: (rows: ReadonlyArray<UpNextRow>) => ReadonlyArray<UpNextRow>) =>
    edit((current) => ({ ...current, rows: change(current.rows ?? DEFAULT_UP_NEXT_ROWS) }));
  const setRow = (id: string, change: (row: UpNextRow) => Partial<UpNextRow>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...change(row) } : row)));
  const move = (id: string, by: -1 | 1) =>
    setRows((current) => {
      const index = current.findIndex((row) => row.id === id);
      const target = index + by;
      if (index === -1 || target < 0 || target >= current.length) return current;
      return current.toSpliced(index, 1).toSpliced(target, 0, current[index]!);
    });
  const ruleOptions = (field: Parameters<typeof buildThreadRuleOptions>[0]["field"]) =>
    buildThreadRuleOptions({
      field,
      threads,
      context,
      tabs: sidebarTabRuleOptions(tabs, ""),
      resolve: m,
    });
  const addRow = () => {
    const row = { id: randomUUID(), name: gt`New row`, on: true, rules: [] };
    setRows((current) => [...current, row]);
  };
  return (
    <fieldset
      disabled={!canEdit}
      className="flex w-full min-w-0 flex-col gap-3 text-xs [&:disabled_:is(button,input)]:opacity-64"
    >
      {canEdit ? null : (
        <p className="text-warning-foreground">
          <T>These rows cannot change here. Connect to a server that lets you change settings.</T>
        </p>
      )}
      <p className="text-muted-foreground">
        <T>A thread goes to the first row whose rules all match it. The longest wait is first.</T>
      </p>
      <label className="flex items-center gap-2 border-b border-border pb-3 font-medium">
        <Switch
          checked={rules.pinnedFirst}
          onCheckedChange={(on) => edit((current) => ({ ...current, pinnedFirst: Boolean(on) }))}
          disabled={!canEdit}
        />
        <T>Pinned threads first</T>
      </label>
      {rows.map((row, index) => {
        const isDefault = DEFAULT_UP_NEXT_ROWS.some(({ name }) => name === row.name);
        const name = isDefault ? m(row.name) : row.name;
        return (
          <div
            key={row.id}
            role="group"
            aria-label={name}
            className="flex flex-col gap-1.5 border-b border-border pb-3"
          >
            <div className="flex items-center gap-1">
              <Switch
                checked={row.on}
                onCheckedChange={(on) => setRow(row.id, () => ({ on: Boolean(on) }))}
                disabled={!canEdit}
                aria-label={name}
              />
              <DraftInput
                size="sm"
                value={name}
                aria-label={gt`Name of ${{ name }}`}
                onCommit={(next) => {
                  const text = next.trim();
                  if (text.length > 0 && text !== name) setRow(row.id, () => ({ name: text }));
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
              onChangeRules={(change) => setRow(row.id, ({ rules }) => ({ rules: change(rules) }))}
            />
          </div>
        );
      })}
      <div
        role="group"
        aria-label={gt`Leave out`}
        className="flex flex-col gap-1.5 border-b border-border pb-3"
      >
        <span className="font-medium">
          <T>Leave out</T>
        </span>
        <p className="text-muted-foreground">
          <T>Threads that match all of these are in no row.</T>
        </p>
        <ThreadRuleSet
          rules={rules.leaveOut}
          ruleOptions={ruleOptions}
          onChangeRules={(change) =>
            edit((current) => ({ ...current, leaveOut: change(current.leaveOut) }))
          }
        />
      </div>
      <div className="flex justify-between">
        <Button size="xs" variant="ghost" onClick={addRow}>
          <PlusIcon />
          <T>Add row</T>
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={rules.rows === null && rules.leaveOut.length === 0 && rules.pinnedFirst}
          onClick={() => edit(() => ({ rows: null, leaveOut: [], pinnedFirst: true }))}
        >
          <T>Use the default rows</T>
        </Button>
      </div>
    </fieldset>
  );
}
