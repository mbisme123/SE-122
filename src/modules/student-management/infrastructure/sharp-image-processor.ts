import { createHash } from "node:crypto";
import sharp from "sharp";
import {
  MAX_AVATAR_BYTES,
  type StudentAvatarMediaType,
} from "../../../contracts/students.ts";
import { StudentManagementError } from "../domain/errors.ts";
import type { ImageProcessor, ProcessedAvatarImage } from "../ports/image.ts";

const MAX_PIXELS = 25_000_000;
const MAX_DIMENSION = 4096;

function detectMagicType(bytes: Uint8Array): StudentAvatarMediaType | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  return null;
}

export function createSharpImageProcessor(): ImageProcessor {
  return {
    async processAvatar({
      bytes,
      declaredMediaType,
    }): Promise<ProcessedAvatarImage> {
      if (!bytes || bytes.byteLength === 0) {
        throw new StudentManagementError(
          "INVALID_AVATAR",
          "Ảnh đại diện không được rỗng.",
          { avatar: "Ảnh đại diện không được rỗng." },
        );
      }
      if (bytes.byteLength > MAX_AVATAR_BYTES) {
        throw new StudentManagementError(
          "AVATAR_TOO_LARGE",
          "Ảnh đại diện vượt quá giới hạn 2 MiB.",
          { avatar: "Ảnh đại diện vượt quá giới hạn 2 MiB." },
        );
      }

      const magicType = detectMagicType(bytes);
      if (!magicType) {
        throw new StudentManagementError(
          "INVALID_AVATAR",
          "Ảnh đại diện phải là định dạng JPEG hoặc PNG hợp lệ.",
          { avatar: "Ảnh đại diện phải là định dạng JPEG hoặc PNG hợp lệ." },
        );
      }
      if (
        declaredMediaType &&
        declaredMediaType !== "application/octet-stream" &&
        declaredMediaType !== magicType
      ) {
        throw new StudentManagementError(
          "INVALID_AVATAR",
          "Loại tệp ảnh không khớp với nội dung JPEG/PNG.",
          { avatar: "Loại tệp ảnh không khớp với nội dung JPEG/PNG." },
        );
      }

      let outputBuffer: Buffer;
      let mediaType: StudentAvatarMediaType;
      try {
        const instance = sharp(Buffer.from(bytes), {
          failOn: "error",
          limitInputPixels: MAX_PIXELS,
        });
        const metadata = await instance.metadata();
        if (
          (metadata.format !== "jpeg" && metadata.format !== "png") ||
          !metadata.width ||
          !metadata.height ||
          metadata.width > MAX_DIMENSION ||
          metadata.height > MAX_DIMENSION
        ) {
          throw new Error("Unsupported image geometry or format");
        }
        const pipeline = instance.rotate();
        if (metadata.format === "jpeg") {
          mediaType = "image/jpeg";
          outputBuffer = await pipeline.jpeg({ quality: 90 }).toBuffer();
        } else {
          mediaType = "image/png";
          outputBuffer = await pipeline.png({ compressionLevel: 9 }).toBuffer();
        }
      } catch {
        throw new StudentManagementError(
          "INVALID_AVATAR",
          "Không thể giải mã ảnh đại diện JPEG/PNG.",
          { avatar: "Không thể giải mã ảnh đại diện JPEG/PNG." },
        );
      }

      if (
        outputBuffer.byteLength === 0 ||
        outputBuffer.byteLength > MAX_AVATAR_BYTES
      ) {
        throw new StudentManagementError(
          "AVATAR_TOO_LARGE",
          "Ảnh đại diện sau xử lý vượt quá giới hạn 2 MiB.",
          { avatar: "Ảnh đại diện sau xử lý vượt quá giới hạn 2 MiB." },
        );
      }

      const outBytes = new Uint8Array(
        outputBuffer.buffer,
        outputBuffer.byteOffset,
        outputBuffer.byteLength,
      );
      const sha256 = createHash("sha256").update(outBytes).digest("hex");
      return {
        bytes: new Uint8Array(outBytes),
        mediaType,
        byteSize: outBytes.byteLength,
        sha256,
      };
    },
  };
}
