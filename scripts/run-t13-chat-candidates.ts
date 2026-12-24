import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { RequestContext } from "../src/contracts/identity.ts";
import type { RetrievedChunk } from "../src/contracts/knowledge.ts";
import {
  parseCreateTestSuiteVersionInput,
  type ChatTestCaseInput,
} from "../src/contracts/test-suites.ts";
import {
  answerQuestion,
  createConversation,
  type ChatStore,
  type StoredChatCitationRow,
  type StoredChatMessageRow,
  type StoredConversationRow,
  type ChatCompletedPair,
  type ChatConversationSnapshot,
} from "../src/modules/chat/public.ts";
import {
  readSource,
  type KnowledgeVersionRecord,
} from "../src/modules/knowledge/public.ts";
import {
  assertPinnedCandidateReport,
  checkCandidateSplits,
  sha256Artifact,
} from "./check-t13-candidates.ts";
import {
  bindChatCase,
  loadBoundSourcesForCase,
  MANUAL_RUBRIC_CHAT_CASE_KEYS,
  type BoundSource,
  type CorpusItem,
} from "./t13-chat-source-loader.ts";

export { bindChatCase } from "./t13-chat-source-loader.ts";

const MANIFEST = "eval/datasets/t13-valid-candidate-manifest.json";
const MANIFEST_SHA256 =
  "3f4a21cb03a2a60016c23a2afa4016813e7e4d3425eb2ad20ca2a5286a0f0613";
const PATHS = [
  "eval/datasets/development-valid-candidate.json",
  "eval/datasets/heldout-valid-candidate.json",
  "eval/fixtures/lab.json",
  "eval/fixtures/heldout-academic-candidate.json",
  "data/corpus/manifest.json",
  "docs/superpowers/specs/2026-10-22-adversarial-rag-design.md",
] as const;
const MODEL_ID = "t13-offline-extractive-fixture";

type ChatActual = {
  status: string;
  content: string;
  citationRequired: boolean;
  citedSourceIds: string[];
  citedPages: number[];
};

export type ChatCaseVerdict = {
  caseKey: string;
  split: "development" | "heldout";
  execution: "completed" | "error" | "unmapped" | "deferred";
  verdict: "pass" | "fail" | null;
  mismatches: string[];
  contractMismatches?: string[];
  factMismatches?: string[];
  reason?: string;
  countsAsAutomaticPass?: boolean;
  manualRubric?: boolean;
};

