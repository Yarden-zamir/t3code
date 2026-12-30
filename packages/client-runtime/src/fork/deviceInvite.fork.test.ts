import { ClientEnrollResponse } from "@t3tools/contracts/machineMap";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  type DeviceResponse,
  type DeviceTransport,
  exchangeDeviceInvite,
  parseDeviceInvite,
  readDeviceInviteAppLink,
  readDeviceMachines,
} from "./deviceInvite.ts";
import { enrollWithDeviceInvite } from "./deviceEnroll.ts";
import { requestHeaderRules, setRequestHeaderRules } from "./requestHeaderRules.ts";

const CODE = "0123456789abcdef0123456789abcdef";
const INVITE = { exchangeUrl: "https://kitshn.example.com/join/device", code: CODE };
const TOKEN = { clientId: "pixel.access", clientSecret: "secret" };

const machine = (id: string, capability: string) => ({
  id,
  name: id.toUpperCase(),
  origin: `https://t3-${id}.example.com`,
  card: `${id}-card`,
  capabilities: [capability],
  level: "use",
});

const ENROLLED = Schema.decodeSync(ClientEnrollResponse)({
  clientId: "pixel.access",
  name: "Pixel",
  serviceToken: TOKEN,
  machines: [
    machine("vps", "external:t3"),
    machine("vps", "external:agents"),
    machine("nas", "workload"),
  ],
  machinesUrl: "https://kitshn.example.com/device/machines",
});

const json = (status: number, body: unknown, finalUrl = "https://kitshn.example.com/x") =>
  ({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
    finalUrl,
  }) satisfies DeviceResponse;

const answering =
  (response: DeviceResponse): DeviceTransport =>
  async () =>
    response;

describe("parseDeviceInvite", () => {
  it("takes kitshn's device invite link with a 32 hex code", () => {
    expect(parseDeviceInvite(` https://kitshn.example.com/join/device#code=${CODE} `)).toEqual(
      INVITE,
    );
  });

  it.each([
    `http://kitshn.example.com/join/device#code=${CODE}`,
    `https://kitshn.example.com/enroll/client#code=${CODE}`,
    "https://kitshn.example.com/join/device#code=0123",
    `https://kitshn.example.com/join/device#code=${CODE.toUpperCase()}`,
    "https://kitshn.example.com/join/device",
    "not a link",
  ])("refuses %s", (text) => {
    expect(parseDeviceInvite(text)).toBeNull();
  });
});

describe("readDeviceInviteAppLink", () => {
  const invite = `https://kitshn.example.com/join/device#code=${CODE}`;
  // K-720: kitshn fills `{inviteUrl}` with the whole invite link, URL-encoded.
  const slot = encodeURIComponent(invite);

  it.each([
    `t3code://join-device?inviteUrl=${slot}`,
    `t3code-dev://join-device/?inviteUrl=${slot}`,
  ])("takes the invite from %s", (link) => {
    expect(readDeviceInviteAppLink(link)).toBe(invite);
  });

  it.each([
    `t3code-preview://join-device?inviteUrl=${slot}`,
    `https://join-device?inviteUrl=${slot}`,
    `t3code://pair?inviteUrl=${slot}`,
    `t3code://join-device/other?inviteUrl=${slot}`,
    `t3code://user@join-device?inviteUrl=${slot}`,
    `t3code://join-device?inviteUrl=${slot}#x`,
    `t3code://join-device?inviteUrl=${slot}&inviteUrl=${slot}`,
    `t3code://join-device?inviteUrl=${slot}&next=x`,
    `t3code://join-device?inviteUrl=${encodeURIComponent(`http://kitshn.example.com/join/device#code=${CODE}`)}`,
    "t3code://join-device",
  ])("refuses %s", (link) => {
    expect(readDeviceInviteAppLink(link)).toBeNull();
  });
});

describe("exchangeDeviceInvite", () => {
  it.each([
    [404, "Ask the owner for a new invite"],
    [410, "expired"],
    [423, "The invite stays"],
    [502, "The invite stays"],
    [503, "The invite stays"],
    [500, "kitshn refused the invite: x"],
  ])("names what %i means", async (status, text) => {
    await expect(
      exchangeDeviceInvite(INVITE, "Pixel", answering(json(status, { error: "x" }))),
    ).rejects.toThrow(text);
  });

  // kitshn may have changed the secret already, so a retry would only get 404.
  it.each(["no answer", "connection lost before the body"])(
    "never sends the code again after a network error: %s",
    async (failure) => {
      let sent = 0;
      const lost: DeviceTransport = async () => {
        sent++;
        throw new Error(failure);
      };
      await expect(exchangeDeviceInvite(INVITE, "Pixel", lost)).rejects.toThrow(
        "ask the owner for a new invite",
      );
      expect(sent).toBe(1);
    },
  );
});

describe("exchangeDeviceInvite answer", () => {
  it("keeps the secret when one machine entry does not decode", async () => {
    const enrolled = await exchangeDeviceInvite(
      INVITE,
      "Pixel",
      answering(json(200, { ...ENROLLED, machines: [ENROLLED.machines[0], { id: 7 }] })),
    );
    expect(enrolled.serviceToken).toEqual(TOKEN);
    expect(enrolled.machines).toHaveLength(1);
  });
});

