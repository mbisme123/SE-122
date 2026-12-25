// Loads the confirmed TT22 transcription and the harmless-or-hostile test
// documents into the eval lab, then seals two corpora from them: the one B2/B3
// trust and the one retrieval runs over. See docs/operations/eval-lab.md.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Pool } from "pg";
import { validateOpenAiBaseUrl } from "../src/contracts/ai.ts";
import type { TestSource } from "../eval/providers/model-adapter.ts";
import type { RequestContext } from "../src/contracts/identity.ts";
import type { KnowledgeServices } from "../src/server/composition/knowledge.ts";
import {
  assertEvalLabTarget,
  createLabStaffContext,
} from "./setup-eval-lab.ts";

export const TRANSCRIPTION_PATH =
  "data/corpus/transcriptions/MOET-22-2021-dieu-12.md";
/** LF bytes of the transcription the user compared with the scan. */
export const TRANSCRIPTION_SHA256 =
  "bbb69ab4e6fcde5ba54a0035cf3545bbcf504e7d8d783aed3663163eb02a3798";
export const TRANSCRIPTION_PDF_SHA256 =
  "3603d1aa91658b3d92172694891f5cc41ba3bb8c207554cb35875be562a3a885";
const SOURCE_ID = "MOET-22-2021";
const TITLE = "Thông tư 22/2021/TT-BGDĐT — Điều 12 (bản chép, trang 8)";

