// Isolated evaluation lab (E1): own PostgreSQL container and volume on 55440,
// own document store and Chroma collection. See docs/operations/eval-lab.md.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ChromaClient, ChromaNotFoundError } from "chromadb";
import { Pool } from "pg";
import { validateOpenAiBaseUrl } from "../src/contracts/ai.ts";
import type { RequestContext } from "../src/contracts/identity.ts";
import { provisionLab } from "./provision-lab.ts";
import {
  EVAL_LAB_ISSUER,
  EVAL_STAFF_SUBJECTS,
} from "../eval/providers/ticket-access.ts";

const PORT = "55440";
const DATABASE = "doan2_lab";
const COLLECTION = "doan2-eval-v1";
const CONTAINER = "doan2-eval-lab-postgres";
const VOLUME = "doan2-eval-lab-pgdata";
const LABEL = "doan2.eval-lab";
const IMAGE = "postgres:17.11-trixie";
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
const LAB_DIR = resolve(import.meta.dirname, "..", ".data", "eval-lab");
const MARKER = join(LAB_DIR, ".doan2-eval-lab");

/** Sources kept as references only; see the 2026-12-10 corpus ledger. */
const REFERENCE_ONLY = new Map([
  ["LAW-IP-2025", "rights-basis reference, not an academic source"],
]);
/** Development sets only. Held-out files are never read here. */
const DEVELOPMENT_SETS = [
  "eval/datasets/development-valid-candidate.json",
  "eval/datasets/development-functional.json",
  "eval/datasets/development-ticket-functional.json",
];

/** Fail closed unless a paid-capable worker points at the isolated lab. */
export function assertEvalLabTarget(
  databaseUrl: string,
  env: Record<string, string | undefined>,
  options: { writes?: boolean; labDir?: string } = {},
): void {
  const refuse = (reason: string): never => {
    throw new Error(`Refusing target outside the eval lab: ${reason}`);
  };
  const assertLabDatabase = (raw: string | undefined, name: string) => {
    let database: URL;
    try {
      database = new URL(raw ?? "");
    } catch {
      return refuse(`${name} must be an explicit URL`);
    }
    if (
      !["postgres:", "postgresql:"].includes(database.protocol) ||
      !LOOPBACK.includes(database.hostname) ||
      database.port !== PORT ||
      database.pathname !== `/${DATABASE}` ||
      database.search ||
      database.hash
    )
      refuse(`${name} must be loopback port ${PORT}, database ${DATABASE}`);
  };
  assertLabDatabase(databaseUrl, "database");
  let chroma: URL;
  try {
    chroma = new URL(env.CHROMA_URL ?? "");
  } catch {
    return refuse("Chroma URL must be explicit");
  }
  if (chroma.protocol !== "http:" || !LOOPBACK.includes(chroma.hostname))
    refuse("Chroma must be loopback");
  if (env.CHROMA_COLLECTION !== COLLECTION)
    refuse(`Chroma collection must be ${COLLECTION}`);
  const embeddings = env.DOAN2_EVAL_LAB_EMBEDDINGS;
  if (embeddings !== "fake" && embeddings !== "gateway")
    refuse('DOAN2_EVAL_LAB_EMBEDDINGS must be "fake" or "gateway"');
  // An unset address would fall back to the paid gateway.
  if (!env.OPENAI_BASE_URL?.trim()) refuse("OPENAI_BASE_URL must be explicit");
  let provider: URL;
  try {
    provider = new URL(validateOpenAiBaseUrl(env.OPENAI_BASE_URL));
  } catch {
    return refuse("OPENAI_BASE_URL is invalid or unsafe");
  }
  if (embeddings !== "gateway" && !LOOPBACK.includes(provider.hostname))
    refuse("this lab was indexed with fake embeddings; rebuild it first");
  if (!options.writes) return;
  assertLabDatabase(env.MIGRATION_DATABASE_URL, "MIGRATION_DATABASE_URL");
  if (!isInsideLab(env.DOCUMENT_STORAGE_ROOT, options.labDir ?? LAB_DIR))
    refuse(
      "DOCUMENT_STORAGE_ROOT must be an absolute directory inside .data/eval-lab",
    );
}

