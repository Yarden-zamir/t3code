/// <reference types="vite/client" />
import type { DesktopBridge } from "@t3tools/contracts/ipc";

declare module "*.css?inline" {
  const css: string;
  export default css;
}

declare global {
  interface Window {
    desktopBridge?: DesktopBridge;
  }
}
