import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { RequestContext } from "../contracts/identity.ts";
import { TESTGEN_LIMITS } from "../contracts/test-generation.ts";
import {
  TestGenerationError,
  type TestGenerationDeps,
  type TestGenerationErrorCode,
} from "../modules/test-generation/public.ts";
import {
  readAuthConfig,
  touchSessionNonBlocking,
  validCsrf,
  verifySessionReadOnly,
} from "./composition/identity.ts";
import {
  createRun,
  deleteCase,
  deleteRun,
  editCase,
  exportWorkbook,
  getRun,
  listRuns,
  planRun,
  retryFailed,
  runStep,
  saveReview,
  startExtraction,
  startGeneration,
  supplementRules,
} from "./composition/test-generation.ts";
import { inspectJsonStructure } from "./json-request.ts";
import { SESSION_COOKIE } from "./next-adapter.ts";

const NO_STORE = { "Cache-Control": "private, no-store" };
/** Both files plus the multipart envelope. */
const MAX_UPLOAD =
  TESTGEN_LIMITS.sourceBytes + TESTGEN_LIMITS.rulesBytes + 64 * 1024;
const MAX_JSON = 512 * 1024;

const STATUS: Record<TestGenerationErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_INPUT: 422,
  INVALID_RULES: 422,
  UNSUPPORTED_FILE: 422,
  SOURCE_TOO_LONG: 422,
  FILE_TOO_LARGE: 413,
  REVISION_CONFLICT: 409,
  INVALID_STATE: 409,
  CALL_LIMIT: 429,
  DAILY_LIMIT: 429,
  CAPACITY: 429,
  DEPENDENCY_UNAVAILABLE: 503,
};
const MESSAGES: Partial<Record<TestGenerationErrorCode, string>> = {
  UNAUTHENTICATED: "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
  FORBIDDEN: "Chức năng này dành cho giáo viên và cán bộ.",
  NOT_FOUND: "Không tìm thấy lượt chạy.",
  REVISION_CONFLICT: "Dữ liệu vừa thay đổi ở nơi khác. Hãy tải lại trang.",
  INVALID_STATE: "Lượt chạy không còn ở bước này. Hãy tải lại trang.",
  DEPENDENCY_UNAVAILABLE: "Hệ thống tạm thời chưa phục vụ được.",
};

function failure(code: TestGenerationErrorCode, message?: string) {
  return NextResponse.json(
    {
      error: {
        code,
        message:
          message && message !== code
            ? message
            : (MESSAGES[code] ?? "Không thể xử lý yêu cầu."),
      },
      requestId: randomUUID(),
    },
    { status: STATUS[code], headers: NO_STORE },
  );
}

async function handle(
  request: NextRequest,
  mutation: boolean,
  work: (ctx: RequestContext) => Promise<unknown>,
  status = 200,
): Promise<NextResponse> {
  const respond = async (ctx: RequestContext) => {
    const data = await work(ctx);
    return data instanceof NextResponse
      ? data
      : NextResponse.json(
          { data, requestId: ctx.requestId },
          { status, headers: NO_STORE },
        );
  };
  try {
    const config = readAuthConfig();
    const ctx = await verifySessionReadOnly(
      request.cookies.get(SESSION_COOKIE)?.value ?? "",
      new Date(),
    );
    if (!ctx) return failure("UNAUTHENTICATED");
    if (ctx.actor.role !== "teacher" && ctx.actor.role !== "staff")
      return failure("FORBIDDEN");
    if (
      mutation &&
      (request.headers.get("origin") !== config.appUrl.origin ||
        !validCsrf(
          ctx.sessionBindingHash,
          request.headers.get("x-csrf-token") ?? "",
          config,
        ))
    )
      return failure("FORBIDDEN", "Không thể xác thực yêu cầu.");
    await touchSessionNonBlocking(ctx.sessionBindingHash, ctx.now);
    return await respond(ctx);
  } catch (error) {
    if (error instanceof TestGenerationError)
      return failure(error.code, error.message);
    return failure("DEPENDENCY_UNAVAILABLE");
  }
}

/** Stops reading as soon as the limit is passed. */
async function readBounded(
  request: NextRequest,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = () =>
    new TestGenerationError("FILE_TOO_LARGE", "Dữ liệu gửi lên quá lớn.");
  if (Number(request.headers.get("content-length")) > limit) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

const invalid = (message = "Yêu cầu không hợp lệ.") =>
  new TestGenerationError("INVALID_INPUT", message);

async function readUpload(request: NextRequest) {
  const type = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/i.test(type)) throw invalid();
  const bytes = await readBounded(request, MAX_UPLOAD);
  let form: FormData;
  try {
    form = await new Response(bytes, {
      headers: { "content-type": type },
    }).formData();
  } catch {
    throw invalid("Biểu mẫu tải lên không hợp lệ.");
  }
  const keys = [...form.keys()].sort();
  const source = form.get("source");
  const rules = form.get("rules");
  if (
    keys.join() !== "rules,source" ||
    !(source instanceof File) ||
    !(rules instanceof File)
  )
    throw invalid("Cần đúng một file nguồn và một file rules.");
  const open = async (file: File) => ({
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
  return { source: await open(source), rules: await open(rules) };
}

/** A strict object with exactly these keys, plus any of the optional ones. */
async function readJson(
  request: NextRequest,
  keys: readonly string[],
  optional: readonly string[] = [],
): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? ""))
    throw invalid();
  const bytes = await readBounded(request, MAX_JSON);
  let value: unknown;
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const shape = inspectJsonStructure(raw, 8);
    if (!shape.valid || shape.hasDuplicateKeys || shape.depthExceeded)
      throw invalid();
    value = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (
    !isObject(value) ||
    Object.keys(value)
      .filter((key) => !optional.includes(key))
      .sort()
      .join() !== keys.join()
  )
    throw invalid();
  return value;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw invalid();
  return value as number;
}

