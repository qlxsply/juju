import type { ProtectedFile } from "../../../sdk/protected-documents";
import type { Source } from "../../../sdk/crypto";
import type { Header } from "../domain/types";
import type { Values } from "../domain/content";

export interface Metadata {
  id: string;
  header: Header;
  description: string | null;
  hint: string;
}
export interface Decoded extends Values {
  header: Header;
  repaired: boolean;
}
export interface Codec {
  decode: (raw: string) => Promise<Decoded>;
  encode: (header: Header, values: Values) => Promise<string>;
  verifyPassword: (password: string) => Promise<void>;
  reveal: (source: Source) => Promise<string>;
  wrap: (text: string) => Promise<string>;
  unwrap: (sealed: string) => Promise<string>;
  release: () => Promise<void>;
}
export interface VaultFormat {
  version: number;
  metadata: (input: unknown) => Metadata;
  deriveForOpen: (
    host: ProtectedFile,
    input: unknown,
    password: string,
  ) => Promise<Codec>;
  create: (
    host: ProtectedFile,
    id: string,
    password: string,
    hint: string,
  ) => Promise<Codec>;
}
