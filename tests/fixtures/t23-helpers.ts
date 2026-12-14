import { crc32, deflateRawSync } from "node:zlib";
import sharp from "sharp";

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
  method?: 0 | 8;
  isDirectory?: boolean;
  flags?: number;
  externalAttributes?: number;
  overrideUncompressedSize?: number;
  overrideCrc?: number;
}

export async function createSyntheticAvatar(
  format: "jpeg" | "png",
  options?: {
    width?: number;
    height?: number;
    color?: { r: number; g: number; b: number };
    withExifComment?: string;
  },
): Promise<Uint8Array> {
  const width = options?.width ?? 96;
  const height = options?.height ?? 96;
  const background = options?.color ?? { r: 29, g: 95, b: 191 };
  let pipeline = sharp({
    create: {
      width,
      height,
      channels: 3,
      background,
    },
  });
  if (format === "jpeg") {
    if (options?.withExifComment) {
      pipeline = pipeline.withMetadata({
        exif: {
          IFD0: {
            ImageDescription: options.withExifComment,
            Artist: "Synthetic Test",
          },
        },
      });
    }
    const buf = await pipeline.jpeg({ quality: 88 }).toBuffer();
    return new Uint8Array(buf);
  }
  const buf = await pipeline.png().toBuffer();
  return new Uint8Array(buf);
}

export function buildZipArchive(entries: readonly ZipEntryInput[]): Uint8Array {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const method = entry.isDirectory ? 0 : (entry.method ?? 8);
    const rawBuf = entry.isDirectory
      ? Buffer.alloc(0)
      : Buffer.from(entry.data);
    const compressedBuf = method === 8 ? deflateRawSync(rawBuf) : rawBuf;
    const crc = (entry.overrideCrc ?? crc32(rawBuf)) >>> 0;
    const uncompressedSize =
      entry.overrideUncompressedSize ?? rawBuf.byteLength;
    const flags = entry.flags ?? 0;
    const externalAttr =
      entry.externalAttributes ?? (entry.isDirectory ? 0x10 << 0 : 0);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBuf.byteLength, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBuf.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressedBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x031e, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedBuf.byteLength, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(nameBuf.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(externalAttr, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset +=
      localHeader.byteLength + nameBuf.byteLength + compressedBuf.byteLength;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([...localParts, centralDir, eocd]));
}
