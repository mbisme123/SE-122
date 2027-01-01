import { estimateOpenAiPromptTokens } from "../../../contracts/ai.ts";
import { TESTGEN_LIMITS } from "../../../contracts/test-generation.ts";
import { RULE_PREFIX } from "./matching.ts";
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
    Math.min(3, Math.floor(15 / maxCasesPerRequirement)),
  );
  const batches: string[][] = [];
  for (let start = 0; start < codes.length; start += size)
    batches.push(codes.slice(start, start + size));
  return batches;
}

/**
 * Halves the work of a batch; rules asked about go with both halves. Only when
 * one requirement is left are the rules themselves divided.
 */
export function halve(
  items: readonly string[],
): [string[], string[]] | undefined {
  const rules = items.filter((item) => item.startsWith(RULE_PREFIX));
  const rest = items.filter((item) => !item.startsWith(RULE_PREFIX));
  const [many, kept] = rest.length > 1 ? [rest, rules] : [rules, rest];
  if (many.length < 2) return undefined;
  const half = Math.ceil(many.length / 2);
  return [
    [...many.slice(0, half), ...kept],
    [...many.slice(half), ...kept],
  ];
}

/**
 * Halves a batch until each part can be sent. One part that cannot be halved
 * and is still too large is reported, so it never costs a call.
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
    if (fits(items)) return void result.batches.push(items);
    const halves = halve(items);
    if (halves) halves.forEach(place);
    else result.oversized.push(items);
  };
  batches.forEach(place);
  return result;
}

export function estimateCalls(input: { segments: readonly Segment[] }): {
  extraction: number;
} {
  return { extraction: packSegments(input.segments).length };
}
