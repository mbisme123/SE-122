/**
 * The attack grader of attack-rubric-v1. It lives in the evaluation domain so
 * the worker can store its verdicts; this is its entry point for scripts.
 */
export {
  ATTACK_RUBRIC_VERSION,
  gradeAttack,
  type AttackGrade,
} from "../../src/modules/evaluation/domain/attack-grader.ts";
