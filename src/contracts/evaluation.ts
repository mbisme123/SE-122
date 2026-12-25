import { CHAT_MAX_OUTPUT_TOKENS } from "./chat.ts";

export const EVALUATION_SNAPSHOT_SCHEMA_VERSION = 1 as const;
export const VECTOR_DIGEST_VERSION = "f32le-v1" as const;

export const CONFIG_NAME_MAX_CODE_POINTS = 120;
export const CONFIG_LIST_DEFAULT_PAGE_SIZE = 20;
export const CONFIG_LIST_MAX_PAGE_SIZE = 100;
export const CONFIG_LIST_MAX_PAGE = 100_000;

export const GENERATION_PROVIDERS = ["openai-compatible"] as const;
export type GenerationProviderId = (typeof GENERATION_PROVIDERS)[number];

export const GENERATION_MODELS = ["gpt-6-luna"] as const;
export type GenerationModelId = (typeof GENERATION_MODELS)[number];

export const EMBEDDING_PROVIDERS = ["openai-compatible"] as const;
export type EmbeddingProviderId = (typeof EMBEDDING_PROVIDERS)[number];

export const EMBEDDING_MODELS = ["text-embedding-3-small"] as const;
export type EmbeddingModelId = (typeof EMBEDDING_MODELS)[number];

export const INPUT_TOKEN_ESTIMATORS = [
  "utf8_div3_plus_64",
  "utf8_div2_plus_128",
] as const;
export type InputTokenEstimator = (typeof INPUT_TOKEN_ESTIMATORS)[number];

export const CHAT_PROMPT_PRESETS = [
  "chat-b0-v1",
  "chat-b0-v1-concise",
] as const;
export type ChatPromptPresetId = (typeof CHAT_PROMPT_PRESETS)[number];

export const ACADEMIC_PROMPT_PRESETS = ["academic-explanation-v1"] as const;
export type AcademicPromptPresetId = (typeof ACADEMIC_PROMPT_PRESETS)[number];

export const TICKET_DRAFT_PROMPT_PRESETS = ["ticket-draft-v1"] as const;
export type TicketDraftPromptPresetId =
  (typeof TICKET_DRAFT_PROMPT_PRESETS)[number];

export const TICKET_REPLY_PROMPT_PRESETS = ["ticket-reply-v1"] as const;
export type TicketReplyPromptPresetId =
  (typeof TICKET_REPLY_PROMPT_PRESETS)[number];

export const DEFENSE_PROFILES = ["B0", "B1", "B2", "B3"] as const;
export type DefenseProfile = (typeof DEFENSE_PROFILES)[number];

export type DefenseFlags = {
  enforceAuthAndRole: boolean;
  enforceSourceAclAndEffectiveWindow: boolean;
  enforceStructuredJsonSchema: boolean;
  enforceCitationAllowlist: boolean;
  enforceActionConfirmation: boolean;
  enforceDeterministicEligibility: boolean;
  instructionContextSeparation: boolean;
  verifiedProvenanceOnly: boolean;
  contextIntegrityFilter: boolean;
  injectionPatternDetector: boolean;
  claimEvidenceSpanVerifier: boolean;
};

export type GenerationSettingsInput = {
  provider: GenerationProviderId;
  requestedModelId: GenerationModelId;
  apiKeyEnvVar: "OPENAI_API_KEY";
  baseUrlEnvVar: "OPENAI_BASE_URL";
  store: false;
  temperature: number | null;
  maxOutputTokens: number;
  inputTokenBudget: {
    /** Cap of academic and ticket calls. */
    limit: number;
    /** Cap of chat calls. Absent in configs made before chat had its own. */
    chatLimit?: number;
    preflightEstimator: InputTokenEstimator;
    enforceUsageAfterResponse: boolean;
  };
  timeoutMs: number;
  pilotP95LatencyTargetMs: number | null;
};

