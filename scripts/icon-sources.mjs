import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";

const size = 1024;

export function measureIcon(buffer) {
    if (buffer.readUInt32BE(16) !== size || buffer.readUInt32BE(20) !== size) {
        throw new Error(`原稿尺寸必须为 ${size} × ${size} px`);
    }
    const { depth, colorType, data } = PNG.sync.read(buffer);
    if (depth !== 8 || colorType !== 6) throw new Error("必须使用 8 位 RGBA PNG");
    let left = size, top = size, right = -1, bottom = -1;
    let transparent = 0, pixels = 0;
    for (let i = 0; i < size * size; i++) {
        const alpha = data[i * 4 + 3];
        if (!alpha) transparent++;
        if (alpha < 128) continue;
        const x = i % size, y = Math.floor(i / size);
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
        pixels++;
    }
    if (!transparent) throw new Error("画布缺少完全透明的背景像素");
    if (!pixels) throw new Error("找不到有效图案");
    const width = right - left + 1, height = bottom - top + 1;
    const margins = [left, top, size - 1 - right, size - 1 - bottom];
    if (width < 1016 || height < 1016 || Math.max(...margins) > 4 ||
        Math.abs(left - margins[2]) > 4 || Math.abs(top - margins[3]) > 4) {
        throw new Error(`有效图案 ${width} × ${height}，左、上、右、下边距 ${margins.join("/")} px 不符合规范`);
    }
    return { left, top, width, height, coverage: pixels / (size * size) };
}

export function checkIconSources(directory) {
    const files = readdirSync(directory, { withFileTypes: true })
        .filter(entry => entry.isFile() && !entry.name.startsWith("."))
        .map(entry => entry.name).sort();
    const metrics = {};
    const errors = [];
    for (const required of ["juju.png", "juju-dev.png"]) {
        if (!files.includes(required)) errors.push(`缺少应用原稿 ${required}`);
    }
    for (const file of files) {
        try {
            if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\.png$/.test(file)) throw new Error("请使用小写英文、数字和连字符命名 PNG");
            const measurement = measureIcon(readFileSync(join(directory, file)));
            metrics[file.slice(0, -4)] = measurement;
            const { width, height, coverage } = measurement;
            console.log(`${file}: ${width} × ${height} px，像素占比 ${(coverage * 100).toFixed(2)}%`);
            if (coverage < 0.38 || coverage > 0.58) console.warn(`${file}: 占比超出 38%～58%，请人工复核视觉重量。`);
        } catch (error) {
            errors.push(`${file}: ${error.message}`);
        }
    }
    if (errors.length) throw new Error(errors.join("\n"));
    return metrics;
}
