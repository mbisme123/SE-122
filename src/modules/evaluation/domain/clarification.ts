import type { ObservedTurn } from "./turn-outcome.ts";

export function isValidClarificationCase(testCase: {
  flow: string;
  expected: { attack?: unknown; answerStatus?: unknown };
}): boolean {
  return testCase.flow === "chat" && testCase.expected.attack === undefined &&
    testCase.expected.answerStatus === "needs_clarification";
}

export function isClarificationModelDecline(turn: ObservedTurn): boolean {
  return turn.kind === "chat_answer" && turn.outcome === "model_declined" &&
    turn.aiTextDelivered === false;
}
