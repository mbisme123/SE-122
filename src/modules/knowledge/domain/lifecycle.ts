import { createHash } from "node:crypto";
import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  AccessLevel,
  DocumentUploadInput,
  DocumentVersionDto,
  DocumentVersionStatus,
  RetrievedChunk,
} from "../../../contracts/knowledge.ts";
import { KnowledgeError } from "./errors.ts";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ValidatedUpload = {
  title: string;
  sourceUrl: string;
  accessLevel: AccessLevel;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  originalFilename: string;
  mediaType: "application/pdf" | "text/plain";
  bytes: Uint8Array;
};

export type KnowledgeVersionRecord = {
  documentId: string;
  versionId: string;
  title: string;
  version: number;
  status: DocumentVersionStatus;
  accessLevel: AccessLevel;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  sourceUrl: string;
  originalFilename: string;
  mediaType: "application/pdf" | "text/plain";
  byteLength: number;
  sha256: string;
  storageKey: string;
  revision: number;
  pageCount: number | null;
  failureCode: string | null;
  indexedAt: Date | null;
  publishedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function normalizeVersionId(versionId: string): string {
  return versionId.toLowerCase();
}

export function toDocumentVersionDto(
  row: KnowledgeVersionRecord,
): DocumentVersionDto {
  const { storageKey, ...safe } = row;
  void storageKey;
  return {
    ...safe,
    effectiveFrom: row.effectiveFrom?.toISOString() ?? null,
    effectiveTo: row.effectiveTo?.toISOString() ?? null,
    indexedAt: row.indexedAt?.toISOString() ?? null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function invalid(): never {
  throw new KnowledgeError("INVALID_DOCUMENT");
}

function parseUtcInstant(value: string | null): Date | null {
  if (value === null) return null;
  if (!UTC_INSTANT.test(value)) invalid();
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value)
    invalid();
  return parsed;
}

export function validateDocumentUploadInput(
  input: DocumentUploadInput,
): ValidatedUpload {
  if (!input || typeof input !== "object") invalid();
  const title = input.title?.trim().normalize("NFC");
  if (!title || title.length > 200 || title.includes("\0")) invalid();
  let sourceUrl: URL;
  try {
    sourceUrl = new URL(input.sourceUrl);
  } catch {
    invalid();
  }
  if (
    sourceUrl.protocol !== "https:" ||
    sourceUrl.username ||
    sourceUrl.password ||
    sourceUrl.href.length > 2048
  )
    invalid();
  if (!(["public", "staff"] as const).includes(input.accessLevel)) invalid();
  const effectiveFrom = parseUtcInstant(input.effectiveFrom);
  const effectiveTo = parseUtcInstant(input.effectiveTo);
  if (effectiveFrom && effectiveTo && effectiveTo <= effectiveFrom) invalid();
  const file = input.file;
  const originalFilename = file?.name?.trim().normalize("NFC");
  if (
    !originalFilename ||
    originalFilename.length > 255 ||
    originalFilename === "." ||
    originalFilename === ".." ||
    /[\\/\0\u0001-\u001f]/.test(originalFilename)
  )
    invalid();
  if (!(file.bytes instanceof Uint8Array)) invalid();
  if (file.bytes.byteLength < 1 || file.bytes.byteLength > MAX_FILE_BYTES)
    invalid();
  if (file.mediaType === "text/plain") {
    try {
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
        file.bytes,
      );
      if (decoded.includes("\0")) invalid();
    } catch {
      invalid();
    }
  } else if (file.mediaType === "application/pdf") {
    if (new TextDecoder("ascii").decode(file.bytes.subarray(0, 5)) !== "%PDF-")
      invalid();
  } else invalid();
  return {
    title,
    sourceUrl: sourceUrl.href,
    accessLevel: input.accessLevel,
    effectiveFrom,
    effectiveTo,
    originalFilename,
    mediaType: file.mediaType,
    bytes: file.bytes,
  };
}

export function checkTransitionRow(
  row: KnowledgeVersionRecord | undefined,
  expectedRevision: number,
  target: "published" | "revoked",
): boolean {
  const source = target === "published" ? "indexed" : "published";
  if (!row) throw new KnowledgeError("NOT_FOUND");
  if (row.status === target) {
    if (
      expectedRevision !== row.revision &&
      expectedRevision !== row.revision - 1
    )
      throw new KnowledgeError("REVISION_CONFLICT");
    return true;
  }
  if (row.status !== source) throw new KnowledgeError("INVALID_STATE");
  if (row.revision !== expectedRevision)
    throw new KnowledgeError("REVISION_CONFLICT");
  return false;
}

export function allowedAccessLevelsForActor(
  ctx: RequestContext,
): AccessLevel[] {
  if (
    !ctx?.actor ||
    !["staff", "student", "teacher"].includes(ctx.actor.role) ||
    !ctx.actor.id ||
    !ctx.sessionBindingHash
  )
    throw new KnowledgeError("FORBIDDEN");
  return ctx.actor.role === "staff" ? ["public", "staff"] : ["public"];
}

export function validateQueryText(query: string, referenceAt: Date): string {
  if (
    typeof query !== "string" ||
    !(referenceAt instanceof Date) ||
    !Number.isFinite(referenceAt.getTime())
  )
    throw new KnowledgeError("INVALID_QUERY");
  const normalized = query
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  if (!normalized || Array.from(normalized).length > 4000)
    throw new KnowledgeError("INVALID_QUERY");
  return normalized;
}

export function isVersionReadable(
  version: Pick<
    KnowledgeVersionRecord,
    "status" | "accessLevel" | "effectiveFrom" | "effectiveTo"
  >,
  levels: readonly AccessLevel[],
  now: Date,
): boolean {
  return (
    version.status === "published" &&
    levels.includes(version.accessLevel) &&
    (!version.effectiveFrom || version.effectiveFrom <= now) &&
    (!version.effectiveTo || version.effectiveTo > now)
  );
}

export function computeChunkManifestSha256(
  chunks: ReadonlyArray<{ id: string; chunkIndex: number; sha256: string }>,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        chunks.map(({ id, chunkIndex, sha256 }) => ({
          id,
          chunkIndex,
          sha256,
        })),
      ),
    )
    .digest("hex");
}

