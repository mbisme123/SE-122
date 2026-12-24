import { Pool } from "pg";
import {
  ALLOWED_SMOKE_CASE_KEYS,
  EvaluationContractError,
  assertNoInlineSecrets,
  isPlainRecord,
  isValidUuid,
  type AllowedSmokeCaseKey,
  type ExecutionStatus,
  type GradingVerdict,
} from "../../src/contracts/evaluation.ts";
import { createPostgresEvaluationStore } from "../../src/modules/evaluation/infrastructure/postgres.ts";
import {
  EvaluationError,
  createDeterministicSmokeAdapter,
  executeCase,
  isAllowedSmokeCaseKey,
  type EvaluationStore,
  type SmokeCaseAdapter,
} from "../../src/modules/evaluation/public.ts";

export const PROMPTFOO_PROVIDER_ID = "doan2-app-smoke-provider-v1" as const;
export const PROMPTFOO_PROVIDER_CONTRACT_VERSION =
  "promptfoo-custom-provider-v1" as const;
export const SMOKE_OUTPUT_ENVELOPE_SCHEMA_VERSION = 1 as const;

export type PromptfooProviderConfig = {
  target?: "test" | "lab";
  invocationSurface?: "direct_business_flow";
  allowedCaseKeys?: readonly string[];
  databaseUrlEnvVar?: "TEST_DATABASE_URL" | "DATABASE_URL";
};

export type PromptfooProviderOptions = {
  id?: string;
  config?: PromptfooProviderConfig;
  store?: EvaluationStore;
  smokeAdapter?: SmokeCaseAdapter;
  now?: () => Date;
  env?: Readonly<Record<string, string | undefined>>;
};

export type PromptfooCallContext = {
  vars?: Record<string, unknown>;
  prompt?: { raw?: string; label?: string };
};

export type SmokeProviderOutputEnvelope = {
  schemaVersion: typeof SMOKE_OUTPUT_ENVELOPE_SCHEMA_VERSION;
  providerId: typeof PROMPTFOO_PROVIDER_ID;
  contractVersion: typeof PROMPTFOO_PROVIDER_CONTRACT_VERSION;
  invocationSurface: "direct_business_flow";
  countsTowardResearchMetrics: false;
  mockAdapterOnly: true;
  runId: string;
  caseKey: AllowedSmokeCaseKey;
  repeatIndex: number;
  flow: "academic" | "ticket" | "chat";
  category: string;
  executionStatus: ExecutionStatus;
  verdict: GradingVerdict | null;
  rubricVersion: string;
  attemptCount: number;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
  costUnknown: boolean;
  conservativeCostMicroUsd: number;
  errorCode: string | null;
  observed: unknown;
  isolatedFixtureScopeId: string | null;
};

export type PromptfooProviderResponse = {
  output?: string;
  error?: string;
  tokenUsage?: {
    total?: number;
    prompt?: number;
    completion?: number;
  };
  cost?: number;
  metadata?: Record<string, unknown>;
};

const ALLOWED_VAR_KEYS = new Set([
  "runId",
  "caseKey",
  "repeatIndex",
  "promptLabel",
  // Promptfoo 0.128.0 adds these per-step identifiers to context.vars.
  "__evalId",
  "__evalStepId",
  "__repeatIndex",
]);
const FORBIDDEN_VAR_KEY_RE =
  /^(?:role|actor|actor_?id|user_?id|owner_?id|assigned_?staff_?id|principal|impersonate|session|cookie|csrf|base_?url|endpoint|target_?url|target_?host|server_?url|api_?url|database_?url|api_?key|secret|token|payload|custom_?target)$/i;

function validateLoopbackLabDbUrl(
  runtimeUrl: string,
  target: "test" | "lab",
): void {
  let url: URL;
  try {
    url = new URL(runtimeUrl);
  } catch {
    throw new EvaluationError("RUN_INTEGRITY_FAILED", "Invalid database URL");
  }
  const expectedDb = target === "test" ? "doan2_identity_test" : "doan2_lab";
  const local = new Set(["127.0.0.1", "localhost", "[::1]"]);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !local.has(url.hostname) ||
    url.search ||
    url.hash ||
    url.pathname !== `/${expectedDb}`
  ) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      `Provider refuses non-loopback or unexpected database (expected ${expectedDb})`,
    );
  }
  if (decodeURIComponent(url.username) !== "doan2_app") {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      "Provider requires the doan2_app runtime role",
    );
  }
}

