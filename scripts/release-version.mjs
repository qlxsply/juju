import { fileURLToPath } from "node:url";

// A stable SemVer tag, with no leading zeroes in numeric components.
export function parseReleaseTag(tag) {
    const match = /^juju_v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?![\s\S])/.exec(tag);
    if (!match) {
        throw new Error(`无效的发布标签 "${tag}"；应为 juju_vx.y.z，例如 juju_v3.5.2。`);
    }
    return `${match[1]}.${match[2]}.${match[3]}`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    try {
        console.log(parseReleaseTag(process.argv[2] ?? ""));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
