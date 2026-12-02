import { cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

// Tauri executes this immediately after its one frontend build. CI archives the
// exact generated files before removing maps from the assets embedded in Juju.
async function removeMaps(directory) {
    let count = 0;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isSymbolicLink()) throw new Error(`构建产物不能包含符号链接：${path}`);
        if (entry.isDirectory()) count += await removeMaps(path);
        else if (entry.isFile() && entry.name.endsWith(".map")) {
            await rm(path);
            count++;
        }
    }
    return count;
}

if (process.env.JUJU_RELEASE_SOURCEMAP === "1") {
    if (process.env.CI !== "true") throw new Error("发布产物归档只能在 CI 中运行。");
    const source = join(process.cwd(), "dist");
    const destination = join(process.cwd(), "artifacts", "frontend-dist");
    if (!(await stat(source)).isDirectory()) throw new Error("前端构建目录不存在。");
    await mkdir(join(process.cwd(), "artifacts"), { recursive: true });
    await cp(source, destination, { recursive: true, force: false, errorOnExist: true });
    const maps = await removeMaps(source);
    if (maps === 0) throw new Error("前端构建未生成源码映射。");
    console.log(`已归档同次构建的前端产物及 ${maps} 个源码映射。`);
}