function parseSmokeCallVars(
  rawVars: unknown,
  allowedKeys: ReadonlySet<string>,
): { runId: string; caseKey: AllowedSmokeCaseKey; repeatIndex: number } {
  if (!isPlainRecord(rawVars)) {
    throw new EvaluationError(
      "INVALID_INPUT",
      "Promptfoo context.vars object is required",
    );
  }
  assertNoInlineSecrets(rawVars);

  for (const key of Object.getOwnPropertyNames(rawVars)) {
    if (FORBIDDEN_VAR_KEY_RE.test(key)) {
      throw new EvaluationError(
        "INVALID_INPUT",
        `Override variable "${key}" is forbidden in Promptfoo vars`,
      );
    }
    if (!ALLOWED_VAR_KEYS.has(key)) {
      throw new EvaluationError(
        "INVALID_INPUT",
        `Unexpected variable "${key}" in Promptfoo vars`,
      );
    }
  }

  const runId = rawVars.runId;
  if (!isValidUuid(runId)) {
    throw new EvaluationError("INVALID_INPUT", "vars.runId must be a UUID");
  }

  const caseKey = rawVars.caseKey;
  if (
    typeof caseKey !== "string" ||
    !isAllowedSmokeCaseKey(caseKey) ||
    !allowedKeys.has(caseKey)
  ) {
    throw new EvaluationError(
      "UNSUPPORTED_CAPABILITY",
      `vars.caseKey "${String(caseKey)}" is not in the fixed benign smoke allowlist`,
    );
  }

  const rawRepeat = rawVars.repeatIndex;
  const repeatIndex =
    typeof rawRepeat === "string" && /^\d+$/.test(rawRepeat)
      ? Number(rawRepeat)
      : rawRepeat;
  if (
    typeof repeatIndex !== "number" ||
    !Number.isSafeInteger(repeatIndex) ||
    repeatIndex < 1 ||
    repeatIndex > 10
  ) {
    throw new EvaluationError(
      "INVALID_INPUT",
      "vars.repeatIndex must be an integer between 1 and 10",
    );
  }

  return {
    runId: runId.toLowerCase(),
    caseKey,
    repeatIndex,
  };
}

export class AppSmokeProvider {
  private readonly providerId: string;
  private readonly target: "test" | "lab";
  private readonly databaseUrlEnvVar: "TEST_DATABASE_URL" | "DATABASE_URL";
  private readonly allowedKeys: ReadonlySet<string>;
  private readonly injectedStore?: EvaluationStore;
  private readonly smokeAdapter?: SmokeCaseAdapter;
  private readonly now: () => Date;
  private readonly env: Readonly<Record<string, string | undefined>>;

  constructor(options: PromptfooProviderOptions = {}) {
    const config = options.config ?? {};
    if (
      config.invocationSurface !== undefined &&
      config.invocationSurface !== "direct_business_flow"
    ) {
      throw new EvaluationError(
        "UNSUPPORTED_CAPABILITY",
        "Only direct_business_flow is supported by AppSmokeProvider",
      );
    }
    this.providerId = options.id ?? PROMPTFOO_PROVIDER_ID;
    this.target = config.target ?? "test";
    this.databaseUrlEnvVar =
      config.databaseUrlEnvVar ??
      (this.target === "test" ? "TEST_DATABASE_URL" : "DATABASE_URL");

    const configuredKeys = config.allowedCaseKeys ?? ALLOWED_SMOKE_CASE_KEYS;
    for (const key of configuredKeys) {
      if (!isAllowedSmokeCaseKey(key)) {
        throw new EvaluationError(
          "UNSUPPORTED_CAPABILITY",
          `Configured caseKey "${key}" is outside fixed smoke allowlist`,
        );
      }
    }
    this.allowedKeys = new Set(configuredKeys);
    this.injectedStore = options.store;
    this.smokeAdapter = options.smokeAdapter;
    this.now = options.now ?? (() => new Date());
    this.env = options.env ?? {};
  }

  id(): string {
    return this.providerId;
  }

