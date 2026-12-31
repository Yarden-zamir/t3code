// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- The panel calls this outside an Effect runtime.
/** How long unsent text comes back after its panel closed. */
const LIFETIME_MS = 60_000;

/**
 * Fork: the text of the assistant panel, in memory only. What was left unsent comes back in the next
 * panel of the assistant button within a minute, and is deleted then. A share never gets it.
 */
export function createUnsentText() {
  let current = "";
  /** The last panel. A claim keeps its own, so a late answer cannot touch the text of another one. */
  let panel: { closedAt: number | null } = { closedAt: 0 };
  let kept: { readonly text: string; readonly until: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const drop = () => {
    clearTimeout(timer);
    kept = null;
  };
  /** The minute counts from the closing of its panel, however late the text comes. */
  const keep = (text: string, closedAt: number) => {
    const until = closedAt + LIFETIME_MS;
    if (text.trim() === "" || Date.now() >= until) return;
    drop();
    kept = { text, until };
    timer = setTimeout(drop, until - Date.now());
  };
  const close = () => {
    panel.closedAt ??= Date.now();
    keep(current, panel.closedAt);
    current = "";
  };

  return {
    open: (isShare: boolean) => {
      close();
      if (!isShare && kept !== null) {
        // The timer waits while Android holds the app.
        if (Date.now() < kept.until) current = kept.text;
        drop();
      }
      panel = { closedAt: null };
    },
    close,
    read: () => current,
    write: (text: string) => {
      if (panel.closedAt === null) current = text;
    },
    /** Takes the text for one send, so nothing else can send it again. */
    claim: () => {
      const claimed = { text: current, panel };
      current = "";
      return claimed;
    },
    /** The send failed. Text that was written since stays. */
    putBack: (claimed: { readonly text: string; readonly panel: { closedAt: number | null } }) => {
      if (claimed.panel.closedAt === null) {
        if (current === "") current = claimed.text;
      } else if (current === "" && kept === null) keep(claimed.text, claimed.panel.closedAt);
    },
  };
}
