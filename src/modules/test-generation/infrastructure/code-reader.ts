import { CODE_EXTENSIONS } from "../../../contracts/test-generation.ts";
import { TestGenerationError } from "../domain/errors.ts";
import type { SourceLine } from "../domain/segments.ts";
import type { ReadSource } from "../ports/reader.ts";
import { readZip } from "./safe-zip.ts";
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

/** Folders of libraries, build output and tools, never written by hand. */
const SKIPPED_FOLDERS = new Set([
  "node_modules",
  ".git",
  "vendor",
  "dist",
  "build",
  "out",
  ".next",
  "target",
  "bin",
  "obj",
  "coverage",
  "__pycache__",
  "__macosx",
  ".venv",
  "venv",
  ".idea",
  ".vscode",
]);
const SKIPPED_FOLDER = "thư mục thư viện, bản dựng hoặc công cụ";
const LOCK_FILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "packages.lock.json",
]);
const KEY_EXTENSIONS = new Set(["pem", "key", "pfx", "p12", "jks", "keystore"]);
const ARCHIVES = new Set([
  "zip",
  "jar",
  "war",
  "rar",
  "7z",
  "gz",
  "tar",
  "tgz",
]);
const MAX_FILE_BYTES = 512 * 1024;

/** Up to the first skipped folder, or null. */
function skippedFolder(path: string): string | null {
  const parts = path.split("/");
  const at = parts
    .slice(0, -1)
    .findIndex((part) => SKIPPED_FOLDERS.has(part.toLowerCase()));
  return at < 0 ? null : `${parts.slice(0, at + 1).join("/")}/`;
}

/** Why a file is not read, decided from its name and size alone. */
function skipReason(path: string, size: number): string | null {
  if (skippedFolder(path)) return SKIPPED_FOLDER;
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const extension = extensionOf(name);
  if (name.startsWith(".env") || extension === "env")
    return "tệp .env có thể chứa khóa";
  if (KEY_EXTENSIONS.has(extension) || name.startsWith("id_rsa"))
    return "tệp khóa bí mật";
  if (LOCK_FILES.has(name) || extension === "lock")
    return "tệp khóa phiên bản thư viện";
  if (name.endsWith(".min.js") || name.endsWith(".min.css"))
    return "tệp đã nén gọn";
  if (ARCHIVES.has(extension)) return "file nén lồng bên trong";
  if (!isCode(name)) return "loại tệp không đọc";
  return size > MAX_FILE_BYTES ? "lớn hơn 512 KiB" : null;
}

/** The source files of a zipped project, by path, and what was left out. */
export function readCodeZip(bytes: Uint8Array): ReadSource {
  const zip = readZip(bytes, { skip: skipReason, windowsPaths: true });
  const skipped: ReadSource["skipped"] = [];
  const folders = new Map<string, number>();
  for (const item of zip.skipped) {
    const folder = skippedFolder(item.path);
    if (folder) folders.set(folder, (folders.get(folder) ?? 0) + 1);
    else skipped.push(item);
  }
  const files: NonNullable<ReadSource["files"]> = [];
  for (const path of [...zip.files.keys()].sort()) {
    try {
      files.push({ path, lines: readCodeLines(zip.files.get(path)!) });
    } catch (error) {
      if (!(error instanceof TestGenerationError)) throw error;
      skipped.push({ path, reason: "không phải chữ UTF-8" });
    }
  }
  if (!files.length)
    throw new TestGenerationError(
      "UNSUPPORTED_FILE",
      "File nén không có tệp mã nguồn nào đọc được.",
    );
  for (const [path, count] of folders)
    skipped.push({ path, reason: `${SKIPPED_FOLDER} (${count} tệp)` });
  return { kind: "code", lines: [], files, skipped };
}
