import "server-only";
import type { RagChatServices } from "../rag-chat.ts";
import { getPool } from "../db/pool.ts";
import { getGenerationProvider } from "../generation-provider.ts";
import { productionGenerationPermits } from "../generation-permits.ts";
import { retrieveSources } from "../knowledge-base.ts";

export function createChatServices(): RagChatServices {
  return {
    pool: getPool(),
    generator: getGenerationProvider(),
    retrieve: retrieveSources,
    permits: productionGenerationPermits,
    now: () => new Date(),
  };
}
