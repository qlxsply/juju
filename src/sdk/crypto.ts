export interface KeyRef {
  handle: string;
  purpose: string;
}
export interface Cipher {
  nonce: string;
  body: string;
}
export interface Sealed {
  key: KeyRef;
  aad: string;
  cipher: Cipher;
}
export type Source = string | Sealed;
export interface SealInput {
  aad: string;
  source: Source;
}
export type StringState = "empty" | "blank" | "text" | null;
interface Derivation {
  algorithm: "argon2id-hkdf-sha256";
  salt: string;
  context: string;
  password: string;
  memoryKib: number;
  iterations: number;
  lanes: number;
  purposes: string[];
}
// 所有二进制参数使用标准 Base64。密钥只在所属原生会话内有效。
export function cryptoClient(run: <T>(op: object) => Promise<T>) {
  return {
    random256: () => run<string>({ algorithm: "random-256" }),
    derive: (params: Derivation) => run<string>(params),
    release: (handle: string) => run<void>({ algorithm: "release", handle }),
    sign: (algorithm: "hmac-sha256", key: KeyRef, text: string) =>
      run<string>({ algorithm, key, text }),
    verify: (
      algorithm: "hmac-sha256",
      key: KeyRef,
      text: string,
      expected: string,
    ) => run<void>({ algorithm, key, text, expected }),
    seal: (algorithm: "xchacha20-poly1305", key: KeyRef, items: SealInput[]) =>
      run<Cipher[]>({ algorithm: `${algorithm}/seal`, key, items }),
    open: (algorithm: "xchacha20-poly1305", items: Sealed[]) =>
      run<string[]>({
        algorithm: `${algorithm}/open`,
        items,
        inspectJsonStrings: false,
      }),
    inspect: (algorithm: "xchacha20-poly1305", items: Sealed[]) =>
      run<StringState[]>({
        algorithm: `${algorithm}/open`,
        items,
        inspectJsonStrings: true,
      }),
  };
}
