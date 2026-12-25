import {
  ACCOUNTS_COPY as COPY,
  accountErrorText,
  type AccountLine,
  planHeadline,
  planWarning,
  SEPARATE_LINES,
  sharedLines,
  sharedTitle,
} from "@t3tools/client-runtime/fork/accountsCopy";
import { MULTIPLE_ACCOUNTS_FAQ_URL } from "@t3tools/client-runtime/new-provider";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AccountPlan, AddAccountInput } from "@t3tools/contracts/forkInstanceRollover";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  FolderIcon,
  InfoIcon,
  LinkIcon,
  LockIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "../../../lib/utils";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Dialog } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../../ui/wizard";
import { ProviderWizardAuthenticationStep } from "../ProviderWizardAuthenticationStep";
import { SettingsGroup } from "../SettingsGroup";

const LINE_ICONS = {
  done: <CheckIcon className="text-success" />,
  change: <LinkIcon className="text-info" />,
  keep: <LockIcon className="text-muted-foreground" />,
} as const;

function Lines(props: { readonly title: string; readonly lines: ReadonlyArray<AccountLine> }) {
  const m = useMessages();
  return (
    <section className="grid gap-1.5">
      <h3 className="text-sm font-medium">{props.title}</h3>
      <SettingsGroup>
        {props.lines.map((line) => (
          <div
            key={m(line.title)}
            className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2.5 px-3 py-2.5 text-sm sm:grid-cols-[1rem_minmax(0,12rem)_minmax(0,1fr)] [&>svg]:mt-0.5 [&>svg]:size-4"
          >
            {LINE_ICONS[line.kind]}
            <span>{m(line.title)}</span>
            <span
              className={cn(
                "col-start-2 break-words sm:col-start-auto",
                line.kind !== "change" && "text-muted-foreground",
              )}
            >
              {m(line.text)}
            </span>
          </div>
        ))}
      </SettingsGroup>
    </section>
  );
}

/** What stands below the fields: the answer to the last look at the folder. */
type Look =
  | { readonly kind: "none" }
  | { readonly kind: "looking"; readonly previous: AccountPlan | null }
  | { readonly kind: "plan"; readonly plan: AccountPlan }
  | { readonly kind: "error"; readonly text: string };

/** Long enough that a name is not looked up at each letter. */
const LOOK_DELAY_MS = 350;

/** Fork: looks at the folder first, says what it will do, then does it and signs in. */
export function AddAccountDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly machine: string;
  readonly group: string;
  /** An account of the group, or the one that starts a group with the new account. */
  readonly beside: ProviderInstanceId;
  readonly onClose: () => void;
}) {
  const { environmentId, machine, group } = props;
  const [added, setAdded] = useState<{
    readonly instanceId: ProviderInstanceId;
    readonly name: string;
  } | null>(null);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <WizardPopup>
        <WizardHeader
          title={
            added === null ? (
              <T>
                Add account to <Var>{group}</Var>
              </T>
            ) : (
              <T>
                Sign in to <Var>{added.name}</Var>
              </T>
            )
          }
          description={
            <T>
              On{" "}
              <strong className="font-semibold text-foreground">
                <Var>{machine}</Var>
              </strong>
            </T>
          }
        />
        {added === null ? (
          <AddAccountForm
            {...props}
            onAdded={(account, signedIn) => (signedIn ? props.onClose() : setAdded(account))}
          />
        ) : (
          <ProviderWizardAuthenticationStep
            environmentId={environmentId}
            environmentLabel={machine}
            instanceId={added.instanceId}
            onFinish={props.onClose}
          />
        )}
      </WizardPopup>
    </Dialog>
  );
}

