import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type {
  DocumentMediaType,
  DocumentUploadInput,
} from "../contracts/knowledge.ts";
import { readAuthConfig, validCsrf } from "./auth-config.ts";
import { resolveSession } from "./identity-access.ts";
import {
  createDocument,
  listDocumentVersions,
  createDocumentVersion,
  indexDocumentVersion,
  publishDocumentVersion,
  revokeDocumentVersion,
  readSource,
} from "./knowledge-base.ts";
import { KnowledgeError } from "./knowledge-errors.ts";
import { SESSION_COOKIE } from "./next-adapter.ts";

const noStore = { "Cache-Control": "private, no-store" };
const MAX_MULTIPART_BYTES = 10 * 1024 * 1024 + 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class RequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function readBounded(
  request: NextRequest,
  limit: number,
): Promise<Uint8Array> {
  const tooLarge = () =>
    limit === MAX_MULTIPART_BYTES
      ? new RequestError(413, "FILE_TOO_LARGE", "Tệp vượt quá giới hạn 10 MiB.")
      : new RequestError(413, "INVALID_REQUEST", "Yêu cầu quá lớn.");
  const length = request.headers.get("content-length");
  if (length && /^\d+$/.test(length) && Number(length) > limit)
    throw tooLarge();
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}

async function uploadInput(
  request: NextRequest,
  strict: boolean,
): Promise<DocumentUploadInput> {
  const bytes = await readBounded(request, MAX_MULTIPART_BYTES);
  let form: FormData;
  try {
    form = await new Response(new Uint8Array(bytes).buffer, {
      headers: { "content-type": request.headers.get("content-type") ?? "" },
    }).formData();
  } catch {
    throw new RequestError(
      400,
      "INVALID_REQUEST",
      "Biểu mẫu tải lên không hợp lệ.",
    );
  }
  const fields = [
    "title",
    "sourceUrl",
    "accessLevel",
    "effectiveFrom",
    "effectiveTo",
    "file",
  ];
  if (
    strict &&
    [...form.keys()].some(
      (key) => !fields.includes(key) || form.getAll(key).length !== 1,
    )
  )
    throw new RequestError(
      422,
      "INVALID_DOCUMENT",
      "Tài liệu hoặc metadata không hợp lệ.",
    );
  const text = (name: string) => {
    const value = form.get(name);
    if (typeof value !== "string") throw new Error("Invalid document");
    return value;
  };
  const file = form.get("file");
  if (!(file instanceof File)) throw new Error("Invalid document");
  if (file.size > 10 * 1024 * 1024 && !strict)
    throw new Error("Invalid document");
  if (file.size > 10 * 1024 * 1024)
    throw new RequestError(
      413,
      "FILE_TOO_LARGE",
      "Tệp vượt quá giới hạn 10 MiB.",
    );
  return {
    title: text("title"),
    sourceUrl: text("sourceUrl"),
    accessLevel: text("accessLevel") as "public" | "staff",
    effectiveFrom: text("effectiveFrom") || null,
    effectiveTo: text("effectiveTo") || null,
    file: {
      name: file.name,
      mediaType: file.type as DocumentMediaType,
      bytes: new Uint8Array(await file.arrayBuffer()),
    },
  };
}

function knowledgeFailure(cause: unknown) {
  if (cause instanceof RequestError)
    return error(cause.status, cause.code, cause.message);
  if (cause instanceof Error && cause.message === "Invalid document")
    return error(
      422,
      "INVALID_DOCUMENT",
      "Tài liệu hoặc metadata không hợp lệ.",
    );
  if (cause instanceof KnowledgeError) {
    const statuses = {
      INVALID_DOCUMENT: 422,
      INVALID_QUERY: 422,
      FORBIDDEN: 403,
      NOT_FOUND: 404,
      INVALID_STATE: 409,
      REVISION_CONFLICT: 409,
      INDEX_BUSY: 409,
      INDEX_CAPACITY: 429,
      DEPENDENCY_UNAVAILABLE: 503,
      SOURCE_INTEGRITY: 409,
    } as const;
    return error(
      statuses[cause.code],
      cause.code,
      "Không thể thực hiện yêu cầu với tài liệu.",
    );
  }
  return error(
    503,
    "KNOWLEDGE_UNAVAILABLE",
    "Chưa thể xử lý tài liệu. Vui lòng thử lại sau.",
  );
}

async function mutation(
  request: NextRequest,
  id: string,
  action: (
    ctx: NonNullable<Awaited<ReturnType<typeof authenticate>>["ctx"]>,
  ) => Promise<unknown>,
  status = 200,
) {
  try {
    const { ctx, config } = await authenticate(request);
    if (!ctx)
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    if (
      ctx.actor.role !== "staff" ||
      request.headers.get("origin") !== config.appUrl.origin ||
      !validCsrf(
        ctx.sessionBindingHash,
        request.headers.get("x-csrf-token") ?? "",
        config,
      )
    )
      return forbidden();
    if (!UUID.test(id))
      return error(400, "INVALID_REQUEST", "Mã tài liệu không hợp lệ.");
    return json({ data: await action(ctx), requestId: ctx.requestId }, status);
  } catch (cause) {
    return knowledgeFailure(cause);
  }
}

