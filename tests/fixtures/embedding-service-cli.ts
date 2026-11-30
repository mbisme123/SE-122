import { startTestEmbeddingService } from "./embedding-service.ts";

const service = await startTestEmbeddingService({ port: 11435 });
console.log(`Embedding fixture listening on ${service.url}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void service.close().finally(() => process.exit(0));
  });
}