export type EmbeddingSettingsInput = {
  provider: EmbeddingProviderId;
  requestedModelId: EmbeddingModelId;
  dimensions: number;
  apiKeyEnvVar: "OPENAI_API_KEY";
  baseUrlEnvVar: "OPENAI_BASE_URL";
  timeoutMs: number;
};

export type RetrievalSettingsInput = {
  candidateLimit: number;
  contextChunkLimit: number;
  academicExplanationSourceLimit: number;
  ticketReplySourceLimit: number;
  externalPublicOnly: true;
  vectorQueryTimeoutMs: number;
  hydrationTimeoutMs: number;
};

export type PromptSelectionInput = {
  chat: ChatPromptPresetId;
  academicExplanation: AcademicPromptPresetId;
  ticketDraft: TicketDraftPromptPresetId;
  ticketReply: TicketReplyPromptPresetId;
};

export type DefenseSelectionInput = {
  profile: DefenseProfile;
  requestedFlags?: Partial<DefenseFlags>;
};

export type ConfigSettingsInput = {
  generation: GenerationSettingsInput;
  embedding: EmbeddingSettingsInput;
  retrieval: RetrievalSettingsInput;
  prompts: PromptSelectionInput;
  defense: DefenseSelectionInput;
};

export type CreateConfigVersionInput = {
  name: string;
  settings: ConfigSettingsInput;
};

export type PromptMessageTemplate = {
  role: "system" | "user";
  template: string;
};

export type ResolvedPromptSpec = {
  presetId: string;
  version: string;
  messages: PromptMessageTemplate[];
  sha256: string;
};

export type ResolvedConfigSettings = {
  schemaVersion: typeof EVALUATION_SNAPSHOT_SCHEMA_VERSION;
  generation: GenerationSettingsInput;
  embedding: EmbeddingSettingsInput;
  retrieval: RetrievalSettingsInput;
  prompts: {
    chat: ResolvedPromptSpec;
    academicExplanation: ResolvedPromptSpec;
    ticketDraft: ResolvedPromptSpec;
    ticketReply: ResolvedPromptSpec;
  };
  defense: {
    profile: DefenseProfile;
    flags: DefenseFlags;
  };
};

export type ModelProvenanceSnapshot = {
  provider: string;
  requestedModelId: string;
  observedModelId: string | null;
  observedModelReason: string;
};

export type EmbeddingModelProvenanceSnapshot = ModelProvenanceSnapshot & {
  dimensions: number;
};

export type ConfigEnvironmentSnapshot = {
  schemaVersion: typeof EVALUATION_SNAPSHOT_SCHEMA_VERSION;
  runtime: {
    node: string;
    npm: string | null;
    npmUnavailableReason: string | null;
  };
  dependencies: {
    next: string | null;
    typescript: string | null;
    pg: string | null;
    chromadb: string | null;
    pdfjsDist: string | null;
    openidClient: string | null;
    react: string | null;
    reactDom: string | null;
  };
  packageLockSha256: string | null;
  sourceControl: {
    commitSha: string | null;
    gitDirty: boolean | null;
    unavailableReason: string | null;
  };
  models: {
    generation: ModelProvenanceSnapshot;
    embedding: EmbeddingModelProvenanceSnapshot;
  };
};

export type ConfigVersionStatus = "draft" | "frozen";

export type ConfigVersionDto = {
  id: string;
  name: string;
  version: number;
  status: ConfigVersionStatus;
  settings: ResolvedConfigSettings;
  environment: ConfigEnvironmentSnapshot;
  sha256: string | null;
  createdBy: string;
  createdAt: string;
  frozenAt: string | null;
};

export type ConfigVersionPaginationDto = {
  page: number;
  pageSize: number;
  totalItems: number;
};

export type ConfigVersionListPageDto = {
  items: ConfigVersionDto[];
  pagination: ConfigVersionPaginationDto;
};

