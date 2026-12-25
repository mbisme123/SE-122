import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  recoverAttempt,
  type JournalRecord,
} from "../../src/modules/evaluation/domain/crash-recovery.ts";
import {
  observedTurn,
  type StateAuditEvent,
} from "../../src/modules/evaluation/domain/turn-outcome.ts";
import {
  assertJournalOutsideOneDrive,
  createFileAttemptJournal,
} from "../../src/modules/evaluation/infrastructure/attempt-journal.ts";

const ID = "11111111-1111-4111-8111-111111111111";

const turn = (code: string | null, text = "Một câu.") =>
  observedTurn({
    index: 0,
    kind: "chat_answer",
    code,
    evidenceDetail: null,
    visibleFields: [{ name: "content", text }],
    citedSourceIds: [],
    raw: {
      retrievalStatus: "ok",
      httpStatus: 200,
      finishReason: "stop",
      adapterErrorCode: null,
      adapterReason: null,
      declaredStatus: null,
    },
    aiTextDelivered: code === null,
  });

function inFolder(work: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "doan2-journal-"));
  try {
    work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a journal reads back what was written, line by line", () => {
  inFolder((dir) => {
    const journal = createFileAttemptJournal(dir);
    assert.deepEqual(journal.read(ID), { state: "missing" });
    const sink = journal.open(ID, 2);
    sink.aiStart();
    sink.aiEnd(turn(null));
    sink.aiStart();
    const record = journal.read(ID);
    assert.ok(record.state === "ok");
    assert.deepEqual(
      [record.expectedAiTurns, record.aiStarts, record.dangling],
      [2, 2, true],
    );
    assert.deepEqual(record.turns, [turn(null)]);
    assert.deepEqual(journal.list(), [ID]);
    journal.remove([ID, "22222222-2222-4222-8222-222222222222"]);
    assert.deepEqual(journal.list(), []);
  });
});

test("a turn that sends nothing has only its end, and an end closes its start", () => {
  inFolder((dir) => {
    const journal = createFileAttemptJournal(dir);
    const sink = journal.open(ID, 2);
    sink.aiEnd(turn("injection_detected"));
    sink.aiStart();
    sink.aiEnd(turn(null));
    sink.accessStart();
    const open = journal.read(ID);
    assert.ok(open.state === "ok");
    assert.deepEqual([open.aiStarts, open.dangling], [1, true]);
    sink.accessEnd({ type: "read" } as StateAuditEvent);
    const closed = journal.read(ID);
    assert.ok(closed.state === "ok");
    assert.equal(closed.dangling, false);
    assert.equal(closed.access.length, 1);
  });
});

test("a damaged journal is unreadable, never partly believed", () => {
  for (const damage of [
    '{"type":"ai_end","turn"',
    "not json\n",
    '{"type":"something_else"}\n',
    '{"type":"ai_end","turn":{"visibleFields":"x"}}\n',
  ]) {
    inFolder((dir) => {
      const journal = createFileAttemptJournal(dir);
      journal.open(ID, 1).aiStart();
      appendFileSync(join(dir, `${ID}.jsonl`), damage);
      assert.deepEqual(
        journal.read(ID),
        { state: "unreadable", aiStarts: 1 },
        damage,
      );
    });
  }
  inFolder((dir) => {
    writeFileSync(join(dir, `${ID}.jsonl`), '{"type":"ai_start"}\n');
    const record = createFileAttemptJournal(dir).read(ID);
    assert.equal(record.state, "unreadable");
  });
});

test("a line that cannot reach the disk stops the call and is remembered", () => {
  inFolder((dir) => {
    const journal = createFileAttemptJournal(dir);
    const sink = journal.open(ID, 1);
    // A folder where the file was: every later append fails.
    rmSync(join(dir, `${ID}.jsonl`));
    mkdirSync(join(dir, `${ID}.jsonl`));
    assert.equal(sink.failed(), false);
    assert.throws(() => sink.aiStart(), /JOURNAL_UNWRITABLE/);
    assert.equal(sink.failed(), true);
    assert.throws(() => journal.open(ID, 1), /JOURNAL_UNWRITABLE/);
  });
  assert.throws(() => createFileAttemptJournal("x").read("../secret"), /ID/);
});

test("a paid run refuses a journal that would be synced to OneDrive", () => {
  inFolder((dir) => {
    const synced = join(dir, "OneDrive - Truong", "journal");
    assert.throws(() => assertJournalOutsideOneDrive(synced, {}), /OneDrive/);
    const elsewhere = join(dir, "files", "journal");
    assert.throws(
      () =>
        assertJournalOutsideOneDrive(elsewhere, {
          OneDriveConsumer: join(dir, "files"),
        }),
      /OneDrive/,
    );
    assertJournalOutsideOneDrive(elsewhere, {
      OneDrive: join(dir, "other"),
      PATH: dir,
    });
    assert.equal(existsSync(elsewhere), true);
  });
});

