import { Pool, type PoolClient } from "pg";
import { validateLabUrls } from "./provision-lab.ts";

// Fixed fixture data: a later change of the open school year must not move these records.
const year = "2026-2027";
const subjects = [
  ["MATH", "Toán", "Toán học"],
  ["PHYSICS", "Lý", "Vật lý"],
  ["CHEMISTRY", "Hóa", "Hóa học"],
  ["LITERATURE", "Văn", "Ngữ văn"],
  ["ENGLISH", "Anh", "Tiếng Anh"],
  ["BIOLOGY", "Sinh", "Sinh học"],
] as const;

// class_name is legacy profile metadata. Teaching scope comes from teaching_assignments.
const teachers = [
  ["GV001", "Nguyễn Minh An", 1990, "nam", "10A1"],
  ["GV002", "Trần Thu Hà", 1988, "nu", "10A2"],
  ["GV003", "Phạm Quang Huy", 1992, "nam", "11A1"],
  ["GV004", "Lê Ngọc Lan", 1985, "nu", "11A2"],
  ["GV005", "Võ Hoàng Nam", 1989, "nam", "12A1"],
  ["GV006", "Đặng Bảo Trâm", 1994, "nu", "12A2"],
  ["GV007", "Bùi Thanh Tùng", 1984, "nam", "10A1"],
  ["GV008", "Nguyễn Thùy Linh", 1991, "nu", "10A2"],
  ["GV009", "Trương Quốc Bảo", 1987, "nam", "11A1"],
  ["GV010", "Phan Khánh Vy", 1995, "nu", "11A2"],
  ["GV011", "Đỗ Đức Minh", 1986, "nam", "12A1"],
  ["GV012", "Vũ Mai Phương", 1993, "nu", "12A2"],
] as const;

class SeedConflict extends Error {}

type ManagedClass = {
  id: string;
  class_code: string;
  grade_level: number;
  max_capacity: number;
};

