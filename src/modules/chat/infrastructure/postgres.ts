import type { Pool, PoolClient } from "pg";
import type { ChatAnswerStatus } from "../../../contracts/chat.ts";
import { readCitationMetadataByChunkIds } from "../../knowledge/infrastructure/public.ts";
import { ChatError } from "../domain/errors.ts";
import {
  CHAT_PENDING_TIMEOUT_MS,
  type StoredChatCitationRow,
  type StoredChatMessageRow,
  type StoredConversationRow,
} from "../domain/rules.ts";
import type {
  ChatCompletedPair,
  ChatConversationSnapshot,
  ChatStore,
} from "../ports/store.ts";

const CONVERSATION_FIELDS = `id, title, created_at AS "createdAt", updated_at AS "updatedAt"`;

async function readConversationSnapshotOnExecutor(
  executor: Pick<PoolClient, "query">,
  ownerId: string,
  conversationId: string,
  referenceAt: Date,
): Promise<ChatConversationSnapshot | null> {
  const row = (
    await executor.query<StoredConversationRow>(
      `SELECT ${CONVERSATION_FIELDS} FROM public.chat_conversations WHERE owner_id=$1 AND id=$2`,
      [ownerId, conversationId],
    )
  ).rows[0];
  if (!row) return null;

  const messages = (
    await executor.query<StoredChatMessageRow>(
      `SELECT m.id,m.role,m.status,m.content,m.created_at AS "createdAt"
       FROM public.chat_conversations c
       JOIN public.chat_turns t ON t.conversation_id=c.id
       JOIN public.chat_messages m ON m.turn_id=t.id
       WHERE c.owner_id=$1 AND c.id=$2
       ORDER BY t.turn_number, CASE m.role WHEN 'user' THEN 0 ELSE 1 END`,
      [ownerId, conversationId],
    )
  ).rows;

  const citationLinks = (
    await executor.query<{ messageId: string; chunkId: string }>(
      `SELECT cc.message_id AS "messageId", cc.chunk_id AS "chunkId"
       FROM public.chat_conversations c
       JOIN public.chat_messages m ON m.conversation_id=c.id
       JOIN public.chat_citations cc ON cc.message_id=m.id
       WHERE c.owner_id=$1 AND c.id=$2
       ORDER BY cc.ordinal`,
      [ownerId, conversationId],
    )
  ).rows;

  const metaByChunkId = await readCitationMetadataByChunkIds(
    executor,
    Array.from(new Set(citationLinks.map((link) => link.chunkId))),
    referenceAt,
  );

  const citations: StoredChatCitationRow[] = citationLinks.flatMap((link) => {
    const meta = metaByChunkId.get(link.chunkId);
    if (!meta) return [];
    return [
      {
        messageId: link.messageId,
        chunkId: meta.chunkId,
        documentVersionId: meta.documentVersionId,
        documentTitle: meta.documentTitle,
        page: meta.page,
        readable: meta.readable,
      },
    ];
  });

  return {
    conversation: row,
    messages,
    citations,
  };
}

async function listCompletedTurnPairsOnExecutor(
  executor: Pick<PoolClient, "query">,
  ownerId: string,
  conversationId: string,
): Promise<ChatCompletedPair[]> {
  return (
    await executor.query<ChatCompletedPair>(
      `SELECT u.id AS "userId", a.id AS "assistantId"
       FROM public.chat_conversations c
       JOIN public.chat_turns t ON t.conversation_id=c.id
       JOIN public.chat_messages u ON u.turn_id=t.id AND u.role='user'
       JOIN public.chat_messages a ON a.turn_id=t.id AND a.role='assistant'
       WHERE c.owner_id=$1 AND c.id=$2 AND t.status='completed'
         AND a.status IN ('answered','needs_clarification','insufficient_evidence')
       ORDER BY t.turn_number DESC`,
      [ownerId, conversationId],
    )
  ).rows;
}

