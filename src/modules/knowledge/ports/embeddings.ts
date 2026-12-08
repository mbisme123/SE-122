export type EmbeddingErrorCode = "EMBEDDING_UNAVAILABLE";

export class EmbeddingError extends Error {
  readonly code: EmbeddingErrorCode;

  constructor(
    message: string,
    code: EmbeddingErrorCode = "EMBEDDING_UNAVAILABLE",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "EmbeddingError";
    this.code = code;
  }
}

export type EmbeddingProvider = {
  readonly modelId: string;
  readonly dimensions: number;
  embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]>;
};
