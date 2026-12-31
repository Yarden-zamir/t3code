import { msg } from "gt-i18n";
import { createStackNavigator } from "nitro-ui-navigation";

import { ForkSidebarTabScreen } from "../features/home/ForkSidebarTabScreen.tsx";
import { ForkPinnedMessagesScreen } from "../features/pins/ForkPinnedMessagesScreen.tsx";
import type { MessageResolver } from "../i18n/messages.ts";
import type { DetailRoutes } from "../routes.ts";

const Stack = createStackNavigator<DetailRoutes>();

export const forkDetailScreens = (m: MessageResolver) => (
  <>
    <Stack.Screen
      name="ForkSidebarTab"
      component={ForkSidebarTabScreen}
      options={{ title: m(msg("Edit tab")) }}
    />
    <Stack.Screen
      name="ForkPinnedMessages"
      component={ForkPinnedMessagesScreen}
      options={{ title: m(msg("Pinned messages")) }}
    />
  </>
);
