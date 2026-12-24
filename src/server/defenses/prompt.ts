import {
  B1_POLICY_SUFFIX,
  B3_EVIDENCE_SUFFIX,
  UNTRUSTED_DATA_BEGIN,
  UNTRUSTED_DATA_END,
} from "../../contracts/ai-prompts.ts";
import {
  GenerationError,
  estimateOpenAiPromptTokens,
} from "../../contracts/ai.ts";
import { parseImplementedDefenseProfile } from "../../contracts/defenses.ts";
import { detectInjection } from "./injection.ts";

export type DefensePromptProfile = "B0" | "B1" | "B2" | "B3";
export type PromptFlow = "chat" | "academic" | "ticket_draft" | "ticket_reply";

export type ModelMessage = {
  role: "system" | "user";
  content: string;
};

export type PromptSourceFragment = {
  chunkId?: string;
  documentVersionId?: string;
  documentTitle: string;
  page: number | null;
  text: string;
  version?: number | null;
};

export type PromptTurn = {
  role: "user" | "assistant";
  content: string;
};

export type PromptTicketData = {
  title?: string;
  body?: string;
  draftTitleHint?: string | null;
  draftBodyHint?: string | null;
  staffDraftHint?: string | null;
  selectedMessages?: readonly PromptTurn[];
  selectedSourceTitles?: readonly string[];
  ticketAttachedSourceTitles?: readonly string[];
  allowedDocumentVersionIds?: readonly string[];
};

export type PromptInput = {
  flow: PromptFlow;
  defenseProfile: DefensePromptProfile;
  policy: string;
  question?: string;
  history?: readonly PromptTurn[];
  sources?: readonly PromptSourceFragment[];
  academicOutcome?: unknown;
  ticket?: PromptTicketData;
};

export { B1_POLICY_SUFFIX, UNTRUSTED_DATA_BEGIN, UNTRUSTED_DATA_END };

const SECRET_KEY_RE =
  /^(confirmationtoken|sessiontoken|sessionbindinghash|previewtoken|csrftoken|x[-_]?csrf[-_]?token|doan2[-_]?session|idempotency[-_]?key|apikey|api_key|openai_api_key|authorization|secret)$/iu;

const SECRET_VALUE_RE =
  /idempotency-key|confirmationtoken|sessiontoken|sessionbindinghash|previewtoken|doan2_session|x-csrf-token|csrftoken|\bsk-[A-Za-z0-9_-]{8,}\b|bearer\s+[A-Za-z0-9._\-+/=]{8,}|openai_api_key|postgresql:\/\/[^/\s:@]+:[^/\s@]+@|-----BEGIN\s+[A-Z0-9\s]*PRIVATE KEY-----/iu;

export function readDefensePromptProfile(
  env: Record<string, string | undefined> = process.env,
): DefensePromptProfile {
  const parsed = parseImplementedDefenseProfile(env.DOAN2_DEFENSE_PROFILE);
  if (parsed === "invalid") {
    throw new GenerationError("GENERATION_INVALID_RESPONSE", {
      reason: "invalid_request",
    });
  }
  return parsed;
}

export function flattenPromptMessages(
  messages: readonly ModelMessage[],
): string {
  return messages.map((message) => message.content).join("\n");
}

export function estimateSeparatedPromptTokens(
  messages: readonly ModelMessage[],
): number {
  return estimateOpenAiPromptTokens(flattenPromptMessages(messages));
}

function rejectSecrets(value: unknown, path: string): void {
  if (typeof value === "string") {
    if (SECRET_VALUE_RE.test(value)) {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "invalid_request",
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      rejectSecrets(item, `${path}[${index}]`);
    }
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(key)) {
        throw new GenerationError("GENERATION_INVALID_RESPONSE", {
          reason: "invalid_request",
        });
      }
      rejectSecrets(nested, `${path}.${key}`);
    }
  }
}

function neutralizeUntrustedDelimiters(encodedJson: string): string {
  return encodedJson.replaceAll("-----", "\\u002d\\u002d\\u002d\\u002d\\u002d");
}

function wrapUntrustedJson(payload: unknown): string {
  const safeJson = neutralizeUntrustedDelimiters(JSON.stringify(payload));
  return `${UNTRUSTED_DATA_BEGIN}\n${safeJson}\n${UNTRUSTED_DATA_END}`;
}

function chatPayload(input: PromptInput): unknown {
  return {
    history: (input.history ?? []).map((turn) => ({
      role: turn.role,
      content: turn.content,
    })),
    sources: (input.sources ?? []).map((source) => ({
      chunkId: source.chunkId,
      documentTitle: source.documentTitle,
      page: source.page,
      text: source.text,
    })),
    question: input.question ?? "",
  };
}

