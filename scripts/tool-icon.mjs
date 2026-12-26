import { isAbsolute, relative, resolve } from "node:path";

export const appIcons = ["juju", "juju-dev"];
export const sourceName = /^[a-z0-9]+(?:-[a-z0-9]+)*\.png$/;

export function resolveToolIcon(src, directory, icon) {
    if (typeof icon !== "string" || isAbsolute(icon) || /[\\?#:]/.test(icon)) {
        throw new Error(`${directory}: icon 必须使用相对路径和正斜线`);
    }
    const file = resolve(directory, icon);
    const path = relative(src, file).replaceAll("\\", "/");
    if (path.startsWith("tools/") && /\.(png|svg|ico)$/.test(path)) return { file };
    const name = /^assets\/icons\/([^/]+)\/64x64\.png$/.exec(path)?.[1];
    if (!name || !sourceName.test(`${name}.png`) || appIcons.includes(name)) {
        throw new Error(`${directory}: ${icon} 应指向 src/assets/icons/<名称>/64x64.png 或工具内的独立图标`);
    }
    return { file, source: `${name}.png` };
}
