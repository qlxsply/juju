import { DocumentError } from "../../../sdk/protected-documents";

// JSON.parse 会合并重名键。对象键的词法数量必须和解析后保留的数量相等。
export function parseJson(raw: string): unknown {
  try {
    const text = raw.replace(/^\uFEFF/, "");
    let keys = 0;
    const parsed: unknown = JSON.parse(text, (_, value: unknown) => {
      if (value && typeof value === "object" && !Array.isArray(value))
        keys += Object.keys(value).length;
      return value;
    });
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      if (quoted && text[i] === "\\") i++;
      else if (text[i] === '"') quoted = !quoted;
      else if (!quoted && text[i] === ":") keys--;
    }
    if (!keys) return parsed;
  } catch {
    // 解析异常可能带原文片段，不传至提示或日志。
  }
  throw new DocumentError("invalid");
}
