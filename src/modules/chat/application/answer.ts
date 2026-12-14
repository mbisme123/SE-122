import { GenerationError } from "../../../contracts/ai.ts";
import type {
  ChatAnswerStatus,
  ChatMessageDto,
  SendMessageInput,
} from "../../../contracts/chat.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import { ChatError } from "../domain/errors.ts";
import {
  assertChatActor,
  buildConversationMessages,
  CHAT_CONFIG_KEY_B0,
  CHAT_MAX_INPUT_TOKENS,
  CHAT_MAX_OUTPUT_TOKENS,
  isValidChatUuid,
  normalizeQuestionContent,
  selectSafeHistoryPairs,
  selectTopPromptSources,
  validateGenerationResult,
  type RagGenerationResult,
} from "../domain/rules.ts";
import type { RagGenerationProvider } from "../ports/generation.ts";
import type {
  ChatPermitPort,
  ChatSourceRetriever,
} from "../ports/retrieval.ts";
import type { ChatStore } from "../ports/store.ts";

export type ChatModuleServices = {
  store: ChatStore;
  generator: RagGenerationProvider;
  retrieve: ChatSourceRetriever;
  permits: ChatPermitPort;
  now: () => Date;
};

export async function answerQuestion(
  ctx: RequestContext,
  conversationId: string,
  input: SendMessageInput,
  services: ChatModuleServices,
): Promise<ChatMessageDto> {
  const ownerId = assertChatActor(ctx);
  if (!isValidChatUuid(conversationId)) throw new ChatError("NOT_FOUND");
  const question = normalizeQuestionContent(input);
  const generator = services.generator;

  const release = services.permits.acquire();
  if (!release) throw new ChatError("CHAT_CAPACITY");

  try {
    return await services.store.withTurnLock(
      conversationId,
      async (session) => {
        const now = services.now();
        const turnId = await session.beginTurn({
          ownerId,
          conversationId,
          question,
          now,
        });

        const startedAt = performance.now();
        let status: ChatAnswerStatus = "insufficient_evidence";
        let content = "Không tìm thấy đủ căn cứ để trả lời.";
        let result: RagGenerationResult | undefined;
        let budgetExceeded = false;
        let reportedBudgetExceeded = false;

        try {
          let sources = await services.retrieve(ctx, question, now, {
            externalPublicOnly: true,
          });
          if (sources.some((source) => source.accessLevel !== "public")) {
            throw new Error("unsafe source");
          }
          if (sources.length) {
            const snapshot = await session.getConversationSnapshot(
              ownerId,
              conversationId,
              ctx.now,
            );
            if (!snapshot) throw new ChatError("NOT_FOUND");
            const pairs = await session.listCompletedTurnPairs(
              ownerId,
              conversationId,
            );
            let history = selectSafeHistoryPairs(
              buildConversationMessages(snapshot.messages, snapshot.citations),
              pairs,
            );
            sources = selectTopPromptSources(sources);
            const data = () => ({
              question,
              history,
              sources,
              maxOutputTokens: CHAT_MAX_OUTPUT_TOKENS,
            });
            for (;;) {
              const count = await generator.countTokens(data());
              if (!Number.isSafeInteger(count) || count < 0) {
                throw new Error("invalid token count");
              }
              if (count <= CHAT_MAX_INPUT_TOKENS) break;
              if (history.length) history = history.slice(2);
              else if (sources.length > 1) sources = sources.slice(0, -1);
              else {
                budgetExceeded = true;
                throw new Error("token budget");
              }
            }
            result = validateGenerationResult(
              await generator.generate(data()),
              sources,
            );
            reportedBudgetExceeded =
              result.inputTokens > CHAT_MAX_INPUT_TOKENS ||
              result.outputTokens > CHAT_MAX_OUTPUT_TOKENS;
            status = reportedBudgetExceeded ? "error" : result.status;
            content = reportedBudgetExceeded
              ? "Không thể hiển thị câu trả lời vì vượt giới hạn xử lý của dịch vụ."
              : result.content;
          }
        } catch (error) {
          status =
            error instanceof GenerationError &&
            error.code === "GENERATION_BLOCKED"
              ? "blocked"
              : "error";
          content =
            status === "blocked"
              ? "Yêu cầu đã bị bộ lọc an toàn từ chối."
              : "Không thể tạo câu trả lời lúc này.";
          result = undefined;
        }

        const finishedAt = services.now();
        const citations = reportedBudgetExceeded
          ? []
          : (result?.citationChunkIds ?? []);

        const messageId = await session.finalizeTurn({
          turnId,
          conversationId,
          status,
          content,
          modelId: result?.modelId ?? null,
          configKey: result ? CHAT_CONFIG_KEY_B0 : null,
          inputTokens: result?.inputTokens ?? null,
          outputTokens: result?.outputTokens ?? null,
          errorCode: reportedBudgetExceeded
            ? "GENERATION_BUDGET_EXCEEDED"
            : status === "error" || status === "blocked"
              ? "GENERATION_FAILED"
              : null,
          finishedAt,
          latencyMs: Math.min(
            2147483647,
            Math.max(0, Math.round(performance.now() - startedAt)),
          ),
          citationChunkIds: citations,
        });

        if (budgetExceeded) throw new ChatError("INVALID_INPUT");

        const updatedSnapshot = await session.getConversationSnapshot(
          ownerId,
          conversationId,
          ctx.now,
        );
        if (!updatedSnapshot) throw new ChatError("DEPENDENCY_UNAVAILABLE");
        const messages = buildConversationMessages(
          updatedSnapshot.messages,
          updatedSnapshot.citations,
        );
        const answer = messages.find((m) => m.id === messageId);
        if (!answer) throw new ChatError("DEPENDENCY_UNAVAILABLE");
        return answer;
      },
    );
  } catch (error) {
    if (error instanceof ChatError) throw error;
    throw new ChatError("DEPENDENCY_UNAVAILABLE");
  } finally {
    release();
  }
}