export function createPostgresChatStore(
  poolOrGetter:
    Pick<Pool, "connect" | "query"> | (() => Pick<Pool, "connect" | "query">),
): ChatStore {
  const resolvePool = () =>
    typeof poolOrGetter === "function" ? poolOrGetter() : poolOrGetter;

  return {
    async createConversation({ ownerId, title, now }) {
      const result = await resolvePool().query<StoredConversationRow>(
        `INSERT INTO public.chat_conversations (owner_id,title,created_at,updated_at) VALUES ($1,$2,$3,$3) RETURNING ${CONVERSATION_FIELDS}`,
        [ownerId, title, now],
      );
      return result.rows[0];
    },

    async listConversations({ ownerId, stamp, id }) {
      return (
        await resolvePool().query<
          StoredConversationRow & { cursorTime: string }
        >(
          `SELECT ${CONVERSATION_FIELDS}, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime"
           FROM public.chat_conversations
           WHERE owner_id=$1 AND ($2::timestamptz IS NULL OR (updated_at,id)<($2::timestamptz,$3::uuid))
           ORDER BY updated_at DESC,id DESC LIMIT 21`,
          [ownerId, stamp, id],
        )
      ).rows;
    },

    getConversationSnapshot(ownerId, conversationId, referenceAt) {
      return readConversationSnapshotOnExecutor(
        resolvePool(),
        ownerId,
        conversationId,
        referenceAt,
      );
    },

    listCompletedTurnPairs(ownerId, conversationId) {
      return listCompletedTurnPairsOnExecutor(
        resolvePool(),
        ownerId,
        conversationId,
      );
    },

    async withTurnLock(conversationId, work) {
      let client: PoolClient | undefined;
      let locked = false;
      try {
        client = await resolvePool().connect();
        locked = (
          await client.query<{ locked: boolean }>(
            "SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked",
            [conversationId],
          )
        ).rows[0].locked;
        if (!locked) throw new ChatError("CHAT_BUSY");

        return await work({
          async beginTurn({ ownerId, conversationId: convId, question, now }) {
            await client!.query("BEGIN");
            const owned = await client!.query(
              "SELECT 1 FROM public.chat_conversations WHERE owner_id=$1 AND id=$2 FOR UPDATE",
              [ownerId, convId],
            );
            if (!owned.rowCount) throw new ChatError("NOT_FOUND");
            const pending = (
              await client!.query<{ id: string; startedAt: Date }>(
                "SELECT id,started_at AS \"startedAt\" FROM public.chat_turns WHERE conversation_id=$1 AND status='pending'",
                [convId],
              )
            ).rows[0];
            if (
              pending &&
              now.getTime() - pending.startedAt.getTime() <=
                CHAT_PENDING_TIMEOUT_MS
            ) {
              throw new ChatError("CHAT_BUSY");
            }
            if (pending) {
              await client!.query(
                "INSERT INTO public.chat_messages (turn_id,conversation_id,role,status,content,error_code,created_at) VALUES ($1,$2,'assistant','error','Lượt trước đã hết thời gian.','TIMEOUT',$3) ON CONFLICT (turn_id,role) DO NOTHING",
                [pending.id, convId, now],
              );
              await client!.query(
                "UPDATE public.chat_turns SET status='error',finished_at=$2 WHERE id=$1",
                [pending.id, now],
              );
            }
            const turnId = (
              await client!.query<{ id: string }>(
                "INSERT INTO public.chat_turns (conversation_id,turn_number,status,started_at) SELECT $1,COALESCE(MAX(turn_number),0)+1,'pending',$2 FROM public.chat_turns WHERE conversation_id=$1 RETURNING id",
                [convId, now],
              )
            ).rows[0].id;
            await client!.query(
              "INSERT INTO public.chat_messages (turn_id,conversation_id,role,content,created_at) VALUES ($1,$2,'user',$3,$4)",
              [turnId, convId, question, now],
            );
            await client!.query("COMMIT");
            return turnId;
          },

          getConversationSnapshot(ownerId, convId, referenceAt) {
            return readConversationSnapshotOnExecutor(
              client!,
              ownerId,
              convId,
              referenceAt,
            );
          },

          listCompletedTurnPairs(ownerId, convId) {
            return listCompletedTurnPairsOnExecutor(client!, ownerId, convId);
          },

          async finalizeTurn(input) {
            await client!.query("BEGIN");
            const messageId = (
              await client!.query<{ id: string }>(
                "INSERT INTO public.chat_messages (turn_id,conversation_id,role,status,content,model_id,config_key,input_tokens,output_tokens,error_code,created_at,latency_ms) VALUES ($1,$2,'assistant',$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
                [
                  input.turnId,
                  input.conversationId,
                  input.status satisfies ChatAnswerStatus,
                  input.content,
                  input.modelId,
                  input.configKey,
                  input.inputTokens,
                  input.outputTokens,
                  input.errorCode,
                  input.finishedAt,
                  input.latencyMs,
                ],
              )
            ).rows[0].id;
            for (const [i, id] of input.citationChunkIds.entries()) {
              await client!.query(
                "INSERT INTO public.chat_citations (message_id,ordinal,chunk_id) VALUES ($1,$2,$3)",
                [messageId, i + 1, id],
              );
            }
            await client!.query(
              "UPDATE public.chat_turns SET status=$2,finished_at=$3 WHERE id=$1",
              [
                input.turnId,
                input.status === "error" ? "error" : "completed",
                input.finishedAt,
              ],
            );
            await client!.query(
              "UPDATE public.chat_conversations SET updated_at=GREATEST(updated_at,$2) WHERE id=$1",
              [input.conversationId, input.finishedAt],
            );
            await client!.query("COMMIT");
            return messageId;
          },
        });
      } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        if (client && locked) {
          try {
            const unlocked = await client.query<{ unlocked: boolean }>(
              "SELECT pg_advisory_unlock(hashtextextended($1,0)) AS unlocked",
              [conversationId],
            );
            if (!unlocked.rows[0]?.unlocked) {
              client.release(true);
              client = undefined;
            }
          } catch {
            client?.release(true);
            client = undefined;
          }
        }
        client?.release();
      }
    },
  };
}
