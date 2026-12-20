import type { MysqlConnectionConfig, MysqlCertificates } from "../../sdk/database/mysql";
export type { MysqlCertificates } from "../../sdk/database/mysql";
export interface MysqlProfile {
    config: MysqlConnectionConfig & { id: string } & Pick<MysqlCertificates, "hasCaCert" | "useClientCert">;
    name: string;
    revision: string;
    password: string;
}

export type ConnectionInput = Pick<MysqlProfile, "config" | "password"> & { certificates?: MysqlCertificates };
