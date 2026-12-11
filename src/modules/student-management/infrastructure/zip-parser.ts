import { crc32, inflateRawSync } from "node:zlib";
import {
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
} from "../../../contracts/students.ts";
import { StudentManagementError } from "../domain/errors.ts";
import type { ParsedZipArchive, ZipParser } from "../ports/zip.ts";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;

function readUint16LE(buf: Uint8Array, offset: number): number {
  return buf[offset]! | (buf[offset + 1]! << 8);
}

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  );
}

function findEocdOffset(bytes: Uint8Array): number {
  if (bytes.byteLength < 22) {
    throw new StudentManagementError("INVALID_ZIP", "Tệp ZIP không hợp lệ.");
  }
  const minOffset = Math.max(0, bytes.byteLength - (22 + 65535));
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset -= 1) {
    if (readUint32LE(bytes, offset) === EOCD_SIGNATURE) {
      const commentLen = readUint16LE(bytes, offset + 20);
      if (offset + 22 + commentLen === bytes.byteLength) {
        return offset;
      }
    }
  }
  throw new StudentManagementError(
    "INVALID_ZIP",
    "Không tìm thấy cấu trúc ZIP.",
  );
}

function validateEntryName(rawName: string): {
  isDirectory: boolean;
  normalized: string;
} {
  if (!rawName || rawName.includes("\0") || rawName.includes("\\")) {
    throw new StudentManagementError(
      "INVALID_ZIP",
      "Tên tệp trong ZIP chứa ký tự không hợp lệ.",
    );
  }
  if (rawName.startsWith("/")) {
    throw new StudentManagementError(
      "INVALID_ZIP",
      "Không cho phép đường dẫn tuyệt đối trong ZIP.",
    );
  }
  const isDirectory = rawName.endsWith("/");
  const cleaned = isDirectory ? rawName.slice(0, -1) : rawName;
  const segments = cleaned.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new StudentManagementError(
      "INVALID_ZIP",
      "Đường dẫn trong ZIP không hợp lệ.",
    );
  }
  if (isDirectory) {
    if (cleaned !== "avatars") {
      throw new StudentManagementError(
        "INVALID_ZIP",
        "ZIP chỉ được chứa thư mục avatars/ ở gốc.",
      );
    }
    return { isDirectory: true, normalized: "avatars/" };
  }
  if (cleaned === "students.csv") {
    return { isDirectory: false, normalized: "students.csv" };
  }
  if (
    segments.length === 2 &&
    segments[0] === "avatars" &&
    !segments[1]!.toLowerCase().endsWith(".zip")
  ) {
    return { isDirectory: false, normalized: cleaned };
  }
  throw new StudentManagementError(
    "INVALID_ZIP",
    "ZIP chứa tệp ngoài students.csv và avatars/ hoặc chứa tệp lồng.",
  );
}

