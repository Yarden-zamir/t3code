import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { appTokenNoticesAtom } from "@t3tools/client-runtime/fork/appTokenRepairErrors";
import { useMessages } from "gt-react-native";

import { ListRow } from "../../components/ui/ListRow";
import { environmentCatalog } from "../../connection/catalog";
import { SettingsSection } from "./components/SettingsSection";

/** Fork: what the machine list of kitshn says about saved machines, also about a connected one. */
export function ForkMachineNotices() {
  const m = useMessages();
  const navigation = useNavigation();
  const notices = useAtomValue(appTokenNoticesAtom);
  const { entries } = useAtomValue(environmentCatalog.catalogValueAtom);
  const shown = notices.flatMap(({ environmentId, message }) => {
    const label = entries.get(environmentId)?.target.label;
    return label === undefined ? [] : [{ environmentId, label, text: m(message) }];
  });
  if (shown.length === 0) return null;
  return (
    <SettingsSection separated>
      {shown.map(({ environmentId, label, text }) => (
        <ListRow
          key={environmentId}
          icon="exclamationmark.triangle"
          label={label}
          description={text}
          onPress={() => navigation.navigate("SettingsEnvironmentDetail", { environmentId })}
        />
      ))}
    </SettingsSection>
  );
}