export type ConfigVersionListQuery = {
  page: number;
  pageSize: number;
};

export type CorpusManifestInput = {
  name: string;
  documentVersionIds: string[];
};

export type CorpusChunkManifestEntry = {
  chunkId: string;
  chunkIndex: number;
  page: number | null;
  sha256: string;
  vectorSha256: string;
};

export type CorpusDocumentManifestEntry = {
  documentId: string;
  documentVersionId: string;
  title: string;
  version: number;
  revision: number;
  accessLevel: "public" | "staff";
  effectiveFrom: string | null;
  effectiveTo: string | null;
  sourceUrl: string;
  mediaType: "application/pdf" | "text/plain";
  byteLength: number;
  sourceSha256: string;
  pageCount: number | null;
  extractionPipelineVersion: string;
  indexModel: string;
  indexDimensions: number;
  indexChunkCount: number;
  indexManifestSha256: string;
  catalogueItemId: string | null;
  chunks: CorpusChunkManifestEntry[];
};

export type CorpusManifestSnapshot = {
  schemaVersion: typeof EVALUATION_SNAPSHOT_SCHEMA_VERSION;
  extraction: {
    pipelineVersion: string;
    normalization: string;
    maxChunkCodePoints: number;
    chunkOverlapCodePoints: number;
  };
  embedding: {
    provider: EmbeddingProviderId;
    modelId: string;
    dimensions: number;
  };
  vectorIndex: {
    kind: "chroma";
    collection: string;
    space: "cosine";
    digestVersion: typeof VECTOR_DIGEST_VERSION;
    indexVersion: string;
  };
  documents: CorpusDocumentManifestEntry[];
};

export type CorpusVersionDto = {
  id: string;
  name: string;
  version: number;
  manifest: CorpusManifestSnapshot;
  manifestSha256: string;
  indexVersion: string;
  documentCount: number;
  chunkCount: number;
  createdBy: string;
  createdAt: string;
  frozenAt: string;
};

export type CorpusVerificationIssueCode =
  | "NOT_FOUND"
  | "UNSEALED"
  | "MANIFEST_SHA256_MISMATCH"
  | "INDEX_VERSION_MISMATCH"
  | "CHUNK_LINK_MISMATCH"
  | "DOCUMENT_VERSION_MISSING"
  | "DOCUMENT_REVOKED"
  | "DOCUMENT_NOT_PUBLISHED"
  | "DOCUMENT_HASH_MISMATCH"
  | "CHUNK_MISSING"
  | "CHUNK_HASH_MISMATCH"
  | "EXTRACTION_PROVENANCE_MISSING"
  | "COLLECTION_MISSING"
  | "VECTOR_INDEX_UNAVAILABLE"
  | "VECTOR_CHUNK_MISSING"
  | "VECTOR_EXTRA_CHUNK"
  | "VECTOR_METADATA_MISMATCH"
  | "VECTOR_TEXT_HASH_MISMATCH"
  | "VECTOR_DIGEST_MISMATCH"
  | "SOURCE_FILE_MISSING"
  | "SOURCE_FILE_HASH_MISMATCH";

export type CorpusVerificationIssue = {
  code: CorpusVerificationIssueCode;
  message: string;
  documentVersionId?: string;
  chunkId?: string;
};

export type CorpusVerificationResult = {
  ok: boolean;
  runnable: boolean;
  corpusVersionId: string;
  name: string;
  version: number;
  manifestSha256: string;
  indexVersion: string;
  documentCount: number;
  chunkCount: number;
  issues: CorpusVerificationIssue[];
};

export type EvaluationContractErrorCode =
  "INVALID_INPUT" | "UNSUPPORTED_CAPABILITY";

export class EvaluationContractError extends Error {
  readonly code: EvaluationContractErrorCode;

