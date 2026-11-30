// Local-only OpenAI batch embedding and chat completions fixture.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
export type EmbeddingServiceScenario =
  | { type: "success"; dimensions?: number }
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
function vector(text: string, dimensions: number): number[] {
  const hash = createHash("sha256").update(text).digest();
  return Array.from({ length: dimensions }, (_, i) =>
    Number(((hash[i % hash.length] / 255) * 2 - 1).toFixed(6)),
  );
}
export async function startTestEmbeddingService(
  options: { port?: number } = {},
): Promise<TestEmbeddingService> {
  let scenario: EmbeddingServiceScenario = { type: "success" };
  let requestCount = 0;
  const tokenCountRequestCount = 0;
  let generationRequestCount = 0;
  let lastRequestBody: unknown = null;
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
            json_schema?: { name?: unknown; strict?: unknown };
          }
        | undefined;
      if (
        body.model !== "gpt-6-luna" ||
        !Array.isArray(messages) ||
        messages.length !== 1 ||
        messages[0]?.role !== "user" ||
        typeof messages[0]?.content !== "string" ||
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
      let sources: { chunkId?: string }[] = [];
      let question = "";
      try {
        const promptText = messages[0].content;
        const parsed = JSON.parse(
          promptText.slice(promptText.indexOf("\n") + 1),
        );
        sources = parsed.sources ?? [];
        question = typeof parsed.question === "string" ? parsed.question : "";
      } catch {
        /* test markers may be plain text */
      }
      const id = Array.isArray(sources) ? sources[0]?.chunkId : undefined;
      const answer =
        question.includes("[fixture:xss]") && id
          ? {
              status: "answered",
              content: "<img src=x onerror=alert(1)>",
              citationChunkIds: [id],
            }
          : question.includes("[fixture:clarify]")
            ? {
                status: "needs_clarification",
                content: "Vui lòng làm rõ câu hỏi.",
                citationChunkIds: [],
              }
            : question.includes("[fixture:insufficient]")
              ? {
                  status: "insufficient_evidence",
                  content: "Không đủ căn cứ.",
                  citationChunkIds: [],
                }
              : id
                ? {
                    status: "answered",
                    content: "Thông tin được trích từ tài liệu thử nghiệm.",
                    citationChunkIds: [id],
                  }
                : {
                    status: "insufficient_evidence",
                    content: "Không đủ căn cứ.",
                    citationChunkIds: [],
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
