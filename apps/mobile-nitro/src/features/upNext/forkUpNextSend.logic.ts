/** Fork: what the button of Up next may send, and what it says about a send that went wrong. */

/** A draft that the button passes without sending it, as it was. */
export interface GuardedDraft {
  readonly content: string;
  /** It came back after a send that failed or that nobody confirmed, so it may be there already. */
  readonly cameBack: boolean;
}

/**
 * The guard of a draft as its thread opens. The button never sends what waited there. A draft that
 * the user opened by hand can go, except one that came back.
 */
export function guardOnOpen(
  guard: GuardedDraft | undefined,
  content: string,
  openedByButton: boolean,
): GuardedDraft | undefined {
  const cameBack = guard?.cameBack === true && guard.content === content;
  return openedByButton || cameBack ? { content, cameBack } : undefined;
}

/** A guard ends for good with the first change, also when the user takes the change back. */
export const guardAfterChange = (guard: GuardedDraft | undefined, content: string) =>
  guard?.content === content ? guard : undefined;

/**
 * What the button does with the open question: `send` its answer, `stay` because a complete answer
 * cannot leave yet, or `pass` because there is nothing to send.
 */
export function answerStep(question: {
  readonly canResume: boolean;
  /** The user picked or typed something that did not fail before. */
  readonly isTouched: boolean;
  readonly isComplete: boolean;
  readonly isResponding: boolean;
  /** `unknown` until the machine says what this phone may do. */
  readonly permission: "granted" | "denied" | "unknown";
}): "send" | "stay" | "pass" {
  // Neither can change by waiting, so the button must not hold the user.
  if (!question.canResume || question.permission === "denied") return "pass";
  if (question.isResponding) return "stay";
  if (!question.isTouched || !question.isComplete) return "pass";
  return question.permission === "granted" ? "send" : "stay";
}
