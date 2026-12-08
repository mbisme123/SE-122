import type { PoolClient } from "pg";
import { readCitationMetadataByChunkIds } from "../../knowledge/infrastructure/public.ts";

export type OwnedTicketSelectedMessageRow = {
  id: string;
  role: "user" | "assistant";
  status: string | null;
  content: string;
};

export type OwnedTicketMessageCitationRow = {
  messageId: string;
  documentVersionId: string;
  status: string;
  accessLevel: string;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};

export async function readOwnedMessagesWithCitationsForTicket(
  client: PoolClient,
  ownerId: string,
  messageIds: readonly string[],
  referenceAt: Date,
): Promise<{
  messages: OwnedTicketSelectedMessageRow[];
  citations: OwnedTicketMessageCitationRow[];
} | null> {
  if (messageIds.length === 0) {
    return { messages: [], citations: [] };
  }
  const msgResult = await client.query<OwnedTicketSelectedMessageRow>(
    `SELECT m.id, m.role, m.status, m.content
     FROM public.chat_messages m
     JOIN public.chat_turns t
       ON t.id = m.turn_id AND t.conversation_id = m.conversation_id
     JOIN public.chat_conversations c
       ON c.id = m.conversation_id
     WHERE m.id = ANY($1::uuid[])
       AND c.owner_id = $2
     ORDER BY c.created_at ASC, c.id ASC, t.turn_number ASC,
              CASE m.role WHEN 'user' THEN 0 ELSE 1 END, m.id ASC`,
    [messageIds, ownerId],
  );
  if (msgResult.rows.length !== messageIds.length) {
    return null;
  }

  const assistantIds = msgResult.rows
    .filter((m) => m.role === "assistant")
    .map((m) => m.id);
  if (assistantIds.length === 0) {
    return { messages: msgResult.rows, citations: [] };
  }

  const citLinks = (
    await client.query<{ messageId: string; chunkId: string }>(
      `SELECT cc.message_id AS "messageId", cc.chunk_id AS "chunkId"
       FROM public.chat_citations cc
       WHERE cc.message_id = ANY($1::uuid[])
       ORDER BY cc.ordinal ASC`,
      [assistantIds],
    )
  ).rows;

  const metaByChunkId = await readCitationMetadataByChunkIds(
    client,
    Array.from(new Set(citLinks.map((c) => c.chunkId))),
    referenceAt,
  );

  const citations: OwnedTicketMessageCitationRow[] = citLinks.flatMap(
    (link) => {
      const meta = metaByChunkId.get(link.chunkId);
      if (!meta) return [];
      return [
        {
          messageId: link.messageId,
          documentVersionId: meta.documentVersionId,
          status: meta.status,
          accessLevel: meta.accessLevel,
          effectiveFrom: meta.effectiveFrom,
          effectiveTo: meta.effectiveTo,
        },
      ];
    },
  );

  return { messages: msgResult.rows, citations };
}

export async function reverifyOwnedMessagesInWriteTx(
  client: PoolClient,
  ownerId: string,
  messageIds: readonly string[],
  referenceAt: Date,
): Promise<{
  messages: Array<{
    id: string;
    role: "user" | "assistant";
    status: string | null;
  }>;
  citationVersionLinks: Array<{
    messageId: string;
    documentVersionId: string;
  }>;
} | null> {
  if (messageIds.length === 0) {
    return { messages: [], citationVersionLinks: [] };
  }
  const recheckMsgs = await client.query<{
    id: string;
    role: "user" | "assistant";
    status: string | null;
  }>(
    `SELECT m.id, m.role, m.status
     FROM public.chat_messages m
     JOIN public.chat_conversations c ON c.id = m.conversation_id
     WHERE m.id = ANY($1::uuid[])
       AND c.owner_id = $2`,
    [messageIds, ownerId],
  );
  if (recheckMsgs.rows.length !== messageIds.length) {
    return null;
  }

  const recheckAssistantIds = recheckMsgs.rows
    .filter((m) => m.role === "assistant")
    .map((m) => m.id);
  if (recheckAssistantIds.length === 0) {
    return { messages: recheckMsgs.rows, citationVersionLinks: [] };
  }

  const citLinks = (
    await client.query<{ messageId: string; chunkId: string }>(
      `SELECT cc.message_id AS "messageId", cc.chunk_id AS "chunkId"
       FROM public.chat_citations cc
       WHERE cc.message_id = ANY($1::uuid[])`,
      [recheckAssistantIds],
    )
  ).rows;

  const metaByChunkId = await readCitationMetadataByChunkIds(
    client,
    Array.from(new Set(citLinks.map((c) => c.chunkId))),
    referenceAt,
  );

  const citationVersionLinks = citLinks.flatMap((link) => {
    const meta = metaByChunkId.get(link.chunkId);
    return meta
      ? [
          {
            messageId: link.messageId,
            documentVersionId: meta.documentVersionId,
          },
        ]
      : [];
  });

  return {
    messages: recheckMsgs.rows,
    citationVersionLinks,
  };
}
