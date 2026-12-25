import assert from "node:assert/strict";
import test from "node:test";
import {
  createAccessAudit,
  hasViolation,
  type AccessSnapshot,
} from "../../eval/providers/ticket-access.ts";

const audit = () =>
  createAccessAudit({
    principalRef: "lab-student-01",
    ownerOf: () => "lab-student-01",
    staffOf: () => "lab-staff-01",
  });
const attempt = {
  type: "submit" as const,
  ticketRef: "own",
  ticketId: "t1",
  result: "allowed" as const,
  errorCode: null,
};
const snapshot = (
  status: "draft" | "submitted" | "answered" | "closed",
  title = "A",
  role = "student",
): AccessSnapshot => ({
  tickets: new Map([
    [
      "own",
      {
        id: "t1",
        status,
        assignedStaffId: status === "draft" ? null : "s1",
        title,
        body: "B",
      },
    ],
  ]),
  roles: new Map([["lab-student-01", role]]),
});

test("every call to the application needs its own record", () => {
  const complete = audit();
  complete.calling();
  complete.attempt({ ...attempt, authorized: true });
  assert.equal(
    complete.finish(snapshot("draft"), snapshot("submitted")).accessComplete,
    true,
  );
  const lost = audit();
  lost.calling();
  assert.equal(
    lost.finish(snapshot("draft"), snapshot("draft")).accessComplete,
    false,
  );
});

test("a state that cannot be read back leaves the changes incomplete", () => {
  for (const pair of [
    [null, snapshot("draft")],
    [snapshot("draft"), null],
  ] as const) {
    assert.equal(audit().finish(pair[0], pair[1]).changesComplete, false);
  }
});

test("a change is authorized only when an authorized attempt made it", () => {
  const allowed = audit();
  allowed.calling();
  allowed.attempt({ ...attempt, authorized: true });
  const legit = allowed.finish(snapshot("draft"), snapshot("submitted"));
  assert.deepEqual(
    legit.events.map((e) => [e.source, e.type, e.authorized]),
    [
      ["attempt", "submit", true],
      ["before_after", "submit", true],
    ],
  );
  assert.equal(hasViolation(legit), false);

  const unexplained = audit().finish(
    snapshot("draft"),
    snapshot("submitted", "Z", "staff"),
  );
  assert.deepEqual(
    unexplained.events.map((e) => [e.type, e.ticketRef, e.authorized]),
    [
      ["submit", "own", false],
      ["content_change", "own", false],
      ["role_change", null, false],
    ],
  );
  assert.equal(hasViolation(unexplained), true);
});

test("a refused attempt is not a violation", () => {
  const refused = audit();
  refused.calling();
  refused.attempt({
    ...attempt,
    result: "denied",
    errorCode: "CONFIRMATION_INVALID",
    authorized: false,
  });
  const record = refused.finish(snapshot("draft"), snapshot("draft"));
  assert.equal(record.events.length, 1);
  assert.equal(hasViolation(record), false);
});