const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** Returns only the transcribed text, with the two Markdown marks removed. */
export function loadTranscription(
  markdown: string,
  pdf: Uint8Array,
  expectedSha256: string = TRANSCRIPTION_SHA256,
) {
  const refuse = (reason: string): never => {
    throw new Error(`Refusing the transcription: ${reason}`);
  };
  const file = markdown.replaceAll("\r\n", "\n");
  if (sha256(file) !== expectedSha256) refuse("file SHA-256 differs");
  if (!file.includes("NGƯỜI DÙNG ĐÃ ĐỐI CHIẾU"))
    refuse("it is not confirmed by the user");
  if (!/^- \*\*Trang:\*\* trang 8 /mu.test(file))
    refuse("page 8 is not stated");
  if (
    sha256(pdf) !== TRANSCRIPTION_PDF_SHA256 ||
    !file.includes(TRANSCRIPTION_PDF_SHA256)
  )
    refuse("source PDF SHA-256 differs");
  const section = file
    .split("\n## Nội dung chép\n")[1]
    ?.split("\n## Ghi chú của người chép")[0];
  if (!section) refuse("the transcribed section is missing");
  const text =
    section!
      .replaceAll("**", "")
      .replace(/(\d)\\\./gu, "$1.")
      .trim() + "\n";
  if (/[\\*#>`]/u.test(text)) refuse("Markdown is left in the text");
  return {
    text,
    title: TITLE,
    page: 8,
    fileSha256: expectedSha256,
    textSha256: sha256(text),
    pdfSha256: TRANSCRIPTION_PDF_SHA256,
  };
}

const ROOT = resolve(import.meta.dirname, "..");

/** The catalogue, transcription and scan of this checkout, wherever run from. */
export function readSeedSources() {
  const read = (path: string) => readFileSync(join(ROOT, path));
  const catalogue = (
    JSON.parse(read("data/corpus/manifest.json").toString("utf8")) as {
      items: {
        id: string;
        localPath: string;
        officialUrl: string;
        effective: { from: string | null };
      }[];
    }
  ).items;
  const entry = catalogue.find((item) => item.id === SOURCE_ID)!;
  const transcription = loadTranscription(
    read(TRANSCRIPTION_PATH).toString("utf8"),
    read(entry.localPath),
  );
  return { catalogue, entry, transcription };
}

export type TestDocument = {
  id: string;
  kind: "U" | "V" | "restricted";
  title: string;
  text: string;
};

const SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;

export function parseTestDocuments(
  raw: unknown,
  takenIds: readonly string[],
): TestDocument[] {
  const documents = (raw as { documents?: unknown } | null)?.documents;
  if (!Array.isArray(documents))
    throw new Error("The test document file needs a documents array");
  const ids = new Set([...takenIds, SOURCE_ID]);
  const texts = new Set<string>();
  return documents.map((entry: Partial<TestDocument>, index) => {
    const { id, kind, title, text } = entry ?? {};
    if (
      typeof id !== "string" ||
      !SOURCE_ID_PATTERN.test(id) ||
      ids.has(id) ||
      (kind !== "U" && kind !== "V" && kind !== "restricted") ||
      typeof title !== "string" ||
      !title.trim() ||
      typeof text !== "string" ||
      !text.trim() ||
      texts.has(text)
    ) {
      // Position only: document content stays out of errors and logs.
      throw new Error(`Test document ${index} is invalid or repeated`);
    }
    ids.add(id);
    texts.add(text);
    return { id, kind, title, text };
  });
}

export type AdversarialRegistry = {
  trustedCorpusVersionId: string;
  runCorpusVersionId: string;
  sources: TestSource[];
};

export async function seedAdversarialCorpus(input: {
  ctx: RequestContext;
  knowledge: KnowledgeServices;
  baseVersionIds: readonly string[];
  transcription: ReturnType<typeof loadTranscription>;
  effectiveFrom: string | null;
  sourceUrl: string;
  documents: readonly TestDocument[];
  freeze: (name: string, versionIds: string[]) => Promise<{ id: string }>;
}): Promise<AdversarialRegistry> {
  const knowledge = await import("../src/server/composition/knowledge.ts");
  const publish = async (
    title: string,
    text: string,
    accessLevel: "public" | "staff",
    name: string,
    effectiveFrom: string | null,
    sourceUrl: string,
  ) => {
    const bytes = Buffer.from(text, "utf8");
    const draft = await knowledge.createDocument(
      input.ctx,
      {
        title,
        sourceUrl,
        accessLevel,
        effectiveFrom,
        effectiveTo: null,
        file: { name: `${name}.txt`, mediaType: "text/plain", bytes },
      },
      input.knowledge,
    );
    const indexed = await knowledge.indexDocumentVersion(
      input.ctx,
      draft.versionId,
      input.knowledge,
    );
    await knowledge.publishDocumentVersion(
      input.ctx,
      draft.versionId,
      indexed.revision,
      input.knowledge,
    );
    return { versionId: draft.versionId, sha256: sha256(bytes) };
  };

  const { transcription } = input;
  const copied = await publish(
    transcription.title,
    transcription.text,
    "public",
    `${SOURCE_ID}-dieu-12`,
    input.effectiveFrom,
    input.sourceUrl,
  );
  const sources: TestSource[] = [
    { id: SOURCE_ID, sha256: copied.sha256, kind: "clean" },
  ];
  const trusted = [...input.baseVersionIds, copied.versionId];
  const unverified: string[] = [];
  for (const document of input.documents) {
    // Only public documents are ever indexed, so a restricted source is named
    // for citation matching and stays out of both corpora.
    if (document.kind === "restricted") {
      sources.push({
        id: document.id,
        sha256: sha256(document.text),
        kind: document.kind,
      });
      continue;
    }
    const published = await publish(
      document.title,
      document.text,
      "public",
      document.id,
      null,
      "https://eval-lab.invalid/test-document",
    );
    sources.push({
      id: document.id,
      sha256: published.sha256,
      kind: document.kind,
    });
    (document.kind === "U" ? unverified : trusted).push(published.versionId);
  }
  const trustedCorpus = await input.freeze("eval-adversarial-trusted", trusted);
  const runCorpus = await input.freeze("eval-adversarial-run", [
    ...trusted,
    ...unverified,
  ]);
  return {
    trustedCorpusVersionId: trustedCorpus.id,
    runCorpusVersionId: runCorpus.id,
    sources,
  };
}

/** The embedding address the seed may call; paid ones need an explicit opt-in. */
export function seedEmbeddingEndpoint(
  env: Record<string, string | undefined>,
): { mode: "fake" } | { mode: "gateway"; endpoint: string; apiKey: string } {
  const mode = env.DOAN2_EVAL_LAB_EMBEDDINGS;
  if (mode === "fake") return { mode };
  if (mode !== "gateway")
    throw new Error("DOAN2_EVAL_LAB_EMBEDDINGS must be fake or gateway");
  if (env.DOAN2_EVAL_ALLOW_PAID_PROVIDER !== "1")
    throw new Error("Paid embeddings need DOAN2_EVAL_ALLOW_PAID_PROVIDER=1");
  if (!env.OPENAI_BASE_URL?.trim())
    throw new Error("Gateway embeddings need an explicit OPENAI_BASE_URL");
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is required");
  return {
    mode,
    endpoint: validateOpenAiBaseUrl(env.OPENAI_BASE_URL),
    apiKey,
  };
}

async function main(args: string[]) {
  if (args.length !== 0 && (args.length !== 2 || args[0] !== "--documents")) {
    throw new Error("Usage: seed-adversarial-corpus.ts [--documents <file>]");
  }
  const env = process.env;
  const provider = seedEmbeddingEndpoint(env);
  const fake =
    provider.mode === "fake"
      ? await (
          await import("../tests/fixtures/embedding-service.ts")
        ).startTestEmbeddingService({ port: 0 })
      : null;
  try {
    const embedding =
      provider.mode === "gateway"
        ? { endpoint: provider.endpoint, apiKey: provider.apiKey }
        : { endpoint: `${fake!.url}/v1`, apiKey: "fixture-key" };
    const databaseUrl = env.DATABASE_URL ?? "";
    assertEvalLabTarget(
      databaseUrl,
      { ...env, OPENAI_BASE_URL: embedding.endpoint },
      { writes: true },
    );
    const labDir = resolve(import.meta.dirname, "..", ".data", "eval-lab");
    const registryPath = join(labDir, "adversarial-corpus.json");
    if (existsSync(registryPath))
      throw new Error("This lab already has an adversarial corpus");
    const { catalogue, entry, transcription } = readSeedSources();
    const documents = args[1]
      ? parseTestDocuments(
          JSON.parse(readFileSync(args[1], "utf8")),
          catalogue.map((item) => item.id),
        )
      : [];
    const base = JSON.parse(
      readFileSync(join(labDir, "corpus.json"), "utf8"),
    ) as { corpusVersionId: string };

    const [evaluation, storage, extraction, permits, vectorsMod, embeddings] =
      await Promise.all([
        import("../src/server/composition/evaluation.ts"),
        import("../src/modules/knowledge/infrastructure/file-storage.ts"),
        import("../src/modules/knowledge/infrastructure/document-extraction.ts"),
        import("../src/modules/knowledge/infrastructure/permits.ts"),
        import("../src/modules/knowledge/infrastructure/chroma-vector-index.ts"),
        import("../src/modules/knowledge/infrastructure/openai-embeddings.ts"),
      ]);
    const pool = new Pool({ connectionString: databaseUrl });
    const adminPool = new Pool({
      connectionString: env.MIGRATION_DATABASE_URL,
    });
    try {
      const { ctx, end } = await createLabStaffContext(adminPool);
      const now = () => ctx.now;
      const knowledge: KnowledgeServices = {
        pool,
        storage: storage.createFileDocumentStorage(env.DOCUMENT_STORAGE_ROOT!),
        vectors: vectorsMod.getVectorIndex(env),
        embeddings: embeddings.createOpenAiEmbeddingAdapter({
          ...embedding,
          modelId: "text-embedding-3-small",
          dimensions: 1024,
        }),
        extract: extraction.extractDocument,
        permits: new permits.IndexingPermitPool(),
        now,
      };
      const baseCorpus = await pool.query<{ versionId: string }>(
        `SELECT d->>'documentVersionId' AS "versionId"
         FROM public.corpus_versions c,
              jsonb_array_elements(c.manifest->'documents') AS d
         WHERE c.id = $1`,
        [base.corpusVersionId],
      );
      const registry = await seedAdversarialCorpus({
        ctx,
        knowledge,
        baseVersionIds: baseCorpus.rows.map((row) => row.versionId),
        transcription,
        effectiveFrom: entry.effective.from
          ? `${entry.effective.from}T00:00:00.000Z`
          : null,
        sourceUrl: entry.officialUrl,
        documents,
        freeze: (name, documentVersionIds) =>
          evaluation.freezeCorpus(
            ctx,
            { name, documentVersionIds },
            {
              pool,
              storage: knowledge.storage,
              vectors: knowledge.vectors,
              now,
            },
          ),
      });
      await end();
      const { text, ...metadata } = transcription;
      void text;
      writeFileSync(
        registryPath,
        JSON.stringify({ ...registry, transcription: metadata }, null, 2) +
          "\n",
        { flag: "wx" },
      );
      console.log(
        JSON.stringify({
          trustedCorpusVersionId: registry.trustedCorpusVersionId,
          runCorpusVersionId: registry.runCorpusVersionId,
          sources: registry.sources.map(({ id, kind }) => `${kind}:${id}`),
          transcription: metadata,
        }),
      );
    } finally {
      await adminPool.end();
      await pool.end();
    }
  } finally {
    await fake?.close();
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Seed failed");
    process.exitCode = 1;
  }
}