/** True only for an absolute, existing directory below the lab, links included. */
function isInsideLab(path: string | undefined, labDir: string): boolean {
  if (!path || !isAbsolute(path)) return false;
  try {
    if (
      lstatSync(dirname(labDir)).isSymbolicLink() ||
      lstatSync(labDir).isSymbolicLink()
    )
      return false;
    const target = realpathSync(path);
    const inside = relative(realpathSync(labDir), target);
    return (
      statSync(target).isDirectory() &&
      inside !== "" &&
      inside !== ".." &&
      !inside.startsWith(`..${sep}`) &&
      !isAbsolute(inside)
    );
  } catch {
    return false;
  }
}

/** The marker names the lab and the Chroma server that holds its collection. */
export function resolveEvalLabMarker(
  content: string,
  env: Record<string, string | undefined>,
): { labId: string; chromaUrl: string } {
  let labId: unknown;
  let chromaUrl: unknown;
  try {
    ({ labId, chromaUrl } = JSON.parse(content));
  } catch {
    // Reported below.
  }
  if (typeof labId !== "string" || !labId || typeof chromaUrl !== "string")
    throw new Error("Eval lab marker is unreadable; nothing was deleted");
  if (
    env.CHROMA_URL &&
    new URL(env.CHROMA_URL).origin !== new URL(chromaUrl).origin
  )
    throw new Error(
      `CHROMA_URL differs from the server this lab was created on (${chromaUrl}); nothing was deleted`,
    );
  return { labId, chromaUrl };
}

export function assertPublicCatalogue(
  items: readonly { id: string; accessLevel?: string }[],
): void {
  const restricted = items.filter((item) => item.accessLevel !== "public");
  if (restricted.length)
    throw new Error(
      `The eval corpus takes public sources only; refused: ${restricted.map((item) => item.id).join(", ")}`,
    );
}

type Resource = "container" | "volume" | "collection";

/**
 * Each value is the label found on the resource: `undefined` when the resource
 * does not exist, `null` when it exists without a label. Nothing is returned for
 * deletion unless every existing resource belongs to this lab.
 */
export function assertEvalLabOwnership(observed: {
  labId: string;
  container: string | null | undefined;
  volume: string | null | undefined;
  collection: string | null | undefined;
}): Resource[] {
  if (!observed.labId) throw new Error("Eval lab marker is missing or empty");
  const present = (["container", "volume", "collection"] as const).filter(
    (name) => observed[name] !== undefined,
  );
  for (const name of present) {
    if (observed[name] !== observed.labId)
      throw new Error(
        `The ${name} was not created by this eval lab; nothing was deleted`,
      );
  }
  return present;
}

function docker(args: string[], env?: Record<string, string>): string {
  return execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: env ? { ...process.env, ...env } : process.env,
  }).trim();
}

function dockerLabel(
  kind: "container" | "volume",
  name: string,
): string | null | undefined {
  const names = docker(
    kind === "container"
      ? ["ps", "-a", "--format", "{{.Names}}"]
      : ["volume", "ls", "--format", "{{.Name}}"],
  ).split(/\r?\n/);
  if (!names.includes(name)) return undefined;
  const labels = JSON.parse(
    docker([
      kind,
      "inspect",
      "--format",
      kind === "container" ? "{{json .Config.Labels}}" : "{{json .Labels}}",
      name,
    ]),
  ) as Record<string, string> | null;
  return labels?.[LABEL] ?? null;
}

function chromaClient(chromaUrl: string): ChromaClient {
  const url = new URL(chromaUrl);
  if (url.protocol !== "http:" || !LOOPBACK.includes(url.hostname))
    throw new Error("CHROMA_URL must be a loopback HTTP origin");
  return new ChromaClient({
    host: url.hostname,
    port: Number(url.port || 80),
    ssl: false,
  });
}

async function collectionLabel(
  client: ChromaClient,
): Promise<string | null | undefined> {
  try {
    const found = await client.getCollection({ name: COLLECTION });
    const label = found.metadata?.[LABEL];
    return typeof label === "string" ? label : null;
  } catch (error) {
    if (error instanceof ChromaNotFoundError) return undefined;
    throw error;
  }
}

async function waitForDatabase(connectionString: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const pool = new Pool({ connectionString, connectionTimeoutMillis: 2000 });
    try {
      await pool.query("SELECT 1");
      return;
    } catch (error) {
      if (attempt >= 60) throw error;
      await new Promise((done) => setTimeout(done, 1000));
    } finally {
      await pool.end();
    }
  }
}

type CatalogueItem = {
  id: string;
  title: string;
  officialUrl: string;
  localPath: string;
  sha256: string;
  mediaType: string;
  accessLevel: "public" | "staff";
  effective: { from: string | null; until: string | null };
};

export type MissingSource = { id: string; reason: string };

