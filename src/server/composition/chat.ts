import "server-only";
import type { Pool } from "pg";
import type {
  ChatMessageDto,
  ConversationDto,
  ConversationPageDto,
  ConversationSummaryDto,
  CreateConversationInput,
  SendMessageInput,
} from "../../contracts/chat.ts";
import { parseImplementedDefenseProfile } from "../../contracts/defenses.ts";
import type { RequestContext } from "../../contracts/identity.ts";
import type { RetrievedChunk } from "../../contracts/knowledge.ts";
import { getGenerationProvider } from "../../modules/chat/infrastructure/openai-generation.ts";
import { createPostgresChatStore } from "../../modules/chat/infrastructure/postgres.ts";
import {
  answerQuestion as runAnswerQuestion,
  createConversation as runCreateConversation,
  getConversation as runGetConversation,
  getSafeHistory as runGetSafeHistory,
  listConversations as runListConversations,
  type ChatGenerationDiagnosticEvent,
  type ChatModuleServices,
  type ChatPermitPort,
  type RagGenerationProvider,
  type SafeHistoryMessage,
} from "../../modules/chat/public.ts";
import { getPool } from "../db/pool.ts";
import { productionGenerationPermits } from "../generation-permits.ts";
import { retrieveSources } from "./knowledge.ts";

export type RagChatServices = {
  pool: Pool;
  generator: RagGenerationProvider;
  retrieve: (
    ctx: RequestContext,
    query: string,
    referenceAt: Date,
    ignored?: undefined,
    policy?: {
      externalPublicOnly?: boolean;
      priorChunkIds?: readonly string[];
    },
  ) => Promise<RetrievedChunk[]>;
  permits: ChatPermitPort;
  now: () => Date;
  onDiagnostic?: (event: ChatGenerationDiagnosticEvent) => void;
};

type PoolService =
  { pool: Pick<Pool, "query" | "connect"> } | { pool: Pick<Pool, "query"> };

function storeFor(services?: PoolService) {
  const target = (services?.pool ?? getPool()) as Pick<
    Pool,
    "connect" | "query"
  >;
  return createPostgresChatStore(target);
}

export function createChatServices(
  supplied?: Partial<RagChatServices>,
): ChatModuleServices {
  const pool = supplied?.pool ?? getPool();
  const retrieveFn = supplied?.retrieve ?? retrieveSources;
  let cachedGenerator = supplied?.generator;
  const envProfile = parseImplementedDefenseProfile(
    process.env.DOAN2_DEFENSE_PROFILE,
  );
  return {
    store: createPostgresChatStore(pool),
    get generator(): RagGenerationProvider {
      return (cachedGenerator ??= getGenerationProvider());
    },
    retrieve: (ctx, query, referenceAt, policy) =>
      retrieveFn(ctx, query, referenceAt, undefined, policy),
    permits: supplied?.permits ?? productionGenerationPermits,
    now: supplied?.now ?? (() => new Date()),
    defenseProfile:
      supplied?.generator?.defenseProfile ??
      (envProfile === "invalid" ? undefined : envProfile),
    onDiagnostic:
      supplied?.onDiagnostic ??
      ((event) => {
        console.error(JSON.stringify(event));
      }),
  };
}

export function createConversation(
  ctx: RequestContext,
  input: CreateConversationInput,
  services?: PoolService,
): Promise<ConversationSummaryDto> {
  return runCreateConversation(ctx, input, storeFor(services));
}

export function listConversations(
  ctx: RequestContext,
  cursor?: string | null,
  services?: PoolService,
): Promise<ConversationPageDto> {
  return runListConversations(ctx, cursor, storeFor(services));
}

export function getConversation(
  ctx: RequestContext,
  id: string,
  services?: PoolService,
): Promise<ConversationDto> {
  return runGetConversation(ctx, id, storeFor(services));
}

export function getSafeHistory(
  ctx: RequestContext,
  id: string,
  services?: PoolService,
): Promise<SafeHistoryMessage[]> {
  return runGetSafeHistory(ctx, id, storeFor(services));
}

export function answerQuestion(
  ctx: RequestContext,
  conversationId: string,
  input: SendMessageInput,
  supplied?: RagChatServices,
): Promise<ChatMessageDto> {
  return runAnswerQuestion(
    ctx,
    conversationId,
    input,
    createChatServices(supplied),
  );
}
