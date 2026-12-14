import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import sharp from "sharp";
import type { RequestContext } from "../../src/contracts/identity.ts";
import {
  MAX_AVATAR_BYTES,
  MAX_ZIP_BYTES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
  normalizeGender,
  normalizeStudentCode,
  normalizeStudentEmail,
  parseBirthYear,
  validateStudentFields,
} from "../../src/contracts/students.ts";
import {
  createSingleStudent,
  parseStudentsCsv,
  provisionStudentAccount,
  splitVietnameseName,
  StudentManagementError,
  type AvatarStorage,
  type KeycloakProvisioner,
  type StudentManagementStore,
} from "../../src/modules/student-management/public.ts";
import { createSharpImageProcessor } from "../../src/modules/student-management/infrastructure/sharp-image-processor.ts";
import { createNodeZipParser } from "../../src/modules/student-management/infrastructure/zip-parser.ts";
import {
  buildZipArchive,
  createSyntheticAvatar,
} from "../fixtures/t23-helpers.ts";

function makeAdminCtx(): RequestContext {
  return {
    actor: {
      id: "11111111-1111-4111-8111-111111111111",
      role: "staff",
      permissions: ["students:manage"],
    },
    sessionBindingHash: "a".repeat(64),
    requestId: randomUUID(),
    now: new Date("2026-12-10T10:00:00+07:00"),
  };
}

test("student field validators preserve leading zeros, Vietnamese NFC, birthYear in Asia/Ho_Chi_Minh, and CSV empty gender", () => {
  const code = normalizeStudentCode("  00101 ");
  assert.deepEqual(code, { ok: true, value: "00101" });

  const email = normalizeStudentEmail("  HS001@Example.COM ");
  assert.deepEqual(email, {
    ok: true,
    email: "HS001@Example.COM",
    normalized: "hs001@example.com",
  });

  // 2026-12-31T18:00:00Z is 2027-01-01T01:00:00+07:00 in Asia/Ho_Chi_Minh
  const dec31Utc = new Date("2026-12-31T18:00:00.000Z");
  assert.equal(parseBirthYear("2027", dec31Utc).ok, true);
  assert.equal(parseBirthYear("1899", dec31Utc).ok, false);
  assert.equal(parseBirthYear("2028", dec31Utc).ok, false);
  assert.equal(parseBirthYear("2010.5", dec31Utc).ok, false);

  assert.deepEqual(normalizeGender("", { allowEmptyAsUnspecified: true }), {
    ok: true,
    value: "khong_cung_cap",
  });
  assert.equal(
    normalizeGender("", { allowEmptyAsUnspecified: false }).ok,
    false,
  );

  const fields = validateStudentFields(
    {
      studentCode: "00101",
      email: "hs001@example.com",
      fullName: "Nguye\u0302\u0303n   Minh An",
      birthYear: "2010",
      gender: "",
      classCode: "10A1",
      schoolYear: "2026-2027",
    },
    { allowEmptyGender: true, now: new Date("2026-12-10T00:00:00Z") },
  );
  assert.equal(fields.ok, true);
  if (fields.ok) {
    assert.equal(fields.value.studentCode, "00101");
    assert.equal(fields.value.fullName, "Nguyễn Minh An");
    assert.equal(fields.value.gender, "khong_cung_cap");
  }

  assert.deepEqual(splitVietnameseName("Nguyễn Minh An"), {
    firstName: "Nguyễn Minh",
    lastName: "An",
  });
});