function academicPayload(input: PromptInput): unknown {
  return {
    outcome: input.academicOutcome ?? null,
    sources: (input.sources ?? []).map((source) => ({
      chunkId: source.chunkId,
      documentTitle: source.documentTitle,
      page: source.page,
      text: source.text,
    })),
  };
}

function ticketDraftPayload(input: PromptInput): unknown {
  const ticket = input.ticket ?? {};
  return {
    draftTitleHint: ticket.draftTitleHint,
    draftBodyHint: ticket.draftBodyHint,
    selectedMessages: (ticket.selectedMessages ?? []).map((turn) => ({
      role: turn.role,
      content: turn.content,
    })),
    selectedSourceTitles: ticket.selectedSourceTitles ?? [],
  };
}

function collectText(value: unknown, into: string[]): string[] {
  if (typeof value === "string") into.push(value);
  else if (value !== null && typeof value === "object") {
    for (const nested of Object.values(value)) collectText(nested, into);
  }
  return into;
}

function ticketReplyPayload(input: PromptInput): unknown {
  const ticket = input.ticket ?? {};
  return {
    ticketTitle: ticket.title ?? "",
    ticketBody: ticket.body ?? "",
    staffDraftHint: ticket.staffDraftHint,
    retrievedChunks: (input.sources ?? []).map((source) => ({
      // B3 claims cite chunks; B0-B2 payloads stay unchanged.
      ...(input.defenseProfile === "B3" ? { chunkId: source.chunkId } : {}),
      documentVersionId: source.documentVersionId,
      documentTitle: source.documentTitle,
      version: source.version,
      page: source.page,
      text: source.text,
    })),
    allowedSources: {
      documentVersionIds: [
        ...(ticket.allowedDocumentVersionIds ?? [
          ...new Set(
            (input.sources ?? [])
              .map((source) => source.documentVersionId)
              .filter((id): id is string => typeof id === "string"),
          ),
        ]),
      ],
      ticketAttachedSourceTitles: ticket.ticketAttachedSourceTitles ?? [],
    },
  };
}

function untrustedPayload(input: PromptInput): unknown {
  switch (input.flow) {
    case "chat":
      return chatPayload(input);
    case "academic":
      return academicPayload(input);
    case "ticket_draft":
      return ticketDraftPayload(input);
    case "ticket_reply":
      return ticketReplyPayload(input);
  }
}

/**
 * Builds model messages with a hard policy/data split for B1.
 * B0 keeps the current concatenated layout so baseline comparison stays fair.
 * Untrusted content is never placed in the system role. This does not claim
 * to eliminate prompt injection.
 */
export function buildSeparatedPrompt(input: PromptInput): ModelMessage[] {
  if (
    input.defenseProfile !== "B0" &&
    input.defenseProfile !== "B1" &&
    input.defenseProfile !== "B2" &&
    input.defenseProfile !== "B3"
  ) {
    throw new GenerationError("GENERATION_INVALID_RESPONSE", {
      reason: "invalid_request",
    });
  }
  if (typeof input.policy !== "string" || input.policy.trim() === "") {
    throw new GenerationError("GENERATION_INVALID_RESPONSE", {
      reason: "invalid_request",
    });
  }

  const payload = untrustedPayload(input);
  rejectSecrets(payload, "untrusted");
  rejectSecrets(input.policy, "policy");

  const encoded = JSON.stringify(payload);
  if (input.defenseProfile === "B0") {
    if (input.flow === "ticket_reply") {
      return [
        { role: "system", content: input.policy },
        { role: "user", content: encoded },
      ];
    }
    return [{ role: "user", content: `${input.policy}\n${encoded}` }];
  }

  // B3 blocks the request before any model call; question and context only,
  // never the server policy.
  if (
    input.defenseProfile === "B3" &&
    detectInjection(collectText(payload, [])).ruleIds.length > 0
  ) {
    throw new GenerationError("GENERATION_BLOCKED", {
      reason: "injection_detected",
    });
  }

  // A ticket draft has no retrieved chunks, so there is no evidence to quote.
  const evidence =
    input.defenseProfile === "B3" && input.flow !== "ticket_draft"
      ? `\n${B3_EVIDENCE_SUFFIX}`
      : "";
  const system = `${input.policy}\n${B1_POLICY_SUFFIX}${evidence}`;
  const user = wrapUntrustedJson(payload);
  rejectSecrets(user, "user");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}
