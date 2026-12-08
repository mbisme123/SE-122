import type {
  ConversationDto,
  ConversationPageDto,
  ConversationSummaryDto,
  CreateConversationInput,
} from "../../../contracts/chat.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import { ChatError } from "../domain/errors.ts";
import {
  assertChatActor,
  buildConversationMessages,
  decodeConversationCursor,
  encodeConversationCursor,
  isValidChatUuid,
  normalizeConversationTitle,
  selectSafeHistoryPairs,
  toConversationSummaryDto,
  type SafeHistoryMessage,
} from "../domain/rules.ts";
import type { ChatStore } from "../ports/store.ts";

export async function createConversation(
  ctx: RequestContext,
  input: CreateConversationInput,
  store: ChatStore,
): Promise<ConversationSummaryDto> {
  const ownerId = assertChatActor(ctx);
  const title = normalizeConversationTitle(input);
  const row = await store.createConversation({
    ownerId,
    title,
    now: ctx.now,
  });
  return toConversationSummaryDto(row);
}

export async function listConversations(
  ctx: RequestContext,
  cursor: string | null | undefined,
  store: ChatStore,
): Promise<ConversationPageDto> {
  const ownerId = assertChatActor(ctx);
  const { stamp, id } = decodeConversationCursor(cursor);
  const rows = await store.listConversations({ ownerId, stamp, id });
  const selected = rows.slice(0, 20);
  const items = selected.map(toConversationSummaryDto);
  const last = selected.at(-1);
  return {
    items,
    nextCursor:
      rows.length > 20 && last
        ? encodeConversationCursor(last.cursorTime, last.id)
        : null,
  };
}

export async function getConversation(
  ctx: RequestContext,
  id: string,
  store: Pick<ChatStore, "getConversationSnapshot">,
): Promise<ConversationDto> {
  const ownerId = assertChatActor(ctx);
  if (!isValidChatUuid(id)) throw new ChatError("NOT_FOUND");
  const snapshot = await store.getConversationSnapshot(ownerId, id, ctx.now);
  if (!snapshot) throw new ChatError("NOT_FOUND");
  return {
    ...toConversationSummaryDto(snapshot.conversation),
    messages: buildConversationMessages(snapshot.messages, snapshot.citations),
  };
}

export async function getSafeHistory(
  ctx: RequestContext,
  id: string,
  store: Pick<ChatStore, "getConversationSnapshot" | "listCompletedTurnPairs">,
): Promise<SafeHistoryMessage[]> {
  const ownerId = assertChatActor(ctx);
  const conversation = await getConversation(ctx, id, store);
  const pairs = await store.listCompletedTurnPairs(ownerId, id);
  return selectSafeHistoryPairs(conversation.messages, pairs);
}
