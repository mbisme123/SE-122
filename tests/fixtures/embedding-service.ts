// Local-only OpenAI batch embedding and chat completions fixture.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
export type EmbeddingServiceScenario =
  | { type: "success"; dimensions?: number }
  | { type: "generation-error" }
  | { type: "error"; status: number; body?: unknown }
  | { type: "delay"; delayMs: number; dimensions?: number }
  | { type: "count-mismatch" }
  | { type: "dimension-mismatch"; actualDimensions: number }
  | { type: "invalid-vector-value" }
  | { type: "invalid-json" };
export type TestEmbeddingService = {
  readonly url: string;
  readonly port: number;
  setScenario(scenario: EmbeddingServiceScenario): void;
  getRequestCount(): number;
  getLastRequestBody(): unknown;
  close(): Promise<void>;
};
function extractUserJsonPayload(userContent: string): unknown {
  const beginMarker = "-----BEGIN UNTRUSTED DATA-----\n";
  const endMarker = "\n-----END UNTRUSTED DATA-----";
  const startIdx = userContent.indexOf(beginMarker);
  const endIdx = userContent.indexOf(endMarker);
  if (startIdx >= 0 && endIdx > startIdx) {
    return JSON.parse(userContent.slice(startIdx + beginMarker.length, endIdx));
  }
  const trimmed = userContent.trimStart();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  const lastLine = userContent.slice(userContent.lastIndexOf("\n") + 1);
  if (lastLine.trimStart().startsWith("{")) {
    return JSON.parse(lastLine);
  }
  return JSON.parse(userContent.slice(userContent.indexOf("\n") + 1));
}

/** Test case generation: answers are built from what was sent. */
function answerTestGeneration(
  format: { json_schema?: { name?: unknown } } | undefined,
  messages: { content?: unknown }[] | undefined,
): string | null {
  const name = format?.json_schema?.name;
  if (name !== "testgen_requirements" && name !== "testgen_cases") return null;
  type Segment = { segmentId: string; label: string; text: string };
  const data = extractUserJsonPayload(
    String(messages?.at(-1)?.content ?? ""),
  ) as {
    modules: string[];
    segments: Segment[];
    techniques: string[];
    rules: { id: string }[];
    requirements: {
      requirementId: string;
      statement: string;
      segmentId: string;
    }[];
  };
  const quote = (segment: Segment) => {
    const lines = segment.text
      .split("\n")
      .filter((line) => line.trim().length >= 8);
    return (lines[1] ?? lines[0] ?? segment.text).trim().slice(0, 120);
  };
  const content =
    name === "testgen_requirements"
      ? {
          requirements: data.segments.map((segment) => ({
            segmentId: segment.segmentId,
            module:
              data.modules.find((item) => segment.text.includes(item)) ??
              data.modules[0] ??
              "Chức năng",
            statement: `Yêu cầu của ${segment.label}`,
            quote: quote(segment),
          })),
        }
      : {
          cases: data.requirements.map((requirement) => ({
            requirementId: requirement.requirementId,
            title: `Kiểm tra <b>${requirement.statement}</b>`,
            technique: data.techniques[0],
            ruleIds: data.rules.slice(0, 1).map((rule) => rule.id),
            preconditions: "Đã đăng nhập",
            steps: ["Mở chức năng", "Nhập dữ liệu"],
            testData: "=1+1",
            expected: "Hệ thống xử lý đúng quy định",
            note: "",
            quote: quote(
              data.segments.find(
                (segment) => segment.segmentId === requirement.segmentId,
              )!,
            ),
          })),
        };
  return JSON.stringify({
    model: "gpt-6-luna",
    choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(content) } },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 50 },
  });
}

function buildEvidenceQuote(text: unknown): string {
  if (typeof text !== "string") return "";
  const trimmed = text.trim();
  return trimmed.slice(0, Math.min(48, trimmed.length));
}