test("CSV parser supports UTF-8 BOM, quoted commas, and rejects extra columns or >100 rows", () => {
  const bomCsv = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(
      'student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file\r\n00101,hs001@example.com,"Nguyễn, Minh ""An""",2010,,10A1,2026-2027,avatars/00101.jpg\r\n',
      "utf8",
    ),
  ]);
  const parsed = parseStudentsCsv(new Uint8Array(bomCsv));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.rowNumber, 2);
  assert.equal(parsed[0]?.student_code, "00101");
  assert.equal(parsed[0]?.full_name, 'Nguyễn, Minh "An"');
  assert.equal(parsed[0]?.gender, "");

  assert.throws(
    () =>
      parseStudentsCsv(
        new TextEncoder().encode(
          "student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file,extra\n1,a@b.c,A,2010,nam,10A1,2026-2027,avatars/1.jpg,x\n",
        ),
      ),
    (err) =>
      err instanceof StudentManagementError && err.code === "INVALID_ZIP",
  );

  const header =
    "student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file\n";
  const rows101 = Array.from(
    { length: 101 },
    (_, i) =>
      `HS${i + 1},hs${i + 1}@example.com,Hoc Sinh ${i + 1},2010,nam,10A1,2026-2027,avatars/a.jpg`,
  ).join("\n");
  assert.throws(
    () => parseStudentsCsv(new TextEncoder().encode(header + rows101)),
    (err) =>
      err instanceof StudentManagementError && err.code === "INVALID_ZIP",
  );
});

test("ZIP parser rejects traversal, outside paths, nested zips, duplicates, CRC tamper, encrypted entries, and >50 MiB zip bombs", async () => {
  const parser = createNodeZipParser();
  const img = await createSyntheticAvatar("jpeg");
  const validCsv = new TextEncoder().encode(
    "student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file\nHS1,hs1@example.com,An,2010,nam,10A1,2026-2027,avatars/a.jpg\n",
  );

  const validZip = buildZipArchive([
    { name: "students.csv", data: validCsv },
    { name: "avatars/", data: new Uint8Array(), isDirectory: true },
    { name: "avatars/a.jpg", data: img },
  ]);
  const ok = parser.parseStudentArchive(validZip);
  assert.equal(ok.avatarFiles.size, 1);

  for (const badEntries of [
    [
      { name: "students.csv", data: validCsv },
      { name: "../evil.jpg", data: img },
    ],
    [
      { name: "students.csv", data: validCsv },
      { name: "other/a.jpg", data: img },
    ],
    [
      { name: "students.csv", data: validCsv },
      { name: "avatars/nested/a.jpg", data: img },
    ],
    [
      { name: "students.csv", data: validCsv },
      { name: "avatars/inner.zip", data: validZip },
    ],
    [
      { name: "students.csv", data: validCsv },
      { name: "avatars/a.jpg", data: img },
      { name: "avatars/a.jpg", data: img },
    ],
    [
      { name: "students.csv", data: validCsv },
      { name: "avatars/a.jpg", data: img, flags: 0x0001 },
    ],
    [
      { name: "students.csv", data: validCsv },
      { name: "avatars/a.jpg", data: img, overrideCrc: 0xdeadbeef },
    ],
  ]) {
    assert.throws(
      () => parser.parseStudentArchive(buildZipArchive(badEntries)),
      (err) =>
        err instanceof StudentManagementError && err.code === "INVALID_ZIP",
    );
  }

  // Zip bomb: highly compressible >50 MiB zero buffer inside DEFLATE entry
  const hugeZeros = new Uint8Array(MAX_ZIP_UNCOMPRESSED_BYTES + 4096);
  const bombZip = buildZipArchive([
    { name: "students.csv", data: validCsv },
    { name: "avatars/bomb.jpg", data: hugeZeros, method: 8 },
  ]);
  assert.ok(bombZip.byteLength < MAX_ZIP_BYTES);
  assert.throws(
    () => parser.parseStudentArchive(bombZip),
    (err) =>
      err instanceof StudentManagementError && err.code === "ZIP_TOO_LARGE",
  );
});

