// Local-only Gemini batch embedding fixture.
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
  let tokenCountRequestCount = 0;
  let generationRequestCount = 0;
  let lastRequestBody: unknown = null;
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url === "/health") {
      res.end(
        JSON.stringify({
          model: "gemini-embedding-2",
          dimensions: 1024,
          requestCount,
          embeddingRequestCount: requestCount,
          tokenCountRequestCount,
          generationRequestCount,
        }),
      );
      return;
    }
    const isCount =
      req.url === "/v1beta/models/gemini-3.1-flash-lite:countTokens";
    const isGeneration = req.url === "/v1/interactions";
    if (
      req.method === "POST" &&
      (isCount || isGeneration) &&
      req.headers["x-goog-api-key"]
    ) {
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
      if (isCount) {
        const contents = body.contents as { parts?: { text?: unknown }[] }[];
        if (
          !Array.isArray(contents) ||
          contents.length !== 1 ||
          typeof contents[0]?.parts?.[0]?.text !== "string"
        ) {
          res.writeHead(400);
          res.end("{}");
          return;
        }
        tokenCountRequestCount++;
        res.end(
          JSON.stringify({
            totalTokens: Math.ceil(contents[0].parts[0].text.length / 3),
          }),
        );
        return;
      }
      const config = body.generation_config as
        { max_output_tokens?: unknown } | undefined;
      const format = body.response_format as
        { type?: unknown; mime_type?: unknown } | undefined;
      if (
        body.model !== "gemini-3.1-flash-lite" ||
        typeof body.input !== "string" ||
        body.store !== false ||
        config?.max_output_tokens !== 1024 ||
        format?.type !== "text" ||
        format.mime_type !== "application/json" ||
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
        const parsed = JSON.parse(
          body.input.slice(body.input.indexOf("\n") + 1),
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
          status: "completed",
          steps: [
            {
              type: "model_output",
              content: [{ type: "text", text: JSON.stringify(answer) }],
            },
          ],
          usage: { total_input_tokens: 100, total_output_tokens: 20 },
        }),
      );
      return;
    }
    if (
      req.method !== "POST" ||
      req.url !== "/v1beta/models/gemini-embedding-2:batchEmbedContents" ||
      !req.headers["x-goog-api-key"]
    ) {
      res.writeHead(404);
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    let body: {
      requests?: Array<{
        model?: string;
        content?: { parts?: Array<{ text?: string }> };
        outputDimensionality?: number;
      }>;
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
      !Array.isArray(body.requests) ||
      !body.requests.every(
        (r) =>
          r.model === "models/gemini-embedding-2" &&
          r.outputDimensionality === 1024 &&
          typeof r.content?.parts?.[0]?.text === "string",
      )
    ) {
      res.writeHead(400);
      res.end("{}");
      return;
    }
    requestCount++;
    const inputs = body.requests.map((r) => r.content!.parts![0].text!);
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
    let embeddings = inputs.map((text) => ({
      values:
        scenario.type === "invalid-vector-value"
          ? [null, ...Array(1023).fill(0)]
          : vector(text, dims),
    }));
    if (scenario.type === "count-mismatch")
      embeddings = [{ values: vector("dummy", 1024) }];
    res.end(JSON.stringify({ embeddings }));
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