function AddAccountForm(props: {
  readonly environmentId: EnvironmentId;
  readonly beside: ProviderInstanceId;
  readonly onClose: () => void;
  readonly onAdded: (
    account: { readonly instanceId: ProviderInstanceId; readonly name: string },
    signedIn: boolean,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props;
  const silent = { reportFailure: false, reportDefect: false };
  const inspect = useAtomCommand(serverEnvironment.inspectAccount, silent);
  const add = useAtomCommand(serverEnvironment.addAccount, silent);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState<string | null>(null);
  const [look, setLook] = useState<Look>({ kind: "none" });
  const [adding, setAdding] = useState(false);
  const lookId = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const plan = look.kind === "plan" ? look.plan : look.kind === "looking" ? look.previous : null;

  const inputOf = (nextName: string, nextFolder: string | null): AddAccountInput => ({
    with: props.beside,
    name: nextName.trim(),
    ...(nextFolder?.trim() ? { folder: nextFolder.trim() } : {}),
  });
  const failure = (result: Parameters<typeof squashAtomCommandFailure>[0]) => {
    const error = squashAtomCommandFailure(result);
    const text = accountErrorText(error);
    return text !== undefined
      ? m(text)
      : error instanceof Error
        ? error.message
        : gt`The machine did not answer. Try again.`;
  };
  const lookAt = (nextName: string, nextFolder: string | null) => {
    clearTimeout(timer.current);
    const id = ++lookId.current;
    if (nextName.trim() === "") return setLook({ kind: "none" });
    setLook({ kind: "looking", previous: plan });
    timer.current = setTimeout(async () => {
      const result = await inspect({ environmentId, input: inputOf(nextName, nextFolder) });
      if (id !== lookId.current || isAtomCommandInterrupted(result)) return;
      setLook(
        result._tag === "Success"
          ? { kind: "plan", plan: result.value }
          : { kind: "error", text: failure(result) },
      );
    }, LOOK_DELAY_MS);
  };
  const submit = async () => {
    if (look.kind !== "plan" || adding) return;
    setAdding(true);
    const result = await add({
      environmentId,
      input: { ...inputOf(name, folder), folder: look.plan.folder },
    });
    setAdding(false);
    if (result._tag === "Success") {
      props.onAdded(
        { instanceId: result.value.instanceId, name: name.trim() },
        look.plan.signedIn !== null,
      );
    } else if (!isAtomCommandInterrupted(result)) {
      setLook({ kind: "error", text: failure(result) });
    }
  };
  const headline = plan === null ? null : planHeadline(plan);
  const warning = plan === null ? undefined : planWarning(plan);

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <WizardPanel>
        <div className="grid gap-4">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
            <div className="grid gap-1.5">
              <Label htmlFor="account-name">{m(COPY.name)}</Label>
              <Input
                id="account-name"
                autoFocus
                autoComplete="off"
                maxLength={64}
                value={name}
                disabled={adding}
                onChange={(event) => {
                  setName(event.target.value);
                  lookAt(event.target.value, folder);
                }}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="account-folder">
                <FolderIcon className="size-3.5 text-muted-foreground" />
                {m(COPY.folder)}
              </Label>
              <Input
                id="account-folder"
                dir="ltr"
                autoComplete="off"
                spellCheck={false}
                placeholder="~/.claude_name"
                value={folder ?? plan?.folder ?? ""}
                disabled={adding || name.trim() === ""}
                onChange={(event) => {
                  setFolder(event.target.value);
                  lookAt(name, event.target.value);
                }}
              />
            </div>
          </div>
          {look.kind === "error" ? (
            <Alert variant="error" role="alert">
              <TriangleAlertIcon aria-hidden />
              <AlertDescription>{look.text}</AlertDescription>
            </Alert>
          ) : plan === null || headline === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              {m(look.kind === "looking" ? COPY.looking : COPY.nameFirst)}
            </p>
          ) : (
            <div
              className={cn("grid gap-4", look.kind === "looking" && "opacity-60")}
              aria-busy={look.kind === "looking"}
            >
              <Alert variant={plan.signedIn === null ? "info" : "success"}>
                {plan.signedIn === null ? <FolderIcon aria-hidden /> : <CheckIcon aria-hidden />}
                <AlertTitle>{m(headline.title)}</AlertTitle>
                <AlertDescription>{m(headline.text)}</AlertDescription>
              </Alert>
              {warning === undefined ? null : (
                <Alert variant="warning">
                  <TriangleAlertIcon aria-hidden />
                  <AlertDescription>{m(warning)}</AlertDescription>
                </Alert>
              )}
              <Lines title={m(sharedTitle(plan))} lines={sharedLines(plan)} />
              <Lines title={m(COPY.separate)} lines={SEPARATE_LINES} />
            </div>
          )}
          <p className="flex gap-2 text-xs text-muted-foreground">
            <InfoIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>
              <T>
                We do not recommend managing multiple Claude accounts in T3 Code.{" "}
                <a
                  href={MULTIPLE_ACCOUNTS_FAQ_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  More info
                </a>
              </T>
            </span>
          </p>
        </div>
      </WizardPanel>
      <WizardFooter>
        <Button type="button" size="sm" variant="outline" onClick={props.onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="sm" disabled={look.kind !== "plan" || adding}>
          {m(adding ? COPY.adding : COPY.addAccount)}
        </Button>
      </WizardFooter>
    </form>
  );
}
