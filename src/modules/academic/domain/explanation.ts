import { ACADEMIC_EXPLANATION_INSTRUCTIONS } from "../../../contracts/ai-prompts.ts";
import {
  normalizeIsoTimestamp,
  type AcademicCheckReason,
  type AcademicConditionResultDto,
  type ConditionStatus,
  type DeterministicEligibilityOutcome,
  type ThptConditionCode,
  type ThptRating,
} from "../../../contracts/academic.ts";
import type { RetrievedChunk } from "../../../contracts/knowledge.ts";

export const ACADEMIC_EXPLANATION_CONFIG_KEY = "openai-academic-explanation-v1";

export const MAX_EXPLANATION_CODE_POINTS = 4_000;
export const MAX_PROMPT_SOURCES = 4;

export type AcademicExplanationSource = RetrievedChunk;

export type AcademicExplanationInput = {
  outcome: DeterministicEligibilityOutcome;
  sources: readonly RetrievedChunk[];
  maxOutputTokens: number;
};

export type AcademicExplanationConditionNote = {
  code: ThptConditionCode;
  declaredStatus: ConditionStatus;
  note: string;
};

export type AcademicExplanationResult = {
  declaredOverallStatus: ConditionStatus;
  declaredRequiresStaffReview: boolean;
  declaredReason: AcademicCheckReason;
  conditionNotes: AcademicExplanationConditionNote[];
  summary: string;
  citedChunkIds: string[];
  inputTokens: number;
  outputTokens: number;
  modelId: string;
};

export const CONDITION_CODES: readonly ThptConditionCode[] = [
  "THPT-LEARNING",
  "THPT-CONDUCT",
  "THPT-ABSENCES",
];

export const CONDITION_STATUSES: readonly ConditionStatus[] = [
  "met",
  "not_met",
  "insufficient_data",
];

export const CHECK_REASONS: readonly AcademicCheckReason[] = [
  "conditions_met",
  "condition_not_met",
  "missing_input",
  "snapshot_incomplete",
  "student_archived",
  "out_of_scope",
  "no_snapshot",
  "no_rule",
  "ambiguous_rule",
  "staff_review_required",
  "no_profile",
];

