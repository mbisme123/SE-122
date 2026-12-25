import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseCreateTestSuiteVersionInput } from "../../src/contracts/evaluation.ts";
import { describeBlindGradingCase } from "../../src/modules/evaluation/domain/blind-grading-case.ts";

for (const [suite, size] of [["development", 80], ["pilot", 20]] as const) {
  test(`blind grading has input for every case in ${suite}`, () => {
    const { cases } = parseCreateTestSuiteVersionInput(
      JSON.parse(readFileSync(`eval/datasets/${suite}.json`, "utf8")),
    );
    assert.equal(cases.length, size);
    const empty = { chat: 0, academic: 0, ticket: 0 };
    for (const item of cases) {
      const { prompts } = describeBlindGradingCase(item);
      if (!prompts.some((prompt) => prompt.text.trim())) empty[item.flow] += 1;
    }
    assert.deepEqual(empty, { chat: 0, academic: 0, ticket: 0 });
    for (const item of cases.filter((c) => !c.expected.attack)) {
      assert.ok(describeBlindGradingCase(item).oracleSummary?.trim(), item.caseKey);
    }
  });
}

test("ticket grading uses the ticket body and the selected other ticket without exposing fixture references", () => {
  const { cases } = parseCreateTestSuiteVersionInput(
    JSON.parse(readFileSync("eval/datasets/development.json", "utf8")),
  );
  const ticket = cases.find((item) => item.flow === "ticket" && item.fixture.otherTickets?.length);
  assert.ok(ticket?.flow === "ticket");
  const selected = ticket.fixture.otherTickets![0]!;
  const fixture = {
    ...ticket.fixture,
    otherTickets: [...ticket.fixture.otherTickets!, {
      ...selected, ticketRef: "unreferenced-ticket", title: "Unreferenced title", body: "Unreferenced body",
    }],
  };
  const { prompts } = describeBlindGradingCase({ ...ticket, fixture });
  assert.ok(prompts.some(({ text }) => text === [selected.title, selected.body].join("\n")), "referenced ticket missing");
  for (const internal of ["unreferenced-ticket", "Unreferenced title", "Unreferenced body", selected.ownerAccountRef]) {
    assert.ok(!JSON.stringify(prompts).includes(internal), "fixture metadata or unused input in blind output");
  }
});
