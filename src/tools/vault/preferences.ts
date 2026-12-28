import { toolClient } from "../../sdk/ui";
import { isDesktop } from "../../sdk/windows/host";
import { defaults, type Preferences } from "./model";
import manifest from "./manifest.json";

const client = toolClient(manifest.id);
export const ttlOptions = [5, 10, 15, 20];
export async function readPreferences() {
  if (!isDesktop()) return { value: defaults, revision: "" };
  const { values, revision } = await client.readConfig("settings");
  const ttl = Number(values.ttl);
  return {
    revision,
    value: {
      ttl: ttlOptions.includes(ttl) ? ttl : defaults.ttl,
      lockOnBlur: values.lockOnBlur === true,
      lockOnMinimize: values.lockOnMinimize === true,
    },
  };
}
export async function updatePreferences(
  revision: string,
  changes: Partial<Preferences>,
) {
  if (!isDesktop()) throw Error("请在 JuJu 桌面端修改密码本设置。");
  await client.updateConfig("settings", revision, changes);
}
