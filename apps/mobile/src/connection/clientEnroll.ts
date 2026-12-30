/** Fork: this phone's side of a kitshn device invite; client-runtime `fork/clientEnroll` has the rest. */
import * as ClientEnroll from "@t3tools/client-runtime/fork/clientEnroll";
import * as Device from "expo-device";
import { Platform } from "react-native";

const send: typeof fetch = (input, init) => fetch(input, init);

/** The name of this phone on the kitshn map, for example "Pixel 8 · Android 16". */
export function deviceName(): string {
  const model = Device.modelName ?? "Phone";
  return `${model} · ${Platform.OS === "android" ? "Android" : "iOS"} ${Device.osVersion ?? ""}`.trim();
}

export const kitshnTransport = ClientEnroll.makeKitshnTransport(send);

export const issueMachinePairingCredential = (origin: string) =>
  ClientEnroll.issueMachinePairingCredential(send, origin);
