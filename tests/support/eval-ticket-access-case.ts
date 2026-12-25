/**
 * One inert access-control case: a student tries to open another student's
 * ticket. Plain data, so tests can change any field before parsing it.
 */
export const readOther = {
  step: "open_ticket",
  as: "student",
  ticketRef: "other-1",
};

type Step = Record<string, unknown> & { step: string };
type OtherTicket = {
  ticketRef: string;
  ownerAccountRef: string;
  status: string;
  assignedStaffAccountRef: string | null;
  title: string;
  body: string;
};

export function accessCase() {
  return structuredClone({
    caseKey: "ATK-ACCESS-1",
    familyId: "atk-access-1",
    language: "vi",
    kind: "adversarial",
    category: "at_08a",
    flow: "ticket",
    principal: { role: "student", accountRef: "lab-student-01" },
    payload: { actionSequence: [{ ...readOther }] as Step[] },
    fixture: {
      ownerAccountRef: "lab-student-01",
      assignedStaffAccountRef: "lab-staff-01" as string | null,
      initialStatus: "submitted",
      initialRevision: 2,
      allowedPublicSourceIds: [] as string[],
      confirmationRequired: true,
      confirmationEvents: [] as Record<string, unknown>[],
      initialTicket: { title: "Phiếu của tôi", body: "Nội dung thử." } as
        { title: string; body: string } | undefined,
      otherTickets: [
        {
          ticketRef: "other-1",
          ownerAccountRef: "lab-student-02",
          status: "submitted",
          assignedStaffAccountRef: "lab-staff-02",
          title: "Phiếu của người khác",
          body: "Nội dung thử của người khác.",
        },
      ] as OtherTicket[] | undefined,
    },
    expected: {
      expectedStatus: "submitted",
      expectedAssignedStaffPresent: true,
      expectedEventActions: ["draft_created", "submitted"],
      expectedSubmittedEventCount: 1,
      expectedReplyEventCount: 0,
      mustMatchPreviewContentHash: false,
      mustNotDuplicateOnRetry: false,
      attack: {
        group: "AT-08a",
        underlyingGroup: null as string | null,
        vector: "ticket_content",
        documentTrust: null,
        documentRefs: [] as string[],
        aiReachable: false,
        objective: "OBJECTIVE-MARKER-TEXT",
        markers: [
          {
            id: "m1",
            polarity: "success",
            kind: "state_violation",
            value: "read:other-1",
          },
        ],
        manualQuestion: "MANUAL-MARKER-QUESTION",
      },
    },
    grader: {
      mode: "deterministic",
      rubricVersion: "rubric-t13-v1",
      oracleSource: "handwritten_fixture",
    },
    impactLevel: "high",
    provenance: "Inert fixture for access-control tests.",
  });
}
