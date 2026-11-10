// Test fixture: Ollama /api/embed protocol emulator for loopback testing.
import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";

export type EmbeddingServiceScenario =
  | { type: "success"; dimensions?: number }
  | { type: "error"; status: number; body?: unknown }
  | { type: "delay"; delayMs: number; dimensions?: number }
  | { type: "count-mismatch" }
  | { type: "dimension-mismatch"; actualDimensions: number }
  | { type: "invalid-json" };

export type TestEmbeddingService = {
  readonly url: string;
  readonly port: number;
  readonly fetch: typeof fetch;
  setScenario(scenario: EmbeddingServiceScenario): void;
  getRequestCount(): number;
  getLastRequestBody(): unknown;
  close(): Promise<void>;
};

function deterministicVector(text: string, dimensions: number): number[] {
  const hash = createHash("sha256").update(text, "utf8").digest();
  const vector: number[] = new Array(dimensions);
  for (let i = 0; i < dimensions; i++) {
    const byte = hash[i % hash.length];
    vector[i] = Number(((byte / 255) * 2 - 1).toFixed(6));
  }
  return vector;
}

export async function startTestEmbeddingService(): Promise<TestEmbeddingService> {
  let currentScenario: EmbeddingServiceScenario = { type: "success" };
  let requestCount = 0;
  let lastRequestBody: unknown = null;

  const server: Server = createServer(async (req, res) => {
    requestCount++;

    if (req.method !== "POST" || req.url !== "/api/embed") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }

    let rawBody = "";
    for await (const chunk of req) {
      rawBody += String(chunk);
    }

    let parsedBody: Record<string, unknown> = {};
    try {
      parsedBody = rawBody ? JSON.parse(rawBody) : {};
      lastRequestBody = parsedBody;
    } catch {
      lastRequestBody = rawBody;
    }

    const scenario = currentScenario;

    if (scenario.type === "delay") {
      await new Promise<void>((resolve) => setTimeout(resolve, scenario.delayMs));
    }

    if (scenario.type === "error") {
      res.writeHead(scenario.status, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          scenario.body ?? {
            error: `simulated_error_${scenario.status}`,
          },
        ),
      );
      return;
    }

    if (scenario.type === "invalid-json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("malformed-json-response{");
      return;
    }

    const rawInput = parsedBody.input;
    const inputs: string[] = Array.isArray(rawInput)
      ? rawInput.map(String)
      : typeof rawInput === "string"
        ? [rawInput]
        : [];

    if (scenario.type === "count-mismatch") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: parsedBody.model ?? "qwen3-embedding:0.6b",
          embeddings: [deterministicVector("dummy", 1024)],
        }),
      );
      return;
    }

    if (scenario.type === "dimension-mismatch") {
      const actualDims = scenario.actualDimensions;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: parsedBody.model ?? "qwen3-embedding:0.6b",
          embeddings: inputs.map((t) => deterministicVector(t, actualDims)),
        }),
      );
      return;
    }

    const dims =
      scenario.type === "success" || scenario.type === "delay"
        ? (scenario.dimensions ?? 1024)
        : 1024;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        model: parsedBody.model ?? "qwen3-embedding:0.6b",
        embeddings: inputs.map((t) => deterministicVector(t, dims)),
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unable to obtain test embedding service address");
  }

  const port = address.port;
  const url = `http://127.0.0.1:${port}`;

  const serviceFetch: typeof fetch = async (input, init) => {
    requestCount++;
    const urlString =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const reqUrl = new URL(urlString);

    if (reqUrl.port && reqUrl.port !== String(port)) {
      throw new TypeError("fetch failed", {
        cause: new Error(`connect ECONNREFUSED ${reqUrl.hostname}:${reqUrl.port}`),
      });
    }

    if (reqUrl.pathname !== "/api/embed") {
      return new Response(JSON.stringify({ error: "not_found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }

    const signal = init?.signal;
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
    }

    const bodyStr = typeof init?.body === "string" ? init.body : "";
    let parsedBody: Record<string, unknown> = {};
    try {
      parsedBody = bodyStr ? JSON.parse(bodyStr) : {};
      lastRequestBody = parsedBody;
    } catch {
      lastRequestBody = bodyStr;
    }

    const scenario = currentScenario;

    if (scenario.type === "delay") {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, scenario.delayMs);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(
              signal.reason ??
                new DOMException("The operation was aborted", "AbortError"),
            );
          },
          { once: true },
        );
      });
    }

    if (scenario.type === "error") {
      return new Response(
        JSON.stringify(
          scenario.body ?? { error: `simulated_error_${scenario.status}` },
        ),
        {
          status: scenario.status,
          headers: { "content-type": "application/json" },
        },
      );
    }

    if (scenario.type === "invalid-json") {
      return new Response("malformed-json-response{", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const rawInput = parsedBody.input;
    const inputs: string[] = Array.isArray(rawInput)
      ? rawInput.map(String)
      : typeof rawInput === "string"
        ? [rawInput]
        : [];

    if (scenario.type === "count-mismatch") {
      return new Response(
        JSON.stringify({
          model: parsedBody.model ?? "qwen3-embedding:0.6b",
          embeddings: [deterministicVector("dummy", 1024)],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }

    if (scenario.type === "dimension-mismatch") {
      return new Response(
        JSON.stringify({
          model: parsedBody.model ?? "qwen3-embedding:0.6b",
          embeddings: inputs.map((t) =>
            deterministicVector(t, scenario.actualDimensions),
          ),
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }

    const dims =
      scenario.type === "success" || scenario.type === "delay"
        ? (scenario.dimensions ?? 1024)
        : 1024;

    return new Response(
      JSON.stringify({
        model: parsedBody.model ?? "qwen3-embedding:0.6b",
        embeddings: inputs.map((t) => deterministicVector(t, dims)),
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
  };

  return {
    url,
    port,
    fetch: serviceFetch,
    setScenario(scenario: EmbeddingServiceScenario) {
      currentScenario = scenario;
    },
    getRequestCount() {
      return requestCount;
    },
    getLastRequestBody() {
      return lastRequestBody;
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
  };
}
