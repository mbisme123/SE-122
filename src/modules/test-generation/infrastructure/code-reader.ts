import { CODE_EXTENSIONS } from "../../../contracts/test-generation.ts";
import type { SourceLine } from "../domain/segments.ts";
import { decodeText, extensionOf } from "./text-reader.ts";

export const isCode = (name: string) =>
  (CODE_EXTENSIONS as readonly string[]).includes(extensionOf(name));

/** Source code is only read as text: nothing in it is run or imported. */
export function readCodeLines(bytes: Uint8Array): SourceLine[] {
  return decodeText(bytes)
    .split("\n")
    .map((raw, index) => ({
      text: raw.replace(/\p{Cf}/gu, "").trimEnd(),
      headingLevel: null,
      // Invisible characters can make code read differently from how it runs.
      hidden: raw.match(/\p{Cf}+/gu)?.join("") ?? "",
      line: index + 1,
      page: null,
    }));
}
