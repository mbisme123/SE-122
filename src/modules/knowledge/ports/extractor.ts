export type ExtractedChunk = {
  chunkIndex: number;
  text: string;
  page: number | null;
  sha256: string;
};

export type ExtractedDocument = {
  pageCount: number | null;
  chunks: ExtractedChunk[];
};

export type DocumentExtractorPort = (input: {
  bytes: Uint8Array;
  mediaType: "application/pdf" | "text/plain";
}) => Promise<ExtractedDocument>;
