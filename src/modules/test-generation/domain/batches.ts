import { estimateOpenAiPromptTokens } from "../../../contracts/ai.ts";
import { TESTGEN_LIMITS } from "../../../contracts/test-generation.ts";
import type { Segment } from "./segments.ts";

/** Room left in the input budget for instructions and rules. */
const SEGMENT_TOKENS = TESTGEN_LIMITS.inputTokens - 3_000;

export function packSegments(segments: readonly Segment[]): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let chars = 0;
  let tokens = 0;
  for (const segment of segments) {
    const text = `${segment.label}\n${segment.text}\n${segment.hiddenText}`;
    const size = segment.text.length + segment.hiddenText.length;
    const cost = estimateOpenAiPromptTokens(text);
    if (
      batch.length &&
      (chars + size > TESTGEN_LIMITS.batchChars ||
        tokens + cost > SEGMENT_TOKENS)
    ) {
      batches.push(batch);
      batch = [];
      chars = 0;
      tokens = 0;
    }
    batch.push(segment.ref);
    chars += size;
    tokens += cost;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

/** Sized so that the answer for one batch fits in the output limit. */
export function packRequirements(
  codes: readonly string[],
  maxCasesPerRequirement: number,
): string[][] {
  const size = Math.max(
    1,
    Math.min(3, Math.floor(10 / maxCasesPerRequirement)),
  );
  const batches: string[][] = [];
  for (let start = 0; start < codes.length; start += size)
    batches.push(codes.slice(start, start + size));
  return batches;
}

/**
 * Halves a batch until each part can be sent. One item that is still too
 * large on its own is reported, so it never costs a call.
 */
export function splitOversized(
  batches: readonly string[][],
  fits: (items: readonly string[]) => boolean,
): { batches: string[][]; oversized: string[][] } {
  const result = {
    batches: [] as string[][],
    oversized: [] as string[][],
  };
  const place = (items: string[]) => {
    if (fits(items)) result.batches.push(items);
    else if (items.length === 1) result.oversized.push(items);
    else {
      const half = Math.ceil(items.length / 2);
      place(items.slice(0, half));
      place(items.slice(half));
    }
  };
  batches.forEach(place);
  return result;
}

export function estimateCalls(input: { segments: readonly Segment[] }): {
  extraction: number;
} {
  return { extraction: packSegments(input.segments).length };
}
