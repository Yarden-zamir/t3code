import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";

import * as AppWebSocket from "../native/nativeWebSocket";
import { webSocketWithRequestHeaders } from "./requestHeaders";

export const layerWebSocketConstructor = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.map(Socket.WebSocketConstructor, (construct) =>
    webSocketWithRequestHeaders(construct, AppWebSocket.supportsHeaders),
  ),
).pipe(Layer.provide(AppWebSocket.layer));
