import {
  GenerationError,
  httpGenerationError,
} from "../../src/contracts/ai.ts";

type Refusal = "http_auth" | "http_quota";

/**
 * Retrieval reports every embedding failure alike, so a refused key or a spent
 * quota would be retried as a lost search. This watches the status on the
 * runner's own embedding calls and keeps the reason.
 */
export function watchProviderAccess(fetchImpl: typeof fetch) {
  let refusal: Refusal | null = null;
  const watched: typeof fetch = async (url, init) => {
    const response = await fetchImpl(url, init);
    if (!response.ok) {
      const { reason } = await httpGenerationError(response.clone());
      if (reason === "http_auth" || reason === "http_quota") refusal = reason;
    }
    return response;
  };
  /** One call at a time, as the worker runs them. */
  const guard =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      refusal = null;
      try {
        return await call(...args);
      } catch (error) {
        if (!refusal) throw error;
        throw new GenerationError("GENERATION_UNAVAILABLE", {
          reason: refusal,
        });
      }
    };
  return { fetch: watched, guard };
}
