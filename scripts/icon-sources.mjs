import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { PNG } from "pngjs";

const size = 1024;
const alphaThreshold = 128;
const maxMargin = 4;
const minCoverage = 0.38;
const maxCoverage = 0.58;
const sourceName = /^[a-z0-9]+(?:-[a-z0-9]+)*\.png$/;
export const appIcons = ["juju", "juju-dev"];

export function measureIcon(buffer) {
    if (buffer.readUInt32BE(16) !== size || buffer.readUInt32BE(20) !== size) {
        throw new Error(`原稿尺寸必须为 ${size} × ${size} px`);
    }
    const { depth, colorType, data } = PNG.sync.read(buffer);
    if (depth !== 8 || colorType !== 6) throw new Error("必须使用 8 位 RGBA PNG");
    let left = size, top = size, right = -1, bottom = -1;
    let transparent = 0, pixels = 0, faintEdge = 0, isolated = 0;
    const alphaAt = (x, y) => data[(y * size + x) * 4 + 3];
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const alpha = alphaAt(x, y);
            if (!alpha) {
                transparent++;
                continue;
            }
            if (alpha < alphaThreshold) {
                if (!x || !y || x === size - 1 || y === size - 1) faintEdge++;
                continue;
            }
            pixels++;
            if (!(x && alphaAt(x - 1, y) >= alphaThreshold)
                && !(x < size - 1 && alphaAt(x + 1, y) >= alphaThreshold)
                && !(y && alphaAt(x, y - 1) >= alphaThreshold)
                && !(y < size - 1 && alphaAt(x, y + 1) >= alphaThreshold)) {
                isolated++;
                continue;
            }
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x);
            bottom = Math.max(bottom, y);
        }
    }
    const margins = [left, top, size - 1 - right, size - 1 - bottom];
    const metrics = { left, top, width: right - left + 1, height: bottom - top + 1, coverage: pixels / (size * size) };
    return { metrics, margins, transparent, faintEdge, isolated };
}

export function validateIcon({ metrics, margins, transparent, faintEdge, isolated }) {
    const errors = [], warnings = [];
    if (transparent < size) errors.push("完全透明区域不足一行像素，请检查背景或底板");
    if (metrics.width <= 0) errors.push("找不到连续的有效图案");
    else if (Math.max(...margins) > maxMargin) errors.push(`左、上、右、下边距 ${margins.join("/")} px 超出 ${maxMargin} px`);
    if (isolated) warnings.push(`发现 ${isolated} 个孤立像素，未计入外接矩形`);
    if (faintEdge > (4 * size - 4) / 4) warnings.push("超过四分之一画布边缘为低透明度像素，请复核背景");
    if (metrics.coverage < minCoverage || metrics.coverage > maxCoverage) warnings.push("占比超出建议范围，请复核视觉重量");
    return { errors, warnings };
}

export function requiredIconSources(root) {
    const required = new Set(appIcons.map(name => `${name}.png`));
    const tools = join(root, "src/tools");
    for (const entry of readdirSync(tools, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const directory = join(tools, entry.name);
        const { icon } = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
        const path = relative(join(root, "src/assets/icons"), resolve(directory, icon)).replaceAll("\\", "/");
        const match = /^([^/]+)\/64x64\.png$/.exec(path);
        if (match && match[1] !== "..") required.add(`${match[1]}.png`);
    }
    return required;
}

export function inspectIconSources(directory, required) {
    const files = readdirSync(directory, { withFileTypes: true })
        .filter(entry => entry.isFile() && !entry.name.startsWith("."))
        .map(entry => entry.name).sort();
    const metrics = {}, warnings = [];
    const errors = [...required].filter(file => !files.includes(file)).map(file => `缺少原稿 ${file}`);
    for (const file of files) {
        try {
            if (!sourceName.test(file)) throw new Error("请使用小写英文、数字和连字符命名 PNG");
            const measurement = measureIcon(readFileSync(join(directory, file)));
            const result = validateIcon(measurement);
            metrics[file.slice(0, -4)] = measurement.metrics;
            errors.push(...result.errors.map(message => `${file}: ${message}`));
            warnings.push(...result.warnings.map(message => `${file}: ${message}`));
        } catch (error) {
            errors.push(`${file}: ${error.message}`);
        }
    }
    return { metrics, warnings, errors };
}
