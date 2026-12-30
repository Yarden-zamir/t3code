import type {
  DesktopAppActivationCancel,
  DesktopAppActivationRequest,
} from "@t3tools/contracts/desktopAppActivation";
import { expect, it, vi } from "vite-plus/test";

import { DesktopAppActivationBroker } from "./DesktopAppActivationBroker.ts";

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