export function createNodeZipParser(): ZipParser {
  return {
    parseStudentArchive(bytes: Uint8Array): ParsedZipArchive {
      if (bytes.byteLength > MAX_ZIP_BYTES) {
        throw new StudentManagementError(
          "ZIP_TOO_LARGE",
          "Tệp ZIP vượt quá giới hạn 25 MiB.",
        );
      }

      const eocdOffset = findEocdOffset(bytes);
      if (
        eocdOffset >= 20 &&
        readUint32LE(bytes, eocdOffset - 20) === ZIP64_EOCD_LOCATOR_SIGNATURE
      ) {
        throw new StudentManagementError(
          "INVALID_ZIP",
          "Không hỗ trợ định dạng ZIP64.",
        );
      }

      const diskNumber = readUint16LE(bytes, eocdOffset + 4);
      const cdDiskNumber = readUint16LE(bytes, eocdOffset + 6);
      const entriesOnDisk = readUint16LE(bytes, eocdOffset + 8);
      const totalEntries = readUint16LE(bytes, eocdOffset + 10);
      const cdSize = readUint32LE(bytes, eocdOffset + 12);
      const cdOffset = readUint32LE(bytes, eocdOffset + 16);

      if (
        diskNumber !== 0 ||
        cdDiskNumber !== 0 ||
        entriesOnDisk !== totalEntries ||
        totalEntries === 0xffff ||
        cdSize === 0xffffffff ||
        cdOffset === 0xffffffff
      ) {
        throw new StudentManagementError(
          "INVALID_ZIP",
          "Định dạng phân mảnh hoặc ZIP64 không được hỗ trợ.",
        );
      }
      if (totalEntries === 0) {
        throw new StudentManagementError("INVALID_ZIP", "Tệp ZIP bị rỗng.");
      }
      if (totalEntries > MAX_ZIP_ENTRIES) {
        throw new StudentManagementError(
          "INVALID_ZIP",
          `Tệp ZIP vượt quá giới hạn ${MAX_ZIP_ENTRIES} mục.`,
        );
      }
      if (cdOffset + cdSize > eocdOffset) {
        throw new StudentManagementError(
          "INVALID_ZIP",
          "Thư mục trung tâm của tệp ZIP không hợp lệ.",
        );
      }

      let cursor = cdOffset;
      let totalUncompressedBytes = 0;
      let csvBytes: Uint8Array | null = null;
      const seenPaths = new Set<string>();
      const avatarFiles = new Map<string, Uint8Array>();

      for (let i = 0; i < totalEntries; i += 1) {
        if (cursor + 46 > cdOffset + cdSize) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Dữ liệu thư mục ZIP bị cắt ngắn.",
          );
        }
        if (readUint32LE(bytes, cursor) !== CENTRAL_DIR_SIGNATURE) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Mục thư mục ZIP không hợp lệ.",
          );
        }

        const flags = readUint16LE(bytes, cursor + 8);
        const method = readUint16LE(bytes, cursor + 10);
        const expectedCrc = readUint32LE(bytes, cursor + 16);
        const compressedSize = readUint32LE(bytes, cursor + 20);
        const uncompressedSize = readUint32LE(bytes, cursor + 24);
        const fileNameLen = readUint16LE(bytes, cursor + 28);
        const extraLen = readUint16LE(bytes, cursor + 30);
        const commentLen = readUint16LE(bytes, cursor + 32);
        const externalAttr = readUint32LE(bytes, cursor + 38);
        const localHeaderOffset = readUint32LE(bytes, cursor + 42);

        if (
          cursor + 46 + fileNameLen + extraLen + commentLen >
          cdOffset + cdSize
        ) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Kích thước mục ZIP vượt biên thư mục.",
          );
        }
        if ((flags & 0x0001) !== 0) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Không hỗ trợ tệp ZIP có mã hóa mật khẩu.",
          );
        }
        // Reject UNIX symlinks (0120000)
        if (((externalAttr >>> 16) & 0xf000) === 0xa000) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Không cho phép liên kết tượng trưng trong ZIP.",
          );
        }
        if (
          compressedSize === 0xffffffff ||
          uncompressedSize === 0xffffffff ||
          localHeaderOffset === 0xffffffff
        ) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Không hỗ trợ mục ZIP64.",
          );
        }

        const nameBytes = bytes.subarray(
          cursor + 46,
          cursor + 46 + fileNameLen,
        );
        let rawName: string;
        try {
          rawName = new TextDecoder("utf-8", { fatal: true }).decode(nameBytes);
        } catch {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Tên tệp trong ZIP phải dùng UTF-8 hợp lệ.",
          );
        }
        cursor += 46 + fileNameLen + extraLen + commentLen;

        const entryInfo = validateEntryName(rawName);
        if (seenPaths.has(entryInfo.normalized)) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            `Tên tệp bị trùng trong ZIP: ${entryInfo.normalized}.`,
          );
        }
        seenPaths.add(entryInfo.normalized);
        if (entryInfo.isDirectory) {
          continue;
        }

        if (method !== 0 && method !== 8) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Chỉ hỗ trợ phương thức nén Stored hoặc Deflate trong ZIP.",
          );
        }

        if (localHeaderOffset + 30 > cdOffset) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Vị trí tiêu đề tệp trong ZIP không hợp lệ.",
          );
        }
        if (readUint32LE(bytes, localHeaderOffset) !== LOCAL_FILE_SIGNATURE) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Tiêu đề tệp trong ZIP không hợp lệ.",
          );
        }
        const localNameLen = readUint16LE(bytes, localHeaderOffset + 26);
        const localExtraLen = readUint16LE(bytes, localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > cdOffset) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            "Dữ liệu nén trong ZIP vượt quá giới hạn.",
          );
        }

        const remainingBudget =
          MAX_ZIP_UNCOMPRESSED_BYTES - totalUncompressedBytes;
        if (remainingBudget <= 0 || uncompressedSize > remainingBudget) {
          throw new StudentManagementError(
            "ZIP_TOO_LARGE",
            "Tổng dung lượng giải nén vượt quá giới hạn 50 MiB.",
          );
        }

        const compressedSlice = bytes.subarray(dataStart, dataEnd);
        let extracted: Uint8Array;
        if (method === 0) {
          if (compressedSlice.byteLength > remainingBudget) {
            throw new StudentManagementError(
              "ZIP_TOO_LARGE",
              "Tổng dung lượng giải nén vượt quá giới hạn 50 MiB.",
            );
          }
          extracted = new Uint8Array(compressedSlice);
        } else {
          try {
            const inflated = inflateRawSync(compressedSlice, {
              maxOutputLength: remainingBudget,
            });
            extracted = new Uint8Array(
              inflated.buffer,
              inflated.byteOffset,
              inflated.byteLength,
            );
          } catch (error) {
            if (
              error &&
              typeof error === "object" &&
              "code" in error &&
              error.code === "ERR_BUFFER_TOO_LARGE"
            ) {
              throw new StudentManagementError(
                "ZIP_TOO_LARGE",
                "Tổng dung lượng giải nén vượt quá giới hạn 50 MiB.",
              );
            }
            throw new StudentManagementError(
              "INVALID_ZIP",
              `Không thể giải nén tệp ${entryInfo.normalized}.`,
            );
          }
        }

        totalUncompressedBytes += extracted.byteLength;
        if (totalUncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
          throw new StudentManagementError(
            "ZIP_TOO_LARGE",
            "Tổng dung lượng giải nén vượt quá giới hạn 50 MiB.",
          );
        }

        if (extracted.byteLength !== uncompressedSize) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            `Kích thước giải nén không khớp cho tệp ${entryInfo.normalized}.`,
          );
        }
        const actualCrc = crc32(extracted) >>> 0;
        if (actualCrc !== expectedCrc) {
          throw new StudentManagementError(
            "INVALID_ZIP",
            `Mã kiểm tra CRC không khớp cho tệp ${entryInfo.normalized}.`,
          );
        }

        if (entryInfo.normalized === "students.csv") {
          csvBytes = new Uint8Array(extracted);
        } else {
          avatarFiles.set(entryInfo.normalized, new Uint8Array(extracted));
        }
      }

      if (!csvBytes) {
        throw new StudentManagementError(
          "INVALID_ZIP",
          "Tệp ZIP phải chứa students.csv ở thư mục gốc.",
        );
      }

      return { csvBytes, avatarFiles };
    },
  };
}
