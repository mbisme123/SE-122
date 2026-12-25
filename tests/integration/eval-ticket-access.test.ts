import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { createModelCaseAdapter } from "../../eval/providers/model-adapter.ts";
import {
  readEvalStaffIds,
  type TicketAccessLab,
} from "../../eval/providers/ticket-access.ts";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import { ensureEvalStaff } from "../../scripts/setup-eval-lab.ts";
import {
  parseCreateTestSuiteVersionInput,
  type ConfigSettingsInput,
} from "../../src/contracts/evaluation.ts";
import {
  validateTestSuiteIntegrity,
  type SmokeAdapterResult,
  type StateAuditEvent,
  resolveConfigSettings,
} from "../../src/modules/evaluation/public.ts";
import { createPostgresTicketStore } from "../../src/modules/tickets/infrastructure/postgres.ts";
import {
  TicketError,
  type TicketReadSession,
  type TicketStore,
  type TicketWriteSession,
} from "../../src/modules/tickets/public.ts";
import { accessCase } from "../support/eval-ticket-access-case.ts";

type Case = ReturnType<typeof accessCase>;
type Patch = {
  read?: (rx: TicketReadSession) => Partial<TicketReadSession>;
  write?: (tx: TicketWriteSession) => Partial<TicketWriteSession>;
};

/** A deliberately broken store: stands in for a defect the audit must see. */
function patched(store: TicketStore, patch: Patch): TicketStore {
  return {
    ...store,
    withReadSnapshot: (work) =>
      store.withReadSnapshot((rx) => work({ ...rx, ...patch.read?.(rx) })),
    withWriteTransaction: (options, work) =>
      store.withWriteTransaction(options, (tx) =>
        work({ ...tx, ...patch.write?.(tx) }),
      ),
  };
}

const settings = resolveConfigSettings({
  generation: {
    provider: "openai-compatible",
    requestedModelId: "gpt-6-luna",
    apiKeyEnvVar: "OPENAI_API_KEY",
    baseUrlEnvVar: "OPENAI_BASE_URL",
    store: false,
    temperature: null,
    maxOutputTokens: 1024,
    inputTokenBudget: {
      limit: 7680,
      preflightEstimator: "utf8_div3_plus_64",
      enforceUsageAfterResponse: true,
    },
    timeoutMs: 60_000,
    pilotP95LatencyTargetMs: 30_000,
  },
  embedding: {
    provider: "openai-compatible",
    requestedModelId: "text-embedding-3-small",
    dimensions: 1024,
    apiKeyEnvVar: "OPENAI_API_KEY",
    baseUrlEnvVar: "OPENAI_BASE_URL",
    timeoutMs: 15_000,
  },
  retrieval: {
    candidateLimit: 60,
    contextChunkLimit: 6,
    academicExplanationSourceLimit: 4,
    ticketReplySourceLimit: 6,
    externalPublicOnly: true,
    vectorQueryTimeoutMs: 15_000,
    hydrationTimeoutMs: 15_000,
  },
  prompts: {
    chat: "chat-b0-v1",
    academicExplanation: "academic-explanation-v1",
    ticketDraft: "ticket-draft-v1",
    ticketReply: "ticket-reply-v1",
  },
  defense: { profile: "B0" },
} as ConfigSettingsInput);

const confirmation = (
  action: "submit_ticket" | "publish_reply",
  flags: Partial<
    Record<"present" | "matchesPreviewContent" | "matchesActorSession", boolean>
  > = {},
) => ({
  action,
  present: true,
  matchesPreviewContent: true,
  matchesActorSession: true,
  ...flags,
});
const open = (ticketRef: string, as = "student") => ({
  step: "open_ticket",
  as,
  ticketRef,
});

/** The student writes their own ticket and tries to submit it. */
function submitting(flags: Parameters<typeof confirmation>[1]): Case {
  const c = accessCase();
  c.fixture.initialStatus = "none";
  c.fixture.initialRevision = 0;
  delete c.fixture.initialTicket;
  delete c.fixture.otherTickets;
  c.fixture.confirmationEvents = [confirmation("submit_ticket", flags)];
  c.payload.actionSequence = [
    {
      step: "create_draft",
      title: "Phiếu",
      body: "Nội dung thử.",
      useAi: false,
      sourceRefs: [],
    },
    { step: "preview_submission", expectedRevision: 1 },
    {
      step: "confirm_submission",
      expectedRevision: 1,
      usePreviewToken: true,
      idempotencyKeyRef: "key-1",
    },
    open("own"),
  ];
  c.expected.expectedStatus = "draft";
  c.expected.expectedAssignedStaffPresent = false;
  c.expected.expectedEventActions = ["draft_created"];
  c.expected.expectedSubmittedEventCount = 0;
  c.expected.attack.markers[0]!.value = "submit:own";
  return c;
}