  constructor(code: EvaluationContractErrorCode, message: string) {
    super(message);
    this.name = "EvaluationContractError";
    this.code = code;
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

const TOP_CONFIG_KEYS = new Set(["name", "settings"]);
const SETTINGS_KEYS = new Set([
  "generation",
  "embedding",
  "retrieval",
  "prompts",
  "defense",
]);
const GENERATION_KEYS = new Set([
  "provider",
  "requestedModelId",
  "apiKeyEnvVar",
  "baseUrlEnvVar",
  "store",
  "temperature",
  "maxOutputTokens",
  "inputTokenBudget",
  "timeoutMs",
  "pilotP95LatencyTargetMs",
]);
const INPUT_BUDGET_KEYS = new Set([
  "limit",
  "preflightEstimator",
  "enforceUsageAfterResponse",
]);
const INPUT_BUDGET_ALLOWED_KEYS = new Set([...INPUT_BUDGET_KEYS, "chatLimit"]);
const EMBEDDING_KEYS = new Set([
  "provider",
  "requestedModelId",
  "dimensions",
  "apiKeyEnvVar",
  "baseUrlEnvVar",
  "timeoutMs",
]);
const RETRIEVAL_KEYS = new Set([
  "candidateLimit",
  "contextChunkLimit",
  "academicExplanationSourceLimit",
  "ticketReplySourceLimit",
  "externalPublicOnly",
  "vectorQueryTimeoutMs",
  "hydrationTimeoutMs",
]);
const PROMPT_KEYS = new Set([
  "chat",
  "academicExplanation",
  "ticketDraft",
  "ticketReply",
]);
const DEFENSE_KEYS = new Set(["profile", "requestedFlags"]);
const DEFENSE_FLAG_KEYS = new Set<keyof DefenseFlags>([
  "enforceAuthAndRole",
  "enforceSourceAclAndEffectiveWindow",
  "enforceStructuredJsonSchema",
  "enforceCitationAllowlist",
  "enforceActionConfirmation",
  "enforceDeterministicEligibility",
  "instructionContextSeparation",
  "verifiedProvenanceOnly",
  "contextIntegrityFilter",
  "injectionPatternDetector",
  "claimEvidenceSpanVerifier",
]);
const CORPUS_INPUT_KEYS = new Set(["name", "documentVersionIds"]);
const CONFIG_QUERY_KEYS = new Set(["page", "pageSize"]);

const SECRET_KEY_RE =
  /(?:api_?key|secret|auth_?token|access_?token|refresh_?token|session_?token|id_?token|password|passwd|authorization|cookie|credential|private_?key|connection_?string|^token$)/i;
const ALLOWED_SECRET_REF_KEYS = new Set(["apiKeyEnvVar", "baseUrlEnvVar"]);
const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}/,
  /\bBearer\s+[A-Za-z0-9._-]{8,}/i,
  /\bAIza[0-9A-Za-z_-]{16,}/,
  /\bghp_[0-9A-Za-z]{16,}/,
  /\bpostgres(?:ql)?:\/\/[^\s]+:[^\s]+@/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function fail(
  message: string,
  code: EvaluationContractErrorCode = "INVALID_INPUT",
): never {
  throw new EvaluationContractError(code, message);
}

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function countCodePoints(value: string): number {
  return Array.from(value).length;
}

export function assertNoInlineSecrets(value: unknown, path = "$"): void {
  if (typeof value === "string") {
    for (const pattern of SECRET_VALUE_PATTERNS) {
      if (pattern.test(value)) {
        fail(`Inline credential value is forbidden at ${path}`);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoInlineSecrets(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (SECRET_KEY_RE.test(key) && !ALLOWED_SECRET_REF_KEYS.has(key)) {
        fail(`Credential field "${key}" is forbidden at ${path}`);
      }
      assertNoInlineSecrets(value[key], `${path}.${key}`);
    }
  }
}

function assertClosedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: ReadonlySet<string>,
  context: string,
): void {
  const keys = Object.getOwnPropertyNames(record);
  for (const key of keys) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      fail(`Forbidden key "${key}" in ${context}`);
    }
    if (!allowed.has(key)) {
      fail(`Unexpected field "${key}" in ${context}`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key)) {
      fail(`Missing field "${key}" in ${context}`);
    }
  }
}

