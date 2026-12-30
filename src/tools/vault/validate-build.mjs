import { readFile } from "node:fs/promises";
import { URL } from "node:url";

function names(values) {
  return (
    Array.isArray(values) &&
    values.length > 0 &&
    new Set(values).size === values.length &&
    values.every((value) => typeof value === "string" && value.trim())
  );
}

export async function validateBuild(spec) {
  const file = new URL("./protected-document.json", import.meta.url);
  const profile = JSON.parse(await readFile(file, "utf8"));
  if (
    spec.background ||
    spec.windows.main.keyed ||
    !spec.settings ||
    profile.suffix !== ".vault.json" ||
    !["highRisk", "secret", "partial"].every((key) => names(profile[key])) ||
    !names(profile.accountFields?.网站) ||
    !names(profile.accountFields?.自定义) ||
    Object.entries(profile.accountFields).some(
      ([type, fields]) => !type.trim() || !names(fields),
    )
  ) {
    throw new Error(`${file}: invalid protected document profile`);
  }
}
