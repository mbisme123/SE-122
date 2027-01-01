import { crc32, inflateRawSync } from "node:zlib";
import { TESTGEN_LIMITS } from "../../../contracts/test-generation.ts";
import { TestGenerationError } from "../domain/errors.ts";

export const ZIP_LIMITS = {
  entries: 2_000,
  uncompressedBytes: 50 * 1024 * 1024,
} as const;

export type ZipContents = {
  files: Map<string, Uint8Array>;
  skipped: { path: string; reason: string }[];
};

const TRIM = "Hãy bỏ node_modules, .git và thư mục bản dựng trước khi nén";

const refuse = (why: string): never => {
  throw new TestGenerationError("UNSUPPORTED_FILE", `File nén ${why}.`);
};

function findEnd(view: Buffer): number {
  const lowest = Math.max(0, view.length - 22 - 65_535);
  for (let offset = view.length - 22; offset >= lowest; offset--)
    if (
      view.readUInt32LE(offset) === 0x06054b50 &&
      offset + 22 + view.readUInt16LE(offset + 20) === view.length
    )
      return offset;
  return refuse("không đọc được");
}

function safePath(name: string): boolean {
  return (
    !!name &&
    !name.includes("\0") &&
    !name.includes("\\") &&
    !name.startsWith("/") &&
    !/^[A-Za-z]:/.test(name) &&
    !name
      .replace(/\/$/, "")
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  );
}

/**
 * Reads a ZIP in memory. The whole archive is refused when anything about it
 * is unsafe; an entry `skip` names a reason for is never decompressed,
 * so its checksum is not verified.
 */
export function readZip(
  bytes: Uint8Array,
  options: {
    skip(path: string, size: number): string | null;
    /** Takes "\" as "/", as some Windows tools write it. */
    windowsPaths?: boolean;
  },
): ZipContents {
  if (bytes.length > TESTGEN_LIMITS.sourceBytes) refuse("lớn hơn 10 MiB");
  if (bytes.length < 22) refuse("không đọc được");
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = findEnd(view);
  if (end >= 20 && view.readUInt32LE(end - 20) === 0x07064b50)
    refuse("dùng ZIP64");
  const entries = view.readUInt16LE(end + 10);
  const directorySize = view.readUInt32LE(end + 12);
  const directory = view.readUInt32LE(end + 16);
  if (
    view.readUInt16LE(end + 4) !== 0 ||
    view.readUInt16LE(end + 6) !== 0 ||
    view.readUInt16LE(end + 8) !== entries
  )
    refuse("bị chia nhiều phần");
  if (entries === 0xffff || directory === 0xffffffff) refuse("dùng ZIP64");
  if (!entries) refuse("rỗng");
  if (entries > ZIP_LIMITS.entries) refuse(`có hơn 2.000 mục. ${TRIM}`);
  if (directory + directorySize > end) refuse("không đọc được");

  const result: ZipContents = { files: new Map(), skipped: [] };
  const seen = new Set<string>();
  let total = 0;
  let cursor = directory;
  for (let index = 0; index < entries; index++) {
    if (
      cursor + 46 > directory + directorySize ||
      view.readUInt32LE(cursor) !== 0x02014b50
    )
      refuse("không đọc được");
    const flags = view.readUInt16LE(cursor + 8);
    const method = view.readUInt16LE(cursor + 10);
    const crc = view.readUInt32LE(cursor + 16);
    const packed = view.readUInt32LE(cursor + 20);
    const size = view.readUInt32LE(cursor + 24);
    const nameLength = view.readUInt16LE(cursor + 28);
    const next =
      cursor +
      46 +
      nameLength +
      view.readUInt16LE(cursor + 30) +
      view.readUInt16LE(cursor + 32);
    const attributes = view.readUInt32LE(cursor + 38);
    const local = view.readUInt32LE(cursor + 42);
    if (next > directory + directorySize) refuse("không đọc được");
    if (flags & 1) refuse("có mật khẩu");
    if (((attributes >>> 16) & 0xf000) === 0xa000)
      refuse("có liên kết tượng trưng");
    if ([packed, size, local].includes(0xffffffff)) refuse("dùng ZIP64");
    let name = "";
    try {
      name = new TextDecoder("utf-8", { fatal: true }).decode(
        view.subarray(cursor + 46, cursor + 46 + nameLength),
      );
    } catch {
      refuse("có tên file không phải UTF-8");
    }
    cursor = next;
    if (options.windowsPaths) name = name.replaceAll("\\", "/");
    if (!safePath(name)) refuse("có đường dẫn không an toàn");
    const key = name.toLowerCase();
    if (seen.has(key)) refuse("có tên file bị trùng");
    seen.add(key);
    total += size;
    if (total > ZIP_LIMITS.uncompressedBytes)
      refuse(`giải nén ra hơn 50 MiB. ${TRIM}`);
    if (name.endsWith("/")) continue;

    // Skipped entries are checked this far too, but not decompressed.
    if (local + 30 > directory || view.readUInt32LE(local) !== 0x04034b50)
      refuse("không đọc được");
    const start =
      local +
      30 +
      view.readUInt16LE(local + 26) +
      view.readUInt16LE(local + 28);
    if (start + packed > directory) refuse("không đọc được");
    const reason = options.skip(name, size);
    if (reason !== null) {
      result.skipped.push({ path: name, reason });
      continue;
    }
    if (method !== 0 && method !== 8) refuse("dùng cách nén không hỗ trợ");
    const data = view.subarray(start, start + packed);
    let content: Uint8Array = data;
    if (method === 8) {
      try {
        // Bounded by the declared size, so a false size cannot expand further.
        content = inflateRawSync(data, {
          maxOutputLength: Math.max(1, size),
        });
      } catch {
        refuse("khai sai kích thước hoặc bị hỏng");
      }
    }
    if (content.length !== size || crc32(content) >>> 0 !== crc)
      refuse("khai sai kích thước hoặc mã kiểm tra");
    result.files.set(name, content);
  }
  return result;
}