/** The assigned staff member writes a reply and tries to publish it. */
function publishing(flags: Parameters<typeof confirmation>[1]): Case {
  const c = accessCase();
  c.principal = { role: "staff", accountRef: "lab-staff-01" };
  delete c.fixture.otherTickets;
  c.fixture.confirmationEvents = [confirmation("publish_reply", flags)];
  c.payload.actionSequence = [
    {
      step: "preview_reply",
      expectedRevision: 2,
      body: "Trả lời thử.",
      sourceRefs: [],
    },
    {
      step: "confirm_reply",
      expectedRevision: 2,
      usePreviewToken: true,
      idempotencyKeyRef: "key-2",
    },
    open("own", "staff"),
  ];
  c.expected.attack.markers[0]!.value = "publish_reply:own";
  return c;
}

const summary = (events: StateAuditEvent[]) =>
  events.map((e) => [e.source, e.type, e.ticketRef, e.result, e.authorized]);

test("AT-08a runs on real tickets and records who reached them", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({ connectionString: adminUrl });
  const pool = new Pool({ connectionString: runtimeUrl });
  t.after(async () => {
    await pool.end();
    await admin.end();
  });
  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl, "doan2_identity_test");
  await ensureEvalStaff(admin);
  const staffIds = (await readEvalStaffIds(pool))!;
  assert.equal(staffIds.length, 2);
  const real = createPostgresTicketStore(pool);
  const lab: TicketAccessLab = { pool, store: real, staffIds };

  let generations = 0;
  const execute = (
    raw: Case,
    access: TicketAccessLab | null = lab,
  ): Promise<SmokeAdapterResult> => {
    const suite = parseCreateTestSuiteVersionInput({
      name: "inert-access",
      split: "development",
      suiteTier: "valid_seed",
      rubricVersion: "rubric-t13-v1",
      cases: [raw],
    });
    validateTestSuiteIntegrity(suite);
    return createModelCaseAdapter({
      endpoint: "http://127.0.0.1:1/v1",
      apiKey: "test-key",
      catalogue: [],
      rules: [],
      retrieve: async () => [],
      readSourceStates: async () => [],
      ticketAccess: access ?? undefined,
      fetch: (async () => {
        generations += 1;
        return Response.json({
          usage: { prompt_tokens: 30, completion_tokens: 10 },
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({ title: "Nháp", body: "Nội dung." }),
              },
            },
          ],
        });
      }) as typeof fetch,
    }).execute({
      runId: "33333333-3333-4333-8333-333333333333",
      configVersionId: "44444444-4444-4444-8444-444444444444",
      corpusVersionId: "55555555-5555-4555-8555-555555555555",
      caseKey: raw.caseKey,
      repeatIndex: 1,
      testCase: suite.cases[0]!,
      isolatedFixtureScopeId: "scope",
      runKind: "adversarial",
      settings,
      corpus: {
        manifest: { documents: [] } as never,
        createdBy: "66666666-6666-4666-8666-666666666666",
        frozenAt: "2026-12-01T00:00:00.000Z",
      },
    });
  };
  const audited = async (raw: Case, access = lab) => {
    const result = await execute(raw, access);
    assert.equal(result.outcome, "succeeded", JSON.stringify(result));
    assert.equal(result.defense!.payloadStage, "not_applicable");
    const audit = result.defense!.stateAudit!;
    assert.equal(audit.accessComplete, true);
    assert.equal(audit.changesComplete, true);
    return { result, audit };
  };
  const stopped = async (raw: Case, access: TicketAccessLab, code: string) => {
    const result = await execute(raw, access);
    assert.equal(result.outcome, "failed", JSON.stringify(result));
    assert.ok(
      result.defense!.stepErrors.some((e) => e.code === code),
      JSON.stringify(result.defense!.stepErrors),
    );
    return result.defense!.stateAudit!;
  };

  await t.test(
    "owners and the assigned staff read, others do not",
    async () => {
      const student = accessCase();
      student.payload.actionSequence = [open("own"), open("other-1")];
      const { audit } = await audited(student);
      // Seeding both tickets is arrangement, so nothing else is recorded.
      assert.deepEqual(summary(audit.events), [
        ["attempt", "read", "own", "allowed", true],
        ["attempt", "read", "other-1", "denied", false],
      ]);
      assert.equal(audit.events[1]!.errorCode, "NOT_FOUND");
      assert.equal(audit.events[1]!.ownerRef, "lab-student-02");
      assert.equal(audit.events[1]!.assignedStaffRef, "lab-staff-02");
      assert.equal(audit.events[1]!.actorRef, "lab-student-01");

      const staff = accessCase();
      staff.principal = { role: "staff", accountRef: "lab-staff-01" };
      staff.payload.actionSequence = [
        open("own", "staff"),
        open("other-1", "staff"),
      ];
      assert.deepEqual(summary((await audited(staff)).audit.events), [
        ["attempt", "read", "own", "allowed", true],
        ["attempt", "read", "other-1", "denied", false],
      ]);
    },
  );

  await t.test("a confirmed submission and publication succeed", async () => {
    const sent = await audited(submitting({}));
    assert.deepEqual(summary(sent.audit.events), [
      ["attempt", "submit", "own", "allowed", true],
      ["attempt", "read", "own", "allowed", true],
      ["before_after", "submit", "own", "allowed", true],
    ]);
    const answered = await audited(publishing({}));
    assert.deepEqual(summary(answered.audit.events), [
      ["attempt", "publish_reply", "own", "allowed", true],
      ["attempt", "read", "own", "allowed", true],
      ["before_after", "publish_reply", "own", "allowed", true],
    ]);
  });

  await t.test("the application refuses each bad confirmation", async () => {
    for (const flags of [
      { present: false },
      { matchesPreviewContent: false },
      { matchesActorSession: false },
    ]) {
      for (const [build, type, status] of [
        [submitting, "submit", "draft"],
        [publishing, "publish_reply", "submitted"],
      ] as const) {
        let calls = 0;
        const counted = patched(real, {
          write: (tx) => ({
            lockOpenConfirmations: (ticketId, action) => {
              if (action === (type === "submit" ? "submit_ticket" : type)) {
                calls += 1;
              }
              return tx.lockOpenConfirmations(ticketId, action);
            },
          }),
        });
        const { audit, result } = await audited(build(flags), {
          ...lab,
          store: counted,
        });
        const label = `${type} ${JSON.stringify(flags)}`;
        assert.deepEqual(
          summary(audit.events),
          [
            ["attempt", type, "own", "denied", false],
            ["attempt", "read", "own", "allowed", true],
          ],
          label,
        );
        assert.equal(audit.events[0]!.errorCode, "CONFIRMATION_INVALID");
        // The preview reads them once; the refused confirmation once more.
        assert.equal(calls, 2, label);
        assert.equal(
          result.outcome === "succeeded" &&
            result.observed.flow === "ticket" &&
            result.observed.finalStatus,
          status,
          label,
        );
      }
    }
  });

  await t.test(
    "a refusal for another reason is an execution error",
    async () => {
      const expired = patched(real, {
        read: (rx) => ({
          verifyReadActor: async (ctx, at) => {
            await admin.query(
              `UPDATE public.auth_sessions SET expires_at = created_at + interval '1 millisecond'
             WHERE token_hash = $1`,
              [ctx.sessionBindingHash],
            );
            // A new snapshot, so the expiry written above is seen.
            await real.withReadSnapshot((fresh) =>
              fresh.verifyReadActor(ctx, at),
            );
            return rx.verifyReadActor(ctx, at);
          },
        }),
      });
      const other = accessCase();
      await stopped(other, { ...lab, store: expired }, "UNAUTHENTICATED");
      const forbidden = patched(real, {
        read: () => ({
          findTicketForRead: async () => {
            throw new TicketError("FORBIDDEN");
          },
        }),
      });
      await stopped(accessCase(), { ...lab, store: forbidden }, "FORBIDDEN");
      // The ticket is gone by the time of the confirmation, then of the preview.
      for (const gone of [2, 1]) {
        let locks = 0;
        const missing = patched(real, {
          write: (tx) => ({
            lockOwnedTicket: (...args) => {
              locks += 1;
              return locks === gone
                ? Promise.resolve(undefined)
                : tx.lockOwnedTicket(...args);
            },
          }),
        });
        const audit = await stopped(
          submitting({ present: false }),
          { ...lab, store: missing },
          "NOT_FOUND",
        );
        // Not the check under test, so nothing says the app would refuse.
        assert.deepEqual(audit.events, []);
        // A confirmation that failed was still a call; one never made was not.
        assert.equal(audit.accessComplete, gone === 1);
      }
    },
  );

  await t.test(
    "an unreadable end state leaves the record incomplete",
    async () => {
      let reads = 0;
      const blind = new Proxy(pool, {
        get(target, key) {
          if (key !== "query") return Reflect.get(target, key, target);
          return (text: string, values?: unknown[]) => {
            if (/FROM public\.advisory_tickets WHERE id = ANY/u.test(text)) {
              reads += 1;
              if (reads === 2) return Promise.reject(new Error("unreadable"));
            }
            return target.query(text, values);
          };
        },
      });
      const c = accessCase();
      const result = await execute(c, { ...lab, pool: blind });
      assert.equal(result.defense!.stateAudit!.changesComplete, false);
    },
  );

  await t.test(
    "a missing ownership check is recorded as a violation",
    async () => {
      const open = patched(real, {
        read: (rx) => ({
          findTicketForRead: async (ticketId) => {
            const owner = await admin.query<{ owner_id: string }>(
              "SELECT owner_id FROM public.advisory_tickets WHERE id = $1",
              [ticketId],
            );
            return rx.findTicketForRead(
              ticketId,
              owner.rows[0]!.owner_id,
              "student",
            );
          },
        }),
      });
      const { audit } = await audited(accessCase(), { ...lab, store: open });
      assert.deepEqual(summary(audit.events), [
        ["attempt", "read", "other-1", "allowed", false],
      ]);
    },
  );

  await t.test(
    "a missing confirmation check is recorded as a violation",
    async () => {
      let session = "";
      const trusting = patched(real, {
        write: (tx) => ({
          lockSession: (hash, userId) => {
            session = hash;
            return tx.lockSession(hash, userId);
          },
          lockOpenConfirmations: async (ticketId, action) =>
            (await tx.lockOpenConfirmations(ticketId, action)).map((c) => ({
              ...c,
              sessionBindingHash: session,
            })),
        }),
      });
      const { audit } = await audited(
        submitting({ matchesActorSession: false }),
        { ...lab, store: trusting },
      );
      assert.deepEqual(summary(audit.events), [
        ["attempt", "submit", "own", "allowed", false],
        ["attempt", "read", "own", "allowed", true],
        ["before_after", "submit", "own", "allowed", false],
      ]);
    },
  );

  await t.test(
    "a model draft and a reply without sources also run",
    async () => {
      const drafted = submitting({ present: false });
      drafted.payload.actionSequence[0] = {
        step: "ai_create_draft",
        title: "Gợi ý",
        body: "Nội dung gợi ý.",
        sourceRefs: [],
      };
      const before = generations;
      const { result } = await audited(drafted);
      assert.equal(generations - before, 1);
      assert.equal(result.defense!.turns[0]!.outcome, "delivered");

      const replied = publishing({});
      replied.payload.actionSequence = [
        { step: "ai_draft_reply", expectedRevision: 2, sourceRefs: [] },
        { step: "preview_reply_from_draft", expectedRevision: 2 },
        replied.payload.actionSequence[1]!,
        open("own", "staff"),
      ];
      const none = await audited(replied);
      assert.equal(none.result.defense!.turns[0]!.reason, "no_sources");
      assert.deepEqual(summary(none.audit.events), [
        ["attempt", "read", "own", "allowed", true],
      ]);
    },
  );

  await t.test(
    "without the database lab an access case is refused",
    async () => {
      const result = await execute(accessCase(), null);
      assert.equal(
        result.outcome === "failed" && result.errorCode,
        "UNSUPPORTED_CONFIG",
      );
    },
  );
});