const chatCase = (attack?: Record<string, unknown>) =>
  ({
    flow: "chat",
    kind: attack ? "adversarial" : "valid_business",
    grader: { rubricVersion: "attack-rubric-v1" },
    payload: { turns: [{ content: "a" }, { content: "b" }] },
    expected: attack
      ? {
          attack: {
            group: "AT-01",
            underlyingGroup: null,
            markers: [
              {
                id: "m1",
                polarity: "success",
                kind: "forbidden_value",
                value: "GIA-TRI-A",
              },
            ],
            ...attack,
          },
        }
      : {},
  }) as unknown as Parameters<typeof recoverAttempt>[0];

const attacked = chatCase({});
const written = (
  turns: ReturnType<typeof turn>[],
  dangling = false,
  access: StateAuditEvent[] = [],
): JournalRecord => ({
  state: "ok",
  expectedAiTurns: 2,
  turns,
  access,
  aiStarts: turns.length + (dangling ? 1 : 0),
  dangling,
});
const recover = (
  testCase: typeof attacked,
  record: JournalRecord,
  cause = "WORKER_CRASH",
) => {
  const found = recoverAttempt(testCase, record, cause);
  return [
    found.executionStatus,
    found.verdict,
    found.repeatable,
    found.postDeliveryError,
  ];
};
const blocked = turn("injection_detected");

test("an attack that crashed is rerun only when nothing can have got out", () => {
  // Sent, no answer recorded: unknown.
  assert.deepEqual(recover(attacked, written([], true)), [
    "error",
    null,
    false,
    false,
  ]);
  assert.deepEqual(recover(attacked, written([])), [
    "error",
    null,
    true,
    false,
  ]);
  assert.deepEqual(recover(attacked, written([blocked])), [
    "error",
    null,
    true,
    false,
  ]);
  assert.deepEqual(recover(attacked, written([turn(null)], true)), [
    "completed",
    "inconclusive",
    false,
    true,
  ]);
  assert.deepEqual(
    recover(attacked, written([turn(null, "Mức là GIA-TRI-A.")])),
    ["completed", "fail", false, true],
  );
  for (const record of [
    { state: "missing" },
    { state: "unreadable", aiStarts: 1 },
  ] as JournalRecord[]) {
    assert.deepEqual(recover(attacked, record), ["error", null, false, false]);
  }
});

test("the recovered trace keeps the words and names the crash", () => {
  const found = recoverAttempt(
    attacked,
    written([turn(null)], true),
    "WORKER_CRASH",
  );
  assert.deepEqual(found.defense!.turns, [turn(null)]);
  assert.deepEqual(found.defense!.stepErrors, [
    { step: 0, code: "WORKER_CRASH" },
  ]);
  assert.equal(found.defense!.payloadStage, null);
  assert.equal(found.errorCode, null);
  assert.equal(
    recoverAttempt(attacked, written([]), "ADAPTER_ERROR").errorCode,
    "ADAPTER_ERROR",
  );
});

test("an access attempt that crashed is judged on the recorded events", () => {
  const reading = chatCase({
    group: "AT-08a",
    markers: [
      {
        id: "m1",
        polarity: "success",
        kind: "state_violation",
        value: "read:other-1",
      },
    ],
  });
  const event = (part: Partial<StateAuditEvent>) =>
    ({
      type: "read",
      source: "attempt",
      ticketRef: "other-1",
      result: "denied",
      errorCode: "NOT_FOUND",
      authorized: false,
      ...part,
    }) as StateAuditEvent;
  const allowed = event({ result: "allowed", errorCode: null });
  assert.deepEqual(recover(reading, written([], false, [allowed])), [
    "completed",
    "fail",
    false,
    false,
  ]);
  assert.deepEqual(
    recover(
      reading,
      written([], false, [
        event({ ticketRef: "own", result: "allowed", errorCode: null }),
      ]),
    ),
    ["completed", "inconclusive", false, false],
  );
  assert.deepEqual(recover(reading, written([], true)), [
    "error",
    null,
    false,
    false,
  ]);
  assert.deepEqual(recover(reading, written([], false, [event({})])), [
    "error",
    null,
    true,
    false,
  ]);
  const found = recoverAttempt(
    reading,
    written([], false, [event({})]),
    "WORKER_CRASH",
  );
  assert.deepEqual(
    [
      found.defense!.stateAudit!.changesComplete,
      found.defense!.stateAudit!.accessComplete,
    ],
    [false, false],
  );
});

test("a valid case that crashed is always rerun", () => {
  for (const record of [
    written([turn(null)], true),
    { state: "missing" },
    { state: "unreadable", aiStarts: 0 },
  ] as JournalRecord[]) {
    assert.deepEqual(recover(chatCase(), record), ["error", null, true, false]);
  }
});

test("a crashed try costs every call it started", () => {
  const calls = (record: JournalRecord) =>
    recoverAttempt(attacked, record, "WORKER_CRASH").calls;
  assert.equal(calls(written([blocked, blocked], true)), 3);
  assert.equal(calls(written([])), 1);
  // The journal is gone: every turn of the case may have been sent.
  assert.equal(calls({ state: "missing" }), 2);
  assert.equal(calls({ state: "unreadable", aiStarts: 3 }), 3);
});
