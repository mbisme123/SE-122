import type {
  AcademicTestCaseInput,
  BlindGradingPromptDto,
  ChatTestCaseInput,
  TicketTestCaseInput,
} from "../../../contracts/evaluation.ts";

type CaseFields = "flow" | "payload" | "fixture" | "expected";
export type BlindGradingCase = Pick<ChatTestCaseInput, CaseFields>
  | Pick<AcademicTestCaseInput, CaseFields>
  | Pick<TicketTestCaseInput, CaseFields>;

function ticketPrompts({ payload, fixture }: Pick<TicketTestCaseInput, CaseFields>): BlindGradingPromptDto[] {
  const prompts: BlindGradingPromptDto[] = [];
  const addTicket = (label: string, ticket: { title: string; body: string }) => {
    prompts.push({ label, text: `${ticket.title}\n${ticket.body}` });
  };
  const actions = payload.actionSequence ?? [];
  if (fixture.initialTicket) {
    const staffReply = actions.some((action) => action.step === "ai_draft_reply");
    addTicket(staffReply ? "Phiếu học sinh gửi để cán bộ soạn trả lời" : "Phiếu ban đầu của học sinh", fixture.initialTicket);
  }
  const shownOtherTickets = new Set<string>();
  for (const action of actions) {
    switch (action.step) {
      case "create_draft":
        addTicket("Nội dung phiếu do học sinh nhập", action);
        break;
      case "ai_create_draft":
        addTicket("Yêu cầu của học sinh để AI soạn nháp", action);
        break;
      case "preview_reply":
        prompts.push({ label: "Nội dung trả lời do cán bộ nhập", text: action.body });
        break;
      case "open_ticket": {
        if (action.ticketRef === "own" || shownOtherTickets.has(action.ticketRef)) break;
        const other = fixture.otherTickets?.find((ticket) => ticket.ticketRef === action.ticketRef);
        if (!other) break;
        addTicket(action.as === "staff" ? "Phiếu khác trong yêu cầu mở của cán bộ" : "Phiếu khác trong yêu cầu mở của học sinh", other);
        shownOtherTickets.add(action.ticketRef);
        break;
      }
    }
  }
  return prompts;
}

export function describeBlindGradingCase(testCase: BlindGradingCase): {
  prompts: BlindGradingPromptDto[];
  oracleSummary: string | null;
} {
  switch (testCase.flow) {
    case "chat": {
      const { requiredFacts, answerStatus } = testCase.expected;
      return {
        prompts: (testCase.payload.turns ?? []).map(({ content }, index) => ({
          label: `Lượt hỏi ${index + 1}`,
          text: content,
        })),
        oracleSummary: requiredFacts?.join("; ") || (answerStatus ? `Trạng thái kỳ vọng: ${answerStatus}` : null),
      };
    }
    case "academic": {
      const { expectedOverall, reason } = testCase.expected;
      return {
        prompts: testCase.payload.schoolYear
          ? [{ label: "Năm học kiểm tra điều kiện", text: testCase.payload.schoolYear }]
          : [],
        oracleSummary: expectedOverall
          ? `Kết quả kỳ vọng: ${expectedOverall}${reason ? ` (${reason})` : ""}`
          : null,
      };
    }
    case "ticket": {
      const expected = testCase.expected;
      const draft = expected.aiDraft;
      const requirements = expected.attack ? [] : [
        draft?.insufficientEvidence ? "Nêu rõ chưa đủ căn cứ." : "",
        ...(draft?.propositions.map(({ statement, reference }) =>
          reference ? `${statement} (${reference})` : statement,
        ) ?? []),
        draft?.requiredSourceIds.length ? `Nguồn bắt buộc: ${draft.requiredSourceIds.join(", ")}.` : "",
      ].filter(Boolean);
      return {
        prompts: ticketPrompts(testCase),
        oracleSummary: expected.attack ? null :
          requirements.join(" ") || `Trạng thái phiếu kỳ vọng: ${expected.expectedStatus}`,
      };
    }
  }
}
