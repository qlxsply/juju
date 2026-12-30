import type { ProtectedFile } from "../../../../sdk/protected-documents";
import { parseJson } from "../json";
import type { Codec, VaultFormat } from "../types";
import { decode, encode, headerOf, reveal } from "./codec";
import {
  algorithm,
  bytes,
  binaryId,
  derive,
  pack,
  unpack,
  checkPassword,
  type Keys,
} from "./crypto";
import { ensure, parse, type FileV1 } from "./schema";

function codec(
  host: ProtectedFile,
  base: Pick<FileV1, "id" | "salt" | "hint">,
  keys: Keys,
): Codec {
  const aad = bytes(binaryId(base.id));
  let proof: string | undefined;
  return {
    async decode(raw) {
      const file = parse(parseJson(raw));
      ensure(file.id === base.id && file.salt === base.salt);
      const result = await decode(host, keys, file);
      proof ??= file.verification;
      return result;
    },
    encode: (header, values) => encode(host, keys, base, header, values),
    async verifyPassword(password) {
      ensure(proof);
      const trial = await derive(host, base.id, base.salt, password);
      try {
        await checkPassword(host, base.id, proof, trial);
      } finally {
        await host.crypto.release(trial.handle);
      }
    },
    reveal: (source) => reveal(host, source),
    async wrap(text) {
      const [item] = await host.crypto.seal(algorithm, keys.draft, [
        { aad, source: text },
      ]);
      return pack(item);
    },
    async unwrap(sealed) {
      const [text] = await host.crypto.open(algorithm, [
        { aad, key: keys.draft, cipher: unpack(sealed) },
      ]);
      return text;
    },
    release: () => host.crypto.release(keys.handle),
  };
}
export const v1: VaultFormat = {
  version: 1,
  metadata(input) {
    const file = parse(input);
    return {
      id: file.id,
      header: headerOf(file),
      description: file.description,
      hint: file.hint,
    };
  },
  async deriveForOpen(host, input, password) {
    const file = parse(input);
    const keys = await derive(host, file.id, file.salt, password);
    return codec(host, { id: file.id, salt: file.salt, hint: file.hint }, keys);
  },
  async create(host, id, password, hint) {
    const salt = await host.crypto.random256();
    return codec(
      host,
      { id, salt, hint },
      await derive(host, id, salt, password),
    );
  },
};
