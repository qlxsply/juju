import { DocumentError } from "../../../sdk/protected-documents";
import type { VaultFormat } from "./types";
import { parseJson } from "./json";
import { v1 } from "./v1";

export const currentFormat = v1;
const formats = new Map<number, VaultFormat>([[v1.version, v1]]);
export function identify(raw: string, id: string) {
  const input = parseJson(raw);
  if (
    !input ||
    typeof input !== "object" ||
    !("version" in input) ||
    typeof input.version !== "number"
  )
    throw new DocumentError("invalid");
  const format = formats.get(input.version);
  if (!format) throw new DocumentError("invalid");
  const metadata = format.metadata(input);
  if (metadata.id !== id) throw new DocumentError("invalid");
  return { format, metadata, input };
}
