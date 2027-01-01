import assert from "node:assert/strict";

const LARGE = 250_000;
const FACTOR = 8;

/**
 * Fails when the work on `unit` repeated grows much faster than the text,
 * without counting on a fast or idle machine: eight times the text may take
 * about eight times as long, while a quadratic pattern takes sixty-four times.
 */
export function assertGrowsWithLength(
  unit: string,
  work: (text: string) => void,
) {
  const repeated = (length: number) =>
    unit.repeat(Math.ceil(length / unit.length));
  const small = repeated(LARGE / FACTOR);
  const large = repeated(LARGE);
  const time = (text: string) => {
    const started = performance.now();
    work(text);
    return performance.now() - started;
  };
  let quick = Infinity;
  let slow = Infinity;
  // The best of three, so a pause elsewhere is not read as growth.
  for (let attempt = 0; attempt < 3; attempt++) {
    quick = Math.min(quick, time(small));
    assert.ok(quick < 5_000, `${unit.slice(0, 20)}: ${quick} ms`);
    slow = Math.min(slow, time(large));
    // Too quick to be stuck, or growing in step with the text.
    if (slow < 500 || slow < quick * FACTOR * 3) return;
  }
  assert.fail(
    `${unit.slice(0, 20)}: ${Math.round(quick)} ms rồi ${Math.round(slow)} ms khi dài gấp ${FACTOR}`,
  );
}