async function seedRoster(
  client: PoolClient,
  classes: ManagedClass[],
  actor: string,
) {
  let homeroomsAdded = 0;
  let studentsAdded = 0;
  for (const cls of classes) {
    const code = cls.class_code;
    const teacherCode =
      "GV00" + ((cls.grade_level - 10) * 2 + Number(code.slice(-1)));
    const {
      rows: [teacher],
    } = await client.query(
      "SELECT id,full_name FROM public.thpt_students WHERE student_code=$1",
      [teacherCode],
    );
    const home = await client.query(
      `INSERT INTO public.class_homeroom_assignments(class_id,school_year,teacher_id,assigned_by)
       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [cls.id, year, teacher.id, actor],
    );
    if (home.rowCount) {
      homeroomsAdded++;
      await client.query(
        `INSERT INTO public.student_management_audit_logs(action,actor_user_id,student_id,status,metadata)
         VALUES ('homeroom_teacher_assigned',$1,$2,'assigned',$3)`,
        [
          actor,
          teacher.id,
          {
            classId: cls.id,
            classCode: code,
            schoolYear: year,
            teacherCode,
            teacherName: teacher.full_name,
          },
        ],
      );
    } else {
      const check = await client.query(
        "SELECT 1 FROM public.class_homeroom_assignments WHERE class_id=$1 AND teacher_id=$2 FOR SHARE",
        [cls.id, teacher.id],
      );
      if (!check.rowCount)
        throw new SeedConflict(`Conflicting homeroom: ${code}.`);
    }

    for (const n of [1, 2]) {
      const studentCode = `HS26-${code}-0${n}`;
      const fullName = `Học sinh mẫu ${code} - 0${n}`;
      const email = studentCode.toLowerCase() + "@example.invalid";
      const params = [
        studentCode,
        fullName,
        cls.grade_level,
        code,
        year,
        email,
      ];
      const added = await client.query(
        `INSERT INTO public.thpt_students(student_code,full_name,grade_level,class_name,school_year,
          email,email_normalized,birth_year,gender,status,admission_source)
         VALUES ($1,$2,$3,$4,$5,$6,$6,$7,'khong_cung_cap','active','fixture')
         ON CONFLICT DO NOTHING RETURNING id`,
        [...params, 2026 - cls.grade_level - 5],
      );
      if (added.rowCount) {
        studentsAdded++;
        await client.query(
          `INSERT INTO public.student_management_audit_logs(action,actor_user_id,student_id,status,metadata)
           VALUES ('student_created',$1,$2,'created','{"source":"fixture"}')`,
          [actor, added.rows[0].id],
        );
      } else {
        const match = await client.query(
          `SELECT 1 FROM public.thpt_students WHERE student_code=$1 AND full_name=$2 AND grade_level=$3
           AND class_name=$4 AND school_year=$5 AND email_normalized=$6 AND teacher_qualification IS NULL
           AND status='active' AND admission_source='fixture' FOR SHARE`,
          params,
        );
        if (!match.rowCount)
          throw new SeedConflict(`Conflicting student: ${studentCode}.`);
      }
    }
    const size = await client.query(
      `SELECT count(*)::int AS n FROM public.thpt_students WHERE class_name=$1 AND school_year=$2
       AND status='active' AND teacher_qualification IS NULL`,
      [code, year],
    );
    if (size.rows[0].n > cls.max_capacity)
      throw new SeedConflict(`Class full: ${code}.`);
  }
  return { homeroomsAdded, studentsAdded };
}

export async function seedTeaching(pool: Pool, withRoster = false) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `teaching-assignment:${year}`,
    ]);
    const migration = await client.query(
      "SELECT 1 FROM public.schema_migrations WHERE version = '018-timetables'",
    );
    if (!migration.rowCount)
      throw new SeedConflict("Run npm run db:provision first.");

    const classes = await client.query<ManagedClass>(
      `SELECT id, class_code, grade_level, max_capacity FROM public.thpt_classes
       WHERE school_year=$1 AND active AND roster_managed AND NOT is_unassigned_pool
         AND class_code ~ '^1[012]A[12]$' AND left(class_code,2)=grade_level::text
       ORDER BY class_code FOR UPDATE`,
      [year],
    );
    if (classes.rowCount !== 6)
      throw new SeedConflict("Missing managed A1/A2 classes.");
    const catalogue = await client.query(
      "SELECT code, label FROM public.thpt_subjects FOR SHARE",
    );
    for (const [code, label] of subjects) {
      if (!catalogue.rows.some((r) => r.code === code && r.label === label))
        throw new SeedConflict(`Missing or changed subject ${code}.`);
    }

    let teachersAdded = 0;
    const missing: { classId: string; teacherId: string; subject: string }[] =
      [];
    for (const [
      index,
      [code, name, birth, gender, home],
    ] of teachers.entries()) {
      const [subject, label, major] = subjects[Math.floor(index / 2)]!;
      const email = code.toLowerCase() + "@example.invalid";
      const qualification = "Cử nhân Sư phạm " + major;
      const values = [
        code,
        email,
        name,
        birth,
        gender,
        home,
        year,
        qualification,
        label,
      ];
      const inserted = await client.query(
        `INSERT INTO public.thpt_students
           (student_code,email,email_normalized,full_name,birth_year,gender,class_name,
            grade_level,school_year,teacher_qualification,teacher_subject,status,admission_source)
         VALUES ($1,$2,$2,$3,$4,$5,$6,left($6,2)::smallint,$7,$8,$9,'active','fixture')
         ON CONFLICT DO NOTHING`,
        values,
      );
      teachersAdded += inserted.rowCount ?? 0;
      const teacher = await client.query<{ id: string }>(
        `SELECT id FROM public.thpt_students
         WHERE student_code=$1 AND email_normalized=$2 AND full_name=$3 AND birth_year=$4
           AND gender=$5 AND class_name=$6 AND school_year=$7 AND teacher_qualification=$8
           AND teacher_subject=$9 AND status='active' AND admission_source='fixture' FOR SHARE`,
        values,
      );
      const teacherId = teacher.rows[0]?.id;
      if (!teacherId)
        throw new SeedConflict(
          `Conflicting teacher profile or email: ${code}.`,
        );
      for (const cls of classes.rows.filter((c) =>
        c.class_code.endsWith(home.slice(-2)),
      )) {
        const current = await client.query<{ teacher_id: string }>(
          `SELECT teacher_id FROM public.teaching_assignments
           WHERE school_year=$1 AND class_id=$2 AND subject_code=$3 AND NOT is_legacy FOR SHARE`,
          [year, cls.id, subject],
        );
        if (!current.rowCount)
          missing.push({ classId: cls.id, teacherId, subject });
        else if (current.rows[0]?.teacher_id !== teacherId)
          throw new SeedConflict(
            `Conflicting assignment: ${cls.class_code} ${subject}.`,
          );
      }
    }

    let roster;
    if (missing.length) {
      const busy = await client.query(
        `SELECT 1 FROM public.timetable_versions WHERE school_year=$1
         UNION ALL SELECT 1 FROM public.grade_csv_imports WHERE school_year=$1 AND status='preview'
         LIMIT 1`,
        [year],
      );
      if (busy.rowCount)
        throw new SeedConflict(
          "Timetable or pending grade import exists. Use the assignment UI.",
        );
    }
    if (missing.length || withRoster) {
      // An inactive audit identity records fixture provenance without impersonating staff.
      const identity = ["https://seed.invalid/doan2", "t26-2026-2027"];
      await client.query(
        `INSERT INTO public.users(issuer,subject,display_name,role,active,created_at)
         VALUES ($1,$2,'Nhập dữ liệu mẫu T26 (A1/A2)','staff',false,now())
         ON CONFLICT (issuer,subject) DO NOTHING`,
        identity,
      );
      const actor = await client.query<{ id: string }>(
        "SELECT id FROM public.users WHERE issuer=$1 AND subject=$2 AND role='staff' AND NOT active FOR SHARE",
        identity,
      );
      if (!actor.rowCount) throw new SeedConflict("Unexpected seed identity.");
      for (const item of missing) {
        await client.query(
          `WITH added AS (
             INSERT INTO public.teaching_assignments
               (school_year,class_id,subject_code,teacher_id,revision,assigned_by,assigned_at,is_legacy)
             VALUES ($1,$2,$3,$4,1,$5,now(),false) RETURNING *
           )
           INSERT INTO public.teaching_assignment_logs
             (assignment_id,school_year,class_id,subject_code,new_teacher_id,revision,actor_user_id,created_at)
           SELECT id,school_year,class_id,subject_code,teacher_id,revision,assigned_by,assigned_at FROM added`,
          [year, item.classId, item.subject, item.teacherId, actor.rows[0]!.id],
        );
      }
      if (withRoster)
        roster = await seedRoster(client, classes.rows, actor.rows[0]!.id);
    }
    await client.query("COMMIT");
    return { teachersAdded, assignmentsAdded: missing.length, ...roster };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== "--with-roster"))
    throw new Error("Usage: npm run lab:seed:teaching [-- --with-roster]");
  const admin = process.env.MIGRATION_DATABASE_URL ?? "";
  validateLabUrls(admin, process.env.DATABASE_URL ?? "", "doan2_lab");
  const pool = new Pool({
    connectionString: admin,
    connectionTimeoutMillis: 5000,
  });
  try {
    console.log(await seedTeaching(pool, args.length === 1));
  } catch (error) {
    console.error(
      error instanceof SeedConflict
        ? error.message
        : "Teaching seed failed. Check lab connection and migrations.",
    );
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
