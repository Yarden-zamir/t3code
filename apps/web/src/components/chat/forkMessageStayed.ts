import { getMessages, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../ui/toast";

/** Fork: tells the user that a waiting message was not sent, because its draft goes elsewhere. */
export async function reportMessageStayed(): Promise<void> {
  const m = await getMessages();
  toastManager.add(
    stackedThreadToast({
      type: "warning",
      title: m(msg("Message not sent")),
      description: m(msg("Draft changed while preparing this message. Review it and send again.")),
    }),
  );
}