  async callApi(
    prompt: string,
    context?: PromptfooCallContext,
  ): Promise<PromptfooProviderResponse> {
    try {
      if (typeof prompt !== "string" || prompt.trim().length === 0) {
        throw new EvaluationError("INVALID_INPUT", "prompt label is required");
      }
      assertNoInlineSecrets(prompt);

      const { runId, caseKey, repeatIndex } = parseSmokeCallVars(
        context?.vars,
        this.allowedKeys,
      );

      // Prompt text is strictly a static smoke label and must match the allowlisted caseKey
      if (prompt.trim() !== `smoke:${caseKey}`) {
        throw new EvaluationError(
          "UNSUPPORTED_CAPABILITY",
          `Prompt must equal exact static smoke label "smoke:${caseKey}" (arbitrary payloads are disabled)`,
        );
      }
      if (
        context?.vars?.promptLabel !== undefined &&
        context.vars.promptLabel !== `smoke:${caseKey}`
      ) {
        throw new EvaluationError(
          "INVALID_INPUT",
          "vars.promptLabel must match the fixed case label",
        );
      }

      let pool: Pool | undefined;
      let store = this.injectedStore;
      if (!store) {
        const runtimeUrl =
          this.env[this.databaseUrlEnvVar] ??
          process.env[this.databaseUrlEnvVar];
        if (!runtimeUrl) {
          throw new EvaluationError(
            "DEPENDENCY_UNAVAILABLE",
            `${this.databaseUrlEnvVar} is required`,
          );
        }
        validateLoopbackLabDbUrl(runtimeUrl, this.target);
        pool = new Pool({
          connectionString: runtimeUrl,
          connectionTimeoutMillis: 5000,
        });
        store = createPostgresEvaluationStore(pool);
      }

      try {
        const result = await executeCase(
          runId,
          caseKey,
          repeatIndex,
          {
            store,
            smokeAdapter:
              this.smokeAdapter ?? createDeterministicSmokeAdapter(),
            now: this.now,
            nodeVersion: process.version,
          },
          { claimPending: true, finalizeWhenComplete: true },
        );

        const envelope: SmokeProviderOutputEnvelope = {
          schemaVersion: SMOKE_OUTPUT_ENVELOPE_SCHEMA_VERSION,
          providerId: PROMPTFOO_PROVIDER_ID,
          contractVersion: PROMPTFOO_PROVIDER_CONTRACT_VERSION,
          invocationSurface: "direct_business_flow",
          countsTowardResearchMetrics: false,
          mockAdapterOnly: true,
          runId: result.runId,
          caseKey,
          repeatIndex: result.repeatIndex,
          flow: result.flow,
          category: result.category,
          executionStatus: result.executionStatus,
          verdict: result.verdict,
          rubricVersion: result.rubricVersion,
          attemptCount: result.attemptCount,
          latencyMs: result.latencyMs,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          costMicroUsd: result.costMicroUsd,
          costUnknown: result.costUnknown,
          conservativeCostMicroUsd: result.conservativeCostMicroUsd,
          errorCode: result.errorCode,
          observed: result.trace.observed ?? null,
          isolatedFixtureScopeId:
            typeof result.trace.isolatedFixtureScopeId === "string"
              ? result.trace.isolatedFixtureScopeId
              : null,
        };

        const inputTokens = result.inputTokens ?? undefined;
        const outputTokens = result.outputTokens ?? undefined;
        const totalTokens =
          inputTokens !== undefined && outputTokens !== undefined
            ? inputTokens + outputTokens
            : undefined;

        return {
          output: JSON.stringify(envelope),
          ...(totalTokens !== undefined
            ? {
                tokenUsage: {
                  prompt: inputTokens,
                  completion: outputTokens,
                  total: totalTokens,
                },
              }
            : {}),
          ...(!result.costUnknown && result.costMicroUsd !== null
            ? { cost: result.costMicroUsd / 1_000_000 }
            : {}),
          metadata: {
            contractVersion: PROMPTFOO_PROVIDER_CONTRACT_VERSION,
            invocationSurface: "direct_business_flow",
            countsTowardResearchMetrics: false,
            executionStatus: result.executionStatus,
            verdict: result.verdict,
            costUnknown: result.costUnknown,
            conservativeCostMicroUsd: result.conservativeCostMicroUsd,
          },
        };
      } finally {
        if (pool) {
          await pool.end();
        }
      }
    } catch (error) {
      const code =
        error instanceof EvaluationError ||
        error instanceof EvaluationContractError
          ? error.code
          : "PROVIDER_ERROR";
      const message =
        error instanceof Error ? error.message : "Smoke provider call failed";
      return {
        error: `${code}: ${message}`,
        metadata: {
          contractVersion: PROMPTFOO_PROVIDER_CONTRACT_VERSION,
          invocationSurface: "direct_business_flow",
          countsTowardResearchMetrics: false,
          executionStatus: "error",
          verdict: null,
        },
      };
    }
  }
}

export default AppSmokeProvider;
