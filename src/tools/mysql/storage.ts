import { validateMysqlTls, type MysqlConnectionConfig } from "../../sdk/database/mysql";
import { traceFor } from "../../sdk/diagnostics";
import { toolClient } from "../../sdk/ui";
import type { ConnectionInput, MysqlCertificates } from "./profiles";
import manifest from "./manifest.json";

export const connectionFile = "connections.csv";
const files = toolClient(manifest.id);
const filenames = { ca: "ca.pem", cert: "client-cert.pem", key: "client-key.pem" };
const slots = ["ca", "cert", "key"] as const;

async function resolveCertificates(id: string, input: MysqlCertificates, saving: boolean) {
    const certificates: MysqlCertificates = { hasCaCert: input.hasCaCert, useClientCert: input.useClientCert };
    const related = [];
    for (const slot of slots) {
        const enabled = slot === "ca" ? input.hasCaCert : input.useClientCert;
        if (!saving && !enabled) continue;
        const name = `certificates/${id}/${filenames[slot]}`;
        const current = await files.readDocument(name);
        const text = enabled ? input[slot] ?? current.text : null;
        if (enabled && text === null) throw new Error(`缺少 ${filenames[slot]}，请重新选择。`);
        if (text !== null) certificates[slot] = text;
        related.push({ name, text, revision: current.revision });
    }
    return { certificates, related };
}

export async function connectionOptions({ config, password, certificates }: ConnectionInput) {
    const resolved = await resolveCertificates(config.id, certificates ?? config, false);
    return { config, password, certificates: resolved.certificates };
}

export async function commitMysqlConnections(text: string, revision: string | null, id: string,
    mode: MysqlConnectionConfig["transport"], input: MysqlCertificates, signal: AbortSignal) {
    const { certificates, related } = await resolveCertificates(id, input, true);
    await validateMysqlTls(mode, certificates);
    signal.throwIfAborted();
    return files.commitDocuments({ name: connectionFile, text, revision }, related, traceFor(signal));
}
