/**
 * Fork: the rules of one set as chips, with the controls that add one. Sidebar tabs and every
 * other fork list that rules fill edit their rules here.
 */
import {
  isKnownThreadRule,
  type StoredThreadRule,
  type ThreadRule,
  type ThreadRuleField,
} from "@t3tools/contracts/sidebarTabs";
import {
  isAnyTabRule,
  THREAD_RULE_FIELDS,
  threadRuleFieldLabel,
  type ThreadRuleOption,
  toggleThreadRuleValue,
} from "@t3tools/client-runtime/fork/threadRules";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { FilterChip, flipFilterOperator } from "./FilterChip";

type ValueField = Exclude<ThreadRuleField, "title">;
type RuleOptions = (field: ValueField) => ReadonlyArray<ThreadRuleOption>;
type Rules = ReadonlyArray<StoredThreadRule>;

function ruleValueLabel(rule: ThreadRule, options: ReadonlyArray<ThreadRuleOption>, none: string) {
  return rule.values
    .map((value) =>
      rule.field === "title"
        ? `"${value ?? ""}"`
        : (options.find((option) => option.value === value)?.label ?? value ?? none),
    )
    .join(", ");
}

/** React keys for rules, which have no id. Equal rules get a counter. */
function ruleKeys(rules: Rules): string[] {
  const seen = new Map<string, number>();
  return rules.map((rule) => {
    const base = `${rule.field}:${rule.operator}:${rule.values.map((value) => value ?? "").join("|")}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return `${base}#${count}`;
  });
}

function RuleChip(props: {
  rule: StoredThreadRule;
  ruleOptions: RuleOptions;
  onChange: (rule: ThreadRule) => void;
  onRemove: () => void;
}) {
  const { rule, onRemove } = props;
  const gt = useGT();
  const m = useMessages();
  // A rule from a newer T3 version: this version skips it, and it can only go.
  if (!isKnownThreadRule(rule)) {
    return (
      <FilterChip
        field={gt`Rule`}
        operator={null}
        value={gt`from a newer version`}
        onRemove={onRemove}
      />
    );
  }
  const field = threadRuleFieldLabel(rule.field, m);
  if (isAnyTabRule(rule)) {
    return (
      <FilterChip
        field={field}
        operator={null}
        value={gt({ context: "any tab" })`any`}
        onRemove={onRemove}
      />
    );
  }
  if (rule.field === "title") {
    // A title rule reads as a sentence of its own: "Title: contains "fork"".
    const text = ruleValueLabel(rule, [], "");
    return (
      <FilterChip
        field={field}
        operator={null}
        value={rule.operator === "is" ? gt`contains ${{ text }}` : gt`does not contain ${{ text }}`}
        onRemove={onRemove}
      />
    );
  }
  return (
    <FilterChip
      field={field}
      operator={rule.operator}
      value={ruleValueLabel(rule, props.ruleOptions(rule.field), gt`None`)}
      onFlip={() => props.onChange({ ...rule, operator: flipFilterOperator(rule.operator) })}
      onRemove={onRemove}
    />
  );
}

export interface ThreadRuleSetProps {
  readonly rules: Rules;
  readonly ruleOptions: RuleOptions;
  /** The change runs on the saved rules, which another device can have changed meanwhile. */
  readonly onChangeRules: (change: (rules: Rules) => Rules) => void;
  /** False where "any tab" would only mean every thread, as in the rules of Up next. */
  readonly keepsAnyTab?: boolean;
}

/** The rules of one set as chips, with the controls that add one. */
export function ThreadRuleSet(props: ThreadRuleSetProps) {
  return (
    <>
      <ThreadRuleChips {...props} />
      <AddThreadRule {...props} />
    </>
  );
}

/** The rules as chips. A click on "is" flips it, and × removes the rule. */
function ThreadRuleChips(props: ThreadRuleSetProps) {
  const { rules, onChangeRules } = props;
  const keys = ruleKeys(rules);
  /** Replaces the rule that the chip shows, or removes it. */
  const replace = (key: string | undefined, next: ReadonlyArray<ThreadRule>) =>
    onChangeRules((current) => {
      const index = ruleKeys(current).findIndex((candidate) => candidate === key);
      return index === -1 ? current : current.toSpliced(index, 1, ...next);
    });
  return (
    <div className="flex flex-wrap gap-1">
      {rules.map((rule, index) => (
        <RuleChip
          key={keys[index]}
          rule={rule}
          ruleOptions={props.ruleOptions}
          onChange={(next) => replace(keys[index], [next])}
          onRemove={() => replace(keys[index], [])}
        />
      ))}
    </div>
  );
}

/** "Add rule" with a submenu per field, and a field for a rule on the title. */
function AddThreadRule(props: ThreadRuleSetProps) {
  const { rules, onChangeRules, keepsAnyTab = true } = props;
  const gt = useGT();
  const m = useMessages();
  const [titleText, setTitleText] = useState("");
  const knownRules = rules.filter(isKnownThreadRule);
  const toggleValue = (field: ThreadRuleField, value: string | null, checked: boolean) =>
    onChangeRules((current) =>
      toggleThreadRuleValue(current, field, value, checked, { keepsAnyTab }),
    );
  return (
    <div className="flex items-center gap-1.5">
      <Menu>
        <MenuTrigger render={<Button variant="outline" size="xs" />}>
          <PlusIcon />
          <T>Add rule</T>
        </MenuTrigger>
        <MenuPopup align="start">
          {THREAD_RULE_FIELDS.filter((field): field is ValueField => field !== "title").map(
            (field) => (
              <MenuSub key={field}>
                <MenuSubTrigger>{threadRuleFieldLabel(field, m)}</MenuSubTrigger>
                <MenuSubPopup className="max-h-80 max-w-64 overflow-y-auto">
                  {field === "tab" && keepsAnyTab ? (
                    <MenuItem
                      onClick={() =>
                        onChangeRules((current) => [
                          ...current.filter((rule) => rule.field !== "tab"),
                          { field: "tab", operator: "is_not", values: [] },
                        ])
                      }
                    >
                      <T>Any tab (shows every thread)</T>
                    </MenuItem>
                  ) : null}
                  {props.ruleOptions(field).map((option) => (
                    <MenuCheckboxItem
                      key={option.value ?? ""}
                      checked={knownRules.some(
                        (rule) => rule.field === field && rule.values.includes(option.value),
                      )}
                      onCheckedChange={(checked) => toggleValue(field, option.value, checked)}
                    >
                      <span className="min-w-0 truncate">{option.label}</span>
                    </MenuCheckboxItem>
                  ))}
                </MenuSubPopup>
              </MenuSub>
            ),
          )}
        </MenuPopup>
      </Menu>
      <form
        className="flex min-w-0 flex-1 items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          const text = titleText.trim();
          if (text.length === 0) return;
          toggleValue("title", text, true);
          setTitleText("");
        }}
      >
        <Input
          size="sm"
          value={titleText}
          placeholder={gt`Title contains…`}
          aria-label={gt`Add a title rule`}
          onChange={(event) => setTitleText(event.target.value)}
        />
      </form>
    </div>
  );
}
