import type {
  DesktopAppActivationCancel,
  DesktopAppActivationRequest,
} from "@t3tools/contracts/desktopAppActivation";
import { expect, it, vi } from "vite-plus/test";

import { DesktopAppActivationBroker } from "./DesktopAppActivationBroker.ts";
import { BROKER_TIMEOUT_MS, withDeadline } from "./forkActivationDeadline.ts";

const request = (requestId: string): DesktopAppActivationRequest => ({
  version: 1,
  requestId,
  type: "open-workspace",
  workspaceRoot: "/workspace/project",
  platform: "linux",
});

it("tells the window when a command timed out or left, before it hands over the next one", async () => {
  vi.useFakeTimers();
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  const messages: string[] = [];
  const broker = new DesktopAppActivationBroker({ requestTimeoutMs: 15_000, activate: () => {} });
  broker.registerRenderer((message: DesktopAppActivationRequest | DesktopAppActivationCancel) => {
    messages.push(`${message.type} ${message.requestId}`);
  });
  const timedOut = broker.request(request("timed-out"));
  vi.advanceTimersByTime(10_000);
  void broker.request(request("left"));
  vi.advanceTimersByTime(5_000);
  await expect(timedOut).resolves.toMatchObject({ code: "request-timeout" });
  // The command has its own, shorter patience: it closes the socket.
  broker.cancel("left");
  expect(messages).toEqual([
    "open-workspace timed-out",
    "cancel timed-out",
    "open-workspace left",
    "cancel left",
  ]);
  broker.close();
});

it("reports a timeout only after the deadline that the window keeps", async () => {
  vi.useFakeTimers({ now: 0 });
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  const broker = new DesktopAppActivationBroker({
    requestTimeoutMs: BROKER_TIMEOUT_MS,
    activate: () => {},
  });
  const sent: DesktopAppActivationRequest[] = [];
  broker.registerRenderer((message) => void (message.type !== "cancel" && sent.push(message)));
  const reported = vi.fn();
  void broker.request(withDeadline(request("slow"))).then(reported);
  const { expiresAt } = sent[0]!;
  await vi.advanceTimersByTimeAsync(expiresAt!);
  expect(reported).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(reported).toHaveBeenCalledOnce();

  // The command has less patience when the app read its request late.
  expect(withDeadline({ ...request("late"), expiresAt: 20 }).expiresAt).toBe(20);
  broker.close();
});
