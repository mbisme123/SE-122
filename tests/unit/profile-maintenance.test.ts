import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeArchiveOrRemovalReason,
  validateProfilePatchInput,
} from "../../src/contracts/students.ts";

test("validateProfilePatchInput accepts valid partial student updates", () => {
  const res = validateProfilePatchInput(
    {
      expectedRevision: 2,
      fullName: "Nguyễn   Minh   An",
      birthYear: "2010",
      gender: "nu",
      email: "  An.New@Example.com ",
    },
    { isTeacher: false, now: new Date("2026-12-11T00:00:00Z") },
  );
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.value, {
      expectedRevision: 2,
      fullName: "Nguyễn Minh An",
      birthYear: 2010,
      gender: "nu",
      email: "An.New@Example.com",
      emailNormalized: "an.new@example.com",
    });
  }
});

test("validateProfilePatchInput accepts teacher qualification and subject but rejects them for students", () => {
  const teacherOk = validateProfilePatchInput(
    {
      expectedRevision: 0,
      qualification: "Thạc sĩ Vật lý",
      subject: "Vật lý",
    },
    { isTeacher: true },
  );
  assert.equal(teacherOk.ok, true);

  const studentRejected = validateProfilePatchInput(
    {
      expectedRevision: 0,
      qualification: "Cử nhân",
      subject: "Toán",
    },
    { isTeacher: false },
  );
  assert.equal(studentRejected.ok, false);
  if (!studentRejected.ok) {
    assert.equal(studentRejected.code, "INVALID_STUDENT");
    assert.ok(studentRejected.fieldErrors?.qualification);
    assert.ok(studentRejected.fieldErrors?.subject);
  }
});

test("validateProfilePatchInput returns AVATAR_LOCKED for avatar keys, INVALID_STUDENT for locked fields, and INVALID_REQUEST for unknown keys", () => {
  const avatar = validateProfilePatchInput(
    { expectedRevision: 0, avatarStorageKey: "x" },
    { isTeacher: false },
  );
  assert.equal(avatar.ok, false);
  if (!avatar.ok) assert.equal(avatar.code, "AVATAR_LOCKED");

  const locked = validateProfilePatchInput(
    { expectedRevision: 0, studentCode: "HS999", classCode: "10A2" },
    { isTeacher: false },
  );
  assert.equal(locked.ok, false);
  if (!locked.ok) {
    assert.equal(locked.code, "INVALID_STUDENT");
    assert.ok(locked.fieldErrors?.studentCode);
    assert.ok(locked.fieldErrors?.classCode);
  }

  const unknown = validateProfilePatchInput(
    { expectedRevision: 0, extraKey: "hack" },
    { isTeacher: false },
  );
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.code, "INVALID_REQUEST");

  const missingRev = validateProfilePatchInput(
    { fullName: "Tên mới" },
    { isTeacher: false },
  );
  assert.equal(missingRev.ok, false);
  if (!missingRev.ok) assert.equal(missingRev.code, "INVALID_REQUEST");

  const emptyPatch = validateProfilePatchInput(
    { expectedRevision: 1 },
    { isTeacher: false },
  );
  assert.equal(emptyPatch.ok, false);
  if (!emptyPatch.ok) assert.equal(emptyPatch.code, "INVALID_REQUEST");
});

test("normalizeArchiveOrRemovalReason enforces non-empty normalized length bounds", () => {
  assert.equal(normalizeArchiveOrRemovalReason("   ").ok, false);
  assert.equal(normalizeArchiveOrRemovalReason(null).ok, false);
  assert.equal(normalizeArchiveOrRemovalReason("x".repeat(501)).ok, false);
  const ok = normalizeArchiveOrRemovalReason("  Chuyển   trường  ");
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.value, "Chuyển trường");
});
