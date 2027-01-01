import assert from "node:assert/strict";

const LARGE = 250_000;
const FACTOR = 8;

/**
 * Fails when the work grows much faster than its input, without counting on a
 * fast or idle machine: eight times the input may take about eight times as
 * long, while a quadratic algorithm takes sixty-four times.
 */
export async function assertGrows<T>(
  label: string,
  make: (size: number) => T,
  work: (input: T) => unknown,
  large = LARGE,
) {
  const inputs = [make(Math.ceil(large / FACTOR)), make(large)] as const;
  const time = async (input: T) => {
    const started = performance.now();
    await work(input);
    return performance.now() - started;
  };
  let quick = Infinity;
  let slow = Infinity;
  // The best of three, so a pause elsewhere is not read as growth.
  for (let attempt = 0; attempt < 3; attempt++) {
    quick = Math.min(quick, await time(inputs[0]));
    assert.ok(quick < 5_000, `${label}: ${quick} ms`);
    slow = Math.min(slow, await time(inputs[1]));
    // Too quick to be stuck, or growing in step with the input.
    if (slow < 500 || slow < quick * FACTOR * 3) return;
  }
  assert.fail(
    `${label}: ${Math.round(quick)} ms rồi ${Math.round(slow)} ms khi dài gấp ${FACTOR}`,
  );
}

/** The same check for work on `unit` repeated to a length of text. */
export const assertGrowsWithLength = (
  unit: string,
  work: (text: string) => unknown,
) =>
  assertGrows(
    unit.slice(0, 20),
    (length) => unit.repeat(Math.ceil(length / unit.length)),
    work,
  );
