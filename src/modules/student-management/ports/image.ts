import type { StudentAvatarMediaType } from "../../../contracts/students.ts";

export interface ProcessedAvatarImage {
  bytes: Uint8Array;
  mediaType: StudentAvatarMediaType;
  byteSize: number;
  sha256: string;
}

export interface ImageProcessor {
  processAvatar(input: {
    bytes: Uint8Array;
    declaredMediaType?: string;
  }): Promise<ProcessedAvatarImage>;
}