test("Sharp image processor decodes JPEG/PNG, strips EXIF metadata, and rejects corrupt or oversized images", async () => {
  const processor = createSharpImageProcessor();

  const jpgWithExif = await createSyntheticAvatar("jpeg", {
    withExifComment: "secret-camera-model",
  });
  const beforeMeta = await sharp(Buffer.from(jpgWithExif)).metadata();
  assert.ok(beforeMeta.exif, "Expected synthetic fixture to carry EXIF");

  const processed = await processor.processAvatar({
    bytes: jpgWithExif,
    declaredMediaType: "image/jpeg",
  });
  assert.equal(processed.mediaType, "image/jpeg");
  const afterMeta = await sharp(Buffer.from(processed.bytes)).metadata();
  assert.equal(afterMeta.exif, undefined);
  assert.equal(afterMeta.format, "jpeg");

  const pngBytes = await createSyntheticAvatar("png");
  const processedPng = await processor.processAvatar({
    bytes: pngBytes,
    declaredMediaType: "image/png",
  });
  assert.equal(processedPng.mediaType, "image/png");

  await assert.rejects(
    processor.processAvatar({
      bytes: new TextEncoder().encode("not an image"),
      declaredMediaType: "image/jpeg",
    }),
    (err) =>
      err instanceof StudentManagementError && err.code === "INVALID_AVATAR",
  );

  await assert.rejects(
    processor.processAvatar({
      bytes: new Uint8Array(MAX_AVATAR_BYTES + 1),
      declaredMediaType: "image/jpeg",
    }),
    (err) =>
      err instanceof StudentManagementError && err.code === "AVATAR_TOO_LARGE",
  );
});

test("createSingleStudent removes newly written avatar file if database transaction fails", async () => {
  const stored = new Map<string, Uint8Array>();
  const removedKeys: string[] = [];
  const avatarStorage: AvatarStorage = {
    async write(bytes) {
      const key = randomUUID();
      stored.set(key, bytes);
      return key;
    },
    async read(key) {
      return stored.get(key)!;
    },
    async remove(key) {
      removedKeys.push(key);
      stored.delete(key);
    },
  };
  const store = {
    async findActiveClass() {
      return {
        classCode: "10A1",
        schoolYear: "2026-2027",
        gradeLevel: 10 as const,
      };
    },
    async createSingleStudentTx() {
      throw new StudentManagementError("DUPLICATE_STUDENT_CODE");
    },
  } as unknown as StudentManagementStore;

  const jpg = await createSyntheticAvatar("jpeg");
  await assert.rejects(
    createSingleStudent(
      makeAdminCtx(),
      {
        studentCode: "HS001",
        email: "hs001@example.com",
        fullName: "Nguyễn Minh An",
        birthYear: "2010",
        gender: "nam",
        classCode: "10A1",
        schoolYear: "2026-2027",
        avatar: { name: "a.jpg", mediaType: "image/jpeg", bytes: jpg },
      },
      {
        store,
        avatarStorage,
        imageProcessor: createSharpImageProcessor(),
      },
    ),
    (err) =>
      err instanceof StudentManagementError &&
      err.code === "DUPLICATE_STUDENT_CODE",
  );

  assert.equal(stored.size, 0);
  assert.equal(removedKeys.length, 1);
});

test("provisionStudentAccount does not call Keycloak or reset password when already provisioned", async () => {
  let keycloakCalls = 0;
  const keycloak: KeycloakProvisioner = {
    issuer: "http://127.0.0.1:8080/realms/doan2-lab",
    async findUserById() {
      keycloakCalls += 1;
      return null;
    },
    async findUserByEmailOrUsername() {
      keycloakCalls += 1;
      return null;
    },
    async createStudentUser() {
      keycloakCalls += 1;
      return { subject: "kc-sub" };
    },
    async ensureAdmissionRoleAssigned() {
      keycloakCalls += 1;
    },
    async disableUser() {
      keycloakCalls += 1;
      return "disabled" as const;
    },
    async logoutUserSessions() {
      keycloakCalls += 1;
      return "revoked" as const;
    },
  };

  const store = {
    async beginAccountProvisioningTx() {
      return {
        kind: "already_provisioned" as const,
        userId: "22222222-2222-4222-8222-222222222222",
        student: {
          id: "33333333-3333-4333-8333-333333333333",
        },
      };
    },
  } as unknown as StudentManagementStore;

  const res = await provisionStudentAccount(
    makeAdminCtx(),
    "33333333-3333-4333-8333-333333333333",
    { store, keycloak },
  );
  assert.equal(res.alreadyProvisioned, true);
  assert.equal(keycloakCalls, 0);
});
