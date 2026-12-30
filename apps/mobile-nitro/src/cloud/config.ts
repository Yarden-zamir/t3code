import { T3_CONNECT } from "./forkConnect.ts";

// Production T3 Connect public configuration, the same values the store builds embed.
export const CLERK_PUBLISHABLE_KEY = T3_CONNECT ? "pk_live_Y2xlcmsudDMuY29kZXMk" : "";
export const CLERK_RELAY_JWT_TEMPLATE = "t3-relay";
export const RELAY_URL = T3_CONNECT ? "https://relay.t3.codes" : "https://relay.invalid";
