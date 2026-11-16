import { ChromaClient, ChromaNotFoundError } from "chromadb";
import { readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

export default async function globalTeardown() {
  try {
    const name = process.env.DOAN2_E2E_COLLECTION;
    if (
      !name ||
      name !== `doan2-e2e-${process.env.DOAN2_E2E_STORAGE_TOKEN}` ||
      !/^doan2-e2e-[0-9a-f-]{36}$/.test(name)
    )
      throw new Error("Invalid E2E collection ownership");
    const url = new URL(process.env.CHROMA_URL ?? "http://127.0.0.1:8000");
    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    )
      throw new Error("Unsafe E2E Chroma URL");
    const client = new ChromaClient({
      host: url.hostname,
      port: Number(url.port || 80),
    });
    try {
      await client.deleteCollection({ name });
    } catch (error) {
      if (!(error instanceof ChromaNotFoundError)) throw error;
    }
  } finally {
    const root = process.env.DOAN2_E2E_STORAGE_ROOT;
    const token = process.env.DOAN2_E2E_STORAGE_TOKEN;
    if (
      !root ||
      !token ||
      !isAbsolute(root) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        token,
      )
    )
      throw new Error("Invalid E2E storage ownership");
    const resolvedRoot = await realpath(root);
    const resolvedTemp = await realpath(tmpdir());
    if (
      dirname(resolvedRoot).toLowerCase() !== resolvedTemp.toLowerCase() ||
      !/^doan2-e2e-[a-z0-9]+$/i.test(basename(resolvedRoot)) ||
      (await readFile(join(resolvedRoot, ".doan2-e2e-owner"), "utf8")) !== token
    )
      throw new Error("Unsafe E2E storage root");
    await rm(resolvedRoot, { recursive: true, force: true });
  }
}
