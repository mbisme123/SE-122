import type { GradingVerdict } from "../../../../contracts/evaluation.ts";

/** Free text and the hand-written propositions a human grades it against. */
export type ManualReview = {
  text: string;
  propositions: { statement: string; reference: string }[];
};

export function readManualReview(
  grading: Record<string, unknown> | null | undefined,
): ManualReview | null {
  const review = grading?.manualReview as Partial<ManualReview> | undefined;
  if (typeof review?.text !== "string") return null;
  const propositions = Array.isArray(review.propositions)
    ? review.propositions.filter(
        (item) =>
          typeof item?.statement === "string" &&
          typeof item?.reference === "string",
      )
    : [];
  return { text: review.text, propositions };
}

/** A case awaiting review starts with no verdict: the grader must choose. */
export function defaultManualVerdict(
  review: ManualReview | null,
): GradingVerdict | "" {
  return review ? "" : "pass";
}
