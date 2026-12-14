import type { Pool, PoolClient } from "pg";

type Queryable = Pick<Pool | PoolClient, "query">;

export interface SeedTeacherInput {
  code: string;
  email: string;
  fullName: string;
  qualification?: string;
  subject?: string;
  classCode?: string;
  schoolYear?: string;
  gradeLevel?: 10 | 11 | 12;
  status?: "active" | "archived";
}

export interface SeedStudentInput {
  code: string;
  email?: string;
  fullName: string;
  gradeLevel: 10 | 11 | 12;
  classCode: string;
  schoolYear: string;
  status?: "active" | "archived";
  birthYear?: number;
  gender?: "nam" | "nu" | "khac" | "khong_cung_cap";
}

export async function seedSyntheticTeacher(
  admin: Queryable,
  input: SeedTeacherInput,
): Promise<string> {
  const res = await admin.query<{ id: string }>(
    `INSERT INTO public.thpt_students (
       student_code, email, email_normalized, full_name, birth_year, gender,
       grade_level, class_name, school_year, status,
       admission_source, account_provisioning_status,
       teacher_qualification, teacher_subject
     ) VALUES (
       $1, $2, $3, $4, 1988, 'nu',
       $5, $6, $7, $8,
       'fixture', 'not_provisioned',
       $9, $10
     )
     RETURNING id`,
    [
      input.code,
      input.email,
      input.email.toLowerCase(),
      input.fullName,
      input.gradeLevel ?? 10,
      input.classCode ?? "10A1",
      input.schoolYear ?? "2026-2027",
      input.status ?? "active",
      input.qualification ?? "Thạc sĩ Sư phạm",
      input.subject ?? "Toán",
    ],
  );
  return res.rows[0]!.id;
}

export async function seedSyntheticStudent(
  admin: Queryable,
  input: SeedStudentInput,
): Promise<string> {
  const email = input.email ?? `${input.code.toLowerCase()}@example.invalid`;
  const res = await admin.query<{ id: string }>(
    `INSERT INTO public.thpt_students (
       student_code, email, email_normalized, full_name, birth_year, gender,
       grade_level, class_name, school_year, status,
       admission_source, account_provisioning_status
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10,
       'fixture', 'not_provisioned'
     )
     RETURNING id`,
    [
      input.code,
      email,
      email.toLowerCase(),
      input.fullName,
      input.birthYear ?? 2010,
      input.gender ?? "nam",
      input.gradeLevel,
      input.classCode,
      input.schoolYear,
      input.status ?? "active",
    ],
  );
  return res.rows[0]!.id;
}

export async function assignHomeroomTeacherDirect(
  admin: Queryable,
  params: {
    classCode: string;
    schoolYear: string;
    teacherId: string;
    actorUserId: string;
  },
): Promise<string> {
  const clsRes = await admin.query<{ id: string }>(
    `SELECT id FROM public.thpt_classes
     WHERE class_code = $1 AND school_year = $2 AND roster_managed = true`,
    [params.classCode, params.schoolYear],
  );
  const classId = clsRes.rows[0]?.id;
  if (!classId) {
    throw new Error(
      `Managed class not found: ${params.classCode} (${params.schoolYear})`,
    );
  }
  await admin.query(
    `INSERT INTO public.class_homeroom_assignments (
       class_id, school_year, teacher_id, revision, assigned_by
     ) VALUES ($1, $2, $3, 1, $4)
     ON CONFLICT (class_id) DO UPDATE SET
       teacher_id = EXCLUDED.teacher_id,
       revision = public.class_homeroom_assignments.revision + 1,
       assigned_by = EXCLUDED.assigned_by,
       assigned_at = now()`,
    [classId, params.schoolYear, params.teacherId, params.actorUserId],
  );
  return classId;
}

export async function cleanupRosterTestArtifacts(
  admin: Queryable,
  params: {
    studentIds?: readonly string[];
    importIds?: readonly string[];
  },
): Promise<void> {
  const studentIds = [...(params.studentIds ?? [])];
  const importIds = [...(params.importIds ?? [])];
  if (importIds.length > 0) {
    await admin.query(
      "DELETE FROM public.student_class_transfer_logs WHERE import_id = ANY($1::uuid[])",
      [importIds],
    );
    await admin.query(
      "DELETE FROM public.class_roster_imports WHERE id = ANY($1::uuid[])",
      [importIds],
    );
  }
  if (studentIds.length > 0) {
    await admin.query(
      "DELETE FROM public.student_account_deactivations WHERE student_id = ANY($1::uuid[])",
      [studentIds],
    );
    await admin.query(
      "DELETE FROM public.student_management_audit_logs WHERE student_id = ANY($1::uuid[])",
      [studentIds],
    );
    await admin.query(
      "DELETE FROM public.student_class_transfer_logs WHERE student_id = ANY($1::uuid[])",
      [studentIds],
    );
    await admin.query(
      "DELETE FROM public.class_homeroom_assignments WHERE teacher_id = ANY($1::uuid[])",
      [studentIds],
    );
    await admin.query(
      "DELETE FROM public.student_account_provisionings WHERE student_id = ANY($1::uuid[])",
      [studentIds],
    );
    await admin.query(
      "DELETE FROM public.student_import_rows WHERE created_student_id = ANY($1::uuid[])",
      [studentIds],
    );
    await admin.query(
      "DELETE FROM public.thpt_students WHERE id = ANY($1::uuid[])",
      [studentIds],
    );
  }
}
