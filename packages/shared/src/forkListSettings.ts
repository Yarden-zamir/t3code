import type { ServerSettingsPatch } from "@t3tools/contracts/settings";

/** Fork: the settings that a patch replaces whole. */
export function forkListSettingsPatch(patch: ServerSettingsPatch) {
  return {
    ...(patch.globalScripts !== undefined ? { globalScripts: patch.globalScripts } : {}),
    ...(patch.pinnedGlobalScriptIds !== undefined
      ? { pinnedGlobalScriptIds: patch.pinnedGlobalScriptIds }
      : {}),
    ...(patch.providerTypeIcons !== undefined
      ? { providerTypeIcons: patch.providerTypeIcons }
      : {}),
    ...(patch.pinnedSkills !== undefined ? { pinnedSkills: patch.pinnedSkills } : {}),
  };
}
