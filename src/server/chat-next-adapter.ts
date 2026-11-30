import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { readAuthConfig, validCsrf } from "./auth-config.ts";
import { resolveSession } from "./identity-access.ts";
import { SESSION_COOKIE } from "./next-adapter.ts";
import { ChatError } from "./chat-errors.ts";
import {
  answerQuestion,
  createConversation,
  getConversation,
  listConversations,
} from "./rag-chat.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = { "Cache-Control": "private, no-store" };
class RequestError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("INVALID_REQUEST");
    this.status = status;
  }
}
function error(status: number, code: string) {
  return NextResponse.json(
    {
      error: { code, message: "Không thể xử lý yêu cầu." },
      requestId: randomUUID(),
    },
    { status, headers },
  );
}
function failure(cause: unknown) {
  if (cause instanceof RequestError)
    return error(
      cause.status,
      cause.status === 401
        ? "UNAUTHENTICATED"
        : cause.status === 403
          ? "FORBIDDEN"
          : "INVALID_REQUEST",
    );
  if (cause instanceof ChatError) {
    const statuses = {
      INVALID_INPUT: 422,
      NOT_FOUND: 404,
      FORBIDDEN: 403,
      CHAT_BUSY: 409,
      CHAT_CAPACITY: 429,
      DEPENDENCY_UNAVAILABLE: 503,
    } as const;
    return error(statuses[cause.code], cause.code);
  }
  return error(503, "DEPENDENCY_UNAVAILABLE");
}
async function auth(request: NextRequest, mutation = false) {
  const config = readAuthConfig();
  const ctx = await resolveSession(
    request.cookies.get(SESSION_COOKIE)?.value ?? "",
    new Date(),
  );
  if (!ctx) throw new RequestError(401);
  if (
    mutation &&
    (request.headers.get("origin") !== config.appUrl.origin ||
      !validCsrf(
        ctx.sessionBindingHash,
        request.headers.get("x-csrf-token") ?? "",
        config,
      ))
  )
    throw new RequestError(403);
  return ctx;
}
async function body(
  request: NextRequest,
  field: "title" | "content",
  optional: boolean,
): Promise<Record<string, string>> {
  if (
    !/^application\/json(?:\s*;|\s*$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    throw new RequestError(400);
  const length = request.headers.get("content-length");
  if (length && /^\d+$/.test(length) && Number(length) > 8192)
    throw new RequestError(413);
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > 8192) {
          await reader.cancel().catch(() => {});
          throw new RequestError(413);
        }
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  let raw: string;
  let parsed: unknown;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    parsed = JSON.parse(raw);
  } catch {
    throw new RequestError(400);
  }
  // A single-property object prevents JSON duplicate keys from being silently overwritten.
  if (
    !/^\s*\{\s*(?:"(?:[^"\\\u0000-\u001f]|\\.)*"\s*:\s*"(?:[^"\\\u0000-\u001f]|\\.)*")?\s*\}\s*$/.test(
      raw,
    )
  )
    throw new RequestError(400);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new RequestError(400);
  const entries = Object.entries(parsed);
  if (
    (!optional && entries.length !== 1) ||
    entries.length > 1 ||
    (entries.length === 1 &&
      (entries[0][0] !== field || typeof entries[0][1] !== "string"))
  )
    throw new ChatError("INVALID_INPUT");
  return parsed as Record<string, string>;
}
function json(data: unknown, requestId: string, status = 200) {
  return NextResponse.json({ data, requestId }, { status, headers });
}
export async function conversationsGet(request: NextRequest) {
  try {
    const ctx = await auth(request);
    const values = request.nextUrl.searchParams.getAll("cursor");
    if (values.length > 1 || (values.length === 1 && !values[0]))
      throw new RequestError(400);
    try {
      return json(await listConversations(ctx, values[0]), ctx.requestId);
    } catch (e) {
      if (e instanceof ChatError && e.code === "INVALID_INPUT")
        throw new RequestError(400);
      throw e;
    }
  } catch (e) {
    return failure(e);
  }
}
export async function conversationsPost(request: NextRequest) {
  try {
    const ctx = await auth(request, true);
    const input = await body(request, "title", true);
    return json(await createConversation(ctx, input), ctx.requestId, 201);
  } catch (e) {
    return failure(e);
  }
}
export async function conversationGet(request: NextRequest, id: string) {
  try {
    const ctx = await auth(request);
    if (!uuid.test(id)) throw new RequestError(400);
    return json(await getConversation(ctx, id), ctx.requestId);
  } catch (e) {
    return failure(e);
  }
}
export async function conversationMessagesPost(
  request: NextRequest,
  id: string,
) {
  try {
    const ctx = await auth(request, true);
    if (!uuid.test(id)) throw new RequestError(400);
    const input = await body(request, "content", false);
    return json(
      await answerQuestion(ctx, id, { content: input.content }),
      ctx.requestId,
      201,
    );
  } catch (e) {
    return failure(e);
  }
}