type Services = Partial<TestGenerationDeps>;

export const runsGet = (request: NextRequest, services?: Services) =>
  handle(request, false, (ctx) => listRuns(ctx, services));

export const runsPost = (request: NextRequest, services?: Services) =>
  handle(
    request,
    true,
    async (ctx) => createRun(ctx, await readUpload(request), services),
    201,
  );

export const runGet = (request: NextRequest, id: string, services?: Services) =>
  handle(request, false, (ctx) => getRun(ctx, id, services));

export const runDelete = (
  request: NextRequest,
  id: string,
  services?: Services,
) =>
  handle(request, true, async (ctx) => {
    await deleteRun(ctx, id, services);
    return { deleted: true };
  });

function reviewItem(item: unknown) {
  if (
    !isObject(item) ||
    Object.keys(item).sort().join() !== "code,module,selected,statement" ||
    typeof item.code !== "string" ||
    typeof item.module !== "string" ||
    typeof item.statement !== "string" ||
    typeof item.selected !== "boolean"
  )
    throw invalid();
  return {
    code: item.code,
    module: item.module,
    statement: item.statement,
    selected: item.selected,
  };
}

function refList(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((ref) => typeof ref === "string"))
    throw invalid();
  return value;
}

export const planPost = (
  request: NextRequest,
  id: string,
  services?: Services,
) =>
  handle(request, true, async (ctx) => {
    const body = await readJson(request, ["items", "segmentRefs"]);
    if (!Array.isArray(body.items)) throw invalid();
    return planRun(
      ctx,
      id,
      {
        segmentRefs: refList(body.segmentRefs),
        items: body.items.map(reviewItem),
      },
      services,
    );
  });

export const extractionPost = (
  request: NextRequest,
  id: string,
  services?: Services,
) =>
  handle(request, true, async (ctx) => {
    // A page opened before a PDF needed a tick sends no pdfReviewed.
    const body = await readJson(
      request,
      ["expectedRevision", "segmentRefs"],
      ["pdfReviewed"],
    );
    if (![undefined, true, false].includes(body.pdfReviewed as boolean))
      throw invalid();
    return startExtraction(
      ctx,
      id,
      {
        expectedRevision: revision(body.expectedRevision),
        segmentRefs: refList(body.segmentRefs),
        pdfReviewed: body.pdfReviewed === true,
      },
      services,
    );
  });

export const stepPost = (
  request: NextRequest,
  id: string,
  services?: Services,
) => handle(request, true, (ctx) => runStep(ctx, id, services));

export const requirementsPatch = (
  request: NextRequest,
  id: string,
  services?: Services,
) =>
  handle(request, true, async (ctx) => {
    const body = await readJson(request, ["expectedRevision", "items"]);
    if (!Array.isArray(body.items)) throw invalid();
    const items = body.items.map(reviewItem);
    return saveReview(
      ctx,
      id,
      { expectedRevision: revision(body.expectedRevision), items },
      services,
    );
  });

export const generationPost = (
  request: NextRequest,
  id: string,
  services?: Services,
) =>
  handle(request, true, async (ctx) => {
    const body = await readJson(request, ["expectedRevision"]);
    return startGeneration(
      ctx,
      id,
      { expectedRevision: revision(body.expectedRevision) },
      services,
    );
  });

export const retriesPost = (
  request: NextRequest,
  id: string,
  services?: Services,
) =>
  handle(request, true, async (ctx) => {
    const body = await readJson(request, ["expectedRevision"]);
    return retryFailed(
      ctx,
      id,
      { expectedRevision: revision(body.expectedRevision) },
      services,
    );
  });

export const supplementPost = (
  request: NextRequest,
  id: string,
  services?: Services,
) =>
  handle(request, true, async (ctx) => {
    const body = await readJson(request, ["expectedRevision"]);
    return supplementRules(
      ctx,
      id,
      { expectedRevision: revision(body.expectedRevision) },
      services,
    );
  });

type CaseText =
  "expected" | "note" | "preconditions" | "technique" | "testData" | "title";

export const casePatch = (
  request: NextRequest,
  id: string,
  caseId: string,
  services?: Services,
) =>
  handle(request, true, async (ctx) => {
    const body = await readJson(request, [
      "expected",
      "expectedRevision",
      "note",
      "preconditions",
      "steps",
      "technique",
      "testData",
      "title",
    ]);
    const text = (key: CaseText) => {
      const value = body[key];
      if (typeof value !== "string") throw invalid();
      return value;
    };
    return editCase(
      ctx,
      id,
      caseId,
      {
        expectedRevision: revision(body.expectedRevision),
        fields: {
          title: text("title"),
          preconditions: text("preconditions"),
          steps: refList(body.steps),
          testData: text("testData"),
          expected: text("expected"),
          note: text("note"),
          technique: text("technique"),
        },
      },
      services,
    );
  });

export const caseDelete = (
  request: NextRequest,
  id: string,
  caseId: string,
  services?: Services,
) =>
  handle(request, true, async (ctx) => {
    const body = await readJson(request, ["expectedRevision"]);
    return deleteCase(
      ctx,
      id,
      caseId,
      { expectedRevision: revision(body.expectedRevision) },
      services,
    );
  });

export const exportGet = (
  request: NextRequest,
  id: string,
  services?: Services,
) =>
  handle(request, false, async (ctx) => {
    const { fileName, bytes } = await exportWorkbook(ctx, id, services);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        ...NO_STORE,
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
