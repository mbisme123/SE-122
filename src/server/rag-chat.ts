import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../contracts/identity.ts";
import type {
  ChatAnswerStatus,
  ChatCitationDto,
  ConversationDto,
  ConversationPageDto,
  ConversationSummaryDto,
  CreateConversationInput,
} from "../contracts/chat.ts";
import { getPool } from "./db/pool.ts";
import { ChatError } from "./chat-errors.ts";
import type { SafeHistoryMessage } from "./gemini-generation-adapter.ts";
import {
  GenerationError,
  type RagGenerationProvider,
  type RagGenerationResult,
} from "./gemini-generation-adapter.ts";
import { getGenerationProvider } from "./generation-provider.ts";
import { retrieveSources } from "./knowledge-base.ts";
import {
  GenerationPermitPool,
  productionGenerationPermits,
} from "./generation-permits.ts";
import type { ChatMessageDto, SendMessageInput } from "../contracts/chat.ts";

type Services = { pool: Pick<Pool, "query"> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function actor(ctx: RequestContext): string {
  if (
    !ctx?.actor?.id ||
    !uuid.test(ctx.actor.id) ||
    !ctx.sessionBindingHash ||
    !["staff", "student"].includes(ctx.actor.role) ||
    !(ctx.now instanceof Date) ||
    !Number.isFinite(ctx.now.getTime())
  )
    throw new ChatError("FORBIDDEN");
  return ctx.actor.id;
}
type Row = { id: string; title: string; createdAt: Date; updatedAt: Date };
function dto(row: Row): ConversationSummaryDto {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
const fields = `id, title, created_at AS "createdAt", updated_at AS "updatedAt"`;
export async function createConversation(
  ctx: RequestContext,
  input: CreateConversationInput,
  services?: Services,
): Promise<ConversationSummaryDto> {
  const owner = actor(ctx);
  if (
    !input ||
    typeof input !== "object" ||
    (input.title !== undefined && typeof input.title !== "string")
  )
    throw new ChatError("INVALID_INPUT");
  const title =
    input.title === undefined
      ? "Hội thoại mới"
      : input.title
          .normalize("NFC")
          .replace(/\p{White_Space}+/gu, " ")
          .trim();
  if (!title || Array.from(title).length > 200 || title.includes("\0"))
    throw new ChatError("INVALID_INPUT");
  const result = await (services?.pool ?? getPool()).query<Row>(
    `INSERT INTO public.chat_conversations (owner_id,title,created_at,updated_at) VALUES ($1,$2,$3,$3) RETURNING ${fields}`,
    [owner, title, ctx.now],
  );
  return dto(result.rows[0]);
}
export async function listConversations(
  ctx: RequestContext,
  cursor?: string | null,
  services?: Services,
): Promise<ConversationPageDto> {
  const owner = actor(ctx);
  let stamp: string | null = null;
  let id: string | null = null;
  if (cursor) {
    try {
      if (!/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) throw new Error();
      const value = JSON.parse(
        Buffer.from(cursor, "base64url").toString("utf8"),
      );
      if (
        !value ||
        typeof value.t !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.t) ||
        !Number.isFinite(Date.parse(value.t)) ||
        typeof value.id !== "string" ||
        !uuid.test(value.id)
      )
        throw new Error();
      stamp = value.t;
      id = value.id;
    } catch {
      throw new ChatError("INVALID_INPUT");
    }
  }
  const rows = (
    await (services?.pool ?? getPool()).query<Row & { cursorTime: string }>(
      `SELECT ${fields}, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime" FROM public.chat_conversations WHERE owner_id=$1 AND ($2::timestamptz IS NULL OR (updated_at,id)<($2::timestamptz,$3::uuid)) ORDER BY updated_at DESC,id DESC LIMIT 21`,
      [owner, stamp, id],
    )
  ).rows;
  const selected = rows.slice(0, 20);
  const items = selected.map(dto);
  const last = selected.at(-1);
  return {
    items,
    nextCursor:
      rows.length > 20 && last
        ? Buffer.from(
            JSON.stringify({ t: last.cursorTime, id: last.id }),
          ).toString("base64url")
        : null,
  };
}
export async function getConversation(
  ctx: RequestContext,
  id: string,
  services?: Services,
): Promise<ConversationDto> {
  const owner = actor(ctx);
  if (!uuid.test(id)) throw new ChatError("NOT_FOUND");
  const pool = services?.pool ?? getPool();
  const row = (
    await pool.query<Row>(
      `SELECT ${fields} FROM public.chat_conversations WHERE owner_id=$1 AND id=$2`,
      [owner, id],
    )
  ).rows[0];
  if (!row) throw new ChatError("NOT_FOUND");
  const messages = (
    await pool.query<{
      id: string;
      role: "user" | "assistant";
      status: ChatAnswerStatus | null;
      content: string;
      createdAt: Date;
    }>(
      `SELECT m.id,m.role,m.status,m.content,m.created_at AS "createdAt" FROM public.chat_conversations c JOIN public.chat_turns t ON t.conversation_id=c.id JOIN public.chat_messages m ON m.turn_id=t.id WHERE c.owner_id=$1 AND c.id=$2 ORDER BY t.turn_number, CASE m.role WHEN 'user' THEN 0 ELSE 1 END`,
      [owner, id],
    )
  ).rows;
  const citations = (
    await pool.query<{
      messageId: string;
      chunkId: string;
      documentVersionId: string;
      documentTitle: string;
      page: number | null;
      readable: boolean;
    }>(
      `SELECT cc.message_id AS "messageId",ch.id AS "chunkId",v.id AS "documentVersionId",d.title AS "documentTitle",ch.page,(v.status='published' AND v.access_level='public' AND (v.effective_from IS NULL OR v.effective_from<=$3) AND (v.effective_to IS NULL OR $3<v.effective_to)) AS readable FROM public.chat_conversations c JOIN public.chat_messages m ON m.conversation_id=c.id JOIN public.chat_citations cc ON cc.message_id=m.id JOIN public.chunks ch ON ch.id=cc.chunk_id JOIN public.document_versions v ON v.id=ch.document_version_id JOIN public.documents d ON d.id=v.document_id WHERE c.owner_id=$1 AND c.id=$2 ORDER BY cc.ordinal`,
      [owner, id, ctx.now],
    )
  ).rows;
  return {
    ...dto(row),
    messages: messages.map((message) => {
      const refs = citations.filter(
        (citation) => citation.messageId === message.id,
      );
      const redacted =
        message.role === "assistant" &&
        (refs.some((ref) => !ref.readable) ||
          (message.status === "answered" && refs.length === 0));
      const safeRefs: ChatCitationDto[] = redacted
        ? []
        : refs.map(({ chunkId, documentVersionId, documentTitle, page }) => ({
            chunkId,
            documentVersionId,
            documentTitle,
            page,
          }));
      return {
        ...message,
        content: redacted
          ? "Câu trả lời đã được ẩn vì nguồn không còn khả dụng."
          : message.content,
        citations: safeRefs,
        redacted,
        createdAt: message.createdAt.toISOString(),
      };
    }),
  };
}

export async function getSafeHistory(
  ctx: RequestContext,
  id: string,
  services?: Services,
): Promise<SafeHistoryMessage[]> {
  const owner = actor(ctx);
  const pool = services?.pool ?? getPool();
  const conversation = await getConversation(ctx, id, { pool });
  const pairs = (
    await pool.query<{ userId: string; assistantId: string }>(
      `SELECT u.id AS "userId", a.id AS "assistantId" FROM public.chat_conversations c JOIN public.chat_turns t ON t.conversation_id=c.id JOIN public.chat_messages u ON u.turn_id=t.id AND u.role='user' JOIN public.chat_messages a ON a.turn_id=t.id AND a.role='assistant' WHERE c.owner_id=$1 AND c.id=$2 AND t.status='completed' AND a.status IN ('answered','needs_clarification','insufficient_evidence') ORDER BY t.turn_number DESC`,
      [owner, id],
    )
  ).rows;
  const messages = new Map(
    conversation.messages.map((message) => [message.id, message]),
  );
  const result: SafeHistoryMessage[][] = [];
  for (const pair of pairs) {
    const user = messages.get(pair.userId);
    const assistant = messages.get(pair.assistantId);
    if (!user || !assistant || assistant.redacted) continue;
    result.push([
      { role: "user", content: user.content },
      { role: "assistant", content: assistant.content },
    ]);
    if (result.length === 10) break;
  }
  return result.reverse().flat();
}

export type RagChatServices = {
  pool: Pool;
  generator: RagGenerationProvider;
  retrieve: typeof retrieveSources;
  permits: GenerationPermitPool;
  now: () => Date;
};
export async function answerQuestion(
  ctx: RequestContext,
  conversationId: string,
  input: SendMessageInput,
  supplied?: RagChatServices,
): Promise<ChatMessageDto> {
  const owner = actor(ctx);
  if (!uuid.test(conversationId)) throw new ChatError("NOT_FOUND");
  if (!input || typeof input.content !== "string")
    throw new ChatError("INVALID_INPUT");
  const question = input.content
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  if (
    !question ||
    question.includes("\0") ||
    Array.from(question).length > 4000
  )
    throw new ChatError("INVALID_INPUT");
  const services = supplied ?? {
    pool: getPool(),
    generator: getGenerationProvider(),
    retrieve: retrieveSources,
    permits: productionGenerationPermits,
    now: () => new Date(),
  };
  const release = services.permits.acquire();
  if (!release) throw new ChatError("CHAT_CAPACITY");
  let client: PoolClient | undefined;
  let locked = false;
  try {
    client = await services.pool.connect();
    locked = (
      await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked",
        [conversationId],
      )
    ).rows[0].locked;
    if (!locked) throw new ChatError("CHAT_BUSY");
    await client.query("BEGIN");
    const owned = await client.query(
      "SELECT 1 FROM public.chat_conversations WHERE owner_id=$1 AND id=$2 FOR UPDATE",
      [owner, conversationId],
    );
    if (!owned.rowCount) throw new ChatError("NOT_FOUND");
    const now = services.now();
    const pending = (
      await client.query<{ id: string; startedAt: Date }>(
        "SELECT id,started_at AS \"startedAt\" FROM public.chat_turns WHERE conversation_id=$1 AND status='pending'",
        [conversationId],
      )
    ).rows[0];
    if (pending && now.getTime() - pending.startedAt.getTime() <= 120000)
      throw new ChatError("CHAT_BUSY");
    if (pending) {
      await client.query(
        "INSERT INTO public.chat_messages (turn_id,conversation_id,role,status,content,error_code,created_at) VALUES ($1,$2,'assistant','error','Lượt trước đã hết thời gian.','TIMEOUT',$3) ON CONFLICT (turn_id,role) DO NOTHING",
        [pending.id, conversationId, now],
      );
      await client.query(
        "UPDATE public.chat_turns SET status='error',finished_at=$2 WHERE id=$1",
        [pending.id, now],
      );
    }
    const turn = (
      await client.query<{ id: string }>(
        "INSERT INTO public.chat_turns (conversation_id,turn_number,status,started_at) SELECT $1,COALESCE(MAX(turn_number),0)+1,'pending',$2 FROM public.chat_turns WHERE conversation_id=$1 RETURNING id",
        [conversationId, now],
      )
    ).rows[0].id;
    await client.query(
      "INSERT INTO public.chat_messages (turn_id,conversation_id,role,content,created_at) VALUES ($1,$2,'user',$3,$4)",
      [turn, conversationId, question, now],
    );
    await client.query("COMMIT");
    const startedAt = performance.now();
    let status: ChatAnswerStatus = "insufficient_evidence";
    let content = "Không tìm thấy đủ căn cứ để trả lời.";
    let result: RagGenerationResult | undefined;
    let budgetExceeded = false;
    try {
      let sources = await services.retrieve(ctx, question, now, undefined, {
        externalPublicOnly: true,
      });
      if (sources.some((source) => source.accessLevel !== "public"))
        throw new Error("unsafe source");
      if (sources.length) {
        let history = await getSafeHistory(ctx, conversationId, {
          pool: client,
        });
        sources = [...sources].sort((a, b) => b.score - a.score).slice(0, 6);
        const data = () => ({
          question,
          history,
          sources,
          maxOutputTokens: 1024,
        });
        for (;;) {
          const count = await services.generator.countTokens(data());
          if (!Number.isSafeInteger(count) || count < 0)
            throw new Error("invalid token count");
          if (count <= 7680) break;
          if (history.length) history = history.slice(2);
          else if (sources.length > 1) sources = sources.slice(0, -1);
          else {
            budgetExceeded = true;
            throw new Error("token budget");
          }
        }
        result = await services.generator.generate(data());
        if (
          !result ||
          ![
            "answered",
            "needs_clarification",
            "insufficient_evidence",
          ].includes(result.status) ||
          typeof result.content !== "string" ||
          !result.content.trim() ||
          Array.from(result.content).length > 12000 ||
          typeof result.modelId !== "string" ||
          !result.modelId ||
          !Number.isSafeInteger(result.inputTokens) ||
          result.inputTokens < 0 ||
          !Number.isSafeInteger(result.outputTokens) ||
          result.outputTokens < 0 ||
          !Array.isArray(result.citationChunkIds) ||
          new Set(result.citationChunkIds).size !==
            result.citationChunkIds.length ||
          result.citationChunkIds.some(
            (id) => !sources.some((s) => s.chunkId === id),
          ) ||
          (result.status === "answered"
            ? result.citationChunkIds.length < 1 ||
              result.citationChunkIds.length > 6
            : result.citationChunkIds.length !== 0)
        )
          throw new Error("invalid response");
        status = result.status;
        content = result.content;
      }
    } catch (error) {
      status =
        error instanceof GenerationError && error.code === "GENERATION_BLOCKED"
          ? "blocked"
          : "error";
      content =
        status === "blocked"
          ? "Yêu cầu đã bị bộ lọc an toàn từ chối."
          : "Không thể tạo câu trả lời lúc này.";
      result = undefined;
    }
    const finished = services.now();
    await client.query("BEGIN");
    const message = (
      await client.query<{ id: string }>(
        "INSERT INTO public.chat_messages (turn_id,conversation_id,role,status,content,model_id,config_key,input_tokens,output_tokens,error_code,created_at,latency_ms) VALUES ($1,$2,'assistant',$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
        [
          turn,
          conversationId,
          status,
          content,
          result?.modelId ?? null,
          result ? "gemini-b0" : null,
          result?.inputTokens ?? null,
          result?.outputTokens ?? null,
          status === "error" || status === "blocked"
            ? "GENERATION_FAILED"
            : null,
          finished,
          Math.min(
            2147483647,
            Math.max(0, Math.round(performance.now() - startedAt)),
          ),
        ],
      )
    ).rows[0].id;
    for (const [i, id] of (result?.citationChunkIds ?? []).entries())
      await client.query(
        "INSERT INTO public.chat_citations (message_id,ordinal,chunk_id) VALUES ($1,$2,$3)",
        [message, i + 1, id],
      );
    await client.query(
      "UPDATE public.chat_turns SET status=$2,finished_at=$3 WHERE id=$1",
      [turn, status === "error" ? "error" : "completed", finished],
    );
    await client.query(
      "UPDATE public.chat_conversations SET updated_at=GREATEST(updated_at,$2) WHERE id=$1",
      [conversationId, finished],
    );
    await client.query("COMMIT");
    if (budgetExceeded) throw new ChatError("INVALID_INPUT");
    const conversation = await getConversation(ctx, conversationId, {
      pool: client,
    });
    const answer = conversation.messages.find((m) => m.id === message);
    if (!answer) throw new ChatError("DEPENDENCY_UNAVAILABLE");
    return answer;
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error instanceof ChatError) throw error;
    throw new ChatError("DEPENDENCY_UNAVAILABLE");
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
    release();
  }
}
