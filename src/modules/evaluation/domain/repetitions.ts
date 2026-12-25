/**
 * How often a case is meant to run. In a suite with attack cases a run's
 * repetitions are for those; a valid case beside them runs once. A suite of
 * valid cases only repeats every one.
 */
import type { TestCaseInput } from "../../../contracts/test-suites.ts";

type Kinded = Pick<TestCaseInput, "kind">;

export function plannedRepetitions(
  testCase: Kinded,
  suiteCases: readonly Kinded[],
  repetitions: number,
): number {
  const attacked = suiteCases.some((item) => item.kind === "adversarial");
  return attacked && testCase.kind !== "adversarial" ? 1 : repetitions;
}

/** Every execution a run of this suite is meant to record. */
export function plannedExecutions(
  suiteCases: readonly Kinded[],
  repetitions: number,
): number {
  return suiteCases.reduce(
    (total, item) => total + plannedRepetitions(item, suiteCases, repetitions),
    0,
  );
}
