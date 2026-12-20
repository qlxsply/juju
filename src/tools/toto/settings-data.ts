import { createSettingsCache } from "../../sdk/config/settings-cache";
import { loadTotoSettings } from "./client";

export const settingsCache = createSettingsCache(loadTotoSettings);
