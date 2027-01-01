import { ScopedSwitchRow } from "./ForkSwitchRow";

export function MobilePublishedThemesSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="mobilePublishedThemes"
      id="mobile-published-themes"
      description="The mobile app follows the themes of this server: it offers the published themes, with their colors and text font, and takes the default theme."
      resetLabel="Reset themes on mobile to default"
    />
  );
}

export function MobileMessagePinsSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="mobileMessagePins"
      id="mobile-message-pins"
      description="Messages in the mobile app get a pin button beside the copy button, and Chats lists the pinned messages. The desktop and web app show the same pins."
      resetLabel="Reset message pins on mobile to default"
    />
  );
}

export function MobileSidebarTabsSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="mobileSidebarTabs"
      id="mobile-sidebar-tabs"
      description="The thread list of the mobile app shows the sidebar tabs. Tap a tab to show its threads, and hold it to change it."
      resetLabel="Reset sidebar tabs on mobile to default"
    />
  );
}
