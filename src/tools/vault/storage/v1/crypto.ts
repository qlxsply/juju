import type { Cipher, Sealed } from "../../../../sdk/crypto";
import {
  DocumentError,
  type ProtectedFile,
} from "../../../../sdk/protected-documents";
import { ensure, type FileV1 } from "./schema";

export const algorithm = "xchacha20-poly1305";
export const verification = "JUJU_VAULT_VERIFICATION_V1";
export function bytes(data: Uint8Array) {
  return btoa(String.fromCharCode(...data));
}
export function binaryId(id: string) {
  return Uint8Array.from(id.replaceAll("-", "").match(/../g) ?? [], (pair) =>
    parseInt(pair, 16),
  );
}
export function pack(cipher: Cipher) {
  return `1:${cipher.nonce}:${cipher.body}`;
}
export function unpack(value: string): Cipher {
  const [version, nonce, body, extra] = value.split(":");
  ensure(version === "1" && nonce && body && extra === undefined);
  return { nonce, body };
}
function keys(handle: string) {
  return {
    handle,
    verification: { handle, purpose: "verification-v1" },
    data: { handle, purpose: "data-v1" },
    integrity: { handle, purpose: "integrity-v1" },
    draft: { handle, purpose: "draft-v1" },
  };
}
export type Keys = ReturnType<typeof keys>;
export async function derive(
  host: ProtectedFile,
  id: string,
  salt: string,
  password: string,
) {
  const handle = await host.crypto.derive({
    algorithm: "argon2id-hkdf-sha256",
    memoryKib: 65536,
    iterations: 3,
    lanes: 1,
    salt,
    password,
    context: bytes(binaryId(id)),
    purposes: ["verification-v1", "data-v1", "integrity-v1", "draft-v1"],
  });
  return keys(handle);
}
export function authenticated(data: FileV1) {
  return JSON.stringify([
    "juju-vault",
    1,
    data.id,
    data.name,
    data.icon,
    data.color,
    data.created,
    data.updated,
    data.description,
    data.hint,
    data.salt,
    data.verification,
    data.payload,
  ]);
}
export async function checkPassword(
  host: ProtectedFile,
  id: string,
  proof: string,
  key: Keys,
) {
  const item: Sealed = {
    key: key.verification,
    aad: bytes(binaryId(id)),
    cipher: unpack(proof),
  };
  try {
    const [value] = await host.crypto.open(algorithm, [item]);
    ensure(value === verification, "password");
  } catch (e) {
    if (e instanceof DocumentError && e.code === "invalid")
      throw new DocumentError("password");
    throw e;
  }
}
export async function verify(host: ProtectedFile, file: FileV1, key: Keys) {
  await checkPassword(host, file.id, file.verification, key);
  await host.crypto.verify(
    "hmac-sha256",
    key.integrity,
    authenticated(file),
    file.integrity,
  );
}
export function associated(
  id: string,
  parent: string,
  account: string,
  index: number,
  part: "name" | "value",
) {
  return bytes(
    new TextEncoder().encode(
      JSON.stringify([1, id, parent, account, index, part]),
    ),
  );
}
export async function fieldId(account: string, index: number) {
  const input = new Uint8Array(24);
  input.set(binaryId(account));
  new DataView(input.buffer).setUint32(20, index);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  const hex = Array.from(hash.slice(0, 16), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
