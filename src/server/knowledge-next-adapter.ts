import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { DocumentMediaType } from "../contracts/knowledge.ts";
import { readAuthConfig, validCsrf } from "./auth-config.ts";
import { resolveSession } from "./identity-access.ts";
import { createDocument, listDocumentVersions } from "./knowledge-base.ts";
import { SESSION_COOKIE } from "./next-adapter.ts";

const noStore = { "Cache-Control": "private, no-store" };
const MAX_MULTIPART_BYTES = 10 * 1024 * 1024 + 64 * 1024;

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
    const declaredLength = request.headers.get("content-length");
    if (
      declaredLength &&
      /^\d+$/.test(declaredLength) &&
      Number(declaredLength) > MAX_MULTIPART_BYTES
    )
      return error(413, "FILE_TOO_LARGE", "Tệp vượt quá giới hạn 10 MiB.");
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return error(400, "INVALID_REQUEST", "Biểu mẫu tải lên không hợp lệ.");
    }
    const text = (name: string) => {
      const value = form.get(name);
      if (typeof value !== "string") throw new Error("Invalid document");
      return value;
    };
    const file = form.get("file");
    if (!(file instanceof File)) throw new Error("Invalid document");
    const result = await createDocument(ctx, {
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
    });
    return json({ data: result, requestId: ctx.requestId }, 201);
  } catch (cause) {
    if (cause instanceof Error && cause.message === "Invalid document")
      return error(
        422,
        "INVALID_DOCUMENT",
        "Tài liệu hoặc metadata không hợp lệ.",
      );
    return unavailable();
  }
}
