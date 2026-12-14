export interface ParsedZipArchive {
  csvBytes: Uint8Array;
  avatarFiles: ReadonlyMap<string, Uint8Array>;
}

export interface ZipParser {
  parseStudentArchive(bytes: Uint8Array): ParsedZipArchive;
}
