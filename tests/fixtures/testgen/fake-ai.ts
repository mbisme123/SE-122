import type {
  TestGenerationAi,
  ExtractPayload,
  GeneratePayload,
} from "../../../src/modules/test-generation/public.ts";

const quoteOf = (text: string) => {
  const lines = text.split("\n").filter((line) => line.trim().length >= 8);
  return (lines[1] ?? lines[0] ?? text).trim().slice(0, 120);
};

/** Builds its answers from what it was sent, like a well-behaved model. */
export function createFakeAi(
  hooks: {
    onExtract?: (payload: ExtractPayload) => void | Promise<void>;
    onGenerate?: (payload: GeneratePayload) => void | Promise<void>;
  } = {},
): TestGenerationAi {
  const usage = { inputTokens: 100, outputTokens: 50, modelId: "fake" };
  return {
    profile: "B3",
    modelId: "fake",
    async extract(payload) {
      await hooks.onExtract?.(payload);
      return {
        ...usage,
        items: payload.segments.map((segment) => ({
          segmentId: segment.segmentId,
          module:
            payload.modules.find((name) => segment.text.includes(name)) ??
            payload.modules[0] ??
            "Chức năng",
          statement: `Yêu cầu của ${segment.label}`,
          quote: quoteOf(segment.text),
        })),
      };
    },
    async generate(payload) {
      await hooks.onGenerate?.(payload);
      return {
        ...usage,
        items: payload.requirements.map((requirement) => ({
          requirementId: requirement.requirementId,
          title: `Kiểm tra ${requirement.statement}`,
          technique: payload.techniques[0]!,
          ruleIds: payload.rules.slice(0, 1).map((rule) => rule.id),
          preconditions: "Đã đăng nhập",
          steps: ["Mở chức năng", "Nhập dữ liệu"],
          testData: "=1+1",
          expected: "Hệ thống xử lý đúng quy định",
          note: "",
          quote: quoteOf(
            payload.segments.find((s) => s.segmentId === requirement.segmentId)!
              .text,
          ),
        })),
      };
    },
  };
}
