import type { Pool } from "pg";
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

type Services = { pool: Pool };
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