export function documentVersionsPost(request: NextRequest, id: string) {
  return mutation(
    request,
    id,
    async (ctx) =>
      createDocumentVersion(ctx, id, await uploadInput(request, true)),
    201,
  );
}
export function documentIndexingPost(request: NextRequest, id: string) {
  return mutation(request, id, async (ctx) => {
    const body = await readBounded(request, 1024);
    if (body.length)
      throw new RequestError(400, "INVALID_REQUEST", "Yêu cầu không hợp lệ.");
    return indexDocumentVersion(ctx, id);
  });
}
async function revision(request: NextRequest): Promise<number> {
  if (
    !/^application\/json(?:\s*;|\s*$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    throw new RequestError(400, "INVALID_REQUEST", "Yêu cầu không hợp lệ.");
  const bytes = await readBounded(request, 1024);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new RequestError(400, "INVALID_REQUEST", "Yêu cầu không hợp lệ.");
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    !("expectedRevision" in body) ||
    !Number.isSafeInteger(body.expectedRevision) ||
    (body.expectedRevision as number) < 0
  )
    throw new RequestError(
      422,
      "INVALID_DOCUMENT",
      "Dữ liệu yêu cầu không hợp lệ.",
    );
  return body.expectedRevision as number;
}
export function documentPublicationsPost(request: NextRequest, id: string) {
  return mutation(request, id, async (ctx) =>
    publishDocumentVersion(ctx, id, await revision(request)),
  );
}
export function documentRevocationsPost(request: NextRequest, id: string) {
  return mutation(request, id, async (ctx) =>
    revokeDocumentVersion(ctx, id, await revision(request)),
  );
}

export async function sourceGet(request: NextRequest, id: string) {
  try {
    const { ctx } = await authenticate(request);
    if (!ctx)
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    if (!UUID.test(id))
      return error(400, "INVALID_REQUEST", "Mã tài liệu không hợp lệ.");
    const params = request.nextUrl.searchParams;
    const pages = params.getAll("page");
    if (
      pages.length > 1 ||
      (pages.length === 1 &&
        (!/^[1-9]\d*$/.test(pages[0]) ||
          !Number.isSafeInteger(Number(pages[0]))))
    )
      return error(400, "INVALID_REQUEST", "Trang tài liệu không hợp lệ.");
    const source = await readSource(
      ctx,
      id,
      pages.length ? Number(pages[0]) : undefined,
    );
    const extension = source.mediaType === "application/pdf" ? ".pdf" : ".txt";
    const safe =
      Array.from(
        source.title
          .normalize("NFC")
          .replace(/[\u0000-\u001f\u007f/\\"<>:|?*]/g, " ")
          .replace(/\s+/gu, " ")
          .trim()
          .replace(/^\.+|\.+$/g, ""),
      )
        .slice(0, 100)
        .join("")
        .trim() || "tai-lieu";
    const fallback =
      safe
        .normalize("NFKD")
        .replace(/[^\x20-\x7e]/g, "")
        .replace(/[^a-zA-Z0-9 _-]/g, " ")
        .replace(/\s+/g, " ")
        .trim() || "tai-lieu";
    const encoded = encodeURIComponent(safe + extension).replace(
      /['()*]/g,
      (value) => `%${value.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return new Response(new Uint8Array(source.bytes).buffer, {
      headers: {
        ...noStore,
        "Content-Type": source.mediaType,
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": "sandbox",
        "Content-Disposition": `inline; filename="${fallback}${extension}"; filename*=UTF-8''${encoded}`,
      },
    });
  } catch (cause) {
    return knowledgeFailure(cause);
  }
}

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: noStore });
}

function error(status: number, code: string, message: string) {
  return json({ error: { code, message }, requestId: randomUUID() }, status);
}

async function authenticate(request: NextRequest) {
  const config = readAuthConfig();
  const ctx = await resolveSession(
    request.cookies.get(SESSION_COOKIE)?.value ?? "",
    new Date(),
  );
  return { config, ctx };
}

function forbidden() {
  return error(403, "FORBIDDEN", "Bạn không có quyền quản lý tài liệu.");
}

function unavailable() {
  return error(
    503,
    "DOCUMENTS_UNAVAILABLE",
    "Chưa thể xử lý tài liệu. Vui lòng thử lại sau.",
  );
}

export async function documentsGet(request: NextRequest) {
  try {
    const { ctx } = await authenticate(request);
    if (!ctx)
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    if (ctx.actor.role !== "staff") return forbidden();
    const versions = await listDocumentVersions(ctx);
    return json({ data: versions, requestId: ctx.requestId });
  } catch {
    return unavailable();
  }
}

export async function documentsPost(request: NextRequest) {
  try {
    const { config, ctx } = await authenticate(request);
    if (!ctx)
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    if (ctx.actor.role !== "staff") return forbidden();
    if (
      request.headers.get("origin") !== config.appUrl.origin ||
      !validCsrf(
        ctx.sessionBindingHash,
        request.headers.get("x-csrf-token") ?? "",
        config,
      )
    )
      return forbidden();
    const result = await createDocument(ctx, await uploadInput(request, false));
    return json({ data: result, requestId: ctx.requestId }, 201);
  } catch (cause) {
    if (cause instanceof RequestError)
      return error(cause.status, cause.code, cause.message);
    if (cause instanceof Error && cause.message === "Invalid document")
      return error(
        422,
        "INVALID_DOCUMENT",
        "Tài liệu hoặc metadata không hợp lệ.",
      );
    return unavailable();
  }
}