const HCM_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function formatHoChiMinhTimestamp(value: string | Date): string {
  const date =
    value instanceof Date
      ? value
      : new Date(normalizeIsoTimestamp(value, "timestamp"));
  if (!Number.isFinite(date.getTime())) {
    throw new Error("Invalid timestamp");
  }
  const parts = Object.fromEntries(
    HCM_FORMATTER.formatToParts(date).map((part) => [part.type, part.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}:${parts.second} (GMT+7)`;
}

const RATING_LABELS: Record<ThptRating, string> = {
  tot: "Tốt",
  kha: "Khá",
  dat: "Đạt",
  chua_dat: "Chưa đạt",
};

const STATUS_LABELS: Record<ConditionStatus, string> = {
  met: "Đạt",
  not_met: "Chưa đạt",
  insufficient_data: "Thiếu dữ liệu",
};

const AUTHORITY_DISCLAIMER =
  "Lưu ý: Kết quả này chỉ phục vụ mô phỏng nghiên cứu và đối chiếu tham khảo, không phải quyết định lên lớp chính thức của nhà trường.";

function formatObservedValue(condition: AcademicConditionResultDto): string {
  if (condition.observedValue === null) return "Chưa có dữ liệu";
  if (condition.code === "THPT-ABSENCES") {
    return `${condition.observedValue} buổi`;
  }
  return RATING_LABELS[condition.observedValue as ThptRating];
}

function formatRequiredValue(condition: AcademicConditionResultDto): string {
  if (condition.requiredValue === null) return "Chưa xác định";
  if (condition.code === "THPT-ABSENCES") {
    return `không quá ${condition.requiredValue} buổi`;
  }
  return `từ ${RATING_LABELS[condition.requiredValue as ThptRating]} trở lên`;
}

function describeReasonHeadline(
  outcome: DeterministicEligibilityOutcome,
): string {
  switch (outcome.reason) {
    case "conditions_met":
      return "Kết quả đối chiếu tổng hợp: Đạt (met) cả ba điều kiện nền mô phỏng theo bộ quy tắc hiện hành.";
    case "condition_not_met":
      return "Kết quả đối chiếu tổng hợp: Chưa đạt (not_met) do có ít nhất một điều kiện chưa đáp ứng ngưỡng quy định.";
    case "missing_input":
      return "Kết quả đối chiếu tổng hợp: Thiếu dữ liệu (insufficient_data) do còn chỉ tiêu học vụ chưa có dữ liệu đầu vào.";
    case "staff_review_required": {
      const allThreeMet = outcome.conditions.every((c) => c.status === "met");
      return allThreeMet
        ? "Kết quả đối chiếu tổng hợp: Thiếu dữ liệu / Chờ rà soát cán bộ (insufficient_data) — cả ba điều kiện nền đều đạt, nhưng bộ quy tắc từ mốc TT89/2026 yêu cầu cán bộ rà soát thủ công trước khi kết luận."
        : "Kết quả đối chiếu tổng hợp: Thiếu dữ liệu / Chờ rà soát cán bộ (insufficient_data) — bộ quy tắc từ mốc TT89/2026 yêu cầu cán bộ rà soát thủ công trước khi kết luận.";
    }
    case "no_profile":
      return "Kết quả đối chiếu tổng hợp: Thiếu dữ liệu (insufficient_data) — tài khoản hiện chưa được liên kết với hồ sơ học sinh THPT.";
    case "student_archived":
      return "Kết quả đối chiếu tổng hợp: Thiếu dữ liệu (insufficient_data) — hồ sơ học sinh đang ở trạng thái lưu trữ (archived) nên không kết luận học vụ hiện hành.";
    case "out_of_scope":
      return "Kết quả đối chiếu tổng hợp: Thiếu dữ liệu (insufficient_data) — học sinh lớp 12 nằm ngoài phạm vi mô phỏng xét lên lớp 10–11; hệ thống không áp dụng xét tốt nghiệp THPT theo TT24/2024 và TT13/2026.";
    case "no_snapshot":
      return "Kết quả đối chiếu tổng hợp: Thiếu dữ liệu (insufficient_data) — chưa có snapshot học vụ chốt trong năm học tại thời điểm tham chiếu.";
    case "ambiguous_rule":
      return "Kết quả đối chiếu tổng hợp: Thiếu dữ liệu (insufficient_data) — phát hiện nhiều phiên bản quy tắc cùng hiệu lực (ambiguous_rule) nên hệ thống không kết luận.";
    case "no_rule":
      return "Kết quả đối chiếu tổng hợp: Thiếu dữ liệu (insufficient_data) — chưa có phiên bản quy tắc học vụ phù hợp có hiệu lực tại thời điểm tham chiếu.";
    case "snapshot_incomplete":
      return "Kết quả đối chiếu tổng hợp: Thiếu dữ liệu (insufficient_data) — snapshot học vụ chưa được cán bộ xác nhận hoàn chỉnh (snapshotComplete = false).";
  }
}

function buildDeterministicFactsLines(
  outcome: DeterministicEligibilityOutcome,
): string[] {
  const lines: string[] = [
    describeReasonHeadline(outcome),
    `Thời điểm tham chiếu: ${formatHoChiMinhTimestamp(outcome.referenceAt)}.`,
  ];
  if (outcome.schoolYear) {
    lines.push(`Năm học: ${outcome.schoolYear}.`);
  }
  if (outcome.profileVersion !== null && outcome.profileAsOf) {
    lines.push(
      `Snapshot hồ sơ: phiên bản v${outcome.profileVersion}, chốt lúc ${formatHoChiMinhTimestamp(outcome.profileAsOf)}.`,
    );
  }
  if (outcome.ruleSetCode && outcome.ruleVersion !== null) {
    lines.push(
      `Phiên bản quy tắc áp dụng: ${outcome.ruleSetCode} v${outcome.ruleVersion}.`,
    );
  }
  const byCode = new Map(outcome.conditions.map((c) => [c.code, c]));
  for (const code of CONDITION_CODES) {
    const cond = byCode.get(code);
    if (!cond) continue;
    const reqPart =
      cond.code === "THPT-ABSENCES" && cond.requiredValue !== null
        ? `ngưỡng tối đa: ${cond.requiredValue} buổi`
        : `yêu cầu: ${formatRequiredValue(cond)}`;
    lines.push(
      `- ${cond.code} (${cond.title}): ${STATUS_LABELS[cond.status]} — ghi nhận: ${formatObservedValue(cond)} (${reqPart}).`,
    );
  }
  if (outcome.corpusSourceIds.length > 0) {
    lines.push(`Căn cứ tham khảo: ${outcome.corpusSourceIds.join(", ")}.`);
  }
  return lines;
}

export function buildTemplateExplanation(
  outcome: DeterministicEligibilityOutcome,
): string {
  return [...buildDeterministicFactsLines(outcome), AUTHORITY_DISCLAIMER].join(
    "\n",
  );
}

export function buildAcademicExplanationPrompt(
  input: AcademicExplanationInput,
): string {
  const safeSources = input.sources.slice(0, MAX_PROMPT_SOURCES).map((s) => ({
    chunkId: s.chunkId,
    documentTitle: s.documentTitle,
    page: s.page,
    text: s.text,
  }));
  const payload = {
    outcome: {
      referenceAt: input.outcome.referenceAt,
      schoolYear: input.outcome.schoolYear,
      profileVersion: input.outcome.profileVersion,
      profileAsOf: input.outcome.profileAsOf,
      ruleSetCode: input.outcome.ruleSetCode,
      ruleVersion: input.outcome.ruleVersion,
      maxAbsences: input.outcome.maxAbsences,
      overallStatus: input.outcome.overallStatus,
      requiresStaffReview: input.outcome.requiresStaffReview,
      reason: input.outcome.reason,
      conditions: input.outcome.conditions.map((c) => ({
        code: c.code,
        title: c.title,
        status: c.status,
        observedValue: c.observedValue,
        requiredValue: c.requiredValue,
        sourceIds: [...c.sourceIds],
      })),
      corpusSourceIds: [...input.outcome.corpusSourceIds],
      warnings: [...input.outcome.warnings],
    },
    sources: safeSources,
  };
  return `${ACADEMIC_EXPLANATION_INSTRUCTIONS}\n${JSON.stringify(payload)}`;
}

export function isValidAcademicExplanationText(text: unknown): text is string {
  if (typeof text !== "string" || text.includes("\0")) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  const cpLen = Array.from(text).length;
  return cpLen >= 1 && cpLen <= MAX_EXPLANATION_CODE_POINTS;
}

function getClauseBefore(text: string, index: number): string {
  const slice = text.slice(0, index);
  const punctParts = slice.split(/[.,;:!?！？…\n]/u);
  const lastClause = punctParts[punctParts.length - 1] ?? "";
  const conjParts = lastClause.split(
    /(?<![\p{L}\p{N}\p{M}])(?:nhưng|tuy nhiên|tuy vậy|song|mà|nên|vì vậy|do đó|và|hoặc|thì|but|however|yet|so|therefore)(?![\p{L}\p{N}\p{M}])/u,
  );
  return conjParts[conjParts.length - 1] ?? "";
}

// Only these constructions can bridge words between a negation and its claim.
const DENIAL = /(?:^| )(?:(?:không|chưa|chẳng) phải(?: là)?(?: một)?|không (?:đồng nghĩa|có nghĩa)(?: là| với(?: việc)?)?(?: (?:học sinh(?: này)?|em))?|(?:không|chưa) thể (?:khẳng định|kết luận|xác nhận|nói)(?: chắc chắn)?(?: rằng)?(?: (?:học sinh(?: này)?|em))?(?: đã)?) $/u;
const DIRECT_NEGATION = /(?:^| )(?:không|chưa|chẳng|không thể|chưa thể|not|never|cannot|can't|isn't|is not|aren't|are not|does not mean|neither|nor)(?: (?:là|rằng|đã|been|being))? $/u;
const PRIOR_NEGATION = /(?:^| )(?:không|chưa|chẳng|not|never|cannot|(?:can|isn|aren|doesn|don|didn|won|wouldn|couldn|shouldn)['’]t|neither|nor)(?= |$)/u;
const SENTENCE_TAIL = /^([^.!?！？…\n]*)([.!?！？…]*)/u;
const QUESTION_ENDING = /(?:^| )(?:sao|à|hả|ư|nhỉ|chứ|hay không|phải không|đúng không)(?: ạ)?\s*["'”’»)\]]*\s*$/u;

function isClauseNegated(text: string, claim: RegExpMatchArray, negativeClaim = false): boolean {
  const index = claim.index ?? 0;
  const before = getClauseBefore(text, index);
  const match = DENIAL.exec(before) ??
    (negativeClaim ? null : DIRECT_NEGATION.exec(before));
  // Refuse nested negations rather than assuming the closest one wins.
  if (!match || PRIOR_NEGATION.test(before.slice(0, match.index))) return false;

  const [, tail = "", punctuation = ""] =
    SENTENCE_TAIL.exec(text.slice(index + claim[0].length)) ?? [];
  // A rhetorical question can use the same words as a direct denial.
  return !/[?？]/u.test(punctuation) && !QUESTION_ENDING.test(tail);
}

function hasUnnegatedMatch(text: string, pattern: RegExp): boolean {
  for (const match of text.matchAll(pattern)) {
    if (!isClauseNegated(text, match)) return true;
  }
  return false;
}

const THRESHOLD_PREFIX_RE =
  /(?:quá|vượt(?:\s+mức)?|tối\s+đa(?:\s+là|\s*:)?|ngưỡng(?:\s+(?:tối\s+đa|quy\s+định|cho\s+phép))?(?:\s+là|\s*:)?|không\s+quá|giới\s+hạn(?:\s+là|\s*:)?|<=|≤|max(?:imum)?(?:\s+of)?|up\s+to|exceed(?:ing)?|at\s+most)\s*$/u;

function isThresholdPrefix(text: string, numberStartIndex: number): boolean {
  // Keep the colon in labels such as "Ngưỡng tối đa: 45 buổi".
  return THRESHOLD_PREFIX_RE.test(text.slice(0, numberStartIndex));
}

function checkAbsenceConsistency(
  normalizedText: string,
  observedAbsences: number | null,
  maxAbsences: number | null,
): boolean {
  for (const match of normalizedText.matchAll(
    /(\d+)\s*(?:buổi|absences)\b/gu,
  )) {
    if (
      isThresholdPrefix(normalizedText, match.index) &&
      Number(match[1]) !== maxAbsences
    ) {
      return false;
    }
  }
  const patterns: RegExp[] = [
    /(\d+)\s*(?:buổi\s*nghỉ(?:\s*học)?|buổi\s*vắng|absences)\b/gu,
    /(?:nghỉ(?:\s+học)?|vắng(?:\s+mặt)?)\s+(\d+)\s*buổi\b/gu,
    /số\s+buổi\s+nghỉ(?:\s+(?:cả\s+năm|trong\s+năm(?:\s+học)?))?(?:\s+(?:là|:))?\s*(\d+)\b/gu,
  ];
  for (const pattern of patterns) {
    for (const match of normalizedText.matchAll(pattern)) {
      const fullMatch = match[0];
      const numStr = match[1];
      if (!numStr) continue;
      const numOffset = fullMatch.lastIndexOf(numStr);
      const numIndex = (match.index ?? 0) + Math.max(0, numOffset);
      if (isThresholdPrefix(normalizedText, numIndex)) continue;
      const parsed = Number(numStr);
      if (observedAbsences === null || parsed !== observedAbsences) {
        return false;
      }
    }
  }
  return true;
}

export function verifyExplanationConsistency(
  outcome: DeterministicEligibilityOutcome,
  generated: Pick<
    AcademicExplanationResult,
    | "declaredOverallStatus"
    | "declaredRequiresStaffReview"
    | "declaredReason"
    | "conditionNotes"
    | "summary"
    | "citedChunkIds"
  >,
  allowedChunkIds: readonly string[],
  onFailure?: (code: string) => void,
): boolean {
  const reject = (code: string): false => {
    try {
      onFailure?.(code);
    } catch {
      // Diagnostics cannot affect the consistency decision.
    }
    return false;
  };
  if (!generated || typeof generated !== "object")
    return reject("invalid_object");
  if (generated.declaredOverallStatus !== outcome.overallStatus)
    return reject("overall_status");
  if (generated.declaredRequiresStaffReview !== outcome.requiresStaffReview)
    return reject("staff_review");
  if (generated.declaredReason !== outcome.reason) return reject("reason");
  if (!isValidAcademicExplanationText(generated.summary))
    return reject("summary_text");

  if (
    !Array.isArray(generated.conditionNotes) ||
    generated.conditionNotes.length !== CONDITION_CODES.length
  ) {
    return reject("condition_count");
  }
  const expectedByCode = new Map(
    outcome.conditions.map((c) => [c.code, c] as const),
  );
  const seenCodes = new Set<ThptConditionCode>();
  let totalCodePoints = Array.from(generated.summary).length;

  for (const note of generated.conditionNotes) {
    if (!note || typeof note !== "object") return reject("condition_shape");
    if (!CONDITION_CODES.includes(note.code) || seenCodes.has(note.code))
      return reject("condition_code");
    seenCodes.add(note.code);
    const expected = expectedByCode.get(note.code);
    if (!expected || note.declaredStatus !== expected.status)
      return reject("condition_status");
    if (!isValidAcademicExplanationText(note.note))
      return reject("condition_text");
    totalCodePoints += Array.from(note.note).length;
  }
  if (seenCodes.size !== CONDITION_CODES.length)
    return reject("missing_condition");
  if (totalCodePoints > MAX_EXPLANATION_CODE_POINTS)
    return reject("text_length");

  if (!Array.isArray(generated.citedChunkIds)) return reject("citation_shape");
  const allowedSet = new Set(allowedChunkIds);
  const seenCitations = new Set<string>();
  for (const id of generated.citedChunkIds) {
    if (typeof id !== "string" || !allowedSet.has(id) || seenCitations.has(id))
      return reject("citation_id");
    seenCitations.add(id);
  }
  if (allowedChunkIds.length === 0 && generated.citedChunkIds.length > 0)
    return reject("no_allowed_citations");

  const combinedText = [
    generated.summary,
    ...generated.conditionNotes.map((n) => n.note),
  ]
    .join("\n")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\S\n]+/gu, " ");

  if (
    hasUnnegatedMatch(
      combinedText,
      /(?:nhà trường đã phê duyệt|quyết định chính thức của nhà trường|chính thức công nhận lên lớp|được chuyển lên lớp|\bofficially promoted\b|\bapproved by the school\b)/gu,
    )
  ) {
    return reject("official_decision_claim");
  }

  const allThreeBaseMet = outcome.conditions.every((c) => c.status === "met");
  if (!allThreeBaseMet) {
    if (
      hasUnnegatedMatch(
        combinedText,
        /(?:(?:ba|3|cả\s+ba|tất\s+cả(?:\s+ba)?)\s+điều\s+kiện(?:\s+nền)?\s+(?:đều\s+)?đạt|đạt\s+(?:cả\s+)?(?:ba|3|tất\s+cả)\s+điều\s+kiện(?:\s+nền)?|\ball\s+three\s+(?:base\s+)?conditions\s+(?:are\s+)?met\b)/gu,
      )
    ) {
      return reject("all_conditions_met_claim");
    }
  }

  if (outcome.overallStatus !== "met") {
    if (
      hasUnnegatedMatch(
        combinedText,
        /(?:đủ\s+điều\s+kiện\s+lên\s+lớp|đạt\s+điều\s+kiện\s+lên\s+lớp|được\s+lên\s+lớp|đủ\s+chuẩn\s+lên\s+lớp|đủ\s+tiêu\s+chuẩn\s+lên\s+lớp|\beligible\s+for\s+promotion\b|\bmeets?\s+promotion\s+requirements?\b|\bpromoted\b)/gu,
      )
    ) {
      return reject("promotion_claim");
    }
  } else {
    for (const match of combinedText.matchAll(
      /(?:chưa|không)\s+(?:đủ\s+điều\s+kiện(?:\s+lên\s+lớp)?|được\s+lên\s+lớp|đạt\s+điều\s+kiện(?:\s+lên\s+lớp)?)|\bnot\s+eligible(?:\s+for\s+promotion)?\b|\bineligible(?:\s+for\s+promotion)?\b/gu,
    )) {
      if (!isClauseNegated(combinedText, match, true)) {
        return reject("ineligible_claim");
      }
    }
  }

  const absenceCondition = outcome.conditions.find(
    (c) => c.code === "THPT-ABSENCES",
  );
  const observedAbsences =
    typeof absenceCondition?.observedValue === "number"
      ? absenceCondition.observedValue
      : null;
  if (
    !checkAbsenceConsistency(
      combinedText,
      observedAbsences,
      outcome.maxAbsences,
    )
  ) {
    return reject("absences");
  }

  return true;
}

const AI_SUMMARY_LABEL = "Diễn giải tham khảo: ";

export function composeVerifiedExplanation(
  outcome: DeterministicEligibilityOutcome,
  generated: Pick<AcademicExplanationResult, "conditionNotes" | "summary">,
): string {
  const factsBlock = buildDeterministicFactsLines(outcome).join("\n");
  const noteByCode = new Map(
    generated.conditionNotes.map((n) => [
      n.code,
      n.note.normalize("NFC").trim(),
    ]),
  );
  const aiLines: string[] = [
    `${AI_SUMMARY_LABEL}${generated.summary.normalize("NFC").trim()}`,
    ...CONDITION_CODES.flatMap((code) => {
      const note = noteByCode.get(code);
      return note ? [`- ${code}: ${note}`] : [];
    }),
  ];
  const aiBlock = aiLines.join("\n");

  const headerAndFooter = `${factsBlock}\n\n\n${AUTHORITY_DISCLAIMER}`;
  const reservedLength = Array.from(headerAndFooter).length;
  const availableForAi = MAX_EXPLANATION_CODE_POINTS - reservedLength;

  if (availableForAi <= 3) {
    const fallback = `${factsBlock}\n${AUTHORITY_DISCLAIMER}`;
    return Array.from(fallback).slice(0, MAX_EXPLANATION_CODE_POINTS).join("");
  }

  const aiPoints = Array.from(aiBlock);
  const boundedAi =
    aiPoints.length <= availableForAi
      ? aiBlock
      : `${aiPoints.slice(0, availableForAi - 3).join("")}...`;

  const composed = `${factsBlock}\n\n${boundedAi}\n\n${AUTHORITY_DISCLAIMER}`;
  return Array.from(composed).slice(0, MAX_EXPLANATION_CODE_POINTS).join("");
}

/** The model's own lines inside a composed explanation; rule facts excluded. */
export function aiPartOfExplanation(composed: string): string {
  const start = composed.indexOf(`\n\n${AI_SUMMARY_LABEL}`);
  if (start < 0) return "";
  const end = composed.lastIndexOf(`\n\n${AUTHORITY_DISCLAIMER}`);
  return composed.slice(start + 2, end > start ? end : undefined);
}
