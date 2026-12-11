import { createSettingsCache } from "../../sdk/settings-cache";
import { loadJsonSettings } from "./client";

export const settingsCache = createSettingsCache(loadJsonSettings);
