import { createSettingsCache } from "../../sdk/config/settings-cache";
import { loadJsonSettings } from "./client";

export const settingsCache = createSettingsCache(loadJsonSettings);
