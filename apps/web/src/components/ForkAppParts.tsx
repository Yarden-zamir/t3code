import { useLateConnections } from "../connection/forkLateConnections";
import { UpNextController } from "../upNext/UpNextController";
import { KeyboardCheatSheet } from "./focusLevels/KeyboardCheatSheet";

/** Fork: what runs beside every page, in one lazy part so that `AppSidebarLayout` holds one hook. */
export function ForkAppParts() {
  useLateConnections();
  return (
    <>
      <KeyboardCheatSheet />
      <UpNextController />
    </>
  );
}