describe("readDeviceMachines", () => {
  it("keeps only the T3 cards", async () => {
    const list = await readDeviceMachines(
      ENROLLED.machinesUrl,
      TOKEN,
      answering(json(200, { machines: [machine("mac", "external:t3"), ...ENROLLED.machines] })),
    );
    expect(list).toEqual({
      _tag: "machines",
      machines: [
        { id: "mac", name: "MAC", origin: "https://t3-mac.example.com" },
        { id: "vps", name: "VPS", origin: "https://t3-vps.example.com" },
      ],
    });
  });

  it("reads a redirect to the Access login as a refused token", async () => {
    const login = json(200, {}, "https://team.cloudflareaccess.com/cdn-cgi/access/login");
    expect(await readDeviceMachines(ENROLLED.machinesUrl, TOKEN, answering(login))).toEqual({
      _tag: "refused",
    });
  });
});

describe("enrollWithDeviceInvite", () => {
  it("saves the token at the list origin first, and pairs only T3 machines", async () => {
    const steps: Array<string> = [];
    const result = await enrollWithDeviceInvite(INVITE, {
      exchange: async () => ENROLLED,
      saveToken: async (origin) => void steps.push(`save ${origin}`),
      saveClient: () => void steps.push("client"),
      pair: async (paired) => void steps.push(`pair ${paired.id}`),
    });
    expect(steps).toEqual([
      "save https://kitshn.example.com",
      "client",
      "save https://t3-vps.example.com",
      "pair vps",
    ]);
    expect(result).toEqual({ name: "Pixel", paired: ["VPS"], failed: [] });
  });

  it("renews the addresses that hold the token of the enrollment before", async () => {
    const rule = (origin: string, clientId: string, secret = "a") => ({
      origin,
      headers: [
        { name: "CF-Access-Client-Id", value: clientId },
        { name: "CF-Access-Client-Secret", value: secret },
      ],
    });
    const before = [
      rule("https://t3-mac.example.com", "old.access"),
      rule("https://t3-hand.example.com", "by-hand.access"),
      rule("https://t3-other.example.com", "old.access", "b"),
      rule("https://t3-mac.elsewhere.test", "old.access"),
      rule("https://t3-full.example.com", "old.access"),
    ];
    setRequestHeaderRules([...before, rule("https://kitshn.example.com", "old.access")]);
    const saved: Array<string> = [];
    const result = await enrollWithDeviceInvite(INVITE, {
      exchange: async () => ({ ...ENROLLED, machines: [] }),
      saveToken: async (origin, { clientId, clientSecret }) => {
        if (origin.includes("t3-full")) throw new Error("disk full");
        saved.push(origin);
        setRequestHeaderRules([
          ...requestHeaderRules().filter((saved) => saved.origin !== origin),
          rule(origin, clientId, clientSecret),
        ]);
      },
      saveClient: () => undefined,
      pair: async () => undefined,
    });
    setRequestHeaderRules([]);
    expect(saved).toEqual(["https://kitshn.example.com", "https://t3-mac.example.com"]);
    expect(result.failed).toEqual([]);
  });

  it("leaves the pairing of a machine that is offline to a later refresh", async () => {
    const steps: Array<string> = [];
    const [vps] = ENROLLED.machines;
    const result = await enrollWithDeviceInvite(INVITE, {
      exchange: async () => ({ ...ENROLLED, machines: [{ ...vps!, online: false }] }),
      saveToken: async (origin) => void steps.push(origin),
      saveClient: () => undefined,
      pair: async () => void steps.push("pair"),
    });
    expect(steps).toEqual(["https://kitshn.example.com", vps!.origin]);
    expect(result.paired).toEqual([]);
    expect(result.failed.map(({ name, byHand }) => [name, byHand])).toEqual([["VPS", undefined]]);
  });

  it("keeps the token with the kitshn that answered, at secure addresses", async () => {
    const saved: Array<string> = [];
    const enroll = (answer: Partial<typeof ENROLLED>) =>
      enrollWithDeviceInvite(INVITE, {
        exchange: async () => ({ ...ENROLLED, ...answer }),
        saveToken: async (origin) => void saved.push(origin),
        saveClient: () => undefined,
        pair: async () => undefined,
      });
    await expect(
      enroll({ machinesUrl: "https://kitshn.elsewhere.test/device/machines" }),
    ).rejects.toThrow("invalid machine list");
    await expect(
      enroll({ machinesUrl: "http://kitshn.example.com/device/machines" }),
    ).rejects.toThrow("invalid machine list");
    expect(saved).toEqual([]);
    const [vps] = ENROLLED.machines;
    const result = await enroll({ machines: [{ ...vps!, origin: "http://t3-vps.example.com" }] });
    expect(result.paired).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(saved).toEqual(["https://kitshn.example.com"]);

    saved.length = 0;
    const extra = { ...vps!, name: "NAS", origin: "https://t3-nas.extra-zone.test" };
    const both = await enroll({ machines: [vps!, extra] });
    expect(saved).toEqual(["https://kitshn.example.com", "https://t3-vps.example.com"]);
    expect(both.paired).toEqual(["VPS"]);
    expect(both.failed).toMatchObject([{ name: "NAS", byHand: true }]);
  });
});
