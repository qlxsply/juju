import { Buffer } from "node:buffer";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

function icnsChunks(buffer) {
    if (buffer.length < 8 || buffer.toString("ascii", 0, 4) !== "icns" || buffer.readUInt32BE(4) !== buffer.length) return null;
    const chunks = [];
    for (let offset = 8; offset < buffer.length;) {
        if (offset + 8 > buffer.length) return null;
        const length = buffer.readUInt32BE(offset + 4);
        if (length < 8 || offset + length > buffer.length) return null;
        chunks.push(buffer.subarray(offset, offset + length));
        offset += length;
    }
    return chunks.sort(Buffer.compare);
}

function matchesOutput(path, current, generated) {
    if (current.equals(generated)) return true;
    if (path.endsWith(".json")) return current.toString().replaceAll("\r\n", "\n") === generated.toString();
    if (!path.endsWith(".icns")) return false;
    const actual = icnsChunks(current);
    const expected = icnsChunks(generated);
    return !!actual && !!expected && actual.length === expected.length && actual.every((chunk, i) => chunk.equals(expected[i]));
}

export function changedOutputs(root, staging, paths) {
    return paths.filter(path => {
        const output = join(root, path);
        const generated = readFileSync(join(staging, path));
        if (!generated.length) throw new Error(`生成文件为空：${path}`);
        return !existsSync(output) || !matchesOutput(path, readFileSync(output), generated);
    });
}

export function publishOutputs(root, staging, paths) {
    const published = [];
    try {
        for (const path of paths) {
            const target = join(root, path);
            const backup = join(staging, "backup", path);
            if (existsSync(target)) {
                mkdirSync(dirname(backup), { recursive: true });
                copyFileSync(target, backup);
            }
            mkdirSync(dirname(target), { recursive: true });
            renameSync(join(staging, path), target);
            published.push({ target, backup });
        }
    } catch (error) {
        const failures = [];
        for (const { target, backup } of published.reverse()) {
            try {
                if (existsSync(backup)) renameSync(backup, target);
                else rmSync(target);
            } catch (rollback) {
                failures.push(rollback);
            }
        }
        if (failures.length) throw new AggregateError(failures, `图标回滚不完整，保留备份：${staging}`, { cause: error });
        throw error;
    }
}
