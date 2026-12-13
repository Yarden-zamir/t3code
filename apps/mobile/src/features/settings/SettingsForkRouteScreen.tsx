import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { AppTokenSettingsSection } from "./forkAppTokenSettings";
import { ForkMobileBackgroundNetworkSection } from "./forkMobileBackgroundNetwork";
import {
  ForkMobileNewThreadSection,
  ForkMobileSwitchRows,
  useForkMobileSettings,
} from "./forkMobileSettings";
import { SidebarTabSettingsSection } from "./forkSidebarTabEditor";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

/**
 * Fork: every fork setting that applies to the mobile app, like the Fork page of web settings.
 * Threads also shows the ones of its topic.
 */
export function SettingsForkRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const settings = useForkMobileSettings();
  const environmentMenu = useSettingsEnvironmentMenu();

  return (
    <SettingsScreen
      title={gt({ context: "settings page for the fork of T3 Code" })`Fork`}
      menus={[environmentMenu]}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {settings.targets.length === 0 ? (
          <Text className="px-2 text-base text-foreground-muted">
            {gt`Select a connected environment to change server settings.`}
          </Text>
        ) : (
          <>
            <SettingsSection title={gt`Web app and look`}>
              <ForkMobileSwitchRows settings={settings} />
            </SettingsSection>
            <ForkMobileBackgroundNetworkSection settings={settings} />
            <SidebarTabSettingsSection />
          </>
        )}
        <AppTokenSettingsSection />
        {settings.targets.length > 0 ? <ForkMobileNewThreadSection settings={settings} /> : null}
      </ScrollView>
    </SettingsScreen>
  );
}