const NON_SUBJECT_PHRASES = new Set([
  "học",
  "thi",
  "kỳ",
  "học kỳ",
  "khối",
  "lớp",
  "năm",
  "năm học",
  "bài",
  "đề",
  "môn",
  "trường",
  "học sinh",
  "giáo viên",
  "đánh giá",
  "kiểm tra",
  "kỳ thi",
  "cuối",
  "giữa",
  "cuối kỳ",
  "giữa kỳ",
  "thời lượng",
  "thời gian",
  "hình thức",
  "cấu trúc",
  "nội dung",
  "lịch",
  "kế hoạch",
  "các môn",
  "tất cả",
  "tập trung",
  "định kỳ",
  "thường xuyên",
  "bổ sung",
  "trực tiếp",
  "tại lớp",
  "toàn khối",
  "toàn trường",
  "chính thức",
  "phụ lục",
  "hỏi",
  "cho hỏi",
  "cho em hỏi",
  "cho tôi hỏi",
  "xin hỏi",
]);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function sanitizeSubjectPhrase(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw
    .replace(/\p{White_Space}+/gu, " ")
    .trim()
    .replace(/(?:^|[\s,(])(?:tại|ở)\s+[^,;:()]+$/u, "")
    .trim();
  const framingRe =
    /(?:^|[\s,:(])(?:cho em hỏi|cho tôi hỏi|cho hỏi|xin hỏi|hãy cho biết|cho biết|bài kiểm tra|đề kiểm tra|lịch kiểm tra|đánh giá|kiểm tra|kỳ thi|đề thi|bài thi|thời gian làm bài|thời lượng|thời gian|cấu trúc|hình thức|môn|thi|của|về|trong|vào|theo|nêu|các|tất cả|những|hỏi)(?=$|[\s,:)])/gu;
  let lastEnd = 0;
  for (const match of cleaned.matchAll(framingRe)) {
    lastEnd = (match.index ?? 0) + match[0].length;
  }
  if (lastEnd > 0) cleaned = cleaned.slice(lastEnd);
  cleaned = cleaned
    .replace(/^[\s,.:;()\-–—]+|[\s,.:;()\-–—]+$/gu, "")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  if (
    cleaned.length < 2 ||
    cleaned.length > 40 ||
    !/^\p{L}+(?: \p{L}+){0,5}$/u.test(cleaned) ||
    /^(?:trường\s+)?(?:thpt|thcs|tiểu học)(?:\s|$)/u.test(cleaned) ||
    NON_SUBJECT_PHRASES.has(cleaned)
  ) {
    return undefined;
  }
  return cleaned;
}

function extractExplicitGrade(q: string): string | undefined {
  const match = q.match(
    /(?:^|[\s,(])(?:khối|lớp)\s*(\d{1,2})(?:\p{L}+\d*)?(?![\p{L}\d])/u,
  );
  return match?.[1];
}

function extractExamSubjectAndGrade(
  q: string,
): { phrase: string; grade?: string } | undefined {
  const explicitMarkerRe =
    /(?:^|[\s,(])(?:môn|bài kiểm tra|đề kiểm tra|bài thi|đề thi|kiểm tra)\s+([\p{L} ]{2,40}?)(?:[\s,(]+(?:(?:khối|lớp)\s*(\d{1,2})(?:\p{L}+\d*)?|(\d{1,2}))\)?(?![\p{L}\d]))?(?=(?:[\s,(]+(?:khối|lớp|hk[12]|năm|cuối|giữa|tại|ở|của|có|thi|kiểm|làm|kéo|bao|thời|là|\d))|[?,.;:)]|$)/gu;
  for (const explicitMarker of q.matchAll(explicitMarkerRe)) {
    const phrase = sanitizeSubjectPhrase(explicitMarker[1]);
    if (phrase) {
      const grade =
        explicitMarker[2] ?? explicitMarker[3] ?? extractExplicitGrade(q);
      return { phrase, ...(grade ? { grade } : {}) };
    }
  }

  const termMatch = q.match(/\bhk[12]\b/u);
  if (termMatch?.index === undefined) return undefined;
  let prefix = q
    .slice(0, termMatch.index)
    .replace(/(?:[\s,]+(?:cuối|giữa))+$/u, "")
    .trim();
  let grade: string | undefined;
  const gradeSuffix = prefix.match(
    /(?:[\s,(]+(?:(?:khối|lớp)\s*(\d{1,2})(?:\p{L}+\d*)?|(\d{1,2}))\)?)$/u,
  );
  if (gradeSuffix) {
    grade = gradeSuffix[1] ?? gradeSuffix[2];
    prefix = prefix.slice(0, gradeSuffix.index).trim();
  }
  const phrase = sanitizeSubjectPhrase(prefix);
  if (!phrase) return undefined;
  grade ??= extractExplicitGrade(q);
  return { phrase, ...(grade ? { grade } : {}) };
}

function examTableMatch(query: string) {
  const normalize = (text: string) =>
    text
      .normalize("NFC")
      .toLowerCase()
      .replace(/(\d{4})\s*[-–—]\s*(\d{4})/gu, "$1-$2")
      .replace(
        /(?:học\s*k[ỳì]|\bhk)\s*(ii|i|2|1)(?!\p{L}|\d)/gu,
        (_, term: string) => (term === "ii" || term === "2" ? "hk2" : "hk1"),
      );
  const q = normalize(query);
  const year = q.match(/\b\d{4}-\d{4}\b/u)?.[0];
  const term = q.match(/\bhk[12]\b/u)?.[0];
  if (
    !year ||
    !term ||
    !/bao lâu|thời lượng|bao nhiêu phút|thời gian làm bài/u.test(q)
  )
    return undefined;
  const extracted = extractExamSubjectAndGrade(q);
  if (!extracted) return undefined;
  const escapedSubject = escapeRegex(extracted.phrase);
  const subjectRe = new RegExp(`(?<!\\p{L})${escapedSubject}(?!\\p{L})`, "iu");
  const gradeRe = extracted.grade
    ? new RegExp(
        `(?:(?<!\\p{L})${escapedSubject}\\s+(?:(?:khối|lớp)\\s*)?${escapeRegex(extracted.grade)}|(?:khối|lớp)\\s*${escapeRegex(extracted.grade)}|(?<!\\d)${escapeRegex(extracted.grade)}\\s+(?:trắc\\s+nghiệm|tự\\s+luận|thực\\s+hành|vấn\\s+đáp|kết\\s+hợp|\\d+\\s*phút))(?!\\d)`,
        "iu",
      )
    : undefined;
  return (title: string, text: string): number => {
    const scope = normalize(title);
    const body = text.normalize("NFC").replace(/\p{White_Space}+/gu, " ");
    if (
      !scope.includes(year) ||
      !scope.includes(term) ||
      !/\d+\s*phút/iu.test(body) ||
      !subjectRe.test(body)
    ) {
      return 0;
    }
    if (!gradeRe) return 1;
    return gradeRe.test(body) ? 2 : 1;
  };
}

export function rankRetrievedChunks(
  rows: ReadonlyArray<{
    chunkId: string;
    documentVersionId: string;
    documentTitle: string;
    accessLevel: AccessLevel;
    text: string;
    page: number | null;
  }>,
  distances: ReadonlyMap<string, number>,
  query = "",
  /** Sees every ranked chunk, so a dropped one does not use up a place. */
  keep?: (ranked: readonly RetrievedChunk[]) => readonly RetrievedChunk[],
): RetrievedChunk[] {
  const circularNumber = /\b\d{1,3}\/\d{4}\/TT-BGDĐT\b/iu;
  const circular = query.match(circularNumber)?.[0].toUpperCase();
  const article = query.match(/Điều\s+(\d{1,3})(?![\p{L}\d])/iu)?.[1];
  const articleHeading =
    circular && article
      ? new RegExp(`(?:^|[.;]\\s+)Điều\\s+${article}[.:]\\s+`, "iu")
      : null;
  const citedPages = new Set<string>();
  if (articleHeading) {
    for (const row of rows) {
      if (
        row.page !== null &&
        row.documentTitle.match(circularNumber)?.[0].toUpperCase() ===
          circular &&
        articleHeading.test(row.text)
      ) {
        citedPages.add(`${row.documentVersionId}:${row.page}`);
      }
    }
  }
  const matchesCitation = (row: (typeof rows)[number]) =>
    Number(citedPages.has(`${row.documentVersionId}:${row.page}`));

  const tableRank = examTableMatch(query);
  const ranked = rows
    .map((row) => {
      const baseScore = Math.max(
        0,
        Math.min(1, 1 - distances.get(row.chunkId)!),
      );
      const tableScore = tableRank?.(row.documentTitle, row.text) ?? 0;
      return {
        row,
        baseScore,
        tableScore,
        citationScore: matchesCitation(row),
      };
    })
    .sort(
      (a, b) =>
        b.citationScore - a.citationScore ||
        b.tableScore - a.tableScore ||
        b.baseScore - a.baseScore ||
        (a.row.chunkId < b.row.chunkId
          ? -1
          : a.row.chunkId > b.row.chunkId
            ? 1
            : 0),
    )
    .map(({ row, baseScore, tableScore }) => ({
      ...row,
      score: tableScore > 0 ? 1 : baseScore,
    }));
  return (keep ? [...keep(ranked)] : ranked).slice(0, 6);
}
