import type { SourceKind } from "../../../contracts/test-generation.ts";
import type { SourceLine } from "../domain/segments.ts";

export type UploadedFile = { name: string; bytes: Uint8Array };
export type ReadSource = {
  kind: SourceKind;
  lines: SourceLine[];
  /** A project: its files instead of `lines`. */
  files?: { path: string; lines: SourceLine[] }[];
  skipped: { path: string; reason: string }[];
};
/** Both throw TestGenerationError("UNSUPPORTED_FILE") for unreadable files. */
export type SourceReader = {
  read(file: UploadedFile): Promise<ReadSource>;
  /** The rules file as Markdown, and what of it was not read. */
  readText(
    file: UploadedFile,
  ): Promise<{ text: string; skipped: ReadSource["skipped"] }>;
};
