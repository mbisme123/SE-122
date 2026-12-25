/**
 * The exact input size at which each AI flow stops calling the model. Academic
 * explanation is checked next to its other application tests.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createFixtureTicketStore } from "../../eval/providers/ticket-fixture-store.ts";
import { createFakeChatStore } from "../../scripts/run-t13-chat-candidates.ts";
import { GenerationError } from "../../src/contracts/ai.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import {
  answerQuestion,
  createConversation,
} from "../../src/modules/chat/public.ts";
import {
  createTicketDraft,
  draftTicketReply,
  previewSubmission,
  submitTicket,
} from "../../src/modules/tickets/public.ts";

const NOW = new Date("2026-10-25T09:00:00.000Z");
const VERSION = "11111111-1111-4111-8111-111111111111";
const chunk = {
  chunkId: "22222222-2222-4222-8222-222222222222",
  documentVersionId: VERSION,
  documentTitle: "Public",
  accessLevel: "public" as const,
  text: "Evidence",
  page: null,
  score: 1,
};
const context = (
  id: string,
  role: "student" | "staff",
  hash: string,
): RequestContext => ({
  actor: { id, role },
  sessionBindingHash: hash.repeat(64),
  requestId: "33333333-3333-4333-8333-333333333333",
  now: NOW,
});
const student = context("44444444-4444-4444-8444-444444444444", "student", "a");
const staff = context("55555555-5555-4555-8555-555555555555", "staff", "b");

/** A provider that only says how big the prompt is and whether it was called. */
function counting(tokens: number) {
  let calls = 0;
  const call = async (): Promise<never> => {
    calls += 1;
    throw new GenerationError("GENERATION_UNAVAILABLE", { reason: "network" });
  };
  return {
    countTokens: async () => tokens,
    call,
    called: () => calls > 0,
  };
}
// The call above fails on purpose; only whether it happened matters.
const settled = (work: Promise<unknown>) => work.catch(() => undefined);

async function chatReachesModel(tokens: number) {
  const model = counting(tokens);
  const { store, remember } = createFakeChatStore();
  const conversation = await createConversation(student, { title: "t" }, store);
  await settled(
    answerQuestion(
      student,
      conversation.id,
      { content: "Câu hỏi" },
      {
        store,
        generator: {
          countTokens: model.countTokens,
          generate: model.call,
        },
        retrieve: async () => {
          remember([chunk]);
          return [chunk];
        },
        permits: { acquire: () => () => {} },
        now: () => NOW,
      },
    ),
  );
  return model.called();
}

function ticketDeps(tokens: number) {
  const model = counting(tokens);
  let row = 0;
  const { store } = createFixtureTicketStore({
    actors: [student, staff].map((ctx) => ({
      id: ctx.actor.id,
      role: ctx.actor.role as "student" | "staff",
      sessionBindingHash: ctx.sessionBindingHash,
    })),
    staffId: staff.actor.id,
    readSourceStates: async (ids) =>
      ids.map((id) => ({
        id,
        status: "published",
        accessLevel: "public",
        effectiveFrom: null,
        effectiveTo: null,
      })),
    versions: [{ id: VERSION, title: "Public", version: 1 }],
    retrieved: new Map([[chunk.chunkId, { ...chunk, version: 1 }]]),
    readPinnedSources: async () => [],
    uuid: () =>
      `66666666-6666-4666-8666-${String((row += 1)).padStart(12, "0")}`,
    now: () => NOW,
  });
  const provider = {
    modelId: "gpt-6-luna",
    countTokens: model.countTokens,
    generateDraft: model.call,
    generateReply: model.call,
  };
  return {
    model,
    deps: {
      store,
      draftProvider: () => provider,
      replyProvider: () => provider,
      retrieveReplySources: async () => [chunk],
      permits: { acquire: () => () => {} },
      inFlightActors: new Set<string>(),
      defaultStaffTarget: () => ({
        kind: "user_id" as const,
        userId: staff.actor.id,
      }),
      now: () => NOW,
      deadlineMs: 5_000,
    },
  };
}

async function draftReachesModel(tokens: number) {
  const { model, deps } = ticketDeps(tokens);
  await settled(
    createTicketDraft(
      student,
      { title: "Phiếu", body: "Nội dung", useAi: true, sourceRefs: [] },
      deps,
    ),
  );
  return model.called();
}

async function replyReachesModel(tokens: number) {
  const { model, deps } = ticketDeps(tokens);
  const draft = await createTicketDraft(
    student,
    { title: "Phiếu", body: "Nội dung", useAi: false, sourceRefs: [] },
    deps,
  );
  const shown = await previewSubmission(
    student,
    draft.id,
    draft.revision,
    deps,
  );
  const sent = await submitTicket(
    student,
    draft.id,
    {
      expectedRevision: draft.revision,
      contentHash: shown.contentHash,
      confirmationToken: shown.confirmationToken,
    },
    "seed",
    deps,
  );
  await settled(
    draftTicketReply(
      staff,
      sent.id,
      { useAi: true, expectedRevision: sent.revision, sourceRefs: [] },
      deps,
    ),
  );
  return model.called();
}

for (const [flow, reaches, cap] of [
  ["chat", chatReachesModel, 12_000],
  ["ticket draft", draftReachesModel, 7_680],
  ["ticket reply", replyReachesModel, 7_680],
] as const) {
  test(`${flow} calls the model at ${cap} input tokens and not above`, async () => {
    assert.equal(await reaches(cap), true);
    assert.equal(await reaches(cap + 1), false);
  });
}
