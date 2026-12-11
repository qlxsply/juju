import { createSettingsCache } from "../../sdk/settings-cache";
import { loadTotoSettings } from "./client";

export const settingsCache = createSettingsCache(loadTotoSettings);
