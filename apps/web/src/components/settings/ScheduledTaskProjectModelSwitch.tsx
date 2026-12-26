import { T } from "gt-react";

import { Label } from "../ui/label";
import { Switch } from "../ui/switch";

/** Fork: a scheduled task that takes the project default model of the moment when it runs. */
export function ScheduledTaskProjectModelSwitch(props: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <Label htmlFor="scheduled-task-project-default-model">
          <T>Use project default model</T>
        </Label>
        <p className="text-sm text-muted-foreground">
          <T>
            Each run uses the project default model at that time. A run that posts into a thread
            keeps that thread's model.
          </T>
        </p>
      </div>
      <Switch
        id="scheduled-task-project-default-model"
        checked={props.checked}
        onCheckedChange={props.onChange}
      />
    </div>
  );
}