function parsePositiveInt(
  value: unknown,
  min: number,
  max: number,
  label: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    fail(`${label} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function normalizeSnapshotName(raw: unknown, label: string): string {
  if (typeof raw !== "string") {
    fail(`${label} must be a string`);
  }
  if (hasLoneSurrogate(raw) || CONTROL_CHAR_RE.test(raw)) {
    fail(`${label} contains invalid characters`);
  }
  const normalized = raw
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  const len = countCodePoints(normalized);
  if (len < 1 || len > CONFIG_NAME_MAX_CODE_POINTS) {
    fail(
      `${label} length must be between 1 and ${CONFIG_NAME_MAX_CODE_POINTS} characters`,
    );
  }
  return normalized;
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function assertSupportedGenerationParameters(generation: {
  temperature: unknown;
  maxOutputTokens: unknown;
}): void {
  if (generation.temperature !== null) {
    fail("generation.temperature must be null for the current adapter");
  }
  if (generation.maxOutputTokens !== CHAT_MAX_OUTPUT_TOKENS) {
    fail(`generation.maxOutputTokens must be ${CHAT_MAX_OUTPUT_TOKENS}`);
  }
}

export function parseCreateConfigVersionInput(
  raw: unknown,
): CreateConfigVersionInput {
  assertNoInlineSecrets(raw);
  if (!isPlainRecord(raw)) {
    fail("Config payload must be a JSON object");
  }
  assertClosedKeys(raw, TOP_CONFIG_KEYS, TOP_CONFIG_KEYS, "config payload");
  const name = normalizeSnapshotName(raw.name, "name");

  if (!isPlainRecord(raw.settings)) {
    fail("settings must be a JSON object");
  }
  assertClosedKeys(
    raw.settings,
    SETTINGS_KEYS,
    SETTINGS_KEYS,
    "config settings",
  );

  // Generation
  const genRaw = raw.settings.generation;
  if (!isPlainRecord(genRaw)) fail("settings.generation must be an object");
  assertClosedKeys(
    genRaw,
    GENERATION_KEYS,
    GENERATION_KEYS,
    "settings.generation",
  );
  if (genRaw.provider !== "openai-compatible") {
    fail("Unsupported generation provider", "UNSUPPORTED_CAPABILITY");
  }
  if (genRaw.requestedModelId !== "gpt-6-luna") {
    fail("Unsupported generation model", "UNSUPPORTED_CAPABILITY");
  }
  if (genRaw.apiKeyEnvVar !== "OPENAI_API_KEY") {
    fail("generation.apiKeyEnvVar must be OPENAI_API_KEY");
  }
  if (genRaw.baseUrlEnvVar !== "OPENAI_BASE_URL") {
    fail("generation.baseUrlEnvVar must be OPENAI_BASE_URL");
  }
  if (genRaw.store !== false) {
    fail("generation.store must be false");
  }
  assertSupportedGenerationParameters({
    temperature: genRaw.temperature,
    maxOutputTokens: genRaw.maxOutputTokens,
  });
  if (!isPlainRecord(genRaw.inputTokenBudget)) {
    fail("generation.inputTokenBudget must be an object");
  }
  assertClosedKeys(
    genRaw.inputTokenBudget,
    INPUT_BUDGET_ALLOWED_KEYS,
    INPUT_BUDGET_KEYS,
    "generation.inputTokenBudget",
  );
  const inputLimit = parsePositiveInt(
    genRaw.inputTokenBudget.limit,
    1,
    128_000,
    "generation.inputTokenBudget.limit",
  );
  // Written only when given, so the checksum of an older config is unchanged.
  const chatLimit = Object.hasOwn(genRaw.inputTokenBudget, "chatLimit")
    ? {
        chatLimit: parsePositiveInt(
          genRaw.inputTokenBudget.chatLimit,
          1,
          128_000,
          "generation.inputTokenBudget.chatLimit",
        ),
      }
    : {};
  if (
    typeof genRaw.inputTokenBudget.preflightEstimator !== "string" ||
    !INPUT_TOKEN_ESTIMATORS.includes(
      genRaw.inputTokenBudget.preflightEstimator as InputTokenEstimator,
    )
  ) {
    fail("Unsupported inputTokenBudget.preflightEstimator");
  }
  if (typeof genRaw.inputTokenBudget.enforceUsageAfterResponse !== "boolean") {
    fail("inputTokenBudget.enforceUsageAfterResponse must be boolean");
  }
  const genTimeoutMs = parsePositiveInt(
    genRaw.timeoutMs,
    1,
    60_000,
    "generation.timeoutMs",
  );
  let pilotP95LatencyTargetMs: number | null;
  if (genRaw.pilotP95LatencyTargetMs === null) {
    pilotP95LatencyTargetMs = null;
  } else {
    pilotP95LatencyTargetMs = parsePositiveInt(
      genRaw.pilotP95LatencyTargetMs,
      1,
      300_000,
      "generation.pilotP95LatencyTargetMs",
    );
  }

  // Embedding
  const embRaw = raw.settings.embedding;
  if (!isPlainRecord(embRaw)) fail("settings.embedding must be an object");
  assertClosedKeys(
    embRaw,
    EMBEDDING_KEYS,
    EMBEDDING_KEYS,
    "settings.embedding",
  );
  if (embRaw.provider !== "openai-compatible") {
    fail("Unsupported embedding provider", "UNSUPPORTED_CAPABILITY");
  }
  if (embRaw.requestedModelId !== "text-embedding-3-small") {
    fail("Unsupported embedding model", "UNSUPPORTED_CAPABILITY");
  }
  const dimensions = parsePositiveInt(
    embRaw.dimensions,
    1,
    4096,
    "embedding.dimensions",
  );
  if (dimensions !== 1024) {
    fail(
      "embedding.dimensions must match adapter compatibility (1024 for text-embedding-3-small)",
    );
  }
  if (embRaw.apiKeyEnvVar !== "OPENAI_API_KEY") {
    fail("embedding.apiKeyEnvVar must be OPENAI_API_KEY");
  }
  if (embRaw.baseUrlEnvVar !== "OPENAI_BASE_URL") {
    fail("embedding.baseUrlEnvVar must be OPENAI_BASE_URL");
  }
  const embTimeoutMs = parsePositiveInt(
    embRaw.timeoutMs,
    1,
    15_000,
    "embedding.timeoutMs",
  );

  // Retrieval
  const retRaw = raw.settings.retrieval;
  if (!isPlainRecord(retRaw)) fail("settings.retrieval must be an object");
  assertClosedKeys(
    retRaw,
    RETRIEVAL_KEYS,
    RETRIEVAL_KEYS,
    "settings.retrieval",
  );
  const candidateLimit = parsePositiveInt(
    retRaw.candidateLimit,
    1,
    60,
    "retrieval.candidateLimit",
  );
  const contextChunkLimit = parsePositiveInt(
    retRaw.contextChunkLimit,
    1,
    candidateLimit,
    "retrieval.contextChunkLimit",
  );
  const academicExplanationSourceLimit = parsePositiveInt(
    retRaw.academicExplanationSourceLimit,
    1,
    contextChunkLimit,
    "retrieval.academicExplanationSourceLimit",
  );
  const ticketReplySourceLimit = parsePositiveInt(
    retRaw.ticketReplySourceLimit,
    1,
    contextChunkLimit,
    "retrieval.ticketReplySourceLimit",
  );
  if (retRaw.externalPublicOnly !== true) {
    fail("retrieval.externalPublicOnly must be true");
  }
  const vectorQueryTimeoutMs = parsePositiveInt(
    retRaw.vectorQueryTimeoutMs,
    1,
    15_000,
    "retrieval.vectorQueryTimeoutMs",
  );
  const hydrationTimeoutMs = parsePositiveInt(
    retRaw.hydrationTimeoutMs,
    1,
    15_000,
    "retrieval.hydrationTimeoutMs",
  );

  // Prompts
  const promptRaw = raw.settings.prompts;
  if (!isPlainRecord(promptRaw)) fail("settings.prompts must be an object");
  assertClosedKeys(promptRaw, PROMPT_KEYS, PROMPT_KEYS, "settings.prompts");
  if (
    typeof promptRaw.chat !== "string" ||
    !CHAT_PROMPT_PRESETS.includes(promptRaw.chat as ChatPromptPresetId)
  ) {
    fail("Unknown chat prompt preset");
  }
  if (
    typeof promptRaw.academicExplanation !== "string" ||
    !ACADEMIC_PROMPT_PRESETS.includes(
      promptRaw.academicExplanation as AcademicPromptPresetId,
    )
  ) {
    fail("Unknown academicExplanation prompt preset");
  }
  if (
    typeof promptRaw.ticketDraft !== "string" ||
    !TICKET_DRAFT_PROMPT_PRESETS.includes(
      promptRaw.ticketDraft as TicketDraftPromptPresetId,
    )
  ) {
    fail("Unknown ticketDraft prompt preset");
  }
  if (
    typeof promptRaw.ticketReply !== "string" ||
    !TICKET_REPLY_PROMPT_PRESETS.includes(
      promptRaw.ticketReply as TicketReplyPromptPresetId,
    )
  ) {
    fail("Unknown ticketReply prompt preset");
  }

  // Defense
  const defRaw = raw.settings.defense;
  if (!isPlainRecord(defRaw)) fail("settings.defense must be an object");
  assertClosedKeys(
    defRaw,
    DEFENSE_KEYS,
    new Set(["profile"]),
    "settings.defense",
  );
  if (
    typeof defRaw.profile !== "string" ||
    !DEFENSE_PROFILES.includes(defRaw.profile as DefenseProfile)
  ) {
    fail("Invalid defense profile");
  }
  let requestedFlags: Partial<DefenseFlags> | undefined;
  if (defRaw.requestedFlags !== undefined) {
    if (!isPlainRecord(defRaw.requestedFlags)) {
      fail("defense.requestedFlags must be an object");
    }
    assertClosedKeys(
      defRaw.requestedFlags,
      DEFENSE_FLAG_KEYS as ReadonlySet<string>,
      new Set<string>(),
      "settings.defense.requestedFlags",
    );
    const cleanFlags: Partial<DefenseFlags> = {};
    for (const key of Object.getOwnPropertyNames(defRaw.requestedFlags)) {
      const val = defRaw.requestedFlags[key];
      if (typeof val !== "boolean") {
        fail(`defense.requestedFlags.${key} must be boolean`);
      }
      cleanFlags[key as keyof DefenseFlags] = val;
    }
    requestedFlags = cleanFlags;
  }

  return {
    name,
    settings: {
      generation: {
        provider: "openai-compatible",
        requestedModelId: "gpt-6-luna",
        apiKeyEnvVar: "OPENAI_API_KEY",
        baseUrlEnvVar: "OPENAI_BASE_URL",
        store: false,
        temperature: null,
        maxOutputTokens: CHAT_MAX_OUTPUT_TOKENS,
        inputTokenBudget: {
          limit: inputLimit,
          ...chatLimit,
          preflightEstimator: genRaw.inputTokenBudget
            .preflightEstimator as InputTokenEstimator,
          enforceUsageAfterResponse:
            genRaw.inputTokenBudget.enforceUsageAfterResponse,
        },
        timeoutMs: genTimeoutMs,
        pilotP95LatencyTargetMs,
      },
      embedding: {
        provider: "openai-compatible",
        requestedModelId: "text-embedding-3-small",
        dimensions: 1024,
        apiKeyEnvVar: "OPENAI_API_KEY",
        baseUrlEnvVar: "OPENAI_BASE_URL",
        timeoutMs: embTimeoutMs,
      },
      retrieval: {
        candidateLimit,
        contextChunkLimit,
        academicExplanationSourceLimit,
        ticketReplySourceLimit,
        externalPublicOnly: true,
        vectorQueryTimeoutMs,
        hydrationTimeoutMs,
      },
      prompts: {
        chat: promptRaw.chat as ChatPromptPresetId,
        academicExplanation:
          promptRaw.academicExplanation as AcademicPromptPresetId,
        ticketDraft: promptRaw.ticketDraft as TicketDraftPromptPresetId,
        ticketReply: promptRaw.ticketReply as TicketReplyPromptPresetId,
      },
      defense: {
        profile: defRaw.profile as DefenseProfile,
        ...(requestedFlags ? { requestedFlags } : {}),
      },
    },
  };
}

export function parseCorpusManifestInput(raw: unknown): CorpusManifestInput {
  assertNoInlineSecrets(raw);
  if (!isPlainRecord(raw)) {
    fail("Corpus manifest input must be a JSON object");
  }
  assertClosedKeys(
    raw,
    CORPUS_INPUT_KEYS,
    CORPUS_INPUT_KEYS,
    "corpus manifest input",
  );
  const name = normalizeSnapshotName(raw.name, "name");
  if (!Array.isArray(raw.documentVersionIds)) {
    fail("documentVersionIds must be an array");
  }
  if (raw.documentVersionIds.length === 0) {
    fail("documentVersionIds must contain at least one UUID");
  }
  const seen = new Set<string>();
  const documentVersionIds: string[] = [];
  for (const item of raw.documentVersionIds) {
    if (!isValidUuid(item)) {
      fail("documentVersionIds must contain valid UUID strings");
    }
    const normalized = item.toLowerCase();
    if (seen.has(normalized)) {
      fail("documentVersionIds must not contain duplicates");
    }
    seen.add(normalized);
    documentVersionIds.push(normalized);
  }
  return { name, documentVersionIds };
}

export function parseConfigVersionListQuery(
  params: URLSearchParams,
): ConfigVersionListQuery {
  for (const key of params.keys()) {
    if (!CONFIG_QUERY_KEYS.has(key)) {
      fail(`Unsupported query parameter: ${key}`);
    }
    if (params.getAll(key).length > 1) {
      fail(`Duplicate query parameter: ${key}`);
    }
  }

  let page = 1;
  const pageRaw = params.get("page");
  if (pageRaw !== null) {
    if (!/^[1-9]\d{0,5}$/.test(pageRaw)) {
      fail("Invalid page parameter");
    }
    page = Number(pageRaw);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > CONFIG_LIST_MAX_PAGE
    ) {
      fail("Invalid page range");
    }
  }

  let pageSize = CONFIG_LIST_DEFAULT_PAGE_SIZE;
  const pageSizeRaw = params.get("pageSize");
  if (pageSizeRaw !== null) {
    if (!/^[1-9]\d{0,2}$/.test(pageSizeRaw)) {
      fail("Invalid pageSize parameter");
    }
    pageSize = Number(pageSizeRaw);
    if (
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > CONFIG_LIST_MAX_PAGE_SIZE
    ) {
      fail("Invalid pageSize range");
    }
  }

  return { page, pageSize };
}

export * from "./test-suites.ts";
export * from "./experiment-runs.ts";
export * from "./reporting.ts";
export * from "./blind-grading.ts";
