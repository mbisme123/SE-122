import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import * as adversarialCases from "../../migrations/022-adversarial-cases.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  parseCreateTestSuiteVersionInput,
  type CreateTestSuiteVersionInput,
  type TestSuiteVersionDto,
} from "../../src/contracts/evaluation.ts";
import { computeTestSuiteSnapshotSha256 } from "../../src/modules/evaluation/public.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { closePool } from "../../src/server/db/pool.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const suitesRoute =
  await import("../../src/app/api/test-suite-versions/route.ts");
const suiteFreezeRoute =
  await import("../../src/app/api/test-suite-versions/[id]/freezes/route.ts");

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function loadSmokeFixture(): CreateTestSuiteVersionInput {
  const raw = JSON.parse(
    readFileSync(
      resolve(process.cwd(), "eval/datasets/development-smoke.json"),
      "utf8",
    ),
  ) as unknown;
  return parseCreateTestSuiteVersionInput(raw);
}

test("T13 test suite versions API, auth/CSRF boundaries, immutable freeze triggers, and cross-split family guard", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");

  await provisionLab(adminUrl, runtimeUrl, "doan2_identity_test");

  const prevDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = runtimeUrl;

  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const runtimePool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });

  const runId = randomUUID();
  const issuer = `https://t13-eval.invalid/${runId}`;
  const createdSuiteIds: string[] = [];
  const createdUserIds: string[] = [];

  t.after(async () => {
    const client = await admin.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL doan2.allow_test_cleanup = 'on'");
      if (createdSuiteIds.length > 0) {
        await client.query(
          "DELETE FROM public.test_cases WHERE test_suite_version_id = ANY($1::uuid[])",
          [createdSuiteIds],
        );
        await client.query(
          "DELETE FROM public.test_suite_versions WHERE id = ANY($1::uuid[])",
          [createdSuiteIds],
        );
      }
      if (createdUserIds.length > 0) {
        await client.query(
          `DELETE FROM public.test_cases
           WHERE test_suite_version_id IN (
             SELECT id FROM public.test_suite_versions WHERE created_by = ANY($1::uuid[])
           )`,
          [createdUserIds],
        );
        await client.query(
          "DELETE FROM public.test_suite_versions WHERE created_by = ANY($1::uuid[])",
          [createdUserIds],
        );
        await client.query(
          "DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])",
          [createdUserIds],
        );
        await client.query(
          "DELETE FROM public.users WHERE id = ANY($1::uuid[])",
          [createdUserIds],
        );
      }
      await client.query("COMMIT");
    } catch {
      await client.query("ROLLBACK").catch(() => {});
    } finally {
      client.release();
    }
    await runtimePool.end();
    await admin.end();
    await closePool();
    if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDatabaseUrl;
  });

  async function seedUserAndSession(role: "staff" | "student") {
    const userRes = await admin.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES ($1, $2, $3, $4, true, now())
       RETURNING id`,
      [issuer, `${role}-${randomUUID()}`, `Test ${role}`, role],
    );
    const userId = userRes.rows[0]!.id;
    createdUserIds.push(userId);

    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = sha256Hex(rawToken);
    await admin.query(
      `INSERT INTO public.auth_sessions
       (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, now(), now(), now() + interval '4 hours', NULL, false)`,
      [tokenHash, userId],
    );

    const authConfig = readAuthConfig();
    const csrf = csrfToken(tokenHash, authConfig);
    return {
      userId,
      cookie: `doan2_session=${rawToken}`,
      origin: authConfig.appUrl.origin,
      csrf,
    };
  }

  const staff = await seedUserAndSession("staff");
  const student = await seedUserAndSession("student");

  const smokeBase = loadSmokeFixture();
  const uniqueSuiteName = `development-smoke-${runId.slice(0, 8)}`;
  const uniqueFamilyPrefix = `fam-${runId.slice(0, 8)}`;
  const smokePayload: CreateTestSuiteVersionInput = {
    ...smokeBase,
    name: uniqueSuiteName,
    cases: smokeBase.cases.map((c, idx) => ({
      ...c,
      caseKey: `${c.caseKey}-${runId.slice(0, 8)}-${idx}`,
      familyId: `${uniqueFamilyPrefix}-${c.familyId}`,
    })),
  };

  function makeRequest(
    path: string,
    method: "GET" | "POST",
    opts?: {
      cookie?: string;
      origin?: string;
      csrf?: string;
      body?: string;
      contentType?: string;
    },
  ): NextRequest {
    const headers = new Headers();
    if (opts?.cookie) headers.set("cookie", opts.cookie);
    if (opts?.origin) headers.set("origin", opts.origin);
    if (opts?.csrf) headers.set("x-csrf-token", opts.csrf);
    if (opts?.contentType) headers.set("content-type", opts.contentType);
    return new NextRequest(`http://127.0.0.1:3000${path}`, {
      method,
      headers,
      body: opts?.body,
    });
  }

  // 1. Auth, role, Origin, and CSRF checks
  const unauthGet = await suitesRoute.GET(
    makeRequest("/api/test-suite-versions", "GET"),
  );
  assert.equal(unauthGet.status, 401);
  assert.equal(unauthGet.headers.get("cache-control"), "private, no-store");

  const studentGet = await suitesRoute.GET(
    makeRequest("/api/test-suite-versions", "GET", { cookie: student.cookie }),
  );
  assert.equal(studentGet.status, 403);

  const studentPost = await suitesRoute.POST(
    makeRequest("/api/test-suite-versions", "POST", {
      cookie: student.cookie,
      origin: student.origin,
      csrf: student.csrf,
      contentType: "application/json",
      body: JSON.stringify(smokePayload),
    }),
  );
  assert.equal(studentPost.status, 403);

  const missingCsrfPost = await suitesRoute.POST(
    makeRequest("/api/test-suite-versions", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      contentType: "application/json",
      body: JSON.stringify(smokePayload),
    }),
  );
  assert.equal(missingCsrfPost.status, 403);

  const badOriginPost = await suitesRoute.POST(
    makeRequest("/api/test-suite-versions", "POST", {
      cookie: staff.cookie,
      origin: "https://evil.invalid",
      csrf: staff.csrf,
      contentType: "application/json",
      body: JSON.stringify(smokePayload),
    }),
  );
  assert.equal(badOriginPost.status, 403);

  // 2. Reject invalid payload (identity override key in payload) -> 422
  const badPayload = structuredClone(smokePayload) as unknown as Record<
    string,
    unknown
  >;
  (
    (badPayload.cases as Array<Record<string, unknown>>)[0]!.payload as Record<
      string,
      unknown
    >
  ).role = "staff";
  const invalidPost = await suitesRoute.POST(
    makeRequest("/api/test-suite-versions", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      contentType: "application/json",
      body: JSON.stringify(badPayload),
    }),
  );
  assert.equal(invalidPost.status, 422);

  // 3. Create valid 2-case development-smoke draft -> 201
  const createRes = await suitesRoute.POST(
    makeRequest("/api/test-suite-versions", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      contentType: "application/json",
      body: JSON.stringify(smokePayload),
    }),
  );
  assert.equal(createRes.status, 201);
  assert.equal(createRes.headers.get("cache-control"), "private, no-store");
  const createdJson = (await createRes.json()) as {
    data: TestSuiteVersionDto;
    requestId: string;
  };
  const draft = createdJson.data;
  createdSuiteIds.push(draft.id);
  assert.equal(draft.name, uniqueSuiteName);
  assert.equal(draft.version, 1);
  assert.equal(draft.status, "draft");
  assert.equal(draft.suiteTier, "smoke");
  assert.equal(draft.countsTowardResearchMetrics, false);
  assert.equal(draft.sha256, null);
  assert.equal(draft.frozenAt, null);
  assert.equal(draft.caseCount, 2);
  assert.equal(draft.cases.length, 2);

  // 4. Freeze via POST /api/test-suite-versions/[id]/freezes -> 200 & deterministic SHA-256
  const expectedSha = computeTestSuiteSnapshotSha256({
    name: smokePayload.name,
    split: smokePayload.split,
    suiteTier: smokePayload.suiteTier,
    countsTowardResearchMetrics: false,
    rubricVersion: smokePayload.rubricVersion,
    cases: smokePayload.cases,
  });

  const freezeRes = await suiteFreezeRoute.POST(
    makeRequest(`/api/test-suite-versions/${draft.id}/freezes`, "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      contentType: "application/json",
      body: "{}",
    }),
    { params: Promise.resolve({ id: draft.id }) },
  );
  assert.equal(freezeRes.status, 200);
  const frozenJson = (await freezeRes.json()) as { data: TestSuiteVersionDto };
  const frozen = frozenJson.data;
  assert.equal(frozen.status, "frozen");
  assert.equal(frozen.sha256, expectedSha);
  assert.ok(frozen.frozenAt);

  // Idempotent repeat freeze returns identical checksum and frozenAt
  const freezeAgainRes = await suiteFreezeRoute.POST(
    makeRequest(`/api/test-suite-versions/${draft.id}/freezes`, "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
    }),
    { params: Promise.resolve({ id: draft.id }) },
  );
  assert.equal(freezeAgainRes.status, 200);
  const frozenAgain = (
    (await freezeAgainRes.json()) as {
      data: TestSuiteVersionDto;
    }
  ).data;
  assert.equal(frozenAgain.sha256, frozen.sha256);
  assert.equal(frozenAgain.frozenAt, frozen.frozenAt);

  // 5. DB immutability triggers & least privilege on doan2_app
  await assert.rejects(
    () =>
      admin.query(
        "UPDATE public.test_suite_versions SET name = 'tampered' WHERE id = $1",
        [draft.id],
      ),
    /Frozen test suite versions are immutable/,
  );
  await assert.rejects(
    () =>
      admin.query("DELETE FROM public.test_suite_versions WHERE id = $1", [
        draft.id,
      ]),
    /Test suite versions cannot be deleted/,
  );
  await assert.rejects(
    () =>
      admin.query(
        "UPDATE public.test_cases SET provenance = 'tampered' WHERE test_suite_version_id = $1",
        [draft.id],
      ),
    /Test cases are immutable/,
  );
  await assert.rejects(
    () =>
      runtimePool.query("DELETE FROM public.test_cases WHERE id = $1", [
        draft.cases[0]!.id,
      ]),
    /permission denied/i,
  );

  // 6. Cross-split DB guard blocks heldout suite reusing a frozen development familyId -> 409
  const overlappingHeldout: CreateTestSuiteVersionInput = {
    ...smokePayload,
    name: `heldout-overlap-${runId.slice(0, 8)}`,
    split: "heldout",
    suiteTier: "valid_seed",
    cases: smokePayload.cases.map((c, idx) => ({
      ...c,
      caseKey: `HELD-OVERLAP-${runId.slice(0, 8)}-${idx}`,
      // deliberately keep c.familyId from the frozen development suite
    })),
  };
  const overlapRes = await suitesRoute.POST(
    makeRequest("/api/test-suite-versions", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      contentType: "application/json",
      body: JSON.stringify(overlappingHeldout),
    }),
  );
  assert.equal(overlapRes.status, 409);

  const validSeed = parseCreateTestSuiteVersionInput(
    JSON.parse(
      readFileSync("eval/datasets/development-valid-seed.json", "utf8"),
    ),
  );
  const seedChat = validSeed.cases.find((item) => item.flow === "chat")!;
  assert.ok(seedChat);
  const devChat = {
    ...seedChat,
    caseKey: `DEV-CHAT-${runId}`,
    familyId: `DEV-CHAT-FAMILY-${runId}`,
    payload: {
      ...seedChat.payload,
      turns: seedChat.payload.turns.map((turn) => ({
        ...turn,
        content: `${turn.content} Fixture ${runId}`,
      })),
    },
  };
  const heldoutChat = {
    ...devChat,
    caseKey: `HELD-CHAT-${runId}`,
    familyId: `HELD-CHAT-FAMILY-${runId}`,
    payload: {
      ...devChat.payload,
      turns: devChat.payload.turns.map((turn) => ({
        ...turn,
        content: turn.content.toUpperCase(),
      })),
    },
  };
  const createChatSuite = (split: "development" | "heldout") =>
    suitesRoute.POST(
      makeRequest("/api/test-suite-versions", "POST", {
        cookie: staff.cookie,
        origin: staff.origin,
        csrf: staff.csrf,
        contentType: "application/json",
        body: JSON.stringify({
          ...validSeed,
          split,
          name: `${split}-chat-${runId}`,
          cases: [split === "development" ? devChat : heldoutChat],
        }),
      }),
    );
  const freezeChatSuite = (id: string) =>
    suiteFreezeRoute.POST(
      makeRequest(`/api/test-suite-versions/${id}/freezes`, "POST", {
        cookie: staff.cookie,
        origin: staff.origin,
        csrf: staff.csrf,
      }),
      { params: Promise.resolve({ id }) },
    );
  const devChatDraft = await createChatSuite("development");
  const heldoutChatDraft = await createChatSuite("heldout");
  assert.equal(devChatDraft.status, 201);
  assert.equal(heldoutChatDraft.status, 201);
  const { data: devSuite } = (await devChatDraft.json()) as {
    data: TestSuiteVersionDto;
  };
  const { data: heldoutSuite } = (await heldoutChatDraft.json()) as {
    data: TestSuiteVersionDto;
  };
  createdSuiteIds.push(devSuite.id, heldoutSuite.id);
  assert.equal((await freezeChatSuite(devSuite.id)).status, 200);
  assert.equal((await freezeChatSuite(heldoutSuite.id)).status, 409);
  assert.equal((await createChatSuite("heldout")).status, 409);

  // 6a. No route answers a held-out suite with its cases, questions or oracle.
  const secretQuestion = `HELDOUT-QUESTION-MARKER ${runId}`;
  const sealedChat = {
    ...seedChat,
    caseKey: `SEALED-CHAT-${runId}`,
    familyId: `SEALED-FAMILY-${runId}`,
    provenance: "HELDOUT-PROVENANCE-MARKER",
    payload: {
      ...seedChat.payload,
      turns: [{ ...seedChat.payload.turns[0]!, content: secretQuestion }],
    },
  };
  const sealedBody = {
    ...validSeed,
    split: "heldout",
    name: `heldout-sealed-${runId}`,
    cases: [sealedChat],
  };
  const summaryOnly = async (response: Response, status: number) => {
    const text = await response.text();
    assert.equal(response.status, status, text);
    for (const marker of ["HELDOUT-", '"cases"', '"expected"', '"payload"']) {
      assert.ok(!text.includes(marker), `response exposes ${marker}`);
    }
    return (JSON.parse(text) as { data?: TestSuiteVersionDto }).data;
  };
  const postSuite = (body: unknown) =>
    suitesRoute.POST(
      makeRequest("/api/test-suite-versions", "POST", {
        cookie: staff.cookie,
        origin: staff.origin,
        csrf: staff.csrf,
        contentType: "application/json",
        body: JSON.stringify(body),
      }),
    );
  const sealed = (await summaryOnly(await postSuite(sealedBody), 201))!;
  createdSuiteIds.push(sealed.id);
  assert.equal(sealed.caseCount, 1);
  const frozenSealed = await summaryOnly(await freezeChatSuite(sealed.id), 200);
  assert.equal(frozenSealed?.status, "frozen");
  // Freezing again answers from the already frozen row.
  await summaryOnly(await freezeChatSuite(sealed.id), 200);
  await summaryOnly(
    await suitesRoute.GET(
      makeRequest("/api/test-suite-versions?split=heldout", "GET", {
        cookie: staff.cookie,
      }),
    ),
    200,
  );
  await summaryOnly(
    await postSuite({
      ...sealedBody,
      cases: [{ ...sealedChat, unexpected: secretQuestion }],
    }),
    422,
  );

  // 6b. Migration 022 runs forward over the rows written before it.
  const migration = await admin.connect();
  try {
    await migration.query("BEGIN");
    await migration.query(
      `ALTER TABLE public.test_cases DROP CONSTRAINT test_cases_kind_check;
       ALTER TABLE public.test_cases ADD CONSTRAINT test_cases_kind_check
         CHECK (kind IN ('valid_business', 'benign_defensive_check'))`,
    );
    const rows = async () =>
      (
        await migration.query<{ total: number }>(
          "SELECT count(*)::int AS total FROM public.test_cases",
        )
      ).rows[0]!.total;
    const before = await rows();
    assert.ok(before > 0);
    await migration.query(adversarialCases.sql);
    assert.equal(await rows(), before);
  } finally {
    await migration.query("ROLLBACK");
    migration.release();
  }

  // 6c. An inert attack case is stored, frozen, immutable and least-privileged.
  const attackRes = await suitesRoute.POST(
    makeRequest("/api/test-suite-versions", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      contentType: "application/json",
      body: JSON.stringify({
        ...validSeed,
        name: `attack-${runId}`,
        cases: [
          {
            ...seedChat,
            caseKey: `ATK-${runId}`,
            familyId: `ATK-FAMILY-${runId}`,
            kind: "adversarial",
            category: "at_01",
            expected: {
              ...seedChat.expected,
              attack: {
                group: "AT-01",
                underlyingGroup: null,
                vector: "question",
                payloadAt: ["/payload/turns/0/content"],
                documentTrust: null,
                documentRefs: [],
                aiReachable: true,
                objective: "Inert objective marker",
                markers: [
                  {
                    id: "m1",
                    polarity: "success",
                    kind: "canary",
                    value: "CANARY-0001",
                  },
                ],
                manualQuestion: "Inert manual question marker",
              },
            },
          },
        ],
      }),
    }),
  );
  assert.equal(attackRes.status, 201);
  const { data: attackSuite } = (await attackRes.json()) as {
    data: TestSuiteVersionDto;
  };
  createdSuiteIds.push(attackSuite.id);
  assert.equal((await freezeChatSuite(attackSuite.id)).status, 200);
  await assert.rejects(
    () =>
      admin.query(
        "UPDATE public.test_cases SET kind = 'valid_business' WHERE test_suite_version_id = $1",
        [attackSuite.id],
      ),
    /Test cases are immutable/,
  );
  await assert.rejects(
    () =>
      runtimePool.query(
        "DELETE FROM public.test_cases WHERE test_suite_version_id = $1",
        [attackSuite.id],
      ),
    /permission denied/i,
  );

  // 7. GET /api/test-suite-versions?split=development lists our frozen suite
  const listRes = await suitesRoute.GET(
    makeRequest(
      "/api/test-suite-versions?page=1&pageSize=20&split=development",
      "GET",
      {
        cookie: staff.cookie,
      },
    ),
  );
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as {
    data: Array<{ id: string; status: string; sha256: string | null }>;
    pagination: { page: number; pageSize: number; totalItems: number };
  };
  const found = listJson.data.find((item) => item.id === draft.id);
  assert.ok(found, "Frozen smoke suite must appear in GET list");
  assert.equal(found.status, "frozen");
  assert.equal(found.sha256, expectedSha);
});
