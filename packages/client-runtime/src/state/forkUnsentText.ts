// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- The panel calls this outside an Effect runtime.
/** How long unsent text comes back after its panel closed. */
const LIFETIME_MS = 60_000;

/**
 * Fork: the text of the assistant panel, in memory only. What was left unsent comes back in the next
 * panel of the assistant button within a minute, and is deleted then. A share never gets it.
 */
export function createUnsentText() {
  let current = "";
  /** Grows with each opening, so a late answer cannot touch the text of another one. */
  let opening = 0;
  let isOpen = false;
  let kept: { readonly text: string; readonly until: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const drop = () => {
    clearTimeout(timer);
    kept = null;
  };
  const keep = (text: string) => {
    if (text.trim() === "") return;
    drop();
    kept = { text, until: Date.now() + LIFETIME_MS };
    timer = setTimeout(drop, LIFETIME_MS);
  };

  return {
    open: (isShare: boolean) => {
      keep(current);
      current = "";
      if (!isShare && kept !== null) {
        // The timer waits while Android holds the app.
        if (Date.now() < kept.until) current = kept.text;
        drop();
      }
      isOpen = true;
      opening += 1;
    },
    close: () => {
      isOpen = false;
      keep(current);
      current = "";
    },
    read: () => current,
    write: (text: string) => {
      if (isOpen) current = text;
    },
    /** Takes the text for one send, so nothing else can send it again. */
    claim: () => {
      const claimed = { text: current, opening };
      current = "";
      return claimed;
    },
    /** The send failed. Text that was written since stays. */
    putBack: (claimed: { readonly text: string; readonly opening: number }) => {
      if (isOpen && claimed.opening === opening) {
        if (current === "") current = claimed.text;
      } else if (current === "" && kept === null) keep(claimed.text);
    },
  };
}