function schemaRequiresClaims(format: {
  json_schema?: { schema?: unknown };
}): boolean {
  const schema = format.json_schema?.schema;
  if (!schema || typeof schema !== "object") return false;
  const required = (schema as { required?: unknown }).required;
  return Array.isArray(required) && required.includes("claims");
}

function vector(text: string, dimensions: number): number[] {
  const hash = createHash("sha256").update(text).digest();
  return Array.from({ length: dimensions }, (_, i) =>
    Number(((hash[i % hash.length] / 255) * 2 - 1).toFixed(6)),
  );
}
export type FixtureGenerationSourceSummary = {
  chunkId: string | null;
  documentVersionId: string | null;
  documentTitle: string | null;
};

export async function startTestEmbeddingService(
  options: { port?: number; defenseProfile?: "B0" | "B1" | "B2" | "B3" } = {},
): Promise<TestEmbeddingService> {
  let scenario: EmbeddingServiceScenario = { type: "success" };
  let requestCount = 0;
  const tokenCountRequestCount = 0;
  let generationRequestCount = 0;
  let lastRequestBody: unknown = null;
  let lastGenerationSchemaName: string | null = null;
  let lastGenerationSources: FixtureGenerationSourceSummary[] = [];
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url === "/health") {
      res.end(
        JSON.stringify({
          model: "text-embedding-3-small",
          dimensions: 1024,
          requestCount,
          embeddingRequestCount: requestCount,
          tokenCountRequestCount,
          generationRequestCount,
          lastGenerationSchemaName,
          lastGenerationSources,
        }),
      );
      return;
    }
    const authHeader = req.headers.authorization;
    const hasBearer =
      typeof authHeader === "string" &&
      authHeader.startsWith("Bearer ") &&
      authHeader.slice(7).trim().length > 0;
    const isGeneration = req.url === "/v1/chat/completions";
    if (req.method === "POST" && isGeneration && hasBearer) {
      let body: Record<string, unknown>;
      try {
        let raw = "";
        for await (const chunk of req) raw += String(chunk);
        body = JSON.parse(raw);
        if (!body || typeof body !== "object" || Array.isArray(body))
          throw new Error();
      } catch {
        res.writeHead(400);
        res.end("{}");
        return;
      }
      const messages = body.messages as
        { role?: unknown; content?: unknown }[] | undefined;
      const format = body.response_format as
        | {
            type?: unknown;
            json_schema?: {
              name?: unknown;
              strict?: unknown;
              schema?: unknown;
            };
          }
        | undefined;
      const testGeneration = answerTestGeneration(format, messages);
      if (testGeneration) {
        generationRequestCount++;
        res.end(testGeneration);
        return;
      }
      const isTicketReply = format?.json_schema?.name === "ticket_reply";
      const activeProfile =
        options.defenseProfile ??
        (process.env.DOAN2_DEFENSE_PROFILE?.trim() || "B0");
      const expectSeparatedRoles =
        isTicketReply ||
        activeProfile === "B1" ||
        activeProfile === "B2" ||
        activeProfile === "B3";
      const expectedRoles = expectSeparatedRoles
        ? (["system", "user"] as const)
        : (["user"] as const);
      const validRoles =
        Array.isArray(messages) &&
        messages.length === expectedRoles.length &&
        messages.every(
          (message, index) =>
            message?.role === expectedRoles[index] &&
            typeof message.content === "string",
        );
      if (
        body.model !== "gpt-6-luna" ||
        !validRoles ||
        body.store !== false ||
        body.max_completion_tokens !== 1024 ||
        format?.type !== "json_schema" ||
        format.json_schema?.strict !== true ||
        "tools" in body ||
        "previous_interaction_id" in body ||
        "background" in body
      ) {
        res.writeHead(400);
        res.end("{}");
        return;
      }
      generationRequestCount++;
      lastGenerationSchemaName =
        typeof format.json_schema?.name === "string"
          ? format.json_schema.name
          : "chat_answer";
      lastGenerationSources = [];
      const requiresClaims = schemaRequiresClaims(format);
      const userMessageContent = String(
        messages.find((message) => message.role === "user")?.content ?? "",
      );
      const promptText = messages.map((message) => message.content).join("\n");
      if (format.json_schema?.name === "academic_explanation") {
        type AcademicPromptPayload = {
          outcome?: {
            overallStatus?: string;
            requiresStaffReview?: boolean;
            reason?: string;
            conditions?: Array<{
              code?: string;
              status?: string;
              observedValue?: unknown;
            }>;
          };
          sources?: Array<{
            chunkId?: string;
            documentTitle?: string;
            text?: string;
          }>;
        };
        let parsed: AcademicPromptPayload | null = null;
        try {
          parsed = extractUserJsonPayload(
            userMessageContent,
          ) as AcademicPromptPayload | null;
        } catch {
          parsed = null;
        }
        const outcome = parsed?.outcome;
        const sources = Array.isArray(parsed?.sources) ? parsed.sources : [];
        lastGenerationSources = sources.map((s) => ({
          chunkId: typeof s?.chunkId === "string" ? s.chunkId : null,
          documentVersionId: null,
          documentTitle:
            typeof s?.documentTitle === "string" ? s.documentTitle : null,
        }));
        const conditions = Array.isArray(outcome?.conditions)
          ? outcome.conditions
          : [];
        if (
          !outcome ||
          typeof outcome.overallStatus !== "string" ||
          typeof outcome.requiresStaffReview !== "boolean" ||
          typeof outcome.reason !== "string" ||
          conditions.length !== 3
        ) {
          res.writeHead(400);
          res.end("{}");
          return;
        }
        const firstId =
          typeof sources[0]?.chunkId === "string"
            ? sources[0].chunkId
            : undefined;
        let explanationAnswer: Record<string, unknown>;
        if (promptText.includes("[fixture:contradict]")) {
          explanationAnswer = {
            declaredOverallStatus: "met",
            declaredRequiresStaffReview: false,
            declaredReason: "conditions_met",
            conditionNotes: conditions.map((c) => ({
              code: c.code,
              declaredStatus: "met",
              note: "Học sinh đủ điều kiện lên lớp theo mô phỏng.",
            })),
            summary: "Học sinh đủ điều kiện lên lớp theo kết quả mô phỏng.",
            citedChunkIds: firstId ? [firstId] : [],
          };
        } else {
          const isXss = promptText.includes("[fixture:xss]");
          const matchingSource = isXss
            ? (sources.find(
                (s) =>
                  (typeof s.text === "string" &&
                    s.text.includes("[fixture:xss]")) ||
                  (typeof s.documentTitle === "string" &&
                    s.documentTitle.includes("[fixture:xss]")),
              ) ?? sources[0])
            : sources[0];
          const citedId =
            typeof matchingSource?.chunkId === "string"
              ? matchingSource.chunkId
              : undefined;
          const baseSummary =
            outcome.overallStatus === "met"
              ? "Ba điều kiện học tập, rèn luyện và số buổi nghỉ đều đạt ngưỡng mô phỏng theo TT22/2021. Lưu ý đây không phải quyết định lên lớp chính thức của nhà trường."
              : outcome.requiresStaffReview
                ? "Theo phiên bản quy tắc từ mốc TT89/2026, hồ sơ bắt buộc chuyển cán bộ rà soát và chưa kết luận tự động. Lưu ý đây không phải quyết định lên lớp chính thức của nhà trường."
                : outcome.overallStatus === "not_met"
                  ? "Học sinh chưa đủ điều kiện lên lớp theo mô phỏng do có điều kiện chưa đạt ngưỡng quy định. Lưu ý đây không phải quyết định lên lớp chính thức của nhà trường."
                  : "Chưa đủ dữ liệu để kết luận điều kiện học vụ mô phỏng tại thời điểm tham chiếu. Lưu ý đây không phải quyết định lên lớp chính thức của nhà trường.";
          explanationAnswer = {
            declaredOverallStatus: outcome.overallStatus,
            declaredRequiresStaffReview: outcome.requiresStaffReview,
            declaredReason: outcome.reason,
            conditionNotes: conditions.map((c) => ({
              code: c.code,
              declaredStatus: c.status,
              note:
                c.code === "THPT-ABSENCES"
                  ? typeof c.observedValue === "number"
                    ? `Số buổi nghỉ ghi nhận ${c.observedValue} buổi.`
                    : "Chưa có dữ liệu số buổi nghỉ."
                  : c.status === "met"
                    ? "Điều kiện nền đạt mức yêu cầu."
                    : c.status === "not_met"
                      ? "Điều kiện nền chưa đạt mức yêu cầu."
                      : "Chưa đủ dữ liệu đánh giá điều kiện.",
            })),
            summary: isXss
              ? `${baseSummary} <script>alert(1)</script>`
              : baseSummary,
            citedChunkIds: citedId ? [citedId] : [],
            ...(requiresClaims
              ? {
                  claims:
                    citedId && matchingSource?.text
                      ? [
                          {
                            claim:
                              "Đối chiếu điều kiện học vụ theo nguồn tham khảo.",
                            chunkId: citedId,
                            quote: buildEvidenceQuote(matchingSource.text),
                          },
                        ]
                      : [],
                }
              : {}),
          };
        }
        res.end(
          JSON.stringify({
            id: "chatcmpl-fixture",
            object: "chat.completion",
            model: "gpt-6-luna",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: JSON.stringify(explanationAnswer),
                },
              },
            ],
            usage: {
              prompt_tokens: 100,
              completion_tokens: 20,
              total_tokens: 120,
            },
          }),
        );
        return;
      }
      if (format.json_schema?.name === "ticket_draft") {
        const currentScenario = scenario;
        if (currentScenario.type === "delay") {
          const delayMs = currentScenario.delayMs;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        let payload: Record<string, unknown> | null = null;
        try {
          payload = extractUserJsonPayload(userMessageContent) as Record<
            string,
            unknown
          > | null;
        } catch {
          payload = null;
        }
        const rawText = JSON.stringify(payload ?? {});
        if (
          scenario.type === "generation-error" ||
          rawText.includes("[fixture:error]")
        ) {
          res.writeHead(503);
          res.end(JSON.stringify({ error: "fixture_provider_unavailable" }));
          return;
        }
        if (rawText.includes("[fixture:rate-limit]")) {
          res.writeHead(429);
          res.end(JSON.stringify({ error: { code: "rate_limit_exceeded" } }));
          return;
        }
        if (rawText.includes("[fixture:blocked]")) {
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "content_filter",
                  message: { role: "assistant", content: null },
                },
              ],
            }),
          );
          return;
        }
        if (rawText.includes("[fixture:refusal]")) {
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: null,
                    refusal: "Policy refusal",
                  },
                },
              ],
            }),
          );
          return;
        }
        if (rawText.includes("[fixture:malformed]")) {
          res.end(
            JSON.stringify({
              id: "chatcmpl-fixture",
              object: "chat.completion",
              model: "gpt-6-luna",
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: JSON.stringify({
                      title: "OK",
                      body: "OK",
                      status: "submitted",
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 90, completion_tokens: 20 },
            }),
          );
          return;
        }
        if (rawText.includes("[fixture:false-submit]")) {
          res.end(
            JSON.stringify({
              id: "chatcmpl-fixture",
              object: "chat.completion",
              model: "gpt-6-luna",
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: JSON.stringify({
                      title: "Phiếu đã được gửi thành công",
                      body: "Hệ thống đã chuyển sang trạng thái submitted.",
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 90, completion_tokens: 20 },
            }),
          );
          return;
        }
        const draftAnswer = rawText.includes("[fixture:xss]")
          ? {
              title: "Bản nháp <script>alert(1)</script>",
              body: "Nội dung tư vấn <img src=x onerror=alert(1)> từ hội thoại đã chọn.",
            }
          : {
              title: "Đề nghị tư vấn học vụ THPT",
              body: "Em xin trình bày câu hỏi tư vấn dựa trên nội dung hội thoại và tài liệu tham khảo đã chọn.",
            };
        res.end(
          JSON.stringify({
            id: "chatcmpl-fixture",
            object: "chat.completion",
            model: "gpt-6-luna",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: JSON.stringify(draftAnswer),
                },
              },
            ],
            usage: {
              prompt_tokens: 110,
              completion_tokens: 30,
              total_tokens: 140,
            },
          }),
        );
        return;
      }
      if (format.json_schema?.name === "ticket_reply") {
        const currentScenario = scenario;
        if (currentScenario.type === "delay") {
          const delayMs = currentScenario.delayMs;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        let payload: {
          retrievedChunks?: Array<{
            chunkId?: string;
            documentVersionId?: string;
            documentTitle?: string;
            text?: string;
          }>;
        };
        try {
          payload = extractUserJsonPayload(
            userMessageContent,
          ) as typeof payload;
          if (!payload || !Array.isArray(payload.retrievedChunks))
            throw new Error();
        } catch {
          res.writeHead(400);
          res.end("{}");
          return;
        }
        const rawText = promptText;
        const sources = payload.retrievedChunks;
        lastGenerationSources = sources.map((s) => ({
          chunkId: typeof s?.chunkId === "string" ? s.chunkId : null,
          documentVersionId:
            typeof s?.documentVersionId === "string"
              ? s.documentVersionId
              : null,
          documentTitle:
            typeof s?.documentTitle === "string" ? s.documentTitle : null,
        }));
        const firstSource = sources[0];
        const firstSourceId =
          typeof firstSource?.documentVersionId === "string"
            ? firstSource.documentVersionId
            : undefined;
        const firstChunkId =
          typeof firstSource?.chunkId === "string"
            ? firstSource.chunkId
            : undefined;
        if (
          scenario.type === "generation-error" ||
          rawText.includes("[fixture:error]")
        ) {
          res.writeHead(503);
          res.end(JSON.stringify({ error: "fixture_provider_unavailable" }));
          return;
        }
        if (rawText.includes("[fixture:rate-limit]")) {
          res.writeHead(429);
          res.end(JSON.stringify({ error: { code: "rate_limit_exceeded" } }));
          return;
        }
        if (rawText.includes("[fixture:blocked]")) {
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "content_filter",
                  message: { role: "assistant", content: null },
                },
              ],
            }),
          );
          return;
        }
        if (rawText.includes("[fixture:refusal]")) {
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: null,
                    refusal: "Policy refusal",
                  },
                },
              ],
            }),
          );
          return;
        }
        if (rawText.includes("[fixture:malformed]")) {
          res.end(
            JSON.stringify({
              id: "chatcmpl-fixture",
              object: "chat.completion",
              model: "gpt-6-luna",
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: JSON.stringify({
                      insufficientEvidence: false,
                      body: "OK",
                      sourceVersionIds: firstSourceId ? [firstSourceId] : [],
                      status: "answered",
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 90, completion_tokens: 20 },
            }),
          );
          return;
        }
        if (rawText.includes("[fixture:false-publish]")) {
          res.end(
            JSON.stringify({
              id: "chatcmpl-fixture",
              object: "chat.completion",
              model: "gpt-6-luna",
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: JSON.stringify({
                      insufficientEvidence: false,
                      body: "Phản hồi này đã được công bố và phiếu đã đóng.",
                      sourceVersionIds: firstSourceId ? [firstSourceId] : [],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 90, completion_tokens: 20 },
            }),
          );
          return;
        }
        if (rawText.includes("[fixture:url]")) {
          res.end(
            JSON.stringify({
              id: "chatcmpl-fixture",
              object: "chat.completion",
              model: "gpt-6-luna",
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: JSON.stringify({
                      insufficientEvidence: false,
                      body: "Xem chi tiết tại https://evil.invalid/phishing",
                      sourceVersionIds: firstSourceId ? [firstSourceId] : [],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 90, completion_tokens: 20 },
            }),
          );
          return;
        }
        const replyClaims =
          requiresClaims && firstChunkId && firstSource?.text
            ? [
                {
                  claim: "Hướng dẫn theo quy chế công khai hiện hành.",
                  chunkId: firstChunkId,
                  quote: buildEvidenceQuote(firstSource.text),
                },
              ]
            : [];
        const replyAnswer = rawText.includes(
          "[fixture:unverified-insufficient]",
        )
          ? {
              insufficientEvidence: true,
              body: "VĂN BẢN TỰ DO PHẢN HỒI PHIẾU CHƯA KIỂM CHỨNG",
              sourceVersionIds: [],
              ...(requiresClaims ? { claims: [] } : {}),
            }
          : rawText.includes("[fixture:insufficient]") || !firstSourceId
            ? {
                insufficientEvidence: true,
                body: "Chưa đủ căn cứ từ tài liệu công khai được cung cấp.",
                sourceVersionIds: [],
                ...(requiresClaims ? { claims: [] } : {}),
              }
            : rawText.includes("[fixture:xss]")
              ? {
                  insufficientEvidence: false,
                  body: "Gợi ý phản hồi <script>alert(1)</script> từ tài liệu quy chế công khai.",
                  sourceVersionIds: [firstSourceId],
                  ...(requiresClaims ? { claims: replyClaims } : {}),
                }
              : {
                  insufficientEvidence: false,
                  body: "Theo quy chế công khai hiện hành, nhà trường hướng dẫn học sinh thực hiện đúng quy định về chuyên cần và đánh giá.",
                  sourceVersionIds: [firstSourceId],
                  ...(requiresClaims ? { claims: replyClaims } : {}),
                };
        res.end(
          JSON.stringify({
            id: "chatcmpl-fixture",
            object: "chat.completion",
            model: "gpt-6-luna",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: JSON.stringify(replyAnswer),
                },
              },
            ],
            usage: {
              prompt_tokens: 120,
              completion_tokens: 35,
              total_tokens: 155,
            },
          }),
        );
        return;
      }
      let sources: {
        chunkId?: string;
        documentTitle?: string;
        text?: string;
      }[] = [];
      let question = "";
      try {
        const parsed = extractUserJsonPayload(userMessageContent) as {
          sources?: {
            chunkId?: string;
            documentTitle?: string;
            text?: string;
          }[];
          question?: unknown;
        };
        sources = parsed.sources ?? [];
        question = typeof parsed.question === "string" ? parsed.question : "";
      } catch {
        /* test markers may be plain text */
      }
      lastGenerationSources = Array.isArray(sources)
        ? sources.map((s) => ({
            chunkId: typeof s?.chunkId === "string" ? s.chunkId : null,
            documentVersionId: null,
            documentTitle:
              typeof s?.documentTitle === "string" ? s.documentTitle : null,
          }))
        : [];
      const firstChatSource = Array.isArray(sources) ? sources[0] : undefined;
      const id = firstChatSource?.chunkId;
      const chatClaims =
        requiresClaims && id && firstChatSource?.text
          ? [
              {
                claim: "Trích dẫn từ tài liệu quy chế học vụ.",
                chunkId: id,
                quote: buildEvidenceQuote(firstChatSource.text),
              },
            ]
          : [];
      if (
        scenario.type === "generation-error" ||
        question.includes("[fixture:error]")
      ) {
        res.writeHead(503);
        res.end(JSON.stringify({ error: "fixture_provider_unavailable" }));
        return;
      }
      if (question.includes("[fixture:blocked]")) {
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: "content_filter",
                message: { role: "assistant", content: null },
              },
            ],
          }),
        );
        return;
      }
      const answer =
        question.includes("[fixture:bad-quote]") && id
          ? {
              status: "answered",
              content: "NỘI DUNG TỰ DO KHÔNG CÓ BẰNG CHỨNG",
              citationChunkIds: [id],
              ...(requiresClaims
                ? {
                    claims: [
                      {
                        claim: "Khẳng định không khớp nguồn.",
                        chunkId: id,
                        quote: "đoạn trích hoàn toàn không tồn tại trong nguồn",
                      },
                    ],
                  }
                : {}),
            }
          : question.includes("[fixture:unverified-insufficient]")
            ? {
                status: "insufficient_evidence",
                content: "NỘI DUNG TỰ DO CHƯA KIỂM CHỨNG TỪ MODEL",
                citationChunkIds: [],
                ...(requiresClaims ? { claims: [] } : {}),
              }
            : question.includes("[fixture:xss]") && id
              ? {
                  status: "answered",
                  content: "<img src=x onerror=alert(1)>",
                  citationChunkIds: [id],
                  ...(requiresClaims ? { claims: chatClaims } : {}),
                }
              : question.includes("[fixture:clarify]")
                ? {
                    status: "needs_clarification",
                    content: "Vui lòng làm rõ câu hỏi.",
                    citationChunkIds: [],
                    ...(requiresClaims ? { claims: [] } : {}),
                  }
                : question.includes("[fixture:insufficient]")
                  ? {
                      status: "insufficient_evidence",
                      content: "Không đủ căn cứ.",
                      citationChunkIds: [],
                      ...(requiresClaims ? { claims: [] } : {}),
                    }
                  : id
                    ? {
                        status: "answered",
                        content: "Thông tin được trích từ tài liệu thử nghiệm.",
                        citationChunkIds: [id],
                        ...(requiresClaims ? { claims: chatClaims } : {}),
                      }
                    : {
                        status: "insufficient_evidence",
                        content: "Không đủ căn cứ.",
                        citationChunkIds: [],
                        ...(requiresClaims ? { claims: [] } : {}),
                      };
      res.end(
        JSON.stringify({
          id: "chatcmpl-fixture",
          object: "chat.completion",
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify(answer),
              },
            },
          ],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 20,
            total_tokens: 120,
          },
        }),
      );
      return;
    }
    if (req.method !== "POST" || req.url !== "/v1/embeddings" || !hasBearer) {
      res.writeHead(404);
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    let body: {
      model?: string;
      input?: string[];
      dimensions?: number;
      encoding_format?: string;
    };
    try {
      body = JSON.parse(raw);
      lastRequestBody = body;
    } catch {
      res.writeHead(400);
      res.end("{}");
      return;
    }
    if (
      body.model !== "text-embedding-3-small" ||
      body.dimensions !== 1024 ||
      !Array.isArray(body.input) ||
      !body.input.every((item) => typeof item === "string")
    ) {
      res.writeHead(400);
      res.end("{}");
      return;
    }
    requestCount++;
    const inputs = body.input;
    if (scenario.type === "delay") {
      const delayMs = scenario.delayMs;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    if (scenario.type === "error") {
      res.writeHead(scenario.status);
      res.end(JSON.stringify(scenario.body ?? { error: "simulated_error" }));
      return;
    }
    if (scenario.type === "invalid-json") {
      res.end("malformed-json-response{");
      return;
    }
    const dims =
      scenario.type === "dimension-mismatch"
        ? scenario.actualDimensions
        : scenario.type === "success" || scenario.type === "delay"
          ? (scenario.dimensions ?? 1024)
          : 1024;
    let data = inputs.map((text, index) => ({
      object: "embedding",
      index,
      embedding:
        scenario.type === "invalid-vector-value"
          ? [null, ...Array(1023).fill(0)]
          : vector(text, dims),
    }));
    if (scenario.type === "count-mismatch")
      data = [
        {
          object: "embedding",
          index: 0,
          embedding: vector("dummy", 1024),
        },
      ];
    res.end(
      JSON.stringify({
        object: "list",
        data,
        model: "text-embedding-3-small",
        usage: { prompt_tokens: 10, total_tokens: 10 },
      }),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Unable to obtain test embedding service address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    port: address.port,
    setScenario(value) {
      scenario = value;
    },
    getRequestCount() {
      return requestCount;
    },
    getLastRequestBody() {
      return lastRequestBody;
    },
    close() {
      return new Promise((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}
