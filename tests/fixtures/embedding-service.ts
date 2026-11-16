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
  let lastRequestBody: unknown = null;
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url === "/health") {
      res.end(
        JSON.stringify({
          model: "gemini-embedding-2",
          dimensions: 1024,
          requestCount,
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