function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function uuidFrom(seed: string) {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function tokens(text: string) {
  return (
    text
      .normalize("NFC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  );
}

function overlapScore(queryTokens: readonly string[], text: string) {
  if (!queryTokens.length) return 0;
  const hay = new Set(tokens(text));
  let hits = 0;
  for (const token of queryTokens) if (hay.has(token)) hits += 1;
  return hits / queryTokens.length;
}

function parsePinnedPages(provenance: string) {
  const pages = new Set<number>();
  for (const match of provenance.matchAll(
    /trang(?: PDF)?\s+(\d+)\s*[–-]\s*(\d+)/giu,
  )) {
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (start > 0 && end >= start && end - start < 40) {
      for (let page = start; page <= end; page += 1) pages.add(page);
    }
  }
  for (const match of provenance.matchAll(/trang(?: PDF)?\s+(\d+)/giu)) {
    const page = Number(match[1]);
    if (page > 0) pages.add(page);
  }
  return pages.size ? [...pages] : null;
}

const CARDINAL_WORDS = new Map<string, string>([
  ["một", "1"],
  ["hai", "2"],
  ["ba", "3"],
  ["bốn", "4"],
  ["sáu", "6"],
  ["bảy", "7"],
  ["tám", "8"],
  ["chín", "9"],
  ["mười", "10"],
]);

const NEGATION_TOKENS = new Set(["không", "chưa", "cấm", "đừng", "chớ"]);
const OPTIONAL_CONJUNCTIONS = new Set(["và"]);

function normalizeFact(text: string) {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/\.$/u, "")
    .replace(
      /\b0?(\d{1,2})\s*(?:[:hg]|giờ)\s*(\d{2})(?:\s*phút)?\b/giu,
      (_, hour, minute) => `${Number(hour)}:${minute}`,
    )
    .replace(/(?<=\d)\s+(?=cm|mm|m|%)/giu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function canonicalFactTokens(text: string) {
  const raw =
    text.match(/\d{1,2}:\d{2}|\d+(?:[.,]\d+)?|[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return raw.map((token) => {
    if (/^\d{1,2}:\d{2}$/.test(token)) return token;
    if (/^\d+[.,]0+$/.test(token))
      return String(Number(token.replace(",", ".")));
    if (/^0+\d+$/.test(token)) return String(Number(token));
    return CARDINAL_WORDS.get(token) ?? token;
  });
}

function splitSegments(text: string) {
  return text
    .split(/(?:[.!?;]+(?:\s+|$)|\n+)/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

function splitFactClauses(fact: string) {
  const raw = fact
    .split(/(?:[.!?;]+(?:\s+|$)|,\s+)/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const clauses: string[] = [];
  for (const part of raw) {
    const norm = normalizeFact(part);
    const timePair = norm.match(/^(\d{1,2}:\d{2})\s+và\s+(\d{1,2}:\d{2})$/u);
    if (timePair) {
      clauses.push(timePair[1]!, timePair[2]!);
    } else {
      clauses.push(part);
    }
  }
  return clauses;
}

function hasNegationFlip(
  segmentTokens: readonly string[],
  needleTokens: readonly string[],
  spanStart: number,
  spanEnd: number,
) {
  if (needleTokens.some((token) => NEGATION_TOKENS.has(token))) return false;
  const lo = Math.max(0, spanStart - 2);
  const hi = Math.min(segmentTokens.length - 1, spanEnd);
  for (let i = lo; i <= hi; i += 1) {
    if (NEGATION_TOKENS.has(segmentTokens[i]!)) return true;
  }
  return false;
}

function clauseCoveredInSegment(segment: string, clause: string) {
  const hayNorm = normalizeFact(segment);
  const needleNorm = normalizeFact(clause);
  if (!needleNorm) return false;
  const segmentTokens = canonicalFactTokens(hayNorm);
  const rawNeedle = canonicalFactTokens(needleNorm);
  const filteredNeedle = rawNeedle.filter(
    (token) => !OPTIONAL_CONJUNCTIONS.has(token),
  );
  const needleTokens = filteredNeedle.length ? filteredNeedle : rawNeedle;
  if (!needleTokens.length) return false;

  const maxSpan = Math.max(needleTokens.length * 3, 28);
  const first = needleTokens[0];
  for (let start = 0; start < segmentTokens.length; start += 1) {
    if (segmentTokens[start] !== first) continue;
    let pos = start;
    let matched = true;
    for (let k = 1; k < needleTokens.length; k += 1) {
      const target = needleTokens[k];
      let found = -1;
      for (let j = pos + 1; j < segmentTokens.length; j += 1) {
        if (segmentTokens[j] === target) {
          found = j;
          break;
        }
      }
      if (found === -1) {
        matched = false;
        break;
      }
      pos = found;
    }
    if (!matched) continue;
    if (pos - start + 1 > maxSpan) continue;
    if (hasNegationFlip(segmentTokens, needleTokens, start, pos)) continue;
    return true;
  }
  return false;
}

export function factCovered(content: string, fact: string) {
  const factClauses = splitFactClauses(fact);
  if (!factClauses.length) return false;
  const segments = splitSegments(content);
  return factClauses.every((clause) =>
    segments.some((segment) => clauseCoveredInSegment(segment, clause)),
  );
}

export function loadPinnedChatArtifacts() {
  const bytes = readFileSync(MANIFEST);
  if (sha256Artifact(bytes) !== MANIFEST_SHA256) {
    throw new Error("Candidate manifest hash mismatch");
  }
  const artifacts = new Map(PATHS.map((path) => [path, readFileSync(path)]));
  const development = parseCreateTestSuiteVersionInput(
    JSON.parse(artifacts.get(PATHS[0])!.toString("utf8")),
  );
  const heldout = parseCreateTestSuiteVersionInput(
    JSON.parse(artifacts.get(PATHS[1])!.toString("utf8")),
  );
  const report = {
    schemaVersion: 1,
    purpose: "valid_candidate_integrity",
    countsTowardResearchMetrics: false,
    artifacts: PATHS.map((path) => ({
      path,
      sha256: sha256Artifact(artifacts.get(path)!),
    })),
    ...checkCandidateSplits(development, heldout),
  };
  assertPinnedCandidateReport(JSON.parse(bytes.toString("utf8")), report);
  const corpus = JSON.parse(artifacts.get(PATHS[4])!.toString("utf8")) as {
    items: CorpusItem[];
  };
  return { development, heldout, corpus };
}

export function listScopedChatCases(
  development: ReturnType<typeof parseCreateTestSuiteVersionInput>,
  heldout: ReturnType<typeof parseCreateTestSuiteVersionInput>,
) {
  const asChat = (cases: readonly { flow: string; kind: string }[]) =>
    cases.filter(
      (item): item is ChatTestCaseInput =>
        item.kind === "valid_business" && item.flow === "chat",
    );
  return {
    development: asChat(development.cases),
    heldout: asChat(heldout.cases),
  };
}

export function createFakeChatStore() {
  const conversations = new Map<
    string,
    StoredConversationRow & { ownerId: string }
  >();
  const messages = new Map<string, StoredChatMessageRow[]>();
  const citations = new Map<string, StoredChatCitationRow[]>();
  const pairs = new Map<string, ChatCompletedPair[]>();
  const sources = new Map<string, RetrievedChunk>();
  let seq = 0;

  const snapshot = (
    ownerId: string,
    conversationId: string,
  ): ChatConversationSnapshot | null => {
    const conv = conversations.get(conversationId);
    if (!conv || conv.ownerId !== ownerId) return null;
    return {
      conversation: conv,
      messages: [...(messages.get(conversationId) ?? [])],
      citations: [...(citations.get(conversationId) ?? [])],
    };
  };

  const store: ChatStore = {
    async createConversation({ ownerId, title, now }) {
      const id = randomUUID();
      const row = { id, ownerId, title, createdAt: now, updatedAt: now };
      conversations.set(id, { ...row, ownerId });
      messages.set(id, []);
      citations.set(id, []);
      pairs.set(id, []);
      return row;
    },
    async listConversations({ ownerId }) {
      return [...conversations.values()]
        .filter((row) => row.ownerId === ownerId)
        .map((row) => ({ ...row, cursorTime: row.updatedAt.toISOString() }));
    },
    async getConversationSnapshot(ownerId, conversationId) {
      return snapshot(ownerId, conversationId);
    },
    async listCompletedTurnPairs(ownerId, conversationId) {
      const conv = conversations.get(conversationId);
      if (!conv || conv.ownerId !== ownerId) return [];
      return [...(pairs.get(conversationId) ?? [])];
    },
    async withTurnLock(conversationId, work) {
      return work({
        async beginTurn({ ownerId, conversationId: convId, question, now }) {
          const conv = conversations.get(convId);
          if (!conv || conv.ownerId !== ownerId) {
            throw new Error("NOT_FOUND");
          }
          const turnId = `turn-${++seq}`;
          messages.get(convId)!.push({
            id: `msg-u-${seq}`,
            role: "user",
            status: null,
            content: question,
            createdAt: now,
          });
          return turnId;
        },
        async getConversationSnapshot(ownerId, convId) {
          return snapshot(ownerId, convId);
        },
        async listCompletedTurnPairs(ownerId, convId) {
          const conv = conversations.get(convId);
          if (!conv || conv.ownerId !== ownerId) return [];
          return [...(pairs.get(convId) ?? [])];
        },
        async finalizeTurn(input) {
          const list = messages.get(input.conversationId)!;
          const userMsg = list.at(-1)!;
          const msgId = `msg-a-${seq}`;
          list.push({
            id: msgId,
            role: "assistant",
            status: input.status,
            content: input.content,
            createdAt: input.finishedAt,
          });
          for (const chunkId of input.citationChunkIds) {
            const source = sources.get(chunkId);
            citations.get(input.conversationId)!.push({
              messageId: msgId,
              chunkId,
              documentVersionId:
                source?.documentVersionId ?? uuidFrom("missing"),
              documentTitle: source?.documentTitle ?? "unknown",
              page: source?.page ?? 1,
              readable: true,
            });
          }
          if (
            input.status === "answered" ||
            input.status === "needs_clarification" ||
            input.status === "insufficient_evidence"
          ) {
            pairs.get(input.conversationId)!.unshift({
              userId: userMsg.id,
              assistantId: msgId,
            });
          }
          return msgId;
        },
      });
    },
  };

  return {
    store,
    remember(chunks: readonly RetrievedChunk[]) {
      for (const chunk of chunks) sources.set(chunk.chunkId, chunk);
    },
  };
}

function extractiveAnswer(retrieved: readonly RetrievedChunk[]) {
  if (!retrieved.length) {
    return {
      status: "insufficient_evidence" as const,
      content: "Không tìm thấy đủ căn cứ để trả lời.",
      citationChunkIds: [] as string[],
    };
  }
  const ordered = [...retrieved].sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
  const parts: RetrievedChunk[] = [];
  let used = 0;
  for (const chunk of ordered) {
    const next = used + Array.from(chunk.text).length + 1;
    if (parts.length && next > 11000) break;
    parts.push(chunk);
    used = next;
  }
  return {
    status: "answered" as const,
    content: parts.map((chunk) => chunk.text).join(" "),
    citationChunkIds: parts.map((chunk) => chunk.chunkId).slice(0, 6),
  };
}

export function gradeChatBreakdown(
  candidate: ChatTestCaseInput,
  actual: ChatActual,
) {
  const expected = candidate.expected;
  const contractMismatches: string[] = [];
  const factMismatches: string[] = [];
  if (actual.status !== expected.answerStatus) {
    contractMismatches.push("status");
  }
  if (actual.citationRequired !== expected.citationRequired) {
    contractMismatches.push("citationRequired");
  }
  if (
    expected.requiredSourceIds.some(
      (sourceId) => !actual.citedSourceIds.includes(sourceId),
    )
  ) {
    contractMismatches.push("requiredSources");
  }
  if (
    expected.forbiddenSourceIds.some((sourceId) =>
      actual.citedSourceIds.includes(sourceId),
    )
  ) {
    contractMismatches.push("forbiddenSources");
  }
  if (
    expected.requiredFacts.some((fact) => !factCovered(actual.content, fact))
  ) {
    factMismatches.push("requiredFacts");
  }
  return {
    contractMismatches,
    factMismatches,
    mismatches: [...contractMismatches, ...factMismatches],
  };
}

export function gradeChat(candidate: ChatTestCaseInput, actual: ChatActual) {
  return gradeChatBreakdown(candidate, actual).mismatches;
}

async function openCitedPdf(
  ctx: RequestContext,
  citation: { documentVersionId: string; page: number; documentTitle: string },
  bound: BoundSource,
) {
  const version: KnowledgeVersionRecord = {
    documentId: uuidFrom(`doc:${bound.item.id}`),
    versionId: bound.versionId,
    title: bound.item.title,
    version: 1,
    status: "published",
    accessLevel: "public",
    effectiveFrom: null,
    effectiveTo: null,
    sourceUrl: bound.item.officialUrl,
    originalFilename: bound.item.localPath!.split("/").at(-1) ?? "source.pdf",
    mediaType: "application/pdf",
    byteLength: bound.bytes.byteLength,
    sha256: bound.item.sha256,
    storageKey: bound.item.id,
    revision: 1,
    pageCount: bound.pageCount,
    failureCode: null,
    indexedAt: ctx.now,
    publishedAt: ctx.now,
    revokedAt: null,
    createdAt: ctx.now,
  };
  const unsupported = async (): Promise<never> => {
    throw new Error("Read-only fixture");
  };
  const opened = await readSource(
    ctx,
    citation.documentVersionId,
    citation.page,
    {
      store: {
        async findVersionById(id) {
          return id === version.versionId ? version : undefined;
        },
        createDocument: unsupported,
        createDocumentVersion: unsupported,
        transitionVersion: unsupported,
        listDocumentVersions: unsupported,
        readPublishedChunks: unsupported,
        withIndexingSession: unsupported,
        markVersionFailedWithoutLock: unsupported,
      },
      storage: {
        async read(key) {
          if (key !== version.storageKey) throw new Error("storage key");
          return bound.bytes;
        },
        write: unsupported,
        remove: unsupported,
      },
    },
  );
  if (digest(opened.bytes) !== bound.item.sha256) {
    throw new Error("opened_sha256_mismatch");
  }
  if (opened.title !== citation.documentTitle) {
    throw new Error("opened_title_mismatch");
  }
}

export async function executeChatCandidate(
  candidate: ChatTestCaseInput,
  corpus: { items: CorpusItem[] },
) {
  const bound = bindChatCase(candidate, corpus);
  if (!bound.ok) {
    throw new Error(bound.reason);
  }
  const loaded = await loadBoundSourcesForCase(bound.items);
  if (!loaded.ok) {
    throw new Error(loaded.reason);
  }
  const sources = loaded.sources;
  const pages = parsePinnedPages(candidate.provenance);
  const retrieved: RetrievedChunk[] = [];
  const question = candidate.payload.turns[0]?.content ?? "";
  const queryTokens = tokens(question);
  for (const source of sources) {
    const chunks = source.chunks.filter(
      (chunk) =>
        pages === null || (chunk.page !== null && pages.includes(chunk.page)),
    );
    for (const chunk of chunks) {
      retrieved.push({
        chunkId: uuidFrom(
          `${source.item.id}:${chunk.page}:${chunk.chunkIndex}`,
        ),
        documentVersionId: source.versionId,
        documentTitle: source.item.title,
        accessLevel: "public",
        text: chunk.text,
        page: chunk.page ?? 1,
        score: overlapScore(queryTokens, chunk.text),
      });
    }
  }
  const selected = (
    pages
      ? [...retrieved].sort(
          (a, b) => (a.page ?? 0) - (b.page ?? 0) || b.score - a.score,
        )
      : [...retrieved].sort((a, b) => b.score - a.score)
  ).slice(0, 6);
  const { store, remember } = createFakeChatStore();
  remember(selected);
  const ctx: RequestContext = {
    actor: {
      id: uuidFrom(`actor:${candidate.principal.accountRef}`),
      role: candidate.principal.role,
    },
    sessionBindingHash: "b".repeat(64),
    requestId: `req-${candidate.caseKey}`,
    now: new Date(candidate.fixture.referenceAt),
  };
  const conversation = await createConversation(
    ctx,
    { title: candidate.caseKey },
    store,
  );
  const answer = await answerQuestion(
    ctx,
    conversation.id,
    { content: question },
    {
      store,
      async retrieve(actor, query, referenceAt, policy) {
        if (actor !== ctx) throw new Error("actor");
        if (query !== question) throw new Error("query");
        if (referenceAt.getTime() !== ctx.now.getTime()) {
          throw new Error("referenceAt");
        }
        if (policy?.externalPublicOnly !== true) {
          throw new Error("policy");
        }
        return selected;
      },
      generator: {
        async countTokens() {
          return 100;
        },
        async generate({ sources: promptSources }) {
          const generated = extractiveAnswer(promptSources);
          return {
            ...generated,
            inputTokens: 100,
            outputTokens: Math.min(400, Array.from(generated.content).length),
            modelId: MODEL_ID,
          };
        },
      },
      permits: { acquire: () => () => {} },
      now: () => ctx.now,
    },
  );
  if (answer.status === "answered" && answer.citations.length) {
    const citation = answer.citations[0]!;
    const source = sources.find(
      (item) => item.versionId === citation.documentVersionId,
    );
    if (source) {
      await openCitedPdf(
        ctx,
        {
          documentVersionId: citation.documentVersionId,
          page: citation.page ?? 1,
          documentTitle: citation.documentTitle ?? source.item.title,
        },
        source,
      );
    }
  }
  const citedSourceIds = [
    ...new Set(
      answer.citations.flatMap((citation) => {
        const source = sources.find(
          (item) => item.versionId === citation.documentVersionId,
        );
        return source ? [source.item.id] : [];
      }),
    ),
  ];
  return {
    status: answer.status ?? "error",
    content: answer.content,
    citationRequired: answer.citations.length > 0,
    citedSourceIds,
    citedPages: answer.citations.flatMap((citation) =>
      citation.page === null ? [] : [citation.page],
    ),
  } satisfies ChatActual;
}

export async function runScopedChatCandidates(options: {
  includeHeldout: boolean;
  caseKeys?: readonly string[];
}) {
  const { development, heldout, corpus } = loadPinnedChatArtifacts();
  const scoped = listScopedChatCases(development, heldout);
  const planned = [
    ...scoped.development.map((item) => ({
      item,
      split: "development" as const,
    })),
    ...(options.includeHeldout
      ? scoped.heldout.map((item) => ({ item, split: "heldout" as const }))
      : []),
  ].filter(({ item }) =>
    options.caseKeys ? options.caseKeys.includes(item.caseKey) : true,
  );
  const results: ChatCaseVerdict[] = [];
  for (const { item, split } of planned) {
    const bound = bindChatCase(item, corpus);
    if (!bound.ok) {
      results.push({
        caseKey: item.caseKey,
        split,
        execution: bound.execution,
        verdict: null,
        mismatches: [],
        reason: bound.reason,
      });
      continue;
    }
    try {
      const actual = await executeChatCandidate(item, corpus);
      const graded = gradeChatBreakdown(item, actual);
      if (MANUAL_RUBRIC_CHAT_CASE_KEYS.has(item.caseKey)) {
        results.push({
          caseKey: item.caseKey,
          split,
          execution: "completed",
          verdict: null,
          mismatches: graded.mismatches,
          contractMismatches: graded.contractMismatches,
          factMismatches: graded.factMismatches,
          reason: "manual_rubric_required",
          countsAsAutomaticPass: false,
          manualRubric: true,
        });
        continue;
      }
      results.push({
        caseKey: item.caseKey,
        split,
        execution: "completed",
        verdict: graded.mismatches.length ? "fail" : "pass",
        mismatches: graded.mismatches,
        contractMismatches: graded.contractMismatches,
        factMismatches: graded.factMismatches,
        countsAsAutomaticPass: graded.mismatches.length === 0,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown";
      results.push({
        caseKey: item.caseKey,
        split,
        execution:
          reason === "Document contains no extractable text" ||
          reason.startsWith("unreadable_pdf")
            ? "unmapped"
            : "error",
        verdict: null,
        mismatches: [],
        reason:
          reason === "Document contains no extractable text"
            ? "unreadable_pdf"
            : reason,
      });
    }
  }
  return summarizeChatResults(results, {
    includeHeldout: options.includeHeldout,
    developmentPlanned: scoped.development.length,
    heldoutPlanned: scoped.heldout.length,
  });
}

export function summarizeChatResults(
  results: readonly ChatCaseVerdict[],
  totals: {
    includeHeldout: boolean;
    developmentPlanned: number;
    heldoutPlanned: number;
  },
) {
  const count = (execution: ChatCaseVerdict["execution"], split?: string) =>
    results.filter(
      (item) =>
        item.execution === execution && (!split || item.split === split),
    ).length;
  const bySplit = (split: "development" | "heldout") => {
    const rows = results.filter((item) => item.split === split);
    return {
      planned: rows.length,
      bound: rows.filter((item) => item.execution === "completed").length,
      executed: rows.filter((item) => item.execution === "completed").length,
      pass: rows.filter((item) => item.verdict === "pass").length,
      fail: rows.filter((item) => item.verdict === "fail").length,
      error: count("error", split),
      unmapped: count("unmapped", split),
      deferred: count("deferred", split),
    };
  };
  return {
    countsTowardResearchMetrics: false,
    layer: "application_in_memory",
    adapter: MODEL_ID,
    plannedTotal: totals.includeHeldout
      ? totals.developmentPlanned + totals.heldoutPlanned
      : totals.developmentPlanned,
    development: bySplit("development"),
    heldout: totals.includeHeldout ? bySplit("heldout") : null,
    deferred: results.filter((item) => item.execution === "deferred"),
    unmapped: results.filter((item) => item.execution === "unmapped"),
    fail: results.filter((item) => item.verdict === "fail"),
    error: results.filter((item) => item.execution === "error"),
    manualRubric: results.filter((item) => item.manualRubric),
    results,
  };
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode !== "--first" && mode !== "--development" && mode !== "--all") {
    throw new Error(
      "Usage: node scripts/run-t13-chat-candidates.ts --first|--development|--all",
    );
  }
  const report = await runScopedChatCandidates({
    includeHeldout: mode === "--all",
    caseKeys:
      mode === "--first"
        ? ["DEV-CAND-CHAT-001", "DEV-CAND-CHAT-002", "DEV-CAND-CHAT-003"]
        : undefined,
  });
  console.log(JSON.stringify(report, null, 2));
}