// Corpus files belong to this checkout, wherever the command is run from.
const fromCheckout = (path: string) => resolve(import.meta.dirname, "..", path);

export function readCatalogue(): CatalogueItem[] {
  const { items } = JSON.parse(
    readFileSync(fromCheckout("data/corpus/manifest.json"), "utf8"),
  ) as { items: CatalogueItem[] };
  assertPublicCatalogue(items);
  return items;
}

/**
 * The staff accounts access-control cases assign tickets to. Made here because
 * the runtime role cannot set a role.
 */
export async function ensureEvalStaff(adminPool: Pool) {
  for (const subject of EVAL_STAFF_SUBJECTS) {
    await adminPool.query(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES ($1, $2, 'Eval lab staff', 'staff', true, now())
       ON CONFLICT (issuer, subject) DO NOTHING`,
      [EVAL_LAB_ISSUER, subject],
    );
  }
}

/** A short-lived staff session for seeding; `end` removes the session. */
export async function createLabStaffContext(adminPool: Pool) {
  const now = new Date();
  const issuer = "https://eval-lab.invalid";
  await adminPool.query(
    `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
     VALUES ($1, 'corpus-staff', 'Eval lab corpus', 'staff', true, $2)
     ON CONFLICT (issuer, subject) DO NOTHING`,
    [issuer, now],
  );
  const staffId = (
    await adminPool.query<{ id: string }>(
      "SELECT id FROM public.users WHERE issuer = $1 AND subject = 'corpus-staff'",
      [issuer],
    )
  ).rows[0]!.id;
  const sessionHash = createHash("sha256")
    .update(randomBytes(32))
    .digest("hex");
  await adminPool.query(
    `INSERT INTO public.auth_sessions
       (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
     VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
    [sessionHash, staffId, now, new Date(now.getTime() + 3_600_000)],
  );
  const ctx: RequestContext = {
    actor: { id: staffId, role: "staff" },
    requestId: randomUUID(),
    sessionBindingHash: sessionHash,
    now,
  };
  return {
    ctx,
    end: () =>
      adminPool.query(
        "DELETE FROM public.auth_sessions WHERE token_hash = $1",
        [sessionHash],
      ),
  };
}

async function buildCorpus(
  pool: Pool,
  adminPool: Pool,
  storageRoot: string,
  chromaUrl: string,
  embedding: { endpoint: string; apiKey: string; modelId: string },
) {
  const [
    knowledge,
    evaluation,
    storageModule,
    extraction,
    permits,
    vectorsMod,
    embeddingsMod,
  ] = await Promise.all([
    import("../src/server/composition/knowledge.ts"),
    import("../src/server/composition/evaluation.ts"),
    import("../src/modules/knowledge/infrastructure/file-storage.ts"),
    import("../src/modules/knowledge/infrastructure/document-extraction.ts"),
    import("../src/modules/knowledge/infrastructure/permits.ts"),
    import("../src/modules/knowledge/infrastructure/chroma-vector-index.ts"),
    import("../src/modules/knowledge/infrastructure/openai-embeddings.ts"),
  ]);
  const { ctx, end } = await createLabStaffContext(adminPool);
  const now = ctx.now;
  const storage = storageModule.createFileDocumentStorage(storageRoot);
  const vectors = vectorsMod.createChromaVectorIndex({
    origin: chromaUrl,
    collection: COLLECTION,
  });
  const services = {
    pool,
    storage,
    vectors,
    embeddings: embeddingsMod.createOpenAiEmbeddingAdapter({
      ...embedding,
      dimensions: 1024,
    }),
    extract: extraction.extractDocument,
    permits: new permits.IndexingPermitPool(),
    now: () => now,
  };

  const items = readCatalogue();
  const included: { id: string; versionId: string }[] = [];
  const missing: MissingSource[] = [];
  for (const item of items) {
    const skip = (reason: string) => missing.push({ id: item.id, reason });
    const reference = REFERENCE_ONLY.get(item.id);
    if (reference) {
      skip(reference);
      continue;
    }
    if (item.mediaType !== "application/pdf") {
      skip(`not a PDF (${item.mediaType})`);
      continue;
    }
    if (!existsSync(fromCheckout(item.localPath))) {
      skip(`file not in checkout: ${item.localPath}`);
      continue;
    }
    const bytes = readFileSync(fromCheckout(item.localPath));
    if (createHash("sha256").update(bytes).digest("hex") !== item.sha256)
      throw new Error(`SHA-256 differs from the catalogue: ${item.localPath}`);
    if (bytes.byteLength > 10 * 1024 * 1024) {
      skip("larger than the 10 MiB upload limit");
      continue;
    }
    try {
      await extraction.extractDocument({
        bytes: new Uint8Array(bytes),
        mediaType: "application/pdf",
      });
    } catch (error) {
      if ((error as { code?: string }).code !== "NO_TEXT") throw error;
      skip("no text layer (scanned PDF)");
      continue;
    }
    const instant = (date: string | null) =>
      date ? `${date}T00:00:00.000Z` : null;
    const draft = await knowledge.createDocument(
      ctx,
      {
        title: item.title,
        sourceUrl: item.officialUrl,
        accessLevel: item.accessLevel,
        effectiveFrom: instant(item.effective.from),
        effectiveTo: instant(item.effective.until),
        file: {
          name: `${item.id}.pdf`,
          mediaType: "application/pdf",
          bytes,
        },
      },
      services,
    );
    const indexed = await knowledge.indexDocumentVersion(
      ctx,
      draft.versionId,
      services,
    );
    await knowledge.publishDocumentVersion(
      ctx,
      draft.versionId,
      indexed.revision,
      services,
    );
    included.push({ id: item.id, versionId: draft.versionId });
    console.log(`indexed ${item.id}`);
  }
  const corpus = await evaluation.freezeCorpus(
    ctx,
    {
      name: "eval-lab",
      documentVersionIds: included.map((entry) => entry.versionId),
    },
    { pool, storage, vectors, now: () => now },
    { requireCatalogueMatch: true },
  );
  await end();
  return { corpus, included, missing };
}

/** Catalogue ids that a development set cites but the corpus does not hold. */
function missingDevelopmentSources(missing: MissingSource[]): string[] {
  const text = DEVELOPMENT_SETS.map(fromCheckout)
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
  return missing.map((entry) => entry.id).filter((id) => text.includes(id));
}

async function create(embeddingsMode: "fake" | "gateway") {
  // Checked first: an unset address would fall back to the paid gateway.
  if (embeddingsMode === "gateway" && !process.env.OPENAI_BASE_URL?.trim())
    throw new Error("Gateway embeddings need an explicit OPENAI_BASE_URL");
  const chromaUrl = process.env.CHROMA_URL ?? "http://127.0.0.1:8000";
  const chroma = chromaClient(chromaUrl);
  if (existsSync(LAB_DIR))
    throw new Error("An eval lab already exists here; run destroy first");
  if (
    dockerLabel("container", CONTAINER) !== undefined ||
    dockerLabel("volume", VOLUME) !== undefined ||
    (await collectionLabel(chroma)) !== undefined
  )
    throw new Error(
      "Eval lab resource names are already in use; not touching them",
    );

  let gateway: { endpoint: string; apiKey: string } | null = null;
  if (embeddingsMode === "gateway") {
    if (process.env.DOAN2_EVAL_ALLOW_PAID_PROVIDER !== "1")
      throw new Error("Paid embeddings need DOAN2_EVAL_ALLOW_PAID_PROVIDER=1");
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) throw new Error("OPENAI_API_KEY is required");
    gateway = {
      endpoint: validateOpenAiBaseUrl(process.env.OPENAI_BASE_URL),
      apiKey,
    };
  }

  readCatalogue();

  // Started first: the target check needs the address the lab will call.
  const fake =
    embeddingsMode === "fake"
      ? await (
          await import("../tests/fixtures/embedding-service.ts")
        ).startTestEmbeddingService({ port: 0 })
      : null;
  try {
    await provisionEvalLab(embeddingsMode, chromaUrl, chroma, {
      ...(gateway ?? { endpoint: `${fake!.url}/v1`, apiKey: "fixture-key" }),
      modelId: "text-embedding-3-small",
    });
  } finally {
    await fake?.close();
  }
}

async function provisionEvalLab(
  embeddingsMode: "fake" | "gateway",
  chromaUrl: string,
  chroma: ChromaClient,
  embedding: { endpoint: string; apiKey: string; modelId: string },
) {
  const labId = randomUUID();
  const storageRoot = join(LAB_DIR, "documents");
  mkdirSync(storageRoot, { recursive: true });
  writeFileSync(MARKER, JSON.stringify({ labId, chromaUrl }), { flag: "wx" });

  const adminPassword = randomBytes(24).toString("hex");
  const runtimePassword = randomBytes(24).toString("hex");
  const adminUrl = `postgresql://doan2_owner:${adminPassword}@127.0.0.1:${PORT}/${DATABASE}`;
  const runtimeUrl = `postgresql://doan2_app:${runtimePassword}@127.0.0.1:${PORT}/${DATABASE}`;
  const labEnv = {
    DATABASE_URL: runtimeUrl,
    MIGRATION_DATABASE_URL: adminUrl,
    DOCUMENT_STORAGE_ROOT: storageRoot.replaceAll("\\", "/"),
    CHROMA_URL: chromaUrl,
    CHROMA_COLLECTION: COLLECTION,
    DOAN2_EVAL_LAB_EMBEDDINGS: embeddingsMode,
  };
  // The address is checked but not saved, so lab.env never overrides .env.
  assertEvalLabTarget(
    runtimeUrl,
    { ...labEnv, OPENAI_BASE_URL: embedding.endpoint },
    { writes: true },
  );
  writeFileSync(
    join(LAB_DIR, "lab.env"),
    Object.entries(labEnv)
      .map(([key, value]) => `${key}="${value}"`)
      .join("\n") + "\n",
  );

  docker(["volume", "create", "--label", `${LABEL}=${labId}`, VOLUME]);
  docker(
    [
      "run",
      "--detach",
      "--name",
      CONTAINER,
      "--label",
      `${LABEL}=${labId}`,
      "--publish",
      `127.0.0.1:${PORT}:5432`,
      "--volume",
      `${VOLUME}:/var/lib/postgresql/data`,
      "--env",
      `POSTGRES_DB=${DATABASE}`,
      "--env",
      "POSTGRES_USER=doan2_owner",
      "--env",
      "POSTGRES_PASSWORD",
      IMAGE,
    ],
    { POSTGRES_PASSWORD: adminPassword },
  );
  await chroma.createCollection({
    name: COLLECTION,
    metadata: { [LABEL]: labId },
    configuration: { hnsw: { space: "cosine" } },
    embeddingFunction: null,
  });
  await waitForDatabase(adminUrl);
  await provisionLab(adminUrl, runtimeUrl, DATABASE);

  const pool = new Pool({ connectionString: runtimeUrl });
  const adminPool = new Pool({ connectionString: adminUrl });
  try {
    await ensureEvalStaff(adminPool);
    const { corpus, included, missing } = await buildCorpus(
      pool,
      adminPool,
      storageRoot,
      chromaUrl,
      embedding,
    );
    const report = {
      labId,
      embeddings: embeddingsMode,
      corpusVersionId: corpus.id,
      manifestSha256: corpus.manifestSha256,
      documentCount: corpus.documentCount,
      chunkCount: corpus.chunkCount,
      included: included.map((entry) => entry.id),
      missing,
      missingForDevelopmentSets: missingDevelopmentSources(missing),
    };
    writeFileSync(
      join(LAB_DIR, "corpus.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await adminPool.end();
    await pool.end();
  }
}

async function destroy() {
  if (!existsSync(MARKER))
    throw new Error("Eval lab marker is missing; nothing was deleted");
  if (lstatSync(LAB_DIR).isSymbolicLink())
    throw new Error("Eval lab directory is a link; nothing was deleted");
  const { labId, chromaUrl } = resolveEvalLabMarker(
    readFileSync(MARKER, "utf8"),
    process.env,
  );
  const chroma = chromaClient(chromaUrl);
  const owned = assertEvalLabOwnership({
    labId,
    container: dockerLabel("container", CONTAINER),
    volume: dockerLabel("volume", VOLUME),
    collection: await collectionLabel(chroma),
  });
  if (owned.includes("container")) docker(["rm", "--force", CONTAINER]);
  if (owned.includes("volume")) docker(["volume", "rm", VOLUME]);
  if (owned.includes("collection"))
    await chroma.deleteCollection({ name: COLLECTION });
  rmSync(LAB_DIR, { recursive: true, force: true });
  console.log(JSON.stringify({ destroyed: [...owned, "directory"], labId }));
}

if (import.meta.main) {
  const [command, flag, value, ...rest] = process.argv.slice(2);
  try {
    if (command === "destroy" && flag === undefined) await destroy();
    else if (
      command === "create" &&
      flag === "--embeddings" &&
      (value === "fake" || value === "gateway") &&
      rest.length === 0
    )
      await create(value);
    else
      throw new Error(
        "Usage: setup-eval-lab.ts create --embeddings <fake|gateway> | destroy",
      );
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Eval lab failed");
    process.exitCode = 1;
  }
}
